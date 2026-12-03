import Table from 'cli-table3';
import pc from 'picocolors';
import type { AnalysisReport, ModelCamp, OutputFormat } from './types.js';

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function fmtM(tokens: number): string {
  return (tokens / 1_000_000).toFixed(2);
}

function fmtPct(val: number): string {
  return `${val.toFixed(1)}%`;
}

function fmtCny(val: number): string {
  return `¥${val.toFixed(2)}`;
}

function fmtCamp(camp?: ModelCamp): string {
  if (camp === 'domestic') return '国产';
  if (camp === 'overseas') return '海外';
  return '其他';
}

function firstColHeader(groupBy: AnalysisReport['groupBy']): string {
  switch (groupBy) {
    case 'family':
      return '模型家族';
    case 'tool':
      return '客户端';
    case 'channel':
      return '通道/来源';
    case 'day':
      return '日期';
  }
}

export function renderReport(report: AnalysisReport, format: OutputFormat): string {
  if (format === 'json') {
    return JSON.stringify(report, null, 2);
  }
  if (format === 'csv') {
    return renderCsv(report);
  }
  if (format === 'md') {
    return renderMarkdown(report);
  }
  return renderTerminalTable(report);
}

function renderTerminalTable(report: AnalysisReport): string {
  const out: string[] = [];
  const { totals, range, activeDays, groupBy, diagnostics } = report;

  out.push(
    pc.bold(
      `toklens  ${range.label}  |  活跃 ${activeDays} 天  |  汇率 1 USD = ¥${report.usdToCny.toFixed(2)}`,
    ),
  );

  if (report.rows.length === 0) {
    out.push(pc.yellow('该时间范围内未找到本地模型调用记录。'));
    return out.join('\n');
  }

  const showCamp = groupBy === 'family';
  const showNote = groupBy === 'family';
  const showCw = totals.cacheWrite > 0;

  const head = [firstColHeader(groupBy)];
  if (showCamp) head.push('阵营');
  head.push('调用次数', '用户轮次', '未缓存输入(M)', '缓存读取(M)');
  if (showCw) head.push('缓存写(M)');
  head.push('命中率', '输出(M)', '官方API估算');
  if (showNote) head.push('计价依据');

  const colAligns: Array<'left' | 'right' | 'center'> = ['left'];
  if (showCamp) colAligns.push('center');
  colAligns.push('right', 'right', 'right', 'right');
  if (showCw) colAligns.push('right');
  colAligns.push('right', 'right', 'right');
  if (showNote) colAligns.push('left');

  const table = new Table({
    head: head.map((h) => pc.cyan(h)),
    colAligns,
    style: { head: [], border: ['gray'], compact: true },
  });

  for (const r of report.rows) {
    const row: string[] = [r.unpriced ? pc.yellow(r.label) : r.label];
    if (showCamp) {
      row.push(r.camp === 'domestic' ? pc.green(fmtCamp(r.camp)) : fmtCamp(r.camp));
    }
    row.push(fmtInt(r.calls), fmtInt(r.turns), fmtM(r.inputUncached), fmtM(r.cacheRead));
    if (showCw) row.push(fmtM(r.cacheWrite));
    row.push(
      fmtPct(r.cacheHitRate),
      fmtM(r.output),
      r.costCny > 0 ? pc.bold(fmtCny(r.costCny)) : pc.dim(fmtCny(0)),
    );
    if (showNote) row.push(pc.dim(r.note));
    table.push(row);
  }

  const totalRow: string[] = [pc.bold('合计')];
  if (showCamp) totalRow.push('—');
  totalRow.push(
    pc.bold(fmtInt(totals.calls)),
    pc.bold(fmtInt(totals.turns)),
    pc.bold(fmtM(totals.inputUncached)),
    pc.bold(fmtM(totals.cacheRead)),
  );
  if (showCw) totalRow.push(pc.bold(fmtM(totals.cacheWrite)));
  totalRow.push(
    pc.bold(fmtPct(totals.cacheHitRate)),
    pc.bold(fmtM(totals.output)),
    pc.bold(pc.yellow(fmtCny(totals.costCny))),
  );
  if (showNote) {
    totalRow.push(pc.dim(`≈ $${totals.costUsd.toFixed(2)}`));
  }
  table.push(totalRow);

  out.push(table.toString());

  // Domestic vs Overseas summary
  const domCallShare = totals.calls > 0 ? (totals.domesticCalls / totals.calls) * 100 : 0;
  const domCostShare = totals.costCny > 0 ? (totals.domesticCostCny / totals.costCny) * 100 : 0;
  const overCostShare = totals.costCny > 0 ? (totals.overseasCostCny / totals.costCny) * 100 : 0;

  out.push(
    `阵营汇总: 国产 ${fmtInt(totals.domesticCalls)} 次 (${fmtPct(domCallShare)}) -> ${pc.green(fmtCny(totals.domesticCostCny))} (${fmtPct(domCostShare)})` +
      `  |  海外 ${fmtInt(totals.overseasCalls)} 次 -> ${pc.yellow(fmtCny(totals.overseasCostCny))} (${fmtPct(overCostShare)})`,
  );

  // Simulations
  if (report.simulations.length > 0) {
    const budgetCny = report.simulations[0]!.budgetCny;
    const budgetLabel = Number.isInteger(budgetCny) ? String(budgetCny) : budgetCny.toFixed(2);
    out.push('');
    out.push(pc.bold('迁移成本试算（按当前筛选范围内真实 Token 比例与峰谷时段）'));
    const simTable = new Table({
      head: [
        '目标模型',
        '实际时段估算',
        '全空闲估算',
        '全高峰估算',
        '构成(输入/缓存/输出)',
        '¥/千次调用',
        `¥${budgetLabel}可覆盖`,
      ].map((h) => pc.cyan(h)),
      colAligns: ['left', 'right', 'right', 'right', 'right', 'right', 'right'],
      style: { head: [], border: ['gray'], compact: true },
    });
    for (const s of report.simulations) {
      simTable.push([
        s.targetFamily,
        pc.bold(fmtCny(s.actualCny)),
        fmtCny(s.allOffPeakCny),
        fmtCny(s.allPeakCny),
        `${fmtCny(s.inputCny)} / ${fmtCny(s.cacheReadCny)} / ${fmtCny(s.outputCny)}`,
        fmtCny(s.costPer1kCallsCny),
        `${fmtPct(s.coverageForBudgetPct)} (${fmtInt(s.callsForBudget)}次)`,
      ]);
    }
    out.push(simTable.toString());
  }

  // Burst stats
  if (report.burst) {
    out.push('');
    const { turns, calls } = report.burst;
    out.push(pc.bold(`${turns.windowHours} 小时滚动窗口突发强度（用于对照订阅限流）`));
    out.push(
      `  用户轮次/${turns.windowHours}h: P50=${turns.p50}  P75=${turns.p75}  P90=${turns.p90}  P95=${turns.p95}  P99=${turns.p99}  Max=${pc.bold(String(turns.max))} (${turns.maxAt ?? '-'})`,
    );
    out.push(
      `  模型调用/${calls.windowHours}h: P50=${calls.p50}  P75=${calls.p75}  P90=${calls.p90}  P95=${calls.p95}  P99=${calls.p99}  Max=${pc.bold(String(calls.max))} (${calls.maxAt ?? '-'})`,
    );
  }

  const activeTools = Array.from(new Set(report.rows.flatMap((r) => r.tools))).sort();
  const toolSummary =
    activeTools.length > 0
      ? `已扫描 ${diagnostics.toolsScanned.length} 个适配层 (命中: ${activeTools.join(', ')})`
      : `已扫描 ${diagnostics.toolsScanned.length} 个适配层`;
  out.push(
    pc.dim(
      `${toolSummary} | 缓存命中 ${diagnostics.cacheHits} / 解析 ${diagnostics.cacheMisses} | 耗时 ${diagnostics.elapsedMs}ms`,
    ),
  );

  return out.join('\n');
}

