# Clef

<p>
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
</p>

A local MCP bridge, live collaboration monitor, and native macOS app for **Codex, Claude Code, Antigravity (`agy`), OpenCode, pi, and dsh**. Clef's bridge and monitor have no external npm dependencies; install your chosen CLIs separately.

## Quick start · 30 seconds

1. On an Apple Silicon Mac with macOS 13+, run:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/Pleidy/clef/main/scripts/install.sh | sh
   ```

2. Open `Clef.app` from Applications (or `~/Applications` when `/Applications` is not writable).
3. Enable an installed CLI from the new-session card or **Settings → Drivers**, then create a session. If none is installed, use the installation entries there.

Clef uses an existing Node.js ≥22.13. If none is available, the startup page offers **Download Node.js** and **Retry**; downloads require a click and use the latest compatible LTS. There are no automatic Node upgrades. Downloads support `NODEJS_ORG_MIRROR` / `NVM_NODEJS_ORG_MIRROR`; SHA-256 checksums always come from nodejs.org. Release packages support Apple Silicon only; Intel Macs are not currently supported (source builds are possible).

## Execution Drivers × Model Sources

Choose these two independently:

- **Execution mode**: a CLI for tools and project work, or direct API for text-only conversations.
- **Model source**: a CLI local account/configuration, or an API Key provider saved in Clef.

For example, Claude Code can execute a task using DeepSeek's Anthropic-compatible API; OpenCode or pi can execute the same task using DeepSeek's OpenAI Chat-compatible API. A provider's **driver CLI** (`defaultDriver`) selects a compatible CLI. The new-session picker lists each provider and enabled compatible driver as a separate choice; a local CLI source already identifies its driver.

### Supported Drivers

All six support new sessions, resume, Master orchestration, and the four Clef permission modes. Streaming below describes what Clef receives from the CLI.

| Driver | Fork | Master | Terminal takeover | Streaming | Permissions |
| --- | --- | --- | --- | --- | --- |
| Codex | Yes | Yes | TUI | Completed blocks | All four |
| Claude Code | No | Yes | TUI | Token deltas | All four |
| Antigravity (`agy`) | No | Yes | Headless CLI | Token deltas | All four |
| OpenCode | Yes | Yes | TUI | Completed blocks | All four |
| pi | Yes | Yes | TUI | Token deltas | All four |
| dsh · Developer Preview | No | Yes | Headless CLI | Completed blocks | All four |

Manage all six CLIs in **Settings → Drivers**. New installations start with every driver **off**. Turning one on checks installation and version; missing or incompatible CLIs stay off, while an unconfirmed login shows a notice. Rows have compact **Install / Update to vX** buttons, visible **Details**, and a **⋯** menu for re-detection and documentation. Details open in a drawer, including an optional **Executable path** that takes priority over environment variables and PATH. Installation and re-detection refresh the login-shell environment without a restart; detailed changes use **Save configuration**, while enable switches save immediately.

Installation and updates open a confirmation dialog showing the detected source, registered method, read-only command, write location, network/script notice and estimated time. Choose **Cancel**, **Copy command to install/update manually**, or **Continue**. npm, Homebrew and official-script methods run automatically using only commands registered in `core/cli-install.mjs`; the server accepts method IDs, never browser-supplied commands. Progress shows redacted live logs and cancellation, followed by automatic re-detection. Failures keep the reason and manual command; dismissing the dialog leaves an active task running, with **View progress** / **Installation records** available to reopen it. Cancelling stops the process group; files already written may remain. Homebrew targets use the registered formula/cask and tap; an unconfirmed latest version is shown as unknown.

Existing settings without any per-driver `enabled` fields migrate once: Codex, Claude Code and Antigravity remain enabled; OpenCode, pi and dsh retain the old experimental-switch intent. Existing model presets, permissions and API Key providers are preserved. Each driver now stores `settings.providers[id].enabled`; the old global switch is discarded.

There is no global default execution driver. Explicit `provider` wins; a continuation keeps its original CLI, and a new task with no driver uses the first enabled driver in registry order. CLI-driven API Key providers use only enabled compatible CLIs; direct API conversations need no CLI. With no candidate, Clef reports the existing enable-driver error; it never enables a driver or silently switches to Codex. Existing running sessions and managed resumes remain available when their driver is disabled. Old `defaultProvider` fields are ignored and disappear on the next settings save.

dsh requires **Node.js ≥24.9** for its CLI. **Allow dsh to upload session logs** defaults to **off**; Clef explicitly disables its session-log upload and session telemetry until you opt in. It is labeled Developer Preview without an extra confirmation dialog.

### Custom Providers & DeepSeek

In Settings, select **+ Add API Key provider** to open a blank form. To use DeepSeek through a CLI, enter the following example values:

- Protocol `anthropic`, Base URL `https://api.deepseek.com/anthropic`, driver CLI `claude`.
- Models `deepseek-v4-pro` / `deepseek-flash`.
- An empty API Key field: enter your own Key locally and save.

