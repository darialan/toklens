import { computeTokenCost, type PricingEngine } from './pricing/engine.js';
import { formatLocalDate, formatLocalDateTime } from './time.js';
import type {
  AggregatedRow,
  AnalysisReport,
  BurstStats,
  CampFilter,
  DateRange,
  GroupBy,
  ModelCamp,
  ParsedSourceData,
  SimulationResult,
  UsageEvent,
} from './types.js';

interface InternalBucket {
  key: string;
  label: string;
  camp?: ModelCamp;
  tools: Set<string>;
  sessions: Set<string>;
  days: Set<string>;
  calls: number;
  turns: number;
  inputUncached: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  peakInputUncached: number;
  costCny: number;
  costUsd: number;
  note: string;
  unpriced: boolean;
}

export function computeRollingWindowBurst(
  timestampsMs: number[],
  windowHours = 5,
  tzOffsetMin = 480,
): BurstStats {
  if (timestampsMs.length === 0) {
    return {
      windowHours,
      total: 0,
      p50: 0,
      p75: 0,
      p90: 0,
      p95: 0,
      p99: 0,
      max: 0,
      maxAt: null,
    };
  }

  const sorted = [...timestampsMs].sort((a, b) => a - b);
  const windowMs = windowHours * 3_600_000;
  const counts: number[] = new Array(sorted.length);
  let left = 0;
  let max = 0;
  let maxTs = sorted[0]!;

  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i]!;
    while (sorted[left]! < t - windowMs) {
      left++;
    }
    const count = i - left + 1;
    counts[i] = count;
    if (count > max) {
      max = count;
      maxTs = t;
    }
  }

  counts.sort((a, b) => a - b);
  const pct = (p: number) => counts[Math.min(counts.length - 1, Math.floor(counts.length * p))] ?? 0;

  return {
    windowHours,
    total: sorted.length,
    p50: pct(0.5),
    p75: pct(0.75),
    p90: pct(0.9),
    p95: pct(0.95),
    p99: pct(0.99),
    max,
    maxAt: formatLocalDateTime(maxTs, tzOffsetMin),
  };
}

export function simulateModels(
  events: UsageEvent[],
  totalTurns: number,
  targetQueries: string[],
  engine: PricingEngine,
  budgetCny = engine.config.defaultBudgetCny ?? 100,
): SimulationResult[] {
  const results: SimulationResult[] = [];
  // Exclude unbilled internal review/free events from simulation workload
  const workload = events.filter((e) => {
    const resolved = engine.resolveModel(e.tool, e.rawModel);
    return !resolved.rule?.unbilled;
  });

  for (const query of targetQueries) {
    const rule = engine.findRuleByFamilyOrAlias(query);
    if (!rule) {
      throw new Error(
        `Unknown simulation model "${query}". Run "toklens pricing" to view supported models.`,
      );
    }

    let offIn = 0;
    let offCr = 0;
    let offOut = 0;
    let pkIn = 0;
    let pkCr = 0;
    let pkOut = 0;

    for (const e of workload) {
      // When migrating to a target model without separate cacheWrite pricing, cacheWrite counts as uncached input
      const effectiveIn = e.inputUncached + (rule.rates.cacheWrite === undefined ? e.cacheWrite : 0);
      if (engine.isEventPeak(e.tsMs)) {
        pkIn += effectiveIn;
        pkCr += e.cacheRead;
        pkOut += e.output;
      } else {
        offIn += effectiveIn;
        offCr += e.cacheRead;
        offOut += e.output;
      }
    }

    const toCny = (val: number) => (rule.currency === 'CNY' ? val : val * engine.config.usdToCny);
    const offRates = rule.rates;
    const pkRates = rule.peakRates ?? rule.rates;

    const inputCny = toCny((offIn * offRates.input + pkIn * pkRates.input) / 1_000_000);
    const cacheReadCny = toCny((offCr * offRates.cacheRead + pkCr * pkRates.cacheRead) / 1_000_000);
    const outputCny = toCny((offOut * offRates.output + pkOut * pkRates.output) / 1_000_000);
    const actualCny = inputCny + cacheReadCny + outputCny;

    const totalIn = offIn + pkIn;
    const totalCr = offCr + pkCr;
    const totalOut = offOut + pkOut;

    const allOffPeakCny = toCny(
      computeTokenCost(
        { inputUncached: totalIn, cacheRead: totalCr, cacheWrite: 0, output: totalOut },
        offRates,
      ),
    );
    const allPeakCny = toCny(
      computeTokenCost(
        { inputUncached: totalIn, cacheRead: totalCr, cacheWrite: 0, output: totalOut },
        pkRates,
      ),
    );

    const calls = workload.length;
    const effectiveBudget = budgetCny > 0 ? budgetCny : 100;
    const costPer1kCallsCny = calls > 0 ? (actualCny / calls) * 1000 : 0;
    const costPer100TurnsCny = totalTurns > 0 ? (actualCny / totalTurns) * 100 : 0;
    const coverageForBudgetPct = actualCny > 0 ? (effectiveBudget / actualCny) * 100 : 0;
    const callsForBudget = actualCny > 0 ? Math.round((calls * effectiveBudget) / actualCny) : 0;

    results.push({
      targetFamily: rule.family,
      budgetCny: effectiveBudget,
      actualCny,
      allOffPeakCny,
      allPeakCny,
      inputCny,
      cacheReadCny,
      outputCny,
      costPer1kCallsCny,
      costPer100TurnsCny,
      coverageForBudgetPct,
      callsForBudget,
    });
  }

  return results;
}

