<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/daraxis-mark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/daraxis-mark.svg" />
    <img alt="Daraxis" src="./assets/daraxis-mark.svg" height="26" />
  </picture>
</p>

# toklens

**English** | [简体中文](./README.zh-CN.md)

A local, zero-telemetry CLI to see where your AI coding tokens and money actually go across **14 mainstream AI coding tools** — **Claude Code**, **Codex CLI**, **OpenCode**, **VS Code (Cline / Roo Code / Kilo Code)**, **Tencent CodeBuddy**, **WorkBuddy AI**, **DeepSeek Harness (`dsh`)**, **Kimi Code CLI**, **Pi**, **OpenClaw**, **Gemini CLI**, **Qwen Code**, **MiniMax Mavis**, and **Antigravity** — with official CNY/USD API pricing, DeepSeek peak/off-peak schedules, subscription migration simulation, and 5-hour rolling burst stats.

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
  - `--simulate <models> [--budget <cny>]`: Price your actual token mix and cache hit rate on alternative models, with configurable monthly budget coverage (`--budget`, or `defaultBudgetCny` in `pricing.json`).
  - `--burst`: Compute rolling 5-hour window percentiles (P50 / P90 / Max) against Coding Plan / Token Plan rate limits.
- **Built-in local waste diagnostics (`toklens audit`)**:
  - Pure local rule engine flags mid-session model switching that busts Prompt Cache, `>= 200K` context snowballing, legacy model overpayment, expensive models receiving raw bulk inputs, peak-hour surcharges, and channel sprawl — with masked offending session tables and concrete fixes.
  - `toklens audit --for-ai`: Exports a privacy-safe diagnostic prompt + structured JSON bundle (zero chat text, zero local paths) ready to paste into your own AI assistant for tailored advice without giving `toklens` any API keys.
- **Fast & 100% local**: Uses Node's built-in `node:sqlite` (zero native C++ build dependencies) for an incremental cache (`~/.cache/toklens/cache-v1.sqlite`) — warm queries across 500+ log files finish in ~0.3s. No data ever leaves your machine.

## Requirements

- Node.js `>= 22.5.0`

## Install & Usage

```bash
# Run without installing
npx toklens

# Install globally (also installs the bundled Agent Skills: `toklens-audit` & `toklens-budget`)
npm install -g toklens

# Install or refresh the bundled Agent Skills on demand
npx toklens install-skill
# Or via the Skills CLI
npx skills add darialan/toklens
```

### Bundled Agent Skills (`toklens-audit` & `toklens-budget`)

`toklens` ships two decoupled Agent Skills inside the repository and npm package (compatible with Claude Code, Codex, OpenCode, Antigravity, etc.):

- **[`skills/toklens-audit/`](./skills/toklens-audit/SKILL.md)** — Periodic AI usage audits, cross-period KPI tracking (`~/.config/toklens/audit-ledger.md`), hypothesis verification/falsification, and usage hygiene rule iteration.
- **[`skills/toklens-budget/`](./skills/toklens-budget/SKILL.md)** — Monthly budget planning (`¥100`, `¥200`, `$50`, etc.): compares flat-rate Coding Plans / Token Plans vs pay-as-you-go official APIs vs peak/off-peak hybrid splits using your real cache hit rate and 5-hour burst profile.

Set `TOKLENS_SKIP_SKILL_INSTALL=1` if you want to skip automatic skill installation during `npm install -g`.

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

# Filter domestic models + configurable budget simulation + 5h burst percentiles
toklens --month 2026-11 --only domestic \
  --simulate deepseek-v4.1-flash,minimax-m3.1-flash \
  --budget 200 --burst

# Run local waste attribution & actionable recommendations (zero API keys)
toklens audit --last 30d
toklens audit --month 2026-11 --context-limit 150000 --format md

# Export a privacy-safe diagnostic bundle to paste into your own AI assistant
toklens audit --last 30d --for-ai