Alternatively, choose `openai-chat`, Base URL `https://api.deepseek.com`, and OpenCode or pi as the driver CLI after enabling the chosen driver. Clef normalizes the OpenAI endpoint path. Model availability depends on your API provider/account.

| Saved protocol | API | Compatible drivers |
| --- | --- | --- |
| `anthropic` | Anthropic Messages | Claude Code, OpenCode, pi, dsh |
| `openai-responses` | OpenAI Responses | Codex, OpenCode, pi, dsh |
| `openai-chat` | OpenAI Chat Completions | OpenCode, pi, dsh |

A CLI-driven custom provider stores its protocol and `defaultDriver` separately; the selected driver must be enabled and support that protocol. Legacy `openai` entries migrate automatically to `openai-responses`. An unspecified driver uses the first enabled compatible CLI; with none enabled, the provider can be saved with an empty driver and used after enabling a compatible CLI. API Keys stay in local settings and child environments, with environment references in generated CLI configuration. They are excluded from argv and redacted from worker logs.

## Permissions: Follow Your Configuration

New-session permissions start at **Auto** and can be changed independently of the model. **Standard / Worker** and **Deep Thinking** remain independent model/effort presets in the settings detail drawer and MCP; the new-session page uses the model catalog directly.

| Mode | Behavior |
| --- | --- |
| Read-only | Read tools/commands; no Clef orchestration MCP. |
| Accept-edits | Editing tools; Antigravity keeps its command allowlist plus the shared deny table. Other drivers retain their mappings. |
| Auto | Follow the driver sandbox; Claude/Antigravity/OpenCode/pi share an irreversible-command deny table. Normal `rm`/`rmdir`, shells, and build tools are allowed in Auto. |
| Turbo | Fully open execution: pi loads no guard, OpenCode allows all permissions including external directories/doom loops, dsh uses `danger-full-access`. |

Codex and Claude Code retain their native permission mappings. Antigravity Auto uses `accept-edits --sandbox` with open command permissions; Accept-edits keeps its command allowlist. Both use the shared deny table (`git reset --hard`, force push, `git clean -f`, `sudo`, `mkfs`, `dd`). dsh maps Auto/Accept-edits to `workspace-write` and Read-only to `read-only`, with no interactive approval in headless execution. Clef adds no default system sandbox, directory allowlist, or permission ceiling. A denied operation appears in session details with **Resume with Turbo**, which resumes that session using your explicit permission choice.

After 10 minutes without output, a live session shows an elapsed silence notice in the UI and `agent_wait` progress; it keeps running.

Command deny lists are guardrails against accidental operations, not a security boundary.

Each driver/custom provider also offers editable, optional first-turn Guardrails. `agent_review` inherits permissions, adds an analysis instruction, and defaults to another enabled driver when available; choose Read-only explicitly when that is the desired execution mode.

