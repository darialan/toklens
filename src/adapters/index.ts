import type { IncrementalCache } from '../cache/store.js';
import type { DateRange, ParsedSourceData, ToolName } from '../types.js';
import { collectAntigravity } from './antigravity.js';
import { collectClaudeCode } from './claude-code.js';
import { collectCodex } from './codex.js';
import { collectMiniMaxMavis } from './minimax-mavis.js';
import { collectOpenCode } from './opencode.js';

export const ALL_TOOLS: ToolName[] = [
  'claude-code',
  'codex',
  'opencode',
  'minimax-mavis',
  'antigravity',
];

export function normalizeToolName(raw: string): ToolName | null {
  const s = raw.trim().toLowerCase().replace(/_/g, '-');
  if (s === 'claude' || s === 'claude-code' || s === 'cc') return 'claude-code';
  if (s === 'codex') return 'codex';
  if (s === 'opencode' || s === 'oc') return 'opencode';
  if (s === 'minimax' || s === 'minimax-mavis' || s === 'mavis') return 'minimax-mavis';
  if (s === 'antigravity' || s === 'ag') return 'antigravity';
  return null;
}

export function collectAllSources(
  range: DateRange,
  cache: IncrementalCache,
  enabledTools: ToolName[] = ALL_TOOLS,
): ParsedSourceData {
  const usageEvents = [];
  const turnEvents = [];

  for (const tool of enabledTools) {
    let data: ParsedSourceData;
    switch (tool) {
      case 'claude-code':
        data = collectClaudeCode(range, cache);
        break;
      case 'codex':
        data = collectCodex(range, cache);
        break;
      case 'opencode':
        data = collectOpenCode(range);
        break;
      case 'minimax-mavis':
        data = collectMiniMaxMavis(range);
        break;
      case 'antigravity':
        data = collectAntigravity(range, cache);
        break;
      default:
        data = { usageEvents: [], turnEvents: [] };
    }
    usageEvents.push(...data.usageEvents);
    turnEvents.push(...data.turnEvents);
  }

  return { usageEvents, turnEvents };
}
