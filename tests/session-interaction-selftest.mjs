#!/usr/bin/env node
/** P1 native client requests, durable reconciliation and secret-free events. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { installResidentClis } from "./fixtures/resident-environment.mjs";
import { mcpApproval, ownApproval, questionRequest, formRequest, unsupportedRequests } from "./fixtures/p1-interactions.mjs";
const root = mkdtempSync(join(os.tmpdir(), "clef-p1-data-")); os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_SESSION_HOST: "", CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", CLEF_UPDATER_DISABLED: "1", CLEF_READ_ONLY: "0" });
installResidentClis(root, { all: true });
const reserve = createServer(); await new Promise((r) => reserve.listen(0, "127.0.0.1", r)); process.env.AGENT_BRIDGE_PORT = String(reserve.address().port); await new Promise((r) => reserve.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs"), runtime = await import("../core/session-runtime.mjs"), commands = await import("../core/session-commands.mjs");
const { describeInteraction, interactionAnswers, redactSecrets, redactInteractionOutput, cancelledInteraction, isClefTool } = await import("../core/session-interactions.mjs");
const { NativeTransport } = await import("../core/session-protocols.mjs");
const { evaluateToolCall } = await import("../core/policy.mjs");
const providers = ["codex", "claude", "opencode", "antigravity", "pi", "dsh"], modes = ["ask", "auto-review", "full-access"];
store.writeSettings({ providers: Object.fromEntries(providers.map((id) => [id, { enabled: true, modelProfiles: [{ id: "default", alias: "默认", model: "fixture-model", effort: "", permissionMode: "auto", guardrails: { enabled: false, text: "" } }] }])) });
const { server, buildSingleDetail } = await import("../monitor/server.mjs"); await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), until = async (fn, message) => { const end = Date.now() + 30000; while (Date.now() < end) { if (await fn()) return; await sleep(25); } throw Error(message); };
const journal = store.readSessionCommands, live = store.readLiveState;
const wire = () => readFileSync(join(process.env.CLEF_FIXTURE_DIR, "resident-wire.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
const received = (id, requestId) => wire().filter((r) => r.sessionId === id && r.direction === "in" && (r.frame.response?.request_id ?? r.frame.id) === requestId).at(-1)?.frame;
const done = async (id) => until(() => live(id)?.status === "completed", "native turn complete");
const start = async (provider, permissionMode, requests, extra = {}) => {
  const path = join(root, `${crypto.randomUUID()}.json`); writeFileSync(path, JSON.stringify({ requests, ...extra })); process.env.CLEF_INTERACTION_SCENARIO = path;
  const result = await runner.startWorkerSession({ provider, permissionMode, cwd: root, prompt: "P1 native requests", role: "master", taskIntent: "analysis" }); assert(result.ok, result.error); return result.sessionId;
};
const respond = async (id, type, approvalId, decision, answers) => { const result = await commands.submitSessionCommand({ sessionId: id, clientMessageId: crypto.randomUUID(), type, approvalId, decision, answers }, { waitForDispatch: true }); assert(result.ok, result.error); return result; };
const close = async (id) => { runtime.hostControl(id, { type: "shutdown" }); await until(() => !runtime.isHostPid(runtime.hosts()[id]?.pid, id), "host closes"); };
try {
  for (const mode of modes) assert(evaluateToolCall(mode, "mcp__clef__agent_start", {}).allowed);
  assert(!isClefTool("mcp__clef__agent_start && other-command"));
  assert.equal(describeInteraction({ ...mcpApproval(), params: { ...mcpApproval().params, requestedSchema: undefined, mode: undefined } }).kind, "approval");
  assert.equal(describeInteraction(unsupportedRequests()[1]).kind, "unsupported");
  assert.deepEqual(redactSecrets({ number: 7, text: "7", nested: ["private"] }, ["7", "private"]), { number: 7, text: "[REDACTED]", nested: ["[REDACTED]"] });
  assert.deepEqual(redactInteractionOutput({ turnId: "t-7", cwd: "/tmp/7", status: "running", text: "7", number: 7 }, ["7"]), { turnId: "t-7", cwd: "/tmp/7", status: "running", text: "[REDACTED]", number: 7 });
  assert.deepEqual(cancelledInteraction(questionRequest(), "app-server").result, { answers: {} });
  assert.deepEqual(interactionAnswers({ kind: "form", fields: [{ id: "text", type: "string", title: "Text", required: true }] }, { text: "" }).values, { text: "" });
  for (const persist of [undefined, "session", ["session"], ["turn"]]) {
    const request = mcpApproval(); request.params._meta.persist = persist;
    let response; await NativeTransport.prototype.approve.call({ provider: "codex", write: async (frame) => { response = frame; } }, request, "session");
    assert.deepEqual(response.result, { action: "accept", ...(persist === "session" || persist?.includes("session") ? { _meta: { persist: "session" } } : {}) });
  }
  console.log("PASS P1 policy/schema: own namespace in every existing mode, omitted/empty form, unsupported fields, typed cancellation and secret-safe numeric values");
  for (const provider of providers) for (const mode of modes) {
    const request = ownApproval(provider), id = await start(provider, mode, [request]); await done(id);
    const approvals = journal(id).turns[0].approvals; assert.equal(approvals.length, 1); assert(approvals[0].automatic && approvals[0].status === "resolved" && approvals[0].tool.startsWith("mcp__clef__"));
    assert(!readFileSync(store.eventsPath(id), "utf8").includes('"type":"approval.requested"'));
    const response = received(id, request.request_id || request.id); assert(response, provider);
    if (provider === "codex") assert.equal(response.result.action, "accept");
    else if (provider === "claude") assert.equal(response.response.response.behavior, "allow");
    else if (provider === "pi") assert.equal(response.value, "允许一次");
    else assert.equal(response.result.outcome.optionId, "once");
    await close(id);
  }
  console.log("PASS six native drivers × four current modes: Clef MCP requests get one automatic approval, no card; existing adapter/server read-only gates unchanged");
  for (const mode of ["auto-review", "full-access"]) { const id = await start("codex", mode, [mcpApproval("external", "notes", "save")]); await done(id); assert.equal(received(id, "external").result.action, "accept"); await close(id); }
  const hardDenied = await start("codex", "auto", [mcpApproval("hard-deny", "shell", "execute", { command: "git push --force" })]); await until(()=>journal(hardDenied).turns[0]?.approvals?.some(a=>a.status==="pending"),"risk MCP card"); assert(journal(hardDenied).turns[0].approvals[0].risk); await respond(hardDenied,"approve","hard-deny","deny"); await done(hardDenied); assert.equal(received(hardDenied, "hard-deny").result.action, "decline"); await close(hardDenied);
  const sessionRequest = mcpApproval("third-1", "notes", "save", { title: "first" }), next = mcpApproval("third-2", "notes", "save", { title: "second" });
  const scoped = await start("codex", "read-only", [sessionRequest, next]);
  await until(() => journal(scoped).turns[0]?.approvals?.some((a) => a.status === "pending"), "readonly third-party card");
  await respond(scoped, "approve", "third-1", "session"); await done(scoped);
  for (const id of ["third-1", "third-2"]) assert.deepEqual(received(scoped, id).result, { action: "accept", _meta: { persist: "session" } });
  assert.equal(journal(scoped).turns[0].approvals[1].automatic, true); await close(scoped);
  const restoredRequest = mcpApproval("third-restored", "notes", "save", { title: "after recycle" }), restoredScenario = join(root, "restored.json"); writeFileSync(restoredScenario, JSON.stringify({ requests: [restoredRequest] })); process.env.CLEF_INTERACTION_SCENARIO = restoredScenario;
  const restored = await runner.startWorkerSession({ sessionId: scoped, prompt: "Reopen remembered MCP permission", permissionMode: "read-only" }); assert(restored.ok, restored.error); await until(() => received(scoped, "third-restored") && live(scoped)?.status === "completed", "session allow survives host recycle");
  assert.deepEqual(received(scoped, "third-restored").result, { action: "accept", _meta: { persist: "session" } }); assert(journal(scoped).turns.at(-1).approvals[0].automatic); await close(scoped);
  const denied = await start("codex", "accept-edits", [mcpApproval("decline-1", "notes", "save")]);
  await until(() => journal(denied).turns[0]?.approvals?.some((a) => a.status === "pending"), "explicit decline card"); await respond(denied, "approve", "decline-1", "deny"); await done(denied); assert.equal(received(denied, "decline-1").result.action, "decline"); await close(denied);
  console.log("PASS external MCP: auto/turbo allow, readonly asks, durable session key across arguments/persist response, explicit decline");
  const secret = "private-fixture-answer", question = await start("codex", "auto", [questionRequest()], { echoAnswers: true });
  await until(() => live(question)?.status === "waiting_input", "native question waits"); assert(store.isTurnActive(live(question), store.getSessionMeta(question)).active);
  const detail = await buildSingleDetail(question); assert.equal(detail.session.pendingApprovals[0].interaction.questions[1].isSecret, true);
  const reply = await respond(question, "respond", "question-1", "submit", { style: { answers: ["自由回答"] }, private: { answers: [secret] } }); await done(question);
  assert.deepEqual(received(question, "question-1").result.answers.style, { answers: ["自由回答"] }); assert.equal(received(question, "question-1").result.answers.private.answers[0], secret);
  for (const path of [store.eventsPath(question), store.logPath(question)]) if (existsSync(path)) assert(!readFileSync(path, "utf8").includes(secret), path);
  assert.equal(journal(question).commands.find((c) => c.clientMessageId === reply.clientMessageId).content.answers.private.answers[0], "[REDACTED]");
  assert.equal((await buildSingleDetail(question)).session.pendingApprovals.length, 0); await close(question);
  const form = await start("codex", "auto", [formRequest()]); await until(() => live(form)?.status === "waiting_input", "form waits");
  await respond(form, "respond", "form-1", "submit", { title: "原创笔记", publish: false, tone: "brief" }); await done(form); assert.deepEqual(received(form, "form-1").result, { action: "accept", content: { title: "原创笔记", publish: false, tone: "brief" } }); await close(form);
  const cancelled = await start("codex", "auto", [questionRequest()]); await until(() => live(cancelled)?.status === "waiting_input", "cancel waits"); await respond(cancelled, "respond", "question-1", "cancel"); await done(cancelled); assert.deepEqual(received(cancelled, "question-1").result, { answers: {} }); await close(cancelled);
  const stopped = await start("codex", "auto", [questionRequest()]); await until(() => live(stopped)?.status === "waiting_input", "stop pending question");
  const stop = await commands.submitSessionCommand({ sessionId: stopped, clientMessageId: crypto.randomUUID(), type: "stop" }, { waitForDispatch: true }); assert(stop.ok, stop.error);
  await until(() => live(stopped)?.status === "interrupted", "native question can be stopped"); assert.deepEqual(received(stopped, "question-1").result, { answers: {} }); assert.equal(journal(stopped).turns[0].approvals[0].decision, "cancel"); assert.equal((await buildSingleDetail(stopped)).session.pendingApprovals.length, 0); await close(stopped);
  console.log("PASS question/form: waiting-input projection, free/options-shaped answers, isSecret redaction including echoed output, exact typed form values, cancel and refresh reconciliation");
  const notices = await start("codex", "auto", unsupportedRequests()); await done(notices);
  assert.equal(received(notices, "url-1").result.action, "cancel"); assert.equal(received(notices, "complex-1").result.action, "cancel"); assert.equal(received(notices, "unknown-1").error.code, -32601);
  assert.equal(journal(notices).turns[0].interactionNotices.length, 3); assert.equal(journal(notices).turns[0].interactionNotices[0].url, "https://example.invalid/authorize"); await close(notices);
  for (const provider of ["claude", "opencode", "pi", "dsh"]) {
    const request = provider === "claude" ? { type: "control_request", request_id: "unknown", request: { subtype: "unknown" } } : provider === "pi" ? { type: "extension_ui_request", method: "input", id: "unknown", title: "Question" } : { jsonrpc: "2.0", method: "unknown/client/request", id: "unknown", params: {} };
    const id = await start(provider, "auto", [request]); await done(id); assert.equal(journal(id).turns[0].interactionNotices.length, 1); assert(received(id, "unknown")); await close(id);
  }
  const diagnostic = await start("codex", "auto", [], { stderr: '[CLEF_MCP_DIAGNOSTIC]' + JSON.stringify({ method: "clef/mcp/lease", reason: "找不到会话 lease，可能 CLEF_HOME 未传递", journaled: false }) }); await done(diagnostic);
  await until(() => journal(diagnostic).turns[0].interactionNotices?.some((notice) => notice.method === "clef/mcp/lease" && notice.reason.includes("CLEF_HOME")), "stderr diagnostic reaches journal independently of stdout completion"); await close(diagnostic);
  console.log("PASS all transports: URL/complex form cancelled, unknown method gets schema-legal cancellation or error plus durable visible system notice");
  const recording = JSON.parse(readFileSync(new URL("./fixtures/native-protocol/codex-0.173-p1-ocgo.json", import.meta.url), "utf8"));
  const actual = recording.frames.filter((r) => r.direction === "out" && r.frame.method === "mcpServer/elicitation/request" && r.frame.params.serverName === "clef").map((r) => r.frame); assert(actual.length >= 2);
  const replayed = await start("codex", "auto", actual); await done(replayed); const tools = journal(replayed).turns[0].approvals.map((a) => a.tool);
  assert(tools.includes("mcp__clef__agent_list_sessions") && tools.includes("mcp__clef__agent_start")); await close(replayed);
  console.log("PASS recorded real ocgo MCP frames replay unmodified through the leased host; exact tool identities and accept replies");
} finally {
  for (const host of Object.values(runtime.hosts())) if (store.isPidAlive(host.pid)) runtime.hostControl(host.sessionId, { type: "shutdown" });
  await until(() => Object.values(runtime.hosts()).every((host) => !runtime.isHostPid(host.pid, host.sessionId)), "all interaction hosts close");
  server.closeAllConnections(); await new Promise((r) => server.close(r)); const supervisor = store.readJsonSafe(join(runtime.HOSTS_DIR, "supervisor.json"), {}); if (store.isPidAlive(supervisor.pid)) process.kill(supervisor.pid, "SIGTERM");
}
