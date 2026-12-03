# Changelog

## 0.1.1 (2026-12-03)

- Fix `package.json` `bin` path normalization (`dist/cli.js`) for clean `npx toklens` execution without npm publish warnings.

## 0.1.0 (2026-12-03)

- Initial public release of `toklens`.
- Local adapters for Claude Code, Codex (`.jsonl` and `.jsonl.zst`), OpenCode, MiniMax Mavis, and Antigravity.
- Built-in CNY/USD official API pricing with DeepSeek Beijing-time peak/off-peak rules and user override via `~/.config/toklens/pricing.json`.
- Incremental SQLite cache (`node:sqlite`) for sub-second repeat queries.
- Views by `family`, `tool`, `channel`, and `day`; `--simulate` migration cost estimator; `--burst` 5-hour rolling window percentiles; `table`, `md`, `json`, and `csv` output formats.
