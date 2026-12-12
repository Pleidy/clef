<div align="center">

# Clef

**One master session, many coding agents.**<br>
A local orchestrator, MCP server and macOS app that lets one AI session dispatch, watch and steer
**Codex, Claude Code, Antigravity, OpenCode, pi and dsh**, with zero-token waiting.

**English** · [简体中文](README.zh-CN.md)

[![Version](https://img.shields.io/badge/version-1.2.1-2563eb)](https://github.com/Pleidy/clef/releases)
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
| **Six executors, one interface** | Codex, Claude Code, Antigravity (`agy`), OpenCode, pi and dsh share one session model, permission levels and MCP tools. |
| **Resident chats** | Each chat keeps one CLI process on its native protocol, so you can steer mid-turn, approve in place and undo any turn. |
| **Delegate by asking** | Say *「让 opencode 写…」* or type `@opencode` in a chat; the work goes to a sub-session with your words unchanged. |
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

   In a Clef chat, plain requests such as *让 codex 修复登录测试* start a sub-session directly, and `@<cli>` does
   so without a main-chat turn.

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

In a chat you can:

- **Interact with a running turn:** queue or steer messages, stop and continue, and answer approval and question
  cards. A sub-session's approvals also appear in the main chat.
- **Review changes:** each turn's changes appear as a diff that can be undone.
- **See images and thinking:** images appear as thumbnails under the reply, and thinking collapses to one line
  with its duration.
- **Chat without a project** (无项目), then turn the chat into a project later.

## Executors and API providers

| Executor | Chat protocol | Fork | Takeover | Streaming | Notes |
| --- | --- | :---: | --- | --- | --- |
| Codex | app-server | ✓ | TUI | Blocks | Fast mode |
| Claude Code | stream-json | — | TUI | Tokens | Fast mode |
| Antigravity (`agy`) | ACP | — | Headless | Tokens | |
| OpenCode | ACP | ✓ | TUI | Blocks | |
| pi | RPC | ✓ | TUI | Tokens | |
| dsh · preview | ACP | — | Headless | Blocks | Node.js 24.9+ |

When a protocol is unavailable, Clef falls back to one process per turn.

If you already use CC Switch or another gateway, select the local executor. Clef reads the active Codex provider, Claude Code’s native settings and environment, or the Antigravity Enterprise Gateway. A configured gateway appears as **已配置中转**. The first model request verifies the connection.

Codex, Claude Code, Antigravity, and OpenCode offer separate official-account and environment checks. Pi and dsh use the environment. In environment mode the model menu lists models from the active configuration. When the CLI exposes no list, choose its default.

Claude’s environment mode detects the active route automatically. With a CC Switch build that provides local client grants, click **检测全部**. Clef verifies its own credential against the applied Desktop gateway. Once settings shows **本机客户端已获网关授权**, start a chat using one of the configured model aliases. The Desktop gateway maps the alias. If its upstream uses a route with a failover queue, that route retries the request using its own queue.

Stock CC Switch 4.0.50 predates local client grants. The v1.1.3 release includes a separate CC Switch Local Clients app. Both apps can stay installed. To use the compatible build, quit the stock app, run the existing local gateway with the compatible app, then click **检测全部** in Clef. With other gateways, Clef can still use Claude Code’s configured relay or an existing client credential for the active Desktop gateway.

Detection and chat use the same CLI search order. Clef checks the login shell and app launch paths, package manager directories, then supported macOS apps that bundle a CLI. For a custom installation, export an absolute path in your login shell using `CLEF_CODEX_BIN`, `CLEF_CLAUDE_BIN`, or `CLEF_AGY_BIN` and run detection again.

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
  effort, fast mode, permission level and guardrails (行为约束, added to a sub-session's first turn). Masters pick
  one with `model_profile`.
- **Fast mode** exists only for the official Codex and Claude Code, never for API providers.
- **Permission levels** for the sessions Clef starts:

  | Level | Runs without asking | Asks first |
  | --- | --- | --- |
  | **请求批准** (default) | Reads, edits and commands in the working folder | Edits outside it, any network use, risky actions |
  | **帮我批准** | Everything above, plus outside edits and network | Risky actions only |
  | **完全访问权限** | Everything | Nothing |

  Risky actions include `git reset --hard`, force pushes, `sudo`, recursive deletes outside the project, writes to
  credential or system paths and `curl … | sh`. They show a red card instead of being refused outright.
- **Delegation** works at every level. Sub-sessions use the level set for their executor, and asking for a higher one
  shows an allow/deny card. Read-only remains available as a one-off option for reviews (`read_only`).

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

`permission_mode` takes `ask`, `auto-review` or `full-access` and defaults to the executor's setting. Keep one
`run_id` per requirement so its dispatch, review, fixes and acceptance appear as one round. To register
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
