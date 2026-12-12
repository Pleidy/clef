#!/usr/bin/env node
/** Approved desktop chat plan: isolated state, fake CLIs/MCP, no real installation. */
import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { installFakeClis } from "./fixtures/environment.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-master-chat-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"),
  CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const reservation = createServer(); await new Promise((r) => reservation.listen(0, "127.0.0.1", r));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port); await new Promise((r) => reservation.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs");
const { getDescriptor } = await import("../adapters/index.mjs");
const { server, buildSingleDetail } = await import("../monitor/server.mjs");
await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = async (path, body) => { const r = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) }); const data = await r.json(); assert(r.ok && data.ok, JSON.stringify(data)); return data; };
const until = async (fn, label) => { const end = Date.now() + 45000; while (Date.now() < end) { const result = fn(); if (result) return result; await new Promise((r) => setTimeout(r, 40)); } throw Error(label); };
const finished = async (id) => until(() => ["completed", "failed"].includes(store.readLiveState(id)?.status), `finish ${id}`);
const jsonLines = (file) => existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
try {
  store.writeSettings({ providers: Object.fromEntries(["codex", "claude", "antigravity", "opencode", "pi", "dsh"].map((id) => [id, { enabled: true }])) });
  for (const isNew of [true, false]) {
    const options = { isNew, role: "master", taskIntent: "analysis", guardrailsText: "原子会话规则" };
    assert.equal(runner.buildEffectivePrompt("原话\n请分析", options), "原话\n请分析");
    assert.equal(runner.buildEffectivePrompt("原话", { ...options, readOnly: true }), "[只读约束] 本轮为只读分析/审查模式，禁止修改或删除任何文件。\n\n原话");
  }
  const worker = runner.buildEffectivePrompt("工作任务", { isNew: true, role: "worker", taskIntent: "analysis", guardrailsText: "原子会话规则" });
  assert(worker.startsWith("[执行规范]")); for (const part of ["[行为约束]", "[分析约束]", "工作任务"]) assert(worker.includes(part));
  console.log("PASS desktop prompts: writable/analysis master receives original words on every turn; read-only only adds its constraint; worker rules stay present");

  const first = await post("/api/start", { provider: "codex", cwd: root, prompt: "第一轮\n桌面聊天", asMaster: true, permissionMode: "ask", readOnly: true });
  await finished(first.sessionId);
  const firstMeta = store.getSessionMeta(first.sessionId); assert.equal(firstMeta.masterCaller, "desktop"); assert(firstMeta.runId); assert.equal(firstMeta.runTitle, "第一轮桌面聊天");
  const second = await post("/api/reply", { id: first.sessionId, prompt: "第二轮原话" }); await finished(second.sessionId);
  const secondMeta = store.getSessionMeta(first.sessionId); assert.equal(secondMeta.sessionRole, "master"); assert.equal(secondMeta.readOnly, true); assert.notEqual(secondMeta.runId, firstMeta.runId);
  const invocation = jsonLines(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl")).filter((item) => item.session === first.sessionId);
  assert.equal(invocation.length, 2); assert(invocation.every((item) => item.prompt.startsWith("[只读约束]") && !item.prompt.includes("执行规范") && !item.prompt.includes("行为约束")));
  const gated = await post("/api/start", { provider: "codex", cwd: root, prompt: "FIXTURE_GATE 桌面队列", asMaster: true });
  await until(() => store.readLiveState(gated.sessionId)?.status === "running", "gated master");
  const beforeQueue = store.getSessionMeta(gated.sessionId).runId;
  await runner.queueSessionMessage({ sessionId: gated.sessionId, prompt: "队列发来的新消息" });
  writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${gated.sessionId}.release`), "go");
  await until(() => store.getSessionMeta(gated.sessionId).runTitle === "队列发来的新消息" && store.readLiveState(gated.sessionId)?.status === "completed", "queue continuation");
  assert.notEqual(store.getSessionMeta(gated.sessionId).runId, beforeQueue);
  const immediate = await post("/api/start", { provider: "codex", cwd: root, prompt: "FIXTURE_GATE 立即打断", asMaster: true });
  await until(() => store.readLiveState(immediate.sessionId)?.status === "running", "immediate master");
  const beforeImmediate = store.getSessionMeta(immediate.sessionId).runId;
  await runner.queueSessionMessage({ sessionId: immediate.sessionId, prompt: "打断后发送的消息", immediate: true });
  await until(() => store.getSessionMeta(immediate.sessionId).runTitle === "打断后发送的消息" && store.readLiveState(immediate.sessionId)?.status === "completed", "immediate continuation");
  assert.notEqual(store.getSessionMeta(immediate.sessionId).runId, beforeImmediate);
  console.log("PASS desktop HTTP/queue: desktop caller, master role on read-only reply and new run IDs for start, resume, queued and interrupt-resend messages");

  for (const provider of ["codex", "claude", "antigravity", "opencode", "pi", "dsh"]) {
    const prompt = `MASTER_DISPATCH_FIXTURE ${provider}`;
    const master = await post("/api/start", { provider, cwd: root, prompt, asMaster: true }); await finished(master.sessionId);
    assert.equal(store.readLiveState(master.sessionId).status, "completed", store.readLiveState(master.sessionId).error || provider);
    const call = jsonLines(join(process.env.CLEF_FIXTURE_DIR, "master-dispatch.jsonl")).find((item) => item.master === master.sessionId);
    assert(call && !call.isError, provider);
    for (const key of ["CLEF_SESSION_ID", "CLEF_ROOT_ID", "CLEF_TURN_ID", "AGENT_BRIDGE_MASTER_SESSION"]) assert(call.identity[key], `${provider} ${key}`);
    const childId = call.text.match(/^session_id: ([^\s]+)/m)?.[1]; const child = store.getSessionMeta(childId);
    assert.equal(child.masterSessionId, master.sessionId); assert.equal(child.parentSessionId, master.sessionId);
    assert.equal(child.runId, store.getSessionMeta(master.sessionId).runId); assert.equal(child.cwd, root);
    assert.equal(child.masterTitle, store.getSessionMeta(master.sessionId).title);
    const delivered = jsonLines(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl")).find((item) => item.session === master.sessionId).prompt;
    if (["codex", "claude"].includes(provider)) assert.equal(delivered, prompt);
    else {
      assert(delivered.startsWith("[Clef 主会话规则]\n"));
      assert.equal(delivered.split("[Clef 主会话规则]").length - 1, 1);
      assert.equal(delivered.slice(delivered.indexOf("\n\n") + 2), prompt);
    }
  }
  console.log("PASS six master CLI/MCP transports: native instruction channels or one first-message prefix, original task intact, correct identity, child association and run inheritance");

  const repo = join(root, "Clef"), worktree = join(repo, ".clef/worktrees/x"); mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo]); execFileSync("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture"]);
  execFileSync("git", ["-C", repo, "worktree", "add", "-qb", "fixture-worktree", worktree]);
  assert.deepEqual(store.projectInfo(worktree), { name: "Clef", root: realpathSync(repo), exists: true, git: true });
  const missing = join(root, "deleted-project"); assert.equal(store.projectInfo(missing).exists, false);
  assert.deepEqual(await (await fetch(`${base}/api/project-info?cwd=${encodeURIComponent(worktree)}`)).json(), store.projectInfo(worktree));
  store.upsertSessionMeta("cleaned-worktree", { provider: "codex", cwd: missing, isolation: { repoCwd: repo, cleanedAtMs: Date.now() }, status: "completed" });
  const cleaned = (await buildSingleDetail("cleaned-worktree")).session; assert.equal(cleaned.projectRoot, realpathSync(repo)); assert.equal(cleaned.projectRootExists, true);
  const originalExec = childProcess.execFileSync; let gitCalls=0;
  childProcess.execFileSync = (...args) => {gitCalls++; return originalExec(...args);}; syncBuiltinESMExports();
  try { assert.equal(store.projectInfo(join(root,"another-missing-project")).exists,false); assert.equal(gitCalls,0); }
  finally {childProcess.execFileSync=originalExec;syncBuiltinESMExports();}
  console.log("PASS project roots: git worktrees resolve to repository, cleaned isolation prefers repoCwd, missing paths skip git and project-info serves existence");

  const id = "11111111-2222-4333-8444-555555555555", sid = "interrupted-rollout", started = Date.now() - 60000, ended = started + 10000;
  const rollout = join(process.env.CLEF_CODEX_HOME, "sessions", `rollout-${id}.jsonl`); mkdirSync(join(process.env.CLEF_CODEX_HOME, "sessions"), { recursive: true });
  const startRecord = (turnId, at) => ({ type: "event_msg", timestamp: new Date(at).toISOString(), payload: { type: "task_started", turn_id: turnId } });
  writeFileSync(rollout, JSON.stringify(startRecord("native-1", started)) + "\n");
  store.upsertSessionMeta(sid, { provider: "codex", nativeSessionId: id, cwd: root, status: "interrupted", updatedAtMs: ended });
  store.appendEvent(sid, { type: "turn_start", turnId: "clef-1", ts: started });
  store.appendEvent(sid, { type: "turn_complete", turnId: "clef-1", status: "interrupted", ts: ended, durationMs: 10000 });
  const cached = getDescriptor("codex").liveTimeline(id), rawLast = cached.turns.at(-1);
  const closed = (await buildSingleDetail(sid)).session.turns.at(-1);
  assert.equal(closed.status, "interrupted"); assert.equal(closed.durationMs, 10000); assert.equal(closed.completedAtMs, ended);
  assert.equal(rawLast.status, "running"); assert.equal(cached.turns.at(-1), rawLast);
  writeFileSync(rollout, readFileSync(rollout, "utf8") + JSON.stringify(startRecord("native-2", ended + 3000)) + "\n");
  for (const status of ["completed", "interrupted", "failed"]) {
    store.upsertSessionMeta(sid, { status });
    const resumed = (await buildSingleDetail(sid)).session; assert.equal(resumed.status, "running"); assert.equal(resumed.turns.at(-1).status, "running");
  }
  console.log("PASS interrupted native timeline: Clef completion closes only the old running turn with fixed duration, leaves cached objects untouched and recognizes terminal continuation after completed/interrupted/failed");
} finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
