import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import pc from 'picocolors';
import { getDefaultAntigravityDir } from './adapters/antigravity.js';
import { getDefaultCodeBuddyDir } from './adapters/codebuddy.js';
import { getDefaultCodexRoots } from './adapters/codex.js';
import { getDefaultDshHome } from './adapters/deepseek-harness.js';
import { getDefaultQwenRoots } from './adapters/gemini-qwen.js';
import { ALL_TOOLS, collectAllSources, normalizeToolName } from './adapters/index.js';
import { getDefaultKimiRoots } from './adapters/kimi-code.js';
import { getDefaultMiniMaxDbPath } from './adapters/minimax-mavis.js';
import { getDefaultOpenCodeDbPath } from './adapters/opencode.js';
import { getDefaultOpenClawAgentsDir, getDefaultPiSessionsDir } from './adapters/pi-openclaw.js';
import { getDefaultVsCodeGlobalStorageDirs } from './adapters/vscode-cline.js';
import { getDefaultWorkBuddyRoots } from './adapters/workbuddy.js';
import { buildReport } from './analytics.js';
import { buildAuditReport, renderAuditForAi, renderAuditReport } from './audit.js';
import { clearCacheFile, getCacheDbPath, IncrementalCache } from './cache/store.js';
import { renderReport } from './formatters.js';
import { getUserPricingPath, loadPricingConfig, PricingEngine } from './pricing/engine.js';
import { resolveDateRange } from './time.js';
import type { CampFilter, GroupBy, OutputFormat, ToolName } from './types.js';

// Suppress Node's noisy ExperimentalWarning for built-in node:sqlite in CLI output
const origEmitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
  const msg = typeof warning === 'string' ? warning : warning.message;
  if (msg.includes('SQLite is an experimental feature')) return;
  return (origEmitWarning as (...a: unknown[]) => void)(warning, ...args);
}) as typeof process.emitWarning;

