<div align="center">

# Clef

**One master session, many coding agents.**<br>
A local orchestrator, MCP server and macOS app that lets one AI session dispatch, watch and steer
**Codex, Claude Code, Antigravity, OpenCode, pi and dsh**, with zero-token waiting.

**English** · [简体中文](README.zh-CN.md)

[![Version](https://img.shields.io/badge/version-1.1.0-2563eb)](https://github.com/Pleidy/clef/releases)
![Platform](https://img.shields.io/badge/macOS-13%2B%20%C2%B7%20Apple%20Silicon-111827)
![Node](https://img.shields.io/badge/Node.js-%E2%89%A522.13-3c873a)
![Dependencies](https://img.shields.io/badge/npm%20dependencies-0-16a34a)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/Pleidy/clef/releases/download/readme-assets/hub-dark.png">
  <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/hub.png" alt="Clef board: a master session dispatching five child sessions across four CLIs" width="100%">
</picture>

</div>

## Why Clef

| | |
| --- | --- |
| **Six executors, one interface** | Codex, Claude Code, Antigravity (`agy`), OpenCode, pi and dsh share one session model, permission modes and MCP tools. |
| **Zero-token waiting** | Workers run detached; the master blocks on one `agent_wait` call and wakes when results are ready. |
| **Live collaboration board** | Every round becomes a flow graph: who is doing what, for how long, at what cost, and what needs your decision. |
| **Bring your own models** | Drive a local CLI with an Anthropic, OpenAI Responses or OpenAI Chat compatible API, or chat with it directly. |
| **Safe parallelism** | Per-checkout write locks, FIFO queueing or Git worktrees, bounded nested dispatch and cascading interrupts. |
| **Local, no dependencies** | Plain Node.js, a native Swift app, and all state under `~/.clef`. |

## Quick start

```sh
curl -fsSL https://raw.githubusercontent.com/Pleidy/clef/main/scripts/install.sh | sh
```

1. Open **Clef.app** and switch on your CLIs in **Settings → 执行端** (missing ones can be installed there).
2. In **Settings → 多端 MCP 接入**, add Clef to the CLI that will act as master.
3. Start from **新聊天**, or ask your agent to delegate:
   > *Use Clef to have Codex implement the order state machine while Claude Code reviews the payment design.*

Requires macOS 13+ on Apple Silicon (Intel from source) and Node.js 22.13+. If Node is missing, Clef offers a
one-click download and never upgrades it silently.

## Use it from any CLI

Any supported CLI can be the master. These examples come from a demo project.

| Claude Code delegates in parallel | Codex asks for a cross-review | Antigravity runs a batch |
| :---: | :---: | :---: |
| <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/cli-claude.png" alt="Claude Code starting Codex and Antigravity workers through Clef"> | <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/cli-codex.png" alt="Codex requesting a Claude Code review through Clef"> | <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/cli-antigravity.png" alt="Antigravity running a parallel batch and merging a worktree"> |

## The app

| Live sessions | New chat |
| :---: | :---: |
| <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/live.png" alt="Live view with running child sessions and a pending question"> | <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/new-chat.png" alt="New chat with the executor picker open"> |

Each master session has three views: **主会话** (chat), **中控版面** (board) and **实时会话** (live). The board
draws one round per requirement: the master's main line, one card per child turn with its CLI, state, duration and
tokens, and pending questions you can answer in one click. It fits any pane width.

## Executors and API providers

| Executor | Fork | Takeover | Streaming | Notes |
| --- | :---: | --- | --- | --- |
| Codex | ✓ | TUI | Blocks | Fast mode |
| Claude Code | — | TUI | Tokens | Fast mode |
| Antigravity (`agy`) | — | Headless | Tokens | |
| OpenCode | ✓ | TUI | Blocks | |
| pi | ✓ | TUI | Tokens | |
| dsh · preview | — | Headless | Blocks | Node.js 24.9+ |

**API providers (服务商代理端)** add your own endpoint and key. In **CLI** mode a compatible executor runs your
models with its full toolset; in **direct** mode Clef holds a text-only chat.

| Protocol | Compatible executors |
| --- | --- |
| `anthropic` | Claude Code, OpenCode, pi, dsh |
| `openai-responses` | Codex, OpenCode, pi, dsh |
| `openai-chat` | OpenCode, pi, dsh |

Masters can address a provider by saved ID or by name (`provider: "my-gateway"`). IDs match first, duplicate names
are rejected, and errors list what is available.

## Profiles and permissions

- **Model profiles.** Each executor and provider has a 默认 profile plus named ones (for example 深度), fixing model,
  effort, fast mode, permission mode and first-turn guardrails. Masters pick one with `model_profile`.
- **Fast mode** exists only for the official Codex and Claude Code, never for API providers.
- **Permission modes:** Read-only, Accept edits, **Auto** (default; a shared deny table blocks irreversible commands
  such as `git reset --hard`, force pushes and `sudo`) and Turbo (fully open). Clef adds no hidden sandbox or limits.

## Parallel work, safely

- **Nested dispatch:** each worker is the root of its own tree, with 16 descendants and depth 3 by default.
  Interrupts cascade through the subtree.
- **Write locks** per checkout; a worker and its descendants share one, so parents never deadlock on children.
- **Conflicts** queue (FIFO) or get their own Git worktree under `<repo>/.clef/worktrees/`. Merging back previews
  commits, merges with `--no-ff` and aborts cleanly on conflicts.

## MCP tools

| Tool | Purpose |
| --- | --- |
| `agent_start` / `agent_run` | Start or resume a worker, in the background or waiting for the result. |
| `agent_reply` | Follow up, or answer a worker's question. |
| `agent_review` | Deep review, preferring a different executor from the caller. |
| `agent_batch` | Parallel tasks with isolation and queueing. |
| `agent_wait` | One blocking, zero-token wait for sessions or a batch. |
| `agent_view` / `agent_list_sessions` | Inspect steps; list sessions, profiles and providers (no keys). |
| `agent_resolve_waiting` | Close a question the master already handled. |
| `agent_interrupt` | Stop a worker and its subtree. |
| `agent_merge_worktree` / `agent_discard_worktree` | Merge or discard a worktree after confirmation. |
| `agent_name_session` / `agent_check_update` | Rename a session; check for updates. |

Keep one `run_id` per requirement so its dispatch, review, fixes and acceptance appear as one round. To register
Clef by hand, run `node /path/to/clef/mcp/server.mjs` as an MCP server.

The same engine works without MCP:

```sh
node cli.mjs start --provider codex --cwd ./repo --prompt "Add retry tests for the payment client"
node cli.mjs reply <sessionId> --prompt "Also cover the timeout path"
node core/wait.mjs <sessionId>:<turnId>
```

## Install from source

```sh
git clone https://github.com/Pleidy/clef.git && cd clef
bash desktop/build.sh --standalone --install
```

Source builds need the Xcode Command Line Tools (`xcode-select --install`). Release archives are on the [Releases](https://github.com/Pleidy/clef/releases) page. Executables come from your
login-shell `PATH` or `CLEF_CODEX_BIN`, `CLEF_CLAUDE_BIN`, `CLEF_AGY_BIN` and so on; state lives in `~/.clef` (`CLEF_HOME`).
New executors are a single file in [`adapters/`](adapters/) exporting `descriptor`, `buildCommand` and `parseStreamLine`.