Codex and Claude Workers inherit user MCP servers and plugins. Read-only Workers explicitly disable Clef; writable Workers receive a Clef entry with Worker identity. Claude merges global/local MCP entries and project servers approved in user-side records into a session configuration, respecting project disable records; plugin-provided MCP behavior still depends on the CLI.

## Nested Dispatch & Workspace Coordination

Each Worker dispatched directly by a Master or user is the **root of its own dispatch tree**, at depth 1. Its descendants inherit that root. General settings default to nested dispatch **on**, a budget of **16 descendants per tree**, and maximum depth **3 counted from the Master**. The root itself consumes no budget.

- Descendants may dispatch distinct subtasks. Normalized prompt hashes reject an unchanged task forwarded from any ancestor, with guidance to work directly or split it differently.
- Workers may send replies/interrupts only to their own descendants. Results flow upward through completion and `agent_wait`; a finished turn cannot keep dispatching through a leftover MCP process.
- When the budget is exhausted, the tool returns a normal message asking the model to finish the remaining work itself. The relevant Worker node shows **Dispatched n/B**; **Add 8 slots** extends that subtree's budget.
- Interrupting a Worker cascades through its subtree; the UI confirms the number of affected child sessions.

The Master's own top-level dispatches **do not consume nested budget and are not subject to nested depth, repeated-prompt, or tree concurrency rules**. Existing `agent_batch` parallelism and workspace conflict behavior still apply. Stopping a Master does not introduce a new cascade to all its Workers.

A Worker and its descendants share the tree's workspace write lock, avoiding a parent-waits-for-child deadlock. Different top-level Workers, even under the same Master, follow `workspaceConflictPolicy`: FIFO queue by default, or independent Git worktrees when configured. Non-Git directories queue. Without a conflict a session edits the checkout directly and no worktree is created; writable `agent_batch` tasks (`isolation: auto`) get their own worktree only if another session is writing to the same checkout when they launch. Master, Read-only, and analysis turns retain their existing writer-slot behavior. Descendant parallelism uses the existing `maxParallel`; excess tasks queue.

Git worktrees live in `<repository>/.clef/worktrees/<name>` on `clef/<task-slug>-<short-id>` branches. Clef adds `.clef/` to the common Git directory's `info/exclude`, without changing `.gitignore`. An empty repository or detached HEAD prevents explicit worktree creation; automatic isolation queues with a reason. Sessions with an uncleaned worktree must be merged or discarded before deletion. A worktree starts from the source checkout's latest commit and preserves subdirectory mappings; uncommitted source changes stay in that checkout and produce a visible notice. Metadata records the source branch and commit. A root `.worktreeinclude` can list literal relative paths ignored by Git (such as `.env` or `node_modules`); Clef clones each item only on the same APFS volume, without overwriting existing files; ordinary copies preserve symbolic links. If cloning is unavailable, only items smaller than 10MB are copied; larger items are skipped with a notice. Worktree Workers receive `CLEF_WORKTREE_PATH` and `CLEF_REPO_PATH`. Descendants share their root Worker's worktree; top-level batch tasks get separate worktrees.

Session details and hub cards offer **Merge back to <baseBranch>** and **Discard worktree**, with confirmation showing commits and changed files. Merge commits pending worktree changes first, requires the source checkout to be on its recorded branch with no uncommitted changes in affected files, and uses `git merge --no-ff`. Conflicts abort the merge and report their files. A successful merge removes the worktree and branch. Confirmed discard removes both too, losing pending changes and unmerged commits. Continuing a session recreates its worktree from the latest base branch; an existing branch/path gets a suffix. Workers cannot commit inside the sandbox. When merging back to baseBranch, Clef automatically commits pending changes outside the sandbox as `clef: <title>` before merging. Choose Turbo explicitly when a Worker needs to commit itself.

## Hub, Split View & Settings