function parseListFlag(val?: string): string[] {
  if (!val) return [];
  return val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const program = new Command();

program
  .name('toklens')
  .enablePositionalOptions()
  .description(
    'Local multi-agent AI usage, cost & efficiency CLI across 14 mainstream coding tools (Claude Code, Codex, OpenCode, VS Code Cline/Roo/Kilo, CodeBuddy, WorkBuddy AI, DeepSeek Harness, Kimi Code, Pi, OpenClaw, Gemini CLI, Qwen Code, MiniMax Mavis, Antigravity).',
  )
  .version('0.3.1')
  .option('--today', 'Show usage for today (Asia/Shanghai)')
  .option('--last <span...>', 'Show usage for recent days, e.g. 7d or 30d (default: 30d)')
  .option('--month <YYYY-MM>', 'Show usage for a specific calendar month, e.g. 2026-11')
  .option('--this-month', 'Show usage for the current calendar month')
  .option('--last-month', 'Show usage for the previous calendar month')
  .option('--from <YYYY-MM-DD>', 'Start date (inclusive)')
  .option('--to <YYYY-MM-DD>', 'End date (inclusive)')
  .option('--by <group>', 'Group rows by: family | tool | channel | day', 'family')
  .option('--only <camp>', 'Filter model camp: all | domestic | overseas', 'all')
  .option('--tools <list>', 'Include only specific tools (comma-separated)')
  .option('--exclude <list>', 'Exclude specific tools (comma-separated), e.g. antigravity')
  .option(
    '--simulate <models>',
    'Estimate cost of running filtered workload on target model(s), e.g. deepseek-v4.1-flash,minimax-m3.1-flash',
  )
  .option(
    '--budget <cny>',
    'Budget in CNY for --simulate coverage column (default: 100 or defaultBudgetCny in pricing.json)',
  )
  .option('--burst', 'Include rolling 5-hour window burst percentiles (for subscription rate limits)')
  .option('--burst-hours <n>', 'Rolling window hours for --burst (default: 5)', '5')
  .option('--format <fmt>', 'Output format: table | md | json | csv', 'table')
  .option('--fx <rate>', 'Override USD to CNY exchange rate (default: 7.20)')
  .option('--pricing <path>', 'Path to custom pricing.json override')
  .option('--no-cache', 'Disable incremental SQLite cache and force full re-parse')
  .action((opts) => {
    try {
      const startNs = process.hrtime.bigint();
      const fx = opts.fx !== undefined ? Number(opts.fx) : undefined;
      const pricingConfig = loadPricingConfig(opts.pricing, fx);
      const engine = new PricingEngine(pricingConfig);

      const budgetCny =
        opts.budget !== undefined ? Number(opts.budget) : pricingConfig.defaultBudgetCny ?? 100;
      if (!Number.isFinite(budgetCny) || budgetCny <= 0) {
        throw new Error(`Invalid --budget "${opts.budget}". Expected a positive number in CNY.`);
      }

      const lastVal = Array.isArray(opts.last) ? opts.last.join('') : opts.last;
      const range = resolveDateRange(
        {
          today: Boolean(opts.today),
          last: lastVal,
          month: opts.month,
          thisMonth: Boolean(opts.thisMonth),
          lastMonth: Boolean(opts.lastMonth),
          from: opts.from,
          to: opts.to,
        },
        Date.now(),
        pricingConfig.peakTimezoneOffsetMinutes,
      );

      const groupBy = opts.by as GroupBy;
      if (!['family', 'tool', 'channel', 'day'].includes(groupBy)) {
        throw new Error(`Invalid --by "${opts.by}". Expected: family | tool | channel | day.`);
      }

      const campFilter = opts.only as CampFilter;
      if (!['all', 'domestic', 'overseas'].includes(campFilter)) {
        throw new Error(`Invalid --only "${opts.only}". Expected: all | domestic | overseas.`);
      }

      const format = opts.format as OutputFormat;
      if (!['table', 'md', 'json', 'csv'].includes(format)) {
        throw new Error(`Invalid --format "${opts.format}". Expected: table | md | json | csv.`);
      }

      let enabledTools: ToolName[] = [...ALL_TOOLS];
      if (opts.tools) {
        const parsed = parseListFlag(opts.tools).map((t) => {
          const norm = normalizeToolName(t);
          if (!norm) throw new Error(`Unknown tool "${t}". Supported: ${ALL_TOOLS.join(', ')}`);
          return norm;
        });
        enabledTools = Array.from(new Set(parsed));
      }
      if (opts.exclude) {
        const excluded = new Set(
          parseListFlag(opts.exclude).map((t) => {
            const norm = normalizeToolName(t);
            if (!norm) throw new Error(`Unknown tool "${t}". Supported: ${ALL_TOOLS.join(', ')}`);
            return norm;
          }),
        );
        enabledTools = enabledTools.filter((t) => !excluded.has(t));
      }

      const cache = new IncrementalCache(Boolean(opts.cache));
      let data;
      try {
        data = collectAllSources(range, cache, enabledTools);
      } finally {
        cache.close();
      }

      const elapsedMs = Number((process.hrtime.bigint() - startNs) / 1_000_000n);
      const simulateTargets = parseListFlag(opts.simulate);
      const burstHours = Math.max(1, Number(opts.burstHours) || 5);

      const report = buildReport({
        data,
        range,
        engine,
        groupBy,
        campFilter,
        simulateTargets,
        budgetCny,
        includeBurst: Boolean(opts.burst),
        burstWindowHours: burstHours,
        diagnostics: {
          cacheHits: cache.hits,
          cacheMisses: cache.misses,
          elapsedMs,
          toolsScanned: enabledTools,
        },
      });

      console.log(renderReport(report, format));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(pc.red(`Error: ${msg}`));
      process.exitCode = 1;
    }
  });

program
  .command('audit')
  .description(
    'Diagnose prompt cache busts, 200K+ context bloat, legacy/tier mismatches, peak-hour surcharges, and channel sprawl (100% local, zero API keys)',
  )
  .option('--today', 'Audit usage for today (Asia/Shanghai)')
  .option('--last <span...>', 'Audit recent days, e.g. 7d or 30d (default: 30d)')
  .option('--month <YYYY-MM>', 'Audit a specific calendar month, e.g. 2026-11')
  .option('--this-month', 'Audit the current calendar month')
  .option('--last-month', 'Audit the previous calendar month')
  .option('--from <YYYY-MM-DD>', 'Start date (inclusive)')
  .option('--to <YYYY-MM-DD>', 'End date (inclusive)')
  .option('--only <camp>', 'Filter model camp: all | domestic | overseas', 'all')
  .option('--tools <list>', 'Include only specific tools (comma-separated)')
  .option('--exclude <list>', 'Exclude specific tools (comma-separated), e.g. antigravity')
  .option('--context-limit <tokens>', 'Long-context bloat threshold in tokens (default: 200000)', '200000')
  .option('--top <n>', 'Max offending sessions shown per rule (default: 5)', '5')
  .option('--simulate <models>', 'Target models included in --for-ai simulation payload')
  .option('--budget <cny>', 'Budget in CNY for --for-ai simulation coverage (default: 100)')
  .option('--burst-hours <n>', 'Rolling window hours for burst stats (default: 5)', '5')
  .option('--format <fmt>', 'Output format: table | md | json', 'table')
  .option(
    '--for-ai',
    'Export a privacy-safe diagnostic prompt + JSON bundle ready to paste into your own AI assistant',
  )
  .option('--fx <rate>', 'Override USD to CNY exchange rate (default: 7.20)')
  .option('--pricing <path>', 'Path to custom pricing.json override')
  .option('--no-cache', 'Disable incremental SQLite cache and force full re-parse')
  .action((opts) => {
    try {
      const startNs = process.hrtime.bigint();
      const fx = opts.fx !== undefined ? Number(opts.fx) : undefined;
      const pricingConfig = loadPricingConfig(opts.pricing, fx);
      const engine = new PricingEngine(pricingConfig);

      const budgetCny =
        opts.budget !== undefined ? Number(opts.budget) : pricingConfig.defaultBudgetCny ?? 100;
      if (!Number.isFinite(budgetCny) || budgetCny <= 0) {
        throw new Error(`Invalid --budget "${opts.budget}". Expected a positive number in CNY.`);
      }

      const lastVal = Array.isArray(opts.last) ? opts.last.join('') : opts.last;
      const range = resolveDateRange(
        {
          today: Boolean(opts.today),
          last: lastVal,
          month: opts.month,
          thisMonth: Boolean(opts.thisMonth),
          lastMonth: Boolean(opts.lastMonth),
          from: opts.from,
          to: opts.to,
        },
        Date.now(),
        pricingConfig.peakTimezoneOffsetMinutes,
      );

      const campFilter = opts.only as CampFilter;
      if (!['all', 'domestic', 'overseas'].includes(campFilter)) {
        throw new Error(`Invalid --only "${opts.only}". Expected: all | domestic | overseas.`);
      }

      const format = opts.format as 'table' | 'md' | 'json';
      if (!['table', 'md', 'json'].includes(format)) {
        throw new Error(`Invalid --format "${opts.format}". Expected: table | md | json.`);
      }

      let enabledTools: ToolName[] = [...ALL_TOOLS];
      if (opts.tools) {
        const parsed = parseListFlag(opts.tools).map((t) => {
          const norm = normalizeToolName(t);
          if (!norm) throw new Error(`Unknown tool "${t}". Supported: ${ALL_TOOLS.join(', ')}`);
          return norm;
        });
        enabledTools = Array.from(new Set(parsed));
      }
      if (opts.exclude) {
        const excluded = new Set(
          parseListFlag(opts.exclude).map((t) => {
            const norm = normalizeToolName(t);
            if (!norm) throw new Error(`Unknown tool "${t}". Supported: ${ALL_TOOLS.join(', ')}`);
            return norm;
          }),
        );
        enabledTools = enabledTools.filter((t) => !excluded.has(t));
      }

      const cache = new IncrementalCache(Boolean(opts.cache));
      let data;
      try {
        data = collectAllSources(range, cache, enabledTools);
      } finally {
        cache.close();
      }

      const elapsedMs = Number((process.hrtime.bigint() - startNs) / 1_000_000n);
      const contextLimit = Math.max(10_000, Number(opts.contextLimit) || 200_000);
      const topN = Math.max(1, Number(opts.top) || 5);
      const burstHours = Math.max(1, Number(opts.burstHours) || 5);
      const simulateTargets = parseListFlag(opts.simulate);

      const report = buildAuditReport({
        data,
        range,
        engine,
        campFilter,
        contextLimit,
        topN,
        simulateTargets,
        budgetCny,
        burstWindowHours: burstHours,
        diagnostics: {
          cacheHits: cache.hits,
          cacheMisses: cache.misses,
          elapsedMs,
          toolsScanned: enabledTools,
        },
      });

      if (opts.forAi) {
        console.log(renderAuditForAi(report));
      } else {
        console.log(renderAuditReport(report, format));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(pc.red(`Error: ${msg}`));
      process.exitCode = 1;
    }
  });

program
  .command('pricing')
  .description('Show active pricing rules and user override config path')
  .option('--json', 'Print active pricing config as JSON')
  .action((opts) => {
    const config = loadPricingConfig();
    if (opts.json) {
      console.log(JSON.stringify(config, null, 2));
      return;
    }
    const userPath = getUserPricingPath();
    console.log(pc.bold('Active Pricing Configuration'));
    console.log(`  USD -> CNY rate : ${config.usdToCny}`);
    console.log(`  Default budget  : ¥${config.defaultBudgetCny ?? 100} (override with --budget <cny>)`);
    console.log(
      `  Peak hours (CST): ${config.peakHours.map(([a, b]) => `${a}:00-${b}:00`).join(', ')} (Mon-Fri excl. holidays)`,
    );
    console.log(
      `  User override   : ${userPath} (${fs.existsSync(userPath) ? pc.green('loaded') : pc.dim('not created')})`,
    );
    console.log('');
    for (const m of config.models) {
      const sym = m.currency === 'CNY' ? '¥' : '$';
      const base = `${sym}${m.rates.input} / ${sym}${m.rates.cacheRead} / ${sym}${m.rates.output}`;
      const peak = m.peakRates
        ? `  (peak: ${sym}${m.peakRates.input} / ${sym}${m.peakRates.cacheRead} / ${sym}${m.peakRates.output})`
        : '';
      console.log(
        `  ${m.family.padEnd(24)} [${m.camp.padEnd(8)}]  in/cr/out=${base}${peak}  ${pc.dim(m.note)}`,
      );
    }
  });

program
  .command('adapters')
  .description('List all supported local AI coding tool adapters and detect which exist on this machine')
  .action(() => {
    const home = os.homedir();
    const specs: Array<{ name: string; label: string; paths: string[] }> = [
      { name: 'claude-code', label: 'Claude Code', paths: [path.join(home, '.claude', 'projects')] },
      { name: 'codex', label: 'OpenAI Codex CLI / App', paths: getDefaultCodexRoots() },
      { name: 'opencode', label: 'OpenCode', paths: [getDefaultOpenCodeDbPath()] },
      {
        name: 'vscode-cline',
        label: 'VS Code / Cursor (Cline, Roo Code, Kilo Code)',
        paths: getDefaultVsCodeGlobalStorageDirs().flatMap((d) => [
          path.join(d, 'saoudrizwan.claude-dev', 'tasks'),
          path.join(d, 'rooveterinaryinc.roo-cline', 'tasks'),
          path.join(d, 'kilocode.kilo-code', 'tasks'),
        ]),
      },
      { name: 'codebuddy', label: 'Tencent CodeBuddy Code CLI', paths: [getDefaultCodeBuddyDir()] },
      { name: 'workbuddy', label: 'Tencent WorkBuddy / WorkBuddy AI', paths: getDefaultWorkBuddyRoots() },
      { name: 'deepseek-harness', label: 'DeepSeek Harness (dsh)', paths: [path.join(getDefaultDshHome(), 'sessions')] },
      { name: 'kimi-code', label: 'Kimi Code CLI (kimi-cli)', paths: getDefaultKimiRoots() },
      { name: 'pi', label: 'Pi Coding Agent (pi)', paths: [getDefaultPiSessionsDir()] },
      { name: 'openclaw', label: 'OpenClaw (小龙虾)', paths: [getDefaultOpenClawAgentsDir()] },
      { name: 'gemini-cli', label: 'Google Gemini CLI', paths: [path.join(home, '.gemini', 'tmp')] },
      { name: 'qwen-code', label: 'Alibaba Qwen Code CLI', paths: getDefaultQwenRoots() },
      { name: 'minimax-mavis', label: 'MiniMax Mavis', paths: [getDefaultMiniMaxDbPath()] },
      { name: 'antigravity', label: 'Google Antigravity', paths: [path.join(getDefaultAntigravityDir(), 'brain')] },
    ];

    console.log(pc.bold(`Supported Adapters (${specs.length})`));
    for (const s of specs) {
      const existing = s.paths.filter((p) => fs.existsSync(p));
      const status = existing.length > 0 ? pc.green('detected') : pc.dim('not found');
      const displayPath = existing[0] ?? s.paths[0] ?? '';
      console.log(`  ${s.name.padEnd(18)} ${status.padEnd(18)} ${s.label}  ${pc.dim(displayPath)}`);
    }
  });

program
  .command('install-skill')
  .description(
    'Install or update bundled Agent Skills (toklens-audit, toklens-budget) into local coding agent skill directories',
  )
  .option('--target <targets>', 'Target directories: auto | all | agents,claude,gemini,codex', 'auto')
  .option('--only <skills>', 'Install only specific skill(s), e.g. toklens-audit,toklens-budget')
  .option('--link', 'Create symlinks instead of copying files (useful for local development)')
  .action((opts) => {
    try {
      const cliDir = path.dirname(fileURLToPath(import.meta.url));
      const pkgRoot = path.resolve(cliDir, '..');
      const skillsRoot = path.join(pkgRoot, 'skills');
      if (!fs.existsSync(skillsRoot)) {
        throw new Error(`Bundled skills directory not found at ${skillsRoot}`);
      }

      const availableSkills = fs
        .readdirSync(skillsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsRoot, d.name, 'SKILL.md')))
        .map((d) => d.name)
        .sort();

      if (availableSkills.length === 0) {
        throw new Error(`No bundled skills found in ${skillsRoot}`);
      }

      let selectedSkills = availableSkills;
      if (opts.only) {
        const requested = parseListFlag(opts.only);
        for (const s of requested) {
          if (!availableSkills.includes(s)) {
            throw new Error(`Unknown skill "${s}". Available: ${availableSkills.join(', ')}`);
          }
        }
        selectedSkills = Array.from(new Set(requested));
      }

      const home = os.homedir();
      const targetMap: Record<string, string> = {
        agents: path.join(home, '.agents', 'skills'),
        claude: path.join(home, '.claude', 'skills'),
        gemini: path.join(home, '.gemini', 'config', 'skills'),
        codex: path.join(home, '.codex', 'skills'),
      };

      const rawTarget = String(opts.target || 'auto').trim().toLowerCase();
      let selectedDirs: string[] = [];
      if (rawTarget === 'all') {
        selectedDirs = Object.values(targetMap);
      } else if (rawTarget === 'auto') {
        selectedDirs.push(targetMap.agents!);
        for (const key of ['claude', 'gemini', 'codex'] as const) {
          if (fs.existsSync(targetMap[key]!)) selectedDirs.push(targetMap[key]!);
        }
      } else {
        for (const t of parseListFlag(rawTarget)) {
          const dir = targetMap[t.toLowerCase()];
          if (!dir) {
            throw new Error(`Unknown target "${t}". Expected: auto | all | agents | claude | gemini | codex`);
          }
          selectedDirs.push(dir);
        }
      }

      selectedDirs = Array.from(new Set(selectedDirs));
      const useLink = Boolean(opts.link);

      for (const skillName of selectedSkills) {
        const srcSkillDir = path.join(skillsRoot, skillName);
        for (const dir of selectedDirs) {
          fs.mkdirSync(dir, { recursive: true });
          const dest = path.join(dir, skillName);
          if (fs.existsSync(dest) || fs.lstatSync(dest, { throwIfNoEntry: false })) {
            fs.rmSync(dest, { recursive: true, force: true });
          }
          if (useLink) {
            fs.symlinkSync(srcSkillDir, dest, process.platform === 'win32' ? 'junction' : 'dir');
          } else {
            fs.cpSync(srcSkillDir, dest, { recursive: true, force: true });
          }
          console.log(`${pc.green('✓')} ${useLink ? 'Linked' : 'Installed'} ${skillName} -> ${dest}`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(pc.red(`Error: ${msg}`));
      process.exitCode = 1;
    }
  });

program
  .command('clear-cache')
  .description('Remove the local incremental SQLite cache')
  .action(() => {
    const p = getCacheDbPath();
    const removed = clearCacheFile(p);
    if (removed) {
      console.log(pc.green(`Cleared cache: ${p}`));
    } else {
      console.log(pc.dim(`No cache file found at ${p}`));
    }
  });

program.parse();
