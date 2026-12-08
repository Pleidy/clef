#!/usr/bin/env node
/** Phase two contracts: temporary HOME, fake CLIs, no model requests. */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-phase-two-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, ".claude"),
  DSH_HOME: join(root, ".dsh"), CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", AGENT_BRIDGE_MASTER_SESSION: "", CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const port = createServer(); await new Promise((r) => port.listen(0, "127.0.0.1", r));
process.env.AGENT_BRIDGE_PORT = String(port.address().port); await new Promise((r) => port.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs");
const codex = await import("../adapters/codex.mjs"), claude = await import("../adapters/claude.mjs"), agy = await import("../adapters/antigravity.mjs");
const { PROVIDER_IDS } = await import("../adapters/index.mjs");
const { evaluateToolCall, matchesCommand } = await import("../core/policy.mjs");
const { createIntegrations } = await import("../core/integrations.mjs");
const { waitForTargets, waitProgressMessage } = await import("../core/wait.mjs");
const { viewSession } = await import("../core/view.mjs");
const { server, buildSingleDetail } = await import("../monitor/server.mjs");
await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const put = (file, text) => { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, text); };
const json = (file, value) => put(file, JSON.stringify(value));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn) => { const deadline = Date.now() + 20_000; while (Date.now() < deadline) { if (fn()) return; await sleep(25); } throw new Error("fake Worker timeout"); };
const running = [], clients = [];
const start = async (options) => { const result = await runner.startWorkerSession({ provider: "codex", cwd: root, prompt: "phase two fixture", taskIntent: "analysis", ...options }); assert(result.ok, result.error); running.push(result.sessionId); return result; };
const completed = (id) => until(() => store.readLiveState(id)?.status === "completed");

