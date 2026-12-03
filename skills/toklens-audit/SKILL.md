---
name: toklens-audit
description: Run structured AI coding usage audits, periodic cost/efficiency reviews, and hypothesis verification across local coding agents using the `toklens` CLI. Use whenever the user asks to audit AI token spend, review weekly or monthly coding agent usage, diagnose prompt cache misses, 200K+ context bloat, or model-tier mismatches, verify or falsify previous optimization hypotheses, or maintain a longitudinal AI usage hygiene ledger.
---

# toklens-audit — Periodic AI Usage Audit & Hygiene System

This skill runs repeatable, evidence-driven audits of local multi-agent AI coding usage using `toklens`.

## Core Design: Two Separate Outputs (Never Mix Them)

Every audit produces **two strictly separated layers**:

1. **Archived Ledger (For AI & Future Audits)** — `~/.config/toklens/audit-ledger.md` (or a user-specified path)
   - Rigorous, structured, append-only Markdown tables: Cross-Period KPI Board, Hypothesis Verification Ledger (`H1..Hn`), Usage Hygiene Rules (`v1.0 -> v1.1`), and detailed Period Archives.
   - Written for machine/AI continuity across weeks and months so future audits can compare exact baselines and verify/falsify prior hypotheses.
   - **Never dump this archive into the chat response.**

2. **Direct Chat Summary (For the Human)** — printed in your final reply
   - Short, plain, scannable in **15 seconds** (**≤ 350–400 Chinese chars / ≤ 200 English words**).
   - No giant tables, no internal IDs (`H1`, `HIGH 1`, `c939bfde`) unless directly necessary, no consulting-report filler, no walls of caveats.
   - Tells the user plainly: **what improved, the 1–2 concrete habits to change right now, and at most 1–2 unverified notes**, ending with a single line pointing to the updated archive path.

> Scope boundary: This skill defines audit, archiving, and hypothesis verification only. It never creates cron jobs or schedulers.

---

## 1. Execution Modes

- **Quick Check (`周度 / 双周抽查`)**: Runs `--last 7d` (plus clean non-overlapping days if 7d overlaps the previous monthly baseline). Updates the archive only if writing is allowed; does **not** open raw session transcripts.
- **Deep Period Audit (`月度 / 周期深度复盘`)**: Runs `--month YYYY-MM` (or `--from ... --to ...`), updates the KPI board & hypothesis statuses, inspects Top 3–5 offending sessions line-by-line to verify/falsify hypotheses, appends a new Period Archive, and updates Hygiene Rules if backed by evidence.

---

## 2. Step-by-Step Procedure

### Step 1: Read Prior Ledger (If Present)
- Default path: `~/.config/toklens/audit-ledger.md` (use the user's path if specified).
- If missing and writing is allowed, initialize from [references/ledger-template.md](references/ledger-template.md).
- Read existing targets, open hypotheses (`H1..Hn`), and active hygiene rules first.

### Step 2: Collect Fixed Metrics in 1 Shell Call
Run the fixed `toklens` commands in **one combined shell call** and read the terminal tables directly. **Do NOT write temporary `/tmp/*.json` files, Python parser scripts, `ls`, `--help`, or prior-month sanity re-checks.**

```bash
# Quick Check (1 shell call; include the clean month-to-date block only if 7d overlaps last month)
toklens --last 7d --by family --burst && toklens audit --last 7d
# If 7d overlaps the previous monthly baseline, append in the same call:
# toklens --from YYYY-MM-01 --to YYYY-MM-DD --by family --burst && toklens audit --from YYYY-MM-01 --to YYYY-MM-DD

# Deep Period Audit (1-2 shell calls)
toklens --month YYYY-MM --by tool && toklens --month YYYY-MM --by family && toklens --month YYYY-MM --by channel --burst
toklens audit --month YYYY-MM --format json
```

In **Quick Check** mode:
- Skip Step 3 completely (do NOT read `references/diagnostic-patterns.md` or open raw session transcripts).
- Target **≤ 5 total tool calls** (`Read ledger` → `1–2 Bash calls` → `1–2 Edit calls` using the `Edit` tool directly, never Python file scripts → print the short human summary).

### Step 3: Verify / Falsify Hypotheses (Deep Audit)
Consult [references/diagnostic-patterns.md](references/diagnostic-patterns.md) for verification checks.
- Classify each hypothesis: `待验证` / `已证实` / `部分成立` / `已推翻` / `已修正`.
- **Mandatory falsification rule**: Treat aggregate metrics as leads, not conclusions. Before writing a new root cause into the ledger, check Top 3–5 offending local sessions (timestamps, model switches, context deltas, tool names) to separate cache invalidation (Plan Mode switching, idle `>= 4.5 min` TTL expiry, async callbacks) from genuine net-new pastes. Preserve correction history when a prior assumption is disproved.
- Check for side effects (e.g. did switching to cheaper models increase calls-per-turn / rework?).

### Step 4: Update the Archive File (Unless Read-Only / Test Mode)
Write all rigorous numbers, tables, session breakdowns, and hypothesis status updates into the ledger file (`~/.config/toklens/audit-ledger.md`) in **1–2 edits max** (never retry whitespace-padded table edits more than once):
- **In Quick Check**: Simply append one dated `周度抽查` archive block (compact KPI table + audit rule hits + quick notes) right before the next period placeholder or at the end of `分期审计档案` — do **not** alter the monthly KPI board columns or individual `H1..Hn` rows.
- **In Deep Period Audit**: Append a new period column to the KPI board (replace the table block in 1 edit; never overwrite prior periods), update `H1..Hn` statuses as one table block, append a new `第 N 期` archive section, and bump Hygiene Rules (`v1.0 -> v1.1`) only when justified by new evidence.

### Step 5: Write the Short Human Output in Chat

Follow this exact concise structure (adapt language to match the user). **Hard limit: keep the chat reply under ~400 Chinese characters (or ~200 English words).**

```markdown
### 用法体检（YYYY-MM-DD ~ YYYY-MM-DD）

- **一句话结论**：<1 句说清成本/效率整体方向 + 最核心的 1 个问题>
- **变好的地方**：
  - <最明确的 1–2 条改善，每条只带 1 个关键数字>
- **现在最该改的 1–2 件事**：
  1. **<问题>**：<1 句事实依据> → **改法**：<1 句可直接执行的动作>
- **待确认**：<最多 1–2 条尚未证实的线索或口径提醒；没有就省略这一栏>

完整指标表与归因账本已存档至 `<ledger-path>`。
```

**Do NOT include in the chat reply**:
- Full 10-row KPI tables or raw `toklens` CLI tables (those belong in the archive file).
- Internal rule tags (`HIGH 1`, `H1/H3/H6`) or raw hex session hashes unless the user explicitly asks for them.
- Long multi-paragraph caveats or repeated explanations of the same metric.

---

## 3. Guardrails

- Every number must come directly from `toklens` output or verified local log inspection; never invent metrics.
- Never copy private prompt text, credentials, or local user paths into public repos or external exports.
- Never modify or delete raw coding-agent log files.
