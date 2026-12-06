# Clef

<p>
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
</p>

Unified zero-dependency MCP bridge, real-time streaming monitor, and native macOS desktop app for **Codex**, **Claude Code**, and **Antigravity** (`agy`).

---

## Key Features

- **Unified Multi-CLI Orchestration**: Bridge **Codex**, **Claude Code**, and **Antigravity** through one local MCP server (`mcp/server.mjs`) with single-master / detached-worker execution, read-only design review (`agent_review`), isolated parallel `git worktree` batches (`agent_batch`), and two-tier confirmation (`normal` / `high` risk).
- **Real-Time Dual-Layer Streaming**: Live token-by-token text preview, thinking-token progress (`Claude --include-partial-messages` + `system:thinking_tokens`, `Antigravity text_delta`), and granular tool labels (`Read` / `Grep` / `Glob` / `Bash`) via throttled transient `live.stream` state—without bloating persisted `events.jsonl` logs or leaking split secrets.
- **True 0-Token Waiting (Up to 12h / 24h)**:
  - Detached workers survive MCP restarts and host disconnects.
  - Background `core/wait.mjs` (up to 24h cap) and the single-call `agent_wait` MCP tool (configured with 12h `tool_timeout_sec` on Codex) wake the master session automatically when tasks finish or hit a high-risk prompt—consuming **0 LLM tokens** while waiting.
- **Native macOS App + Multi-Client Side-Pane UI**:
  - Local monitor server (`http://127.0.0.1:43917`), native Swift 5 macOS menu-bar app (`Clef.app`), and narrow side-pane support (Codex built-in browser, Claude Code `clef-watch`, and Antigravity Sidecar).
  - Auto-follows newly spawned child sessions at the tip of the active chain, moves confirmation prompts to the bottom dock for one-click execution, and displays clear human-readable permission badges.
- **Decoupled Model Presets & 4-Tier Permissions**:
  - Two independent model/effort presets (**Standard / Worker** vs. **Deep Thinking**) that only switch model & reasoning effort without restricting execution permissions.
  - Independent 4-tier permissions (**Read-only** / **Accept-edits** / **Auto** / **Turbo**) inherited strictly from your Clef settings, plus standalone 3-CLI OAuth status detection and Claude proxy region guard.
- **Zero External npm Dependencies**: Pure Node.js ESM + native macOS AppKit / WebKit (`Swift 5`).
- **Built-In Version Check & Self-Updater**:
  - Accessible from the sidebar footer (`Clef vX.Y.Z · Check for Updates`), **Settings → General & Updates**, the macOS app/menu-bar menus, and the `agent_check_update` MCP tool.
  - Verifies SHA-256 checksums, `Info.plist`, and code signatures for standalone `.app` atomic swaps; supports safe fast-forward + rebuild in Git source mode.

---

## Requirements

- **macOS 13+** (pre-built Apple Silicon `arm64` bundle; Intel Macs can build from source)
- **Node.js 22.5+** (standalone app bundles use your system Node 22.5+ runtime)
- At least one supported CLI installed: `codex`, `claude`, or `agy`

---

## Installation

### Option 1: Standalone App from GitHub Releases (Recommended)

1. Download `Clef-vX.Y.Z-macos-arm64.zip` from [GitHub Releases](https://github.com/Pleidy/clef/releases).
2. Unzip and drag `Clef.app` into `/Applications/` (do not launch directly from `Downloads`, which triggers macOS App Translocation read-only isolation).
3. Because releases are ad-hoc signed, if macOS Gatekeeper blocks the first launch, click **Open Anyway** in **System Settings → Privacy & Security**, or run once in Terminal:
   ```bash
   xattr -dr com.apple.quarantine /Applications/Clef.app
   ```
   Subsequent updates installed via Clef's built-in updater will not trigger quarantine prompts.

### Option 2: Build from Source

```bash
git clone https://github.com/Pleidy/clef.git
cd clef
bash desktop/build.sh --install
open -a /Applications/Clef.app
```

---

## MCP Tools (`clef`)

| Tool | Description |
| --- | --- |
| `agent_start` | Start or resume a detached background worker session; returns `session_id`, live monitor URL, and 0-token wait command. |
| `agent_run` | Run a short worker turn synchronously and return the final result. |
| `agent_reply` | Resume an existing session with a follow-up prompt or confirmation decision. |
| `agent_review` | Read-only review shortcut (`permissionMode=read-only`, `taskMode=plan`) that physically prevents file edits. |
| `agent_batch` | Launch parallel worker tasks with isolated `git worktree` branches and automatic concurrency queueing. |
| `agent_wait` | Single-call 0-token blocking wait for one or more sessions or a batch (supports up to 12h timeout). |
| `agent_view` | Inspect incremental or full execution steps of a session on demand. |
| `agent_list_sessions` | List Clef-managed sessions and their live status. |
| `agent_name_session` | Rename an existing Clef session. |
| `agent_interrupt` | Terminate a running worker process group (`SIGTERM`). |
| `agent_check_update` | Check GitHub Releases for a newer Clef version (read-only by default; pass `apply: true` to install & restart). |

---

## Daily Usage & Commands

- **Start or safely restart the monitor server** (terminates only the `LISTEN` process):
  ```bash
  node monitor/launch.mjs --restart
  ```
- **Direct CLI usage**:
  ```bash
  node cli.mjs <start|reply|batch|interrupt|list|view>
  ```
- **Run full self-tests**:
  ```bash
  CLEF_UPDATER_DISABLED=1 node tests/desktop-selftest.mjs
  CLEF_UPDATER_DISABLED=1 node tests/desktop-ui-selftest.mjs
  CLEF_UPDATER_DISABLED=1 node tests/v3-selftest.mjs
  ```
- **Runtime data directory**: All settings, credentials, session indexes, and logs live in `~/.clef/` (`settings.json` enforced `0600`), isolated from the repo and `.app` bundle so upgrades preserve everything.

---

## Updates & Maintainer Releases

- **In-app / Menu-bar / MCP Updates**: Click the version bar at the bottom-left of the sidebar, open **Settings → General & Updates**, select **Check for Updates…** in the macOS menu bar, or invoke `agent_check_update` via MCP.
- **One-Command Release (Maintainers)**:
  ```bash
  bash scripts/release.sh 1.0.2
  ```
  Automatically bumps `package.json`, runs regression tests, commits & tags `v1.0.2`, and atomically pushes `main` + the tag so GitHub Actions builds and publishes `Clef-v1.0.2-macos-arm64.zip` and `SHA256SUMS.txt`.
