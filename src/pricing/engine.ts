import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import defaultPricingJson from './default-pricing.json' with { type: 'json' };
import { isPeakHour } from '../time.js';
import type { ModelCamp, ModelPriceRule, PricingConfig, TokenRates, UsageEvent } from '../types.js';

export function getUserPricingPath(): string {
  return path.join(os.homedir(), '.config', 'toklens', 'pricing.json');
}

export function loadPricingConfig(customPath?: string, fxOverride?: number): PricingConfig {
  const base: PricingConfig = structuredClone(defaultPricingJson as PricingConfig);
  const overridePath = customPath ?? getUserPricingPath();

  if (fs.existsSync(overridePath)) {
    const raw = JSON.parse(fs.readFileSync(overridePath, 'utf8')) as Partial<PricingConfig>;
    if (typeof raw.usdToCny === 'number' && raw.usdToCny > 0) {
      base.usdToCny = raw.usdToCny;
    }
    if (typeof raw.defaultBudgetCny === 'number' && raw.defaultBudgetCny > 0) {
      base.defaultBudgetCny = raw.defaultBudgetCny;
    }
    if (typeof raw.peakTimezoneOffsetMinutes === 'number') {
      base.peakTimezoneOffsetMinutes = raw.peakTimezoneOffsetMinutes;
    }
    if (Array.isArray(raw.peakHours)) {
      base.peakHours = raw.peakHours;
    }
    if (Array.isArray(raw.holidays)) {
      base.holidays = raw.holidays;
    }
    if (Array.isArray(raw.models)) {
      // User models take priority: replace matching family or prepend new rules
      const merged = [...raw.models];
      const overriddenFamilies = new Set(raw.models.map((m) => m.family.toLowerCase()));
      for (const m of base.models) {
        if (!overriddenFamilies.has(m.family.toLowerCase())) {
          merged.push(m);
        }
      }
      base.models = merged;
    }
  }

  if (typeof fxOverride === 'number' && Number.isFinite(fxOverride) && fxOverride > 0) {
    base.usdToCny = fxOverride;
  }
  return base;
}

export interface ResolvedModel {
  family: string;
  camp: ModelCamp;
  channel: string;
  rule: ModelPriceRule | null;
}

export function extractChannel(tool: string, rawModel: string): string {
  const idx = rawModel.indexOf('/');
  if (idx > 0) {
    return rawModel.slice(0, idx);
  }
  return `direct(${tool})`;
}

export class PricingEngine {
  readonly config: PricingConfig;
  private readonly holidaySet: Set<string>;
  private readonly resolveCache = new Map<string, ResolvedModel>();

  constructor(config: PricingConfig) {
    this.config = config;
    this.holidaySet = new Set(config.holidays);
  }

  resolveModel(tool: string, rawModel: string): ResolvedModel {
    const cacheKey = `${tool}::${rawModel}`;
    const cached = this.resolveCache.get(cacheKey);
    if (cached) return cached;

    const lower = rawModel.toLowerCase();
    const channel = extractChannel(tool, rawModel);

    for (const rule of this.config.models) {
      if (rule.matchers.some((m) => lower.includes(m.toLowerCase()))) {
        const res: ResolvedModel = {
          family: rule.family,
          camp: rule.camp,
          channel,
          rule,
        };
        this.resolveCache.set(cacheKey, res);
        return res;
      }
    }

    const res: ResolvedModel = {
      family: rawModel || 'unknown',
      camp: 'other',
      channel,
      rule: null,
    };
    this.resolveCache.set(cacheKey, res);
    return res;
  }

  findRuleByFamilyOrAlias(query: string): ModelPriceRule | null {
    const q = query.trim().toLowerCase();
    for (const rule of this.config.models) {
      if (rule.family.toLowerCase() === q) return rule;
    }
    for (const rule of this.config.models) {
      if (
        rule.family.toLowerCase().includes(q) ||
        rule.matchers.some((m) => m.toLowerCase().includes(q) || q.includes(m.toLowerCase()))
      ) {
        return rule;
      }
    }
    return null;
  }

  isEventPeak(tsMs: number): boolean {
    return isPeakHour(
      tsMs,
      this.config.peakTimezoneOffsetMinutes,
      this.config.peakHours,
      this.holidaySet,
    );
  }

  calculateEventCost(
    event: UsageEvent,
    ruleOverride?: ModelPriceRule | null,
  ): { costCny: number; costUsd: number; isPeak: boolean; unpriced: boolean } {
    const rule =
      ruleOverride !== undefined
        ? ruleOverride
        : this.resolveModel(event.tool, event.rawModel).rule;

    const isPeak = this.isEventPeak(event.tsMs);

    if (!rule) {
      return { costCny: 0, costUsd: 0, isPeak, unpriced: true };
    }
    if (rule.unbilled) {
      return { costCny: 0, costUsd: 0, isPeak, unpriced: false };
    }

    const activeRates: TokenRates = isPeak && rule.peakRates ? rule.peakRates : rule.rates;
    const rawPrimary = computeTokenCost(event, activeRates);

    if (rule.currency === 'CNY') {
      const costCny = rawPrimary;
      const usdRateObj = isPeak && rule.usdPeakRates ? rule.usdPeakRates : rule.usdRates;
      const costUsd = usdRateObj ? computeTokenCost(event, usdRateObj) : costCny / this.config.usdToCny;
      return { costCny, costUsd, isPeak, unpriced: false };
    }

    const costUsd = rawPrimary;
    const costCny = costUsd * this.config.usdToCny;
    return { costCny, costUsd, isPeak, unpriced: false };
  }
}

export function computeTokenCost(
  tokens: Pick<UsageEvent, 'inputUncached' | 'cacheRead' | 'cacheWrite' | 'output'>,
  rates: TokenRates,
): number {
  const cwRate = rates.cacheWrite ?? rates.input;
  return (
    (tokens.inputUncached * rates.input +
      tokens.cacheRead * rates.cacheRead +
      tokens.cacheWrite * cwRate +
      tokens.output * rates.output) /
    1_000_000
  );
}
