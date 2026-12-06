# Clef

<p>
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

零外部依赖的统一多 CLI AI Agent 桥接工具、实时流式监听面板与原生 macOS 桌面端，支持 **Codex**、**Claude Code** 与 **Antigravity（`agy`）**。

---

## 核心特性

- **统一多 CLI 编排**：通过单一本地 MCP 服务（`mcp/server.mjs`）双向桥接 **Codex**、**Claude Code** 与 **Antigravity**，支持单一主会话调度脱离运行的工作子会话、只读方案审查（`agent_review`）、独立 `git worktree` 并行批次（`agent_batch`）与两级风险审批（`normal` / `high`）。
- **双层实时流式输出**：支持 Claude（`--include-partial-messages` + `system:thinking_tokens`）与 Antigravity（`text_delta`）逐字实时预览、思考 Token 实时进度与细化工具标题（`读取文件` / `搜索代码` / `查找文件` / `执行命令`）；瞬态流走 `live.stream` 节流落盘与整段脱敏，不膨胀持久化 `events.jsonl` 日志。
- **真正 0-Token 长时间等待（支持 12h / 24h）**：
  - 所有子会话脱离 MCP 独立运行，客户端断开或 MCP 重启不中断。
  - 通过后台 `core/wait.mjs`（最长 24 小时）与单次阻塞 MCP 工具 `agent_wait`（Codex 端已配置 12 小时 `tool_timeout_sec`），等待任务完成或高风险确认期间 **0 Token 消耗**，结束即自动唤醒主会话。
- **原生 macOS 桌面端 + 多客户端侧栏适配**：
  - 本地监听服务（`http://127.0.0.1:43917`）+ 原生 Swift 5 macOS 菜单栏桌面端（`Clef.app`）+ 窄屏侧边栏自适应（支持 Codex 内置侧栏浏览器、Claude Code `clef-watch` 与 Antigravity Sidecar）。
  - 同调用链新子会话自动跟随切换（回看旧步或有草稿时不抢焦点）、高风险确认卡片置于底部一键直接执行、全中文语义化权限徽章（`只读权限` / `允许编辑` / `自动权限` / `完全放行`）。
- **模型档位与执行权限解耦**：
  - **劳工模式 / 烧脑模式** 仅切换对应服务商的默认模型与思考强度，不限制执行权限（两者均可用于出方案或直接构建）。
  - 4 级权限（`只读` / `允许编辑` / `自动` / `Turbo`）独立配置并严格继承，内置三端独立 CLI OAuth 授权状态检测与 Claude 代理地区门禁。
- **零外部 npm 依赖**：纯 Node.js ESM + 原生 Swift 5（AppKit / WebKit），轻量稳定。
- **内建版本检测与一键自更新**：
  - 支持侧栏左下角常驻版本入口、`设置 → 常规与版本更新`、macOS 应用/状态栏菜单「检查更新…」以及 `agent_check_update` MCP 工具。
  - 对接 GitHub Releases，独立应用包支持 SHA-256 校验、`Info.plist` 与签名检查及同目录原子替换重启；Git 源码模式支持 `main` 分支安全快进与自动重编译。

---

## 环境要求

- **macOS 13+**（提供 Apple Silicon `arm64` 预编译包；Intel Mac 可通过源码构建）
- **Node.js 22.5+**（独立应用包复用本机 Node 22.5+ 运行时）
- 至少安装一个目标 CLI：`codex`、`claude` 或 `agy`

---

## 安装方式

### 方式一：下载 GitHub Releases 独立应用包（推荐）

1. 前往 [GitHub Releases](https://github.com/Pleidy/clef/releases) 下载 `Clef-vX.Y.Z-macos-arm64.zip`；
2. 解压并将 `Clef.app` 拖入 `/Applications/`（请勿直接在“下载”目录双击运行，避免触发 macOS App Translocation 只读隔离）；
3. 首次打开因使用 ad-hoc 签名，若被 macOS Gatekeeper 拦截，可在「系统设置 → 隐私与安全性」点击「仍要打开」，或在终端执行一次：
   ```bash
   xattr -dr com.apple.quarantine /Applications/Clef.app
   ```
   后续通过 Clef 内置自动更新下载的新版本不会再触发 quarantine 拦截。

### 方式二：源码构建安装

```bash
git clone https://github.com/Pleidy/clef.git
cd clef
bash desktop/build.sh --install
open -a /Applications/Clef.app
```

---

## MCP 工具一览（`clef`）

| 工具名 | 说明 |
| --- | --- |
| `agent_start` | 后台启动或续接脱离 MCP 的子会话，立即返回 `session_id`、监听页链接与 0-token 等待命令。 |
| `agent_run` | 同步执行较短的子会话轮次并直接返回最终结果。 |
| `agent_reply` | 向已有子会话发送追问或确认决定以续接上下文。 |
| `agent_review` | 只读审查快捷入口（固定 `permissionMode=read-only`、`taskMode=plan`），物理禁止修改文件。 |
| `agent_batch` | 发起多任务并行批次，为可写任务自动创建隔离 `git worktree` 分支并按上限排队调度。 |
| `agent_wait` | 单次 0-token 静默阻塞等待单个/多个子会话或批次完成（支持最长 12 小时超时）。 |
| `agent_view` | 按需查看子会话增量或完整执行步骤。 |
| `agent_list_sessions` | 列出 Clef 管理的子会话摘要与实时状态。 |
| `agent_name_session` | 重命名已有子会话标题。 |
| `agent_interrupt` | 立即终止运行中的子会话进程组（`SIGTERM`）。 |
| `agent_check_update` | 检查 GitHub Releases 新版本（默认只读检查；传 `apply: true` 可触发安装更新并重启）。 |

---

## 日常使用与常用命令

- **启动 / 安全重启监听服务**（严格仅终止 `LISTEN` 监听进程，不会误杀连接该端口的客户端）：
  ```bash
  node monitor/launch.mjs --restart
  ```
- **CLI 直接调用**：
  ```bash
  node cli.mjs <start|reply|batch|interrupt|list|view>
  ```
- **运行完整自测**：
  ```bash
  CLEF_UPDATER_DISABLED=1 node tests/desktop-selftest.mjs
  CLEF_UPDATER_DISABLED=1 node tests/desktop-ui-selftest.mjs
  CLEF_UPDATER_DISABLED=1 node tests/v3-selftest.mjs
  ```
- **运行时数据目录**：所有配置、凭据与会话索引均保存在 `~/.clef/`（`settings.json` 严格 `0600` 权限），与源码及应用包完全隔离，升级不会丢失任何设置或历史。

---

## 自动更新与发版

- **端内 / 菜单栏 / MCP 更新**：点击侧栏左下角版本号、打开「设置 → 常规与版本更新」、点击 macOS 菜单栏「检查更新…」，或直接调用 `agent_check_update` MCP 工具；独立应用包可按需开启「空闲时自动安装」。
- **维护者一键发版**：
  ```bash
  bash scripts/release.sh 1.0.2
  ```
  自动同步版本号、运行回归测试、原子推送 `main` 与 `v1.0.2` Tag，由 GitHub Actions 自动构建并发布 `Clef-v1.0.2-macos-arm64.zip` 与 `SHA256SUMS.txt`。
