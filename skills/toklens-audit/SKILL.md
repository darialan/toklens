---
name: toklens-audit
description: Run fast, structured AI coding usage audits and periodic reviews across local coding agents using ONLY the `toklens` CLI and a longitudinal Markdown ledger. Use whenever the user asks to check or audit weekly/monthly AI token spend, review coding agent usage hygiene (prompt cache misses, 200K+ context bloat, legacy models, peak-hour surcharges), or maintain their AI usage ledger.
---

# toklens-audit — CLI-Only AI Usage Audit & Hygiene Ledger

This skill runs repeatable, fast audits of multi-agent AI coding usage using **only `toklens` CLI output and the user's Markdown ledger**.

## Hard Boundaries (Zero Exceptions)

1. **`toklens` CLI is the sole data source**:
   - **NEVER** write Python, Node, or shell scripts to `glob`, `gunzip`, or parse raw log directories (`~/.claude/projects`, `~/.codex/sessions`, `~/.gemini`, `~/.config/magpie`, etc.).
   - **NEVER** inspect or grep external tool configs (`~/.claude/settings.json`, `~/.codex/*.json`, `~/.config/opencode/*`, etc.).
   - **NEVER** open raw session transcript files (`*.jsonl`, `*.zst`, `*.sqlite`).
   - **NEVER** run `ls`, `--help`, or save temporary `/tmp/*.json` parser files.
   - If the user explicitly asks for raw transcript forensics, tell them this skill stays strictly on `toklens` CLI + ledger and let them run raw log inspection separately outside the skill.
2. **No scheduling**: Never create cron jobs or background schedulers.
3. **Two strictly separated outputs**:
   - **Archived Ledger (for AI & future periods)** — `~/.config/toklens/audit-ledger.md` (or user-specified path): rigorous append-only Markdown tables & period archives. **Never dump this into chat.**
   - **Direct Chat Summary (for the human)** — printed in your final reply: plain, scannable in 15 seconds (**≤ 400 Chinese chars / ≤ 200 English words**).

---

## Step-by-Step Workflow (Target: 2–5 Tool Calls Total)

### Step 1: Read the Ledger
- Default path: `~/.config/toklens/audit-ledger.md` (use the user's path if specified).
- If missing and writing is allowed, initialize it from [references/ledger-template.md](references/ledger-template.md).
- Check whether the requested period (e.g. `2026-11`) is **already archived** in the ledger.

### Step 2: Run ONE Combined `toklens` Shell Call
Read the terminal tables directly—no Python wrappers, no extra re-runs:

```bash
# Recent check (--last 7d / 14d):
toklens --last 7d --by family --burst && toklens audit --last 7d
# Only if 7d overlaps an already-archived prior month, add in the SAME shell call:
# && toklens --from YYYY-MM-01 --to YYYY-MM-DD --by family --burst && toklens audit --from YYYY-MM-01 --to YYYY-MM-DD

# Calendar month (--month YYYY-MM):
toklens --month YYYY-MM --by tool && toklens --month YYYY-MM --by family && toklens --month YYYY-MM --by channel --burst && toklens audit --month YYYY-MM
```

- **Already-archived period shortcut**: If the user asks to view a month that is already archived in the ledger (e.g. "帮我看一下 11 月份的使用情况"), run just `toklens --month YYYY-MM --by family && toklens audit --month YYYY-MM` to confirm numbers are current, then synthesize directly from the existing archive + fresh CLI check. Do **not** duplicate the archive block or re-run forensics.

### Step 3: Update the Archive File (Only for New/Unarchived Periods)
Skip this step if the period is already archived or the user asked for a read-only check.
Use **1–2 `Edit` calls max** (never edit row-by-row, never use Python to edit files):
- **Weekly / recent check (`--last 7d`)**: Append one compact dated `周度抽查` block inside `分期审计档案` (KPI snapshot, audit rule hits, brief notes). Do not modify monthly KPI columns or individual `H1..Hn` rows.
- **New monthly period (`--month YYYY-MM`)**: Add one new column to the KPI board (1 block edit; never overwrite prior periods), append a new `第 N 期` archive section, and note hypothesis observations (`待验证` / `已证实` / `部分成立`) based strictly on `toklens` output.

### Step 4: Output the Short Human Summary in Chat

Use this exact compact structure (match the user's language). **Hard limit: ≤ 400 Chinese chars / ≤ 200 English words.**

```markdown
### 用法体检（YYYY-MM-DD ~ YYYY-MM-DD）

- **一句话结论**：<1 句说清总消耗/效率趋势 + 最核心的 1 个问题>
- **变好的地方 / 亮点**：
  - <1–2 条最明确的数据事实，每条只带 1 个关键数字>
- **现在最该改的 1–2 件事**：
  1. **<问题>**：<1 句事实依据> → **改法**：<1 句可直接执行的动作>
- **待确认**：<最多 1–2 条仅凭汇总指标无法判定的线索；没有就省略>

完整指标与历史对照见 `<ledger-path>`。
```

**Never include in chat**:
- Raw `toklens` CLI tables or full 10-row KPI boards.
- Internal tags (`HIGH 1`, `H1/H3/H6`) or raw hex session hashes unless asked.
- Multi-paragraph caveats or repeated explanations.
