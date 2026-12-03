import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DateRange, ParsedSourceData, TurnEvent, UsageEvent } from '../types.js';

export function getDefaultOpenCodeDbPath(): string {
  const unixPath = path.join(os.homedir(), '.local', 'share', 'opencode', 'opencode.db');
  if (fs.existsSync(unixPath)) return unixPath;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const winPath = path.join(process.env.LOCALAPPDATA, 'opencode', 'opencode.db');
    if (fs.existsSync(winPath)) return winPath;
  }
  return unixPath;
}

export function collectOpenCode(
  range: DateRange,
  dbPath = getDefaultOpenCodeDbPath(),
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

    const seenIds = new Set<string>();
    const sidModelCounts = new Map<string, Map<string, number>>();
    const userTurnsBySid = new Map<string, number[]>();

    const recordModel = (sid: string, model: string) => {
      let m = sidModelCounts.get(sid);
      if (!m) {
        m = new Map();
        sidModelCounts.set(sid, m);
      }
      m.set(model, (m.get(model) ?? 0) + 1);
    };

    if (tables.has('session_message')) {
      const rows = db
        .prepare(
          'SELECT id, session_id, type, time_created, data FROM session_message WHERE time_created >= ? AND time_created < ?',
        )
        .all(range.startMs, range.endMs) as Array<{
        id: string;
        session_id: string;
        type: string;
        time_created: number;
        data: string | null;
      }>;

      for (const row of rows) {
        seenIds.add(row.id);
        let d: Record<string, unknown> = {};
        if (row.data) {
          try {
            d = JSON.parse(row.data) as Record<string, unknown>;
          } catch {
            continue;
          }
        }
        if (row.type === 'user') {
          let arr = userTurnsBySid.get(row.session_id);
          if (!arr) {
            arr = [];
            userTurnsBySid.set(row.session_id, arr);
          }
          arr.push(row.time_created);
        } else if (row.type === 'assistant') {
          const toks = d.tokens as Record<string, unknown> | undefined;
          if (!toks || typeof toks !== 'object') continue;
          const m = d.model as Record<string, unknown> | string | undefined;
          let rawModel = 'unknown';
          if (m && typeof m === 'object') {
            const pid = typeof m.providerID === 'string' ? m.providerID : '';
            const mid = typeof m.id === 'string' ? m.id : 'unknown';
            rawModel = pid ? `${pid}/${mid}` : mid;
          } else if (typeof m === 'string' && m) {
            rawModel = m;
          }

          const inp = Number(toks.input ?? 0) || 0;
          const out = Number(toks.output ?? 0) || 0;
          const reas = Number(toks.reasoning ?? 0) || 0;
          const cacheObj = (toks.cache as Record<string, unknown> | undefined) ?? {};
          const cr = Number(cacheObj.read ?? 0) || 0;
          const cw = Number(cacheObj.write ?? 0) || 0;

          // Verified mathematically: OpenCode bills output + reasoning both at output token rate
          usageEvents.push({
            tool: 'opencode',
            sessionId: row.session_id,
            rawModel,
            tsMs: row.time_created,
            inputUncached: inp,
            cacheRead: cr,
            cacheWrite: cw,
            output: out + reas,
            reasoning: reas,
          });
          recordModel(row.session_id, rawModel);
        }
      }
    }

    // Legacy v1 `message` table (for historical ranges prior to session_message migration)
    if (tables.has('message')) {
      const rows = db
        .prepare(
          'SELECT id, session_id, time_created, data FROM message WHERE time_created >= ? AND time_created < ?',
        )
        .all(range.startMs, range.endMs) as Array<{
        id: string;
        session_id: string;
        time_created: number;
        data: string | null;
      }>;

      for (const row of rows) {
        if (seenIds.has(row.id) || !row.data) continue;
        let d: Record<string, unknown>;
        try {
          d = JSON.parse(row.data) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (d.role === 'user') {
          let arr = userTurnsBySid.get(row.session_id);
          if (!arr) {
            arr = [];
            userTurnsBySid.set(row.session_id, arr);
          }
          arr.push(row.time_created);
        } else if (d.role === 'assistant') {
          const toks = d.tokens as Record<string, unknown> | undefined;
          if (!toks || typeof toks !== 'object') continue;
          const pid = typeof d.providerID === 'string' ? d.providerID : '';
          const mid = typeof d.modelID === 'string' ? d.modelID : 'unknown';
          const rawModel = pid ? `${pid}/${mid}` : mid;

          const inp = Number(toks.input ?? 0) || 0;
          const out = Number(toks.output ?? 0) || 0;
          const reas = Number(toks.reasoning ?? 0) || 0;
          const cacheObj = (toks.cache as Record<string, unknown> | undefined) ?? {};
          const cr = Number(cacheObj.read ?? 0) || 0;
          const cw = Number(cacheObj.write ?? 0) || 0;

          usageEvents.push({
            tool: 'opencode',
            sessionId: row.session_id,
            rawModel,
            tsMs: row.time_created,
            inputUncached: inp,
            cacheRead: cr,
            cacheWrite: cw,
            output: out + reas,
            reasoning: reas,
          });
          recordModel(row.session_id, rawModel);
        }
      }
    }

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
          tool: 'opencode',
          sessionId: sid,
          rawModel: topModel,
          tsMs,
        });
      }
    }
  } finally {
    db.close();
  }

  return { usageEvents, turnEvents };
}
