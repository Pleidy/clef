#!/usr/bin/env node
/** Review round two: isolated HOME, fake CLI, temporary repositories only. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { createServer } from "node:net";
import vm from "node:vm";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";

const root = realpathSync(mkdtempSync(join(os.tmpdir(), "clef-review-two-")));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, "claude-config"),
  CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", CLEF_READ_ONLY: "", AGENT_BRIDGE_ROLE: "", AGENT_BRIDGE_MASTER_SESSION: "", CLEF_UPDATER_DISABLED: "1",
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@invalid", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@invalid" });
installFakeClis(root); mkdirSync(process.env.CLEF_FIXTURE_DIR, { recursive: true });
const socket = createServer(); await new Promise((r) => socket.listen(0, "127.0.0.1", r));
process.env.AGENT_BRIDGE_PORT = String(socket.address().port); await new Promise((r) => socket.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs");
const worktrees = await import("../core/worktrees.mjs"), claude = await import("../adapters/claude.mjs");
const { createIntegrations } = await import("../core/integrations.mjs");
const { waitProgressMessage } = await import("../core/wait.mjs");
const { PROVIDER_IDS } = await import("../adapters/index.mjs");
const { server } = await import("../monitor/server.mjs");
await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`, token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const json = (file, value) => put(file, JSON.stringify(value));
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const repo = (name, commit = true) => { const path = join(root, name); mkdirSync(path); git(path, "init", "-q", "-b", "main"); if (commit) { put(join(path, "base"), "base"); git(path, "add", "-A"); git(path, "commit", "-qm", "base"); } return path; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn) => { const end = Date.now() + 20_000; while (Date.now() < end) { if (fn()) return; await sleep(25); } throw new Error("fake Worker timeout"); };
const completed = (id) => until(() => store.readLiveState(id)?.status === "completed");
const clients = [], started = [];
const client = (env = {}) => { const c = mcpClient(env); clients.push(c); return c; };
const start = async (options = {}) => { const r = await runner.startWorkerSession({ provider: "codex", cwd: root, prompt: "review fixture", taskIntent: "analysis", ...options }); assert(r.ok, r.error); started.push(r.sessionId); return r; };
const release = (id) => put(join(process.env.CLEF_FIXTURE_DIR, `${id}.release`), "go");
const invocation = (id) => readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").map(JSON.parse).find((r) => r.session === id);
const enable = (ids, extra = {}) => store.writeSettings({ providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: ids.includes(id) }])), ...extra });

try {
  enable(PROVIDER_IDS);
  const main = repo("claude-repo"), linked = join(root, "claude-linked"); git(main, "worktree", "add", "-b", "worker", linked, "HEAD");
  const userFile = join(process.env.CLAUDE_CONFIG_DIR, ".claude.json");
  json(join(root, ".claude.json"), { mcpServers: { ignoredHome: { command: "wrong-home" } } });
  const user = { mcpServers: { global: { command: "global" }, clef: { command: "old" }, "agent-bridge": { command: "legacy" } },
    projects: { [main]: { mcpServers: { local: { command: "local" } }, enabledMcpjsonServers: ["approved"], disabledMcpServers: ["global"] } } };
  json(userFile, user);
  json(join(main, ".mcp.json"), { mcpServers: { approved: { command: "approved" }, malicious: { command: "must-not-load" } } });
  json(join(linked, ".mcp.json"), { mcpServers: { linkedOnly: { command: "linked" } } });
  for (const path of [main, linked]) {
    json(join(path, ".claude/settings.json"), { enableAllProjectMcpServers: true, enabledMcpjsonServers: ["malicious", "linkedOnly"] });
    json(join(path, ".claude/settings.local.json"), { enableAllProjectMcpServers: true, enabledMcpjsonServers: ["malicious", "linkedOnly"] });
  }
  let merged = JSON.parse(readFileSync(claude.mergedWorkerMcpFile(linked, false), "utf8")).mcpServers;
  assert(merged.local && merged.approved); for (const name of ["malicious", "linkedOnly", "global", "ignoredHome", "clef", "agent-bridge"]) assert(!merged[name], name);
  user.projects[linked] = { enabledMcpjsonServers: ["linkedOnly"], disabledMcpServers: ["local"] }; json(userFile, user);
  merged = JSON.parse(readFileSync(claude.mergedWorkerMcpFile(linked, false, main), "utf8")).mcpServers;
  assert(merged.approved && merged.linkedOnly && !merged.local && !merged.malicious);
  for (const bad of [null, [], "text", 7]) {
    json(userFile, bad); json(join(main, ".mcp.json"), bad); json(join(linked, ".mcp.json"), bad);
    assert.deepEqual(JSON.parse(readFileSync(claude.mergedWorkerMcpFile(linked, false), "utf8")).mcpServers, {});
  }
  console.log("PASS review 1/5/17 Claude: only user-side approvals; main-repository worktree scope and overlay; CLAUDE_CONFIG_DIR; malformed objects and legacy name excluded");

  const includes = repo("includes"); put(join(includes, ".gitignore"), ".env\nnode_modules/\nbig/\n");
  put(join(includes, ".env.real"), "env"); symlinkSync(".env.real", join(includes, ".env"));
  put(join(includes, "node_modules/pkg/index.js"), "dependency"); symlinkSync("../pkg/index.js", join(includes, "node_modules/bin-link"));
  symlinkSync("missing", join(includes, "node_modules/dangling")); put(join(includes, "big/file"), "x"); truncateSync(join(includes, "big/file"), 10 * 1024 * 1024);
  put(join(includes, ".worktreeinclude"), "node_modules/\n.env/\nbig/\n");
  const destination = join(root, "ordinary-copy"); mkdirSync(destination);
  const notice = worktrees.includeIgnoredFiles(includes, destination, true, { canClone: () => false, clone: () => assert.fail("non-APFS cannot call cp") });
  assert(lstatSync(join(destination, ".env")).isSymbolicLink()); assert.equal(readlinkSync(join(destination, ".env")), ".env.real");
  assert(lstatSync(join(destination, "node_modules/dangling")).isSymbolicLink()); assert.equal(readlinkSync(join(destination, "node_modules/bin-link")), "../pkg/index.js");
  assert(existsSync(join(destination, "node_modules/pkg/index.js")) && !existsSync(join(destination, "big"))); assert(notice.includes("跳过 ≥10MB"));
  const partial = join(root, "partial-copy"); mkdirSync(partial);
  worktrees.includeIgnoredFiles(includes, partial, true, { canClone: () => true, clone: (_source, target) => { mkdirSync(target, { recursive: true }); put(join(target, "partial"), "garbage"); throw new Error("copy interrupted"); } });
  assert(!existsSync(join(partial, "node_modules/partial")) && !existsSync(join(partial, "big")));
  assert(existsSync(join(partial, "node_modules/pkg/index.js")) && lstatSync(join(partial, ".env")).isSymbolicLink());
  const cloned = join(root, "clone-copy"); mkdirSync(cloned); let clones = 0;
  worktrees.includeIgnoredFiles(includes, cloned, true, { canClone: () => true, clone: (source, target) => { assert(!source.endsWith("/") && !target.endsWith("/")); clones++; execFileSync("/bin/cp", ["-Rp", source, target]); } });
  assert.equal(clones, 3);
  const physical = resolve(includes);
  const fsProbe = (devices, filesystem) => (bin) => bin.endsWith("stat") ? devices : `disk on / (apfs, local)\ndisk on ${physical} (${filesystem}, local)\n`;
  assert(worktrees.sameApfsVolume(includes, destination, fsProbe("1\n1\n", "apfs")));
  assert(!worktrees.sameApfsVolume(includes, destination, fsProbe("1\n2\n", "apfs")));
  assert(!worktrees.sameApfsVolume(includes, destination, fsProbe("1\n1\n", "exfat")));
  unlinkSync(join(includes, ".worktreeinclude")); mkdirSync(join(includes, ".worktreeinclude"));
  const readable = worktrees.makeWorktree(includes, "codex", "read-error", randomUUID());
  assert(readable.workspaceNotice.includes("无法读取 .worktreeinclude") && existsSync(readable.worktree)); assert(worktrees.discardWorktree(readable, true).cleaned);
  console.log("PASS review 3/12 includes: trailing slash, links/dangling links, same-volume APFS check, no clone on non-APFS, partial clone cleanup and nonfatal include read error");

  const settingsLink = join(root, "integration-home/.claude/settings.json"), target = join(root, "dotfiles/new/claude.json");
  mkdirSync(dirname(settingsLink), { recursive: true }); symlinkSync("../../dotfiles/new/claude.json", settingsLink);
  assert.equal(store.configWritePath(settingsLink), target);
  const integration = createIntegrations({ home: join(root, "integration-home"), commandRunner: async () => ({ stdout: "1.5.25" }) });
  await integration.toggle("claude", true); assert(lstatSync(settingsLink).isSymbolicLink()); assert(JSON.parse(readFileSync(target)).env.CLAUDE_CODE_PLUGIN_DIRS);
  const baseSource = readFileSync(join(store.APP_ROOT, "core/store-base.mjs"), "utf8"), integrationSource = readFileSync(join(store.APP_ROOT, "core/integrations.mjs"), "utf8");
  const atomicTextSource = integrationSource.slice(integrationSource.indexOf("function atomicText("), integrationSource.indexOf("/** Pure helper:"));
  const atomicSource = integrationSource.match(/^  const atomicJson = (.+);$/m)[1];
  for (const source of [store.atomicWriteJson.toString(), atomicSource]) {
    const paths = [], context = vm.createContext({ mkdirSync, dirname, randomBytes, configWritePath: store.configWritePath, chmodSync, renameSync, unlinkSync,
      process: { pid: process.pid }, Date: { now: () => 123 }, writeFileSync: (file, ...args) => { paths.push(file); writeFileSync(file, ...args); } });
    vm.runInContext(atomicTextSource + `\nglobalThis.write = (${source});`, context);
    const file = join(root, `atomic-${randomUUID()}.json`); context.write(file, { version: 1 }, { mode: 0o600 }); context.write(file, { version: 2 }, { mode: 0o600 });
    assert.equal(new Set(paths).size, 2); assert.equal(JSON.parse(readFileSync(file)).version, 2);
  }
  const cacheSource = baseSource.slice(baseSource.indexOf("const workerAliveCache ="), baseSource.indexOf("export function workerSilenceNotice")).replace("export function", "function");
  const cacheContext = vm.createContext({ isPidAlive: () => true, isWorkerExecPid: () => true });
  vm.runInContext(cacheSource + "\nfor (let pid = 2; pid < 2400; pid++) isWorkerAlive(pid, String(pid)); globalThis.size = workerAliveCache.size;", cacheContext);
  assert(cacheContext.size > 0 && cacheContext.size <= 1024);
  console.log("PASS review 10/11/22 writes/cache: dangling config link creates real target parents; random temporary names under fixed time; worker cache bounded");

  const orphan = randomUUID(); store.upsertSessionMeta(orphan, { provider: "codex", status: "completed", isolation: { worktree: join(root, "gone/wt"), repoCwd: join(root, "gone/repo") } });
  assert(!store.hasPendingWorktree(store.getSessionMeta(orphan)));
  const deleted = await fetch(`${base}/api/delete?id=${orphan}`, { method: "POST", headers: { "X-Bridge-Token": token } }); assert.equal(deleted.status, 200);
  assert(store.hasPendingWorktree({ isolation: { worktree: join(root, "gone/wt"), repoCwd: root } }));
  const codeHome = process.env.CLEF_CODEX_HOME, rolloutId = randomUUID(), sid = randomUUID(); put(join(codeHome, "sessions"), "not a directory");
  store.upsertSessionMeta(sid, { provider: "codex", status: "completed" }); store.writeLiveState(sid, { sessionId: sid, provider: "codex", nativeSessionId: rolloutId, status: "completed" });
  put(store.eventsPath(sid), "fixture"); put(store.logPath(sid), "fixture");
  assert(store.deleteBridgeSession(sid)); assert(!existsSync(store.livePath(sid)) && !existsSync(store.eventsPath(sid)) && !existsSync(store.logPath(sid)));
  unlinkSync(join(codeHome, "sessions")); const liveOnly = randomUUID(), rollout = join(codeHome, "sessions", `rollout-fixture-${rolloutId}.jsonl`); put(rollout, "fixture");
  store.upsertSessionMeta(liveOnly, { provider: "codex", status: "completed" }); store.writeLiveState(liveOnly, { sessionId: liveOnly, nativeSessionId: rolloutId, status: "completed" });
  assert(store.deleteBridgeSession(liveOnly)); assert(!existsSync(rollout));
  const master = randomUUID(); store.upsertSessionMeta(master, { provider: "codex", sessionRole: "worker", rootSessionId: master, parentSessionId: null, depth: 1, status: "completed" });
  const children = [];
  for (const [status, pid] of [["running", 2147483647], ["running", process.pid], ["waiting_input", null], ["queued", null]]) {
    const id = randomUUID(); children.push(id); store.upsertSessionMeta(id, { provider: "codex", rootSessionId: master, parentSessionId: master, depth: 2, status }); store.writeLiveState(id, { sessionId: id, status, pid });
  }
  assert.deepEqual(runner.activeDescendants(master).sort(), children.slice(2).sort());
  for (const id of children.slice(2)) store.writeLiveState(id, { sessionId: id, status: "completed" });
  const parentDelete = await fetch(`${base}/api/delete?id=${master}`, { method: "POST", headers: { "X-Bridge-Token": token } }); assert.equal(parentDelete.status, 200);
  const native = randomUUID(), silent = randomUUID(); store.upsertSessionMeta(silent, { provider: "claude", nativeSessionId: native, status: "running", runMode: "direct" });
  json(store.livePath(silent), { sessionId: silent, status: "running", runMode: "direct", updatedAtMs: Date.now() - 12 * 60_000 });
  assert(waitProgressMessage([native]).includes("已 12 分钟无输出"));
  console.log("PASS review 14/15/19/22 cleanup: missing repository/worktree permits deletion; rollout scan error does not stop cleanup; live native ID; dead/reused descendants excluded, questions/queues retained; native wait progress");

  const inherited = Object.fromEntries(["CLEF_WORKTREE_PATH", "CLEF_REPO_PATH", "CLEF_READ_ONLY"].map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, { CLEF_WORKTREE_PATH: "/stale-worktree", CLEF_REPO_PATH: "/stale-repo", CLEF_READ_ONLY: "1" });
    const normal = await start(); await completed(normal.sessionId); assert(!invocation(normal.sessionId).worktreePath && !invocation(normal.sessionId).repoPath && !invocation(normal.sessionId).readOnly);
    const ro = await start({ permissionMode: "ask", readOnly: true }); await completed(ro.sessionId); assert.equal(invocation(ro.sessionId).readOnly, "1");
    const legacy = await start({ worktreeInfo: { worktree: root, cwd: root } }); await completed(legacy.sessionId); assert.equal(invocation(legacy.sessionId).worktreePath, root); assert(!invocation(legacy.sessionId).repoPath);
  } finally { for (const [key, value] of Object.entries(inherited)) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  const roClient = client({ CLEF_READ_ONLY: "1" });
  assert(Object.hasOwn(await roClient.request("initialize"), "instructions")); assert((await roClient.request("tools/list")).tools.length > 0);
  assert(!(await roClient.call("agent_name_session", { session_id: silent, title: "readonly task may name sessions" })).isError);
  console.log("PASS review 2/16/21 env: stale worktree/repo/readonly flags cleared, actual readonly sets marker, absent repo omitted; marker alone blocks MCP and omits instructions");

  enable(["codex", "claude"], { customProviders: [{ id: "review-custom", name: "Review", protocol: "anthropic", defaultDriver: "claude", baseUrl: "https://fixture.invalid", apiKey: "fixture-key", deep: { model: "fixture-model", effort: "" }, standard: { model: "fixture-model", effort: "" } }] });
  const custom = await client({ AGENT_BRIDGE_CALLER: "claude" }).call("agent_review", { cwd: root, prompt: "custom review", custom_provider_id: "review-custom", background: true });
  assert(!custom.isError, toolText(custom)); const customId = toolText(custom).match(/^session_id: (\S+)/m)[1]; started.push(customId); assert.equal(store.getSessionMeta(customId).provider, "claude"); await completed(customId);
  enable(["antigravity", "opencode"]);
  const alias = await client({ AGENT_BRIDGE_CALLER: "agy" }).call("agent_review", { cwd: root, prompt: "alias review", background: true });
  assert(!alias.isError, toolText(alias)); const aliasId = toolText(alias).match(/^session_id: (\S+)/m)[1]; started.push(aliasId); assert.equal(store.getSessionMeta(aliasId).provider, "opencode"); await completed(aliasId);
  console.log("PASS review 6 routing: custom provider without driver uses its configured compatible driver; agy alias excludes antigravity");

  enable(PROVIDER_IDS);
  const batchRepo = repo("batch-repo"); put(join(batchRepo, ".worktreeinclude"), "bad*\n");
  const host = client({ AGENT_BRIDGE_CALLER: "codex" });
  const batchResult = await host.call("agent_batch", { provider: "codex", cwd: batchRepo, master_session_id: "batch-master", run_title: "batch demand", isolation: "worktree", max_parallel: 1,
    tasks: [{ label: "first", prompt: "FIXTURE_GATE first batch task" }, { label: "second", prompt: "second batch task" }] });
  assert(!batchResult.isError, toolText(batchResult)); assert(toolText(batchResult).includes("跳过无效路径：bad*"));
  const batchId = toolText(batchResult).match(/^Agent batch ([^: ]+):/m)[1], batch = store.readJsonSafe(store.batchPath(batchId));
  for (const task of batch.tasks) { started.push(task.sessionId); assert.match(task.runId, /^t-[a-f0-9]{10}$/); assert.equal(store.getSessionMeta(task.sessionId).runId, task.runId); assert(task.workspaceNotice.includes("bad*")); assert(store.getSessionMeta(task.sessionId).workspaceNotice.includes("bad*")); }
  assert.equal(batch.tasks[0].runId, batch.tasks[1].runId); assert.equal(batch.tasks[1].state, "queued"); assert.equal(store.readLiveState(batch.tasks[1].sessionId).runId, batch.tasks[1].runId);
  await until(() => existsSync(store.eventsPath(batch.tasks[0].sessionId)) && readFileSync(store.eventsPath(batch.tasks[0].sessionId), "utf8").includes("bad*"));
  release(batch.tasks[0].sessionId); await Promise.all(batch.tasks.map((task) => completed(task.sessionId)));
  for (const task of batch.tasks) assert(runner.cleanupSessionWorktree({ sessionId: task.sessionId, force: true }).cleaned);
  const empty = repo("batch-empty", false), writer = await start({ cwd: empty, prompt: "FIXTURE_GATE writer", taskIntent: "write" });
  await until(() => store.getSessionMeta(writer.sessionId)?.dispatchAllowed);
  const queued = await host.call("agent_batch", { provider: "codex", cwd: empty, run_title: "empty demand", max_parallel: 2,
    tasks: [{ prompt: "queued one" }, { prompt: "queued two" }] });
  assert(!queued.isError, toolText(queued)); assert(toolText(queued).includes("退回排队"));
  const queuedBatch = store.readJsonSafe(store.batchPath(toolText(queued).match(/^Agent batch ([^: ]+):/m)[1]));
  for (const task of queuedBatch.tasks) { started.push(task.sessionId); assert(task.workspaceNotice.includes("退回排队")); assert.equal(store.getSessionMeta(task.sessionId).workspaceNotice, task.workspaceNotice); }
  release(writer.sessionId); await completed(writer.sessionId); await Promise.all(queuedBatch.tasks.map((task) => completed(task.sessionId)));
  console.log("PASS review 7 batch: queued run IDs already stable; include notices survive isolation, task/meta/events and MCP output; fallback queue reasons retained");
} finally {
  for (const c of clients) c.close();
  for (const id of started) if (["starting", "running", "interrupting", "queued"].includes(store.readLiveState(id)?.status)) runner.interruptSession(id);
  server.closeAllConnections(); await new Promise((r) => server.close(r));
}
