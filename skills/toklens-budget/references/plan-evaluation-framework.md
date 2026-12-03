# Budget & Plan Evaluation Framework

Use these deterministic checks when comparing pay-as-you-go APIs, Token Plans, and Coding Plans against real `toklens` data.

---

## 1. Why Agent Economics Differ from Chat Economics

In multi-turn coding agents, a single user turn often triggers 10–30 tool calls, pushing prompt cache hit rates to **95%–98%**.

- **Cache-read rate dominates**: A model with cheap uncached input (`¥1/M`) but expensive cache reads (`¥0.10/M`) can cost **50%–100% more** on agent loops than a model with `¥0.02/M` cache reads.
- **Always simulate on real token ratios**: Use `toklens --simulate <models> --budget <cny>` rather than multiplying total tokens by headline input/output prices.

---

## 2. Four Quantitative Checks

### Check A: Budget Coverage on Pay-as-You-Go APIs
From `toklens --simulate <model> --budget <B>`:
- `Actual Coverage = (B / actualCny) * 100%`
- `Off-Peak Coverage = (B / allOffPeakCny) * 100%`
- `Peak Coverage = (B / allPeakCny) * 100%`
- `Calls Covered = round(workloadCalls * B / actualCny)`

If `Actual Coverage >= 100%`, pure pay-as-you-go already fits the entire workload inside budget with zero rate-limit headaches.

### Check B: Peak / Off-Peak Arbitrage
For models with weekday peak multipliers (e.g. DeepSeek 2× during CST Mon–Fri `09:00–12:00` & `14:00–18:00`, 0.5× off-peak):
- Compare `allPeakCny` vs `allOffPeakCny`.
- **Hybrid rule of thumb**: Route daytime peak hours to a flat-rate plan (no 2× multiplier) and evening/weekend batch or long-context sessions to the off-peak API.

### Check C: 5-Hour Rolling Burst vs Subscription Rate Limits
Flat-rate subscriptions rarely fail on monthly totals—they fail on **5-hour burst limits**.
- Read `toklens --burst` (`turns/5h` and `calls/5h` at `P50`, `P75`, `P90`, `Max`).
- Compare `P90` and `Max` against the candidate plan's 5-hour cap:
  - `Max <= Plan 5h Cap`: smooth experience, virtually no throttling.
  - `P50 <= Cap < P90`: light days are fine, heavy sprint days will hit throttles -> keep a pay-as-you-go overflow API ready.
  - `P50 > Cap`: plan tier is too small for the user's normal cadence -> upgrade tier or shift primary traffic to pay-as-you-go.

### Check D: Existing Subscription Leverage
For each channel in `toklens --by channel`:
- `Leverage = channelCostCny / actualMonthlyFeeCny`
- Flag channels with `< 1.0×` leverage (cheaper to cancel and pay API directly) or `< 2%` call share (channel sprawl).

---

## 3. Common Traps to Avoid

1. **Ignoring cache-read cost on long loops**: Running `200K+` loops on a pay-as-you-go model whose cache-read price is 5× higher than alternatives burns most of the budget on cached context. Keep high-cache-read-price models inside flat-rate pools if used for long loops.
2. **Comparing list-API "equivalent value" without removing waste**: If a user's baseline includes 30% avoidable waste (e.g. legacy `MiniMax-M3` or mid-session cache busts), show **both** current-workload budget coverage and post-cleanup coverage so they do not over-buy a subscription tier just to subsidize avoidable waste.
3. **Hardcoding volatile cloud/vendor plan quotas**: Always verify live credit rates, eligible models, and 5-hour limits before stating exact numbers for any third-party Token Plan or Coding Plan.
