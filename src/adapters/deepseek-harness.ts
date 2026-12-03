import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncrementalCache } from '../cache/store.js';
import { parseTimestampMs } from '../time.js';
import type { DateRange, ParsedSourceData, TurnEvent, UsageEvent } from '../types.js';
import { isZstdPath, readTextMaybeZstd, walkFiles } from './fs-utils.js';

function extractUsageObj(d: Record<string, unknown>): Record<string, unknown> | null {
  const candidates = [
    d.usage,
    d.tokenUsage,
    (d.payload as Record<string, unknown> | undefined)?.usage,
    (d.payload as Record<string, unknown> | undefined)?.tokenUsage,
    (d.data as Record<string, unknown> | undefined)?.usage,
    (d.data as Record<string, unknown> | undefined)?.tokenUsage,
    (d.message as Record<string, unknown> | undefined)?.usage,
    (d.response as Record<string, unknown> | undefined)?.usage,
  ];
  for (const c of candidates) {
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      return c as Record<string, unknown>;
    }
  }
  return null;
}

function extractModelFromRecord(d: Record<string, unknown>): string | null {
  const candidates = [
    d.model,
    d.modelId,
    (d.payload as Record<string, unknown> | undefined)?.model,
    (d.payload as Record<string, unknown> | undefined)?.modelId,
    (d.data as Record<string, unknown> | undefined)?.model,
    (d.data as Record<string, unknown> | undefined)?.modelId,
    (d.message as Record<string, unknown> | undefined)?.model,
    (d.meta as Record<string, unknown> | undefined)?.model,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
    if (c && typeof c === 'object') {
      const obj = c as Record<string, unknown>;
      const id = typeof obj.id === 'string' ? obj.id : typeof obj.model === 'string' ? obj.model : '';
      const prov = typeof obj.provider === 'string' ? obj.provider : typeof obj.providerID === 'string' ? obj.providerID : '';
      if (id) return prov ? `${prov}/${id}` : id;
    }
  }
  return null;
}

/**
 * Parses DeepSeek Harness (`dsh`) session JSONL event streams (`session.v3.jsonl.zstd` / `session.jsonl.zstd`).
 * Supports authoritative fields (`uncachedInputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `outputTokens`)
 * as well as standard snake_case/camelCase usage fields.
 */
export function parseDeepSeekHarnessJsonl(content: string, sessionId: string): ParsedSourceData {
  const usageEvents: UsageEvent[] = [];
  const rawTurns: Array<{ tsMs: number; model: string }> = [];
  let activeModel = 'deepseek-flash';
  const seenIds = new Set<string>();

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const foundModel = extractModelFromRecord(d);
    if (foundModel) activeModel = foundModel;

    const tsMs = parseTimestampMs(
      d.timestamp ??
        d.ts ??
        d.createdAt ??
        d.created_at ??
        (d.payload as Record<string, unknown> | undefined)?.timestamp,
    );
    if (tsMs === null) continue;

    const tp = String(d.type ?? d.kind ?? '').toLowerCase();
    const role = String(d.role ?? (d.message as Record<string, unknown> | undefined)?.role ?? '').toLowerCase();

    if (tp === 'user_input' || tp === 'turn_start' || (tp === 'message' && role === 'user')) {
      rawTurns.push({ tsMs, model: activeModel });
    }

    const usage = extractUsageObj(d);
    if (!usage) continue;

    const dedupeId =
      (typeof d.id === 'string' && d.id) ||
      (typeof d.eventId === 'string' && d.eventId) ||
      (typeof d.requestId === 'string' && d.requestId) ||
      null;
    if (dedupeId && seenIds.has(dedupeId)) continue;
    if (dedupeId) seenIds.add(dedupeId);

    const cr =
      Number(
        usage.cacheReadTokens ??
          usage.cache_read_tokens ??
          usage.cache_read_input_tokens ??
          usage.prompt_cache_hit_tokens ??
          0,
      ) || 0;
    const cw =
      Number(usage.cacheWriteTokens ?? usage.cache_write_tokens ?? usage.cache_creation_input_tokens ?? 0) || 0;

    let inp: number;
    if (usage.uncachedInputTokens !== undefined || usage.prompt_cache_miss_tokens !== undefined) {
      inp = Number(usage.uncachedInputTokens ?? usage.prompt_cache_miss_tokens ?? 0) || 0;
    } else if (usage.inputTokens !== undefined || usage.input_tokens !== undefined) {
      const rawIn = Number(usage.inputTokens ?? usage.input_tokens ?? 0) || 0;
      const rawTotal = Number(usage.totalTokens ?? usage.total_tokens ?? 0) || 0;
      const outCheck = Number(usage.outputTokens ?? usage.output_tokens ?? 0) || 0;
      // If inputTokens + outputTokens == totalTokens and cr > 0, inputTokens includes cacheReadTokens
      if (rawTotal > 0 && cr > 0 && Math.abs(rawIn + outCheck - rawTotal) <= 2) {
        inp = Math.max(0, rawIn - cr - cw);
      } else {
        inp = rawIn;
      }
    } else {
      const promptRaw = Number(usage.prompt_tokens ?? usage.promptTokens ?? 0) || 0;
      inp = Math.max(0, promptRaw - cr - cw);
    }

    const out = Number(usage.outputTokens ?? usage.output_tokens ?? usage.completion_tokens ?? 0) || 0;
    const reas = Number(usage.reasoningTokens ?? usage.reasoning_tokens ?? 0) || 0;

    if (inp === 0 && cr === 0 && cw === 0 && out === 0) continue;

    usageEvents.push({
      tool: 'deepseek-harness',
      sessionId,
      rawModel: activeModel,
      tsMs,
      inputUncached: inp,
      cacheRead: cr,
      cacheWrite: cw,
      output: out,
      reasoning: reas,
    });
  }

  const turnEvents: TurnEvent[] = rawTurns.map((t) => ({
    tool: 'deepseek-harness',
    sessionId,
    rawModel: t.model,
    tsMs: t.tsMs,
  }));

  return { usageEvents, turnEvents };
}

export function getDefaultDshHome(): string {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

export function collectDeepSeekHarness(
  range: DateRange,
  cache: IncrementalCache,
  dshHome = getDefaultDshHome(),
): ParsedSourceData {
  const sessionsDir = path.join(dshHome, 'sessions');
  const files = walkFiles(
    sessionsDir,
    (_full, name) =>
      name.endsWith('.jsonl.zstd') || name.endsWith('.jsonl.zst') || name.endsWith('.jsonl'),
  );

  // Deduplicate by directory + base stem if both compressed and uncompressed exist
  const byKey = new Map<string, string>();
  for (const fp of files) {
    const dir = path.dirname(fp);
    const bn = path.basename(fp);
    const stem = bn.replace(/\.zstd?$/, '');
    const key = path.join(dir, stem);
    const existing = byKey.get(key);
    if (!existing || (isZstdPath(existing) && !isZstdPath(fp))) {
      byKey.set(key, fp);
    }
  }

  const usageEvents: UsageEvent[] = [];
  const turnEvents: TurnEvent[] = [];

  for (const fp of byKey.values()) {
    let st: fs.Stats;
    try {
      st = fs.statSync(fp);
    } catch {
      continue;
    }
    if (st.mtimeMs < range.startMs - 86_400_000) continue;

    const sessionId = path.basename(path.dirname(fp)) || path.basename(fp);
    const parsed = cache.getOrParse('deepseek-harness', fp, st.mtimeMs, st.size, () => {
      const content = readTextMaybeZstd(fp);
      return parseDeepSeekHarnessJsonl(content, sessionId);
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
