# Changelog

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
