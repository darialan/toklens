import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { IncrementalCache } from '../cache/store.js';
import { parseTimestampMs } from '../time.js';
import type { DateRange, ParsedSourceData, TurnEvent, UsageEvent } from '../types.js';

const MODEL_SELECTION_RE = /Model Selection`? from .*? to ([^.\n]+(?:\.\d+[^.\n]*)?)(?:\.\s|\.$|$)/;

export function extractAntigravityModelFromLine(line: string): string | null {
  if (!line.includes('Model Selection')) return null;
  const m = MODEL_SELECTION_RE.exec(line);
  return m?.[1]?.trim() ?? null;
}

export function parseAntigravityTranscript(
  content: string,
  conversationId: string,
  initialModel: string,
): ParsedSourceData {
  const usageEvents: UsageEvent[] = [];
  const turnEvents: TurnEvent[] = [];
  const lines = content.split('\n');

  let curModel = initialModel;
  if (curModel === 'Antigravity (unspecified)') {
    for (const line of lines) {
      const detected = extractAntigravityModelFromLine(line);
      if (detected) {
        curModel = detected;
        break;
      }
    }
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const switched = extractAntigravityModelFromLine(trimmed);
    if (switched) {
      curModel = switched;
    }

    let d: Record<string, unknown>;
    try {
      d = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const tsMs = parseTimestampMs(d.created_at);
    if (tsMs === null) continue;

    const tp = d.type;
    if (tp === 'USER_INPUT' && d.source === 'USER_EXPLICIT') {
      turnEvents.push({
        tool: 'antigravity',
        sessionId: conversationId,
        rawModel: curModel,
        tsMs,
      });
    } else if (tp === 'PLANNER_RESPONSE') {
      const inp = Number(d.input_tokens ?? 0) || 0;
      const cr = Number(d.cache_read_tokens ?? 0) || 0;
      const out = Number(d.output_tokens ?? 0) || 0;
      if (inp === 0 && cr === 0 && out === 0) continue;

      // Verified: Antigravity input_tokens is already uncached input, separate from cache_read_tokens
      usageEvents.push({
        tool: 'antigravity',
        sessionId: conversationId,
        rawModel: curModel,
        tsMs,
        inputUncached: inp,
        cacheRead: cr,
        cacheWrite: 0,
        output: out,
        reasoning: 0,
      });
    }
  }

  return { usageEvents, turnEvents };
}

export function getDefaultAntigravityDir(): string {
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

export function collectAntigravity(
  range: DateRange,
  cache: IncrementalCache,
  baseDir = getDefaultAntigravityDir(),
): ParsedSourceData {
  const brainDir = path.join(baseDir, 'brain');
  if (!fs.existsSync(brainDir)) {
    return { usageEvents: [], turnEvents: [] };
  }

  // Load parent conversation map so subagents inherit parent model when unspecified
  const parentMap = new Map<string, string>();
  const summaryDb = path.join(baseDir, 'conversation_summaries.db');
  if (fs.existsSync(summaryDb)) {
    try {
      const db = new DatabaseSync(summaryDb, { readOnly: true });
      const rows = db
        .prepare(
          "SELECT conversation_id, parent_conversation_id FROM conversation_summaries WHERE parent_conversation_id IS NOT NULL AND parent_conversation_id != ''",
        )
        .all() as Array<{ conversation_id: string; parent_conversation_id: string }>;
      for (const r of rows) {
        parentMap.set(r.conversation_id, r.parent_conversation_id);
      }
      db.close();
    } catch {
      // Ignore if db is temporarily locked or schema differs
    }
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return { usageEvents: [], turnEvents: [] };
  }

  // Collect candidate transcripts touched within/after range start
  const candidates: Array<{ cid: string; tf: string; st: fs.Stats }> = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const tf = path.join(brainDir, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
    let st: fs.Stats;
    try {
      st = fs.statSync(tf);
    } catch {
      continue;
    }
    if (st.mtimeMs < range.startMs - 86_400_000) continue;
    candidates.push({ cid: ent.name, tf, st });
  }

  // First pass (cached via same incremental store): parse transcripts with sentinel initial model
  const parsedByCid = new Map<string, ParsedSourceData>();
  const detectedFirstModel = new Map<string, string>();

  for (const { cid, tf, st } of candidates) {
    const parsed = cache.getOrParse('antigravity', tf, st.mtimeMs, st.size, () => {
      const content = fs.readFileSync(tf, 'utf8');
      return parseAntigravityTranscript(content, cid, 'Antigravity (unspecified)');
    });
    parsedByCid.set(cid, parsed);

    // Find first non-unspecified model for parent inheritance
    const firstNamed =
      parsed.usageEvents.find((e) => e.rawModel !== 'Antigravity (unspecified)')?.rawModel ??
      parsed.turnEvents.find((t) => t.rawModel !== 'Antigravity (unspecified)')?.rawModel;
    if (firstNamed) {
      detectedFirstModel.set(cid, firstNamed);
    }
  }

  const usageEvents: UsageEvent[] = [];
  const turnEvents: TurnEvent[] = [];

  const resolveInheritedModel = (cid: string): string | undefined => {
    const visited = new Set<string>([cid]);
    let cur = parentMap.get(cid);
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      const found = detectedFirstModel.get(cur);
      if (found) return found;
      cur = parentMap.get(cur);
    }
    return undefined;
  };

  for (const [cid, parsed] of parsedByCid.entries()) {
    const inherited = resolveInheritedModel(cid);

    for (const e of parsed.usageEvents) {
      if (e.tsMs < range.startMs || e.tsMs >= range.endMs) continue;
      if (e.rawModel === 'Antigravity (unspecified)' && inherited) {
        usageEvents.push({ ...e, rawModel: inherited });
      } else {
        usageEvents.push(e);
      }
    }
    for (const t of parsed.turnEvents) {
      if (t.tsMs < range.startMs || t.tsMs >= range.endMs) continue;
      if (t.rawModel === 'Antigravity (unspecified)' && inherited) {
        turnEvents.push({ ...t, rawModel: inherited });
      } else {
        turnEvents.push(t);
      }
    }
  }

  return { usageEvents, turnEvents };
}