The **hub** displays one selected collaboration round. The current round is the most recently started active round, falling back to the latest round once none are active. Dispatches without an inherited ID use the master session and `run_title` to derive a stable round ID; explicit `run_id` remains preferred. Each child-session turn, including resumed turns in the same session, becomes a numbered step with the full CLI name, a short title, state, duration and tokens. A fixed Clef master card starts the flow; a distinct acceptance/completion card ends it. The thick main line uses the master CLI color, thin branches use each child CLI color, and rows alternate left-to-right/right-to-left with compact U turns. The current step stays highlighted when you inspect another step. Click a step for its summary, metrics, session/split actions, dependencies, queue, worktree and nested-dispatch records. Up to 14 steps remain visible; longer rounds fold additional records. Completion requires actual master completion evidence; missing legacy stages and usage stay unknown.

**History** beside **Split current round** replaces the canvas with the selected round; **Return to current round** restores the active round (or latest when none are active). Pending questions for that round show options and an Other input. Handled questions remain in their session, and the graph fills the available width when none are pending. The hub has no diff button or appended historical diagrams.

The sidebar uses consistent two-line session rows for master chains, active, waiting, historical, native and legacy sessions. Hover actions replace the metadata tail. The filter popup offers source, driver and status groups, with **Bridge / All drivers / All statuses** defaults and local filter memory.

The **new master session** page has one writing surface with an optional title, a shared folder menu and a bottom bar ordered **permission → driver → model → effort → send**. Model choices follow the selected local CLI, API provider+CLI combination, or direct API provider. Each model selection resets effort to that model's first catalog entry, including a raw empty value; models without effort options have no effort menu. Folder names and recent full paths share one menu with the desktop folder picker and manual path entry. Every session created here is a Master, including Read-only; read-only execution restrictions remain in force and saved orchestration-off preferences do not demote it.

After a successful creation, `clef.newSession.lastUsed` stores the local CLI/direct API choice, run mode, last CLI directory and per-choice models. It restores only available choices, otherwise using the first enabled driver or first catalog model. The current workspace/session directory takes precedence over the remembered directory. Prompts, keys, Turbo and effort are not saved. MCP never reads this browser memory. With every CLI off, a configured direct API provider can still start text conversations. With no available choice, the page keeps the draft and links to driver/provider settings.

**Split view** has up to four independent live panes. Its label shows exactly the open-pane count; opening zero panes displays an empty state. Use **Split current round** or add/replace panes explicitly. Layout, maximize, and close operations preserve the other panes' content and scroll position.

**Settings → General** contains workspace conflict policy and nested dispatch settings. **Settings → Drivers** manages per-driver enable switches, installation and updates, with presets, permissions, authentication and Guardrails in the detail drawer; **MCP integrations** installs Clef into the chosen CLI. Existing Claude proxy preferences and Codex/Claude passive quota readings remain available; Antigravity also supports active quota refresh.

## API Key providers: CLI or direct API

**Add provider** opens a blank form directly: name, Anthropic / OpenAI Responses / OpenAI Chat-compatible protocol, Base URL, API Key, model list (fetch explicitly or enter IDs), default model, supported reasoning effort, and execution mode. CLI mode lists only enabled compatible drivers; unavailable drivers have a reason and a settings link. Existing profiles without `runMode` remain CLI profiles and retain `defaultDriver` compatibility.

- **CLI driven** (`runMode: "cli"`): the selected CLI calls the model and supplies file/command tools under its existing permissions.
- **Direct API** (`runMode: "direct"`): Clef uses built-in Node `fetch` for text-only conversations, streamed replies, AbortController stop, multi-turn continuation, local persistence and returned token usage. There are no tools, files, shell commands, MCP or child dispatch. New-session choices say **Direct API · Chat only** and hide directory/permission controls. MCP dispatch tools reject direct API providers.

Execution mode is frozen when a session is created. Changing a saved provider affects new sessions; existing CLI/direct conversations keep their original mode. Direct sessions have no native CLI session ID. Keys remain in backend provider settings and are redacted from conversation events, streams, errors and logs. Missing usage fields display **unknown** instead of fabricated zeroes.