try {
  const project = join(root, "project"); mkdirSync(project);
  for (const text of ["", '[mcp_servers.clef]\ncommand="user"\n', '[mcp_servers]\nclef={command="user"}\n']) {
    put(join(root, ".codex/config.toml"), text);
    for (const permissionMode of ["read-only", "auto"]) {
      const command = codex.buildCommand({ cwd: project, prompt: "Codex config fixture", permissionMode });
      const session = randomUUID();
      const result = spawnSync(command.bin, command.args, { cwd: command.cwd, input: command.stdinText, encoding: "utf8", timeout: 10000,
        env: { ...process.env, ...command.env, AGENT_BRIDGE_SESSION: session } });
      assert.equal(result.status, 0, result.stderr);
      const args = readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").map(JSON.parse).find((row) => row.session === session).args;
      assert(args.includes('mcp_servers.agent-bridge.command="node"') && args.includes("mcp_servers.agent-bridge.enabled=false"));
      assert.equal(args.includes("mcp_servers.clef.enabled=false"), permissionMode === "read-only");
      if (permissionMode === "read-only") assert(args.includes('mcp_servers.clef.command="node"'));
    }
  }
  put(join(root, ".codex/config.toml"), '[mcp_servers.clef]\ncommand="user-command"\nargs=["user"]\n[mcp_servers.clef.env]\nAGENT_BRIDGE_ROLE="master"\nSTALE="value"\n[mcp_servers.other]\ncommand="keep"\n');
  console.log("PASS review 2 Codex: fixed transport plus disabled flags work for empty, section and inline configurations without TOML parsing");
  json(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), { mcpServers: { global: { command: "global" }, clef: { command: "user" } },
    projects: { [project]: { enabledMcpjsonServers: ["file", "overlap", "added"], mcpServers: { local: { command: "local" }, overlap: { command: "project" }, clef: { command: "bad" } } } } });
  json(join(project, ".mcp.json"), { mcpServers: { file: { command: "file" }, overlap: { command: "file-wins" }, clef: { command: "bad-file" } } });
  for (const permissionMode of ["read-only", "auto"]) {
    const command = codex.buildCommand({ cwd: project, prompt: "MCP fixture", permissionMode, allowMcp: ["clef"] });
    assert(!command.args.includes("plugins") && !command.args.some((arg) => arg.includes("other.enabled=false")));
    assert(command.args.includes("mcp_servers.agent-bridge.enabled=false"));
    assert.equal(command.args.includes("mcp_servers.clef.enabled=false"), permissionMode === "read-only");
    if (permissionMode === "auto") {
      assert(command.args.includes(`mcp_servers.clef.command=${JSON.stringify(process.execPath)}`));
      assert(command.args.some((arg) => arg.startsWith("mcp_servers.clef.args=[")));
      assert(command.args.includes('mcp_servers.clef.env={AGENT_BRIDGE_CALLER="codex",AGENT_BRIDGE_ROLE="worker"}'));
      assert(!command.args.some((arg) => arg.startsWith("mcp_servers.clef.env.")), "replace the complete static env table");
    }
    const cc = claude.buildCommand({ cwd: project, prompt: "MCP fixture", permissionMode });
    assert(cc.args.includes("--strict-mcp-config"));
    const config = JSON.parse(readFileSync(cc.args[cc.args.indexOf("--mcp-config") + 1], "utf8")).mcpServers;
    for (const key of ["global", "local", "file"]) assert(config[key]);
    assert.equal(config.overlap.command, "file-wins");
    assert.equal(Boolean(config.clef), permissionMode !== "read-only");
    if (config.clef) assert.deepEqual(config.clef.env, { AGENT_BRIDGE_CALLER: "claude", AGENT_BRIDGE_ROLE: "worker" });
  }
  const refreshed = claude.buildCommand({ cwd: project, prompt: "refresh", permissionMode: "auto" });
  json(join(project, ".mcp.json"), { mcpServers: { added: { command: "new" } } });
  claude.buildCommand({ cwd: project, prompt: "refresh", permissionMode: "auto" });
  assert(JSON.parse(readFileSync(refreshed.args[refreshed.args.indexOf("--mcp-config") + 1])).mcpServers.added);
  console.log("PASS P1 user MCP inheritance: Codex plugins/other servers preserved, full worker env table override; Claude global/project/file merge regenerated, readonly excludes clef");

  const user = JSON.parse(readFileSync(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), "utf8")), scope = user.projects[project];
  scope.enabledMcpjsonServers = [];
  const projectServers = Object.fromEntries(["approved", "denied", "unapproved", "shared-denied", "from-local", "overlap"].map((name) => [name, { command: name }]));
  json(join(project, ".mcp.json"), { mcpServers: projectServers }); json(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), user);
  const merged = () => JSON.parse(readFileSync(claude.mergedWorkerMcpFile(project, false), "utf8")).mcpServers;
  json(join(project, ".claude/settings.json"), { enableAllProjectMcpServers: true, enabledMcpjsonServers: ["unapproved"], disabledMcpjsonServers: ["shared-denied"] });
  let config = merged();
  assert(!config.approved && !config.unapproved); assert.equal(config.overlap.command, "project");
  assert(config.global && config.local);
  Object.assign(scope, { enabledMcpjsonServers: ["approved", "denied"], disabledMcpjsonServers: ["denied"], disabledMcpServers: ["global"] });
  json(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), user); config = merged();
  assert(config.approved && !config.denied && !config.unapproved && !config.global && config.local);
  scope.enableAllProjectMcpServers = true; json(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), user); config = merged();
  assert(config.unapproved && !config.denied);
  scope.enableAllProjectMcpServers = false; json(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), user);
  json(join(project, ".claude/settings.json"), { enableAllProjectMcpServers: true, disabledMcpjsonServers: ["shared-denied"] });
  config = merged(); assert(!config.unapproved && !config.denied && !config["shared-denied"]);
  json(join(project, ".claude/settings.local.json"), { enableAllProjectMcpServers: false, enabledMcpjsonServers: ["from-local"], disabledMcpServers: ["local"] });
  config = merged(); assert(config.approved && !config["from-local"] && !config.unapproved && !config.global && !config.local);
  assert(!config.denied && !config["shared-denied"] && !config.clef);
  console.log("PASS review 4 Claude approval: unapproved project servers excluded; explicit/all approvals honored; deny wins; repository settings only disable; user approvals and disabled global/local MCP respected");

  const command = agy.buildCommand({ cwd: root, prompt: "policy", permissionMode: "auto", capabilities: {} });
  const permissions = JSON.parse(command.args[command.args.indexOf("--settings") + 1]).permissions;
  for (const command of ["git reset --hard", "git push --force", "git push -f"]) {
    assert(permissions.deny.includes(`command(${command})`) && permissions.deny.includes(`command(${command} *)`));
    assert(!evaluateToolCall("auto", "bash", { command }).allowed);
  }
  const edits = agy.buildCommand({ cwd: root, prompt: "policy", permissionMode: "accept-edits", capabilities: {} });
  const editRules = JSON.parse(edits.args[edits.args.indexOf("--settings") + 1]).permissions;
  assert(!editRules.allow.includes("command(*)")); assert(editRules.allow.includes("command(npm *)"));
  assert.deepEqual(editRules.deny, permissions.deny);
  for (const shell of ["rm tmp.txt", "rmdir empty", "bash build.sh", "sh build.sh", "sed -i x file", "awk '{print}' file", "swift build", "git merge topic"]) {
    assert(evaluateToolCall("auto", "bash", { command: shell }).allowed, shell);
    assert(permissions.allow.includes("command(*)") && !permissions.deny.some((rule) => matchesCommand(rule.slice(8, -1), shell)), shell);
  }
  for (const shell of ["git push --force origin main", "git push -f origin main", "git reset --hard HEAD", "git clean -fd", "sudo command", "mkfs disk", "dd if=x of=y"]) assert(!evaluateToolCall("auto", "bash", { command: shell }).allowed, shell);
  console.log("PASS P10 shared denials: ordinary rm/rmdir, shells and build tools allowed; irreversible commands remain denied; agy uses deny rather than a command allowlist");

  const dotfiles = join(root, "dotfiles"); mkdirSync(dotfiles);
  const linked = [[join(root, ".claude/settings.json"), join(dotfiles, "claude.json"), '{"env":{"KEEP":"yes"}}'],
    [join(root, ".codex/config.toml"), join(dotfiles, "codex.toml"), '[mcp_servers.clef]\ncommand="node"\nargs=["fixture"]\n'],
    [join(root, ".dsh/cordis.patch.yml"), join(dotfiles, "dsh.yml"), '# keep user yaml\n']];
  for (const [file, target, text] of linked) { if (existsSync(file)) unlinkSync(file); put(target, text); mkdirSync(join(file, ".."), { recursive: true }); symlinkSync(target, file); }
  const integration = createIntegrations({ home: root, commandRunner: async () => ({ stdout: "1.5.25" }) });
  for (const driver of ["claude", "codex", "dsh"]) await integration.toggle(driver, true);
  for (const [file, target] of linked) { assert(lstatSync(file).isSymbolicLink()); assert.equal(readFileSync(file, "utf8"), readFileSync(target, "utf8")); }
  assert.equal(JSON.parse(readFileSync(linked[0][1])).env.KEEP, "yes");
  assert(readFileSync(linked[1][1], "utf8").includes("tool_timeout_sec = 43200"));
  assert(readFileSync(linked[2][1], "utf8").includes("# keep user yaml"));
  console.log("PASS O11 symlinks: integration JSON, Codex TOML and dsh YAML update their real targets and retain user content and links");

  const sid = randomUUID(), native = randomUUID(), keepNative = randomUUID();
  const rollout = join(codex.BRIDGE_CODEX_HOME, "sessions/2026/12/09", `rollout-2026-${native}.jsonl`);
  const archived = join(codex.BRIDGE_CODEX_HOME, "archived_sessions", `rollout-2026-${native}.jsonl`);
  const other = join(codex.BRIDGE_CODEX_HOME, "sessions", `rollout-2026-${keepNative}.jsonl`);
  const userRollout = join(root, ".codex/sessions", `rollout-2026-${native}.jsonl`);
  for (const file of [rollout, archived, other, userRollout]) put(file, "fixture\n");
  store.upsertSessionMeta(sid, { provider: "codex", nativeSessionId: native, status: "completed" });
  assert(store.deleteBridgeSession(sid)); assert(!existsSync(rollout) && !existsSync(archived)); assert(existsSync(other) && existsSync(userRollout));
  console.log("PASS O6 deletion: matching isolated active/archived rollouts removed; another native ID and user CODEX_HOME preserved");

  const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    const id = randomUUID(), file = join(process.env.CLEF_FIXTURE_DIR, `${unrelated.pid}.process.json`), originalNow = Date.now;
    let now = originalNow(); Date.now = () => now;
    try {
      assert(store.isPidAlive(unrelated.pid)); assert(!store.isWorkerAlive(unrelated.pid, id));
      json(file, { pid: unrelated.pid, ppid: process.pid, pgid: unrelated.pid, command: `node /fixture path/core/worker-exec.mjs /tmp/agent-bridge-job-${id}-fixture.json` });
      assert(!store.isWorkerAlive(unrelated.pid, id), "negative result cached");
      now += 5001; assert(store.isWorkerAlive(unrelated.pid, id));
      assert(!store.isWorkerAlive(unrelated.pid, randomUUID()), "session identity also checked");
      now += 5001; assert(store.isWorkerAlive(unrelated.pid, id));
      json(file, { pid: unrelated.pid, ppid: process.pid, pgid: unrelated.pid, command: "node unrelated.mjs" });
      assert(store.isWorkerAlive(unrelated.pid, id), "positive result cached");
      now += 5001; assert(!store.isWorkerAlive(unrelated.pid, id));
    } finally { Date.now = originalNow; }
    store.upsertSessionMeta(id, { provider: "claude", status: "running" });
    json(store.livePath(id), { sessionId: id, provider: "claude", status: "running", pid: unrelated.pid, updatedAtMs: Date.now() - 10_000 });
    assert(!store.isTurnActive(store.readLiveState(id), store.getSessionMeta(id)).active);
    assert.equal(runner.listSessions().find((s) => s.sessionId === id).status, "failed");
    assert.equal((await viewSession(id)).status, "failed");
    assert.equal((await waitForTargets({ ids: [id], timeoutSec: 1 })).entries[0].state, "failed");
    assert.equal((await buildSingleDetail(id)).session.status, "failed");
  } finally { unrelated.kill(); }
  console.log("PASS P7 PID reuse: kill(0) alone insufficient; worker/session command checked, results cached for five seconds; store/list/view/wait/monitor agree");

  const silentId = randomUUID(), stale = { sessionId: silentId, runMode: "direct", status: "running", updatedAtMs: Date.now() - 11 * 60_000 };
  json(store.livePath(silentId), stale);
  assert.equal(store.workerSilenceNotice(stale), "已 11 分钟无输出");
  assert.equal(store.workerSilenceNotice({ ...stale, updatedAtMs: Date.now() - 9 * 60_000 }), "");
  assert(waitProgressMessage([silentId]).includes("已 11 分钟无输出"));
  json(store.batchPath("silent-batch"), { tasks: [{ sessionId: silentId }] });
  assert(waitProgressMessage([], "silent-batch").includes("已 11 分钟无输出"));
  const waiting = await waitForTargets({ ids: [silentId], timeoutSec: 1, pollMsFast: 20 });
  assert(waiting.timedOut && waiting.text.includes("已 11 分钟无输出")); assert.equal(store.readLiveState(silentId).status, "running");
  console.log("PASS O8 silence: fixed ten-minute threshold, session/batch progress and wait summary; stalled direct stream stays running");

  const client = mcpClient({ AGENT_BRIDGE_CALLER: "codex" }); clients.push(client);
  const initialized = await client.request("initialize"); assert(initialized.instructions.includes("高风险") && initialized.instructions.includes("轮询"));
  const review = await client.call("agent_review", { cwd: root, prompt: "cross-driver review", background: true });
  assert(!review.isError, toolText(review)); const reviewId = toolText(review).match(/^session_id: (\S+)/m)[1]; running.push(reviewId);
  assert.equal(store.getSessionMeta(reviewId).provider, "claude"); await completed(reviewId);
  store.writeSettings({ providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: id === "codex" }])) });
  const single = await client.call("agent_review", { cwd: root, prompt: "single-driver review", background: true });
  assert(!single.isError, toolText(single)); const singleId = toolText(single).match(/^session_id: (\S+)/m)[1]; running.push(singleId);
  assert.equal(store.getSessionMeta(singleId).provider, "codex"); await completed(singleId);
  console.log("PASS P5 review selection: defaults to another enabled driver, falls back when only one driver is enabled");

  store.writeSettings({ providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: true }])) });
  const list = await client.request("tools/list"); const chars = JSON.stringify(list).length;
  assert.equal(list.tools.length, 14); assert(chars < 10000, String(chars));
  for (const name of ["agent_start", "agent_wait"]) assert(list.tools.find((t) => t.name === name).description.includes("高风险") && list.tools.find((t) => t.name === name).description.includes("轮询"));
  for (const tool of list.tools) if (tool.inputSchema.properties.run_id) assert(tool.inputSchema.properties.run_id.description.includes("派发、审查、续接"));
  assert(!JSON.stringify(list).includes("allow_mcp"));
  for (const tool of list.tools) for (const field of ["read_only", "permission_mode"]) {
    if (tool.inputSchema.properties[field]) assert(tool.inputSchema.properties[field].description.includes("用户明确要求"));
  }
  console.log(`PASS O5 tools/list: ${chars} characters (all six drivers); all 14 tools retained, instructions carry shared rules`);

  assert(readFileSync(join(store.APP_ROOT, ".gitignore"), "utf8").split("\n").includes("docs/design/"));
  for (const file of ["README.md", "README.zh-CN.md"]) {
    const text = readFileSync(join(store.APP_ROOT, file), "utf8");
    assert(!/\d+(?:\.\d+)?px/.test(text) && !text.includes("docs/design/") && !text.includes("allow_mcp"));
  }

  console.log("PASS O1/O3 docs: design artifacts ignored; bilingual READMEs omit pixel specifications and removed links/options");

  const a = await start({ masterSessionId: "master-a", runTitle: "同一需求" }); await completed(a.sessionId);
  const b = await start({ masterSessionId: "master-a", runTitle: "同一需求" }); await completed(b.sessionId);
  const c = await start({ masterSessionId: "master-b", runTitle: "同一需求" }); await completed(c.sessionId);
  const d = await start({ masterSessionId: "master-a", runTitle: "另一需求" }); await completed(d.sessionId);
  const id = store.getSessionMeta(a.sessionId).runId;
  assert.match(id, /^t-[0-9a-f]{10}$/); assert.equal(store.getSessionMeta(b.sessionId).runId, id);
  assert.notEqual(store.getSessionMeta(c.sessionId).runId, id); assert.notEqual(store.getSessionMeta(d.sessionId).runId, id);
  const resumed = await start({ sessionId: a.sessionId, runTitle: "续接标题" }); await completed(resumed.sessionId); assert.equal(store.getSessionMeta(a.sessionId).runId, id);
  const explicit = await start({ sessionId: a.sessionId, runId: "explicit", runTitle: "同一需求" }); await completed(explicit.sessionId); assert.equal(store.getSessionMeta(a.sessionId).runId, "explicit");
  console.log("PASS round IDs: same master/title groups dispatches; different master/title splits; inherited and explicit IDs retain precedence");
} finally {
  for (const client of clients) client.close();
  for (const id of running) if (["starting", "running", "interrupting", "queued"].includes(store.readLiveState(id)?.status)) runner.interruptSession(id);
  server.closeAllConnections(); await new Promise((r) => server.close(r));
}
