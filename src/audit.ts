import Table from 'cli-table3';
import pc from 'picocolors';
import { buildReport, computeRollingWindowBurst, simulateModels } from './analytics.js';
import type { PricingEngine } from './pricing/engine.js';
import type {
  AnalysisReport,
  BurstStats,
  CampFilter,
  DateRange,
  ParsedSourceData,
  SimulationResult,
  UsageEvent,
} from './types.js';

export type AuditSeverity = 'high' | 'medium' | 'low';

export type AuditRuleId =
  | 'cache-bust'
  | 'context-bloat'
  | 'legacy-model'
  | 'high-uncached-spike'
  | 'peak-mismatch'
  | 'channel-sprawl';

export interface AuditSessionSample {
  sessionId: string;
  tool: string;
  models: string[];
  calls: number;
  metric: string;
  costCny?: number;
}

export interface AuditFinding {
  id: AuditRuleId;
  severity: AuditSeverity;
  title: string;
  impactCny: number;
  summary: string;
  evidence: string[];
  recommendation: string;
  topSessions?: AuditSessionSample[];
}

export interface AuditReport {
  range: DateRange;
  usdToCny: number;
  contextLimit: number;
  summary: {
    activeDays: number;
    sessions: number;
    calls: number;
    turns: number;
    totalInputTokens: number;
    cacheHitRate: number;
    costCny: number;
    costUsd: number;
    domesticCalls: number;
    domesticCostCny: number;
    overseasCalls: number;
    overseasCostCny: number;
  };
  findings: AuditFinding[];
  byFamily: Array<{
    family: string;
    camp: string;
    calls: number;
    turns: number;
    inputUncachedM: number;
    cacheReadM: number;
    cacheWriteM: number;
    cacheHitRate: number;
    outputM: number;
    costCny: number;
  }>;
  byTool: Array<{
    tool: string;
    calls: number;
    turns: number;
    cacheHitRate: number;
    costCny: number;
  }>;
  byChannel: Array<{
    channel: string;
    calls: number;
    turns: number;
    costCny: number;
  }>;
  simulations: SimulationResult[];
  burst: {
    turns: BurstStats;
    calls: BurstStats;
  };
  diagnostics: AnalysisReport['diagnostics'];
}

interface SessionAgg {
  key: string;
  sessionId: string;
  tool: string;
  families: Set<string>;
  calls: number;
  inputUncached: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  maxContext: number;
  totalInput: number;
  costCny: number;
  cacheWriteCostCny: number;
}

const LEGACY_UPGRADES: Array<{ fromFamily: string; toQuery: string; toLabel: string }> = [
  { fromFamily: 'MiniMax-M3', toQuery: 'minimax-m3.1-flash', toLabel: 'MiniMax-M3.1-Flash' },
];

