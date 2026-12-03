import type { IncrementalCache } from '../cache/store.js';
import type { DateRange, ParsedSourceData, ToolName } from '../types.js';
import { collectAntigravity } from './antigravity.js';
import { collectClaudeCode } from './claude-code.js';
import { collectCodeBuddy } from './codebuddy.js';
import { collectCodex } from './codex.js';
import { collectDeepSeekHarness } from './deepseek-harness.js';
import { collectGeminiCli, collectQwenCode } from './gemini-qwen.js';
import { collectKimiCode } from './kimi-code.js';
import { collectMiniMaxMavis } from './minimax-mavis.js';
import { collectOpenCode } from './opencode.js';
import { collectOpenClaw, collectPi } from './pi-openclaw.js';
import { collectVsCodeCline } from './vscode-cline.js';
import { collectWorkBuddy } from './workbuddy.js';

export const ALL_TOOLS: ToolName[] = [
  'claude-code',
  'codex',
  'opencode',
  'minimax-mavis',
  'antigravity',
  'gemini-cli',
  'qwen-code',
  'kimi-code',
  'deepseek-harness',
  'codebuddy',
  'workbuddy',
  'pi',
  'openclaw',
  'vscode-cline',
];

export function normalizeToolName(raw: string): ToolName | null {
  const s = raw.trim().toLowerCase().replace(/_/g, '-');
  if (s === 'claude' || s === 'claude-code' || s === 'cc') return 'claude-code';
  if (s === 'codex') return 'codex';
  if (s === 'opencode' || s === 'oc') return 'opencode';
  if (s === 'minimax' || s === 'minimax-mavis' || s === 'mavis') return 'minimax-mavis';
  if (s === 'antigravity' || s === 'ag') return 'antigravity';
  if (s === 'gemini' || s === 'gemini-cli') return 'gemini-cli';
  if (s === 'qwen' || s === 'qwen-code') return 'qwen-code';
  if (s === 'kimi' || s === 'kimi-cli' || s === 'kimi-code') return 'kimi-code';
  if (s === 'dsh' || s === 'deepseek-harness' || s === 'harness') return 'deepseek-harness';
  if (s === 'codebuddy' || s === 'codebuddy-code' || s === 'cb') return 'codebuddy';
  if (s === 'workbuddy' || s === 'workbuddy-ai' || s === 'wb') return 'workbuddy';
  if (s === 'pi' || s === 'pi-coding-agent') return 'pi';
  if (s === 'openclaw' || s === 'claw') return 'openclaw';
  if (s === 'vscode' || s === 'vscode-cline' || s === 'cline' || s === 'roo' || s === 'roo-code' || s === 'kilo') {
    return 'vscode-cline';
  }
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
      case 'gemini-cli':
        data = collectGeminiCli(range, cache);
        break;
      case 'qwen-code':
        data = collectQwenCode(range, cache);
        break;
      case 'kimi-code':
        data = collectKimiCode(range, cache);
        break;
      case 'deepseek-harness':
        data = collectDeepSeekHarness(range, cache);
        break;
      case 'codebuddy':
        data = collectCodeBuddy(range, cache);
        break;
      case 'workbuddy':
        data = collectWorkBuddy(range, cache);
        break;
      case 'pi':
        data = collectPi(range, cache);
        break;
      case 'openclaw':
        data = collectOpenClaw(range, cache);
        break;
      case 'vscode-cline':
        data = collectVsCodeCline(range, cache);
        break;
      default:
        data = { usageEvents: [], turnEvents: [] };
    }
    usageEvents.push(...data.usageEvents);
    turnEvents.push(...data.turnEvents);
  }

  return { usageEvents, turnEvents };
}
