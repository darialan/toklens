import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncrementalCache } from '../cache/store.js';
import { parseTimestampMs } from '../time.js';
import type { DateRange, ParsedSourceData, TurnEvent, UsageEvent } from '../types.js';
import { walkFiles } from './fs-utils.js';

interface WorkBuddyRec {
  sid: string;
  model: string;
  tsMs: number;
  inp: number;
  cr: number;
  cw: number;
  out: number;
  reasoning: number;
}

const GENERIC_WORKBUDDY_MODELS = new Set(['auto', 'fast-model', 'default', 'unknown']);

function normalizeWorkBuddyModel(raw: unknown): string {
  if (typeof raw !== 'string') return 'workbuddy/unknown';
  const trimmed = raw.trim();
  if (!trimmed) return 'workbuddy/unknown';
  const lower = trimmed.toLowerCase();
  if (GENERIC_WORKBUDDY_MODELS.has(lower)) {
    return `workbuddy/${lower}`;
  }
  return trimmed;
}

function sumDetailField(arr: unknown, field: string): number {
  if (!Array.isArray(arr)) return 0;
  let total = 0;
  for (const item of arr) {
    if (typeof item === 'object' && item !== null) {
      total += Number((item as Record<string, unknown>)[field] ?? 0) || 0;
    }
  }
  return total;
}

function extractWorkBuddyUsage(
  pd: Record<string, unknown> | undefined,
  msg: Record<string, unknown> | undefined,
  d: Record<string, unknown>,
): { inp: number; cr: number; cw: number; out: number; reasoning: number } | null {
  // 1. Prefer providerData.rawUsage (richest: prompt_cache_hit_tokens, prompt_cache_miss_tokens, details)
  const rawUsage = pd?.rawUsage as Record<string, unknown> | undefined;
  if (rawUsage && typeof rawUsage === 'object') {
    const promptTokens = Number(rawUsage.prompt_tokens ?? rawUsage.input_tokens ?? 0) || 0;
    const out = Number(rawUsage.completion_tokens ?? rawUsage.output_tokens ?? 0) || 0;
    const totalTokens = Number(rawUsage.total_tokens ?? 0) || 0;

    const pDetails = rawUsage.prompt_tokens_details as Record<string, unknown> | undefined;
    const cDetails = rawUsage.completion_tokens_details as Record<string, unknown> | undefined;

    const cr = Math.max(
      Number(rawUsage.prompt_cache_hit_tokens ?? 0) || 0,
      Number(rawUsage.cache_read_input_tokens ?? 0) || 0,
      Number(rawUsage.cached_tokens ?? 0) || 0,
      Number(pDetails?.cached_tokens ?? 0) || 0,
    );
    const cw = Math.max(
      Number(rawUsage.cache_creation_input_tokens ?? 0) || 0,
      Number(rawUsage.prompt_cache_write_tokens ?? 0) || 0,
    );
    const reasoning = Math.max(
      Number(rawUsage.completion_thinking_tokens ?? 0) || 0,
      Number(cDetails?.reasoning_tokens ?? 0) || 0,
    );

    const cacheMiss = Number(rawUsage.prompt_cache_miss_tokens);
    let inp: number;
    if (
      Number.isFinite(cacheMiss) &&
      cacheMiss >= 0 &&
      rawUsage.prompt_cache_miss_tokens !== undefined &&
      cacheMiss + cr + cw === promptTokens
    ) {
      inp = cacheMiss;
    } else if (totalTokens > 0 && promptTokens + cr + cw + out === totalTokens) {
      // Anthropic-style exclusive input_tokens
      inp = promptTokens;
    } else {
      // OpenAI/WorkBuddy-style inclusive prompt_tokens
      inp = Math.max(0, promptTokens - cr - cw);
    }

    if (inp > 0 || cr > 0 || cw > 0 || out > 0) {
      return { inp, cr, cw, out, reasoning };
    }
  }

  // 2. Fallback to providerData.usage (normalized SDK format)
  const pdUsage = pd?.usage as Record<string, unknown> | undefined;
  if (pdUsage && typeof pdUsage === 'object') {
    const inputTokens = Number(pdUsage.inputTokens ?? pdUsage.input_tokens ?? 0) || 0;
    const out = Number(pdUsage.outputTokens ?? pdUsage.output_tokens ?? 0) || 0;
    const totalTokens = Number(pdUsage.totalTokens ?? pdUsage.total_tokens ?? 0) || 0;
    const cr = Math.max(
      Number(pdUsage.cacheReadInputTokens ?? pdUsage.cache_read_input_tokens ?? 0) || 0,
      sumDetailField(pdUsage.inputTokensDetails, 'cached_tokens'),
    );
    const cw = Number(pdUsage.cacheCreationInputTokens ?? pdUsage.cache_creation_input_tokens ?? 0) || 0;
    const reasoning = sumDetailField(pdUsage.outputTokensDetails, 'reasoning_tokens');

    const inp =
      totalTokens > 0 && inputTokens + cr + cw + out === totalTokens
        ? inputTokens
        : Math.max(0, inputTokens - cr - cw);

    if (inp > 0 || cr > 0 || cw > 0 || out > 0) {
      return { inp, cr, cw, out, reasoning };
    }
  }

  // 3. Fallback to message.usage or top-level usage
  const flatUsage =
    (msg?.usage as Record<string, unknown> | undefined) ??
    (d.usage as Record<string, unknown> | undefined);
  if (flatUsage && typeof flatUsage === 'object') {
    const inputTokens = Number(flatUsage.input_tokens ?? flatUsage.prompt_tokens ?? 0) || 0;
    const out = Number(flatUsage.output_tokens ?? flatUsage.completion_tokens ?? 0) || 0;
    const totalTokens = Number(flatUsage.total_tokens ?? 0) || 0;
    const cr = Number(flatUsage.cache_read_input_tokens ?? flatUsage.cached_tokens ?? 0) || 0;
    const cw = Number(flatUsage.cache_creation_input_tokens ?? 0) || 0;

    const inp =
      totalTokens > 0 && inputTokens + cr + cw + out === totalTokens
        ? inputTokens
        : Math.max(0, inputTokens - cr - cw);

    if (inp > 0 || cr > 0 || cw > 0 || out > 0) {
      return { inp, cr, cw, out, reasoning: 0 };
    }
  }

  return null;
}

