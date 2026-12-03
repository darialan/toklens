import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncrementalCache } from '../cache/store.js';
import { parseTimestampMs } from '../time.js';
import type { DateRange, ParsedSourceData, TurnEvent, UsageEvent } from '../types.js';
import { walkFiles } from './fs-utils.js';

interface CodeBuddyRec {
  sid: string;
  model: string;
  tsMs: number;
  inp: number;
  cr: number;
  cw: number;
  out: number;
}

/**
 * Parses Tencent CodeBuddy Code CLI session JSONL transcripts (`~/.codebuddy/projects/<slug>/<sessionId>.jsonl`).
 * Supports both Claude-Code-style `message.usage` and flat `usage` entries.
 */
export function parseCodeBuddyJsonl(content: string, fallbackSessionId: string): ParsedSourceData {
  const records = new Map<string, CodeBuddyRec>();
  const userTurnsBySid = new Map<string, number[]>();

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const tsMs = parseTimestampMs(d.timestamp ?? d.createdAt ?? d.ts);
    if (tsMs === null) continue;

    const sid = (typeof d.sessionId === 'string' && d.sessionId) || fallbackSessionId;
    const msg = (d.message as Record<string, unknown> | undefined) ?? d;
    const role = (typeof msg.role === 'string' ? msg.role : undefined) ?? (typeof d.type === 'string' ? d.type : undefined);

    if (role === 'user' && !d.isMeta) {
      const contentField = msg.content;
      const isToolResultOnly =
        Array.isArray(contentField) &&
        contentField.length > 0 &&
        contentField.every(
          (c) => typeof c === 'object' && c !== null && (c as Record<string, unknown>).type === 'tool_result',
        );
      if (!isToolResultOnly) {
        let arr = userTurnsBySid.get(sid);
        if (!arr) {
          arr = [];
          userTurnsBySid.set(sid, arr);
        }
        arr.push(tsMs);
      }
      continue;
    }

    if (role === 'assistant' || d.type === 'assistant') {
      const usage =
        (msg.usage as Record<string, unknown> | undefined) ??
        (d.usage as Record<string, unknown> | undefined);
      if (!usage || typeof usage !== 'object') continue;

      const model =
        (typeof msg.model === 'string' && msg.model) ||
        (typeof d.model === 'string' && d.model) ||
        'codebuddy/unknown';
      if (model === '<synthetic>') continue;

      const mid =
        (typeof msg.id === 'string' && msg.id) ||
        (typeof d.uuid === 'string' && d.uuid) ||
        `${tsMs}-${records.size}`;
      const key = `${sid}::${mid}`;

      const inpRaw = Number(usage.input_tokens ?? usage.prompt_tokens ?? usage.inputTokens ?? 0) || 0;
      const cr =
        Number(
          usage.cache_read_input_tokens ??
            usage.cached_tokens ??
            usage.cacheReadTokens ??
            (usage.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens ??
            0,
        ) || 0;
      const cw = Number(usage.cache_creation_input_tokens ?? usage.cacheWriteTokens ?? 0) || 0;
      const out = Number(usage.output_tokens ?? usage.completion_tokens ?? usage.outputTokens ?? 0) || 0;

      // OpenAI-style prompt_tokens includes cached_tokens; Anthropic-style input_tokens does not
      const isOpenAiStyle = usage.prompt_tokens !== undefined && usage.input_tokens === undefined;
      const inp = isOpenAiStyle ? Math.max(0, inpRaw - cr - cw) : inpRaw;

      if (inp === 0 && cr === 0 && cw === 0 && out === 0) continue;

      const prev = records.get(key);
      if (!prev || out > prev.out || (out === prev.out && inp + cr + cw >= prev.inp + prev.cr + prev.cw)) {
        records.set(key, { sid, model, tsMs, inp, cr, cw, out });
      }
    }
  }

  const usageEvents: UsageEvent[] = [];
  const sidModelCounts = new Map<string, Map<string, number>>();

  for (const rec of records.values()) {
    usageEvents.push({
      tool: 'codebuddy',
      sessionId: rec.sid,
      rawModel: rec.model,
      tsMs: rec.tsMs,
      inputUncached: rec.inp,
      cacheRead: rec.cr,
      cacheWrite: rec.cw,
      output: rec.out,
      reasoning: 0,
    });
    let counts = sidModelCounts.get(rec.sid);
    if (!counts) {
      counts = new Map();
      sidModelCounts.set(rec.sid, counts);
    }
    counts.set(rec.model, (counts.get(rec.model) ?? 0) + 1);
  }

  const turnEvents: TurnEvent[] = [];
  for (const [sid, timestamps] of userTurnsBySid.entries()) {
    const counts = sidModelCounts.get(sid);
    if (!counts || counts.size === 0) continue;
    let topModel = 'codebuddy/unknown';
    let topCount = -1;
    for (const [m, c] of counts.entries()) {
      if (c > topCount) {
        topCount = c;
        topModel = m;
      }
    }
    for (const tsMs of timestamps) {
      turnEvents.push({ tool: 'codebuddy', sessionId: sid, rawModel: topModel, tsMs });
    }
  }

  return { usageEvents, turnEvents };
}

export function getDefaultCodeBuddyDir(): string {
  const base = process.env.CODEBUDDY_CONFIG_DIR || path.join(os.homedir(), '.codebuddy');
  return path.join(base, 'projects');
}

export function collectCodeBuddy(
  range: DateRange,
  cache: IncrementalCache,
  projectsDir = getDefaultCodeBuddyDir(),
): ParsedSourceData {
  const files = walkFiles(projectsDir, (_full, name) => name.endsWith('.jsonl'));
  const usageEvents: UsageEvent[] = [];
  const turnEvents: TurnEvent[] = [];

  for (const fp of files) {
    let st: fs.Stats;
    try {
      st = fs.statSync(fp);
    } catch {
      continue;
    }
    if (st.mtimeMs < range.startMs - 86_400_000) continue;

    const parsed = cache.getOrParse('codebuddy', fp, st.mtimeMs, st.size, () => {
      const content = fs.readFileSync(fp, 'utf8');
      return parseCodeBuddyJsonl(content, path.basename(fp, '.jsonl'));
    });

    for (const e of parsed.usageEvents) {
      if (e.tsMs >= range.startMs && e.tsMs < range.endMs) usageEvents.push(e);
    }
    for (const t of parsed.turnEvents) {
      if (t.tsMs >= range.startMs && t.tsMs < range.endMs) turnEvents.push(t);
    }
  }

  return { usageEvents, turnEvents };
}