function maskSessionId(sid: string): string {
  const clean = sid.replace(/[^a-zA-Z0-9_-]/g, '');
  if (clean.length <= 8) return clean || 'unknown';
  return clean.slice(0, 8);
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function fmtM(tokens: number): string {
  return `${(tokens / 1_000_000).toFixed(2)}M`;
}

function fmtK(tokens: number): string {
  return `${(tokens / 1_000).toFixed(1)}K`;
}

function fmtPct(v: number): string {
  return `${v.toFixed(1)}%`;
}

function fmtCny(v: number): string {
  return `¥${v.toFixed(2)}`;
}

function severityRank(s: AuditSeverity): number {
  if (s === 'high') return 3;
  if (s === 'medium') return 2;
  return 1;
}

function computeCacheWriteOnlyCny(event: UsageEvent, engine: PricingEngine): number {
  if (event.cacheWrite <= 0) return 0;
  const resolved = engine.resolveModel(event.tool, event.rawModel);
  const rule = resolved.rule;
  if (!rule || rule.unbilled) return 0;
  const isPeak = engine.isEventPeak(event.tsMs);
  const rates = isPeak && rule.peakRates ? rule.peakRates : rule.rates;
  const cwRate = rates.cacheWrite ?? rates.input;
  const raw = (event.cacheWrite * cwRate) / 1_000_000;
  return rule.currency === 'CNY' ? raw : raw * engine.config.usdToCny;
}

export function buildAuditReport(params: {
  data: ParsedSourceData;
  range: DateRange;
  engine: PricingEngine;
  campFilter: CampFilter;
  contextLimit?: number;
  topN?: number;
  simulateTargets?: string[];
  budgetCny?: number;
  burstWindowHours?: number;
  diagnostics: AnalysisReport['diagnostics'];
}): AuditReport {
  const { data, range, engine, campFilter } = params;
  const contextLimit = Math.max(10_000, params.contextLimit ?? 200_000);
  const topN = Math.max(1, params.topN ?? 5);
  const tzOffset = engine.config.peakTimezoneOffsetMinutes;

  const familyReport = buildReport({
    data,
    range,
    engine,
    groupBy: 'family',
    campFilter,
    simulateTargets: params.simulateTargets ?? [],
    budgetCny: params.budgetCny,
    includeBurst: true,
    burstWindowHours: params.burstWindowHours ?? 5,
    diagnostics: params.diagnostics,
  });

  const toolReport = buildReport({
    data,
    range,
    engine,
    groupBy: 'tool',
    campFilter,
    simulateTargets: [],
    includeBurst: false,
    diagnostics: params.diagnostics,
  });

  const channelReport = buildReport({
    data,
    range,
    engine,
    groupBy: 'channel',
    campFilter,
    simulateTargets: [],
    includeBurst: false,
    diagnostics: params.diagnostics,
  });

  // Filter events matching campFilter
  const filteredEvents: UsageEvent[] = [];
  for (const e of data.usageEvents) {
    const resolved = engine.resolveModel(e.tool, e.rawModel);
    if (campFilter !== 'all' && resolved.camp !== campFilter) continue;
    filteredEvents.push(e);
  }

  const sessions = new Map<string, SessionAgg>();
  const familyTotals = new Map<
    string,
    {
      calls: number;
      inputUncached: number;
      cacheRead: number;
      cacheWrite: number;
      output: number;
      shortOutputCalls: number;
      costCny: number;
      cacheWriteCostCny: number;
      peakCalls: number;
      allOffPeakCny: number;
      hasPeakPricing: boolean;
      baseInputRateCny: number;
      events: UsageEvent[];
    }
  >();
  const toolContextStats = new Map<string, { calls: number; overLimitCalls: number }>();
  const peakChannelStats = new Map<string, { calls: number; peakCalls: number; costCny: number; offPeakCny: number }>();

  let totalInputAll = 0;
  let totalUncachedAll = 0;
  let overLimitCalls = 0;
  let overLimitInput = 0;
  let overLimitUncached = 0;
  let maxContextAll = 0;

  for (const e of filteredEvents) {
    const resolved = engine.resolveModel(e.tool, e.rawModel);
    const { costCny, isPeak } = engine.calculateEventCost(e, resolved.rule);
    const cwCostCny = computeCacheWriteOnlyCny(e, engine);
    const ctxTokens = e.inputUncached + e.cacheRead + e.cacheWrite;

    totalInputAll += ctxTokens;
    totalUncachedAll += e.inputUncached;
    if (ctxTokens > maxContextAll) maxContextAll = ctxTokens;

    let tc = toolContextStats.get(e.tool);
    if (!tc) {
      tc = { calls: 0, overLimitCalls: 0 };
      toolContextStats.set(e.tool, tc);
    }
    tc.calls += 1;

    if (ctxTokens >= contextLimit) {
      overLimitCalls += 1;
      overLimitInput += ctxTokens;
      overLimitUncached += e.inputUncached;
      tc.overLimitCalls += 1;
    }

    const sKey = `${e.tool}::${e.sessionId}`;
    let s = sessions.get(sKey);
    if (!s) {
      s = {
        key: sKey,
        sessionId: e.sessionId,
        tool: e.tool,
        families: new Set(),
        calls: 0,
        inputUncached: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        maxContext: 0,
        totalInput: 0,
        costCny: 0,
        cacheWriteCostCny: 0,
      };
      sessions.set(sKey, s);
    }
    if (!resolved.rule?.unbilled) {
      s.families.add(resolved.family);
    }
    s.calls += 1;
    s.inputUncached += e.inputUncached;
    s.cacheRead += e.cacheRead;
    s.cacheWrite += e.cacheWrite;
    s.output += e.output;
    s.totalInput += ctxTokens;
    if (ctxTokens > s.maxContext) s.maxContext = ctxTokens;
    s.costCny += costCny;
    s.cacheWriteCostCny += cwCostCny;

    // Family stats
    const fam = resolved.family;
    let ft = familyTotals.get(fam);
    if (!ft) {
      const rule = resolved.rule;
      const baseInputRateCny = rule
        ? rule.currency === 'CNY'
          ? rule.rates.input
          : rule.rates.input * engine.config.usdToCny
        : 0;
      ft = {
        calls: 0,
        inputUncached: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        shortOutputCalls: 0,
        costCny: 0,
        cacheWriteCostCny: 0,
        peakCalls: 0,
        allOffPeakCny: 0,
        hasPeakPricing: Boolean(rule?.peakRates),
        baseInputRateCny,
        events: [],
      };
      familyTotals.set(fam, ft);
    }
    ft.calls += 1;
    ft.inputUncached += e.inputUncached;
    ft.cacheRead += e.cacheRead;
    ft.cacheWrite += e.cacheWrite;
    ft.output += e.output;
    if (e.output < 300) ft.shortOutputCalls += 1;
    ft.costCny += costCny;
    ft.cacheWriteCostCny += cwCostCny;
    ft.events.push(e);

    if (resolved.rule?.peakRates) {
      if (isPeak) ft.peakCalls += 1;
      const offRule = { ...resolved.rule, peakRates: undefined, usdPeakRates: undefined };
      const offCost = engine.calculateEventCost(e, offRule).costCny;
      ft.allOffPeakCny += offCost;

      const pcKey = `${resolved.channel} | ${fam}`;
      let pcStat = peakChannelStats.get(pcKey);
      if (!pcStat) {
        pcStat = { calls: 0, peakCalls: 0, costCny: 0, offPeakCny: 0 };
        peakChannelStats.set(pcKey, pcStat);
      }
      pcStat.calls += 1;
      if (isPeak) pcStat.peakCalls += 1;
      pcStat.costCny += costCny;
      pcStat.offPeakCny += offCost;
    }
  }

  const findings: AuditFinding[] = [];

  // =========================================================================
  // Rule 1: Mid-session Model Switching / Prompt Cache Busting
  // =========================================================================
  const mixedBustSessions = Array.from(sessions.values())
    .filter((s) => {
      if (s.families.size < 2) return false;
      const hitRate = s.totalInput > 0 ? (s.cacheRead / s.totalInput) * 100 : 100;
      return s.cacheWrite >= 500_000 || (s.cacheWrite > 0 && hitRate < 80) || (s.calls >= 20 && hitRate < 70);
    })
    .sort((a, b) => b.cacheWriteCostCny - a.cacheWriteCostCny || b.cacheWrite - a.cacheWrite);

  if (mixedBustSessions.length > 0) {
    const mixedCwTokens = mixedBustSessions.reduce((acc, s) => acc + s.cacheWrite, 0);
    const mixedCwCost = mixedBustSessions.reduce((acc, s) => acc + s.cacheWriteCostCny, 0);

    // Find worst affected model family by cacheWriteCostCny
    let worstCwFam = '';
    let worstCwCost = 0;
    let worstCwShare = 0;
    let worstCwTokens = 0;
    for (const [fam, ft] of familyTotals.entries()) {
      if (ft.cacheWriteCostCny > worstCwCost) {
        worstCwFam = fam;
        worstCwCost = ft.cacheWriteCostCny;
        worstCwShare = ft.costCny > 0 ? (ft.cacheWriteCostCny / ft.costCny) * 100 : 0;
        worstCwTokens = ft.cacheWrite;
      }
    }

    const impactCny = Math.max(mixedCwCost, worstCwCost);
    const severity: AuditSeverity = impactCny >= 200 || mixedCwTokens >= 10_000_000 ? 'high' : impactCny >= 30 ? 'medium' : 'low';
    const evidence: string[] = [
      `检测到 ${mixedBustSessions.length} 个会话在同一对话内切换了多个模型并触发缓存重建，累计缓存写 ${fmtM(mixedCwTokens)}（约 ${fmtCny(mixedCwCost)}）。`,
    ];
    if (worstCwFam && worstCwCost >= 1) {
      evidence.push(
        `受影响最重模型为 ${worstCwFam}：全期缓存写 ${fmtM(worstCwTokens)}，单独制造约 ${fmtCny(worstCwCost)} 官价，占该模型总账单的 ${fmtPct(worstCwShare)}。`,
      );
    }

    findings.push({
      id: 'cache-bust',
      severity,
      title: '长会话中途切换模型，打穿 Prompt Cache',
      impactCny,
      summary: `${mixedBustSessions.length} 个混切模型会话累计触发 ${fmtM(mixedCwTokens)} 缓存写入，额外开销约 ${fmtCny(impactCny)}。`,
      evidence,
      recommendation:
        '上下文超过 50K 后不要在同一会话内直接切换模型；确需换强模型接管时，先让当前模型输出结构化交接摘要（目标、已改文件、卡点），再新开会话喂给目标模型。',
      topSessions: mixedBustSessions.slice(0, topN).map((s) => {
        const hit = s.totalInput > 0 ? (s.cacheRead / s.totalInput) * 100 : 0;
        return {
          sessionId: maskSessionId(s.sessionId),
          tool: s.tool,
          models: Array.from(s.families).slice(0, 4),
          calls: s.calls,
          metric: `缓存写 ${fmtM(s.cacheWrite)} / 命中率 ${fmtPct(hit)}`,
          costCny: s.cacheWriteCostCny > 0 ? s.cacheWriteCostCny : s.costCny,
        };
      }),
    });
  }

  // =========================================================================
  // Rule 2: Long Context Snowballing (>= contextLimit, default 200K)
  // =========================================================================
  if (filteredEvents.length > 0 && overLimitCalls > 0) {
    const overCallShare = (overLimitCalls / filteredEvents.length) * 100;
    const overInputShare = totalInputAll > 0 ? (overLimitInput / totalInputAll) * 100 : 0;
    const overUncachedShare = totalUncachedAll > 0 ? (overLimitUncached / totalUncachedAll) * 100 : 0;

    if (overCallShare >= 3 || overInputShare >= 15) {
      const heavySessions = Array.from(sessions.values())
        .filter((s) => s.maxContext >= contextLimit)
        .sort((a, b) => b.totalInput - a.totalInput);

      const top10Sessions = heavySessions.slice(0, 10);
      const top10Input = top10Sessions.reduce((acc, s) => acc + s.totalInput, 0);
      const top10Share = totalInputAll > 0 ? (top10Input / totalInputAll) * 100 : 0;
      const top10SessionPct = sessions.size > 0 ? (top10Sessions.length / sessions.size) * 100 : 0;

      const overLimitCostEstimate = filteredEvents.reduce((acc, e) => {
        const ctx = e.inputUncached + e.cacheRead + e.cacheWrite;
        if (ctx < contextLimit) return acc;
        return acc + engine.calculateEventCost(e).costCny;
      }, 0);

      const toolBreakdown = Array.from(toolContextStats.entries())
        .filter(([, st]) => st.calls >= 20 && st.overLimitCalls > 0)
        .sort((a, b) => b[1].overLimitCalls - a[1].overLimitCalls)
        .map(([tool, st]) => `${tool} ${fmtPct((st.overLimitCalls / st.calls) * 100)}`)
        .slice(0, 4);

      const limitLabel = `${Math.round(contextLimit / 1000)}K`;
      const severity: AuditSeverity = overCallShare >= 20 || overInputShare >= 40 ? 'high' : overCallShare >= 10 || overInputShare >= 20 ? 'medium' : 'low';

      const evidence: string[] = [
        `${fmtInt(overLimitCalls)} / ${fmtInt(filteredEvents.length)} 次调用（${fmtPct(overCallShare)}）上下文达到 ${limitLabel}+，峰值 ${fmtK(maxContextAll)}。`,
        `这部分超长调用吃掉了 ${fmtPct(overInputShare)} 的总输入 Token（${fmtM(overLimitInput)}）和 ${fmtPct(overUncachedShare)} 的未缓存输入，对应官价约 ${fmtCny(overLimitCostEstimate)}。`,
      ];
      if (top10Sessions.length > 0) {
        evidence.push(
          `最重的 Top ${top10Sessions.length} 个会话（仅占总会话数 ${fmtPct(top10SessionPct)}）吞掉了全期 ${fmtPct(top10Share)} 的总输入 Token。`,
        );
      }
      if (toolBreakdown.length > 0) {
        evidence.push(`按客户端看 ${limitLabel}+ 占比：${toolBreakdown.join('，')}。`);
      }

      findings.push({
        id: 'context-bloat',
        severity,
        title: `上下文滚雪球：${fmtPct(overCallShare)} 调用超过 ${limitLabel}`,
        impactCny: overLimitCostEstimate * 0.35, // Conservative reclaimable portion if compacted earlier
        summary: `${limitLabel}+ 超长调用吞掉 ${fmtPct(overInputShare)} 总输入 Token（峰值 ${fmtK(maxContextAll)}），既拉高账单又降低指令遵循度。`,
        evidence,
        recommendation:
          '将 100K–150K 设为操作红线：单个子任务验收完立刻新开会话或执行 /compact；把设计决策、待办清单落盘到项目 Markdown 文件，避免靠对话历史硬扛记忆。',
        topSessions: heavySessions.slice(0, topN).map((s) => ({
          sessionId: maskSessionId(s.sessionId),
          tool: s.tool,
          models: Array.from(s.families).slice(0, 3),
          calls: s.calls,
          metric: `峰值 ${fmtK(s.maxContext)} / 累计输入 ${fmtM(s.totalInput)}`,
          costCny: s.costCny,
        })),
      });
    }
  }

  // =========================================================================
  // Rule 3: Legacy Model Upgradeable to Newer Same-Vendor Cheaper Model
  // =========================================================================
  for (const upg of LEGACY_UPGRADES) {
    const ft = familyTotals.get(upg.fromFamily);
    if (!ft || ft.calls < 20 || ft.costCny < 20) continue;

    const targetRule = engine.findRuleByFamilyOrAlias(upg.toQuery);
    if (!targetRule) continue;

    const sim = simulateModels(ft.events, 0, [upg.toQuery], engine)[0];
    if (!sim) continue;
    const savings = ft.costCny - sim.actualCny;
    if (savings >= 20 && savings / ft.costCny >= 0.25) {
      findings.push({
        id: 'legacy-model',
        severity: savings >= 100 ? 'high' : 'medium',
        title: `旧版模型溢价：${upg.fromFamily} 可平替为 ${upg.toLabel}`,
        impactCny: savings,
        summary: `${upg.fromFamily} 跑了 ${fmtInt(ft.calls)} 次调用（官价 ${fmtCny(ft.costCny)}），同等用量切至 ${upg.toLabel} 仅需约 ${fmtCny(sim.actualCny)}，可省 ${fmtCny(savings)}。`,
        evidence: [
          `${upg.fromFamily} 当前消耗：${fmtInt(ft.calls)} 次调用，未缓存输入 ${fmtM(ft.inputUncached)}，缓存读 ${fmtM(ft.cacheRead)}，输出 ${fmtM(ft.output)}，官价 ${fmtCny(ft.costCny)}。`,
          `按相同 Token 比例迁移至 ${upg.toLabel} 估算为 ${fmtCny(sim.actualCny)}（降幅 ${fmtPct((savings / ft.costCny) * 100)}）。`,
        ],
        recommendation: `检查对应客户端（如 MiniMax Mavis、Claude Code / OpenCode 模型配置），将默认模型从旧版 ${upg.fromFamily} 升级为 ${upg.toLabel}。`,
      });
    }
  }

  // =========================================================================
  // Rule 4: Expensive Models Suffering High Uncached Input Spikes
  //         (Distinguishes dual-model alternation, >=4.5m idle TTL expiry,
  //          other cache eviction/callbacks, vs genuine large net-new pastes)
  // =========================================================================
  const highCostModels = new Set<string>();
  const highCostRawModels: Array<{
    family: string;
    calls: number;
    avgUncached: number;
    shortOutputPct: number;
    cacheHitRate: number;
    costCny: number;
    uncachedTokens: number;
  }> = [];

  for (const [fam, ft] of familyTotals.entries()) {
    if (ft.baseInputRateCny < 10 || ft.calls < 30 || ft.costCny < 50) continue;
    const avgUncached = ft.inputUncached / ft.calls;
    const shortOutputPct = (ft.shortOutputCalls / ft.calls) * 100;
    const denom = ft.inputUncached + ft.cacheRead + ft.cacheWrite;
    const cacheHitRate = denom > 0 ? (ft.cacheRead / denom) * 100 : 0;
    if (avgUncached >= 12_000 && (shortOutputPct >= 25 || avgUncached >= 20_000)) {
      highCostModels.add(fam);
      highCostRawModels.push({
        family: fam,
        calls: ft.calls,
        avgUncached,
        shortOutputPct,
        cacheHitRate,
        costCny: ft.costCny,
        uncachedTokens: ft.inputUncached,
      });
    }
  }

  if (highCostRawModels.length > 0) {
    highCostRawModels.sort((a, b) => b.costCny - a.costCny);
    const totalHighCost = highCostRawModels.reduce((acc, m) => acc + m.costCny, 0);
    const totalHighCalls = highCostRawModels.reduce((acc, m) => acc + m.calls, 0);
    const totalHighUncached = highCostRawModels.reduce((acc, m) => acc + m.uncachedTokens, 0);
    const weightedAvgUncached =
      highCostRawModels.reduce((acc, m) => acc + m.avgUncached * m.calls, 0) / totalHighCalls;

    // Group all filtered events by session in chronological order to classify >=30K uncached spikes
    const eventsBySession = new Map<string, Array<{ e: UsageEvent; family: string; ctx: number }>>();
    for (const e of filteredEvents) {
      const sKey = `${e.tool}::${e.sessionId}`;
      const fam = engine.resolveModel(e.tool, e.rawModel).family;
      const ctx = e.inputUncached + e.cacheRead + e.cacheWrite;
      let arr = eventsBySession.get(sKey);
      if (!arr) {
        arr = [];
        eventsBySession.set(sKey, arr);
      }
      arr.push({ e, family: fam, ctx });
    }

    let spikeTotalTokens = 0;
    let spikeTotalCostCny = 0;
    let switchSpikeTokens = 0;
    let ttlSpikeTokens = 0;
    let netPasteSpikeTokens = 0;
    let otherEvictSpikeTokens = 0;

    for (const arr of eventsBySession.values()) {
      arr.sort((a, b) => a.e.tsMs - b.e.tsMs);
      for (let i = 0; i < arr.length; i++) {
        const cur = arr[i]!;
        if (!highCostModels.has(cur.family)) continue;
        if (cur.e.inputUncached < 30_000) continue;

        const rule = engine.resolveModel(cur.e.tool, cur.e.rawModel).rule;
        const isPeak = engine.isEventPeak(cur.e.tsMs);
        const rates = rule ? (isPeak && rule.peakRates ? rule.peakRates : rule.rates) : null;
        const rawCost = rates ? (cur.e.inputUncached * rates.input) / 1_000_000 : 0;
        const uncachedCostCny = rule ? (rule.currency === 'CNY' ? rawCost : rawCost * engine.config.usdToCny) : 0;

        spikeTotalTokens += cur.e.inputUncached;
        spikeTotalCostCny += uncachedCostCny;

        const prev = i > 0 ? arr[i - 1] : undefined;
        if (prev && cur.ctx - prev.ctx >= 30_000 && cur.ctx - prev.ctx >= cur.e.inputUncached * 0.5) {
          netPasteSpikeTokens += cur.e.inputUncached;
        } else if (prev && (prev.family !== cur.family || prev.e.rawModel !== cur.e.rawModel)) {
          switchSpikeTokens += cur.e.inputUncached;
        } else if (prev && cur.e.tsMs - prev.e.tsMs >= 270_000 && prev.ctx >= 50_000) {
          ttlSpikeTokens += cur.e.inputUncached;
        } else {
          otherEvictSpikeTokens += cur.e.inputUncached;
        }
      }
    }

    const evidence = highCostRawModels.slice(0, 4).map(
      (m) =>
        `${m.family}：${fmtInt(m.calls)} 次调用，官价 ${fmtCny(m.costCny)}，单次均未缓存输入 ${fmtK(m.avgUncached)}，缓存命中率 ${fmtPct(m.cacheHitRate)}，短输出(<300 tok)占比 ${fmtPct(m.shortOutputPct)}。`,
    );

    if (spikeTotalTokens > 0 && totalHighUncached > 0) {
      const spikeShare = (spikeTotalTokens / totalHighUncached) * 100;
      const parts: string[] = [];
      if (switchSpikeTokens > 0) {
        parts.push(`同会话模型切换(如 Plan Mode) ${fmtPct((switchSpikeTokens / spikeTotalTokens) * 100)}`);
      }
      if (ttlSpikeTokens > 0) {
        parts.push(`空闲 ≥4.5min TTL 过期 ${fmtPct((ttlSpikeTokens / spikeTotalTokens) * 100)}`);
      }
      if (otherEvictSpikeTokens > 0) {
        parts.push(`其他缓存失效/异步回调 ${fmtPct((otherEvictSpikeTokens / spikeTotalTokens) * 100)}`);
      }
      if (netPasteSpikeTokens > 0) {
        parts.push(`单次大块净新增内容 ${fmtPct((netPasteSpikeTokens / spikeTotalTokens) * 100)}`);
      }
      evidence.push(
        `单次 ≥30K 未缓存尖峰共 ${fmtM(spikeTotalTokens)}（占此类模型未缓存输入 ${fmtPct(spikeShare)}，对应输入官价约 ${fmtCny(spikeTotalCostCny)}），拆解：${parts.join('，')}。`,
      );
    }

    const impactCny = spikeTotalCostCny > 0 ? spikeTotalCostCny * 0.6 : totalHighCost * 0.25;
    findings.push({
      id: 'high-uncached-spike',
      severity: totalHighCost >= 500 ? 'high' : 'medium',
      title: '高单价模型在大上下文上高频出现未缓存尖峰（缓存穿透）',
      impactCny,
      summary: `${highCostRawModels.map((m) => m.family).join(' / ')} 合计 ${fmtCny(totalHighCost)}，单次均未缓存输入达 ${fmtK(weightedAvgUncached)}，其中 ≥30K 尖峰占未缓存总量 ${totalHighUncached > 0 ? fmtPct((spikeTotalTokens / totalHighUncached) * 100) : '0.0%'}。`,
      evidence,
      recommendation:
        '避免在 100K+ 大上下文上反复进出双模型 Plan Mode；离开超 10 分钟不再续聊 150K+ 老会话（直接新开会话引用落盘文件）；重执行轻架构任务（填表、调研、信息整理）默认切到 Flash 档。',
    });
  }

  // =========================================================================
  // Rule 5: Peak / Off-Peak Schedule Mismatch
  // =========================================================================
  let peakTotalCalls = 0;
  let peakHitCalls = 0;
  let peakActualCny = 0;
  let peakOffPeakCny = 0;
  const peakModelNames: string[] = [];

  for (const [fam, ft] of familyTotals.entries()) {
    if (!ft.hasPeakPricing || ft.calls < 20) continue;
    peakModelNames.push(fam);
    peakTotalCalls += ft.calls;
    peakHitCalls += ft.peakCalls;
    peakActualCny += ft.costCny;
    peakOffPeakCny += ft.allOffPeakCny;
  }

  if (peakTotalCalls > 0) {
    const peakShare = (peakHitCalls / peakTotalCalls) * 100;
    const surcharge = peakActualCny - peakOffPeakCny;
    const hasHeavyPeakChannel = Array.from(peakChannelStats.values()).some(
      (st) => st.calls >= 20 && (st.peakCalls / st.calls) * 100 >= 50 && st.costCny - st.offPeakCny >= 10,
    );
    if ((peakShare >= 30 && surcharge >= 20) || (peakShare >= 50 && peakTotalCalls >= 50) || hasHeavyPeakChannel) {
      const topPeakChannels = Array.from(peakChannelStats.entries())
        .filter(([, st]) => st.calls >= 20)
        .sort((a, b) => b[1].costCny - b[1].offPeakCny - (a[1].costCny - a[1].offPeakCny))
        .slice(0, 3);

      const evidence: string[] = [
        `峰谷计价模型（${peakModelNames.join(' / ')}）共 ${fmtInt(peakTotalCalls)} 次调用，其中 ${fmtPct(peakShare)} 落在工作日高峰时段（2× 费率）。`,
        `实际时段官价 ${fmtCny(peakActualCny)}，若在空闲时段执行仅需 ${fmtCny(peakOffPeakCny)}，高峰时段多付出约 ${fmtCny(surcharge)}。`,
      ];
      for (const [ch, st] of topPeakChannels) {
        evidence.push(
          `${ch}：高峰调用占比 ${fmtPct((st.peakCalls / st.calls) * 100)}（${fmtInt(st.peakCalls)}/${fmtInt(st.calls)}），高峰溢价约 ${fmtCny(st.costCny - st.offPeakCny)}。`,
        );
      }

      findings.push({
        id: 'peak-mismatch',
        severity: surcharge >= 100 ? 'high' : surcharge >= 30 ? 'medium' : 'low',
        title: `峰谷时段错配：${fmtPct(peakShare)} 的峰谷计价调用落在工作日高峰`,
        impactCny: surcharge,
        summary: `工作日高峰（09:00–12:00 / 14:00–18:00 CST）2× 费率带来约 ${fmtCny(surcharge)} 额外官价支出。`,
        evidence,
        recommendation:
          '工作日高峰优先消耗无峰谷溢价的包月订阅池；晚间 18:00 后、午休与周末将批量重构和长上下文排查切给 DeepSeek 官方 API（全线 5 折）。',
      });
    }
  }

  // =========================================================================
  // Rule 6: Tool & Channel Sprawl
  // =========================================================================
  const activeChannels = channelReport.rows.filter((r) => r.calls > 0 && r.key !== 'direct(antigravity)');
  if (activeChannels.length >= 5) {
    const totalNonAgCalls = activeChannels.reduce((acc, r) => acc + r.calls, 0);
    const tailChannels = activeChannels.filter(
      (r) => totalNonAgCalls > 0 && (r.calls / totalNonAgCalls) * 100 < 2,
    );
    const severity: AuditSeverity = activeChannels.length >= 8 ? 'medium' : 'low';

    const evidence: string[] = [
      `排除 IDE 内置通道后，调用分散在 ${activeChannels.length} 个独立通道：${activeChannels.map((c) => c.key).join(', ')}。`,
    ];
    if (tailChannels.length > 0) {
      evidence.push(
        `其中 ${tailChannels.length} 个长尾通道调用占比不足 2%（${tailChannels.map((c) => `${c.key}: ${c.calls}次`).join('，')}），跨通道切换既丢前缀缓存，也容易造成订阅未用满。`,
      );
    }

    findings.push({
      id: 'channel-sprawl',
      severity,
      title: `付费通道与工具过度分散（${activeChannels.length} 个活跃通道）`,
      impactCny: 0,
      summary: `非 IDE 通道数达到 ${activeChannels.length} 个，跨工具切换会破坏 Prompt Cache 前缀复用并分散订阅预算。`,
      evidence,
      recommendation:
        '日常主力收敛为「1 个海外强模型环境 + 最多 2 个国产通道」，单任务尽量在同一工具内完成；每周跑一次 toklens --last 7d --by channel 淘汰低杠杆通道。',
    });
  }

  findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || b.impactCny - a.impactCny);

  // Default domestic reference simulation for --for-ai if none specified
  const simTargets =
    params.simulateTargets && params.simulateTargets.length > 0
      ? params.simulateTargets
      : ['deepseek-v4.1-flash', 'minimax-m3.1-flash'];
  const simulations =
    filteredEvents.length > 0
      ? simulateModels(filteredEvents, familyReport.totals.turns, simTargets, engine, params.budgetCny)
      : [];

  const burst = familyReport.burst ?? {
    turns: computeRollingWindowBurst([], params.burstWindowHours ?? 5, tzOffset),
    calls: computeRollingWindowBurst([], params.burstWindowHours ?? 5, tzOffset),
  };

  return {
    range,
    usdToCny: engine.config.usdToCny,
    contextLimit,
    summary: {
      activeDays: familyReport.activeDays,
      sessions: sessions.size,
      calls: familyReport.totals.calls,
      turns: familyReport.totals.turns,
      totalInputTokens: totalInputAll,
      cacheHitRate: familyReport.totals.cacheHitRate,
      costCny: familyReport.totals.costCny,
      costUsd: familyReport.totals.costUsd,
      domesticCalls: familyReport.totals.domesticCalls,
      domesticCostCny: familyReport.totals.domesticCostCny,
      overseasCalls: familyReport.totals.overseasCalls,
      overseasCostCny: familyReport.totals.overseasCostCny,
    },
    findings,
    byFamily: familyReport.rows.map((r) => ({
      family: r.label,
      camp: r.camp ?? 'other',
      calls: r.calls,
      turns: r.turns,
      inputUncachedM: Number((r.inputUncached / 1_000_000).toFixed(2)),
      cacheReadM: Number((r.cacheRead / 1_000_000).toFixed(2)),
      cacheWriteM: Number((r.cacheWrite / 1_000_000).toFixed(2)),
      cacheHitRate: Number(r.cacheHitRate.toFixed(1)),
      outputM: Number((r.output / 1_000_000).toFixed(2)),
      costCny: Number(r.costCny.toFixed(2)),
    })),
    byTool: toolReport.rows.map((r) => ({
      tool: r.label,
      calls: r.calls,
      turns: r.turns,
      cacheHitRate: Number(r.cacheHitRate.toFixed(1)),
      costCny: Number(r.costCny.toFixed(2)),
    })),
    byChannel: channelReport.rows.map((r) => ({
      channel: r.label,
      calls: r.calls,
      turns: r.turns,
      costCny: Number(r.costCny.toFixed(2)),
    })),
    simulations,
    burst,
    diagnostics: params.diagnostics,
  };
}