/**
 * Parses Tencent WorkBuddy / WorkBuddy AI session JSONL transcripts:
 *   - International: `~/.workbuddy-ai/projects/<workspace>/<sessionId>.jsonl`
 *   - Domestic:      `~/.workbuddy/projects/<workspace>/<sessionId>.jsonl`
 *
 * WorkBuddy attaches per-call token usage (`providerData.rawUsage` / `providerData.usage` /
 * `message.usage`) on `function_call` and assistant `message` records, with `prompt_tokens` /
 * `input_tokens` including `cache_read_input_tokens`.
 */
export function parseWorkBuddyJsonl(content: string, fallbackSessionId: string): ParsedSourceData {
  const records = new Map<string, WorkBuddyRec>();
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
    const type = typeof d.type === 'string' ? d.type : '';
    const role = typeof d.role === 'string' ? d.role : '';

    if (type === 'message' && role === 'user' && !d.isMeta) {
      let arr = userTurnsBySid.get(sid);
      if (!arr) {
        arr = [];
        userTurnsBySid.set(sid, arr);
      }
      arr.push(tsMs);
      continue;
    }

    // Skip non-LLM bookkeeping entries
    if (type === 'file-history-snapshot' || type === 'ai-title' || type === 'function_call_result') {
      continue;
    }

    const pd = typeof d.providerData === 'object' && d.providerData !== null
      ? (d.providerData as Record<string, unknown>)
      : undefined;
    const msg = typeof d.message === 'object' && d.message !== null
      ? (d.message as Record<string, unknown>)
      : undefined;

    const usage = extractWorkBuddyUsage(pd, msg, d);
    if (!usage) continue;

    const model = normalizeWorkBuddyModel(
      pd?.actualModel ?? pd?.responseModel ?? pd?.model ?? msg?.model ?? d.model,
    );

    const mid =
      (typeof pd?.messageId === 'string' && pd.messageId) ||
      (typeof msg?.id === 'string' && msg.id) ||
      (typeof d.id === 'string' && d.id) ||
      `${tsMs}-${records.size}`;
    const key = `${sid}::${mid}`;

    const prev = records.get(key);
    if (
      !prev ||
      usage.out > prev.out ||
      (usage.out === prev.out && usage.inp + usage.cr + usage.cw >= prev.inp + prev.cr + prev.cw)
    ) {
      records.set(key, {
        sid,
        model,
        tsMs,
        inp: usage.inp,
        cr: usage.cr,
        cw: usage.cw,
        out: usage.out,
        reasoning: usage.reasoning,
      });
    }
  }

  const usageEvents: UsageEvent[] = [];
  const sidModelCounts = new Map<string, Map<string, number>>();

  for (const rec of records.values()) {
    usageEvents.push({
      tool: 'workbuddy',
      sessionId: rec.sid,
      rawModel: rec.model,
      tsMs: rec.tsMs,
      inputUncached: rec.inp,
      cacheRead: rec.cr,
      cacheWrite: rec.cw,
      output: rec.out,
      reasoning: rec.reasoning,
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
    let topModel = 'workbuddy/unknown';
    let topCount = -1;
    for (const [m, c] of counts.entries()) {
      if (c > topCount) {
        topCount = c;
        topModel = m;
      }
    }
    for (const tsMs of timestamps) {
      turnEvents.push({ tool: 'workbuddy', sessionId: sid, rawModel: topModel, tsMs });
    }
  }

  return { usageEvents, turnEvents };
}

export function getDefaultWorkBuddyRoots(): string[] {
  const roots: string[] = [];
  if (process.env.WORKBUDDY_CONFIG_DIR) {
    roots.push(path.join(process.env.WORKBUDDY_CONFIG_DIR, 'projects'));
  }
  const home = os.homedir();
  roots.push(path.join(home, '.workbuddy-ai', 'projects'));
  roots.push(path.join(home, '.workbuddy', 'projects'));
  return Array.from(new Set(roots));
}

export function collectWorkBuddy(
  range: DateRange,
  cache: IncrementalCache,
  roots = getDefaultWorkBuddyRoots(),
): ParsedSourceData {
  const usageEvents: UsageEvent[] = [];
  const turnEvents: TurnEvent[] = [];
  const seenFiles = new Set<string>();

  for (const root of roots) {
    const files = walkFiles(root, (_full, name) => name.endsWith('.jsonl'));
    for (const fp of files) {
      if (seenFiles.has(fp)) continue;
      seenFiles.add(fp);

      let st: fs.Stats;
      try {
        st = fs.statSync(fp);
      } catch {
        continue;
      }
      if (st.mtimeMs < range.startMs - 86_400_000) continue;

      const parsed = cache.getOrParse('workbuddy', fp, st.mtimeMs, st.size, () => {
        const content = fs.readFileSync(fp, 'utf8');
        return parseWorkBuddyJsonl(content, path.basename(fp, '.jsonl'));
      });

      for (const e of parsed.usageEvents) {
        if (e.tsMs >= range.startMs && e.tsMs < range.endMs) usageEvents.push(e);
      }
      for (const t of parsed.turnEvents) {
        if (t.tsMs >= range.startMs && t.tsMs < range.endMs) turnEvents.push(t);
      }
    }
  }

  return { usageEvents, turnEvents };
}
