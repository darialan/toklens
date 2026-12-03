# AI Usage Efficiency & Cost Optimization Ledger

- Status: Active
- Created: YYYY-MM-DD
- Last Verified: YYYY-MM-DD
- Data Tool: `toklens` (local multi-agent log scanner; list-API pricing reference, FX `1 USD = ¥7.20`)

## Goal

Track real multi-agent AI coding usage, context/cache health, and list-API equivalent cost across periods using a repeatable loop:
**Baseline Metrics → Attribution Hypotheses → Hygiene Adjustments → Next-Period Verification / Falsification → Rule Iteration**.

---

## 1. Cross-Period KPI Board

Always collect with fixed commands and append new periods as new columns:

```bash
# Period overview
toklens --month YYYY-MM --by tool
toklens --month YYYY-MM --by family
toklens --month YYYY-MM --by channel
toklens --month YYYY-MM --burst
toklens audit --month YYYY-MM

# Weekly quick check
toklens --last 7d --by family --burst
toklens audit --last 7d
```

| Metric | Baseline (YYYY-MM) | Target Redline | Next Period (YYYY-MM) | Notes |
| --- | ---: | ---: | ---: | --- |
| Total Calls / User Turns | — | — | — | Detected tools: ... |
| List-API Equivalent Cost | — | Downward trend | — | Domestic vs Overseas split |
| Global Cache Read Hit Rate | — | ≥ 96.5% | — | `cacheRead / (uncached + cacheRead + cacheWrite)` |
| Cache Write Volume (Anthropic/Claude) | — | < 10M / mo | — | Tracks mid-session model switching |
| Calls with Context ≥ 200K (%) | — | < 10% | — | Note peak context & top tools |
| High-Tier Model Avg Uncached Input / Call | — | < 10K / call | — | Track `>= 30K` spike breakdown |
| Legacy / High-Price Share of Domestic Cost | — | < 20% | — | Legacy versions & expensive defaults |
| Rolling 5h Burst (P90 / Max Calls) | — | — | — | Compare against plan 5h rate limits |

---

## 2. Attribution Hypothesis & Verification Ledger

Statuses: `待验证` (Pending) / `已证实` (Confirmed) / `部分成立` (Partial) / `已推翻` (Refuted) / `已修正` (Corrected).

| ID | Hypothesis | Status | Measured Evidence & Corrections | Action | Next-Period Pass / Falsify Criteria |
| --- | --- | --- | --- | --- | --- |
| H1 | Mid-session model switching busts Prompt Cache and inflates cache-write cost | 待验证 | — | No `/model` switch past 50K; write handoff summary and start a fresh session | Cache write `< 10M/mo` and zero single-call `> 100K` cache-write spikes |
| H2 | Single sessions accumulate too many turns/tool loops without compaction (`>= 200K`) | 待验证 | — | Cap active sessions at `100K–150K`; `/compact` or open new session per subtask | `>= 200K` call share `< 10%`; no `> 400K` peak sessions |
| H3 | High uncached spikes on expensive models are driven by cache invalidation (Plan Mode switching / idle TTL expiry / callbacks) | 待验证 | — | Do not resume `150K+` sessions after `> 10 min` idle; avoid frequent dual-model switching on large contexts | Avg uncached input `< 10K/call`; `>= 30K` spike share drops sharply |
| H4 | Routine execution tasks (forms, scraping, formatting) are running on frontier models | 待验证 | — | Route via 3-tier model table; verify rework rate does not rise | Lower frontier share on routine tasks without higher rework/turns |
| H5 | Long-running tasks poll (`wait`/`sleep`) repeatedly inside high-context loops | 待验证 | — | Use async notifications or local batch scripts instead of LLM polling | Polling tool calls in `> 200K` sessions approach zero |
| H6 | Legacy model versions or peak-hour surcharges inflate API spend | 待验证 | — | Upgrade legacy defaults to newer Flash; route peak hours to flat-rate plans and off-peak to discounted APIs | Legacy calls drop to 0; peak-hour surcharge drops |

---

## 3. Active Usage Hygiene Rules (v1.0)

### Daily Redlines
1. **New model = new session past 50K**: Write a short handoff summary (goal, modified files, blocker, next step) and start a fresh thread instead of switching models mid-session.
2. **150K context cap, one subtask per session**: Persist architectural decisions and checklists in project Markdown files; `/compact` or reset at `100K–150K`.
3. **Do not resume `150K+` threads after `> 10 min` idle**: Prompt Cache TTL is typically ~5 minutes; resuming later forces full uncached prefill. Open a fresh session referencing saved files instead.
4. **Avoid dual-model Plan Mode loops on routine execution tasks**: Use Flash / lower-cost models directly for multi-step scraping, forms, and inbox/doc organization.
5. **No LLM polling loops for long-running jobs**: Prefer async completion notifications or local scripts over repeated `wait`/`sleep` calls inside large contexts.
6. **Keep default model configs updated & channels consolidated**: Replace legacy model IDs with newer Flash equivalents; keep active channels focused (e.g. 1 frontier + <= 2 secondary channels).

### 3-Tier Model Routing Table

| Task Category | Target Share | Model Tier | Guardrails |
| --- | --- | --- | --- |
| Architecture, complex review, deadlocked bugs | 10%–15% | Frontier tier | Feed distilled context & error summaries only; close session once plan is written |
| Feature implementation, refactors, test fixes | 70%–80% | High-cache Flash / primary workhorse | Handles high-frequency tool loops; cap at 150K |
| Forms, scraping, email/doc cleanup, log filtering | 10%–15% | Economy / Flash / local scripts | Avoid dual-model switching; pre-filter raw data via script first |

---

## 4. Period Audit Archives

### Period 1: YYYY-MM Baseline (Collected: YYYY-MM-DD)

- **Summary (`--by tool` / `--by family` / `--burst`)**: *(paste verified tables)*
- **Top Anomalous Sessions & Verified Root Causes**: *(record verified session findings)*
- **Rule Changes**: *(note v1.0 baseline or v1.x diff)*
