# Common Multi-Agent Waste Patterns & Verification Guide

Use this reference during **Deep Period Audits** to separate true root causes from superficial guesses.

---

## Pattern 1: Mid-Session Model Switching (Prompt Cache Bust)

- **Mechanism**: Prompt Cache stores Transformer KV states keyed by `(model weights, exact token prefix, provider cache pool)`. Switching models inside an active session breaks all three: different $W_K, W_V$ weights, different tokenizer/system/tool-schema templates, and isolated provider pools.
- **Cost Impact**: On providers with explicit cache-write pricing (e.g. Anthropic), cache writes can cost **20–25×** cache reads. A handful of mixed-model threads can account for 80%+ of a model's total bill.
- **How to Verify**:
  - Check `toklens audit` `cache-bust` finding and masked Top sessions.
  - Confirm in raw session logs whether `cache_creation_input_tokens` spikes immediately after a model change (`cache_read = 0`, `cache_write = full context`).
- **False-Positive Check**: If cache writes stay high even in single-model sessions with no switching, inspect whether dynamic system prompts/timestamps or `> 5 min` idle gaps are invalidating the prefix.

---

## Pattern 2: Context Snowballing (`>= 200K`)

- **Mechanism**: Combining multiple subtasks in one thread, high fan-out tool loops (20–30+ tool calls per user turn), and delayed or zero compaction pushes context into `250K–600K`.
- **Dual Impact**:
  1. Every tool call re-bills hundreds of thousands of cached tokens (and some models apply tiered 2× pricing above 512K).
  2. Model attention degrades over very long noisy histories, causing forgotten constraints and "fix A, break B" thrashing loops.
- **How to Verify**:
  - Check `toklens audit` `context-bloat` finding (`>= 200K` call %, input token %, Top heavy sessions).
  - Inspect Top 5 sessions for turn count, tool calls per turn, and number of compaction events.

---

## Pattern 3: High Uncached Input Spikes on Expensive Models (Cache Invalidation vs Large Paste)

- **Common Misdiagnosis**: Seeing a high average uncached input per call (e.g. `20K–30K/call`) and assuming the user pasted giant web pages or raw logs.
- **Real Mechanisms to Separate**:
  On a `100K–500K` base context, a single cache miss re-bills the *entire* context as uncached input. Classify every call with `inputUncached >= 30K` against its immediately preceding call in the same session:
  1. **Dual-model alternation (e.g. Plan Mode)**: `prev.model !== cur.model` while `cur.ctx - prev.ctx` is small (`0–10K`).
  2. **Idle TTL expiry**: `cur.tsMs - prev.tsMs >= 4.5 min` (including cross-hour or next-day resumptions) on a `>= 50K` prior context.
  3. **Subagent / background async callback**: Session resumes after a background/subagent wake-up message and loses prefix cache.
  4. **Implicit cache eviction / system injection**: Short gap, same model, small net context delta, yet `cache_read` drops sharply.
  5. **Genuine large net-new paste**: `cur.ctx - prev.ctx >= 30K` AND `cur.ctx - prev.ctx >= 0.5 * inputUncached`.
- **How to Verify**: Check `toklens audit` `high-uncached-spike` breakdown first; if "other cache eviction / callbacks" dominates, sample 3–5 Top sessions line-by-line to identify whether async callbacks, Plan Mode variants, or system injections triggered the miss.

---

## Pattern 4: Task-Tier Mismatch & Legacy Model Overpayment

- **Mechanism**:
  - Routine execution tasks (form filling, data scraping, inbox triage, formatting) left on frontier models.
  - Client configs still pointing to superseded model IDs (e.g. `MiniMax-M3` instead of `MiniMax-M3.1-Flash`).
- **How to Verify**:
  - Check `toklens audit` `legacy-model` finding for exact simulated savings.
  - Sample Top expensive sessions to classify task type (architecture/hard debug vs routine execution).
- **Mandatory Side-Effect Check**: When migrating tasks to cheaper tiers, track calls-per-turn and ask the user whether rework rate increased in the next period.

---

## Pattern 5: High-Context Polling Loops (`wait` / `sleep`)

- **Mechanism**: Running dozens of `wait` / `sleep` tool calls while waiting for builds, renders, or external jobs inside a `200K–500K` session repeatedly pays full-context input cost for zero progress.
- **How to Verify**: Count `wait` / `sleep` / status-poll tool calls inside the Top 5 heaviest sessions from `context-bloat`.

---

## Pattern 6: Peak/Off-Peak Surcharge, Cache-Read Sensitivity & Channel Sprawl

- **Mechanism**:
  - In `95%+` cache-hit agent loops, **cache-read unit price** often dominates total spend more than base input price.
  - Models with weekday peak 2× pricing (e.g. DeepSeek CST `09:00–12:00`, `14:00–18:00`) penalize daytime pay-as-you-go traffic.
  - Spreading usage across 5–10+ channels fragments prefix caches and leaves multiple flat-rate subscriptions underutilized.
- **How to Verify**:
  - Run `toklens --month YYYY-MM --by channel` and `toklens audit` (`peak-mismatch`, `channel-sprawl`).
  - Run `toklens --month YYYY-MM --simulate <targets> --budget <cny> --burst` to compare flat-rate 5-hour limits (`P50 / P90 / Max`) against actual burstiness.
