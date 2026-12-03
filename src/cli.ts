import fs from 'node:fs';
import { Command } from 'commander';
import pc from 'picocolors';
import { ALL_TOOLS, collectAllSources, normalizeToolName } from './adapters/index.js';
import { buildReport } from './analytics.js';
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
  .description(
    'Local multi-agent AI usage, cost & efficiency CLI across Claude Code, Codex, OpenCode, MiniMax Mavis, and Antigravity.',
  )
  .version('0.1.0')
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
