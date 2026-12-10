#!/usr/bin/env node
/** Phase A contracts: temporary state, fake exec transports, journal projection and SSE. */
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient } from "./fixtures/mcp-client.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-chat-foundation-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_UPDATER_DISABLED: "1", AGENT_BRIDGE_ROLE: "", CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", CLEF_READ_ONLY: "0" });
installFakeClis(root);
const reserve = createServer(); await new Promise((r) => reserve.listen(0, "127.0.0.1", r));
process.env.AGENT_BRIDGE_PORT = String(reserve.address().port); await new Promise((r) => reserve.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs");
const { PROVIDER_IDS, getDescriptor } = await import("../adapters/index.mjs");
const { CONTINUE_PROMPT } = await import("../core/session-commands.mjs");
const { reapSnapshot } = await import("../core/process-tree.mjs");
store.writeSettings({ providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: true, modelProfiles: [{ id: "default", alias: "默认", model: "fixture-model", effort: "low", fast: false, permissionMode: "auto", guardrails: { enabled: false, text: "" } }] }])) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, name) => { const end = Date.now() + 45000; while (Date.now() < end) { if (await fn()) return; await sleep(30); } throw Error(name); };
const journal = (id) => store.readSessionCommands(id);
const event = (id, type, payload) => store.appendEvent(id, { type, ...payload });
const command = (id, clientMessageId) => journal(id).commands.find((c) => c.clientMessageId === clientMessageId);
const completed = (id) => until(() => store.readLiveState(id)?.status === "completed", `complete ${id}`);
const calls = () => existsSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl")) ? readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];

const unit = "projection";
event(unit, "turn_start", { turnId: "old", prompt: "old format" }); event(unit, "turn_complete", { turnId: "old", status: "completed" });
const oldBytes = readFileSync(store.eventsPath(unit), "utf8");
event(unit, "command.accepted", { clientMessageId: "one", commandType: "send", content: { prompt: "new intent", queued: false } });
assert.equal(journal(unit).turns.at(-1).status, "pending");
event(unit, "command.accepted", { clientMessageId: "one", commandType: "send", content: { prompt: "duplicate must be ignored" } });
assert.equal(journal(unit).turns.length, 2);
event(unit, "turn_start", { clientMessageId: "one", turnId: "actual", prompt: "new intent" });
event(unit, "process.started", { turnId: "actual" }); event(unit, "command.delivered", { clientMessageId: "one", turnId: "actual" });
assert.equal(journal(unit).turns.length, 2); assert.equal(journal(unit).turns.at(-1).status, "running");
event(unit, "turn_complete", { turnId: "actual", status: "completed" });
assert.equal(journal(unit).turns.at(-1).status, "completed");
event(unit, "command.accepted", { clientMessageId: "bad", commandType: "send", content: { prompt: "rejected intent" } });
event(unit, "command.rejected", { clientMessageId: "bad", error: "fixture failure" });
assert.equal(journal(unit).turns.at(-1).status, "rejected");
event(unit, "command.accepted", { clientMessageId: "uncertain", commandType: "send", content: { prompt: "unknown intent", queued: true } });
assert(store.claimSessionCommand(unit, "uncertain"));
event(unit, "command.unknown", { clientMessageId: "uncertain", error: "no receipt" });
assert.equal(store.claimSessionCommand(unit, "uncertain"), null);
assert(!store.readQueuedMessages(unit).some((q) => q.id === "uncertain"));
assert(readFileSync(store.eventsPath(unit), "utf8").startsWith(oldBytes));
event("queue-window", "turn_start", { turnId: "active", prompt: "keep the active turn visible" });
for (let i = 0; i < 20; i++) event("queue-window", "command.accepted", { clientMessageId: `queued-${i}`, commandType: "send", content: { prompt: `queued ${i}`, queued: true } });
const queueView = store.parseBridgeEventsIncremental(store.eventsPath("queue-window"));
assert(queueView.turns.some((t) => t.turnId === "active")); assert.equal(queueView.turns.filter((t) => t.queued).length, 20);
event("durable-command", "command.accepted", { clientMessageId: "survives-output", commandType: "send", content: { prompt: "retain the pending intent", queued: true } });
const output = JSON.stringify({ type: "message", turnId: "output", text: "x".repeat(90_000) }) + "\n";
appendFileSync(store.eventsPath("durable-command"), output.repeat(120));
execFileSync(process.execPath, ["--input-type=module", "-e", 'const store = await import(process.argv[1]);store.appendEvent("durable-command",{type:"message",turnId:"output",text:"after legacy rotation threshold"});', new URL("../core/store.mjs", import.meta.url).href], { env: process.env });
assert(!existsSync(`${store.eventsPath("durable-command")}.old`));
assert.equal(journal("durable-command").commands[0].clientMessageId, "survives-output");
assert(store.claimSessionCommand("durable-command", "survives-output")); assert.equal(store.claimSessionCommand("durable-command", "survives-output"), null);
console.log("PASS journal v2: old bytes unchanged, accepted→pending, ID reconciliation, completed/rejected/unknown and no unconfirmed replay");

