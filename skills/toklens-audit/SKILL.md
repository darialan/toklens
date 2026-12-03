---
name: toklens-audit
description: Run structured AI coding usage audits, periodic cost/efficiency reviews, and hypothesis verification across local coding agents using the `toklens` CLI. Use whenever the user asks to audit AI token spend, review weekly or monthly coding agent usage, diagnose prompt cache misses, 200K+ context bloat, or model-tier mismatches, verify or falsify previous optimization hypotheses, or create and update a longitudinal AI usage hygiene ledger and model routing rules.
---

# toklens-audit — Periodic AI Usage Audit & Hypothesis Verification

This skill defines a repeatable, evidence-driven workflow for auditing multi-agent AI coding usage and cost efficiency with the local `toklens` CLI. It turns one-off token lookups into a longitudinal system:

**Fixed Baseline Collection → Hypothesis & Falsification → Deep Session Verification → Hygiene Rules Iteration**

> Scope boundary: This skill covers **how to run audits, verify hypotheses, and maintain the longitudinal ledger**. It does not configure or manage cron jobs or background schedulers.

---

## 1. Prerequisites & Personal Ledger Location

1. **CLI availability**: Verify `toklens` is runnable (`toklens --version` or `npx --yes toklens@latest --version`, requires Node.js `>= 22.5.0`).
2. **Personal ledger file (never store personal data inside this skill folder)**:
   - Default path: `~/.config/toklens/audit-ledger.md`
   - If the user specifies another path (e.g. a note inside their workspace or Obsidian vault), use that path instead.
   - If the ledger does not exist yet, initialize it from [references/ledger-template.md](references/ledger-template.md).
3. **Read prior state before running**: If a ledger already exists, read its **Cross-Period KPI Table**, **Hypothesis Ledger (`H1..Hn`)**, and **Current Usage Hygiene Rules** first so you know what targets and hypotheses are under test.

---

## 2. Choose Review Mode

Pick the mode that matches the user's request:

- **Quick Check (`周度 / 双周快速抽查`)**: Fast health check over `--last 7d` or `--last 14d`. Checks whether key KPIs stay within target redlines and whether any new high-severity audit rules fired. Does not open raw session transcripts unless a severe regression appears.
- **Deep Period Audit (`月度 / 周期深度复盘与假说验证`)**: Full period review (e.g. `--month YYYY-MM` or `--from ... --to ...`). Collects complete tables, verifies/falsifies every open hypothesis in the ledger, inspects Top offending sessions to confirm root causes, checks for optimization side effects, appends a new dated Period Archive, and bumps hygiene rules if warranted.

---

## 3. Step-by-Step Workflow

### Step 1: Collect Deterministic Baseline Data

Always run the same fixed `toklens` command set so numbers remain comparable across periods:

```bash
# Quick Check
toklens --last 7d --by family --burst
toklens audit --last 7d

# Deep Period Audit (replace YYYY-MM with target period)
toklens --month YYYY-MM --by tool
toklens --month YYYY-MM --by family
toklens --month YYYY-MM --by channel
toklens --month YYYY-MM --burst
toklens audit --month YYYY-MM --format json
```

Optional decision checks when relevant to the user's budget/plan questions:
```bash
toklens --month YYYY-MM --only domestic --simulate deepseek-v4.1-flash,minimax-m3.1-flash --budget 200 --burst
```

Never estimate or hand-calculate totals when `toklens` can produce them directly. Record the exact date range, active days, detected adapters, and exchange rate (`1 USD = ¥7.20` unless overridden).

### Step 2: Update the Cross-Period KPI Table

Compare the new period's metrics against the previous baseline and target redlines:
- Total calls / user turns
- List-API estimated cost (total, domestic vs overseas split)
- Global prompt cache read hit rate (`cacheRead / (inputUncached + cacheRead + cacheWrite)`)
- High-cost cache-write volume (e.g. Anthropic / Claude series)
- Share of calls with single-turn context `>= 200K` (and peak context)
- High-tier model average uncached input per call & `>= 30K` uncached spike breakdown
- Legacy / high-unit-price model share of domestic spend
- Rolling 5-hour burst intensity (`P90 / Max` calls & turns)

**Append a new period column** — never overwrite historical baseline columns.

### Step 3: Verify, Falsify, or Add Attribution Hypotheses

Review every open hypothesis (`H1..Hn`) in the ledger against the new numbers, and classify each as:
- `待验证` (Pending — not enough new data yet)
- `已证实` (Confirmed — root cause verified with concrete evidence)
- `部分成立` (Partially confirmed)
- `已推翻` (Refuted — data contradicts the hypothesis)
- `已修正` (Corrected — initial guess was wrong; record both the initial guess and the verified root cause)

For common multi-agent waste mechanisms and exact verification checks, consult [references/diagnostic-patterns.md](references/diagnostic-patterns.md).

**Mandatory Falsification Rule**:
- Treat aggregate heuristics (e.g. "high average uncached input on an expensive model") as **leads**, not final conclusions.
- Before locking in a root-cause claim or writing a new hygiene rule, inspect the Top 3–5 offending sessions (timestamps, model switches, context growth deltas, tool call types) to verify *why* the spike actually happened. For example, high uncached input on a `100K+` context is often **cache invalidation** (dual-model Plan Mode switching, subagent async callbacks, or `>= 4.5 min` idle TTL expiry) rather than pasting large raw web pages.
- If a prior hypothesis turns out to be wrong, explicitly mark it `已修正` / `已推翻` and preserve the correction trail rather than silently rewriting history.

### Step 4: Check Optimization Side Effects

Cost reduction is only a win if task quality does not collapse. Whenever the user followed a previous cost-cutting rule (e.g. routing research/coding to Flash models, compacting at 150K):
- Check whether **calls per user turn** spiked abnormally (a sign of rework/thrashing).
- Ask the user briefly if task completion quality or rework rate worsened on the cheaper tier before pushing further downgrades.

### Step 5: Append Period Archive & Iterate Hygiene Rules

1. **Append a new Period Archive section** (`第 N 期`) to the personal ledger with:
   - Exact command outputs / summary tables
   - Top anomalous sessions (masked IDs if ever shared) and verified mechanisms
   - Concrete hypothesis status updates
2. **Update Usage Hygiene Rules (`v1.0 → v1.1`)** only when backed by evidence from the current period:
   - Keep daily redlines short, concrete, and enforceable (5–7 rules max, e.g. context cap, model-switch handoff rule, idle TTL rule, tier routing table).
   - Note the effective date and what changed since the prior version.

---

## 4. Reporting & Guardrails

- **Conclusion first**: Start your response with the 3–5 highest-signal changes (improved, regressed, newly discovered) backed by exact numbers.
- **Evidence strictly separated from inference**: Every claim cites `toklens` output or inspected session logs; label anything unverified as a hypothesis (`待验证`).
- **Privacy**: Never copy private prompt contents, credentials, or personal file paths into public repositories or shareable exports. Never modify or delete the user's raw coding agent logs.
- **No unsolicited side work**: Do not create cron jobs, modify tool model configs, or delete user files unless explicitly asked.
