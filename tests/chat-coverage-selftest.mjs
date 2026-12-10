#!/usr/bin/env node
/** Phase C: leased ACP/RPC replay, capability fallbacks and actual file restoration. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { EventEmitter } from "node:events";
import { installResidentClis } from "./fixtures/resident-environment.mjs";
const root = mkdtempSync(join(os.tmpdir(), "clef-chat-coverage-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_UPDATER_DISABLED: "1", CLEF_SESSION_HOST: "", CLEF_SESSION_ID: "", CLEF_TURN_ID: "", CLEF_ROOT_ID: "", AGENT_BRIDGE_ROLE: "", CLEF_READ_ONLY: "0" });
installResidentClis(root, { all: true });
const reserve = createServer(); await new Promise((r) => reserve.listen(0, "127.0.0.1", r)); process.env.AGENT_BRIDGE_PORT = String(reserve.address().port); await new Promise((r) => reserve.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs"), runtime = await import("../core/session-runtime.mjs"), commands = await import("../core/session-commands.mjs"), checkpoints = await import("../core/checkpoints.mjs");
const { server, buildSingleDetail } = await import("../monitor/server.mjs"); await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const work = join(root, "work"); mkdirSync(work);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, label, timeout = 30000) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await sleep(25); } throw Error(label); };
const journal = store.readSessionCommands, live = store.readLiveState;
const start = (provider, prompt, extra = {}) => runner.startWorkerSession({ provider, prompt, cwd: work, role: "master", taskIntent: "analysis", ...extra });
const complete = async (result) => { assert(result.ok, result.error); await until(() => live(result.sessionId)?.turnId === result.turnId && ["completed", "waiting_input"].includes(live(result.sessionId)?.status), "turn complete"); return result; };
const submit = async (id, type, extra = {}) => {
  const clientMessageId = crypto.randomUUID(), result = await commands.submitSessionCommand({ sessionId: id, type, clientMessageId, ...extra }, { waitForDispatch: true });
  assert(result.ok, result.error);
  await until(() => ["delivered", "rejected", "unknown"].includes(journal(id).commands.find((c) => c.clientMessageId === clientMessageId)?.status), `receipt ${type}`);
  const command = journal(id).commands.find((c) => c.clientMessageId === clientMessageId); assert.equal(command.status, "delivered", command.error);
  return { ...result, ...command.result };
};
const wire = () => readFileSync(join(process.env.CLEF_FIXTURE_DIR, "resident-wire.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const shutdown = async () => { for (const h of Object.values(runtime.hosts())) if (store.isPidAlive(h.pid)) runtime.hostControl(h.sessionId, { type: "shutdown" }); await until(() => Object.values(runtime.hosts()).every((h) => !runtime.isHostPid(h.pid, h.sessionId)), "hosts closed"); };
store.writeSettings({ providers: Object.fromEntries(["codex", "claude", "opencode", "antigravity", "pi", "dsh"].map((provider) => [provider, { enabled: true, modelProfiles: [{ id: "default", alias: "默认", model: "fixture-model", effort: "", permissionMode: "auto", guardrails: { enabled: false, text: "" } }] }])) });
try {
  const { NativeTransport } = await import("../core/session-protocols.mjs");
  const native = new EventEmitter(); Object.setPrototypeOf(native, NativeTransport.prototype);
  Object.assign(native, { provider: "codex", pending: new Map(), request: async () => ({}), threadId: "recorded" });
  const frames = JSON.parse(readFileSync(new URL("fixtures/native-protocol/codex-0.173.0-c-features.json", import.meta.url))).frames.filter((r) => r.scenario === "compact" && r.direction === "out").map((r) => r.frame);
  let compactDone = false; const compaction = native.compact().then(() => { compactDone = true; });
  for (const frame of frames.filter((f) => f.method !== "turn/completed")) native.onFrame(frame);
  await sleep(5); assert(!compactDone, "real contextCompaction item completion is not yet the end of the compact turn");
  native.onFrame(frames.find((f) => f.method === "turn/completed")); await compaction;
  assert(native.capabilities.contextUsage);
  const claude = new EventEmitter(); Object.setPrototypeOf(claude, NativeTransport.prototype);
  Object.assign(claude, { provider: "claude", pending: new Map(), pendingUsers: new Set() });
  let claudeContext;
  claude.on("context", (usage) => { claudeContext = usage; });
  const claudeFrames = JSON.parse(readFileSync(new URL("fixtures/native-protocol/claude-2.1.330.json", import.meta.url))).frames.filter((r) => r.scenario === "first" && r.direction === "out").map((r) => r.frame);
  for (const frame of claudeFrames) claude.onFrame(frame);
  const result = claudeFrames.find((f) => f.type === "result"), iteration = result.usage.iterations.at(-1);
  assert.deepEqual(claudeContext, { used: iteration.input_tokens + iteration.output_tokens + iteration.cache_read_input_tokens + iteration.cache_creation_input_tokens, limit: result.modelUsage[claude.model].contextWindow });
  for (const provider of ["opencode", "antigravity", "dsh", "pi"]) {
    const first = await complete(await start(provider, "first native")), id = first.sessionId, pid = runtime.hosts()[id].cliPid;
    assert.equal(store.getSessionMeta(id).capabilities.transport, provider === "pi" ? "rpc" : "acp");
    await complete(await start(provider, "second native", { sessionId: id }));
    assert.equal(runtime.hosts()[id].cliPid, pid);
    assert((await start(provider, "HOLD active", { sessionId: id })).ok); await until(() => live(id)?.status === "running", "busy");
    if (provider === "pi") { const injection = await commands.submitSessionCommand({ sessionId: id, type: "send", prompt: "extra steering", clientMessageId: crypto.randomUUID() }, { waitForDispatch: true }); assert(injection.injected); }
    assert((await commands.submitSessionCommand({ sessionId: id, type: "stop" }, { waitForDispatch: true })).ok); await until(() => live(id)?.status === "interrupted", "native stop");
    await submit(id, "resume"); await until(() => live(id)?.status === "completed", "replay continuation");
    assert.equal(runtime.hosts()[id].cliPid, pid);
    const approval = await start(provider, "APPROVE git init", { sessionId: id }); assert(approval.ok);
    await until(() => journal(id).turns.at(-1)?.approvals?.some((a) => a.status === "pending"), "approval card");
    const request = journal(id).turns.at(-1).approvals[0]; assert(!request.automatic);
    await submit(id, "approve", { approvalId: request.approvalId, decision: "once" }); await until(() => live(id)?.status === "completed", "approved");
    assert((await start(provider,"DENY hard command",{sessionId:id})).ok);await until(()=>journal(id).turns.at(-1)?.approvals?.some(a=>a.status==="pending"),"risk confirmation");
    const risk=journal(id).turns.at(-1).approvals.find(a=>a.status==="pending");assert(risk.risk);await submit(id,"approve",{approvalId:risk.approvalId,decision:"deny"});await until(()=>live(id)?.status==="completed","risk denied");
    assert.equal(journal(id).turns.at(-1).approvals[0].decision,"deny");assert(!journal(id).turns.at(-1).approvals[0].automatic);
    const detail = (await buildSingleDetail(id)).session; assert.deepEqual(detail.contextUsage, { used: 86000, limit: 100000 });
    assert.equal(detail.capabilities.fork, provider !== "dsh"); assert.equal(detail.capabilities.steering, provider === "pi" ? "inject" : "queue");
    await shutdown();
  }
  console.log("PASS ACP/RPC spec replay: same PID multi-turn, native cancel/replay, steering vs queue, interactive/hard-deny policy, truthful fork and context capabilities");

  process.env.CLEF_C_RECORDED = "1";
  const first = await complete(await start("opencode", "REPLAY first", { model: "deepseek-v4.1-flash" })), realId = first.sessionId;
  await complete(await start("opencode", "REPLAY next", { model: "deepseek-v4.1-flash", sessionId: realId }));
  for (const [name, decision] of [["approval-deny", "deny"], ["approval-allow", "once"]]) {
    assert((await start("opencode", `REPLAY ${name}`, { sessionId: realId, model: "deepseek-v4.1-flash", permissionMode: "ask", readOnly: true })).ok);
    await until(() => journal(realId).turns.at(-1)?.approvals?.some((a) => a.status === "pending"), "real ACP permission");
    await submit(realId, "approve", { approvalId: journal(realId).turns.at(-1).approvals[0].approvalId, decision });
    await until(() => live(realId)?.status === "completed", "real ACP approval result");
  }
  await submit(realId, "compact");
  assert.equal(journal(realId).compactions.length, 1); assert.equal(journal(realId).turns.length, 4, "compact is a separator, not another user turn");
  delete process.env.CLEF_C_RECORDED; await shutdown();
  console.log("PASS real ocgo/DeepSeek ACP frames: first/next, selected model, real allow/deny permission requests and compact separator");

  // This tape includes the user's actual plugin environment, not an empty HOME.
  const { AcpTransport } = await import("../core/session-protocols-extra.mjs");
  const homeTape = JSON.parse(readFileSync(new URL("fixtures/native-protocol/opencode-1.19.6-real-home.json", import.meta.url)));
  const firstFrames = homeTape.frames.filter((r) => r.scenario === "first");
  const acp = new EventEmitter(); Object.setPrototypeOf(acp, AcpTransport.prototype);
  const requests = [], actions = [], permissions = [], responses = [];
  Object.assign(acp, { provider: "opencode", pending: new Map(), sequence: 0, write: async (frame) => { responses.push(frame); }, request: async (method, params) => {
    requests.push({ method, params });
    const sent = firstFrames.find((r) => r.direction === "in" && r.frame.method === method);
    return firstFrames.find((r) => r.direction === "out" && r.frame.id === sent?.frame.id)?.frame.result || {};
  } });
  acp.on("event", (event) => actions.push(event)); acp.on("approval", (request) => permissions.push(request));
  await acp.initialize({ cwd: work, role: "master", sessionId: "home-replay" });
  const modelOption = acp.configOptions.find((o) => o.category === "model" || o.id === "model").options.find((o) => o.value.endsWith("/deepseek-v4.1-flash"));
  const proxy = modelOption.value.match(/^clef-(.+)\/deepseek-v4\.1-flash$/)[1];
  await acp.configure({ model: "deepseek-v4.1-flash", customProviderId: proxy, permissionMode: "auto" });
  acp.promptActive = true;
  for (const row of homeTape.frames.filter((r) => r.scenario === "edit-allow" && r.direction === "out")) acp.onFrame(row.frame);
  assert.equal(acp.capabilities.transport, "acp"); assert(permissions.length > 0);
  assert(actions.some((a) => a.type === "action" && a.status === "completed"));
  assert(responses.every((r) => r.error?.code === -32601), "unadvertised client requests are answered explicitly");
  assert(homeTape.frames.some((r) => r.direction === "in" && r.frame.method === "session/cancel"));
  assert(homeTape.frames.some((r) => r.direction === "out" && r.frame.result?.stopReason === "cancelled"));
  assert(requests.some((r) => r.method === "session/new"));
  console.log("PASS real-HOME ACP replay: plugin handshake/configOptions, actual edit tool updates/approval and prompt cancellation frames");

  const highTape = JSON.parse(readFileSync(new URL("fixtures/native-protocol/opencode-1.19.6-high-profile.json", import.meta.url)));
  const high = new EventEmitter(); Object.setPrototypeOf(high, AcpTransport.prototype);
  const highRequests = [];
  Object.assign(high, { provider: "opencode", pending: new Map(), sequence: 0, request: async (method, params) => {
    highRequests.push({ method, params });
    const sent = highTape.frames.find((row) => row.direction === "in" && row.frame.method === method);
    assert(sent, `unexpected configuration request: ${method}`);
    return highTape.frames.find((row) => row.direction === "out" && row.frame.id === sent.frame.id)?.frame.result || {};
  } });
  await high.initialize({ cwd: work, sessionId: "high-profile-replay" });
  const highModel = high.configOptions.find((option) => option.id === "model").currentValue;
  await high.configure({ ...highTape.profile, customProviderId: highModel.match(/^clef-(.+)\//)[1] });
  assert.equal(high.capabilities.transport, "acp"); assert.equal(high.capabilities.effort, false);
  assert(!highRequests.some((request) => request.method === "session/set_config_option"));

  acp.configOptions = [{ id: "model", options: [{ value: "fixture-model" }] }, { id: "variant", category: "reasoning", options: [{ group: "thinking", options: [{ value: "vendor-high", name: "High" }] }] }];
  requests.length = 0; await acp.configure({ model: "fixture-model", effort: "high", permissionMode: "auto" });
  assert(requests.some((r) => r.method === "session/set_config_option" && r.params.configId === "variant" && r.params.value === "vendor-high"));
  assert.deepEqual(acp.capabilities.efforts, ["high"]);
  process.env.CLEF_C_NO_EFFORT = "1";
  for (const provider of ["opencode", "antigravity", "dsh"]) {
    const missing = await complete(await start(provider, "high without an ACP effort option", { effort: "high" }));
    assert.equal(store.getSessionMeta(missing.sessionId).capabilities.transport, "acp"); assert.equal(store.getSessionMeta(missing.sessionId).capabilities.effort, false);
  }
  delete process.env.CLEF_C_NO_EFFORT; await shutdown();
  process.env.CLEF_C_OPTIONAL_REJECT = "1";
  for (const provider of ["codex", "claude", "opencode", "antigravity", "dsh", "pi"]) {
    const optional = await complete(await start(provider, "optional configuration is not protocol incompatibility", { effort: "low", fast: ["codex", "claude"].includes(provider) }));
    const caps = store.getSessionMeta(optional.sessionId).capabilities, pid = runtime.hosts()[optional.sessionId].cliPid;
    assert.equal(caps.transport, ({ codex: "app-server", claude: "stream-json", pi: "rpc" })[provider] || "acp"); assert.equal(caps.effort, false);
    await complete(await start(provider, "same native PID after an optional rejection", { sessionId: optional.sessionId }));
    assert.equal(runtime.hosts()[optional.sessionId].cliPid, pid);
    assert(!readFileSync(store.eventsPath(optional.sessionId), "utf8").includes('"type":"host.fallback"'));
  }
  delete process.env.CLEF_C_OPTIONAL_REJECT; await shutdown();
  console.log("PASS optional configuration: ACP variant mapping/missing high, six-driver rejection keeps native transport and PID, no error or exec fallback");

  process.env.CLEF_C_BAD_HANDSHAKE = "1";
  const fallback = await complete(await start("opencode", "fallback native contract"));
  assert.equal(store.getSessionMeta(fallback.sessionId).capabilities.transport, "exec");
  assert.equal(store.getSessionMeta(fallback.sessionId).residentTransport, "", "exec fallback must not route terminal handoff through a released native host");
  assert(store.getSessionMeta(fallback.sessionId).nativeDisabledReason);
  const noisy = await complete(await start("pi", "handshake output is not a user answer"));
  assert.equal(store.getSessionMeta(noisy.sessionId).capabilities.transport, "exec");
  assert(journal(noisy.sessionId).turns.at(-1).finalMessage.includes("handshake output is not a user answer"));
  assert(!journal(noisy.sessionId).turns.at(-1).finalMessage.includes("RPC DONE"));
  delete process.env.CLEF_C_BAD_HANDSHAKE;
  const noCompact = await complete(await start("pi", "NO_COMPACT fixture"));
  await submit(noCompact.sessionId, "compact");
  await until(() => store.getSessionMeta(noCompact.sessionId).capabilities.compact === false, "optional RPC method missing hides only compact");
  assert.equal(store.getSessionMeta(noCompact.sessionId).capabilities.transport, "rpc");
  assert(!journal(noCompact.sessionId).commands.some((c) => c.commandType === "compact" && ["unknown", "rejected"].includes(c.status)));
  await complete(await start("pi", "reply after capability downgrade", { sessionId: noCompact.sessionId }));
  await complete(await start("opencode", "same session remains exec", { sessionId: fallback.sessionId }));
  assert.equal(store.getSessionMeta(fallback.sessionId).capabilities.transport, "exec");
  store.upsertSessionMeta(fallback.sessionId, { nativeDisabledReason: "ACP 未提供所选思考强度，本会话使用 exec" });
  await complete(await start("opencode", "recover the old optional-configuration downgrade", { sessionId: fallback.sessionId, effort: "high" }));
  assert.equal(store.getSessionMeta(fallback.sessionId).capabilities.transport, "acp"); assert(!store.getSessionMeta(fallback.sessionId).nativeDisabledReason);
  process.env.CLEF_C_AUTH_REQUIRED = "1";
  const unavailable = await complete(await start("antigravity", "isolated authentication fallback"));
  assert.equal(store.getSessionMeta(unavailable.sessionId).capabilities.transport, "exec"); delete process.env.CLEF_C_AUTH_REQUIRED;
  const noMode = await complete(await start("dsh", "readonly protocol fallback", { permissionMode: "ask", readOnly: true }));
  assert.equal(store.getSessionMeta(noMode.sessionId).capabilities.transport, "exec", "missing native permission mode must not silently ignore readonly");
  const proxyId = "proxy-c"; store.writeSettings({ customProviders: [{ id: proxyId, name: "ocgo", protocol: "openai-responses", enabled: true, residentSession: false, apiKey: "phase-c-fixture-key", baseUrl: "https://fixture.invalid/v1", defaultDriver: "opencode", models: [{ id: "fixture-model" }], modelProfiles: [{ id: "default", alias: "默认", model: "fixture-model", effort: "", permissionMode: "auto" }] }] });
  const optedOut = await complete(await start("opencode", "proxy opted out", { customProviderId: proxyId })); assert.equal(store.getSessionMeta(optedOut.sessionId).capabilities.transport, "exec");
  assert(!JSON.stringify(wire()).includes("phase-c-fixture-key"));
  process.env.CLEF_C_FAIL_START_ONCE = "1";
  const transient = await complete(await start("opencode", "transient launch failure"));
  assert(!store.getSessionMeta(transient.sessionId).nativeDisabledReason);
  assert(checkpoints.readCheckpoint(transient.sessionId, transient.turnId)?.complete, "exec fallback inherits the completed shadow checkpoint write");
  await complete(await start("opencode", "native reconnect next round", { sessionId: transient.sessionId }));
  assert.equal(store.getSessionMeta(transient.sessionId).capabilities.transport, "acp");
  delete process.env.CLEF_C_FAIL_START_ONCE;
  process.env.CLEF_C_SLOW_HANDSHAKE = "1";
  const slow = await start("opencode", "slow real-plugin-like initialization"); assert(slow.ok);
  await sleep(600);
  assert.equal(live(slow.sessionId).status, "starting");
  await complete(slow);
  assert.equal(store.getSessionMeta(slow.sessionId).capabilities.transport, "acp");
  delete process.env.CLEF_C_SLOW_HANDSHAKE;
  console.log("PASS capability/auth handshake failures fall back for the session; per-proxy resident opt-out and secret-free wire output");

  const repo = join(root, "repo"); mkdirSync(repo); const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  git("init", "-b", "main"); git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@invalid");
  writeFileSync(join(repo, "a.txt"), "base\n"); writeFileSync(join(repo, "deleted.txt"), "keep\n"); git("add", "."); git("commit", "-m", "fixture");
  writeFileSync(join(repo, "a.txt"), "staged\n"); git("add", "a.txt"); writeFileSync(join(repo, "a.txt"), "before\n"); writeFileSync(join(repo, "untracked.txt"), "untracked\n");
  const status = git("status", "--porcelain"), cached = git("diff", "--cached"), head = git("rev-parse", "HEAD"), branch = git("branch", "--show-current");
  const checkpoint = await checkpoints.beginCheckpoint("git-unit", "turn-one", repo);
  assert.equal(git("status", "--porcelain"), status); assert.equal(git("diff", "--cached"), cached); assert.equal(git("rev-parse", "HEAD"), head); assert.equal(git("branch", "--show-current"), branch);
  writeFileSync(join(repo, "a.txt"), "after\nadded\n"); writeFileSync(join(repo, "new.txt"), "new\n"); unlinkSync(join(repo, "deleted.txt"));
  const changes = await checkpoints.finishCheckpoint(checkpoint); assert.equal(changes.fileCount, 3); assert.equal(changes.added, 3); assert.equal(changes.removed, 2);
  assert((await checkpoints.checkpointDiff("git-unit", "turn-one")).files.find((f) => f.path === "a.txt").diff.includes("+added"));
  await checkpoints.restoreCheckpoint("git-unit", ["turn-one"]);
  assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "before\n"); assert(existsSync(join(repo, "deleted.txt"))); assert(!existsSync(join(repo, "new.txt"))); assert.equal(readFileSync(join(repo, "untracked.txt"), "utf8"), "untracked\n"); assert.equal(git("diff", "--cached"), cached);
  console.log("PASS git checkpoint: staged/unstaged/untracked capture leaves index/HEAD/branch/worktree unchanged; diff counts and restoration are real");

  writeFileSync(join(work, "changed.txt"), "before\n");
  await checkpoints.beginCheckpoint("recover-unit", "same-turn", work);
  writeFileSync(join(work, "changed.txt"), "partial native output\n");
  const recovered = await checkpoints.beginCheckpoint("recover-unit", "same-turn", work);
  await checkpoints.finishCheckpoint(recovered); await checkpoints.restoreCheckpoint("recover-unit", ["same-turn"]);
  assert.equal(readFileSync(join(work, "changed.txt"), "utf8"), "before\n", "host recovery retains the original durable preimage");
  const changed = await complete(await start("pi", "WRITE files")), id = changed.sessionId;
  const changedTurn = journal(id).turns.at(-1); assert.equal(changedTurn.changes.fileCount, 2);
  const preview = await submit(id, "undo", { targetTurnId: changedTurn.turnId }); assert(preview.requiresConfirmation); assert.equal(readFileSync(join(work, "changed.txt"), "utf8"), "after\nadded\n");
  await submit(id, "undo", { targetTurnId: changedTurn.turnId, confirmed: true }); assert.equal(readFileSync(join(work, "changed.txt"), "utf8"), "before\n"); assert(!existsSync(join(work, "new.txt")));
  const second = await complete(await start("pi", "WRITE files again", { sessionId: id }));
  const fork = await submit(id, "fork", { targetTurnId: changedTurn.turnId }); assert(fork.forkSessionId); assert.equal(store.getSessionMeta(fork.forkSessionId).forkedFromSessionId, id);
  assert.equal(journal(fork.forkSessionId).turns.length, 1); assert(store.getSessionMeta(fork.forkSessionId).pendingHistoryReplay);
  await complete(await start("pi", "new branch", { sessionId: fork.forkSessionId }));
  assert.notEqual(store.getSessionMeta(fork.forkSessionId).nativeSessionId, store.getSessionMeta(id).nativeSessionId);
  await submit(id, "rewind", { targetTurnId: second.turnId, confirmed: true });
  assert.equal((await buildSingleDetail(id)).session.turns.length, 1); assert.equal(readFileSync(join(work, "changed.txt"), "utf8"), "before\n");
  const resumed = await complete(await start("pi", "after rewind", { sessionId: id })); assert.notEqual(resumed.turnId, second.turnId);
  await submit(id, "compact"); assert.equal(journal(id).compactions.length, 1);
  const codex = await complete(await start("codex", "codex fork first"));
  const nativeFork = await submit(codex.sessionId, "fork", { targetTurnId: codex.turnId });
  await complete(await start("codex", "native fork next", { sessionId: nativeFork.forkSessionId }));
  const forkCall = wire().find((r) => r.sessionId === nativeFork.forkSessionId && r.frame?.method === "thread/fork"); assert.equal(forkCall.frame.params.lastTurnId, journal(codex.sessionId).turns[0].nativeTurnId);
  assert.notEqual(store.getSessionMeta(nativeFork.forkSessionId).nativeSessionId, store.getSessionMeta(codex.sessionId).nativeSessionId);
  const parent = await complete(await start("opencode", "retained native fork history"));
  const portable = await submit(parent.sessionId, "fork", { targetTurnId: parent.turnId });
  process.env.CLEF_C_BAD_HANDSHAKE = "1";
  await complete(await start("opencode", "fork message after native incompatibility", { sessionId: portable.forkSessionId }));
  delete process.env.CLEF_C_BAD_HANDSHAKE;
  assert.equal(store.getSessionMeta(portable.forkSessionId).capabilities.transport, "exec");
  assert(readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").map(JSON.parse).find((c) => c.session === portable.forkSessionId).prompt.includes("retained native fork history"));
  console.log("PASS nongit checkpoints, confirmation-before-restore, undo/rewind file recovery and view truncation, fork association/history/native boundary, compact and new context replay");
  await shutdown();
  assert(store.deleteBridgeSession(id)); assert(!existsSync(join(checkpoints.CHECKPOINTS_DIR, id)));
} finally {
  await shutdown(); const supervisor = store.readJsonSafe(join(runtime.HOSTS_DIR, "supervisor.json"), {}); if (store.isPidAlive(supervisor.pid)) process.kill(supervisor.pid, "SIGTERM");
  server.closeAllConnections(); await new Promise((r) => server.close(r));
}
