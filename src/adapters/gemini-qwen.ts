import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncrementalCache } from '../cache/store.js';
import { parseTimestampMs } from '../time.js';
import type { DateRange, ParsedSourceData, ToolName, TurnEvent, UsageEvent } from '../types.js';
import { walkFiles } from './fs-utils.js';

/**
 * Parses Gemini CLI & Qwen Code session files (`.json` and `.jsonl`).
 * Verified against real Gemini CLI logs:
 * { type: "gemini", timestamp, model, tokens: { input: 9607, output: 51, cached: 3187, thoughts: 121, tool: 0, total: 9779 } }
 * Note: `input` INCLUDES `cached` (9607 + 51 + 121 = 9779), and `thoughts` are billed as output tokens.
 */
export function parseGeminiFamilySession(
  content: string,
  isJsonl: boolean,
  tool: Extract<ToolName, 'gemini-cli' | 'qwen-code'>,
  fallbackSessionId: string,
): ParsedSourceData {
  let sid = fallbackSessionId;
  const items: Array<Record<string, unknown>> = [];

  if (isJsonl) {
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        items.push(JSON.parse(trimmed) as Record<string, unknown>);
      } catch {
        continue;
      }
    }
  } else {
    try {
      const root = JSON.parse(content) as Record<string, unknown>;
      if (typeof root.sessionId === 'string' && root.sessionId) sid = root.sessionId;
      if (Array.isArray(root.messages)) {
        for (const m of root.messages) {
          if (m && typeof m === 'object') items.push(m as Record<string, unknown>);
        }
      }
    } catch {
      return { usageEvents: [], turnEvents: [] };
    }
  }

  const usageEvents: UsageEvent[] = [];
  const rawTurns: Array<{ tsMs: number; model: string }> = [];
  let activeModel = tool === 'gemini-cli' ? 'gemini/unknown' : 'qwen/unknown';

  for (const item of items) {
    if (typeof item.sessionId === 'string' && item.sessionId) {
      sid = item.sessionId;
    }

    const tsMs = parseTimestampMs(item.timestamp ?? item.ts);
    if (tsMs === null) continue;

    const tp = String(item.type ?? item.role ?? '').toLowerCase();
    if (tp === 'user') {
      rawTurns.push({ tsMs, model: activeModel });
      continue;
    }

    const tokens =
      (item.tokens as Record<string, unknown> | undefined) ??
      (item.usage as Record<string, unknown> | undefined) ??
      ((item.message as Record<string, unknown> | undefined)?.usage as Record<string, unknown> | undefined);

    if (!tokens || typeof tokens !== 'object') continue;

    const model =
      (typeof item.model === 'string' && item.model) ||
      (typeof (item.message as Record<string, unknown> | undefined)?.model === 'string' &&
        String((item.message as Record<string, unknown>).model)) ||
      activeModel;
    if (model !== activeModel) activeModel = model;

    const inpTotal = Number(tokens.input ?? tokens.input_tokens ?? tokens.prompt_tokens ?? 0) || 0;
    const cached = Number(tokens.cached ?? tokens.cache_read_input_tokens ?? tokens.cached_tokens ?? 0) || 0;
    const cw = Number(tokens.cache_creation_input_tokens ?? 0) || 0;
    const out = Number(tokens.output ?? tokens.output_tokens ?? tokens.completion_tokens ?? 0) || 0;
    const thoughts = Number(tokens.thoughts ?? tokens.reasoning_tokens ?? 0) || 0;

    // Gemini CLI `input` includes `cached`
    const uncached = tokens.input !== undefined || tokens.prompt_tokens !== undefined
      ? Math.max(0, inpTotal - cached - cw)
      : inpTotal;

    if (uncached === 0 && cached === 0 && cw === 0 && out === 0 && thoughts === 0) continue;

    usageEvents.push({
      tool,
      sessionId: sid,
      rawModel: model,
      tsMs,
      inputUncached: uncached,
      cacheRead: cached,
      cacheWrite: cw,
      output: out + thoughts,
      reasoning: thoughts,
    });
  }

  const turnEvents: TurnEvent[] = rawTurns.map((t) => ({
    tool,
    sessionId: sid,
    rawModel: t.model.endsWith('/unknown') ? activeModel : t.model,
    tsMs: t.tsMs,
  }));

  return { usageEvents, turnEvents };
}

function collectGeminiFamily(
  tool: Extract<ToolName, 'gemini-cli' | 'qwen-code'>,
  roots: string[],
  range: DateRange,
  cache: IncrementalCache,
): ParsedSourceData {
  const usageEvents: UsageEvent[] = [];
  const turnEvents: TurnEvent[] = [];

  for (const root of roots) {
    const files = walkFiles(root, (full, name) => {
      if (name.startsWith('session-') && (name.endsWith('.json') || name.endsWith('.jsonl'))) {
        return full.includes(`${path.sep}chats${path.sep}`);
      }
      if (tool === 'qwen-code' && name.endsWith('.jsonl') && full.includes(`${path.sep}projects${path.sep}`)) {
        return true;
      }
      return false;
    });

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
        return parseGeminiFamilySession(
          content,
          fp.endsWith('.jsonl'),
          tool,
          path.basename(fp),
        );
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

export function collectGeminiCli(
  range: DateRange,
  cache: IncrementalCache,
  roots = [path.join(os.homedir(), '.gemini', 'tmp')],
): ParsedSourceData {
  return collectGeminiFamily('gemini-cli', roots, range, cache);
}

export function getDefaultQwenRoots(): string[] {
  const base = process.env.QWEN_HOME || path.join(os.homedir(), '.qwen');
  return [path.join(base, 'tmp'), path.join(base, 'projects')];
}

export function collectQwenCode(
  range: DateRange,
  cache: IncrementalCache,
  roots = getDefaultQwenRoots(),
): ParsedSourceData {
  return collectGeminiFamily('qwen-code', roots, range, cache);
}