export function buildReport(params: {
  data: ParsedSourceData;
  range: DateRange;
  engine: PricingEngine;
  groupBy: GroupBy;
  campFilter: CampFilter;
  simulateTargets: string[];
  budgetCny?: number;
  includeBurst: boolean;
  burstWindowHours?: number;
  diagnostics: AnalysisReport['diagnostics'];
}): AnalysisReport {
  const { data, range, engine, groupBy, campFilter, simulateTargets, includeBurst } = params;
  const tzOffset = engine.config.peakTimezoneOffsetMinutes;

  const filteredUsage: UsageEvent[] = [];
  const filteredTurnTs: number[] = [];
  const filteredCallTs: number[] = [];

  const buckets = new Map<string, InternalBucket>();
  const globalDays = new Set<string>();

  const totals = {
    calls: 0,
    turns: 0,
    inputUncached: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    cacheHitRate: 0,
    costCny: 0,
    costUsd: 0,
    domesticCalls: 0,
    domesticTurns: 0,
    domesticCostCny: 0,
    overseasCalls: 0,
    overseasTurns: 0,
    overseasCostCny: 0,
    unpricedCalls: 0,
  };

  const getBucket = (
    key: string,
    label: string,
    camp: ModelCamp | undefined,
    note: string,
    unpriced: boolean,
  ): InternalBucket => {
    let b = buckets.get(key);
    if (!b) {
      b = {
        key,
        label,
        camp,
        tools: new Set(),
        sessions: new Set(),
        days: new Set(),
        calls: 0,
        turns: 0,
        inputUncached: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        reasoning: 0,
        peakInputUncached: 0,
        costCny: 0,
        costUsd: 0,
        note,
        unpriced,
      };
      buckets.set(key, b);
    }
    return b;
  };

  for (const e of data.usageEvents) {
    const resolved = engine.resolveModel(e.tool, e.rawModel);
    if (campFilter !== 'all' && resolved.camp !== campFilter) continue;

    filteredUsage.push(e);
    filteredCallTs.push(e.tsMs);

    const { costCny, costUsd, isPeak, unpriced } = engine.calculateEventCost(e, resolved.rule);
    const dayStr = formatLocalDate(e.tsMs, tzOffset);
    globalDays.add(dayStr);

    let key: string;
    let label: string;
    let camp: ModelCamp | undefined;
    let note: string;

    if (groupBy === 'family') {
      key = resolved.family;
      label = resolved.family;
      camp = resolved.camp;
      note = resolved.rule ? resolved.rule.note : '未配置定价(可在 pricing.json 添加)';
    } else if (groupBy === 'tool') {
      key = e.tool;
      label = e.tool;
      note = '';
    } else if (groupBy === 'channel') {
      key = resolved.channel;
      label = resolved.channel;
      note = '';
    } else {
      key = dayStr;
      label = dayStr;
      note = '';
    }

    const b = getBucket(key, label, camp, note, unpriced);
    b.tools.add(e.tool);
    b.sessions.add(e.sessionId);
    b.days.add(dayStr);
    b.calls += 1;
    b.inputUncached += e.inputUncached;
    b.cacheRead += e.cacheRead;
    b.cacheWrite += e.cacheWrite;
    b.output += e.output;
    b.reasoning += e.reasoning;
    if (isPeak) b.peakInputUncached += e.inputUncached;
    b.costCny += costCny;
    b.costUsd += costUsd;
    if (unpriced) b.unpriced = true;

    totals.calls += 1;
    totals.inputUncached += e.inputUncached;
    totals.cacheRead += e.cacheRead;
    totals.cacheWrite += e.cacheWrite;
    totals.output += e.output;
    totals.costCny += costCny;
    totals.costUsd += costUsd;

    if (resolved.camp === 'domestic') {
      totals.domesticCalls += 1;
      totals.domesticCostCny += costCny;
    } else if (resolved.camp === 'overseas') {
      totals.overseasCalls += 1;
      totals.overseasCostCny += costCny;
    }
    if (unpriced || resolved.rule?.unbilled) {
      totals.unpricedCalls += 1;
    }
  }

  for (const t of data.turnEvents) {
    const resolved = engine.resolveModel(t.tool, t.rawModel);
    if (campFilter !== 'all' && resolved.camp !== campFilter) continue;

    const dayStr = formatLocalDate(t.tsMs, tzOffset);
    let key: string;
    if (groupBy === 'family') key = resolved.family;
    else if (groupBy === 'tool') key = t.tool;
    else if (groupBy === 'channel') key = resolved.channel;
    else key = dayStr;

    const b = buckets.get(key);
    if (b) {
      b.turns += 1;
    }
    filteredTurnTs.push(t.tsMs);
    totals.turns += 1;
    if (resolved.camp === 'domestic') totals.domesticTurns += 1;
    else if (resolved.camp === 'overseas') totals.overseasTurns += 1;
  }

  const totalInputAll = totals.inputUncached + totals.cacheRead + totals.cacheWrite;
  totals.cacheHitRate = totalInputAll > 0 ? (totals.cacheRead / totalInputAll) * 100 : 0;

  const rows: AggregatedRow[] = Array.from(buckets.values()).map((b) => {
    const denom = b.inputUncached + b.cacheRead + b.cacheWrite;
    return {
      key: b.key,
      label: b.label,
      camp: b.camp,
      tools: Array.from(b.tools).sort(),
      sessions: b.sessions.size,
      days: b.days.size,
      calls: b.calls,
      turns: b.turns,
      inputUncached: b.inputUncached,
      cacheRead: b.cacheRead,
      cacheWrite: b.cacheWrite,
      output: b.output,
      reasoning: b.reasoning,
      cacheHitRate: denom > 0 ? (b.cacheRead / denom) * 100 : 0,
      peakInputShare: b.inputUncached > 0 ? (b.peakInputUncached / b.inputUncached) * 100 : 0,
      costCny: b.costCny,
      costUsd: b.costUsd,
      note: b.note,
      unpriced: b.unpriced,
    };
  });

  if (groupBy === 'day') {
    rows.sort((a, b) => a.key.localeCompare(b.key));
  } else {
    rows.sort((a, b) => b.costCny - a.costCny || b.calls - a.calls);
  }

  const simulations =
    simulateTargets.length > 0
      ? simulateModels(filteredUsage, totals.turns, simulateTargets, engine, params.budgetCny)
      : [];

  const burst = includeBurst
    ? {
        turns: computeRollingWindowBurst(filteredTurnTs, params.burstWindowHours ?? 5, tzOffset),
        calls: computeRollingWindowBurst(filteredCallTs, params.burstWindowHours ?? 5, tzOffset),
      }
    : undefined;

  return {
    range,
    groupBy,
    usdToCny: engine.config.usdToCny,
    activeDays: globalDays.size,
    rows,
    totals,
    simulations,
    burst,
    diagnostics: params.diagnostics,
  };
}
