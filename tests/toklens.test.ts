import { describe, expect, it } from 'vitest';
import { parseAntigravityTranscript } from '../src/adapters/antigravity.js';
import { parseClaudeJsonlContent } from '../src/adapters/claude-code.js';
import { parseCodexJsonlContent } from '../src/adapters/codex.js';
import { buildReport, computeRollingWindowBurst, simulateModels } from '../src/analytics.js';
import { loadPricingConfig, PricingEngine } from '../src/pricing/engine.js';
import { isPeakHour, parseMonthStr, resolveDateRange } from '../src/time.js';
import type { UsageEvent } from '../src/types.js';

describe('time utilities', () => {
  it('parses calendar month in Asia/Shanghai (UTC+8)', () => {
    const r = parseMonthStr('2026-11');
    expect(r.startMs).toBe(Date.parse('2026-10-31T16:00:00.000Z'));
    expect(r.endMs).toBe(Date.parse('2026-11-30T16:00:00.000Z'));
  });

  it('detects DeepSeek Beijing peak vs off-peak hours accurately', () => {
    // 2026-11-02 is Monday
    expect(isPeakHour(Date.parse('2026-11-02T09:30:00+08:00'))).toBe(true);
    expect(isPeakHour(Date.parse('2026-11-02T12:30:00+08:00'))).toBe(false);
    expect(isPeakHour(Date.parse('2026-11-02T15:00:00+08:00'))).toBe(true);
    expect(isPeakHour(Date.parse('2026-11-02T20:00:00+08:00'))).toBe(false);
    // 2026-11-07 is Saturday (off-peak all day)
    expect(isPeakHour(Date.parse('2026-11-07T10:00:00+08:00'))).toBe(false);
    // Holiday override
    expect(
      isPeakHour(
        Date.parse('2026-10-01T10:00:00+08:00'),
        480,
        [
          [9, 12],
          [14, 18],
        ],
        new Set(['2026-10-01']),
      ),
    ).toBe(false);
  });

  it('resolves --last 7d and --today ranges', () => {
    const now = Date.parse('2026-12-03T11:30:00+08:00');
    const r7 = resolveDateRange({ last: '7d' }, now);
    expect(r7.startMs).toBe(Date.parse('2026-11-27T00:00:00+08:00'));
    expect(r7.endMs).toBe(Date.parse('2026-12-04T00:00:00+08:00'));

    const rt = resolveDateRange({ today: true }, now);
    expect(rt.startMs).toBe(Date.parse('2026-12-03T00:00:00+08:00'));
    expect(rt.endMs).toBe(Date.parse('2026-12-04T00:00:00+08:00'));
  });
});

describe('pricing engine', () => {
  const engine = new PricingEngine(loadPricingConfig('/nonexistent/override.json', 7.2));

  it('matches MiniMax-M3.1-Flash exact official pricing to 9 decimals', () => {
    // Verified against live OpenCode cost field: input=81489, output+reasoning=631, cache_read=189 -> $0.012604785
    const ev: UsageEvent = {
      tool: 'opencode',
      sessionId: 's1',
      rawModel: 'minimax/MiniMax-M3.1-Flash',
      tsMs: Date.parse('2026-11-10T22:00:00+08:00'),
      inputUncached: 81489,
      cacheRead: 189,
      cacheWrite: 0,
      output: 119 + 512,
      reasoning: 512,
    };
    const res = engine.calculateEventCost(ev);
    expect(res.costUsd).toBeCloseTo(0.012604785, 9);
    expect(res.costCny).toBeCloseTo((81489 * 1.0 + 189 * 0.1 + 631 * 4.0) / 1e6, 9);
  });

  it('applies DeepSeek-V4.1-Flash 2x peak pricing vs off-peak pricing', () => {
    const base: Omit<UsageEvent, 'tsMs'> = {
      tool: 'claude-code',
      sessionId: 's1',
      rawModel: 'opencode-go/deepseek-v4.1-flash',
      inputUncached: 1_000_000,
      cacheRead: 10_000_000,
      cacheWrite: 0,
      output: 500_000,
      reasoning: 0,
    };
    const off = engine.calculateEventCost({
      ...base,
      tsMs: Date.parse('2026-11-02T22:00:00+08:00'),
    });
    const peak = engine.calculateEventCost({
      ...base,
      tsMs: Date.parse('2026-11-02T10:00:00+08:00'),
    });
    // Off-peak: 1*1 + 10*0.02 + 0.5*4 = 3.20 CNY
    expect(off.costCny).toBeCloseTo(3.2, 6);
    expect(peak.costCny).toBeCloseTo(6.4, 6);
  });
});

