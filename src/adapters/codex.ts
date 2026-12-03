import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncrementalCache } from '../cache/store.js';
import { parseTimestampMs } from '../time.js';
import type { DateRange, ParsedSourceData, TurnEvent, UsageEvent } from '../types.js';
import { readTextMaybeZstd, walkFiles } from './fs-utils.js';

type TotalTuple = [number, number, number, number, number];

function sameTuple(a: TotalTuple | null, b: TotalTuple): boolean {
  return a !== null && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3] && a[4] === b[4];
}

export function parseCodexJsonlContent(content: string, fallbackSessionId: string): ParsedSourceData {
  let sid = fallbackSessionId;
  let currentModel = 'unknown';
  let prevTotal: TotalTuple | null = null;

  const usageEvents: UsageEvent[] = [];
  const rawTurns: Array<{ tsMs: number; model: string }> = [];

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

    const tp = d.type;
    const payload = d.payload as Record<string, unknown> | undefined;
    const tsMs = parseTimestampMs(d.timestamp);

    if (tp === 'session_meta' && payload && typeof payload === 'object') {
      if (typeof payload.id === 'string' && payload.id) {
        sid = payload.id;
      }
    } else if (tp === 'turn_context' && payload && typeof payload === 'object') {
      if (typeof payload.model === 'string' && payload.model) {
        currentModel = payload.model;
      }
    } else if (tp === 'event_msg' && payload && typeof payload === 'object') {
      const ptype = payload.type;
      if (ptype === 'task_started') {
        if (tsMs !== null) {
          rawTurns.push({ tsMs, model: currentModel });
        }
      } else if (ptype === 'token_count') {
        const info = payload.info as Record<string, unknown> | undefined;
        if (!info || typeof info !== 'object') continue;
        const tot = info.total_token_usage as Record<string, unknown> | undefined;
        const last = info.last_token_usage as Record<string, unknown> | undefined;
        if (!tot || typeof tot !== 'object') continue;

        const totKey: TotalTuple = [
          Number(tot.input_tokens ?? 0) || 0,
          Number(tot.cached_input_tokens ?? 0) || 0,
          Number(tot.cache_write_input_tokens ?? 0) || 0,
          Number(tot.output_tokens ?? 0) || 0,
          Number(tot.reasoning_output_tokens ?? 0) || 0,
        ];

        if (sameTuple(prevTotal, totKey)) continue;

        let dInTotal: number;
        let dCr: number;
        let dCw: number;
        let dOut: number;
        let dReas: number;

        if (prevTotal === null) {
          const src = last && typeof last === 'object' ? last : tot;
          dInTotal = Number(src.input_tokens ?? 0) || 0;
          dCr = Number(src.cached_input_tokens ?? 0) || 0;
          dCw = Number(src.cache_write_input_tokens ?? 0) || 0;
          dOut = Number(src.output_tokens ?? 0) || 0;
          dReas = Number(src.reasoning_output_tokens ?? 0) || 0;
        } else {
          dInTotal = totKey[0] - prevTotal[0];
          dCr = totKey[1] - prevTotal[1];
          dCw = totKey[2] - prevTotal[2];
          dOut = totKey[3] - prevTotal[3];
          dReas = totKey[4] - prevTotal[4];
          if (dInTotal < 0 || dOut < 0) {
            const src = last && typeof last === 'object' ? last : {};
            dInTotal = Number((src as Record<string, unknown>).input_tokens ?? 0) || 0;
            dCr = Number((src as Record<string, unknown>).cached_input_tokens ?? 0) || 0;
            dCw = Number((src as Record<string, unknown>).cache_write_input_tokens ?? 0) || 0;
            dOut = Number((src as Record<string, unknown>).output_tokens ?? 0) || 0;
            dReas = Number((src as Record<string, unknown>).reasoning_output_tokens ?? 0) || 0;
          }
        }
        prevTotal = totKey;

        if (tsMs !== null) {
          // Codex input_tokens includes cached_input_tokens and cache_write_input_tokens
          const uncachedIn = Math.max(0, dInTotal - dCr - dCw);
          usageEvents.push({
            tool: 'codex',
            sessionId: sid,
            rawModel: currentModel,
            tsMs,
            inputUncached: uncachedIn,
            cacheRead: Math.max(0, dCr),
            cacheWrite: Math.max(0, dCw),
            output: Math.max(0, dOut),
            reasoning: Math.max(0, dReas),
          });
        }
      }
    }
  }

  const turnEvents: TurnEvent[] = rawTurns.map((t) => ({
    tool: 'codex',
    sessionId: sid,
    rawModel: t.model === 'unknown' ? currentModel : t.model,
    tsMs: t.tsMs,
  }));

  return { usageEvents, turnEvents };
}

export function getDefaultCodexRoots(): string[] {
  const home = os.homedir();
  return [
    path.join(home, '.codex', 'sessions'),
    path.join(home, '.codex-a', 'sessions'),
    path.join(home, 'Library', 'Application Support', 'orca', 'codex-accounts'),
  ];
}

export function collectCodex(
  range: DateRange,
  cache: IncrementalCache,
  roots = getDefaultCodexRoots(),
): ParsedSourceData {
  // Deduplicate by stem (without .zst), preferring uncompressed .jsonl when both exist
  const byStem = new Map<string, string>();
  for (const root of roots) {
    const found = walkFiles(
      root,
      (_full, name) => name.endsWith('.jsonl') || name.endsWith('.jsonl.zst'),
    );
    for (const fp of found) {
      const bn = path.basename(fp);
      const stem = bn.endsWith('.zst') ? bn.slice(0, -4) : bn;
      const existing = byStem.get(stem);
      if (!existing) {
        byStem.set(stem, fp);
      } else if (existing.endsWith('.zst') && !fp.endsWith('.zst')) {
        byStem.set(stem, fp);
      }
    }
  }

  const usageEvents: UsageEvent[] = [];
  const turnEvents: TurnEvent[] = [];

  for (const fp of byStem.values()) {
    let st: fs.Stats;
    try {
      st = fs.statSync(fp);
    } catch {
      continue;
    }
    if (st.mtimeMs < range.startMs - 86_400_000) continue;

    const parsed = cache.getOrParse('codex', fp, st.mtimeMs, st.size, () => {
      const content = readTextMaybeZstd(fp);
      return parseCodexJsonlContent(content, path.basename(fp));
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
