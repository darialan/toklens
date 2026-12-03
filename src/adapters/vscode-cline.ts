import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncrementalCache } from '../cache/store.js';
import { parseTimestampMs } from '../time.js';
import type { DateRange, ParsedSourceData, TurnEvent, UsageEvent } from '../types.js';

const CLINE_EXTENSION_IDS: Array<{ extId: string; channel: string }> = [
  { extId: 'saoudrizwan.claude-dev', channel: 'cline' },
  { extId: 'rooveterinaryinc.roo-cline', channel: 'roo-code' },
  { extId: 'kilocode.kilo-code', channel: 'kilo-code' },
];

export function getDefaultVsCodeGlobalStorageDirs(): string[] {
  const home = os.homedir();
  const editors = ['Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'VSCodium'];
  const bases: string[] = [];

  if (process.platform === 'darwin') {
    for (const ed of editors) {
      bases.push(path.join(home, 'Library', 'Application Support', ed, 'User', 'globalStorage'));
    }
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    for (const ed of editors) {
      bases.push(path.join(appData, ed, 'User', 'globalStorage'));
    }
  } else {
    const cfg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    for (const ed of editors) {
      bases.push(path.join(cfg, ed, 'User', 'globalStorage'));
    }
  }
  return bases;
}

function detectModelFromTaskDir(taskDir: string): string | null {
  for (const metaName of ['task_metadata.json', 'metadata.json']) {
    const p = path.join(taskDir, metaName);
    if (!fs.existsSync(p)) continue;
    try {
      const d = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
      if (typeof d.modelId === 'string' && d.modelId) return d.modelId;
      if (typeof d.model === 'string' && d.model) return d.model;
      const modelUsage = d.model_usage as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(modelUsage) && modelUsage.length > 0) {
        const last = modelUsage[modelUsage.length - 1];
        if (last && typeof last.model_id === 'string' && last.model_id) return last.model_id;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * Parses Cline / Roo Code / Kilo Code `ui_messages.json`.
 * Each API call is stored in an entry with `say === "api_req_started"` whose `text`
 * is a JSON string containing `{ tokensIn, tokensOut, cacheWrites, cacheReads, cost, modelId? }`.
 */
export function parseClineUiMessages(
  content: string,
  taskId: string,
  channel: string,
  fallbackModel = 'unknown',
): ParsedSourceData {
  let messages: Array<Record<string, unknown>>;
  try {
    const parsed = JSON.parse(content);
    if (!Array.isArray(parsed)) return { usageEvents: [], turnEvents: [] };
    messages = parsed as Array<Record<string, unknown>>;
  } catch {
    return { usageEvents: [], turnEvents: [] };
  }

  const usageEvents: UsageEvent[] = [];
  const rawTurns: Array<{ tsMs: number; model: string }> = [];
  let activeModel = fallbackModel;

  for (const m of messages) {
    const tsMs = parseTimestampMs(m.ts ?? m.timestamp);
    if (tsMs === null) continue;

    if (m.type === 'say' && (m.say === 'task' || m.say === 'user_feedback')) {
      rawTurns.push({ tsMs, model: activeModel });
      continue;
    }

    if (m.type === 'say' && m.say === 'api_req_started' && typeof m.text === 'string') {
      let info: Record<string, unknown>;
      try {
        info = JSON.parse(m.text) as Record<string, unknown>;
      } catch {
        continue;
      }

      const inp = Number(info.tokensIn ?? 0) || 0;
      const out = Number(info.tokensOut ?? 0) || 0;
      const cr = Number(info.cacheReads ?? 0) || 0;
      const cw = Number(info.cacheWrites ?? 0) || 0;
      if (inp === 0 && out === 0 && cr === 0 && cw === 0) continue;

      const modelId =
        (typeof info.modelId === 'string' && info.modelId) ||
        (typeof info.model === 'string' && info.model) ||
        activeModel;
      if (modelId !== 'unknown') activeModel = modelId;

      const rawModel = modelId.includes('/') ? modelId : `${channel}/${modelId}`;
      usageEvents.push({
        tool: 'vscode-cline',
        sessionId: `${channel}:${taskId}`,
        rawModel,
        tsMs,
        inputUncached: inp,
        cacheRead: cr,
        cacheWrite: cw,
        output: out,
        reasoning: 0,
      });
    }
  }

  const turnEvents: TurnEvent[] = rawTurns.map((t) => {
    const m = t.model === 'unknown' ? activeModel : t.model;
    return {
      tool: 'vscode-cline',
      sessionId: `${channel}:${taskId}`,
      rawModel: m.includes('/') ? m : `${channel}/${m}`,
      tsMs: t.tsMs,
    };
  });

  return { usageEvents, turnEvents };
}

export function collectVsCodeCline(
  range: DateRange,
  cache: IncrementalCache,
  globalStorageDirs = getDefaultVsCodeGlobalStorageDirs(),
): ParsedSourceData {
  const usageEvents: UsageEvent[] = [];
  const turnEvents: TurnEvent[] = [];

  for (const gsDir of globalStorageDirs) {
    if (!fs.existsSync(gsDir)) continue;
    for (const { extId, channel } of CLINE_EXTENSION_IDS) {
      const tasksDir = path.join(gsDir, extId, 'tasks');
      if (!fs.existsSync(tasksDir)) continue;

      let taskEntries: fs.Dirent[];
      try {
        taskEntries = fs.readdirSync(tasksDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const ent of taskEntries) {
        if (!ent.isDirectory()) continue;
        const taskDir = path.join(tasksDir, ent.name);
        const uiPath = path.join(taskDir, 'ui_messages.json');
        let st: fs.Stats;
        try {
          st = fs.statSync(uiPath);
        } catch {
          continue;
        }
        if (st.mtimeMs < range.startMs - 86_400_000) continue;

        const parsed = cache.getOrParse('vscode-cline', uiPath, st.mtimeMs, st.size, () => {
          const content = fs.readFileSync(uiPath, 'utf8');
          const fallbackModel = detectModelFromTaskDir(taskDir) ?? 'unknown';
          return parseClineUiMessages(content, ent.name, channel, fallbackModel);
        });

        for (const e of parsed.usageEvents) {
          if (e.tsMs >= range.startMs && e.tsMs < range.endMs) usageEvents.push(e);
        }
        for (const t of parsed.turnEvents) {
          if (t.tsMs >= range.startMs && t.tsMs < range.endMs) turnEvents.push(t);
        }
      }
    }
  }

  return { usageEvents, turnEvents };
}
