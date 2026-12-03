export type ToolName =
  | 'claude-code'
  | 'codex'
  | 'opencode'
  | 'minimax-mavis'
  | 'antigravity'
  | 'gemini-cli'
  | 'qwen-code'
  | 'kimi-code'
  | 'deepseek-harness'
  | 'codebuddy'
  | 'workbuddy'
  | 'pi'
  | 'openclaw'
  | 'vscode-cline';

export type ModelCamp = 'domestic' | 'overseas' | 'other';

export interface UsageEvent {
  tool: ToolName;
  sessionId: string;
  rawModel: string;
  tsMs: number;
  inputUncached: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
}

export interface TurnEvent {
  tool: ToolName;
  sessionId: string;
  rawModel: string;
  tsMs: number;
}

export interface ParsedSourceData {
  usageEvents: UsageEvent[];
  turnEvents: TurnEvent[];
}

export interface TokenRates {
  input: number;
  cacheRead: number;
  cacheWrite?: number;
  output: number;
}

export interface ModelPriceRule {
  family: string;
  camp: ModelCamp;
  currency: 'CNY' | 'USD';
  rates: TokenRates;
  /** Optional peak-hour rates (e.g., DeepSeek CST Mon-Fri 09:00-12:00 & 14:00-18:00) */
  peakRates?: TokenRates;
  /** Optional explicit USD rates when currency is CNY (or vice versa) */
  usdRates?: TokenRates;
  usdPeakRates?: TokenRates;
  /** Short note displayed in report */
  note: string;
  /** Substring or exact matchers (case-insensitive) */
  matchers: string[];
  /** Exclude from billed external cost (e.g., free models / internal auto-review) */
  unbilled?: boolean;
}

export interface PricingConfig {
  usdToCny: number;
  /** Default monthly budget in CNY used by --simulate coverage calculations */
  defaultBudgetCny?: number;
  peakTimezoneOffsetMinutes: number;
  peakHours: Array<[number, number]>;
  /** Public holidays (YYYY-MM-DD) exempt from peak pricing */
  holidays: string[];
  models: ModelPriceRule[];
}

export type GroupBy = 'family' | 'tool' | 'channel' | 'day';
export type OutputFormat = 'table' | 'md' | 'json' | 'csv';
export type CampFilter = 'all' | 'domestic' | 'overseas';

export interface DateRange {
  startMs: number;
  endMs: number;
  label: string;
}

export interface AggregatedRow {
  key: string;
  label: string;
  camp?: ModelCamp;
  tools: string[];
  sessions: number;
  days: number;
  calls: number;
  turns: number;
  inputUncached: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  cacheHitRate: number;
  peakInputShare: number;
  costCny: number;
  costUsd: number;
  note: string;
  unpriced: boolean;
}

export interface SimulationResult {
  targetFamily: string;
  budgetCny: number;
  actualCny: number;
  allOffPeakCny: number;
  allPeakCny: number;
  inputCny: number;
  cacheReadCny: number;
  outputCny: number;
  costPer1kCallsCny: number;
  costPer100TurnsCny: number;
  coverageForBudgetPct: number;
  callsForBudget: number;
}

export interface BurstStats {
  windowHours: number;
  total: number;
  p50: number;
  p75: number;
  p90: number;
  p95: number;
  p99: number;
  max: number;
  maxAt: string | null;
}

export interface AnalysisReport {
  range: DateRange;
  groupBy: GroupBy;
  usdToCny: number;
  activeDays: number;
  rows: AggregatedRow[];
  totals: {
    calls: number;
    turns: number;
    inputUncached: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    cacheHitRate: number;
    costCny: number;
    costUsd: number;
    domesticCalls: number;
    domesticTurns: number;
    domesticCostCny: number;
    overseasCalls: number;
    overseasTurns: number;
    overseasCostCny: number;
    unpricedCalls: number;
  };
  simulations: SimulationResult[];
  burst?: {
    turns: BurstStats;
    calls: BurstStats;
  };
  diagnostics: {
    cacheHits: number;
    cacheMisses: number;
    elapsedMs: number;
    toolsScanned: string[];
  };
}
