import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DateRange, ParsedSourceData, TurnEvent, UsageEvent } from '../types.js';

export function getDefaultMiniMaxDbPath(): string {
  return path.join(os.homedir(), '.minimax', 'v2', 'sqlite', 'runtime-state.sqlite');
}

export function collectMiniMaxMavis(
  range: DateRange,
  dbPath = getDefaultMiniMaxDbPath(),
): ParsedSourceData {
  if (!fs.existsSync(dbPath)) {
    return { usageEvents: [], turnEvents: [] };
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  const usageEvents: UsageEvent[] = [];
  const turnEvents: TurnEvent[] = [];

  try {
    const tables = new Set(
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{
          name: string;
        }>
      ).map((r) => r.name),
    );
    if (!tables.has('local_runtime_token_usage')) {
      return { usageEvents, turnEvents };
    }

    const sessModel = new Map<string, string>();
    if (tables.has('local_runtime_sessions')) {
      const srows = db
        .prepare('SELECT session_id, extra_data_json FROM local_runtime_sessions')
        .all() as Array<{ session_id: string; extra_data_json: string | null }>;
      for (const r of srows) {
        if (!r.extra_data_json) continue;
        try {
          const d = JSON.parse(r.extra_data_json) as Record<string, unknown>;
          const m =
            (typeof d.effectiveModel === 'string' && d.effectiveModel) ||
            (typeof d.model === 'string' && d.model) ||
            'minimax/unknown';
          sessModel.set(r.session_id, m);
        } catch {
          sessModel.set(r.session_id, 'minimax/unknown');
        }
      }
    }

    const rows = db
      .prepare(
        `SELECT session_id, model, ts, input_tokens, output_tokens, reasoning_tokens,
                cache_read_tokens, cache_write_tokens
         FROM local_runtime_token_usage
         WHERE ts >= ? AND ts < ?`,
      )
      .all(range.startMs, range.endMs) as Array<{
      session_id: string;
      model: string | null;
      ts: number;
      input_tokens: number | null;
      output_tokens: number | null;
      reasoning_tokens: number | null;
      cache_read_tokens: number | null;
      cache_write_tokens: number | null;
    }>;

    const activeSessions = new Set<string>();
    for (const r of rows) {
      const rawModel = r.model || sessModel.get(r.session_id) || 'minimax/unknown';
      const out = Number(r.output_tokens ?? 0) || 0;
      const reas = Number(r.reasoning_tokens ?? 0) || 0;
      activeSessions.add(r.session_id);
      usageEvents.push({
        tool: 'minimax-mavis',
        sessionId: r.session_id,
        rawModel,
        tsMs: r.ts,
        inputUncached: Number(r.input_tokens ?? 0) || 0,
        cacheRead: Number(r.cache_read_tokens ?? 0) || 0,
        cacheWrite: Number(r.cache_write_tokens ?? 0) || 0,
        output: out + reas,
        reasoning: reas,
      });
    }

    if (tables.has('local_runtime_turn_ingress')) {
      const trows = db
        .prepare(
          'SELECT session_id, accepted_at_ms FROM local_runtime_turn_ingress WHERE accepted_at_ms >= ? AND accepted_at_ms < ?',
        )
        .all(range.startMs, range.endMs) as Array<{
        session_id: string;
        accepted_at_ms: number;
      }>;
      for (const tr of trows) {
        if (!activeSessions.has(tr.session_id)) continue;
        turnEvents.push({
          tool: 'minimax-mavis',
          sessionId: tr.session_id,
          rawModel: sessModel.get(tr.session_id) || 'minimax/unknown',
          tsMs: tr.accepted_at_ms,
        });
      }
    }
  } finally {
    db.close();
  }

  return { usageEvents, turnEvents };
}