describe('adapters parsing and deduplication', () => {
  it('deduplicates Claude Code streaming lines by (sessionId, message.id)', () => {
    const lines = [
      JSON.stringify({
        type: 'user',
        sessionId: 's1',
        timestamp: '2026-11-10T10:00:00Z',
        message: { content: 'hello' },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 's1',
        timestamp: '2026-11-10T10:00:02Z',
        message: {
          id: 'msg_1',
          model: 'opencode-go/deepseek-v4.1-flash',
          usage: { input_tokens: 1000, cache_read_input_tokens: 5000, output_tokens: 50 },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 's1',
        timestamp: '2026-11-10T10:00:03Z',
        message: {
          id: 'msg_1',
          model: 'opencode-go/deepseek-v4.1-flash',
          usage: { input_tokens: 1000, cache_read_input_tokens: 5000, output_tokens: 120 },
        },
      }),
      // Tool result user message should NOT count as a user turn
      JSON.stringify({
        type: 'user',
        sessionId: 's1',
        timestamp: '2026-11-10T10:00:04Z',
        message: { content: [{ type: 'tool_result', content: 'ok' }] },
      }),
    ].join('\n');

    const parsed = parseClaudeJsonlContent(lines, 'fallback');
    expect(parsed.usageEvents).toHaveLength(1);
    expect(parsed.usageEvents[0]!.output).toBe(120);
    expect(parsed.turnEvents).toHaveLength(1);
  });

  it('computes Codex cumulative token deltas and subtracts cached tokens from inclusive input', () => {
    const lines = [
      JSON.stringify({ type: 'session_meta', timestamp: '2026-11-05T03:00:00Z', payload: { id: 'c1' } }),
      JSON.stringify({ type: 'turn_context', timestamp: '2026-11-05T03:00:01Z', payload: { model: 'gpt-6.2-sol' } }),
      JSON.stringify({ type: 'event_msg', timestamp: '2026-11-05T03:00:01Z', payload: { type: 'task_started' } }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-11-05T03:00:10Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 30000, cached_input_tokens: 4000, cache_write_input_tokens: 0, output_tokens: 200, reasoning_output_tokens: 50 },
            last_token_usage: { input_tokens: 30000, cached_input_tokens: 4000, cache_write_input_tokens: 0, output_tokens: 200, reasoning_output_tokens: 50 },
          },
        },
      }),
      // Duplicate identical snapshot must be ignored
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-11-05T03:00:11Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 30000, cached_input_tokens: 4000, cache_write_input_tokens: 0, output_tokens: 200, reasoning_output_tokens: 50 },
          },
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-11-05T03:00:20Z',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 70000, cached_input_tokens: 34000, cache_write_input_tokens: 0, output_tokens: 500, reasoning_output_tokens: 100 },
          },
        },
      }),
    ].join('\n');

    const parsed = parseCodexJsonlContent(lines, 'fallback');
    expect(parsed.turnEvents).toHaveLength(1);
    expect(parsed.usageEvents).toHaveLength(2);
    expect(parsed.usageEvents[0]!.inputUncached).toBe(26000);
    expect(parsed.usageEvents[0]!.cacheRead).toBe(4000);
    // Second delta: total_in=40000, cr=30000 -> uncached=10000, out=300
    expect(parsed.usageEvents[1]!.inputUncached).toBe(10000);
    expect(parsed.usageEvents[1]!.cacheRead).toBe(30000);
    expect(parsed.usageEvents[1]!.output).toBe(300);
  });

  it('extracts Antigravity decimal model names and keeps input separate from cache_read', () => {
    const lines = [
      JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: '2026-11-10T10:00:00Z', content: 'hi' }),
      JSON.stringify({
        type: 'SYSTEM_MESSAGE',
        created_at: '2026-11-10T10:00:00Z',
        content: 'The user changed setting `Model Selection` from None to Gemini 3.8 Flash (High). No need to comment.',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-10T10:00:05Z',
        input_tokens: 12000,
        cache_read_tokens: 50000,
        output_tokens: 300,
      }),
    ].join('\n');

    const parsed = parseAntigravityTranscript(lines, 'conv-1', 'Antigravity (unspecified)');
    expect(parsed.turnEvents[0]!.rawModel).toBe('Gemini 3.8 Flash (High)');
    expect(parsed.usageEvents[0]!.rawModel).toBe('Gemini 3.8 Flash (High)');
    expect(parsed.usageEvents[0]!.inputUncached).toBe(12000);
    expect(parsed.usageEvents[0]!.cacheRead).toBe(50000);
  });
});

