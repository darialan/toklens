<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/daraxis-mark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/daraxis-mark.svg" />
    <img alt="Daraxis" src="./assets/daraxis-mark.svg" height="26" />
  </picture>
</p>

# toklens

[English](./README.md) | **简体中文**

本地多端 AI 编程用量、官方 API 计价与效率分析 CLI。一条命令汇总 **14 个国内外主流 AI 编程工具**——**Claude Code**、**Codex CLI**、**OpenCode**、**VS Code 插件（Cline / Roo Code / Kilo Code）**、**腾讯 CodeBuddy CLI**、**WorkBuddy / WorkBuddy AI**、**DeepSeek Harness（`dsh`）**、**Kimi Code CLI**、**Pi**、**OpenClaw（小龙虾）**、**Gemini CLI**、**Qwen Code**、**MiniMax Mavis** 与 **Antigravity**——的真实调用次数、缓存命中率、官方折算账单，并支持国产模型峰谷计价、订阅迁移试算与 5 小时限流突发分析。

```bash
npx toklens --last 7d
```

## 输出示例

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

## 核心特性

- **多客户端统一盘点（14 个适配层）**：覆盖国内外主流终端 Agent、桌面 Agent（WorkBuddy AI）与 VS Code 编程插件，可运行 `toklens adapters` 一键检测本机已装工具（注：GitHub Copilot、Cursor 原生对话、Windsurf、Trae 的计费留在云端无本地逐次 Token 日志，但在 VS Code / Cursor 内使用 Cline / Roo Code / Kilo Code 插件可完整统计）。
- **精确去重与口径还原**：处理 Claude Code 流式分块重复记录、Codex `.jsonl.zst` 压缩日志及累计快照增量、OpenCode 推理 Token 并入输出计费、Antigravity 父子会话模型继承。
- **中英文/国内外模型同表核算**：内置海外（OpenAI / Anthropic / Google）美元官价与国产（DeepSeek / MiniMax / GLM / Kimi / Qwen / 豆包）人民币官价，支持 DeepSeek 北京时间工作日高峰 / 闲时 5 折精确计费。
- **为订阅决策与省钱而生**：
  - `--by channel`：按渠道查看真实打出的官方 API 等值，直接算出各 Coding Plan / Token Plan 的实际杠杆倍数。
  - `--simulate <models> [--budget <金额>]`：按你真实的缓存命中率和峰谷比例，一键试算把当前工作量迁到目标模型需要多少钱，以及任意自定义预算（默认 ¥100，支持 `--budget 200` 或在 `pricing.json` 配置 `defaultBudgetCny`）能覆盖多少比例。
  - `--burst`：计算 5 小时滚动窗口的 P50 / P90 / 峰值，直接对照各类包月订阅的 5 小时限流。
- **纯本地归因诊断与优化建议（`toklens audit`）**：
  - 内置确定性规则引擎（零 API Key、零数据上传），自动揪出长会话中途切模型打穿 Prompt Cache、`>= 200K` 上下文滚雪球、旧版模型溢价、贵模型吃大量原始未缓存输入、DeepSeek 峰谷错配与通道碎片化，列出脱敏问题会话并给出具体改法。
  - `toklens audit --for-ai`：一键导出不含任何对话原文与本地路径的脱敏诊断包，直接粘给你正在用的 AI 助手（Claude Code / Codex / ChatGPT 等）做个性化订阅与工作流定制。
- **零原生编译依赖、纯本地运行**：基于 Node 22.5+ 内置 `node:sqlite` 做本地增量缓存（`~/.cache/toklens/cache-v1.sqlite`），500+ 日志文件二次查询约 0.3 秒；所有数据留在本地，零遥测上报。

## 环境要求

- Node.js `>= 22.5.0`

## 安装与常用命令

```bash
# 免安装直接运行
npx toklens --last 7d

# 全局安装（会自动一并安装内置的 toklens-audit 与 toklens-budget 两个 Agent Skill）
npm install -g toklens

# 手动安装或更新内置 Agent Skills
npx toklens install-skill
# 或通过 Skills CLI 安装
npx skills add darialan/toklens
```

### 内置 Agent Skills（`toklens-audit` 与 `toklens-budget`）

仓库和 npm 包内附带了两个职责解耦的 Agent Skill（兼容 Claude Code、Codex、OpenCode、Antigravity 等）：

- **[`skills/toklens-audit/`](./skills/toklens-audit/SKILL.md)**：周期复盘与使用卫生审计。指导 Agent 按固定口径跑数、维护跨期看板与假说验证账本（默认存于 `~/.config/toklens/audit-ledger.md`）、核验/证伪归因假设，并持续迭代个人使用红线。
- **[`skills/toklens-budget/`](./skills/toklens-budget/SKILL.md)**：月度预算与套餐规划。基于真实历史用量、缓存命中率、峰谷比例与 5 小时突发强度，在给定预算（如 ¥100 / ¥200 / $50）下对比包月 Token Plan / Coding Plan、按量官方 API 及峰谷混搭方案。

如不需要在 `npm install -g` 时自动安装 Skills，可设置环境变量 `TOKLENS_SKIP_SKILL_INSTALL=1`。

```bash
# 默认：最近 30 天，按模型家族汇总
toklens

# 常用时间范围
toklens --today
toklens --last 7d
toklens --this-month
toklens --last-month
toklens --month 2026-11
toklens --from 2026-11-15 --to 2026-11-30

# 按客户端、通道（算订阅杠杆）或按天查看
toklens --month 2026-11 --by tool
toklens --month 2026-11 --by channel --exclude antigravity
toklens --last 14d --by day

# 只看国产模型 + 自定义预算迁移试算 + 5 小时限流峰值
toklens --month 2026-11 --only domestic \
  --simulate deepseek-v4.1-flash,minimax-m3.1-flash \
  --budget 200 --burst

# 纯本地一键归因诊断（自动查缓存击穿 / 200K+ 膨胀 / 旧版溢价 / 峰谷错配 / 通道分散）
toklens audit --last 30d
toklens audit --month 2026-11 --context-limit 150000 --format md

# 导出脱敏结构化诊断包，粘给自己用的 AI 助手做深度方案定制
toklens audit --last 30d --for-ai

# 导出 Markdown（可直接贴进 Obsidian/博客）、JSON 或 CSV
toklens --month 2026-11 --format md
toklens --month 2026-11 --format json
toklens --month 2026-11 --format csv
```

## 自定义价格表（`pricing.json`）

查看当前生效的内置定价与本地覆盖路径：

```bash
toklens pricing
toklens pricing --json
```

如需更新汇率、节假日或追加新模型单价，在 `~/.config/toklens/pricing.json` 写入覆盖配置即可，无需修改源码。

## 后续规划

- 持续跟进更多支持本地落盘日志的新兴 Agent 工具（如 Zed / Aider / Continue）。
- 增加 Homebrew Tap 与价格表同步子命令。

## 开源协议

MIT © [Daria Lan](https://darialan.com) / Daraxis
