import { describe, expect, it } from 'vitest';
import { parseAntigravityTranscript } from '../src/adapters/antigravity.js';
import { parseClaudeJsonlContent } from '../src/adapters/claude-code.js';
import { parseCodeBuddyJsonl } from '../src/adapters/codebuddy.js';
import { parseCodexJsonlContent } from '../src/adapters/codex.js';
import { parseDeepSeekHarnessJsonl } from '../src/adapters/deepseek-harness.js';
import { parseGeminiFamilySession } from '../src/adapters/gemini-qwen.js';
import { normalizeToolName } from '../src/adapters/index.js';
import { parseKimiWireJsonl } from '../src/adapters/kimi-code.js';
import { parsePiSessionJsonl } from '../src/adapters/pi-openclaw.js';
import { parseClineUiMessages } from '../src/adapters/vscode-cline.js';
import { parseWorkBuddyJsonl } from '../src/adapters/workbuddy.js';
import { buildReport, computeRollingWindowBurst, simulateModels } from '../src/analytics.js';
import { buildAuditReport, renderAuditForAi } from '../src/audit.js';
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

  it('parses Pi and OpenClaw JSONL tree sessions with model_change tracking', () => {
    const lines = [
      JSON.stringify({ type: 'session', version: 3, id: 'pi-s1', timestamp: '2026-11-10T10:00:00Z' }),
      JSON.stringify({ type: 'model_change', provider: 'deepseek', modelId: 'deepseek-v4.1-flash' }),
      JSON.stringify({ type: 'message', timestamp: '2026-11-10T10:00:01Z', message: { role: 'user', content: 'hi' } }),
      JSON.stringify({
        type: 'message',
        timestamp: '2026-11-10T10:00:05Z',
        message: {
          role: 'assistant',
          provider: 'deepseek',
          model: 'deepseek-v4.1-flash',
          usage: { input: 1200, output: 300, cacheRead: 15000, cacheWrite: 0 },
        },
      }),
    ].join('\n');

    const parsed = parsePiSessionJsonl(lines, 'pi', 'fallback');
    expect(parsed.usageEvents).toHaveLength(1);
    expect(parsed.usageEvents[0]!.sessionId).toBe('pi-s1');
    expect(parsed.usageEvents[0]!.rawModel).toBe('deepseek/deepseek-v4.1-flash');
    expect(parsed.usageEvents[0]!.inputUncached).toBe(1200);
    expect(parsed.usageEvents[0]!.cacheRead).toBe(15000);
    expect(parsed.turnEvents).toHaveLength(1);

    const ocParsed = parsePiSessionJsonl(lines, 'openclaw', 'fallback');
    expect(ocParsed.usageEvents[0]!.tool).toBe('openclaw');
  });

  it('parses VS Code Cline / Roo Code / Kilo Code ui_messages.json', () => {
    const content = JSON.stringify([
      { ts: 1794000000000, type: 'say', say: 'task', text: 'refactor auth' },
      {
        ts: 1794000005000,
        type: 'say',
        say: 'api_req_started',
        text: JSON.stringify({
          tokensIn: 4500,
          tokensOut: 620,
          cacheWrites: 1000,
          cacheReads: 28000,
          modelId: 'claude-sonnet-5',
        }),
      },
    ]);
    const parsed = parseClineUiMessages(content, 'task-1', 'cline', 'unknown');
    expect(parsed.usageEvents).toHaveLength(1);
    expect(parsed.usageEvents[0]!.rawModel).toBe('cline/claude-sonnet-5');
    expect(parsed.usageEvents[0]!.inputUncached).toBe(4500);
    expect(parsed.usageEvents[0]!.cacheRead).toBe(28000);
    expect(parsed.usageEvents[0]!.cacheWrite).toBe(1000);
    expect(parsed.usageEvents[0]!.output).toBe(620);
    expect(parsed.turnEvents).toHaveLength(1);
  });

  it('parses Tencent CodeBuddy JSONL with both Anthropic and OpenAI usage keys', () => {
    const lines = [
      JSON.stringify({ type: 'user', sessionId: 'cb1', timestamp: '2026-11-12T08:00:00Z', message: { role: 'user', content: 'fix' } }),
      JSON.stringify({
        type: 'message',
        role: 'assistant',
        sessionId: 'cb1',
        uuid: 'u1',
        timestamp: '2026-11-12T08:00:04Z',
        model: 'deepseek-v4.1-flash',
        usage: { input_tokens: 1200, cache_read_input_tokens: 8000, output_tokens: 350 },
      }),
      JSON.stringify({
        type: 'message',
        role: 'assistant',
        sessionId: 'cb1',
        uuid: 'u2',
        timestamp: '2026-11-12T08:00:10Z',
        model: 'glm-5.3',
        usage: { prompt_tokens: 10000, cached_tokens: 8500, completion_tokens: 200 },
      }),
    ].join('\n');

    const parsed = parseCodeBuddyJsonl(lines, 'fallback');
    expect(parsed.usageEvents).toHaveLength(2);
    expect(parsed.usageEvents[0]!.inputUncached).toBe(1200);
    expect(parsed.usageEvents[1]!.inputUncached).toBe(1500);
    expect(parsed.usageEvents[1]!.cacheRead).toBe(8500);
    expect(parsed.turnEvents).toHaveLength(1);
  });

  it('parses DeepSeek Harness (dsh) JSONL authoritative cache fields', () => {
    const lines = [
      JSON.stringify({ type: 'user_input', timestamp: '2026-11-15T12:00:00Z', model: 'deepseek-v4.1-flash' }),
      JSON.stringify({
        type: 'step_complete',
        id: 'ev-1',
        timestamp: '2026-11-15T12:00:05Z',
        model: 'deepseek-v4.1-flash',
        usage: {
          uncachedInputTokens: 2100,
          cacheReadTokens: 45000,
          cacheWriteTokens: 0,
          outputTokens: 480,
        },
      }),
    ].join('\n');

    const parsed = parseDeepSeekHarnessJsonl(lines, 'dsh-s1');
    expect(parsed.usageEvents).toHaveLength(1);
    expect(parsed.usageEvents[0]!.inputUncached).toBe(2100);
    expect(parsed.usageEvents[0]!.cacheRead).toBe(45000);
    expect(parsed.usageEvents[0]!.output).toBe(480);
    expect(parsed.turnEvents).toHaveLength(1);
  });

  it('parses Kimi Code wire.jsonl StatusUpdate token_usage', () => {
    const lines = [
      JSON.stringify({ timestamp: 1794000000.5, message: { type: 'TurnBegin', payload: {} } }),
      JSON.stringify({
        timestamp: 1794000005.2,
        message: {
          type: 'StatusUpdate',
          payload: {
            message_id: 'km-1',
            token_usage: {
              input_other: 900,
              input_cache_read: 12000,
              input_cache_creation: 500,
              output: 240,
            },
          },
        },
      }),
    ].join('\n');

    const parsed = parseKimiWireJsonl(lines, 'kimi-s1', 'kimi-k3');
    expect(parsed.usageEvents).toHaveLength(1);
    expect(parsed.usageEvents[0]!.rawModel).toBe('kimi-k3');
    expect(parsed.usageEvents[0]!.inputUncached).toBe(900);
    expect(parsed.usageEvents[0]!.cacheRead).toBe(12000);
    expect(parsed.usageEvents[0]!.cacheWrite).toBe(500);
    expect(parsed.usageEvents[0]!.output).toBe(240);
    expect(parsed.turnEvents).toHaveLength(1);
  });

  it('parses Gemini CLI & Qwen Code sessions subtracting cached from inclusive input and adding thoughts to output', () => {
    // Verified real Gemini CLI log shape: input=9607 includes cached=3187; output=51 + thoughts=121 -> total=9779
    const content = JSON.stringify({
      sessionId: 'gem-1',
      messages: [
        { type: 'user', timestamp: '2026-11-10T10:00:00Z', content: 'explain' },
        {
          type: 'gemini',
          timestamp: '2026-11-10T10:00:03Z',
          model: 'gemini-3-flash-preview',
          tokens: { input: 9607, output: 51, cached: 3187, thoughts: 121, tool: 0, total: 9779 },
        },
      ],
    });

    const parsed = parseGeminiFamilySession(content, false, 'gemini-cli', 'fallback');
    expect(parsed.usageEvents).toHaveLength(1);
    expect(parsed.usageEvents[0]!.inputUncached).toBe(6420);
    expect(parsed.usageEvents[0]!.cacheRead).toBe(3187);
    expect(parsed.usageEvents[0]!.output).toBe(172);
    expect(parsed.turnEvents).toHaveLength(1);

    expect(normalizeToolName('dsh')).toBe('deepseek-harness');
    expect(normalizeToolName('kimi')).toBe('kimi-code');
    expect(normalizeToolName('cline')).toBe('vscode-cline');
    expect(normalizeToolName('cb')).toBe('codebuddy');
    expect(normalizeToolName('wb')).toBe('workbuddy');
    expect(normalizeToolName('workbuddy-ai')).toBe('workbuddy');
    expect(normalizeToolName('claw')).toBe('openclaw');
  });

  it('parses Tencent WorkBuddy / WorkBuddy AI JSONL function_call & message providerData.rawUsage', () => {
    const lines = [
      JSON.stringify({
        type: 'message',
        role: 'user',
        id: 'u-1',
        sessionId: 'wb-s1',
        timestamp: 1796274973844,
        providerData: { agent: 'cli' },
      }),
      JSON.stringify({
        type: 'file-history-snapshot',
        id: 'snap-1',
        timestamp: 1796274986038,
      }),
      JSON.stringify({
        type: 'message',
        role: 'assistant',
        id: 'm-1',
        sessionId: 'wb-s1',
        timestamp: 1796275040205,
        providerData: { messageId: 'm-1', model: 'auto' },
      }),
      JSON.stringify({
        type: 'function_call',
        id: 'm-1',
        sessionId: 'wb-s1',
        timestamp: 1796275040284,
        providerData: {
          messageId: 'm-1',
          model: 'auto',
          rawUsage: {
            prompt_tokens: 35632,
            completion_tokens: 256,
            total_tokens: 35888,
            prompt_cache_hit_tokens: 34304,
            prompt_cache_miss_tokens: 1328,
            prompt_tokens_details: { cached_tokens: 34304 },
            completion_tokens_details: { reasoning_tokens: 0 },
          },
        },
        message: {
          usage: {
            input_tokens: 35632,
            output_tokens: 256,
            total_tokens: 35888,
            cache_read_input_tokens: 34304,
          },
        },
      }),
      JSON.stringify({
        type: 'message',
        role: 'assistant',
        id: 'm-2',
        sessionId: 'wb-s1',
        timestamp: 1796276180736,
        providerData: {
          messageId: 'm-2',
          model: 'deepseek-v4.1-flash',
        },
        message: {
          usage: {
            input_tokens: 10000,
            output_tokens: 500,
            total_tokens: 10500,
            cache_read_input_tokens: 8000,
          },
        },
      }),
    ].join('\n');

    const parsed = parseWorkBuddyJsonl(lines, 'fallback');
    expect(parsed.usageEvents).toHaveLength(2);
    expect(parsed.usageEvents[0]!.tool).toBe('workbuddy');
    expect(parsed.usageEvents[0]!.rawModel).toBe('workbuddy/auto');
    expect(parsed.usageEvents[0]!.inputUncached).toBe(1328);
    expect(parsed.usageEvents[0]!.cacheRead).toBe(34304);
    expect(parsed.usageEvents[0]!.output).toBe(256);

    expect(parsed.usageEvents[1]!.rawModel).toBe('deepseek-v4.1-flash');
    expect(parsed.usageEvents[1]!.inputUncached).toBe(2000);
    expect(parsed.usageEvents[1]!.cacheRead).toBe(8000);
    expect(parsed.usageEvents[1]!.output).toBe(500);
    expect(parsed.turnEvents).toHaveLength(1);

    const engine = new PricingEngine(loadPricingConfig('/nonexistent/override.json', 7.2));
    expect(engine.resolveModel('workbuddy', 'workbuddy/auto').family).toBe('WorkBuddy-Auto');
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
    const sims = simulateModels(events, 50, ['deepseek-v4.1-flash', 'minimax-m3.1-flash'], engine, 200);
    // DeepSeek off-peak: 10*1 + 100*0.02 + 2*4 = 20 CNY -> ¥200 covers 1000%
    expect(sims[0]!.actualCny).toBeCloseTo(20.0, 5);
    expect(sims[0]!.budgetCny).toBe(200);
    expect(sims[0]!.coverageForBudgetPct).toBeCloseTo(1000, 3);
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

describe('audit engine (Route A rules & Route B --for-ai)', () => {
  it('detects cache-bust, context-bloat, legacy-model, peak-mismatch, and channel-sprawl deterministically', () => {
    const engine = new PricingEngine(loadPricingConfig('/nonexistent/override.json', 7.2));
    const peakTs = Date.parse('2026-11-02T10:30:00+08:00'); // Monday peak
    const events: UsageEvent[] = [];

    // 1) Mixed-model session triggering prompt cache bust + 200K+ bloat
    for (let i = 0; i < 6; i++) {
      events.push({
        tool: 'claude-code',
        sessionId: 'sess-mixed-abcdef123456',
        rawModel: i % 2 === 0 ? 'claude-sonnet-5' : 'gpt-6-luna',
        tsMs: peakTs + i * 1000,
        inputUncached: 10_000,
        cacheRead: 80_000,
        cacheWrite: i % 2 === 0 ? 1_200_000 : 0,
        output: 400,
        reasoning: 0,
      });
    }

    // 2) Legacy MiniMax-M3 heavy usage (should recommend MiniMax-M3.1-Flash)
    for (let i = 0; i < 25; i++) {
      events.push({
        tool: 'minimax-mavis',
        sessionId: 'sess-legacy-m3',
        rawModel: 'minimax/MiniMax-M3',
        tsMs: peakTs + i * 2000,
        inputUncached: 500_000,
        cacheRead: 5_000_000,
        cacheWrite: 0,
        output: 20_000,
        reasoning: 0,
      });
    }

    // 3) DeepSeek-V4.1-Flash in peak hours across multiple channels (peak-mismatch + channel-sprawl)
    const channels = ['ch1', 'ch2', 'ch3', 'ch4', 'ch5'];
    for (let i = 0; i < 55; i++) {
      events.push({
        tool: 'opencode',
        sessionId: `sess-ds-${i % 3}`,
        rawModel: `${channels[i % channels.length]}/deepseek-v4.1-flash`,
        tsMs: peakTs + i * 1000,
        inputUncached: 200_000,
        cacheRead: 500_000,
        cacheWrite: 0,
        output: 20_000,
        reasoning: 0,
      });
    }

    const audit = buildAuditReport({
      data: { usageEvents: events, turnEvents: [] },
      range: parseMonthStr('2026-11'),
      engine,
      campFilter: 'all',
      contextLimit: 200_000,
      topN: 3,
      budgetCny: 150,
      diagnostics: { cacheHits: 0, cacheMisses: 1, elapsedMs: 12, toolsScanned: ['claude-code', 'minimax-mavis', 'opencode'] },
    });

    const ids = audit.findings.map((f) => f.id);
    expect(ids).toContain('cache-bust');
    expect(ids).toContain('context-bloat');
    expect(ids).toContain('legacy-model');
    expect(ids).toContain('peak-mismatch');
    expect(ids).toContain('channel-sprawl');

    // Session IDs must be masked to 8 chars max
    const bust = audit.findings.find((f) => f.id === 'cache-bust')!;
    expect(bust.topSessions?.[0]?.sessionId).toBe('sess-mix');

    // Route B --for-ai export contains JSON payload with configurable budget & findings
    const forAi = renderAuditForAi(audit);
    expect(forAi).toContain('toklens audit --for-ai');
    expect(forAi).toContain('"budgetCny": 150');
    expect(forAi).toContain('"cache-bust"');
    expect(forAi).not.toContain('sess-mixed-abcdef123456');
  });

  it('classifies >=30K uncached spikes on high-cost models into model switch vs idle TTL expiry', () => {
    const engine = new PricingEngine(loadPricingConfig('/nonexistent/override.json', 7.2));
    const t0 = Date.parse('2026-11-10T10:00:00+08:00');
    const events: UsageEvent[] = [];
    // 44 calls on Gemini-4-Neon / Argon with model switch + 10min idle TTL expiry on 250K context
    for (let i = 0; i < 44; i++) {
      const isArgon = i > 0 && i % 4 === 0;
      const isSwitchBackToNeon = i > 0 && i % 4 === 1;
      const isTtl = i > 0 && i % 4 === 2;
      const prevTs = events.length > 0 ? events[events.length - 1]!.tsMs : t0;
      const tsMs = isTtl ? prevTs + 10 * 60_000 : prevTs + 5_000;
      const isSpike = isSwitchBackToNeon || isTtl;
      events.push({
        tool: 'antigravity',
        sessionId: 'sess-h3-test',
        rawModel: isArgon ? 'Gemini 4 Argon' : 'Gemini 4 Neon',
        tsMs,
        inputUncached: isSpike ? 220_000 : 2_000,
        cacheRead: isSpike ? 30_000 : 248_000,
        cacheWrite: 0,
        output: 200,
        reasoning: 0,
      });
    }

    const audit = buildAuditReport({
      data: { usageEvents: events, turnEvents: [] },
      range: parseMonthStr('2026-11'),
      engine,
      campFilter: 'all',
      diagnostics: { cacheHits: 0, cacheMisses: 1, elapsedMs: 5, toolsScanned: ['antigravity'] },
    });

    const spike = audit.findings.find((f) => f.id === 'high-uncached-spike');
    expect(spike).toBeDefined();
    expect(spike!.evidence.join('\n')).toContain('同会话模型切换');
    expect(spike!.evidence.join('\n')).toContain('空闲 ≥4.5min TTL 过期');
  });
});