describe('analytics: burst window and simulation', () => {
  it('computes 5-hour rolling window percentiles and peak', () => {
    const base = Date.parse('2026-11-10T10:00:00+08:00');
    const ts = [
      base,
      base + 60_000,
      base + 120_000,
      base + 180_000,
      base + 6 * 3_600_000, // outside 5h window
    ];
    const burst = computeRollingWindowBurst(ts, 5, 480);
    expect(burst.max).toBe(4);
    expect(burst.total).toBe(5);
  });

  it('simulates migration cost accurately', () => {
    const engine = new PricingEngine(loadPricingConfig('/nonexistent/override.json', 7.2));
    const events: UsageEvent[] = [
      {
        tool: 'claude-code',
        sessionId: 's1',
        rawModel: 'gpt-6.2-sol',
        tsMs: Date.parse('2026-11-08T22:00:00+08:00'), // Sunday off-peak
        inputUncached: 10_000_000,
        cacheRead: 100_000_000,
        cacheWrite: 0,
        output: 2_000_000,
        reasoning: 0,
      },
    ];
    const sims = simulateModels(events, 50, ['deepseek-v4.1-flash', 'minimax-m3.1-flash'], engine);
    // DeepSeek off-peak: 10*1 + 100*0.02 + 2*4 = 20 CNY
    expect(sims[0]!.actualCny).toBeCloseTo(20.0, 5);
    // MiniMax: 10*1 + 100*0.10 + 2*4 = 28 CNY
    expect(sims[1]!.actualCny).toBeCloseTo(28.0, 5);
  });

  it('builds grouped report cleanly', () => {
    const engine = new PricingEngine(loadPricingConfig('/nonexistent/override.json', 7.2));
    const report = buildReport({
      data: {
        usageEvents: [
          {
            tool: 'opencode',
            sessionId: 's1',
            rawModel: 'opencode-go/deepseek-v4.1-flash',
            tsMs: Date.parse('2026-11-08T22:00:00+08:00'),
            inputUncached: 1_000_000,
            cacheRead: 10_000_000,
            cacheWrite: 0,
            output: 500_000,
            reasoning: 100_000,
          },
        ],
        turnEvents: [
          {
            tool: 'opencode',
            sessionId: 's1',
            rawModel: 'opencode-go/deepseek-v4.1-flash',
            tsMs: Date.parse('2026-11-08T22:00:00+08:00'),
          },
        ],
      },
      range: parseMonthStr('2026-11'),
      engine,
      groupBy: 'family',
      campFilter: 'all',
      simulateTargets: [],
      includeBurst: true,
      diagnostics: { cacheHits: 0, cacheMisses: 1, elapsedMs: 5, toolsScanned: ['opencode'] },
    });
    expect(report.totals.calls).toBe(1);
    expect(report.totals.costCny).toBeCloseTo(3.2, 6);
    expect(report.burst?.turns.max).toBe(1);
  });
});
