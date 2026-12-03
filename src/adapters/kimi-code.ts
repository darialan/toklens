import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncrementalCache } from '../cache/store.js';
import { parseTimestampMs } from '../time.js';
import type { DateRange, ParsedSourceData, TurnEvent, UsageEvent } from '../types.js';
import { walkFiles } from './fs-utils.js';

function detectKimiSessionModel(wirePath: string): string {
  // Check state.json / metadata.json up to 2 directories above wire.jsonl
  let dir = path.dirname(wirePath);
  for (let depth = 0; depth < 3; depth++) {
    for (const name of ['state.json', 'metadata.json']) {
      const p = path.join(dir, name);
      if (!fs.existsSync(p)) continue;
      try {
        const d = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
        const m =
          (typeof d.model === 'string' && d.model) ||
          (typeof d.model_name === 'string' && d.model_name) ||
          (typeof d.modelId === 'string' && d.modelId);
        if (m) return m;
      } catch {
        // ignore
      }
    }
    dir = path.dirname(dir);
  }
  return 'kimi/kimi-k3';
}

/**
 * Parses Kimi Code CLI (`kimi-cli`) `wire.jsonl` event streams.
 * Standard StatusUpdate format:
 * { timestamp: 1770983427.123, message: { type: "StatusUpdate", payload: { message_id, token_usage: { input_other, input_cache_read, input_cache_creation, output } } } }
 */
export function parseKimiWireJsonl(
  content: string,
  sessionId: string,
  defaultModel = 'kimi/kimi-k3',
): ParsedSourceData {
  const usageByMsgId = new Map<string, UsageEvent>();
  const rawTurns: Array<{ tsMs: number; model: string }> = [];
  let activeModel = defaultModel;

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const tsMs = parseTimestampMs(d.timestamp ?? d.ts);
    if (tsMs === null) continue;

    const msg = (d.message as Record<string, unknown> | undefined) ?? d;
    const msgType = typeof msg.type === 'string' ? msg.type : '';
    const payload = (msg.payload as Record<string, unknown> | undefined) ?? msg;

    if (typeof payload.model === 'string' && payload.model) {
      activeModel = payload.model;
    }

    if (msgType === 'TurnBegin' || msgType === 'UserMessage') {
      rawTurns.push({ tsMs, model: activeModel });
      continue;
    }

    if (msgType === 'StatusUpdate' || msgType === 'UsageRecord' || payload.token_usage || payload.usage) {
      const tu =
        (payload.token_usage as Record<string, unknown> | undefined) ??
        (payload.usage as Record<string, unknown> | undefined);
      if (!tu || typeof tu !== 'object') continue;

      const inp = Number(tu.input_other ?? tu.inputOther ?? tu.input_tokens ?? 0) || 0;
      const cr = Number(tu.input_cache_read ?? tu.inputCacheRead ?? tu.cache_read_input_tokens ?? 0) || 0;
      const cw = Number(tu.input_cache_creation ?? tu.inputCacheCreation ?? tu.cache_creation_input_tokens ?? 0) || 0;
      const out = Number(tu.output ?? tu.output_tokens ?? 0) || 0;

      if (inp === 0 && cr === 0 && cw === 0 && out === 0) continue;

      const mid =
        (typeof payload.message_id === 'string' && payload.message_id) ||
        (typeof payload.id === 'string' && payload.id) ||
        `${tsMs}-${usageByMsgId.size}`;

      const prev = usageByMsgId.get(mid);
      if (!prev || out >= prev.output) {
        usageByMsgId.set(mid, {
          tool: 'kimi-code',
          sessionId,
          rawModel: activeModel,
          tsMs,
          inputUncached: inp,
          cacheRead: cr,
          cacheWrite: cw,
          output: out,
          reasoning: 0,
        });
      }
    }
  }

  const turnEvents: TurnEvent[] = rawTurns.map((t) => ({
    tool: 'kimi-code',
    sessionId,
    rawModel: t.model,
    tsMs: t.tsMs,
  }));

  return { usageEvents: Array.from(usageByMsgId.values()), turnEvents };
}

export function getDefaultKimiRoots(): string[] {
  const home = os.homedir();
  const roots: string[] = [];
  if (process.env.KIMI_CODE_HOME) {
    roots.push(path.join(process.env.KIMI_CODE_HOME, 'sessions'));
  }
  roots.push(path.join(home, '.kimi-code', 'sessions'));
  roots.push(path.join(home, '.kimi', 'sessions'));
  return Array.from(new Set(roots));
}

export function collectKimiCode(
  range: DateRange,
  cache: IncrementalCache,
  roots = getDefaultKimiRoots(),
): ParsedSourceData {
  const seenReal = new Set<string>();
  const files: string[] = [];

  for (const r of roots) {
    for (const fp of walkFiles(r, (_full, name) => name === 'wire.jsonl')) {
      let rp: string;
      try {
        rp = fs.realpathSync(fp);
      } catch {
        rp = fp;
      }
      if (!seenReal.has(rp)) {
        seenReal.add(rp);
        files.push(fp);
      }
    }
  }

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

    // Session ID is usually 2-3 dirs above agent/main/wire.jsonl
    const parts = fp.split(path.sep);
    const sessionsIdx = parts.lastIndexOf('sessions');
    const sessionId =
      sessionsIdx >= 0 && parts.length > sessionsIdx + 2
        ? parts[sessionsIdx + 2]!
        : path.basename(path.dirname(fp));

    const parsed = cache.getOrParse('kimi-code', fp, st.mtimeMs, st.size, () => {
      const content = fs.readFileSync(fp, 'utf8');
      const defaultModel = detectKimiSessionModel(fp);
      return parseKimiWireJsonl(content, sessionId, defaultModel);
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