function renderMarkdown(report: AnalysisReport): string {
  const out: string[] = [];
  const { totals, range, activeDays, groupBy } = report;
  const showCamp = groupBy === 'family';
  const showNote = groupBy === 'family';
  const showCw = totals.cacheWrite > 0;

  out.push(`### AI 模型用量与官方 API 计价统计（${range.label}）`);
  out.push('');
  out.push(`活跃天数：${activeDays} 天｜汇率参考：1 USD = ¥${report.usdToCny.toFixed(2)}`);
  out.push('');

  const headers = [firstColHeader(groupBy)];
  const aligns = [':---'];
  if (showCamp) {
    headers.push('阵营');
    aligns.push(':---:');
  }
  headers.push('调用次数', '用户轮次', '未缓存输入 (M)', '缓存读取 (M)');
  aligns.push('---:', '---:', '---:', '---:');
  if (showCw) {
    headers.push('缓存写入 (M)');
    aligns.push('---:');
  }
  headers.push('缓存命中率', '输出 (M)', '官方 API 估算 (CNY)');
  aligns.push('---:', '---:', '---:');
  if (showNote) {
    headers.push('计价依据');
    aligns.push(':---');
  }

  out.push(`| ${headers.join(' | ')} |`);
  out.push(`| ${aligns.join(' | ')} |`);

  for (const r of report.rows) {
    const cols = [r.label];
    if (showCamp) cols.push(fmtCamp(r.camp));
    cols.push(fmtInt(r.calls), fmtInt(r.turns), fmtM(r.inputUncached), fmtM(r.cacheRead));
    if (showCw) cols.push(fmtM(r.cacheWrite));
    cols.push(fmtPct(r.cacheHitRate), fmtM(r.output), fmtCny(r.costCny));
    if (showNote) cols.push(r.note);
    out.push(`| ${cols.join(' | ')} |`);
  }

  const totCols = ['**合计**'];
  if (showCamp) totCols.push('—');
  totCols.push(
    `**${fmtInt(totals.calls)}**`,
    `**${fmtInt(totals.turns)}**`,
    `**${fmtM(totals.inputUncached)}**`,
    `**${fmtM(totals.cacheRead)}**`,
  );
  if (showCw) totCols.push(`**${fmtM(totals.cacheWrite)}**`);
  totCols.push(
    `**${fmtPct(totals.cacheHitRate)}**`,
    `**${fmtM(totals.output)}**`,
    `**${fmtCny(totals.costCny)}**`,
  );
  if (showNote) totCols.push(`≈ $${totals.costUsd.toFixed(2)}`);
  out.push(`| ${totCols.join(' | ')} |`);

  if (report.simulations.length > 0) {
    const budgetCny = report.simulations[0]!.budgetCny;
    const budgetLabel = Number.isInteger(budgetCny) ? String(budgetCny) : budgetCny.toFixed(2);
    out.push('');
    out.push('#### 迁移成本试算');
    out.push('');
    out.push(
      `| 目标模型 | 实际时段估算 | 全空闲估算 | 全高峰估算 | 构成（输入 / 缓存 / 输出） | ¥/千次调用 | ¥${budgetLabel} 可覆盖 |`,
    );
    out.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const s of report.simulations) {
      out.push(
        `| ${s.targetFamily} | ${fmtCny(s.actualCny)} | ${fmtCny(s.allOffPeakCny)} | ${fmtCny(s.allPeakCny)} | ${fmtCny(s.inputCny)} / ${fmtCny(s.cacheReadCny)} / ${fmtCny(s.outputCny)} | ${fmtCny(s.costPer1kCallsCny)} | ${fmtPct(s.coverageForBudgetPct)} (${fmtInt(s.callsForBudget)}次) |`,
      );
    }
  }

  if (report.burst) {
    const { turns, calls } = report.burst;
    out.push('');
    out.push(`#### ${turns.windowHours} 小时滚动窗口突发强度`);
    out.push('');
    out.push(
      `- 用户轮次：P50=${turns.p50} / P75=${turns.p75} / P90=${turns.p90} / P95=${turns.p95} / P99=${turns.p99} / Max=${turns.max}（${turns.maxAt ?? '-'}）`,
    );
    out.push(
      `- 模型调用：P50=${calls.p50} / P75=${calls.p75} / P90=${calls.p90} / P95=${calls.p95} / P99=${calls.p99} / Max=${calls.max}（${calls.maxAt ?? '-'}）`,
    );
  }

  return out.join('\n');
}

function csvEscape(v: string | number): string {
  const s = String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function renderCsv(report: AnalysisReport): string {
  const header = [
    'key',
    'camp',
    'calls',
    'turns',
    'input_uncached',
    'cache_read',
    'cache_write',
    'cache_hit_pct',
    'output',
    'cost_cny',
    'cost_usd',
    'note',
  ];
  const lines = [header.join(',')];
  for (const r of report.rows) {
    lines.push(
      [
        r.label,
        r.camp ?? '',
        r.calls,
        r.turns,
        r.inputUncached,
        r.cacheRead,
        r.cacheWrite,
        r.cacheHitRate.toFixed(2),
        r.output,
        r.costCny.toFixed(4),
        r.costUsd.toFixed(4),
        r.note,
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  return lines.join('\n');
}
