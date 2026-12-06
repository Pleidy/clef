# Clef

统一多 CLI AI Agent 桥接工具｜Unified MCP bridge & live monitor for **Codex**, **Claude Code**, and **Antigravity** with 0-token session tracking.

## 核心特性

- **统一多 CLI 编排**：通过单一 MCP 服务（`mcp/server.mjs`）双向桥接 Codex、Claude Code 与 Antigravity，支持主/子会话协作、方案审查、批量并发工作树（`git worktree`）隔离与两级风险审批。
- **0-token 实时监听**：本地监听服务（`http://127.0.0.1:43917`）+ 原生 macOS 菜单栏桌面端（`Clef.app`）+ 跨客户端侧边栏适配，任务等待期间零 Token 消耗。
- **完整调用链与 Token 统计**：支持全链路可视化步进器、精准缓存命中率/新输入统计、Plan/Build 独立模型预设、三端独立 CLI OAuth 授权状态检测与代理门禁。
- **零外部 npm 依赖**：纯 Node.js ESM + 原生 Swift 5（AppKit / WebKit），轻量稳定。
- **内建版本检测与一键更新**：对接 GitHub Releases，支持红点提示 + 设置页一键更新（独立应用包支持 SHA-256 校验与同目录原子替换重启；Git 源码模式支持 `main` 分支安全快进与自动重编译）。

## 环境要求

- **macOS 13+**（Apple Silicon `arm64` 预编译包；Intel Mac 可通过源码构建）
- **Node.js 22.5+**（独立应用包不内嵌 Node 运行时，需本机已安装 Node 22.5 或更高版本）
- 至少安装一个目标 CLI：`codex`、`claude` 或 `agy`

## 安装方式

### 方式一：下载 GitHub Releases 独立应用包（推荐）

1. 前往 [Releases](https://github.com/Pleidy/clef/releases) 下载 `Clef-vX.Y.Z-macos-arm64.zip`；
2. 解压并将 `Clef.app` 拖入 `/Applications/`（请勿直接在“下载”目录双击运行，避免 macOS App Translocation 只读隔离）；
3. 首次打开由于使用 ad-hoc 签名，若被 macOS Gatekeeper 拦截，可在「系统设置 → 隐私与安全性」点击「仍要打开」，或在终端执行一次：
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

## 日常使用与常用命令

- **启动 / 安全重启监听服务**（严格仅终止 `LISTEN` 监听进程）：
  ```bash
  node monitor/launch.mjs --restart
  ```
- **CLI 直接调用**：
  ```bash
  node cli.mjs <start|reply|batch|interrupt|list|view>
  ```
- **运行自测**：
  ```bash
  CLEF_UPDATER_DISABLED=1 node tests/desktop-selftest.mjs
  CLEF_UPDATER_DISABLED=1 node tests/desktop-ui-selftest.mjs
  ```
- **运行时数据目录**：所有配置、凭据与会话索引均保存在 `~/.clef/`（`settings.json` 严格 `0600` 权限，与源码及应用包完全隔离，升级不会丢失任何设置或历史）。

## 自动更新与发版

- **端内更新**：在「设置 → 常规与运行状态 → 版本与自动更新」或 macOS 菜单栏点击「检查更新…」即可检查最新版本并一键更新；默认采用「红点提示 + 一键更新」（独立应用包可按需开启「空闲时自动安装」）。
- **维护者一键发版**：
  ```bash
  bash scripts/release.sh 1.0.1
  ```
  自动同步版本号、运行测试、原子推送 `main` 与 `v1.0.1` Tag，由 GitHub Actions 自动打包发布 `Clef-v1.0.1-macos-arm64.zip` 与 `SHA256SUMS.txt`。