Model fetching and connection testing happen only after a click. A CLI connection test sends a minimal read-only request through the selected CLI; a direct test uses Clef's API transport. Both may consume a small amount of model usage. A previous test retains its tested URL/mode and is marked stale after edits; it is not evidence that the new draft works. All automated protocol tests use local fake HTTP services and fake CLIs.

## Requirements & Installation

- macOS 13+ for the desktop app; Apple Silicon release bundles, or build from source on Intel.
- Node.js 22.13+ for Clef (the app can download it when needed); dsh's CLI needs Node.js ≥24.9.
- At least one supported CLI installed. `CLEF_CODEX_BIN`, `CLEF_CLAUDE_BIN`, `CLEF_AGY_BIN`, `CLEF_OPENCODE_BIN`, `CLEF_PI_BIN`, and `CLEF_DSH_BIN` can select executables; new adapters also search PATH.

Download an available `Clef-vX.Y.Z-macos-arm64.zip` from [GitHub Releases](https://github.com/Pleidy/clef/releases), unzip, and move `Clef.app` to `/Applications/`. For ad-hoc signed releases, use **System Settings → Privacy & Security → Open Anyway** if needed. To build and install from source:

Source builds require Node.js ≥22.13 and Xcode Command Line Tools (`xcode-select --install`).

```bash
git clone https://github.com/Pleidy/clef.git
cd clef
bash desktop/build.sh --standalone --install
open -a /Applications/Clef.app
```

Run `bash desktop/build.sh --standalone` without `--install` to compile only. The build reads `package.json` for the app version. Runtime settings, credentials, indexes, and logs live under `~/.clef/` (or `CLEF_HOME`), separate from the checkout and app bundle; settings containing credentials use mode 0600.

For local development, `bash desktop/build.sh` builds an app linked to the checkout.

## MCP Tools & Daily Commands

| Tool | Purpose |
| --- | --- |
| `agent_start` | Start/resume a detached Worker; return session/turn IDs, monitor link, and wait command. |
| `agent_run` | Run a Worker turn synchronously and return its result. |
| `agent_reply` | Resume a session with a follow-up or confirmation decision. |
| `agent_review` | Deep-model analysis/review with inherited permissions. |
| `agent_batch` | Run parallel tasks, worktree isolation, and queued slots; can resume `tasks[].session_id`. |
| `agent_merge_worktree` | Preview commits/diff; merge into the recorded base branch after user confirmation and clean up. |
| `agent_discard_worktree` | Preview pending changes/unmerged commits; discard the worktree and branch after confirmation. |
| `agent_wait` | One blocking, zero-model-token wait for sessions/a batch; default 12h, maximum 24h. |
| `agent_view` | Inspect execution steps/results on demand. |
| `agent_list_sessions` | List managed sessions and status. |
| `agent_name_session` | Rename a session. |
| `agent_resolve_waiting` | Close a Worker's pending question the master already handled (optional `decision`/`note`). If the user already chose in Clef, the user's choice wins. |
| `agent_interrupt` | Interrupt a Worker and its subtree using each driver's signal. |
| `agent_check_update` | Check releases; `apply: true` explicitly requests installation/restart. |

Writable Workers receive Clef MCP; Read-only sessions do not. Headless Workers and the new drivers use blocking waits. Interactive Claude Masters keep background-bash waiting. When a client supplies an MCP progress token, `agent_wait` sends progress every 30 seconds. Workers run detached and survive an MCP restart. Antigravity's native long-wait timeout still needs a real CLI validation.

```bash
node monitor/launch.mjs --restart
node cli.mjs <start|reply|batch|interrupt|list|view>
```

The monitor uses `http://127.0.0.1:43917` by default; restart targets only its listening process. Use `model_tier: "deep" | "standard"` / `--model-tier` for presets. Legacy `plan/build` and `task_mode` remain readable; saved settings use `deep/standard`. `agent_wait` and `wait.mjs` accept `sessionId:turnId` for a specific turn. One user requirement uses one `run_id`: keep it unchanged for dispatch, review, revision, build, fixes, acceptance and `agent_reply`; pass a new ID only for a new requirement. When reusing a child session across requirements, explicitly supply the new ID. `agent_start`, `agent_reply`, `agent_batch` and `agent_run` share this rule. Omitting it keeps the existing inherited/inferred grouping.

The runner freezes the effective ID, stage, label/role and task intent into each `turn_start`. Rounds use `(masterSessionId, run_id)` and steps use `(sessionId, turnId)`, so resuming a session cannot move its earlier turns. Duration is wall-clock span; tokens sum the selected round's child turns. Existing records without snapshots retain historical grouping and display **Legacy record · Round inferred from history**; missing stages display **Not recorded**. No migration fabricates past steps.

## Adding a Driver

Add one `.mjs` file under `adapters/` that exports a `descriptor`, `buildCommand`, and `parseStreamLine`. The registry discovers files automatically and drives settings, UI, MCP enums, and supported hooks—no central provider list to edit. The descriptor declares identity, `order` (new drivers follow 30), optional `shortLabel`, color, defaults, protocols, capabilities, success rule, interrupt signal, and auth/model/integration hooks. See [OpenCode](adapters/opencode.mjs), [pi](adapters/pi.mjs), [dsh](adapters/dsh.mjs), and [the registry test](tests/registry-selftest.mjs). A driver without `order` sorts last; optional `experimental: true` adds an experimental label, with enable state managed per driver.

## Tests & Manual Model Validation

```bash
node tests/run-regressions.mjs
```

The runner discovers all selftests/smoke scripts and isolates HOME, Clef state, CLI configuration, and XDG directories. The suite includes 144 frozen legacy snapshots, 256 new-driver argv/config snapshots, protocol migration, nested dispatch, UI, and MCP progress. Regressions use fake CLIs; provider JSONL fixtures marked **synthetic, awaiting real replay** came from installed CLIs talking to a local synthetic API. They do not demonstrate real-model/account compatibility.

Browser smoke defaults to system Chrome. Optionally select a compatible Chrome/headless-shell binary and append a JSON array of arguments; no extra arguments are enabled by default:

```bash
CLEF_TEST_CHROME_BIN=/path/to/chrome-headless-shell \
CLEF_TEST_CHROME_ARGS='[]' \
node tests/run-regressions.mjs
```

Smoke screenshots and test logs stay in the printed temporary directories. For real-model validation, select the installed CLI and explicitly supply `CLEF_LIVE_API_KEY` through your local credential workflow (do not put a Key in argv, shell history, or the repository):

```bash
export CLEF_PI_BIN=/path/to/pi
node tests/fixtures/provider-live.mjs pi anthropic https://api.deepseek.com/anthropic deepseek-flash S1
node tests/fixtures/provider-live.mjs pi openai-chat https://api.deepseek.com deepseek-flash S3
```

Arguments are `<driver> <protocol> <baseUrl> <model> [scene]`. Replace `pi` with `opencode` or `dsh` and set the corresponding binEnv. The script creates a new HOME/XDG/state, never reads native account credentials, and redacts the explicit Key from output. S1 also checks resume/fork; S3 checks fully open file/tool execution; S4 / S4-read-only check refusal; S5 checks a deliberately invalid Key; S6 prints a CLI PID for SIGTERM; S8 exercises >60s waits with fake child Workers. Use a source/Key/model that supports Responses for `openai-responses`.

The remaining real-Key, native login/takeover, dsh upload network audit, OpenCode V2, and Antigravity long-wait checks are listed in the [implementation log](docs/impl-log.md#阶段-4p2-实测--p3-opencode--p4-pi--p5-dsh). The dsh upload evidence currently covers effective configuration and local native-route requests, not a real DeepSeek network audit.

## Updates & Releases

Check for updates from the sidebar version, Settings → Version Updates, the macOS menus, or `agent_check_update`. Available releases support checksum/signature verification and app replacement; source installs support the existing Git update path. Release automation lives in [scripts/release.sh](scripts/release.sh) and requires a separate maintainer action; editing the version or building locally does not publish a release.
