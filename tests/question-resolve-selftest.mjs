#!/usr/bin/env node
/** Question lifecycle with real MCP, HTTP replies and fake CLIs in an isolated state directory. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { createServer } from "node:net";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-question-resolve-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port);
await new Promise((resolve) => reservation.close(resolve));
const store = await import("../core/store.mjs");
const { waitForTargets } = await import("../core/wait.mjs");
const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = async (path, body) => {
  const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn) => {
  for (let n = 0; n < 500; n++) { if (fn()) return; await sleep(20); }
  throw new Error(`Fixture did not finish: ${root}`);
};
const client = (master) => mcpClient({ AGENT_BRIDGE_ROLE: "master", AGENT_BRIDGE_MASTER_SESSION: master,
  CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_CALLER: "codex" });
const owner = client("master-A"), foreign = client("master-B"), anonymous = client("");
const seed = ({ master = "master-A", risk = "normal", completedAtMs = Date.now() - 5000, ...extra } = {}) => {
  const sessionId = randomUUID(), turnId = `question-${randomUUID()}`;
  const questionInfo = { riskLevel: risk, question: "选择处理方式？", options: ["按用户方案继续", "改用另一方案"], ...extra.questionInfo };
  store.upsertSessionMeta(sessionId, { sessionId, provider: "codex", title: "question fixture", cwd: root, masterSessionId: master,
    parentSessionId: master, rootSessionId: sessionId, depth: 1, sessionRole: "worker", status: "waiting_input", activeTurnId: turnId,
    createdAtMs: completedAtMs - 5000, taskIntent: "analysis", questionInfo, completedAtMs });
  store.writeLiveState(sessionId, { sessionId, provider: "codex", turnId, status: "waiting_input", questionInfo, completedAtMs, turnStartedAtMs: completedAtMs - 1000 });
  store.appendEvent(sessionId, { type: "turn_start", turnId, prompt: "question fixture" });
  store.appendEvent(sessionId, { type: "turn_complete", turnId, status: "waiting_input", questionInfo });
  return { sessionId, turnId };
};
try {
  const tools = await owner.request("tools/list");
  assert(tools.tools.some((tool) => tool.name === "agent_resolve_waiting"));
  assert(tools.tools.find((tool) => tool.name === "agent_start").description.includes("agent_resolve_waiting"));
  const own = seed();
  for (const other of [foreign, anonymous]) {
    const result = await other.call("agent_resolve_waiting", { session_id: own.sessionId });
    assert(result.isError); assert.match(toolText(result), /只能结案自己主会话/);
    assert.equal(store.readLiveState(own.sessionId).status, "waiting_input");
  }
  const resolved = await owner.call("agent_resolve_waiting", { session_id: own.sessionId, decision: "主会话自行完成", note: "已修复并验收" });
  assert(!resolved.isError, toolText(resolved));
  assert.equal(store.readLiveState(own.sessionId).status, "completed");
  const resolvedMeta = store.getSessionMeta(own.sessionId);
  assert.equal(resolvedMeta.resolvedReason, "master"); assert.equal(resolvedMeta.questionInfo, null);
  assert.equal(resolvedMeta.masterDecision.questionTurnId, own.turnId);
  assert.equal(resolvedMeta.masterDecision.decision, "主会话自行完成"); assert.equal(resolvedMeta.masterDecision.note, "已修复并验收");
  const stale = await post("/api/reply", { id: own.sessionId, prompt: "按用户方案继续", questionTurnId: own.turnId, choice: "按用户方案继续" });
  assert.equal(stale.status, 409);
  console.log("PASS question resolve: MCP registration/help, own-child ownership, decision/note persistence and stale UI rejection after master resolution");

  const old = seed({ master: "old-master" }), high = seed({ master: "old-master", risk: "high" });
  assert(!store.readLiveState(old.sessionId).questionInfo.deliveredAtMs);
  store.upsertSessionMeta(randomUUID(), { provider: "codex", masterSessionId: "old-master", parentSessionId: "old-master", sessionRole: "worker", status: "completed", createdAtMs: Date.now() - 1000 });
  await (await fetch(`${base}/api/sessions?source=bridge`)).json();
  assert.equal(store.getSessionMeta(old.sessionId).resolvedReason, "superseded");
  assert.equal(store.readLiveState(high.sessionId).status, "waiting_input");
  const fresh = seed(), freshHigh = seed({ risk: "high", questionInfo: { deliveredAtMs: Date.now() - 100 } });
  const launched = await owner.call("agent_start", { provider: "codex", cwd: root, prompt: "later sibling", task_intent: "analysis" });
  assert(!launched.isError, toolText(launched));
  assert.equal(store.getSessionMeta(fresh.sessionId).resolvedReason, "superseded");
  assert.equal(store.readLiveState(freshHigh.sessionId).status, "waiting_input");
  const launchedId = toolText(launched).match(/^session_id: (\S+)/m)[1];
  await until(() => store.readLiveState(launchedId)?.status === "completed");
  console.log("PASS question supersede: old undelivered normal question repaired on monitor read and new sibling start; high risk is never auto-resolved");

  const user = seed({ master: "user-master" });
  const live = store.readLiveState(user.sessionId);
  store.writeLiveState(user.sessionId, { ...live, status: "running", pid: process.pid });
  const backgroundWait = waitForTargets({ ids: [`${user.sessionId}:${user.turnId}`], timeoutSec: 20, pollMsFast: 10_000 });
  await sleep(50);
  store.writeLiveState(user.sessionId, live);
  const choice = "按用户方案继续";
  const reply = await post("/api/reply", { id: user.sessionId, prompt: choice, choice, questionTurnId: user.turnId });
  assert.equal(reply.status, 200, JSON.stringify(reply.data));
  const decision = store.getSessionMeta(user.sessionId).userDecision;
  assert.deepEqual(Object.keys(decision).sort(), ["atMs", "choice", "questionTurnId", "text"]);
  assert.equal(decision.questionTurnId, user.turnId); assert.equal(decision.choice, choice); assert.equal(decision.text, choice); assert(decision.atMs > 0);
  const wake = await backgroundWait;
  assert.equal(wake.entries[0].state, "done"); assert.equal(wake.entries[0].live.turnId, reply.data.turnId);
  assert.match(wake.text, /用户已在 Clef 中对该问题作出选择：按用户方案继续（已按用户选择续接）/);
  assert.match(wake.text, /OK: 按用户方案继续/);
  const userMaster = client("user-master");
  try {
    for (const [name, args] of [["agent_wait", { timeout_sec: 1 }], ["agent_view", { cursor: 99999 }]]) {
      const result = await userMaster.call(name, { session_id: user.sessionId, ...args });
      assert(!result.isError, toolText(result)); assert.match(toolText(result), /用户已在 Clef 中对该问题作出选择/);
    }
    for (const name of ["agent_reply", "agent_resolve_waiting"]) {
      for (const text of [choice, "改用另一方案"]) {
        const before = store.readLiveState(user.sessionId).turnId;
        const result = await userMaster.call(name, { session_id: user.sessionId, ...(name === "agent_reply" ? { prompt: text } : { decision: text }) });
        assert(!result.isError, toolText(result));
        assert.match(toolText(result), /用户已在 Clef 中对该问题作出选择/);
        assert.match(toolText(result), text === choice ? /相同，无需再次/ : /以用户选择为准，未按主会话决定/);
        assert.equal(store.readLiveState(user.sessionId).turnId, before);
      }
    }
    const foreignResolve = await foreign.call("agent_resolve_waiting", { session_id: user.sessionId, decision: choice });
    assert(foreignResolve.isError, "ownership is checked before the user-decision no-op");
    const nextQuestion = () => {
      const turnId = `new-question-${randomUUID()}`;
      store.writeLiveState(user.sessionId, { ...store.readLiveState(user.sessionId), turnId, status: "waiting_input", questionInfo: { riskLevel: "normal", question: "新的问题？", options: ["继续新任务"] } }, { allowNewTurn: true });
      store.upsertSessionMeta(user.sessionId, { status: "waiting_input", activeTurnId: turnId });
      return turnId;
    };
    const newQuestionId = nextQuestion();
    const newResolution = await userMaster.call("agent_resolve_waiting", { session_id: user.sessionId, decision: "新的问题已处理" });
    assert(!newResolution.isError); assert.match(toolText(newResolution), /用户已在 Clef 中对该问题作出选择/);
    assert.equal(store.getSessionMeta(user.sessionId).masterDecision.questionTurnId, newQuestionId);
    nextQuestion();
    const newReply = await userMaster.call("agent_reply", { session_id: user.sessionId, prompt: "继续新任务" });
    assert(!newReply.isError, toolText(newReply)); assert.match(toolText(newReply), /用户已在 Clef 中对该问题作出选择/);
    assert.match(toolText(newReply), /turn_id:/, "a new question can be answered without reopening the old decision");
    await until(() => store.readLiveState(user.sessionId)?.status === "completed");
  } finally { userMaster.close(); }
  console.log("PASS question user choice: immediate HTTP continuation, durable userDecision, old-turn background wait follows continuation; wait/view notice; master same decision=no-op, conflict=user wins for reply and resolve");

  const other = seed({ master: "other-master" }), text = "先保留当前布局，改用更紧凑的两行列表。";
  const free = await post("/api/reply", { id: other.sessionId, choice: "其它", prompt: text, questionTurnId: other.turnId });
  assert.equal(free.status, 200, JSON.stringify(free.data));
  assert.equal(store.getSessionMeta(other.sessionId).userDecision.choice, "其它");
  assert.equal(store.getSessionMeta(other.sessionId).userDecision.text, text);
  const wait = await waitForTargets({ ids: [`${other.sessionId}:${other.turnId}`], timeoutSec: 10, pollMsFast: 20 });
  assert.match(wait.text, /其它：先保留当前布局/); assert.match(wait.text, /OK: 先保留当前布局/);
  const duplicate = await post("/api/reply", { id: other.sessionId, prompt: "another answer", choice: "其它", questionTurnId: other.turnId });
  assert.equal(duplicate.status, 409);
  console.log("PASS question other: free text resumes the child, choice/text persisted, completion notice and stale duplicate choice rejected");
} finally {
  owner.close(); foreign.close(); anonymous.close();
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
}
