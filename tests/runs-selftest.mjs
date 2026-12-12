#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";

const home = mkdtempSync(join(tmpdir(), "clef-runs-"));
Object.assign(process.env, { HOME: home, ZDOTDIR: home, CLEF_HOME: join(home, "data"), CODEX_HOME: join(home, ".codex"),
  CLEF_CODEX_HOME: join(home, "codex-home"), BRIDGE_CODEX_HOME: join(home, "codex-home"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
  CLEF_UPDATER_DISABLED: "1", CLEF_SESSION_HOST: "", CLEF_SESSION_ID: "", CLEF_TURN_ID: "", CLEF_ROOT_ID: "", AGENT_BRIDGE_ROLE: "" });
installFakeClis(home);
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port);
await new Promise((resolve) => reservation.close(resolve));
const store = await import("../core/store.mjs");
const { interruptSession } = await import("../core/runner.mjs");
const { server } = await import("../monitor/server.mjs");
store.writeSettings({ residentSessions: { enabled: false }, providers: { codex: { enabled: true } } });
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));

const project = join(home, "Clef"), alias = join(home, "lowercase", "clef");
execFileSync("git", ["init", "-q", project]);
execFileSync("git", ["-C", project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture", "--allow-empty"]);
mkdirSync(join(project, "subdir"));
mkdirSync(join(home, "lowercase"));
symlinkSync(project, alias);
const localWorktree = join(project, ".clef", "worktrees", "local");
const oldWorktree = join(store.WORKTREES_DIR, "old");
for (const path of [localWorktree, oldWorktree]) execFileSync("git", ["-C", project, "worktree", "add", "-q", "--detach", path]);

const base = `http://127.0.0.1:${server.address().port}`;
const headers = { "X-Bridge-Token": (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1], "Content-Type": "application/json" };
const snapshot = async (query = "") => (await fetch(`${base}/api/sessions?source=bridge&${query}`)).json();
const findRun = (data, id) => data.runs.find((run) => run.runId === id);
const run = async (id) => findRun(await snapshot(), id);
const post = (action, runId, auth = headers) => fetch(`${base}/api/run/${action}`, { method: "POST", headers: auth, body: JSON.stringify({ runId }) });
const main = "runs-owner";
const owner = mcpClient({ AGENT_BRIDGE_MASTER_SESSION: main, AGENT_BRIDGE_CALLER: "codex" });
const foreign = mcpClient({ AGENT_BRIDGE_MASTER_SESSION: "runs-other", AGENT_BRIDGE_CALLER: "codex" });
const workers = new Set();
const release = (id) => writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${id}.release`), "go");
async function until(predicate) {
  for (let i = 0; i < 400; i++) { if (predicate()) return; await sleep(25); }
  throw Error("子会话没有结束");
}
const completion = (...ids) => until(() => ids.every((id) => store.readLiveState(id)?.status === "completed"));
const delivered = (id, turnId) => store.readSessionCommands(id).resultDeliveries?.get(turnId);
const tool = async (client, name, args) => {
  const result = await client.call(name, args);
  assert(!result.isError, toolText(result));
  return toolText(result);
};
async function dispatch(name, args) {
  const output = await tool(owner, name, { provider: "codex", cwd: project, task_intent: "analysis", ...args });
  const id = output.match(/^session_id: (\S+)/m)[1];
  workers.add(id);
  return id;
}
function seed(runId, status, extra = {}) {
  const { sessionId = randomUUID(), cwd = project, questionInfo, ...meta } = extra;
  const turnId = randomUUID(), now = Date.now();
  const turn = { sessionId, provider: "codex", cwd, masterSessionId: main, runId, turnId, status, questionInfo, turnStartedAtMs: now };
  store.upsertSessionMeta(sessionId, { ...turn, sessionRole: "worker", title: "cc1211｜Clef｜旧标题（1）", activeTurnId: turnId, ...meta });
  store.writeLiveState(sessionId, { ...turn, finalMessage: status === "completed" ? "已返回结果" : "" }, { allowNewTurn: true });
  store.appendEvent(sessionId, { type: "turn_start", turnId, runId, masterSessionId: main, roleLabel: "旧任务步骤" });
  if (status === "completed") store.appendEvent(sessionId, { type: "message", phase: "final", turnId, text: "已返回结果" });
  if (["completed", "failed", "waiting_input"].includes(status)) {
    store.appendEvent(sessionId, { type: "turn_complete", turnId, status, questionInfo, finalMessage: "已返回结果" });
  }
  return { sessionId, turnId };
}
let reader, buffer = "";
const decoder = new TextDecoder();
async function nextList() {
  for (;;) {
    const boundary = buffer.indexOf("\n\n");
    if (boundary < 0) {
      const { value, done } = await reader.read();
      assert(!done, "SSE closed before list update");
      buffer += decoder.decode(value, { stream: true });
      continue;
    }
    const packet = buffer.slice(0, boundary);
    buffer = buffer.slice(boundary + 2);
    if (packet.includes("\nevent: list\n")) return JSON.parse(packet.split("\ndata: ")[1]).snapshot;
  }
}

try {
  const init = await owner.request("initialize");
  assert.match(init.instructions, /任务结束时.*agent_finish_run/);
  const finishTool = (await owner.request("tools/list")).tools.find((tool) => tool.name === "agent_finish_run");
  assert.deepEqual(finishTool.inputSchema.required, ["run_id"]);
  const first = await dispatch("agent_start", { run_id: "shared", prompt: "检查已完成步骤", label: "第一步检查" });
  const second = await dispatch("agent_start", { run_id: "shared", prompt: "FIXTURE_GATE 核对第二步", label: "第二步检查" });
  await completion(first);
  const firstTurn = store.readLiveState(first).turnId, secondTurn = store.readLiveState(second).turnId;
  const before = await snapshot();
  assert.equal(findRun(before, "shared").title, "第一步检查");
  assert.deepEqual(new Set(findRun(before, "shared").sessionIds), new Set([first, second]));
  assert.equal(before.sessions.find((session) => session.sessionId === first).title, "第一步检查");
  assert.equal(before.sessions.find((session) => session.sessionId === first).attention, null);
  assert(!store.readSessionCommands(first).attention);
  assert(!store.getSessionMeta(first).readAtMs);
  await tool(foreign, "agent_view", { session_id: first });
  assert(!delivered(first, firstTurn));
  await tool(owner, "agent_wait", { session_id: `${first}:${firstTurn}`, timeout_sec: 2 });
  const firstReceipt = delivered(first, firstTurn);
  assert(firstReceipt && store.getSessionMeta(first).readAtMs >= firstReceipt);
  assert.equal((await run("shared")).status, "running");
  release(second);
  await completion(second);
  assert.equal((await run("shared")).completedAtMs, null);
  assert.match(await tool(owner, "agent_view", { session_id: second, cursor: 99999 }), /核对第二步/);
  assert(delivered(second, secondTurn));
  const completed = await run("shared");
  assert.equal(completed.status, "done");
  assert.equal(completed.completedBy, "delivered");
  assert.equal(store.readJsonSafe(store.RUNS_FILE).shared.completedAtMs, completed.completedAtMs);
  console.log("PASS exact-turn agent_wait/agent_view receipts, all-member completion, ownership and no worker unread");

  const resumed = await dispatch("agent_reply", { session_id: first, run_id: "shared", prompt: "复核结果" });
  assert.equal(resumed, first);
  const resumedTurn = store.readLiveState(first).turnId;
  assert.notEqual(resumedTurn, firstTurn);
  const reopened = await run("shared");
  assert(reopened.reopenedAtMs >= completed.completedAtMs);
  assert.equal(reopened.completedAtMs, null);
  await completion(first);
  await tool(owner, "agent_wait", { session_id: `${first}:${firstTurn}`, timeout_sec: 2 });
  assert.equal(delivered(first, firstTurn), firstReceipt);
  assert(!delivered(first, resumedTurn));
  assert.equal((await run("shared")).status, "running");
  const cli = execFileSync(process.execPath, [fileURLToPath(new URL("../core/wait.mjs", import.meta.url)), `${first}:${resumedTurn}`, "--timeout", "2"], { encoding: "utf8" });
  assert.match(cli, /OK: 复核结果/);
  assert.equal((await run("shared")).completedBy, "delivered");
  const synced = await dispatch("agent_run", { session_id: first, run_id: "sync", run_title: "同步复核", prompt: "同步结果" });
  assert.equal(synced, first);
  assert.equal((await run("shared")).status, "done");
  assert.equal((await run("sync")).completedBy, "delivered");
  assert.equal((await run("sync")).title, "同步复核");
  assert.equal(store.getSessionMeta(first).title, "第一步检查");
  console.log("PASS dispatch automatically reopens, historical receipts cannot close a new turn, CLI and sync deliver, reused sessions retain title");

  const earlier = seed("earlier-view", "completed");
  const later = seed("later-view", "running", { sessionId: earlier.sessionId });
  assert.match(await tool(owner, "agent_view", { session_id: earlier.sessionId }), /已返回结果/);
  assert(delivered(earlier.sessionId, earlier.turnId));
  assert(!delivered(later.sessionId, later.turnId));
  assert.equal((await run("earlier-view")).status, "done");
  assert.equal((await run("later-view")).status, "running");
  console.log("PASS agent_view marks the historical turn it returned while the reused session is running in another run");

  const batch = await tool(owner, "agent_batch", { provider: "codex", cwd: project, task_intent: "analysis", run_id: "batch", max_parallel: 1,
    tasks: [{ label: "批次步骤", prompt: "FIXTURE_GATE 批次第一步" }, { prompt: "按提示词命名" }] });
  const batchId = batch.match(/^Agent batch (\S+):/m)[1];
  const queued = store.readJsonSafe(store.batchPath(batchId)).tasks.map((task) => task.sessionId);
  queued.forEach((id) => workers.add(id));
  assert.equal(store.readLiveState(queued[1]).status, "queued");
  assert.equal(store.getSessionMeta(queued[1]).title, "按提示词命名");
  assert.equal((await run("batch")).status, "running");
  release(queued[0]);
  await tool(owner, "agent_wait", { batch_id: batchId, timeout_sec: 10 });
  assert.equal((await run("batch")).status, "done");
  console.log("PASS queued batch members participate in completion and use label or prompt titles");

  const pending = seed("worktree", "completed", { cwd: oldWorktree, isolation: { worktree: oldWorktree, repoCwd: project } });
  const high = seed("question", "waiting_input", { questionInfo: { riskLevel: "high", question: "需要确认" } });
  const failure = seed("failure", "failed");
  const oldTitle = store.getSessionMeta(pending.sessionId).title;
  for (const id of ["worktree", "question", "failure"]) assert.equal((await run(id)).status, "attention");
  await tool(owner, "agent_wait", { session_id: pending.sessionId, timeout_sec: 2 });
  assert.equal((await run("worktree")).status, "attention");
  store.upsertSessionMeta(pending.sessionId, { isolation: { worktree: oldWorktree, repoCwd: project, cleanedAtMs: Date.now() } });
  assert.equal((await run("worktree")).completedBy, "delivered");
  assert.equal(store.getSessionMeta(pending.sessionId).title, oldTitle);
  await tool(owner, "agent_wait", { session_id: high.sessionId, timeout_sec: 2 });
  assert(delivered(high.sessionId, high.turnId));
  assert.equal((await run("question")).status, "attention");
  assert((await foreign.call("agent_finish_run", { run_id: "failure" })).isError);

  const stream = await fetch(`${base}/api/stream`, { signal: AbortSignal.timeout(10000) });
  reader = stream.body.getReader();
  const initial = await nextList();
  const finished = JSON.parse(await tool(owner, "agent_finish_run", { run_id: "failure", summary: "主会话已接管" }));
  assert.equal(finished.completedBy, "master");
  assert.equal(finished.summary, "主会话已接管");
  const pushed = await nextList();
  assert.notEqual(pushed.etag, initial.etag);
  assert.equal(findRun(pushed, "failure").status, "done");
  await reader.cancel(); reader = null;

  assert.equal((await post("complete", "sync", { "Content-Type": "application/json" })).status, 403);
  assert.equal((await post("reopen", "sync", { ...headers, Origin: "https://foreign.invalid" })).status, 403);
  assert.equal((await post("reopen", "missing")).status, 404);
  const manualOpen = (await (await post("reopen", "sync")).json()).run;
  assert.equal(manualOpen.status, "running");
  assert.equal((await run("sync")).status, "running");
  const manualDone = (await (await post("complete", "sync")).json()).run;
  assert.equal(manualDone.completedBy, "user");
  store.upsertSessionMeta(failure.sessionId, { archived: true });
  assert.equal((await run("failure")).status, "archived");
  console.log("PASS high-risk, failure, pending worktree, archival, MCP permission, cross-process SSE, and authenticated complete/reopen");

  const scratch = join(store.DATA_ROOT, "scratch", "notes"), legacy = join(home, ".agent-bridge", "old"), folder = join(home, "Selected");
  for (const path of [scratch, legacy, folder]) mkdirSync(path, { recursive: true });
  execFileSync("git", ["init", "-q", legacy]);
  const caseVariant = existsSync(join(home, "clef")) ? join(home, "clef") : alias;
  const rows = [
    ...[join(project, "subdir"), caseVariant, localWorktree, oldWorktree].map((cwd) => ({ cwd, key: store.projectInfo(project).root.toLowerCase(), label: "Clef" })),
    { cwd: project, noProject: true, key: "", label: "" }, { cwd: scratch, key: "", label: "" },
    { cwd: legacy, key: "", label: "" }, { cwd: folder, key: "", label: "" },
    { cwd: folder, projectName: "选中的目录", key: folder.toLowerCase(), label: "选中的目录" },
  ].map(({ key, label, ...meta }) => ({ sessionId: seed("", "completed", meta).sessionId, key, label }));
  const projected = (await snapshot()).sessions;
  for (const { sessionId, key, label } of rows) {
    const item = projected.find((row) => row.sessionId === sessionId);
    assert.equal(item.projectKey, key, item.cwd);
    assert.equal(item.projectLabel, label, item.cwd);
  }
  console.log("PASS Git roots, alternate path casing, local and global worktrees, explicit folders and projectless sessions");
} finally {
  await reader?.cancel();
  owner.close(); foreign.close();
  for (const id of workers) if (store.isTurnActive(store.readLiveState(id), store.getSessionMeta(id)).active) interruptSession(id);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