function severityBadge(s: AuditSeverity): string {
  if (s === 'high') return pc.bgRed(pc.white(' HIGH '));
  if (s === 'medium') return pc.bgYellow(pc.black(' MED  '));
  return pc.bgBlue(pc.white(' LOW  '));
}

export function renderAuditReport(report: AuditReport, format: 'table' | 'md' | 'json'): string {
  if (format === 'json') {
    return JSON.stringify(report, null, 2);
  }
  if (format === 'md') {
    return renderAuditMarkdown(report);
  }
  return renderAuditTerminal(report);
}

function renderAuditTerminal(report: AuditReport): string {
  const out: string[] = [];
  const { summary, findings, range, diagnostics } = report;

  out.push(
    pc.bold(
      `toklens audit  ${range.label}  |  ${fmtInt(summary.calls)} 次调用 / ${fmtInt(summary.sessions)} 会话 / 官方估算 ${fmtCny(summary.costCny)}`,
    ),
  );
  out.push(
    pc.dim(
      `活跃 ${summary.activeDays} 天 | 缓存命中率 ${fmtPct(summary.cacheHitRate)} | 国产 ${fmtInt(summary.domesticCalls)} 次(${fmtCny(summary.domesticCostCny)}) / 海外 ${fmtInt(summary.overseasCalls)} 次(${fmtCny(summary.overseasCostCny)})`,
    ),
  );
  out.push('');

  if (summary.calls === 0) {
    out.push(pc.yellow('该时间范围内未找到本地模型调用记录。'));
    return out.join('\n');
  }

  if (findings.length === 0) {
    out.push(pc.green('✓ 未发现明显缓存击穿、超长上下文滚雪球、旧版溢价或峰谷错配问题。'));
  } else {
    out.push(pc.bold(`共检出 ${findings.length} 项可优化归因（按严重程度与影响金额排序）`));
    out.push('');

    findings.forEach((f, idx) => {
      const impact = f.impactCny >= 1 ? pc.yellow(` [影响约 ${fmtCny(f.impactCny)}]`) : '';
      out.push(`${severityBadge(f.severity)} ${pc.bold(`${idx + 1}. ${f.title}`)}${impact}`);
      for (const ev of f.evidence) {
        out.push(`   ${pc.dim('•')} ${ev}`);
      }
      if (f.topSessions && f.topSessions.length > 0) {
        const tbl = new Table({
          head: ['会话(脱敏)', '客户端', '涉及模型', '调用', '异常指标', '估算官价'].map((h) => pc.cyan(h)),
          colAligns: ['left', 'left', 'left', 'right', 'left', 'right'],
          style: { head: [], border: ['gray'], compact: true },
        });
        for (const s of f.topSessions) {
          tbl.push([
            s.sessionId,
            s.tool,
            s.models.join(' ↔ '),
            fmtInt(s.calls),
            s.metric,
            s.costCny !== undefined ? fmtCny(s.costCny) : '-',
          ]);
        }
        out.push(
          tbl
            .toString()
            .split('\n')
            .map((line) => `   ${line}`)
            .join('\n'),
        );
      }
      out.push(`   ${pc.green('→ 建议：')}${f.recommendation}`);
      out.push('');
    });
  }

  out.push(
    pc.dim(
      `提示：运行 "toklens audit --for-ai" 可导出脱敏后的结构化诊断包，直接发给你的 AI 助手结合实际订阅月费做深度方案优化。`,
    ),
  );
  out.push(
    pc.dim(
      `已扫描 ${diagnostics.toolsScanned.length} 个适配层 | 缓存命中 ${diagnostics.cacheHits} / 解析 ${diagnostics.cacheMisses} | 耗时 ${diagnostics.elapsedMs}ms`,
    ),
  );

  return out.join('\n');
}

