import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncrementalCache } from '../cache/store.js';
import { parseTimestampMs } from '../time.js';
import type { DateRange, ParsedSourceData, ToolName, TurnEvent, UsageEvent } from '../types.js';
import { walkFiles } from './fs-utils.js';

/**
 * Parses Pi Coding Agent & OpenClaw JSONL tree sessions.
 * Format:
 * - Header: { type: "session", id, timestamp, cwd }
 * - Model change: { type: "model_change", provider, modelId }
 * - Message: { type: "message", timestamp, message: { role, provider, model, usage: { input, output, cacheRead, cacheWrite } } }
 */
export function parsePiSessionJsonl(
  content: string,
  tool: Extract<ToolName, 'pi' | 'openclaw'>,
  fallbackSessionId: string,
): ParsedSourceData {
  let sid = fallbackSessionId;
  let activeModel = 'unknown';
  const usageEvents: UsageEvent[] = [];
  const rawTurns: Array<{ tsMs: number; model: string }> = [];

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const tp = d.type;
    if (tp === 'session') {
      if (typeof d.id === 'string' && d.id) sid = d.id;
      continue;
    }

    if (tp === 'model_change') {
      const prov = typeof d.provider === 'string' ? d.provider : '';
      const mid =
        (typeof d.modelId === 'string' && d.modelId) ||
        (typeof d.model === 'string' && d.model) ||
        '';
      if (mid) activeModel = prov ? `${prov}/${mid}` : mid;
      continue;
    }

    if (tp === 'message' || tp === 'message_end') {
      const msg = (d.message as Record<string, unknown> | undefined) ?? d;
      const role = msg.role;
      const tsMs = parseTimestampMs(d.timestamp ?? msg.timestamp);
      if (tsMs === null) continue;

      if (role === 'user') {
        rawTurns.push({ tsMs, model: activeModel });
      } else if (role === 'assistant') {
        const usage = msg.usage as Record<string, unknown> | undefined;
        if (!usage || typeof usage !== 'object') continue;

        const prov = typeof msg.provider === 'string' ? msg.provider : '';
        const mid =
          (typeof msg.model === 'string' && msg.model) ||
          (typeof msg.modelId === 'string' && msg.modelId) ||
          '';
        const rawModel = mid ? (prov ? `${prov}/${mid}` : mid) : activeModel;
        if (rawModel !== 'unknown') activeModel = rawModel;

        const inp = Number(usage.input ?? usage.inputTokens ?? usage.input_tokens ?? 0) || 0;
        const out = Number(usage.output ?? usage.outputTokens ?? usage.output_tokens ?? 0) || 0;
        const reas = Number(usage.reasoning ?? usage.reasoningTokens ?? 0) || 0;
        const cr = Number(usage.cacheRead ?? usage.cache_read ?? usage.cache_read_input_tokens ?? 0) || 0;
        const cw = Number(usage.cacheWrite ?? usage.cache_write ?? usage.cache_creation_input_tokens ?? 0) || 0;

        if (inp === 0 && out === 0 && cr === 0 && cw === 0 && reas === 0) continue;

        usageEvents.push({
          tool,
          sessionId: sid,
          rawModel,
          tsMs,
          inputUncached: inp,
          cacheRead: cr,
          cacheWrite: cw,
          output: out + reas,
          reasoning: reas,
        });
      }
    }
  }

  const turnEvents: TurnEvent[] = rawTurns.map((t) => ({
    tool,
    sessionId: sid,
    rawModel: t.model === 'unknown' ? activeModel : t.model,
    tsMs: t.tsMs,
  }));

  return { usageEvents, turnEvents };
}

export function getDefaultPiSessionsDir(): string {
  if (process.env.PI_CODING_AGENT_SESSION_DIR) {
    return process.env.PI_CODING_AGENT_SESSION_DIR;
  }
  if (process.env.PI_CODING_AGENT_DIR) {
    return path.join(process.env.PI_CODING_AGENT_DIR, 'sessions');
  }
  return path.join(os.homedir(), '.pi', 'agent', 'sessions');
}

export function getDefaultOpenClawAgentsDir(): string {
  const base = process.env.OPENCLAW_STATE_DIR || path.join(os.homedir(), '.openclaw');
  return path.join(base, 'agents');
}

function collectPiFamily(
  tool: Extract<ToolName, 'pi' | 'openclaw'>,
  rootDir: string,
  range: DateRange,
  cache: IncrementalCache,
): ParsedSourceData {
  const files = walkFiles(rootDir, (full, name) => {
    if (!name.endsWith('.jsonl')) return false;
    if (tool === 'openclaw') {
      return full.includes(`${path.sep}sessions${path.sep}`);
    }
    return true;
  });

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

    const parsed = cache.getOrParse(tool, fp, st.mtimeMs, st.size, () => {
      const content = fs.readFileSync(fp, 'utf8');
      return parsePiSessionJsonl(content, tool, path.basename(fp, '.jsonl'));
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

export function collectPi(
  range: DateRange,
  cache: IncrementalCache,
  sessionsDir = getDefaultPiSessionsDir(),
): ParsedSourceData {
  return collectPiFamily('pi', sessionsDir, range, cache);
}

export function collectOpenClaw(
  range: DateRange,
  cache: IncrementalCache,
  agentsDir = getDefaultOpenClawAgentsDir(),
): ParsedSourceData {
  return collectPiFamily('openclaw', agentsDir, range, cache);
}