const { server, buildSingleDetail } = await import("../monitor/server.mjs");
await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`, token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = async (path, body) => { const r = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
const send = async (sessionId, clientMessageId, type, extra = {}) => (await post("/api/sessions/command", { sessionId, clientMessageId, type, ...extra })).data;
const settled = (id, key) => until(() => ["delivered", "rejected", "unknown"].includes(command(id, key)?.status), `receipt ${key}`);
const completedCommand = async (id, key) => { await settled(id, key); await until(() => journal(id).turns.some((t) => t.clientMessageId === key && t.status === "completed") && store.readLiveState(id)?.status === "completed", `complete command ${key}`); };
let streamReader, client, modelServer;
const running = new Set();
try {
  const stopTimings = [];
  store.writeSettings({ providers: { opencode: { enabled: true } } });
  for (const provider of ["codex", "antigravity", "opencode"]) {
    const session = await runner.startWorkerSession({ provider, cwd: root, prompt: "FIXTURE_SIGNAL responsive stop", taskIntent: "analysis" });
    assert(session.ok, session.error); running.add(session.sessionId);
    await until(() => existsSync(join(process.env.CLEF_FIXTURE_DIR, `${session.sessionId}.signal-ready`)), "CLI signal handler ready");
    const began = Date.now(); assert(runner.interruptSession(session.sessionId).ok);
    await until(() => store.readLiveState(session.sessionId)?.status === "interrupted", "responsive stop");
    const stopped = store.readLiveState(session.sessionId), stopMs = stopped.completedAtMs - began;
    assert(stopMs < 1000, `${provider}: responsive stop took ${stopMs}ms`);
    const signal = readFileSync(join(process.env.CLEF_FIXTURE_DIR, "signals.jsonl"), "utf8").trim().split("\n").map(JSON.parse).find((s) => s.session === session.sessionId);
    assert.equal(signal.signal, provider === "codex" ? "SIGTERM" : "SIGINT");
    assert(!store.isPidAlive(calls().find((c) => c.session === session.sessionId).pid));
    assert(!readFileSync(store.eventsPath(session.sessionId), "utf8").includes('"fallback":true'));
    stopTimings.push({ provider, signal: signal.signal, stopMs, afterSignalMs: stopped.completedAtMs - signal.ts });
  }
  const unresponsive = await runner.startWorkerSession({ provider: "opencode", cwd: root, prompt: "FIXTURE_SIGNAL_IGNORE", taskIntent: "analysis" });
  assert(unresponsive.ok); running.add(unresponsive.sessionId);
  await until(() => existsSync(join(process.env.CLEF_FIXTURE_DIR, `${unresponsive.sessionId}.signal-ready`)), "unresponsive OpenCode ready");
  const stopStart = Date.now(); assert(runner.interruptSession(unresponsive.sessionId).ok);
  await until(() => store.readLiveState(unresponsive.sessionId)?.status === "interrupted", "OpenCode escalation completed");
  const stopMs = store.readLiveState(unresponsive.sessionId).completedAtMs - stopStart;
  assert(stopMs < 1000, `OpenCode ignored INT/TERM but took ${stopMs}ms`);
  const ignoredSignals = readFileSync(join(process.env.CLEF_FIXTURE_DIR, "signals.jsonl"), "utf8").trim().split("\n").map(JSON.parse).filter((s) => s.session === unresponsive.sessionId);
  assert.deepEqual(ignoredSignals.map((s) => s.signal), ["SIGINT", "SIGTERM"]);
  assert(!store.isPidAlive(calls().find((c) => c.session === unresponsive.sessionId).pid));
  assert(!readFileSync(store.eventsPath(unresponsive.sessionId), "utf8").includes('"fallback":true'));
  stopTimings.push({ provider: "opencode-ignoring-signals", stopMs });
  const graceStart = Date.now(), escalations = [];
  await reapSnapshot([{ pid: 123 }], { delayMs: 40, retryMs: 1, kill: (_pid, signal) => { if (signal === "SIGKILL") escalations.push(Date.now() - graceStart); } });
  assert(escalations.length > 0 && escalations.every((ms) => ms >= 40), "SIGKILL follows the grace period");
  console.log(`PASS stop timing: responsive CLIs finish within 1s; escalation follows grace; ${JSON.stringify(stopTimings)}`);

  const stateId = "real-action-status";
  store.upsertSessionMeta(stateId, { provider: "codex", cwd: root, status: "running", activeTurnId: "state-turn" });
  store.writeLiveState(stateId, { provider: "codex", status: "running", turnId: "state-turn", pid: null, currentStep: { kind: "commandExecution", label: "node fixture.mjs", startedAtMs: Date.now() } });
  event(stateId, "turn_start", { turnId: "state-turn", prompt: "state from events" });
  event(stateId, "action", { turnId: "state-turn", id: "real-action", kind: "commandExecution", label: "node fixture.mjs", status: "running" });
  assert.equal((await buildSingleDetail(stateId)).session.currentStep.kind, "commandExecution");
  event(stateId, "action", { turnId: "state-turn", id: "real-action", kind: "commandExecution", label: "node fixture.mjs", status: "completed" });
  assert.equal((await buildSingleDetail(stateId)).session.currentStep.kind, "running", "tool completion changes the phase immediately to in-progress (not thinking); no 10s retention timer");
  store.writeLiveState(stateId, { ...store.readLiveState(stateId), status: "completed" }); store.upsertSessionMeta(stateId, { status: "completed" });

  const initial = (await post("/api/start", { provider: "codex", prompt: "foundation initial", cwd: root, asMaster: true })).data;
  assert(initial.ok, initial.error); assert.equal(store.getSessionMeta(initial.sessionId).sessionRole, "master"); const id = initial.sessionId; running.add(id); await completed(id);
  assert.equal(journal(id).turns.length, 1); assert.equal(journal(id).commands[0].status, "delivered");
  const firstId = journal(id).commands[0].clientMessageId;
  assert.equal(journal(id).turns[0].clientMessageId, firstId);

  const response = await fetch(`${base}/api/stream?sessionId=${id}`); assert(response.headers.get("content-type").includes("text/event-stream"));
  streamReader = response.body.getReader(); let buffer = "", sequence = "";
  const packet = async (name, predicate = () => true) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        const type = block.match(/^event: (.+)$/m)?.[1], data = block.match(/^data: (.+)$/m)?.[1];
        sequence = block.match(/^id: (.+)$/m)?.[1] || sequence;
        if (type === name && data) { const value = JSON.parse(data); if (predicate(value)) return value; }
      }
      const next = await Promise.race([streamReader.read(), sleep(10000).then(() => { throw Error("SSE packet timeout"); })]);
      if (next.done) throw Error("SSE closed"); buffer += new TextDecoder().decode(next.value);
    }
    throw Error(`SSE ${name}`);
  };
  await packet("reset"); await packet("projection", (data) => data.sessionId === id && data.reset);
  assert((await send(id, "dedup", "send", { prompt: "one command exactly once" })).ok);
  assert((await send(id, "dedup", "send", { prompt: "one command exactly once" })).duplicate);
  const delta = await packet("projection", (data) => data.turns.some((t) => t.clientMessageId === "dedup"));
  assert(!delta.reset); assert(!delta.turns.some((t) => t.clientMessageId === firstId), "delta excludes unchanged historical turns");
  await completedCommand(id, "dedup");
  assert.equal(calls().filter((c) => c.prompt.includes("one command exactly once")).length, 1);
  await streamReader.cancel(); streamReader = null;
  const reconnect = await fetch(`${base}/api/stream?sessionId=${id}`, { headers: { "Last-Event-ID": sequence } });
  streamReader = reconnect.body.getReader(); buffer = "";
  assert.equal((await packet("reset")).reconnect, true); assert((await packet("projection")).reset);
  await streamReader.cancel(); streamReader = null;
  console.log("PASS command API/SSE: synchronous acceptance, idempotency, process delivery, initial snapshot, turn delta and reconnect reset");

  const gated = await runner.startWorkerSession({ provider: "codex", cwd: root, prompt: "FIXTURE_GATE external foundation", masterSessionId: "external-foundation", taskIntent: "analysis" });
  assert(gated.ok, gated.error); running.add(gated.sessionId);
  await until(() => store.readLiveState(gated.sessionId)?.status === "running", "gated running");
  await send(gated.sessionId, "queued-one", "send", { prompt: "queued original", model: "queued-model" });
  await until(() => store.readQueuedMessages(gated.sessionId).some((q) => q.id === "queued-one"), "external child can queue");
  await send(gated.sessionId, "edit-one", "queue-edit", { targetId: "queued-one", prompt: "queued edited" }); await settled(gated.sessionId, "edit-one");
  assert.equal(store.readQueuedMessages(gated.sessionId)[0].prompt, "queued edited");
  assert.equal((await buildSingleDetail(gated.sessionId)).session.collaborationTurns.find((t) => t.clientMessageId === "queued-one").queued, true);
  await send(gated.sessionId, "queued-two", "send", { prompt: "remove this" });
  await send(gated.sessionId, "remove-two", "queue-remove", { targetId: "queued-two" }); await settled(gated.sessionId, "remove-two");
  assert(!store.readQueuedMessages(gated.sessionId).some((q) => q.id === "queued-two"));
  const stopped = (await post(`/api/interrupt?id=${gated.sessionId}`, {})).data;
  assert(stopped.ok && !stopped.needsConfirm); await until(() => store.readLiveState(gated.sessionId)?.status === "interrupted", "manual stop");
  assert(journal(gated.sessionId).queuePaused); assert((await runner.drainSessionQueue(gated.sessionId)).paused);
  assert(!calls().some((c) => c.prompt.includes("queued edited")));
  await send(gated.sessionId, "resume-queue", "resume"); await completed(gated.sessionId);
  assert.equal(command(gated.sessionId, "resume-queue").status, "delivered");
  assert(!journal(gated.sessionId).turns.some((t) => t.clientMessageId === "resume-queue"), "queue resume is a control command, not a turn");
  assert(calls().some((c) => c.prompt.includes("queued edited") && c.args.includes("queued-model")));
  assert(!store.readQueuedMessages(gated.sessionId).length);
  console.log("PASS queue: external child enabled, snapshot/edit/remove, stop pauses, resume drains without duplicate or automatic replay");

  const immediate = await runner.startWorkerSession({ provider: "codex", cwd: root, prompt: "FIXTURE_GATE interrupt for queued send-now", taskIntent: "analysis" });
  assert(immediate.ok, immediate.error); running.add(immediate.sessionId);
  await until(() => store.readLiveState(immediate.sessionId)?.status === "running", "send-now fixture running");
  await send(immediate.sessionId, "send-now-item", "send", { prompt: "send this queued item immediately" });
  await send(immediate.sessionId, "send-now-control", "queue-send-now", { targetId: "send-now-item" });
  await completedCommand(immediate.sessionId, "send-now-item");
  assert.equal(command(immediate.sessionId, "send-now-control").status, "delivered");
  assert.equal(calls().filter((c) => c.session === immediate.sessionId && c.prompt.includes("send this queued item immediately")).length, 1);

  const priority = await runner.startWorkerSession({ provider: "codex", cwd: root, prompt: "FIXTURE_GATE Cmd Enter priority", taskIntent: "analysis" });
  assert(priority.ok, priority.error); running.add(priority.sessionId);
  await until(() => store.readLiveState(priority.sessionId)?.status === "running", "priority fixture running");
  await send(priority.sessionId, "older-queue", "send", { prompt: "older queued message" });
  await send(priority.sessionId, "priority-send", "send", { prompt: "Cmd Enter priority message", immediate: true });
  await completedCommand(priority.sessionId, "priority-send"); await completedCommand(priority.sessionId, "older-queue");
  assert.deepEqual(calls().filter((c) => c.session === priority.sessionId).slice(1).map((c) => c.prompt.split("\n").at(-1)), ["Cmd Enter priority message", "older queued message"]);

  let requests = 0;
  modelServer = createHttpServer((req, res) => {
    req.resume(); requests++;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write('data: {"choices":[{"delta":{"content":"fixture direct"}}]}\n\n');
    if (requests > 1) res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise((r) => modelServer.listen(0, "127.0.0.1", r));
  const secret = "fixture-only-direct-key";
  store.writeSettings({ customProviders: [{ id: "direct-foundation", name: "Direct fixture", runMode: "direct", protocol: "openai-chat", defaultDriver: "codex", baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`, apiKey: secret, modelProfiles: store.readSettings().providers.codex.modelProfiles }] });
  const direct = (await post("/api/start", { provider: "direct", customProviderId: "direct-foundation", prompt: `direct initial ${secret}`, asMaster: true })).data;
  assert(direct.ok, direct.error); running.add(direct.sessionId);
  await until(() => requests === 1, "direct request reached fixture");
  await send(direct.sessionId, "direct-queued", "send", { prompt: "direct queued" });
  await until(() => store.readQueuedMessages(direct.sessionId).length === 1, "direct can queue");
  assert((await post(`/api/interrupt?id=${direct.sessionId}`, {})).data.ok);
  await until(() => store.readLiveState(direct.sessionId)?.status === "interrupted", "direct stopped");
  assert(journal(direct.sessionId).queuePaused); await send(direct.sessionId, "direct-resume", "resume");
  await completed(direct.sessionId); assert.equal(requests, 2);
  assert(!readFileSync(store.eventsPath(direct.sessionId), "utf8").includes(secret));
  assert.equal((await buildSingleDetail(direct.sessionId)).session.capabilities.interrupt, "abort");
  modelServer.closeAllConnections(); await new Promise((r) => modelServer.close(r)); modelServer = null;
  console.log("PASS direct API: same command/queue/pause/resume path, truthful HTTP capabilities and no key in journal");

  for (const native of ["", "fixture-existing-native"]) {
    const sessionId = native ? "native-resume" : "early-resume";
    store.upsertSessionMeta(sessionId, { provider: "codex", cwd: root, status: "interrupted", sessionRole: "worker", rootSessionId: sessionId, permissionMode: "auto", nativeSessionId: native });
    store.writeLiveState(sessionId, { sessionId, provider: "codex", status: "interrupted", turnId: "old" });
    event(sessionId, "turn_start", { turnId: "old", prompt: "original interrupted question" }); event(sessionId, "turn_complete", { turnId: "old", status: "interrupted" });
    await send(sessionId, `resume-${native || "early"}`, "resume"); running.add(sessionId); await completed(sessionId);
    const invocation = calls().filter((c) => c.session === sessionId).at(-1);
    assert(invocation.prompt.includes(native ? CONTINUE_PROMPT : "original interrupted question"));
    assert.equal(invocation.args.includes("resume"), Boolean(native));
    assert.equal(journal(sessionId).turns.at(-1).commandType, "resume");
  }
  const retryId = "native-resume", retryTurn = journal(retryId).turns.at(-1).turnId;
  await send(retryId, "turbo-retry", "send", { retryTurnId: retryTurn }); await completedCommand(retryId, "turbo-retry");
  assert.equal(journal(retryId).turns.at(-1).permissionMode, "full-access"); assert.equal(store.getSessionMeta(retryId).sessionPermissionMode, "ask");
  assert.equal(journal(retryId).turns.at(-1).permissionOverrideOnce, true);
  await send(retryId, "normal-after-turbo", "send", { prompt: "normal next turn" }); await completedCommand(retryId, "normal-after-turbo");
  assert.equal(journal(retryId).turns.at(-1).permissionMode, "ask");
  console.log("PASS resume/escalation: native replay, original-prompt replay without native id, resume tag, one-turn turbo and restored automatic permission");

  const descriptor = getDescriptor("codex"), realTimeline = descriptor.liveTimeline, historical = "native-prefix";
  try {
    descriptor.liveTimeline = () => ({ turns: [
      { turnId: "native-old", userMessage: "same words", status: "completed", startedAtMs: 1000, steps: [] },
      { turnId: "native-duplicate", userMessage: "same words", status: "completed", startedAtMs: 2101, steps: [] },
      { turnId: "native-terminal", userMessage: "manual terminal turn", status: "completed", startedAtMs: 5000, steps: [] },
    ] });
    store.upsertSessionMeta(historical, { provider: "codex", nativeSessionId: "fixture-native-prefix", cwd: root, status: "completed" });
    event(historical, "turn_start", { turnId: "old", prompt: "same words", ts: 1000 }); event(historical, "turn_complete", { turnId: "old", status: "completed", ts: 1500 });
    event(historical, "command.accepted", { clientMessageId: "native-dedup", commandType: "send", content: { prompt: "same words" }, ts: 2000 });
    event(historical, "turn_start", { clientMessageId: "native-dedup", turnId: "managed", provider: "codex", prompt: "same words", ts: 2050 });
    event(historical, "process.started", { turnId: "managed", ts: 2100 }); event(historical, "turn_complete", { turnId: "managed", status: "completed", ts: 2200 });
    const projected = (await buildSingleDetail(historical)).session.turns;
    assert.deepEqual(projected.map((t) => t.turnId), ["native-old", "managed", "native-terminal"]);
    assert.equal(projected.filter((t) => t.clientMessageId === "native-dedup").length, 1);
  } finally { descriptor.liveTimeline = realTimeline; }
  const earlyStop = "stopped-before-spawn";
  store.upsertSessionMeta(earlyStop, { provider: "codex", cwd: root, status: "starting", rootSessionId: earlyStop, permissionMode: "auto" });
  event(earlyStop, "command.accepted", { clientMessageId: "early-stop", commandType: "send", content: { prompt: "must never launch", queued: false } });
  store.writeLiveState(earlyStop, { sessionId: earlyStop, status: "completed", turnId: "previous", pid: 1073741823 });
  store.upsertSessionMeta(earlyStop, { status: "completed" });
  assert(runner.interruptSession(earlyStop).ok);
  const lateLaunch = await runner.startWorkerSession({ sessionId: earlyStop, prompt: "must never launch", clientMessageId: "early-stop" });
  assert.equal(lateLaunch.stopped, true); assert.equal(journal(earlyStop).turns.at(-1).status, "interrupted");
  assert(!calls().some((c) => c.session === earlyStop));
  console.log("PASS native/pre-spawn: native history prefix, client ID dedup with identical prompts, manual terminal tail, stop cancels before CLI launch");

  const orphan = "uncertain-owner";
  store.upsertSessionMeta(orphan, { provider: "codex", cwd: root, status: "completed" });
  event(orphan, "command.accepted", { clientMessageId: "orphan", commandType: "send", content: { prompt: "do not replay", queued: true } });
  event(orphan, "command.dispatching", { clientMessageId: "orphan", ownerPid: 1073741823 });
  runner.reconcileCommandDeliveries(orphan); assert.equal(command(orphan, "orphan").status, "unknown");
  assert.equal(store.claimSessionCommand(orphan, "orphan"), null);
  const info = await (await fetch(base + "/api/bridge-info")).json();
  for (const provider of PROVIDER_IDS) {
    assert.equal(info.capabilities[provider].transport, "exec"); assert.equal(info.capabilities[provider].steering, "queue");
    for (const key of ["interrupt", "resume", "approvals", "rewind", "fork", "compact", "contextUsage", "imagePrompts"]) assert(Object.hasOwn(info.capabilities[provider], key));
    assert.deepEqual((await buildSingleDetail(id)).session.capabilities, getDescriptor("codex").capabilities, "home directories never enable file tracking");
  }
  client = mcpClient(); const tools = await client.request("tools/list"); assert(JSON.stringify(tools).length < 12000); client.close(); client = null;
  console.log("PASS capability/ownership: truthful exec skeleton, session+bridge-info propagation, dead delivery owner→unknown, unchanged MCP schema budget");
} finally {
  await streamReader?.cancel(); client?.close();
  for (const id of running) if (store.isTurnActive(store.readLiveState(id), store.getSessionMeta(id)).active) runner.interruptSession(id);
  modelServer?.closeAllConnections(); if (modelServer) await new Promise((r) => modelServer.close(r));
  server.closeAllConnections(); await new Promise((r) => server.close(r));
}
