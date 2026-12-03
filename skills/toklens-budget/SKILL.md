---
name: toklens-budget
description: Plan monthly AI coding budgets and compare subscriptions, Token Plans, Coding Plans, and pay-as-you-go official APIs using real local usage data from `toklens`. Use whenever the user asks how to allocate a fixed monthly AI budget (e.g. ¥100/mo, ¥200/mo, $50/mo), whether a Coding Plan or Token Plan is worth buying, how to combine subscriptions with pay-as-you-go APIs, or how to check if their current AI subscriptions are actually paying off.
---

# toklens-budget — AI Coding Budget & Plan Advisor

This skill turns real local usage telemetry from `toklens` into a concrete monthly spending plan across **official pay-as-you-go APIs**, **flat-rate Coding Plans / Token Plans**, and **hybrid peak/off-peak combinations**.

It is intentionally decoupled from `toklens-audit`:
- `toklens-audit` diagnoses usage hygiene (cache busts, 200K+ bloat, hypothesis verification).
- `toklens-budget` answers purchasing and allocation decisions ("Given my real workload and a budget of X/month, what combination of APIs and plans gives the best coverage without hitting rate limits?").

---

## 1. Gather Required Inputs First

Before modeling options, confirm the few variables that cannot be read from logs:
1. **Target monthly budget** (amount & currency, e.g. ¥100/mo, ¥200/mo, or $40/mo).
2. **Scope of workload to cover**: all usage, domestic models only (`--only domestic`), or specific tools (`--tools ...` / `--exclude ...`).
3. **Current paid subscriptions (optional)**: if the user wants to audit whether existing plans are worth renewing, ask what they currently pay per month for each channel.

If the user already provided their budget and scope in the prompt, proceed straight to Step 2.

---

## 2. Extract Real Workload Profile via `toklens`

Never guess token ratios, cache hit rates, or burst patterns—measure them directly from local logs (default `--last 30d`, or `--month YYYY-MM` if the user wants a full calendar month).

**Keep data collection tight (1–2 shell calls max)**: run the fixed command set together in parallel or in a single shell call, then stop exploring and move straight to modeling:

```bash
# Run together in 1-2 tool calls (adjust --only / --month / --budget to user's request)
toklens --last 30d --by family
toklens --last 30d --by channel
toklens --last 30d --only domestic \
  --simulate deepseek-v4.1-flash,minimax-m3.1-flash \
  --budget <AMOUNT_CNY> --burst
```

**Hard stop on exploration**:
- Do NOT inspect arbitrary local tool config files (`~/.config/opencode`, `~/.claude`, etc.) to guess what the user pays for subscriptions. If the user did not state their current monthly fees, skip leverage ratios and ask in one line at the end if they want a follow-up leverage check.
- Do NOT run `toklens --help`, `toklens audit`, or extra date windows unless the user explicitly asks or a number looks broken.

From the outputs, extract 5 anchor numbers:
1. **Monthly calls & user turns**
2. **Effective cache hit rate** (`cacheRead / totalInput`) — crucial because at `>= 95%` cache hit, **cache-read price** dominates pay-as-you-go cost far more than raw input price.
3. **Peak vs off-peak cost sensitivity** (`actualCny` vs `allOffPeakCny` vs `allPeakCny` from `--simulate`).
4. **Budget coverage on pay-as-you-go APIs** (`coverageForBudgetPct` and `callsForBudget` at the user's `--budget`).
5. **5-hour rolling burst distribution** (`P50`, `P90`, `Max` turns and calls from `--burst`).

---

## 3. Evaluate Subscriptions vs Pay-as-You-Go APIs

Consult [references/plan-evaluation-framework.md](references/plan-evaluation-framework.md) for the exact formulas and pitfalls.

1. **Verify live plan terms**: Never rely on memorized subscription prices, credit ratios, or 5-hour quotas. When evaluating specific vendor Coding Plans / Token Plans (e.g. cloud Token Plans, vendor Coding Plans, Pro/Max tiers), verify current official pricing and quota rules via web search or ask the user for the plan details they are considering. Mark any unverified quota assumptions explicitly.
2. **Check existing subscription leverage (if user shared current monthly fees)**:
   - Compute `Leverage = Channel List-API Value / Actual Monthly Fee`.
   - `< 1.0×`: losing money compared to pay-as-you-go API.
   - `1.0× – 2.0×`: marginal; keep only if peak-hour stability or convenience matters.
   - `> 2.5×`: high leverage; worth retaining unless rate limits block workflow.
3. **Model 2–3 concrete options within the user's exact budget**, typically covering:
   - **Option A — Pure Pay-as-You-Go Official API**: exact estimated coverage %, cost per 1,000 calls, and peak vs off-peak split.
   - **Option B — Flat-Rate Subscription / Token Plan**: exact quota/credit conversion against the user's real call volume and `--burst` `P90 / Max` 5-hour rate-limit risk.
   - **Option C — Hybrid Split (often optimal for heavy users)**: e.g., flat-rate subscription for weekday peak hours (`09:00–12:00`, `14:00–18:00` CST) + off-peak discounted API (evening/weekend) for long-context batch work, showing exact yuan/dollar split summing to the user's budget.

---

## 4. Output Format & Discipline

- **Lead with the bottom-line recommendation table**: compare the 2–3 plans side by side (Monthly Spend, Workload Coverage %, Peak-Hour Exposure, 5h Rate-Limit Risk, Best Fit).
- **Show the math transparently**: cite exact `toklens` numbers (`calls`, `cacheHitRate`, `allOffPeakCny`, `allPeakCny`, `P50/P90/Max` 5h burst) and official unit rates used.
- **Flag hygiene dependencies honestly**: if `toklens` shows severe waste (e.g. `< 85%` cache hit or heavy legacy model spend), note in one sentence how much budget headroom fixing that waste would unlock (and point to `toklens audit` / `toklens-audit`), without hijacking the budget plan.
- **Do not push a single vendor or fabricate quota numbers**: state clearly what is measured vs estimated vs unverified.
