# Changelog

## 0.3.3 (2026-12-04)

- Simplified bundled **`toklens-audit`** Agent Skill to a single strict **CLI-only default mode**:
  - Explicitly forbids writing ad-hoc Python/Node scripts to glob/parse raw `~/.claude`, `~/.codex`, or routing log directories, and forbids inspecting external tool config files.
  - Added an already-archived period shortcut so viewing an archived month (e.g. "帮我看一下 11 月份的使用情况") finishes in 2–3 tool calls with zero duplicate archiving.
  - Removed `references/diagnostic-patterns.md` so agents never drift into raw transcript forensics during standard audits.

## 0.3.2 (2026-12-03)

- Refactored bundled **`toklens-audit`** Agent Skill around strict two-layer output separation:
  - **Machine/AI archive** (`~/.config/toklens/audit-ledger.md`): rigorous append-only KPI board, hypothesis verification/falsification ledger, and period archives.
  - **Human chat output** (≤ 400 Chinese chars / ≤ 200 English words): crisp 4-part summary (one-line conclusion, what improved, 1–2 concrete fixes, optional caveat + archive path)—no raw tables dumped into chat.
  - Added tight 1–2 shell call batching to prevent agent turn loops.
- Removed experimental `toklens-budget` skill to keep the package focused on usage inspection and hygiene auditing.

## 0.3.1 (2026-12-03)

- **Two decoupled bundled Agent Skills (`skills/`)**:
  - `skills/toklens-audit/` (`SKILL.md`, `references/ledger-template.md`, `references/diagnostic-patterns.md`): periodic AI usage audits, longitudinal KPI tracking, hypothesis verification/falsification, and usage hygiene rule iteration (zero scheduling logic).
  - `skills/toklens-budget/` (`SKILL.md`, `references/plan-evaluation-framework.md`): monthly AI coding budget planning across pay-as-you-go official APIs, flat-rate Coding Plans / Token Plans, and hybrid peak/off-peak splits using real `toklens` cache & 5h burst metrics.
  - Shipped directly inside the npm package; `npm install -g toklens` automatically installs both skills to `~/.agents/skills/` (and existing `~/.claude/skills`, `~/.gemini/config/skills`, `~/.codex/skills` directories; opt out via `TOKLENS_SKIP_SKILL_INSTALL=1`).
  - Added `toklens install-skill [--target auto|all|agents,claude,gemini,codex] [--only <skills>] [--link]` for on-demand installation or symlinking.
- **Upgraded `toklens audit` Rule 4 (`high-uncached-spike`)**: Replaced the generic raw-input guess with measured breakdown of `>= 30K` uncached spikes on high-cost models (same-session model switching / Plan Mode alternation, idle `>= 4.5 min` TTL expiry, other cache eviction/callbacks, vs genuine large net-new content).

## 0.3.0 (2026-12-03)

- Added **`toklens audit`** (Route A: 100% local deterministic diagnostic engine, zero API keys, zero data upload) to automatically attribute token waste and output actionable fixes across 6 rules:
  1. Mid-session model switching busting Prompt Cache (`cache-bust`) with masked Top N offending sessions
  2. Long-context snowballing (`context-bloat`, configurable via `--context-limit`, default `200000`)
  3. High-cost models fed large raw uncached inputs with short outputs (`expensive-raw-input`)
  4. Legacy model overpayment when a cheaper same-vendor Flash upgrade exists (`legacy-model`)
  5. Peak/off-peak schedule mismatch on 2× peak-priced models (`peak-mismatch`)
  6. Tool & channel sprawl (`channel-sprawl`)
- Added **`toklens audit --for-ai`** (Route B): exports a privacy-safe, ready-to-paste Markdown + structured JSON diagnostic prompt bundle (zero conversation text, zero file paths, masked session IDs) so you can feed it to your own AI assistant (Claude Code / Codex / ChatGPT) for deeper subscription & workflow tailoring.
- Made `--simulate` budget configurable via **`--budget <cny>`** and `defaultBudgetCny` in `~/.config/toklens/pricing.json` (replacing hardcoded `¥100`).
- Enabled Commander positional options so subcommands (`toklens audit --month ...`) cleanly receive all shared date/filter flags.

## 0.2.1 (2026-12-03)

- Added dedicated `workbuddy` adapter (14 adapters total) for **Tencent WorkBuddy / WorkBuddy AI** (`~/.workbuddy-ai/projects/**/*.jsonl` & `~/.workbuddy/projects/**/*.jsonl`, `$WORKBUDDY_CONFIG_DIR`).
  - Extracts per-call token usage (`providerData.rawUsage`, `providerData.usage`, `message.usage`) across both `function_call` and assistant `message` entries.
  - Accurately separates uncached input (`prompt_cache_miss_tokens`) from cache reads (`prompt_cache_hit_tokens` / `cache_read_input_tokens`) and deduplicates by `messageId`.
  - Added `WorkBuddy-Auto` built-in pricing label for WorkBuddy's `auto` / `fast-model` routing mode while preserving concrete model IDs for automatic official pricing.

## 0.2.0 (2026-12-03)

- Expanded adapter layer from 5 to **13 mainstream domestic & overseas AI coding tools**:
  - Added `vscode-cline` (VS Code / Cursor / Windsurf / VSCodium: Cline, Roo Code, Kilo Code)
  - Added `codebuddy` (Tencent CodeBuddy Code CLI)
  - Added `deepseek-harness` (`dsh`, including concatenated multi-frame `.jsonl.zstd` streams)
  - Added `kimi-code` (Kimi Code CLI `wire.jsonl`)
  - Added `pi` (`pi-coding-agent`) & `openclaw` (Pi JSONL tree format)
  - Added `gemini-cli` (Google Gemini CLI) & `qwen-code` (Alibaba Qwen Code CLI)
- Added `toklens adapters` command to inspect all 13 adapters and detect local log directories.
- Added Windows `%LOCALAPPDATA%\opencode\opencode.db` lookup for OpenCode and added `windows-latest` to CI matrix.

## 0.1.2 (2026-12-03)

- Updated author URL to `https://darialan.com`.

## 0.1.1 (2026-12-03)

- Fix `package.json` `bin` path normalization (`dist/cli.js`) for clean `npx toklens` execution without npm publish warnings.

## 0.1.0 (2026-12-03)

- Initial public release of `toklens`.
- Local adapters for Claude Code, Codex (`.jsonl` and `.jsonl.zst`), OpenCode, MiniMax Mavis, and Antigravity.
- Built-in CNY/USD official API pricing with DeepSeek Beijing-time peak/off-peak rules and user override via `~/.config/toklens/pricing.json`.
- Incremental SQLite cache (`node:sqlite`) for sub-second repeat queries.
- Views by `family`, `tool`, `channel`, and `day`; `--simulate` migration cost estimator; `--burst` 5-hour rolling window percentiles; `table`, `md`, `json`, and `csv` output formats.
