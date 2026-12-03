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
  - `--simulate <models>`：按你真实的缓存命中率和峰谷比例，一键试算把当前工作量迁到目标模型需要多少钱、¥100 预算能覆盖多少比例。
  - `--burst`：计算 5 小时滚动窗口的 P50 / P90 / 峰值，直接对照各类包月订阅的 5 小时限流。
- **零原生编译依赖、纯本地运行**：基于 Node 22.5+ 内置 `node:sqlite` 做本地增量缓存（`~/.cache/toklens/cache-v1.sqlite`），500+ 日志文件二次查询约 0.3 秒；所有数据留在本地，零遥测上报。

## 环境要求

- Node.js `>= 22.5.0`

## 安装与常用命令

```bash
# 免安装直接运行
npx toklens --last 7d

# 或全局安装
npm install -g toklens
```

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

# 只看国产模型 + 迁移成本试算 + 5 小时限流峰值
toklens --month 2026-11 --only domestic \
  --simulate deepseek-v4.1-flash,minimax-m3.1-flash \
  --burst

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

- `toklens audit`：自动诊断长会话混切模型导致的 Prompt Cache 击穿、≥ 200K 上下文膨胀空转、高价模型跑简单任务错配，并直接给出可节省金额预估。
- 持续跟进更多支持本地落盘日志的新兴 Agent 工具。
- 增加 Homebrew Tap 与价格表同步子命令。

## 开源协议

MIT © [Daria Lan](https://darialan.com) / Daraxis