# Export Markdown, JSON, or CSV
toklens --month 2026-11 --format md
toklens --month 2026-11 --format json
toklens --month 2026-11 --format csv
```

## Supported Local Sources (14 Adapters)

Run `toklens adapters` to check which tools are detected on your machine.

| Adapter | Tool | Local Log Path | Parsing & Deduplication Notes |
| :--- | :--- | :--- | :--- |
| `claude-code` | Claude Code | `~/.claude/projects/**/*.jsonl` | Deduplicated by `(sessionId, message.id)` keeping final chunk; `input_tokens` separate from cache read/write |
| `codex` | OpenAI Codex CLI / App | `~/.codex/sessions`, `~/.codex-a/sessions`, Orca codex accounts | Reads `.jsonl` & `.jsonl.zst` (deduplicated by stem); computes `total_token_usage` deltas; subtracts cached + cache-write from inclusive `input_tokens` |
| `opencode` | OpenCode | `~/.local/share/opencode/opencode.db` (`%LOCALAPPDATA%\opencode\` on Win) | Reads `session_message` & legacy `message` tables; bills `output + reasoning` as output |
| `vscode-cline` | VS Code / Cursor / Windsurf (**Cline**, **Roo Code**, **Kilo Code**) | `<Editor>/User/globalStorage/{saoudrizwan.claude-dev,rooveterinaryinc.roo-cline,kilocode.kilo-code}/tasks/*/ui_messages.json` | Parses `api_req_started` (`tokensIn`, `tokensOut`, `cacheReads`, `cacheWrites`) + task model metadata |
| `codebuddy` | Tencent CodeBuddy Code CLI | `~/.codebuddy/projects/**/*.jsonl` (`$CODEBUDDY_CONFIG_DIR`) | Supports both Anthropic (`input_tokens`) and OpenAI (`prompt_tokens`) usage schemas with message deduplication |
| `workbuddy` | Tencent WorkBuddy / WorkBuddy AI | `~/.workbuddy-ai/projects/**/*.jsonl`, `~/.workbuddy/projects/**/*.jsonl` (`$WORKBUDDY_CONFIG_DIR`) | Parses `function_call` & assistant `message` `providerData.rawUsage` / `message.usage`, separating cache hit/miss and deduplicating by `messageId` |
| `deepseek-harness` | DeepSeek Harness (`dsh`) | `~/.dsh/sessions/**/*.jsonl.zstd` (`$DSH_HOME`) | Supports multi-frame concatenated zstd streams; extracts `uncachedInputTokens`, `cacheReadTokens`, `outputTokens` |
| `kimi-code` | Kimi Code CLI (`kimi-cli`) | `~/.kimi-code/sessions/**/wire.jsonl`, `~/.kimi/sessions/**/wire.jsonl` | Parses `StatusUpdate` (`input_other`, `input_cache_read`, `input_cache_creation`, `output`) + `state.json` model |
| `pi` | Pi Coding Agent (`pi`) | `~/.pi/agent/sessions/**/*.jsonl` (`$PI_CODING_AGENT_DIR`) | Parses Pi JSONL tree (`type: "message"`, `model_change`, `usage`) |
| `openclaw` | OpenClaw (小龙虾) | `~/.openclaw/agents/*/sessions/**/*.jsonl` (`$OPENCLAW_STATE_DIR`) | Shares Pi JSONL tree parser across agent session trees |
| `gemini-cli` | Google Gemini CLI | `~/.gemini/tmp/**/chats/session-*.{json,jsonl}` | Subtracts `cached` from inclusive `input`; bills `output + thoughts` as output |
| `qwen-code` | Alibaba Qwen Code CLI | `~/.qwen/tmp/**/chats/`, `~/.qwen/projects/**/*.jsonl` | Supports Gemini-family `.json`/`.jsonl` and project JSONL logs |
| `minimax-mavis` | MiniMax Mavis | `~/.minimax/v2/sqlite/runtime-state.sqlite` | Reads `local_runtime_token_usage` joined with session `effectiveModel` |
| `antigravity` | Google Antigravity | `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` | Tracks `Model Selection` switches with parent-conversation inheritance; `input_tokens` separate from `cache_read_tokens` |

> Note: Cloud-metered tools like GitHub Copilot, Cursor Pro built-in chat, Windsurf Cascade, and Trae do not persist authoritative per-call token logs locally (VS Code / Cursor users running **Cline / Roo Code / Kilo Code** extensions are fully covered via `vscode-cline`).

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
  "defaultBudgetCny": 100,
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

- Additional adapters for agents with local token logs (e.g., Zed, Aider, Continue).
- Pricing sync helper & Homebrew tap.

## License

MIT © [Daria Lan](https://darialan.com) / Daraxis
