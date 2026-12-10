#!/usr/bin/env node
/** v1.1 audit cases, supplementary to the 17 frozen regression suites. No live CLIs or credentials. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const temporary = os.tmpdir();
const root = mkdtempSync(join(temporary, "clef-audit-cases-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"),
  XDG_CONFIG_HOME: join(root, "config"), DSH_HOME: join(root, ".dsh"), PI_CODING_AGENT_DIR: join(root, ".pi/agent"),
  CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", AGENT_BRIDGE_MASTER_SESSION: "",
  CLEF_UPDATER_DISABLED: "1", GIT_CEILING_DIRECTORIES: temporary });
installFakeClis(root);
const reservation = createServer(); await new Promise((r) => reservation.listen(0, "127.0.0.1", r));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port); await new Promise((r) => reservation.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs");
const tree = await import("../core/dispatch-tree.mjs"), registry = await import("../adapters/index.mjs");
const codex = await import("../adapters/codex.mjs"), pi = await import("../adapters/pi.mjs"), opencode = await import("../adapters/opencode.mjs"), dsh = await import("../adapters/dsh.mjs");
const { evaluateToolCall } = await import("../core/policy.mjs");
const { parseResetTime } = await import("../core/stop-cause.mjs");
const { probeInstallation } = await import("../core/cli-install.mjs");
const { createIntegrations, probeIntegrationVersions } = await import("../core/integrations.mjs");
const { waitForTargets } = await import("../core/wait.mjs");
const { resolvePermissionMode } = await import("../core/permissions.mjs");
const source = (file) => readFileSync(join(repo, file), "utf8");
const stripModule = (text) => text.replace(/^#!.*\n/, "").replace(/^import [\s\S]*?;\n/gm, "").replace(/^export /gm, "");
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const until = async (fn) => { for (const end = Date.now() + 15000; Date.now() < end;) { if (fn()) return; await new Promise((r) => setTimeout(r, 25)); } assert(fn(), "fixture timeout"); };
let groups = 0;
const pass = (message) => { groups++; console.log(`PASS audit ${message}`); };
const seed = (status, patch = {}) => {
  const sessionId = randomUUID(), turnId = `t-${randomUUID()}`;
  const meta = { provider: "codex", cwd: root, sessionRole: "worker", rootSessionId: sessionId, parentSessionId: null,
    depth: 1, status, activeTurnId: turnId, dispatchAllowed: status === "running", ...patch };
  store.upsertSessionMeta(sessionId, meta);
  store.writeLiveState(sessionId, { ...meta, sessionId, turnId, pid: null, ...patch }, { allowNewTurn: true });
  return sessionId;
};
const clients = [];
const { server } = await import("../monitor/server.mjs");
await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = async (path, body) => {
  const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
};

try {
  let elapsed = 0, locked = true, removed = 0, owner = null, ownerAlive = false, releaseAt = Infinity;
  const lockSource = source("core/store-base.mjs").split("export function withDirLock")[1].split("export function atomicWriteJson")[0];
  const lock = vm.runInNewContext(`(function withDirLock${lockSource})`, {
    dirname, join, process: { pid: 1001 }, readJsonSafe: () => owner, isPidAlive: () => ownerAlive,
    writeFileSync: (_, value) => { owner = Number(value); }, unlinkSync: () => { owner = null; },
    mkdirSync: (path) => { if (!path.endsWith(".lock")) return; if (locked) throw Object.assign(new Error(), { code: "EEXIST" }); locked = true; },
    statSync: () => ({ mtimeMs: 0 }), rmdirSync: () => { locked = false; removed++; }, Date: { now: () => elapsed },
    Int32Array, SharedArrayBuffer, Atomics: { wait: () => { elapsed += 25; if (elapsed >= releaseAt) { locked = false; owner = null; } } },
  });
  assert.equal(lock(join(root, "stale.json"), () => 42), 42);
  assert(elapsed > 10000 && elapsed < 12000); assert.equal(removed, 2); assert.equal(locked, false);
  elapsed = 11000; locked = true; removed = 0; owner = 2002; ownerAlive = true; releaseAt = 11250;
  assert.equal(lock(join(root, "live-writer.json"), () => { assert(elapsed >= releaseAt); return 42; }), 42);
  assert.equal(removed, 1, "a live writer past 10s releases its own lock; the contender never evicts it");
  elapsed = 11000; locked = true; removed = 0; owner = 2002; ownerAlive = false; releaseAt = Infinity;
  assert.equal(lock(join(root, "dead-writer.json"), () => 42), 42);
  assert.equal(removed, 2, "an abandoned owner lock is reclaimed, then normally released");
  assert(!store.isTurnActive({ status: "running", pid: 2147483647 }).active);
  assert(store.isTurnActive({ status: "starting", updatedAtMs: Date.now() - 29000 }).active);
  assert(!store.isTurnActive({ status: "starting", updatedAtMs: Date.now() - 31000 }).active);
  assert(store.isTurnActive({ status: "queued" }).active); assert.equal(runner.isTurnActive, store.isTurnActive);
  pass("B1 locks preserve live writers past 10s, reclaim dead/legacy owners; shared activity keeps 30s grace");

  const orphan = { sessionId: "orphan", rootSessionId: "root", parentSessionId: "deleted", depth: 3 };
  const migrated = tree.migrateLineage(orphan, { root: { sessionId: "root", rootSessionId: "root", depth: 1 } });
  assert.equal(migrated.rootSessionId, "root"); assert.equal(migrated.depth, 3);
  const old = { root: { sessionId: "root", rootSessionId: "root", depth: 0 }, child: { sessionId: "child", parentSessionId: "root", rootSessionId: "root", depth: 1 } };
  assert.equal(tree.migrateLineage(old.child, old).depth, 2);
  pass("B1 missing parent preserves migrated Worker root; depth-0 legacy records still migrate");

  const q = { riskLevel: "normal", question: "Continue?", waitingInput: true };
  const waiting = seed("waiting_input", { questionInfo: q }); const waitingTurn = store.readLiveState(waiting).turnId;
  assert.equal(store.markQuestionDelivered(waiting, "wrong"), null);
  const delivered = store.markQuestionDelivered(waiting, waitingTurn);
  assert(delivered.deliveredAtMs); assert.equal(store.markQuestionDelivered(waiting, waitingTurn).deliveredAtMs, delivered.deliveredAtMs);
  const waited = await waitForTargets({ ids: [`${waiting}:${waitingTurn}`], timeoutSec: 1 });
  assert.equal(waited.entries[0].live.questionInfo.deliveredAtMs, delivered.deliveredAtMs);
  const dead = seed("running", { pid: 2147483647 }); assert(store.deleteBridgeSession(dead));
  const interrupted = seed("running", { pid: 2147483647, batchId: "audit-dead" });
  const iturn = store.readLiveState(interrupted).turnId;
  store.atomicWriteJson(store.batchPath("audit-dead"), { tasks: [{ sessionId: interrupted, turnId: iturn, state: "running" }], maxParallel: 1 });
  assert(runner.interruptSession(interrupted).ok); assert.equal(store.readLiveState(interrupted).status, "interrupted");
  assert.equal(store.readJsonSafe(store.batchPath("audit-dead")).tasks[0].state, "interrupted");
  const blocked = seed("queued"); assert.equal(store.deleteBridgeSession(blocked), false);
  const b = seed("running", { pid: 2147483647 }); const bturn = store.readLiveState(b).turnId;
  store.atomicWriteJson(store.batchPath("audit-slot"), { tasks: [{ sessionId: b, turnId: bturn, state: "running" }], maxParallel: 1 });
  await runner.launchNextBatchTasks("audit-slot"); assert.equal(store.readJsonSafe(store.batchPath("audit-slot")).tasks[0].state, "failed");
  pass("B1 delivered markers are turn-safe/idempotent; dead PID delete, interrupt, batch slots and queued protection");

  const tagged = (risk, body = { question: "Layout?" }) => `<agent_bridge_question ${risk}>${JSON.stringify(body)}</agent_bridge_question>`;
  for (const risk of ['risk="medium"', 'risk="normal|high"', 'risk="NORMAL"', 'risk=" normal"', "", 'other="value"']) {
    const info = store.classifyFinalMessageQuestion(tagged(risk)); assert(info.waitingInput); assert.equal(info.riskLevel, "high");
  }
  assert.equal(store.classifyFinalMessageQuestion(tagged('data-id="1" risk = "normal"')).riskLevel, "normal");
  assert.equal(store.classifyFinalMessageQuestion(tagged('risk="normal"', { question: "Layout?", risk: "high" })).riskLevel, "high");
  for (const risk of ["medium", "", null, false, 0]) assert.equal(store.classifyFinalMessageQuestion(tagged('risk="normal"', { question: "Layout?", risk })).riskLevel, "high");
  assert.equal(store.classifyFinalMessageQuestion('<agent_bridge_question risk="normal">{"question":"Use "grid"?","risk":"medium"}</agent_bridge_question>').riskLevel, "high");
  const lastTag = store.classifyFinalMessageQuestion(`${tagged('risk="normal"')}\n\`\`\`xml\n${tagged('risk="unknown"', { question: "last" })}\n\`\`\``);
  assert.equal(lastTag.question, "last"); assert.equal(lastTag.riskLevel, "high");
  pass("B2 arbitrary attributes, unknown/missing risk, exact normal, last tag and fenced real questions");

  const rootId = seed("running", { pid: null }), child = seed("completed", { parentSessionId: rootId, rootSessionId: rootId, depth: 2 });
  const foreign = seed("completed");
  const actor = mcpClient({ AGENT_BRIDGE_ROLE: "worker", CLEF_SESSION_ID: rootId, CLEF_ROOT_ID: rootId, CLEF_TURN_ID: store.readLiveState(rootId).turnId }); clients.push(actor);
  assert((await actor.call("agent_check_update", { apply: true })).isError);
  assert((await actor.call("agent_name_session", { session_id: foreign, title: "not mine" })).isError);
  assert(!(await actor.call("agent_name_session", { session_id: child, title: "mine" })).isError);
  store.atomicWriteJson(store.batchPath("audit-foreign"), { masterSessionId: foreign, tasks: [{ sessionId: foreign }] });
  assert((await actor.call("agent_wait", { batch_id: "audit-foreign", timeout_sec: 1 })).isError);
  store.atomicWriteJson(store.batchPath("audit-owned"), { masterSessionId: rootId, tasks: [{ sessionId: child, state: "done" }] });
  assert(!(await actor.call("agent_wait", { batch_id: "audit-owned", timeout_sec: 1 })).isError);
  pass("B2 nested update/name/batch ownership gates, owned descendants and batches remain available");

  const liveChild = seed("running", { parentSessionId: rootId, rootSessionId: rootId, depth: 2, pid: null });
  store.writeLiveState(rootId, { ...store.readLiveState(rootId), status: "completed" }); store.upsertSessionMeta(rootId, { status: "completed" });
  assert.equal((await post(`/api/delete?id=${rootId}`, {})).status, 409);
  await post("/api/clear-history", {}); assert(store.getSessionMeta(rootId)); assert(store.getSessionMeta(liveChild));
  const high = seed("waiting_input", { questionInfo: { riskLevel: "high", question: "Choose?" } });
  const status = await (await fetch(`${base}/api/status`)).json();
  assert.equal(status.latestSessionId, high); assert.equal(status.sessions.find((s) => s.sessionId === high).riskLevel, "high");
  const noJson = await fetch(`${base}/api/dispatch-budget`, { method: "POST", headers: { "X-Bridge-Token": token }, body: "{}" });
  assert.equal(noJson.status, 415);
  pass("B1/O1/O5 parent deletion/history protect active descendants; status routes high risk; budget requires JSON");

  const before = JSON.stringify(store.readSessionsIndex()), batchesBefore = readdirSync(store.BATCHES_DIR), countersBefore = store.readJsonSafe(store.COUNTERS_FILE, {});
  const invalid = await runner.startBatch({ cwd: root, dispatchFrom: { sessionId: liveChild, rootSessionId: rootId, turnId: store.readLiveState(liveChild).turnId },
    tasks: [{ prompt: "valid first" }, { prompt: "invalid second", customProviderId: "missing" }] });
  assert(!invalid.ok); assert.equal(JSON.stringify(store.readSessionsIndex()), before);
  assert.deepEqual(readdirSync(store.BATCHES_DIR), batchesBefore); assert.deepEqual(store.readJsonSafe(store.COUNTERS_FILE, {}), countersBefore);
  store.writeSettings({ customProviders: [{ id: "audit-pi", name: "pi", protocol: "openai-chat", defaultDriver: "pi", baseUrl: "https://fixture.invalid", apiKey: "fixture-key", standard: { model: "fixture-model", effort: "" } }], providers: { pi: { enabled: true } } });
  const batch = await runner.startBatch({ provider: "codex", cwd: root, taskIntent: "analysis", allowMcp: ["fixture"],
    tasks: [{ prompt: "batch custom driver", customProviderId: "audit-pi", sandbox: "read-only" }] });
  assert(batch.ok, batch.error); assert.match(batch.batch.id, /-[0-9a-f]{8}$/); assert.equal(batch.batch.tasks[0].provider, "pi");
  assert.deepEqual(batch.batch.tasks[0].allowMcp, ["fixture"]);
  await until(() => ["completed", "failed"].includes(store.readLiveState(batch.batch.tasks[0].sessionId)?.status));
  assert.equal(store.readLiveState(batch.batch.tasks[0].sessionId).status, "completed");
  const sync = await runner.startWorkerSession({ provider: "codex", prompt: "FIXTURE_QUESTION", cwd: root, taskIntent: "analysis", waitForCompletion: true });
  assert.equal(sync.status, "waiting_input"); assert(sync.questionInfo.deliveredAtMs);
  pass("B1/O1 all batch options validated before state/budget; custom default driver, random ID, MCP defaults and sync delivery");

  const host = mcpClient(); clients.push(host);
  const review = await host.call("agent_review", { provider: "codex", cwd: root, prompt: "FIXTURE_QUESTION", sandbox: "read-only", allow_mcp: ["fixture-review"] });
  assert(!review.isError, toolText(review));
  const reviewId = toolText(review).match(/^session_id: (\S+)/m)[1];
  assert.equal(store.getSessionMeta(reviewId).permissionMode, "ask");
  assert.deepEqual(store.getSessionMeta(reviewId).allowMcp, ["fixture-review"]);
  assert(store.readLiveState(reviewId).questionInfo.deliveredAtMs);
  const reply = await host.call("agent_reply", { session_id: reviewId, prompt: "FIXTURE_QUESTION", background: false });
  assert(!reply.isError, toolText(reply)); assert(store.readLiveState(reviewId).questionInfo.deliveredAtMs);
  const routed = await host.call("agent_batch", { provider: "codex", cwd: root, task_intent: "analysis", isolation: "shared", allow_mcp: ["batch-default"],
    tasks: [{ prompt: "default MCP" }, { prompt: "task MCP", sandbox: "read-only", allow_mcp: ["batch-task"] }] });
  assert(!routed.isError, toolText(routed));
  const routedBatch = store.readJsonSafe(store.batchPath(toolText(routed).match(/Agent batch ([^:]+):/)[1]));
  assert.deepEqual(routedBatch.tasks.map((t) => t.allowMcp), [["batch-default"], ["batch-task"]]);
  assert.equal(routedBatch.tasks[1].permissionMode, "ask");
  await until(() => routedBatch.tasks.every((t) => store.readLiveState(t.sessionId)?.status === "completed"));
  const denial = seed("waiting_input", { questionInfo: q, deniedActions: [{ tool_name: "bash", tool_input: { command: "pwd" } }, { tool_name: "write", reason: "permission denied" }] });
  const denialWait = await waitForTargets({ ids: [denial], timeoutSec: 1 }); assert(denialWait.text.includes("pwd; write"));
  pass("B1/B3/O1 actual MCP review/reply mark delivery; review/batch forward sandbox and MCP overrides; wait denial names/commands");

  const piCtx = {}, ocCtx = {};
  for (let i = 0; i < 2; i++) {
    pi.parseStreamLine({ type: "message_end", message: { role: "assistant", content: [], usage: { input: 10, output: 3, cacheRead: 4, cacheWrite: 2, totalTokens: 19 } } }, piCtx);
    opencode.parseStreamLine({ type: "step_finish", part: { tokens: { input: 10, output: 3, reasoning: 2, cache: { read: 4, write: 2 } } } }, ocCtx);
  }
  assert.equal(pi.normalizeUsage(piCtx.usage).total, 38); assert.equal(pi.normalizeUsage({ input: 10, output: 3, cacheRead: 4, cacheWrite: 2, total: 0 }).total, 19);
  assert.equal(opencode.normalizeUsage(ocCtx.usage).total, 42); assert.equal(opencode.normalizeUsage(ocCtx.usage).reasoning, 4);
  for (const adapter of [pi, dsh]) {
    const ctx = {};
    adapter.parseStreamLine(adapter === pi ? { type: "tool_execution_start", toolCallId: "tool", toolName: "bash", args: { command: "pwd" } }
      : { type: "tool_call", callId: "tool", tool: "bash", input: { command: "pwd" } }, ctx);
    const event = adapter.parseStreamLine(adapter === pi ? { type: "tool_execution_end", toolCallId: "tool", result: { content: [{ type: "text", text: "done" }] } }
      : { type: "tool_result", callId: "tool", result: "done", status: "completed" }, ctx)[0];
    assert.equal(event.output, "done"); assert(event.detail.includes("pwd")); assert.equal(event.denied, false);
  }
  const deniedEvent = opencode.parseStreamLine({ type: "tool_use", part: { tool: "bash", state: { error: "permission denied" } } }, {})[0];
  assert.equal(deniedEvent.denied, true);
  const masterArgs = codex.buildCommand({ role: "master", selfContainedMcp: true, permissionMode: "auto", cwd: root, prompt: "audit" }).args;
  for (const value of ["mcp_servers.clef.enabled=true", 'mcp_servers.clef.env.AGENT_BRIDGE_CALLER="codex"', "mcp_servers.clef.tool_timeout_sec=43200"]) assert(masterArgs.includes(value));
  const mcpEnvVars = JSON.parse(masterArgs.find((value) => value.startsWith("mcp_servers.clef.env_vars=")).split("=", 2)[1]);
  assert(mcpEnvVars.includes("CLEF_HOME") && mcpEnvVars.includes("AGENT_BRIDGE_ROLE"));
  for (const key of ["AGENT_BRIDGE_PORT", "AGENT_BRIDGE_MASTER_SESSION", "CLEF_SESSION_ID", "CLEF_ROOT_ID", "CLEF_TURN_ID"]) assert.equal(mcpEnvVars.includes(key), Boolean(process.env[key]));
  assert(masterArgs.some((v) => v.startsWith("mcp_servers.clef.command="))); assert(masterArgs.some((v) => v.startsWith("mcp_servers.clef.args=")));
  for (const [caller, prefix] of [["opencode", "oc"], ["pi", "pi"], ["dsh", "ds"]]) assert(store.formatSessionTitle({ caller }).startsWith(prefix));
  pass("B3/O1 adapter outputs retain commands; denied flags; multi-step tokens/cache/reasoning; self-contained Master MCP and caller prefixes");

  for (const error of [Object.assign(new Error("exit"), { code: 127 }), Object.assign(new Error("exit"), { stderr: "env: node: No such file or directory" })]) {
    const installation = await probeInstallation(registry.getDescriptor("codex"), { env: process.env, home: root, run: async () => { throw error; } });
    assert.equal(installation.status, "missing"); assert.equal(installation.installed, false); assert.match(installation.detail, /安装 Node.*重新检测/);
  }
  const config = { mcp: { clef: { enabled: true }, servers: { clef: { enabled: true }, keep: {} } } }; let output;
  await opencode.descriptor.integration.change({ files: { opencode: "ignored" }, enabled: false, cli: { path: null }, readObject: () => structuredClone(config),
    atomicJson: (_, value) => { output = value; }, commandRunner: () => { throw new Error("must not run missing CLI"); } });
  assert(!output.mcp.clef && !output.mcp.servers.clef); assert(output.mcp.servers.keep);
  const terminal = opencode.descriptor.terminalArgs({ args: ["run", "--variant", "high", "--agent", "clef"], model: "" });
  assert(!terminal.includes("-s")); assert.deepEqual(terminal.slice(0, 2), ["--variant", "high"]);
  const yaml = join(root, "dsh.yml"); writeFileSync(yaml, "- id: clef-mcp\n  config: {}\n");
  assert(dsh.descriptor.integration.state({ files: { dsh: yaml } }).enabled);
  assert.equal(dsh.descriptor.integration.state({ files: { dsh: root } }).enabled, false);
  pass("B3 exit 127/missing node blocks launch; missing OpenCode, dual config cleanup, takeover and unreadable/YAML dsh");

  const deferred = [];
  const integrations = createIntegrations({ home: root, environment: process.env, commandRunner: () => new Promise((r) => deferred.push(r)) });
  store.writeSettings({ providers: { opencode: { enabled: false }, pi: { enabled: false }, dsh: { enabled: false } } });
  assert(Object.values(integrations.getState().targets).every((t) => t.cli.versionPending));
  assert.equal(deferred.length, 3); integrations.resetCache(); assert.equal(deferred.length, 9);
  for (const done of deferred.slice(0, 3)) done({ stdout: "old 1.0.0" }); await settle();
  assert(integrations.getState().targets.codex.cli.versionPending);
  for (const done of deferred.slice(3)) done({ stdout: "new 2.0.0" }); await integrations.probeVersions();
  store.writeSettings({ providers: { opencode: { enabled: true }, pi: { enabled: true }, dsh: { enabled: true } } });
  assert(Object.values(integrations.getState().targets).every((t) => !t.cli.versionPending && t.cli.version === "2.0.0"));
  store.writeSettings({ providers: { pi: { enabled: true } } });
  const saved = await post("/api/settings", { providers: { pi: { enabled: false } } });
  assert(!Object.hasOwn(saved.data.settings, "defaultProvider"));
  pass("B4 reset probes six versions; stale probe cannot clear pending state; disabled default clears on save");

  const workerSource = stripModule(source("core/worker-exec.mjs"));
  async function workerFixture(provider, permissionMode = "auto") {
    const child = new EventEmitter(), lines = new EventEmitter(), handlers = {}, events = [], states = [], logs = [], exits = [];
    child.stdout = {}; child.stderr = {}; child.pid = 123; child.stdin = { on() {}, end() {} };
    let meta = {}, options;
    const noop = () => {};
    const context = { process: { argv: ["node", "worker", "job"], env: {}, pid: 321, on: (name, handler) => { handlers[name] = handler; },
      exit: (code) => exits.push(code), stdout: { write: noop }, stderr: { write: noop } }, console: { log: noop, error: noop },
      readFileSync: () => JSON.stringify({ provider, sessionId: "audit-worker", turnId: "turn", cwd: root, prompt: "audit", permissionMode, readOnly: permissionMode === "read-only" }), unlinkSync: noop,
      normalizeProvider: (v) => v, getAdapter: () => ({ descriptor: registry.getDescriptor(provider), parseStreamLine: (raw, ctx) => { if (raw.done) { ctx.turnCompleted = true; ctx.seenResultEvent = true; } return []; } }),
      resolvePermissionMode, ensureDirs: noop, readLiveState: () => states.at(-1) || null, writeLiveState: (_, state) => states.push(state),
      getSessionMeta: () => meta, upsertSessionMeta: (_, patch) => { meta = { ...meta, ...patch }; },
      appendEvent: (_, event) => events.push(event), appendLog: (_, line) => logs.push(line), sanitizeTerminalValue: (v) => v, stripTerminalOsc: (v) => v,
      truncateText: store.truncateText, classifyFinalMessageQuestion: store.classifyFinalMessageQuestion,
      prepareWorkerCommand: async (_, job) => { options = job; return { cmdSpec: { bin: "fixture", args: [], stdinText: null, sandbox: "workspace-write" }, childEnv: {}, secrets: [] }; },
      spawn: () => child, createInterface: ({ input }) => input === child.stdout ? lines : new EventEmitter(),
      snapshotDescendants: () => [], signalSnapshot: noop, reapSnapshot: async () => {}, drainSessionQueue: async () => {}, drainDispatchTree: async () => {}, drainWorkspaceQueue: async () => {}, launchNextBatchTasks: async () => {},
      beginCheckpoint: noop, finishCheckpoint: noop,
      classifyStopCause: () => null, cliAuth: { clearCache: noop }, setTimeout: () => ({ unref: noop }), clearTimeout: noop,
      batchPath: noop, logPath: noop, readJsonSafe: noop, atomicWriteJson: noop, withDirLock: (_, fn) => fn(),
    };
    await vm.runInNewContext(`(async () => {${workerSource}})()`, context);
    return { child, lines, handlers, events, states, logs, exits, options, meta: () => meta };
  }
  for (const event of ["uncaughtException", "unhandledRejection"]) {
    const worker = await workerFixture("codex"); assert(worker.options.selfContainedMcp);
    worker.handlers[event](new Error(`audit ${event}`)); await settle();
    assert.equal(worker.meta().status, "failed"); assert(worker.meta().error.includes(event));
    const size = worker.states.length;
    worker.handlers[event](new Error("again")); worker.handlers.SIGTERM(); worker.child.emit("close", 0, null); await settle();
    assert.equal(worker.states.length, size); assert.equal(worker.events.filter((e) => e.type === "turn_complete").length, 1);
    assert.equal(worker.exits.length, 1);
  }
  for (const provider of ["pi", "antigravity"]) {
    const worker = await workerFixture(provider, "read-only");
    assert.equal(worker.states.at(-1).dispatchAllowed, false);
    worker.lines.emit("line", JSON.stringify(provider === "pi" ? { type: "message_update", delta: "skip" }
      : { event: "step_update", state: "DONE", step_update: { state: "ACTIVE" } }));
    assert.equal(worker.logs.length, 0);
    worker.lines.emit("line", JSON.stringify(provider === "pi" ? { type: "message_end", done: true }
      : { event: "step_update", state: "ACTIVE", step_update: { state: "DONE" }, done: true }));
    assert.equal(worker.logs.length, 1); worker.child.emit("close", 0, null); await settle();
    assert.equal(worker.meta().readOnly, true); assert.equal(worker.meta().status, "completed");
  }
  pass("B1/O2 worker crash handlers finalize once; late signals cannot revive; pi/agy incremental logs use nested state; effective read-only");

  // Git lifecycle failures are replayed in memory, including commands that must never execute on the checkout.
  const worktreeSource = stripModule(source("core/worktrees.mjs"));
  function worktreeFixture({ workerBranch = "clef/audit", missing = false, invalidBase = false, cleanupFailure = "" } = {}) {
    const calls = [], task = { worktree: "/repo/.clef/worktrees/audit", repoCwd: "/repo", branch: "clef/audit", baseBranch: "main" };
    const context = { randomUUID, basename: () => "audit", dirname, join, relative, resolve, sep, WORKTREES_DIR: "/state/worktrees", withDirLock: (_, fn) => fn(),
      existsSync: (path) => path === task.worktree ? !missing : false,
      execGit: (args) => {
        const at = args.indexOf("-C"), cwd = args[at + 1], command = args.slice(at + 2); calls.push({ cwd, command });
        if (command[0] === "status") return "";
        if (command[0] === "branch" && command[1] === "--show-current") return cwd === task.worktree ? workerBranch : "main";
        if (command[0] === "merge-base") { if (invalidBase) throw new Error("base missing"); return "base"; }
        if (command[0] === "rev-parse") return command.includes("--git-path") ? ".git/MERGE_HEAD" : "head";
        if (command[0] === "diff") return "";
        if (command[0] === "log") return "one commit";
        if (command[0] === "worktree" && command[1] === "remove" && cleanupFailure === "remove") throw new Error("cleanup remove");
        if (command[0] === "branch" && command[1] === "-d" && cleanupFailure === "branch") throw new Error("cleanup branch");
        return "";
      },
    };
    vm.runInNewContext(`${worktreeSource}\nglobalThis.api = { mergeWorktree, discardWorktree };`, context);
    return { ...context.api, task, calls };
  }
  for (const workerBranch of ["other", ""]) {
    const fixture = worktreeFixture({ workerBranch }); assert.equal(fixture.mergeWorktree(fixture.task, "audit", true).ok, false);
    assert(!fixture.calls.some((c) => ["add", "commit", "merge"].includes(c.command[0])));
  }
  for (const cleanupFailure of ["remove", "branch"]) {
    const fixture = worktreeFixture({ cleanupFailure }), result = fixture.mergeWorktree(fixture.task, "audit", true);
    assert(result.ok && result.merged && !result.cleaned); assert(result.cleanupWarning.includes("cleanup")); assert(fixture.task.mergedAtMs);
  }
  for (const options of [{ missing: true }, { invalidBase: true }]) {
    const fixture = worktreeFixture(options), result = fixture.discardWorktree(fixture.task, true); assert(result.ok && result.cleaned);
    if (options.missing) assert(fixture.calls.some((c) => c.command.join(" ") === "worktree prune"));
  }
  pass("B1 worktrees reject switched/detached branch before commit; post-merge cleanup is warning; forced missing/base-invalid discard");

  const runtime = { STATE_DIR: root, join, existsSync: (file) => file.endsWith("monitor-55555.pid"), readFileSync: () => "123", execFileSync: (bin) => bin === "/bin/ps" ? "node monitor/server.mjs" : "" };
  vm.runInNewContext(`${stripModule(source("core/monitor-runtime.mjs"))}\nglobalThis.pids = listenerPids;`, runtime);
  assert.deepEqual(Array.from(runtime.pids(55555)), [123]); assert.deepEqual(Array.from(runtime.pids(43917)), []);
  async function launchFixture(matches) {
    let time = 0; const output = [], exits = [], halt = new Error("exit");
    const context = { process: { argv: ["node", "launch"], exit: (code) => { exits.push(code); throw halt; } },
      performance: { now: () => time }, Date: { now: () => time }, URL, URLSearchParams, AbortSignal,
      ensureMonitorRunning: async () => true, MONITOR_URL: "http://fixture", monitorIdentity: () => ({ version: "1", fingerprint: "disk" }), logStartupTiming() {},
      fetch: async () => ({ ok: true, json: async () => ({ version: "1", fingerprint: matches ? "disk" : "old" }) }),
      setTimeout: (fn, ms) => { time += ms; fn(); }, console: { log: (v) => output.push(v), error: (v) => output.push(v) } };
    try { await vm.runInNewContext(`(async () => {${stripModule(source("monitor/launch.mjs"))}})()`, context); } catch (e) { if (e !== halt) throw e; }
    return { output, exits, time };
  }
  assert.equal((await launchFixture(true)).exits.length, 0);
  const stale = await launchFixture(false); assert.deepEqual(stale.exits, [1]); assert(stale.time >= 6000 && stale.time < 6300);
  pass("B2 custom-port PID selection never reads default listener; health fingerprint mismatch fails launch after 6s");

  for (const command of ['echo "$(git push --force origin main)"', "echo `git push -f origin main`", 'echo "$(printf x; echo $(git reset --hard HEAD))"', '(git clean -fd)']) assert.equal(evaluateToolCall("auto", "bash", { command }).allowed, false, command);
  for (const command of ["echo '$(git clean -fd)'", "echo safe > output"]) assert(evaluateToolCall("auto", "bash", { command }).allowed, command);
  for (const command of ["cat input > output", "git status 2>errors", "find . -type f -delete", 'cat "$(git status > output)"']) assert.equal(evaluateToolCall("ask", "bash", { command }, { readOnly: true }).allowed, false, command);
  assert(evaluateToolCall("ask", "bash", { command: "rg 'a>b' input" }, { readOnly: true }).allowed);
  assert(evaluateToolCall("turbo", "bash", { command: 'echo "$(git push --force origin main)"' }).allowed);
  const now = Date.parse("2026-12-08T00:00:00Z");
  assert.equal(parseResetTime("try again in 500ms", now), null);
  assert.equal(parseResetTime("try again in 127h14m10s", now), new Date(now + (127 * 3600 + 14 * 60 + 10) * 1000).toISOString());
  pass("O4 recursive substitutions follow auto blacklist; read-only redirects/find-delete; literal quotes and turbo; ms/compound duration");

  const updaterSource = source("core/updater.mjs");
  const stagingSource = updaterSource.slice(updaterSource.indexOf("  async function prepareBundleStaging"), updaterSource.indexOf("  async function applyUpdate"));
  const { parseSha256Sums, sha256File } = await import("../core/updater.mjs");
  for (const failAt of ["checksum", "download", "hash", "extract", "plist", "bundle-id", "version", "unpacked-signature", "copy", "staged-signature"]) {
    const updatesDir = join(root, `updates-${failAt}`); mkdirSync(updatesDir);
    const installApp = join(root, `apps-${failAt}`, "Clef.app"); mkdirSync(dirname(installApp));
    const status = { assetUrl: "zip", checksumUrl: "sum", assetName: "Clef.zip", currentVersion: "1.1.0", latestVersion: "1.1.1" };
    const context = { updatesDir, installApp, dirname, join, randomBytes, mkdirSync, rmSync, readdirSync, readFileSync, parseSha256Sums, sha256File,
      env: {}, settingsReader: () => ({}), statusFile: join(root, "apply-status.json"), now: Date.now, atomicWriteJson: store.atomicWriteJson, buildProxyEnv: () => ({}),
      curlDownload: async (url, file) => {
        if (failAt === "checksum" || (url === "zip" && failAt === "download")) throw new Error(failAt);
        writeFileSync(file, url === "zip" ? "zip" : `${failAt === "hash" ? "0".repeat(64) : createHash("sha256").update("zip").digest("hex")}  Clef.zip\n`);
      },
      run: async (bin, args) => {
        if (bin.endsWith("ditto") && args[0] === "-x") { if (failAt === "extract") throw new Error(failAt); mkdirSync(join(args[3], "Clef.app")); }
        if (bin.endsWith("plutil")) return { stdout: failAt === "plist" ? "bad JSON" : JSON.stringify({ CFBundleIdentifier: failAt === "bundle-id" ? "bad" : "com.clef.desktop", CFBundleShortVersionString: failAt === "version" ? "0" : "1.1.1" }) };
        if (bin.endsWith("codesign") && (args.at(-1).includes(".Clef.app.new-") ? failAt === "staged-signature" : failAt === "unpacked-signature")) throw new Error(failAt);
        if (bin.endsWith("ditto") && args[0] !== "-x") { mkdirSync(args[1]); if (failAt === "copy") throw new Error(failAt); }
        return { stdout: "" };
      },
    };
    vm.runInNewContext(`${stagingSource}\nglobalThis.stage = prepareBundleStaging;`, context);
    await assert.rejects(context.stage(status));
    assert.equal(readdirSync(updatesDir).length, 0, failAt); assert.equal(readdirSync(dirname(installApp)).length, 0, failAt);
  }
  assert(source("desktop/build.sh").includes('--update-favicon) UPDATE_FAVICON=true'));
  assert(source("desktop/build.sh").includes('[ "$UPDATE_FAVICON" = true ] || [ ! -f "$PROJECT_ROOT/monitor/favicon.png" ]'));
  const swift = source("desktop/Sources/main.swift");
  assert(swift.includes('url.absoluteString == "about:blank"')); assert(swift.includes("didFailProvisionalNavigation")); assert(swift.includes("didFail navigation")); assert(swift.includes("重试连接"));
  pass("B4/O5 desktop navigation/retry and favicon opt-in contracts; updater cleans every failed staging phase");
  console.log(`PASS audit completed: ${groups} groups`);
} finally {
  await Promise.all(clients.map((client) => new Promise((resolve) => {
    if (client.child.exitCode !== null || client.child.signalCode !== null) return resolve();
    client.child.once("close", resolve); client.close();
  })));
  for (const meta of Object.values(store.readSessionsIndex().sessions)) {
    const live = store.readLiveState(meta.sessionId);
    if (live?.pid && live.pid !== process.pid && store.isPidAlive(live.pid)) runner.interruptSession(meta.sessionId);
  }
  server.closeAllConnections(); await new Promise((r) => server.close(r));
  // Settings writes start version probes in the background; let those fixture CLIs
  // exit before removing the directory they create on startup.
  await probeIntegrationVersions();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
