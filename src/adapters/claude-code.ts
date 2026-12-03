import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncrementalCache } from '../cache/store.js';
import { parseTimestampMs } from '../time.js';
import type { DateRange, ParsedSourceData, TurnEvent, UsageEvent } from '../types.js';
import { walkFiles } from './fs-utils.js';

interface ClaudeMessageRec {
  sid: string;
  model: string;
  tsMs: number;
  inp: number;
  cr: number;
  cw: number;
  out: number;
}

export function parseClaudeJsonlContent(content: string, fallbackSessionId: string): ParsedSourceData {
  const msgRecords = new Map<string, ClaudeMessageRec>();
  const userTurnsBySid = new Map<string, number[]>();

  const lines = content.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const tsMs = parseTimestampMs(d.timestamp);
    if (tsMs === null) continue;

    const sid = (typeof d.sessionId === 'string' && d.sessionId) || fallbackSessionId;
    const tp = d.type;

    if (tp === 'user' && !d.isMeta) {
      const msg = d.message as Record<string, unknown> | undefined;
      const contentField = msg?.content;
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
    } else if (tp === 'assistant') {
      const msg = d.message as Record<string, unknown> | undefined;
      if (!msg || typeof msg !== 'object') continue;
      const usage = msg.usage as Record<string, unknown> | undefined;
      if (!usage || typeof usage !== 'object') continue;
      const model = (typeof msg.model === 'string' && msg.model) || 'unknown';
      if (model === '<synthetic>') continue;

      const mid =
        (typeof msg.id === 'string' && msg.id) ||
        (typeof d.uuid === 'string' && d.uuid) ||
        `${tsMs}-${msgRecords.size}`;
      const key = `${sid}::${mid}`;
      const inp = Number(usage.input_tokens ?? 0) || 0;
      const cr = Number(usage.cache_read_input_tokens ?? 0) || 0;
      const cw = Number(usage.cache_creation_input_tokens ?? 0) || 0;
      const out = Number(usage.output_tokens ?? 0) || 0;

      const prev = msgRecords.get(key);
      if (
        !prev ||
        out > prev.out ||
        (out === prev.out && inp + cr + cw >= prev.inp + prev.cr + prev.cw)
      ) {
        msgRecords.set(key, { sid, model, tsMs, inp, cr, cw, out });
      }
    }
  }

  const usageEvents: UsageEvent[] = [];
  const sidModelCounts = new Map<string, Map<string, number>>();

  for (const rec of msgRecords.values()) {
    usageEvents.push({
      tool: 'claude-code',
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
    let topModel = 'unknown';
    let topCount = -1;
    for (const [m, c] of counts.entries()) {
      if (c > topCount) {
        topCount = c;
        topModel = m;
      }
    }
    for (const tsMs of timestamps) {
      turnEvents.push({
        tool: 'claude-code',
        sessionId: sid,
        rawModel: topModel,
        tsMs,
      });
    }
  }

  return { usageEvents, turnEvents };
}

export function collectClaudeCode(
  range: DateRange,
  cache: IncrementalCache,
  projectsDir = path.join(os.homedir(), '.claude', 'projects'),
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
    // Quick mtime filter: file untouched before range start (-1d safety buffer) cannot have events in range
    if (st.mtimeMs < range.startMs - 86_400_000) continue;

    const parsed = cache.getOrParse('claude-code', fp, st.mtimeMs, st.size, () => {
      const content = fs.readFileSync(fp, 'utf8');
      const fallbackSid = path.basename(fp, '.jsonl');
      return parseClaudeJsonlContent(content, fallbackSid);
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