function renderAuditMarkdown(report: AuditReport): string {
  const out: string[] = [];
  const { summary, findings, range } = report;

  out.push(`### toklens 用量归因与优化诊断（${range.label}）`);
  out.push('');
  out.push(
    `共统计 **${fmtInt(summary.calls)} 次调用** / **${fmtInt(summary.sessions)} 个会话** / 活跃 ${summary.activeDays} 天，整体缓存命中率 **${fmtPct(summary.cacheHitRate)}**，官方 API 折算 **${fmtCny(summary.costCny)}**（≈ $${summary.costUsd.toFixed(2)}）。`,
  );
  out.push('');

  if (findings.length === 0) {
    out.push('未发现明显的缓存击穿、超长上下文膨胀、旧版模型溢价或峰谷错配问题。');
    return out.join('\n');
  }

  findings.forEach((f, idx) => {
    const impact = f.impactCny >= 1 ? `（估算影响约 ${fmtCny(f.impactCny)}）` : '';
    out.push(`#### ${idx + 1}. [${f.severity.toUpperCase()}] ${f.title}${impact}`);
    out.push('');
    for (const ev of f.evidence) {
      out.push(`- ${ev}`);
    }
    if (f.topSessions && f.topSessions.length > 0) {
      out.push('');
      out.push('| 会话（脱敏） | 客户端 | 涉及模型 | 调用次数 | 异常指标 | 估算官价 |');
      out.push('| :--- | :--- | :--- | ---: | :--- | ---: |');
      for (const s of f.topSessions) {
        out.push(
          `| \`${s.sessionId}\` | ${s.tool} | ${s.models.join(' ↔ ')} | ${fmtInt(s.calls)} | ${s.metric} | ${s.costCny !== undefined ? fmtCny(s.costCny) : '-'} |`,
        );
      }
    }
    out.push('');
    out.push(`**建议动作**：${f.recommendation}`);
    out.push('');
  });

  return out.join('\n');
}

