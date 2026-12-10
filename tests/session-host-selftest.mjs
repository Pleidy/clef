#!/usr/bin/env node
/** Phase B: recorded native protocols and isolated lifecycle fault injection. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { installResidentClis } from "./fixtures/resident-environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";
const root = mkdtempSync(join(os.tmpdir(), "clef-session-host-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_UPDATER_DISABLED: "1", AGENT_BRIDGE_ROLE: "", CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", CLEF_READ_ONLY: "0", CLEF_SESSION_HOST: "" });
installResidentClis(root);
const reserve = createServer(); await new Promise((r) => reserve.listen(0, "127.0.0.1", r)); process.env.AGENT_BRIDGE_PORT = String(reserve.address().port); await new Promise((r) => reserve.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs"), runtime = await import("../core/session-runtime.mjs"), commands = await import("../core/session-commands.mjs");
const { server, buildSingleDetail } = await import("../monitor/server.mjs"); await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, label, ms = 20000) => { const deadline = Date.now() + ms; while (Date.now() < deadline) { if (await fn()) return; await sleep(25); } throw Error(`${label}; state=${JSON.stringify(Object.values(runtime.hosts()).map(({ sessionId, pid, status, reason }) => ({ sessionId, pid, status, reason })))}`); };
const journal = store.readSessionCommands;
const wire = () => existsSync(join(process.env.CLEF_FIXTURE_DIR, "resident-wire.jsonl")) ? readFileSync(join(process.env.CLEF_FIXTURE_DIR, "resident-wire.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
const live = store.readLiveState;
const complete = async (result) => { assert(result.ok, result.error); await until(() => live(result.sessionId)?.turnId === result.turnId && live(result.sessionId)?.status === "completed", "turn complete"); return result; };
const start = (provider, prompt, extra = {}) => runner.startWorkerSession({ provider, prompt, cwd: root, taskIntent: "analysis", role: "master", ...extra });
const submit = (id, type, extra = {}) => commands.submitSessionCommand({ sessionId: id, clientMessageId: crypto.randomUUID(), type, ...extra }, { waitForDispatch: true });
const receipt = async (id, key) => until(() => ["delivered", "rejected", "unknown"].includes(journal(id).commands.find((c) => c.clientMessageId === key)?.status), "receipt");
const stopHosts = async () => {
  for (const entry of Object.values(runtime.hosts())) if (store.isPidAlive(entry.pid)) runtime.hostControl(entry.sessionId, { type: "shutdown" });
  await until(() => Object.values(runtime.hosts()).every((h) => !runtime.isHostPid(h.pid, h.sessionId)), "hosts shutdown");
};
store.writeSettings({ providers: Object.fromEntries(["codex", "claude", "antigravity"].map((id) => [id, { enabled: true, modelProfiles: [{ id: "default", alias: "默认", model: "fixture-model", effort: "low", permissionMode: "auto", fast: false, guardrails: { enabled: false, text: "" } }] }])) });
assert.deepEqual(store.readSettings().residentSessions, { enabled: true, idleMinutes: 10, maxSessions: 8 });
let client, terminal, monitor, remembered;
try {
  // These conversations replay sanitized frames recorded from real CLIs.
  const recorded = async (provider, scenario, extra = {}) => {
    process.env.CLEF_NATIVE_REPLAY = "1";
    try { return await start(provider, `REPLAY ${scenario}`, extra); }
    finally { delete process.env.CLEF_NATIVE_REPLAY; }
  };
  const events = (id) => readFileSync(store.eventsPath(id), "utf8").trim().split("\n").map(JSON.parse);
  const decide = async (id, decision) => {
    await until(() => journal(id).turns.at(-1)?.approvals?.some((a) => a.status === "pending"), "recorded approval");
    const approval = journal(id).turns.at(-1).approvals.find((a) => a.status === "pending");
    assert(!approval.automatic, "interactive request must reach the user");
    const result = await submit(id, "approve", { approvalId: approval.approvalId, decision }); await receipt(id, result.clientMessageId);
  };
  const recordedCodex = await complete(await recorded("codex", "first")), recordedId = recordedCodex.sessionId;
  const recordedPid = runtime.hosts()[recordedId].cliPid;
  assert(journal(recordedId).turns[0].nativeTurnId);
  for (let i = 0; i < 2; i++) assert.equal((await buildSingleDetail(recordedId)).session.turns.length, 1, "native first turn merged by persisted turn ID, including refresh");
  await complete(await recorded("codex", "next", { sessionId: recordedId }));
  assert.equal((await buildSingleDetail(recordedId)).session.turns.length, 2);
  const expiredInjection = crypto.randomUUID();
  store.appendEvent(recordedId, { type: "command.accepted", clientMessageId: expiredInjection, commandType: "send", content: { prompt: "turn already completed", inject: true, injectTurnId: journal(recordedId).turns.at(-1).turnId } });
  await receipt(recordedId, expiredInjection);
  assert.equal(journal(recordedId).commands.find((c) => c.clientMessageId === expiredInjection).status, "rejected");
  assert.equal(runtime.hosts()[recordedId].cliPid, recordedPid, "a late injection is rejected without terminating the resident host");
  const { getDescriptor } = await import("../adapters/index.mjs");
  const descriptor = getDescriptor("codex"), readTimeline = descriptor.liveTimeline;
  const nativeHistory = readTimeline(store.getSessionMeta(recordedId).nativeSessionId);
  assert.equal(nativeHistory.turns[0].clientUserMessageId, journal(recordedId).turns[0].clientMessageId, "native rollout uses UserMessage.client_id");
  try {
    descriptor.liveTimeline = () => ({ ...nativeHistory, turns: [nativeHistory.turns[0]] });
    store.upsertSessionMeta("recorded-client-fallback", { provider: "codex", nativeSessionId: store.getSessionMeta(recordedId).nativeSessionId, cwd: root, status: "completed" });
    const clientMessageId = nativeHistory.turns[0].clientUserMessageId;
    store.appendEvent("recorded-client-fallback", { type: "command.accepted", clientMessageId, commandType: "send", content: { prompt: "first" } });
    store.appendEvent("recorded-client-fallback", { type: "turn_start", turnId: "clef-first", clientMessageId, provider: "codex", prompt: "first" });
    store.appendEvent("recorded-client-fallback", { type: "turn_complete", turnId: "clef-first", status: "completed" });
    assert.deepEqual((await buildSingleDetail("recorded-client-fallback")).session.turns.map((t) => t.turnId), ["clef-first"], "client UUID fallback works when no turn.native was stored");
  } finally { descriptor.liveTimeline = readTimeline; }
  const injected = await recorded("codex", "injection", { sessionId: recordedId, readOnly: true }); assert(injected.ok);
  await decide(recordedId, "deny");
  const steering = await submit(recordedId, "send", { prompt: "recorded steering" }); await receipt(recordedId, steering.clientMessageId);
  await until(() => live(recordedId)?.status === "completed", "recorded Codex steer");
  assert.equal(journal(recordedId).turns.at(-1).injections.length, 1);
  const interrupt = await recorded("codex", "interrupt", { sessionId: recordedId }); assert(interrupt.ok);
  await decide(recordedId, "deny"); assert((await submit(recordedId, "stop")).ok);
  await until(() => live(recordedId)?.status === "interrupted", "recorded Codex interrupt");
  const continued = await submit(recordedId, "resume"); await receipt(recordedId, continued.clientMessageId);
  await until(() => journal(recordedId).turns.at(-1)?.status === "completed", "recorded Codex continue");
  for (const [scenario, decision] of [["approval-deny", "deny"], ["approval-allow", "once"]]) {
    assert((await recorded("codex", scenario, { sessionId: recordedId })).ok);
    await decide(recordedId, decision); await until(() => live(recordedId)?.status === "completed", scenario);
    assert.equal(journal(recordedId).turns.at(-1).steps.filter((s) => s.kind === "commandExecution").length, 1, "started/completed are one native item");
  }
  const nativeEvents = events(recordedId), commandTurn = journal(recordedId).turns.at(-1);
  assert.equal(nativeEvents.filter((e) => e.type === "action" && e.turnId === commandTurn.turnId).length, 1);
  assert.equal(nativeEvents.filter((e) => e.type === "action.updated" && e.turnId === commandTurn.turnId).length, 1);
  assert.equal(commandTurn.steps.find((s) => s.kind === "commandExecution").outputPreview, "APPROVAL");
  assert.equal(nativeEvents.filter((e) => e.type === "process.started").length, 1);
  assert.equal(nativeEvents.filter((e) => e.type === "queue.resumed").length, 0, "empty queue never emits queue.resumed");
  assert.equal(runtime.hosts()[recordedId].cliPid, recordedPid);
  assert.equal((await buildSingleDetail(recordedId)).session.turns.length, journal(recordedId).turns.length);
  console.log("PASS recorded ocgo/DeepSeek app-server: native ID/client UUID history dedup, steer, interrupt/continue, approvals, single command step and quiet process/queue events");

  const claudeFirst = await complete(await recorded("claude", "first")), claudeId = claudeFirst.sessionId;
  const claudePid = runtime.hosts()[claudeId].cliPid;
  await complete(await recorded("claude", "next", { sessionId: claudeId }));
  assert.equal(store.getSessionMeta(claudeId).capabilities.resume, "replay");
  for (const scenario of ["separate-results", "injection"]) {
    assert((await recorded("claude", scenario, { sessionId: claudeId })).ok);
    await until(() => live(claudeId)?.status === "running" && live(claudeId)?.currentStep?.kind === (scenario === "injection" ? "commandExecution" : "thinking"), `Claude ${scenario} input`);
    const injection = await submit(claudeId, "send", { prompt: "recorded Claude injection" }); await receipt(claudeId, injection.clientMessageId);
    await until(() => live(claudeId)?.status === "completed", `Claude ${scenario} complete`);
    const turn = journal(claudeId).turns.at(-1);
    assert.equal(turn.injections.length, 1);
    assert.match(turn.finalMessage, scenario === "injection" ? /1 2 3 4 5 6 7 8 9 10 DONE/ : /SECOND/);
    if (scenario === "separate-results") assert.equal(events(claudeId).filter((e) => e.turnId === turn.turnId && e.type === "message").length, 2, "both real assistant/result sequences stay in the same Clef turn");
  }
  assert((await recorded("claude", "interrupt", { sessionId: claudeId })).ok);
  await until(() => live(claudeId)?.currentStep?.kind === "commandExecution", "Claude command before interrupt");
  assert((await submit(claudeId, "stop")).ok); await until(() => live(claudeId)?.status === "interrupted", "recorded Claude stop");
  const replay = await submit(claudeId, "resume"); await receipt(claudeId, replay.clientMessageId);
  await until(() => live(claudeId)?.status === "completed", "recorded Claude replay");
  assert.equal(runtime.hosts()[claudeId].cliPid, claudePid, "replay keeps the same stream-json process");
  assert.equal(journal(claudeId).turns.at(-1).commandType, "resume");
  assert(!journal(claudeId).commands.some((c) => ["rejected", "unknown"].includes(c.status)));
  assert(wire().filter((r) => r.sessionId === claudeId && r.direction === "in").some((r) => r.frame.type === "user" && JSON.stringify(r.frame).includes(commands.CONTINUE_PROMPT)));
  for (const permissionMode of ["ask", "auto-review"]) {
    const approval = await recorded("claude", "approval-allow", { permissionMode, readOnly: true }); assert(approval.ok, approval.error);
    await decide(approval.sessionId, "once"); await until(() => live(approval.sessionId)?.status === "completed", "git init accepted");
    assert.equal(journal(approval.sessionId).turns.at(-1).approvals[0].input.command, "git init");
  }
  const deniedClaude = await recorded("claude", "approval-deny", { readOnly: true }); assert(deniedClaude.ok);
  await decide(deniedClaude.sessionId, "deny"); await until(() => live(deniedClaude.sessionId)?.status === "completed", "recorded Claude deny");
  console.log("PASS recorded stream-json: separate/coalesced injection results, same-process replay, accept-edits/readonly approvals and explicit denial");
  const { NativeTransport } = await import("../core/session-protocols.mjs");
  const { classifyToolOperation } = await import("../core/policy.mjs");
  const nativeApproval = JSON.parse(readFileSync(new URL("fixtures/native-protocol/codex-0.173.0-ocgo.json", import.meta.url))).frames.find((r) => r.frame.method === "item/commandExecution/requestApproval").frame.params;
  assert(!classifyToolOperation("Bash", nativeApproval).risk);
  assert(classifyToolOperation("Bash", { ...nativeApproval, commandActions: [{ ...nativeApproval.commandActions[0], command: "git reset --hard" }] }).risk, "shared hard deny also reads the native unwrapped commandActions");
  const fallbackTransport = Object.create(NativeTransport.prototype); let attempts = 0, replayText;
  Object.assign(fallbackTransport, { provider: "codex", threadId: "recorded", emit() {}, request: async (method, params) => {
    attempts++; if (!params.input.length) throw Object.assign(Error("no interrupted task"), { code: -32000 });
    replayText = params.input[0].text; return { turn: { id: "replay" } };
  } });
  await fallbackTransport.send({ permissionMode: "auto", clientMessageId: "resume" }, { nativeResume: true });
  assert.equal(attempts, 2); assert.equal(replayText, commands.CONTINUE_PROMPT);
  fallbackTransport.request = async () => { throw Object.assign(Error("delivery unknown"), { deliveryUnknown: true }); };
  await assert.rejects(fallbackTransport.send({ permissionMode: "auto" }, { nativeResume: true }), /delivery unknown/);
  await stopHosts();
  for (const provider of ["codex", "claude"]) {
    const first = await complete(await start(provider, `first ${provider}`)), id = first.sessionId;
    const hostPid = live(id).pid, cliPid = runtime.hosts()[id].cliPid;
    assert.equal(store.getSessionMeta(id).capabilities.transport, provider === "codex" ? "app-server" : "stream-json");
    if (provider === "claude") assert(wire().filter((r) => r.sessionId === id && r.frame?.request?.subtype === "initialize").every((r) => !Object.hasOwn(r.frame.request, "hooks")), "omit unconfigured optional hooks instead of sending a non-schema null");
    for (const prompt of ["second", "third"]) await complete(await start(provider, prompt, { sessionId: id }));
    assert.equal(live(id).pid, hostPid); assert.equal(runtime.hosts()[id].cliPid, cliPid);
    assert.equal(journal(id).turns.length, 3); assert.equal(journal(id).commands.filter((c) => c.commandType === "send" && c.status === "delivered").length, 3);
    const held = await start(provider, "HOLD active", { sessionId: id }); assert(held.ok, held.error);
    await until(() => live(id)?.status === "running", "busy");
    const injection = await submit(id, "send", { prompt: "steering input" }); await receipt(id, injection.clientMessageId);
    assert.equal(journal(id).turns.length, 4); assert.equal(journal(id).turns.at(-1).injections.length, 1);
    assert.equal(store.readQueuedMessages(id).length, 0);
    const queued = await submit(id, "send", { prompt: "explicit queue", queue: true }); assert(queued.queued);
    const began = Date.now(); assert((await submit(id, "stop")).ok);
    await until(() => live(id)?.status === "interrupted", "native stop", 2000);
    assert(Date.now() - began < 1000); assert(store.isPidAlive(cliPid)); assert.equal(runtime.hosts()[id].cliPid, cliPid);
    assert(journal(id).queuePaused); assert.equal(store.readQueuedMessages(id).length, 1);
    const resumeQueue = await submit(id, "resume"); await receipt(id, resumeQueue.clientMessageId);
    await until(() => journal(id).commands.find((c) => c.clientMessageId === queued.clientMessageId)?.status === "delivered" && live(id)?.status === "completed", "queue restored");
    assert(!journal(id).turns.some((t) => t.clientMessageId === resumeQueue.clientMessageId));
    const holdAgain = await start(provider, "HOLD native continuation", { sessionId: id }); assert(holdAgain.ok);
    await until(() => live(id)?.status === "running", "hold again");
    assert((await submit(id, "stop")).ok); await until(() => live(id)?.status === "interrupted", "stop again");
    const continued = await submit(id, "resume"); await receipt(id, continued.clientMessageId);
    await until(() => journal(id).turns.some((t) => t.clientMessageId === continued.clientMessageId && t.status === "completed"), "native continuation");
    assert.equal(wire().filter((r) => r.sessionId === id && r.direction === "in").some((r) => JSON.stringify(r.frame).includes(commands.CONTINUE_PROMPT)), provider === "claude");
    assert.equal(runtime.hosts()[id].cliPid, cliPid, "continue must keep the resident process");
    assert.equal(journal(id).turns.at(-1).commandType, "resume");
    assert.equal(events(id).filter((e) => e.type === "queue.resumed").length, 1, "only the paused non-empty queue produces a resume event");
    const approval = await start(provider, "APPROVE one", { sessionId: id }); assert(approval.ok);
    await until(() => (journal(id).turns.at(-1)?.approvals || []).some((a) => a.status === "pending"), "approval requested");
    const request = journal(id).turns.at(-1).approvals[0];
    assert.equal((await buildSingleDetail(id)).session.pendingApprovals.length, 1);
    const allowed = await submit(id, "approve", { approvalId: request.approvalId, decision: "once" }); await receipt(id, allowed.clientMessageId);
    await until(() => live(id)?.status === "completed", "approval completion"); assert.equal(journal(id).turns.at(-1).approvals[0].decision, "once");
    const riskTurn=await start(provider,"DENY dangerous",{sessionId:id});
    await until(()=>journal(id).turns.at(-1)?.approvals?.some(a=>a.status==="pending"),"risk card");
    const risk=journal(id).turns.at(-1).approvals.find(a=>a.status==="pending");assert(risk.risk);
    await submit(id,"approve",{approvalId:risk.approvalId,decision:"deny"});await complete(riskTurn);
    const denied=journal(id).turns.at(-1).approvals[0];assert.equal(denied.decision,"deny");assert(!denied.automatic);
    for (const decision of ["session", "deny", "turbo"]) {
      const action = await start(provider, `APPROVE ${decision}`); assert(action.ok, action.error);
      await until(() => journal(action.sessionId).turns.at(-1)?.approvals?.some((a) => a.status === "pending"), `approval ${decision}`);
      const request = journal(action.sessionId).turns.at(-1).approvals[0];
      const answer = await submit(action.sessionId, "approve", { approvalId: request.approvalId, decision }); await receipt(action.sessionId, answer.clientMessageId);
      await until(() => live(action.sessionId)?.status === "completed", `approval ${decision} complete`);
      assert.equal(journal(action.sessionId).turns.at(-1).approvals[0].decision, decision);
      assert.equal(store.getSessionMeta(action.sessionId).sessionPermissionMode, "ask");
      assert.equal(journal(action.sessionId).turns.at(-1).permissionEscalated === true, decision === "turbo");
      if (decision === "session") {
        remembered = action.sessionId;
        await complete(await start(provider, "APPROVE remembered", { sessionId: action.sessionId }));
        assert(journal(action.sessionId).turns.at(-1).approvals[0].automatic);
      }
    }
    console.log(`PASS ${provider}: one process / multiple turns, injection, queue pause/resume, native interruption/continuation, approval and shared deny policy`);
  }
  const closingHost = runtime.hosts()[remembered];
  assert(await runtime.shutdownSessionHost(remembered));
  assert.equal(runtime.updateHost(remembered, { status: "failed" }, closingHost), null, "stale watchdog cannot overwrite a released owner's registry entry");
  assert.equal(runtime.spawnSessionHost(store.readJsonSafe(runtime.hostPaths(remembered).job), { recover: true, expectedHost: closingHost }), 0, "stale watchdog snapshot cannot restart an explicitly closed host");
  await complete(await start("claude", "APPROVE restored permission", { sessionId: remembered }));
  assert(journal(remembered).turns.at(-1).approvals[0].automatic);
  console.log("PASS session approval grant survives host/CLI recycle through the durable journal");
  await stopHosts();
  const crash = await start("codex", "CRASH native recovery"); assert(crash.ok);
  await until(() => live(crash.sessionId)?.status === "completed", "CLI crash recovery");
  assert(readFileSync(store.eventsPath(crash.sessionId), "utf8").includes('"host.recovered"'));
  const oldHost = runtime.hosts()[crash.sessionId].pid, oldGeneration = runtime.readLease(crash.sessionId).generation;
  process.kill(oldHost, "SIGKILL");
  await until(() => runtime.hosts()[crash.sessionId]?.pid !== oldHost && runtime.hosts()[crash.sessionId]?.status === "resident", "detached supervisor takeover");
  assert(runtime.readLease(crash.sessionId).generation > oldGeneration);
  const unit = "lease-unit", acquired = runtime.acquireLease(unit);
  assert(acquired); assert.equal(runtime.acquireLease(unit), null);
  runtime.releaseLease(unit, acquired.generation);
  assert.throws(() => runtime.withLease(unit, acquired.generation, () => store.appendEvent(unit, { type: "message", text: "stale" })), /generation/);
  assert(!existsSync(store.eventsPath(unit)));
  console.log("PASS detached supervisor: CLI crash/native recovery, host SIGKILL takeover and generation fencing");

  await stopHosts();
  process.env.CLEF_NATIVE_HOLD_HANDSHAKE = "1";
  const starting = await start("codex", "stop during handshake"); assert(starting.ok);
  await until(() => runtime.hosts()[starting.sessionId]?.cliPid, "handshake process started");
  const stopStart = Date.now(); assert((await submit(starting.sessionId, "stop")).ok);
  await until(() => live(starting.sessionId)?.status === "interrupted", "handshake interrupted", 2000);
  assert(Date.now() - stopStart < 1000);
  assert(!wire().some((r) => r.sessionId === starting.sessionId && r.frame?.method === "turn/start"));
  const noNative = await start("codex", "host dies before native id"); assert(noNative.ok);
  await until(() => runtime.hosts()[noNative.sessionId]?.cliPid, "no native host process");
  process.kill(runtime.hosts()[noNative.sessionId].pid, "SIGKILL");
  await until(() => live(noNative.sessionId)?.status === "failed", "no native crash failure");
  assert.match(live(noNative.sessionId).error, /重试|新建/);
  assert(!wire().some((r) => r.sessionId === noNative.sessionId && r.frame?.method === "turn/start"));
  delete process.env.CLEF_NATIVE_HOLD_HANDSHAKE;
  console.log("PASS handshake stop <1s and host crash without native ID: actionable failure, unknown receipt, no automatic resend");

  await stopHosts();
  process.env.CLEF_NATIVE_BAD_HANDSHAKE = "1";
  const fallback = await complete(await start("codex", "safe fallback")); delete process.env.CLEF_NATIVE_BAD_HANDSHAKE;
  assert.equal(store.getSessionMeta(fallback.sessionId).host.status, "fallback"); assert.match(store.getSessionMeta(fallback.sessionId).host.reason, /握手/);
  assert.equal(wire().filter((r) => r.sessionId === fallback.sessionId && r.direction === "in" && r.frame.method === "turn/start").length, 0);
  assert.equal(journal(fallback.sessionId).turns.length, 1);
  console.log("PASS incompatible Codex handshake: one safe exec fallback, no native turn input and no duplicate turn");

  store.writeSettings({ residentSessions: { maxSessions: 1 } });
  process.env.CLEF_NATIVE_DEFER_IDLE = "1";
  const old = await complete(await start("codex", "old idle"));
  delete process.env.CLEF_NATIVE_DEFER_IDLE;
  await until(() => runtime.hosts()[old.sessionId]?.idle === "unknown", "completed before idle frame");
  writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${old.sessionId}.idle-release`), "1");
  await until(() => runtime.hosts()[old.sessionId]?.idle === "idle", "idle confirmed");
  const recent = await complete(await start("codex", "new LRU"));
  assert.equal(runtime.hosts()[old.sessionId].status, "recycled"); assert.equal(runtime.hosts()[old.sessionId].reason, "capacity");
  assert.equal(runtime.hosts()[recent.sessionId].status, "resident");
  await stopHosts();
  process.env.CLEF_NATIVE_IDLE_UNKNOWN = "1";
  const unknown = await complete(await start("codex", "unknown idle")); delete process.env.CLEF_NATIVE_IDLE_UNKNOWN;
  store.writeSettings({ residentSessions: { idleMinutes: 0.001 } });
  await sleep(1300); assert.equal(runtime.hosts()[unknown.sessionId].status, "resident");
  const capacity = await complete(await start("codex", "no idle slot")); assert.equal(store.getSessionMeta(capacity.sessionId).host.status, "fallback");
  await stopHosts();
  store.writeSettings({ residentSessions: { idleMinutes: 0.001, maxSessions: 8 } });
  const idle = await complete(await start("codex", "recycle idle"));
  await until(() => runtime.hosts()[idle.sessionId].status === "recycled", "idle recycled");
  const nativeId = store.getSessionMeta(idle.sessionId).nativeSessionId;
  await complete(await start("codex", "after recycle", { sessionId: idle.sessionId })); assert.equal(store.getSessionMeta(idle.sessionId).nativeSessionId, nativeId);
  store.writeSettings({ residentSessions: { idleMinutes: 10 } });
  console.log("PASS memory policy: LRU limit, unknown never recycled, idle timeout and transparent native resume");

  await stopHosts();
  const handoff = await complete(await start("codex", "terminal owner"));
  const ticket = await runtime.prepareTerminalTakeover(handoff.sessionId);
  assert.equal(runtime.readLease(handoff.sessionId).owner, "terminal"); assert(!store.isPidAlive(runtime.hosts()[handoff.sessionId].cliPid));
  terminal = spawn(process.execPath, [new URL("../core/session-terminal.mjs", import.meta.url).pathname, handoff.sessionId, ticket], { env: process.env, stdio: "ignore" });
  assert.equal(await new Promise((resolve) => terminal.on("exit", resolve)), 0);
  await until(() => runtime.readLease(handoff.sessionId)?.owner === "chat" && runtime.hosts()[handoff.sessionId]?.status === "resident", "terminal returned lease");
  assert.equal(store.getSessionMeta(handoff.sessionId).nativeSessionId, `native-${handoff.sessionId}`);
  const secondTicket = await runtime.prepareTerminalTakeover(handoff.sessionId);
  terminal = spawn(process.execPath, [new URL("../core/session-terminal.mjs", import.meta.url).pathname, handoff.sessionId, secondTicket], { env: { ...process.env, CLEF_NATIVE_TUI_HOLD: "1" }, stdio: "ignore" });
  await until(() => runtime.readLease(handoff.sessionId)?.pid === terminal.pid && runtime.hosts()[handoff.sessionId]?.cliPid, "terminal wrapper owns native CLI");
  const orphan = runtime.hosts()[handoff.sessionId].cliPid;
  process.kill(terminal.pid, "SIGKILL"); await new Promise((resolve) => terminal.once("exit", resolve));
  await until(() => runtime.readLease(handoff.sessionId)?.owner === "chat" && runtime.hosts()[handoff.sessionId]?.status === "resident", "orphan terminal recovered");
  assert(!store.isPidAlive(orphan));
  const expiredTicket = await runtime.prepareTerminalTakeover(handoff.sessionId), pendingLease = runtime.readLease(handoff.sessionId);
  store.atomicWriteJson(runtime.hostPaths(handoff.sessionId).lease, { ...pendingLease, acquiredAtMs: Date.now() - 121000 });
  await until(() => runtime.readLease(handoff.sessionId)?.owner === "chat" && runtime.hosts()[handoff.sessionId]?.status === "resident", "abandoned takeover recovered");
  assert.equal(runtime.acquireLease(handoff.sessionId, { owner: "terminal", ticket: expiredTicket }), null);
  console.log("PASS terminal handoff: CLI exits before TUI opens, exclusive terminal generation, chat reacquires native session after TUI exit");

  const detached = await start("codex", "HOLD monitor restart"); assert(detached.ok);
  await until(() => live(detached.sessionId)?.status === "running", "active before monitor restart");
  const detachedPid = live(detached.sessionId).pid;
  await new Promise((resolve) => server.close(resolve));
  monitor = spawn(process.execPath, [new URL("../monitor/server.mjs", import.meta.url).pathname], { env: process.env, stdio: "ignore" });
  const base = `http://127.0.0.1:${process.env.AGENT_BRIDGE_PORT}`;
  await until(async () => { try { return (await fetch(base + "/api/health")).ok; } catch { return false; } }, "replacement monitor");
  assert(store.isPidAlive(detachedPid)); assert.equal((await (await fetch(base + `/api/session?id=${detached.sessionId}`)).json()).session.status, "running");
  monitor.kill("SIGTERM"); await new Promise((resolve) => monitor.once("exit", resolve)); monitor = null;
  assert(store.isPidAlive(detachedPid)); await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
  await submit(detached.sessionId, "stop"); await until(() => live(detached.sessionId)?.status === "interrupted", "stop after monitor restart");
  console.log("PASS monitor process exit/restart: detached host and active CLI survive; journal/HTTP projection reconnects");

  const deletion = await complete(await start("codex", "delete resident history"));
  const token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
  const removed = await fetch(base + `/api/delete?id=${deletion.sessionId}`, { method: "POST", headers: { "X-Bridge-Token": token } });
  assert((await removed.json()).ok);
  assert(store.getSessionMeta(deletion.sessionId).deletedUntil > Date.now(), "delete starts a five-second undo window");
  await until(() => !store.getSessionMeta(deletion.sessionId), "soft delete committed"); assert(!runtime.hosts()[deletion.sessionId]); assert(!existsSync(runtime.hostPaths(deletion.sessionId).job));
  console.log("PASS delete completed resident history: release lease/CLI first, remove inbox, no host resurrection");

  client = mcpClient(); await client.request("initialize");
  const mcpStart = toolText(await client.call("agent_start", { provider: "codex", prompt: "MCP resident first", cwd: root, task_intent: "analysis" }));
  const mcpId = mcpStart.match(/session_id: ([\w-]+)/)?.[1]; assert(mcpId, mcpStart);
  await until(() => live(mcpId)?.status === "completed", "MCP native first"); const mcpPid = live(mcpId).pid;
  const mcpReply = toolText(await client.call("agent_reply", { session_id: mcpId, prompt: "MCP resident second" })); assert(!mcpReply.includes("错误"), mcpReply);
  await until(() => journal(mcpId).turns.length === 2 && live(mcpId)?.status === "completed", "MCP native reply");
  assert.equal(live(mcpId).pid, mcpPid); client.close(); client = null; assert(store.isPidAlive(mcpPid));
  console.log("PASS MCP start/reply dispatch commands to one resident host; MCP exit leaves the host alive");

  const proxyId = "fixture-resident-proxy", secret = "fixture-resident-private-key";
  store.writeSettings({ customProviders: [{ id: proxyId, name: "ocgo", enabled: true, protocol: "openai-responses", baseUrl: "https://fixture.invalid/v1", apiKey: secret, defaultDriver: "codex", modelProfiles: [{ id: "default", alias: "默认", model: "fixture-proxy-model", effort: "low", permissionMode: "auto" }], models: [{ id: "fixture-proxy-model" }] }] });
  const proxy = await complete(await start("codex", "proxy resident", { customProviderId: proxyId }));
  assert.equal(store.getSessionMeta(proxy.sessionId).capabilities.transport, "app-server");
  const proxyWire = wire().filter((r) => r.sessionId === proxy.sessionId);
  assert(!JSON.stringify(proxyWire).includes("service_tier")); assert(!JSON.stringify(proxyWire).includes('"serviceTier"')); assert(!JSON.stringify(proxyWire).includes(secret));
  assert(!readFileSync(store.eventsPath(proxy.sessionId), "utf8").includes(secret));
  store.writeSettings({ customProviders: [{ ...store.readSettings().customProviders[0], residentSession: false }] });
  await until(() => runtime.hosts()[proxy.sessionId].status === "recycled", "proxy opt out");
  const proxyExec = await complete(await start("codex", "proxy exec", { customProviderId: proxyId })); assert.equal(store.getSessionMeta(proxyExec.sessionId).capabilities.transport, "exec");
  store.writeSettings({ residentSessions: { enabled: false } }); await stopHosts();
  const disabled = await complete(await start("codex", "global off")); assert.equal(store.getSessionMeta(disabled.sessionId).capabilities.transport, "exec");
  client = mcpClient(); await client.request("initialize"); const tools = await client.request("tools/list"); assert(JSON.stringify(tools).length < 12000); client.close(); client = null;
  console.log("PASS proxies/global opt-out, no proxy fast tier, key-free protocol/logs and MCP tools/list budget");
} finally {
  if (client) await client.close();
  if (monitor?.exitCode === null) monitor.kill("SIGTERM");
  if (terminal?.exitCode === null) terminal.kill("SIGTERM");
  await stopHosts();
  const supervisor = store.readJsonSafe(join(runtime.HOSTS_DIR, "supervisor.json"), {});
  if (store.isPidAlive(supervisor.pid)) process.kill(supervisor.pid, "SIGTERM");
  await new Promise((resolve) => server.close(resolve));
}
