<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/daraxis-mark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/daraxis-mark.svg" />
    <img alt="Daraxis" src="./assets/daraxis-mark.svg" height="26" />
  </picture>
</p>

# toklens

**English** | [简体中文](./README.zh-CN.md)

A local, zero-telemetry CLI to see where your AI coding tokens and money actually go across **Claude Code**, **Codex CLI**, **OpenCode**, **MiniMax Mavis**, and **Antigravity** — with official CNY/USD API pricing, DeepSeek peak/off-peak schedules, subscription migration simulation, and 5-hour rolling burst stats.

```bash
npx toklens --last 7d
```

## Example Output

```text
toklens  2026-11 (2026-11-01 ~ 2026-11-30)  |  活跃 29 天  |  汇率 1 USD = ¥7.20
┌──────────────────────┬──────┬──────────┬──────────┬───────────────┬─────────────┬────────┬─────────┬─────────────┐
│ 模型家族             │ 阵营 │ 调用次数 │ 用户轮次 │ 未缓存输入(M) │ 缓存读取(M) │ 命中率 │ 输出(M) │ 官方API估算 │
├──────────────────────┼──────┼──────────┼──────────┼───────────────┼─────────────┼────────┼─────────┼─────────────┤
│ Gemini-4-Neon        │ 海外 │    2,402 │      245 │         73.54 │      501.55 │  87.2% │    3.39 │    ¥2496.88 │
│ Claude-Sonnet-5/5.5  │ 海外 │      875 │       93 │          3.51 │       80.56 │  50.3% │    0.77 │    ¥1535.39 │
│ GPT-6.1-Sol          │ 海外 │    3,750 │      404 │         19.81 │      646.03 │  97.0% │    1.86 │     ¥884.06 │
│ DeepSeek-V4.1-Flash  │ 国产 │   13,289 │    1,514 │         59.68 │     1835.21 │  96.9% │    9.20 │     ¥180.15 │
│ MiniMax-M3.1-Flash   │ 国产 │      274 │       21 │          2.55 │       58.77 │  95.8% │    0.22 │       ¥9.31 │
└──────────────────────┴──────┴──────────┴──────────┴───────────────┴─────────────┴────────┴─────────┴─────────────┘
```

## Why `toklens`

- **Multi-agent unified view**: Aggregates Claude Code, Codex (`.jsonl` + `.jsonl.zst`), OpenCode, MiniMax Mavis, and Antigravity in one command instead of maintaining separate per-tool scripts.
- **Zero double-counting**: Deduplicates Claude Code streaming chunks by `(sessionId, message.id)`, computes Codex cumulative deltas and subtracts cached tokens from inclusive `input_tokens`, and merges OpenCode `output + reasoning`.
- **CNY + USD & Peak/Off-Peak aware**: Built-in pricing for both overseas (OpenAI / Anthropic / Google) and domestic Chinese models (DeepSeek, MiniMax, GLM, Kimi, Qwen, Doubao), including DeepSeek's Beijing-time 50% off-peak discount.
- **Subscription & budget decision support**:
  - `--by channel`: Measure exact official API value pulled from each gateway/subscription (e.g., `opencode-go`, `minimax-cn`, `arc`).
  - `--simulate <models>`: Price your actual token mix and cache hit rate on alternative models.
  - `--burst`: Compute rolling 5-hour window percentiles (P50 / P90 / Max) against Coding Plan / Token Plan rate limits.
- **Fast & 100% local**: Uses Node's built-in `node:sqlite` (zero native C++ build dependencies) for an incremental cache (`~/.cache/toklens/cache-v1.sqlite`) — warm queries across 500+ log files finish in ~0.3s. No data ever leaves your machine.

## Requirements

- Node.js `>= 22.5.0`

## Install & Usage

```bash
# Run without installing
npx toklens

# Or install globally
npm install -g toklens
```

### Common Commands

```bash
# Default: last 30 days grouped by model family
toklens

# Date ranges
toklens --today
toklens --last 7d
toklens --this-month
toklens --last-month
toklens --month 2026-11
toklens --from 2026-11-15 --to 2026-11-30

# Group by client tool, provider channel, or day
toklens --month 2026-11 --by tool
toklens --month 2026-11 --by channel --exclude antigravity
toklens --last 14d --by day

# Filter domestic models + budget simulation + 5h burst percentiles
toklens --month 2026-11 --only domestic \
  --simulate deepseek-v4.1-flash,minimax-m3.1-flash \
  --burst

# Export Markdown, JSON, or CSV
toklens --month 2026-11 --format md
toklens --month 2026-11 --format json
toklens --month 2026-11 --format csv
```

## Supported Local Sources

| Tool | Local Log Path | Parsing & Deduplication Notes |
| :--- | :--- | :--- |
| `claude-code` | `~/.claude/projects/**/*.jsonl` | Deduplicated by `(sessionId, message.id)` keeping final chunk; `input_tokens` separate from cache read/write |
| `codex` | `~/.codex/sessions`, `~/.codex-a/sessions`, Orca codex accounts | Reads `.jsonl` and `.jsonl.zst` (deduplicated by stem); computes `total_token_usage` deltas; subtracts cached + cache-write from inclusive `input_tokens` |
| `opencode` | `~/.local/share/opencode/opencode.db` | Reads `session_message` and legacy `message` tables; bills `output + reasoning` as output |
| `minimax-mavis` | `~/.minimax/v2/sqlite/runtime-state.sqlite` | Reads `local_runtime_token_usage` joined with session `effectiveModel` |
| `antigravity` | `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` | Tracks `Model Selection` switches with parent-conversation inheritance; `input_tokens` separate from `cache_read_tokens` |

## Custom Pricing (`pricing.json`)

Inspect active built-in rules and your user override path:

```bash
toklens pricing
toklens pricing --json
```

Create `~/.config/toklens/pricing.json` to override the exchange rate, peak hours, holidays, or add/update model rates:

```json
{
  "usdToCny": 7.2,
  "models": [
    {
      "family": "DeepSeek-V4.1-Flash",
      "camp": "domestic",
      "currency": "CNY",
      "rates": { "input": 1.0, "cacheRead": 0.02, "output": 4.0 },
      "peakRates": { "input": 2.0, "cacheRead": 0.04, "output": 8.0 },
      "note": "官方峰谷价(闲¥1/0.02/4,峰2x)",
      "matchers": ["deepseek-v4.1-flash", "deepseek-v4-flash", "deepseek-flash"]
    }
  ]
}
```

## Cache Management

- Bypass cache for one run: `toklens --no-cache`
- Clear incremental cache: `toklens clear-cache`

## Roadmap

- `toklens audit`: Automatically detect prompt cache busting (mid-session model switching), context bloat (`>= 200K` loops), and model-task mismatches with actionable savings estimates.
- Additional adapters: Cursor, OpenClaw, Gemini CLI.
- Pricing sync helper & Homebrew tap.

## License

MIT © [Daria Lan](https://blog.darialan.com) / Daraxis