/**
 * Route B: Exports a privacy-safe, ready-to-paste diagnostic prompt + compact JSON bundle
 * so the user can hand it to their own AI (Claude Code / Codex / ChatGPT / Antigravity)
 * without giving toklens any API keys or uploading raw conversation text.
 */
export function renderAuditForAi(report: AuditReport): string {
  const payload = {
    range: report.range.label,
    usdToCny: report.usdToCny,
    contextLimit: report.contextLimit,
    summary: {
      activeDays: report.summary.activeDays,
      sessions: report.summary.sessions,
      calls: report.summary.calls,
      turns: report.summary.turns,
      cacheHitRatePct: Number(report.summary.cacheHitRate.toFixed(1)),
      costCny: Number(report.summary.costCny.toFixed(2)),
      costUsd: Number(report.summary.costUsd.toFixed(2)),
      domesticCalls: report.summary.domesticCalls,
      domesticCostCny: Number(report.summary.domesticCostCny.toFixed(2)),
      overseasCalls: report.summary.overseasCalls,
      overseasCostCny: Number(report.summary.overseasCostCny.toFixed(2)),
    },
    findings: report.findings.map((f) => ({
      id: f.id,
      severity: f.severity,
      title: f.title,
      impactCny: Number(f.impactCny.toFixed(2)),
      evidence: f.evidence,
      topSessions: f.topSessions?.slice(0, 3),
    })),
    byFamily: report.byFamily.slice(0, 15),
    byTool: report.byTool,
    byChannel: report.byChannel,
    simulations: report.simulations.map((s) => ({
      targetFamily: s.targetFamily,
      budgetCny: s.budgetCny,
      actualCny: Number(s.actualCny.toFixed(2)),
      allOffPeakCny: Number(s.allOffPeakCny.toFixed(2)),
      allPeakCny: Number(s.allPeakCny.toFixed(2)),
      costPer1kCallsCny: Number(s.costPer1kCallsCny.toFixed(2)),
      coverageForBudgetPct: Number(s.coverageForBudgetPct.toFixed(1)),
    })),
    burst5h: {
      turnsP50: report.burst.turns.p50,
      turnsP90: report.burst.turns.p90,
      turnsMax: report.burst.turns.max,
      callsP50: report.burst.calls.p50,
      callsP90: report.burst.calls.p90,
      callsMax: report.burst.calls.max,
    },
  };

  return [
    '请基于下面由 `toklens audit --for-ai` 本地生成的脱敏 AI 编程用量诊断包（不包含任何对话原文或本地路径），帮我做一次深度账单归因与使用习惯优化方案：',
    '',
    '1. 指出我当前最大的 3 个隐性浪费或与任务错配的问题（按可节省金额与对任务完成度的影响排序）；',
    '2. 结合我的真实缓存命中率、5 小时突发强度（`burst5h`）和 `simulations` 试算结果，给出适合我的「模型分级分工 + 峰谷时段路由 + 订阅/按量组合」方案；',
    '3. 如果我还没补充我当前每个月实际支付的订阅费用或预算上限，请在最后简短询问我（例如每月预算、现有订阅套餐），以便进一步核算真实杠杆倍数。',
    '',
    '```json',
    JSON.stringify(payload, null, 2),
    '```',
  ].join('\n');
}
