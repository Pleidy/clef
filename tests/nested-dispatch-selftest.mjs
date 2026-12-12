#!/usr/bin/env node
/** Nested dispatch: isolated HOME/state, real MCP processes, fake model CLIs. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { installFakeClis } from "./fixtures/environment.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-nested-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLEF_UPDATER_DISABLED: "1",
  CLEF_SESSION_HOST: "", CLEF_HOST_GENERATION: "" });
installFakeClis(root);
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port);
await new Promise((resolve) => reservation.close(resolve));
const tree = await import("../core/dispatch-tree.mjs"), store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs");
const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = async (path, body = {}) => {
  const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, label, timeout = 50_000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = fn(); if (value) return value; await sleep(30); }
  throw new Error(`Timeout: ${label}; state ${root}`);
};
const clients = [], started = [];
const actorFor = (id) => ({ sessionId: id, rootSessionId: store.getSessionMeta(id).rootSessionId, turnId: store.readLiveState(id).turnId });
const clientFor = (id, provider = "codex") => {
  const actor = actorFor(id);
  const client = mcpClient({ CLEF_SESSION_ID: id, CLEF_ROOT_ID: actor.rootSessionId, CLEF_TURN_ID: actor.turnId, AGENT_BRIDGE_ROLE: store.getSessionMeta(id).sessionRole, AGENT_BRIDGE_CALLER: provider });
  clients.push(client); return client;
};
const start = async (prompt = "FIXTURE_GATE", extra = {}) => {
  const result = await runner.startWorkerSession({ provider: "codex", cwd: root, prompt, ...extra });
  assert(result.ok, result.error); assert(result.sessionId); started.push(result.sessionId);
  await until(() => store.readLiveState(result.sessionId)?.status === "running", "root running"); return result.sessionId;
};
const spawnChild = async (client, prompt = "FIXTURE_GATE child", extra = {}) => {
  const result = await client.call("agent_start", { provider: "codex", prompt, cwd: root, master_session_id: "forged-root", ...extra });
  assert(!result.isError, toolText(result));
  const id = toolText(result).match(/^session_id: ([^\s]+)/m)?.[1]; assert(id, toolText(result)); return id;
};
const release = (id) => { mkdirSync(process.env.CLEF_FIXTURE_DIR, { recursive: true }); writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${id}.release`), "go"); };
try {
  const sessions = {
    a: { sessionId: "a", depth: 0, promptHash: tree.hashTaskPrompt("原任务"), sessionRole: "master" },
    b: { sessionId: "b", parentSessionId: "a", depth: 1, promptHash: tree.hashTaskPrompt("实现索引") },
    c: { sessionId: "c", parentSessionId: "b", depth: 2, promptHash: tree.hashTaskPrompt("索引测试") },
  };
  assert.deepEqual(tree.ancestorChain("c", sessions).map((s) => s.sessionId), ["c", "b", "a"]);
  assert(tree.isDescendant("c", "a", sessions)); assert(!tree.isDescendant("a", "c", sessions)); assert(!tree.isDescendant("b", "b", sessions));
  assert.deepEqual(tree.descendantIds("a", sessions), ["b", "c"]);
  assert.throws(() => tree.ancestorChain("a", { ...sessions, a: { ...sessions.a, parentSessionId: "c" } }), /环路/);
  assert.equal(tree.hashTaskPrompt("  原 任 务\n"), tree.hashTaskPrompt("[执行规范]\n1. 继续执行\n\n原任务"));
  const validate = (prompt, overrides = {}) => tree.validateDispatch({ parent: sessions.c, sessions, prompt, used: 3, limit: 16, maxDepth: 3, ...overrides });
  assert.equal(validate("原任务").reason, "duplicate"); assert.equal(validate("索引 测试").reason, "duplicate");
  assert(validate("测试另一模块").ok); assert.equal(validate("新任务", { maxDepth: 2 }).reason, "depth");
  assert.equal(validate("新任务", { allowNested: false }).reason, "disabled");
  assert.deepEqual(validate("新任务", { used: 16 }).exhausted, true);
  assert.equal(tree.migrateLineage({ sessionId: "old", masterSessionId: "master" }).parentSessionId, "master");
  assert.equal(tree.migrateLineage({ sessionId: "old", masterSessionId: "master" }).depth, 1);
  assert.equal(tree.migrateLineage({ sessionId: "old", masterSessionId: "master" }).rootSessionId, "old");
  assert.equal(tree.migrateLineage({ sessionId: "master", masterSessionId: "master" }).depth, 0);
  const oldLineage = {
    master: { sessionId: "master", masterSessionId: "master", sessionRole: "master", depth: 0 },
    top: { sessionId: "top", masterSessionId: "master", rootSessionId: "master", parentSessionId: "master", depth: 1 },
    peer: { sessionId: "peer", masterSessionId: "master", rootSessionId: "master", parentSessionId: "master", depth: 1 },
    nested: { sessionId: "nested", masterSessionId: "master", rootSessionId: "master", parentSessionId: "top", depth: 2 },
  };
  assert.equal(tree.migrateLineage(oldLineage.top, oldLineage).rootSessionId, "top");
  assert.equal(tree.migrateLineage(oldLineage.peer, oldLineage).rootSessionId, "peer");
  assert.equal(tree.migrateLineage(oldLineage.nested, oldLineage).rootSessionId, "top");
  assert.equal(tree.migrateLineage(oldLineage.nested, oldLineage).depth, 2);
  const oldStandalone = { root: { sessionId: "root", depth: 0, rootSessionId: "root", sessionRole: "worker" }, child: { sessionId: "child", parentSessionId: "root", rootSessionId: "root", depth: 1 } };
  assert.equal(tree.migrateLineage(oldStandalone.child, oldStandalone).depth, 2);
  assert.deepEqual(store.readSettings().dispatch, { allowNested: true, budget: 16, maxDepth: 3 });
  for (const s of Object.values(oldLineage)) store.upsertSessionMeta(s.sessionId, { ...s, provider: "codex", cwd: root, status: "completed" });
  store.atomicWriteJson(tree.treePath("master"), { rootSessionId: "master", limit: 16, maxDepth: 3, used: 4, members: oldLineage });
  tree.withDispatchTree("top", store.readSessionsIndex().sessions, store.readSettings().dispatch, (ledger) => {
    assert.equal(ledger.used, 1); assert.equal(ledger.members.top.depth, 1); assert.equal(ledger.members.nested.depth, 2);
  });
  tree.withDispatchTree("peer", store.readSessionsIndex().sessions, store.readSettings().dispatch, (ledger) => assert.equal(ledger.used, 0));
  assert.equal(tree.readDispatchTree("master").used, 4, "old master ledger is only a migration source");
  console.log("PASS nested pure functions: lineage migration, ancestors, strict descendants/cycles, normalized prompt hash, depth, allowNested, quota hint");

  // Top-level dispatch must be independent of every nested-only setting.
  store.writeSettings({ dispatch: { allowNested: false, budget: 1, maxDepth: 0 } });
  const external = mcpClient({ CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", AGENT_BRIDGE_MASTER_SESSION: "", AGENT_BRIDGE_CALLER: "claude" });
  clients.push(external);
  const topIds = [];
  for (let i = 0; i < 20; i++) {
    const result = await external.call("agent_start", { provider: "codex", prompt: "same top-level task", cwd: root, master_session_id: "external-master", task_intent: "analysis" });
    assert(!result.isError, toolText(result)); assert(!toolText(result).includes("额度已用完"));
    const id = toolText(result).match(/^session_id: ([^\s]+)/m)?.[1]; assert(id); topIds.push(id); started.push(id);
    const meta = store.getSessionMeta(id);
    assert.equal(meta.rootSessionId, "external-master"); assert.equal(meta.parentSessionId, "external-master"); assert.equal(meta.depth, 1);
    assert.equal(tree.dispatchRootId(meta), id);
    assert.equal(tree.readDispatchTree(id).used, 0);
  }
  await until(() => topIds.every((id) => store.readLiveState(id)?.status === "completed"), "20 unrestricted top-level dispatches");
  assert.equal(tree.readDispatchTree("external-master"), null);
  assert.equal(runner.listSessions({ masterSessionId: "external-master", limit: 100 }).length, 20);
  const noIdentity = mcpClient({ CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "worker", AGENT_BRIDGE_MASTER_SESSION: "", AGENT_BRIDGE_CALLER: "codex" });
  clients.push(noIdentity);
  const topFour = await Promise.all([0, 1, 2, 3].map(async () => {
    const result = await noIdentity.call("agent_start", { provider: "codex", prompt: "FIXTURE_GATE four independent top-level tasks", cwd: root, master_session_id: "external-master", task_intent: "analysis" });
    assert(!result.isError, toolText(result)); const id = toolText(result).match(/^session_id: ([^\s]+)/m)?.[1]; assert(id); started.push(id); return id;
  }));
  await until(() => topFour.every((id) => store.readLiveState(id)?.status === "running"), "four top-level agent_start calls all run");
  assert(topFour.every((id) => !store.readLiveState(id).queueInfo));
  topFour.forEach(release);
  await until(() => topFour.every((id) => store.readLiveState(id)?.status === "completed"), "four top-level tasks completed");
  const topRun = await external.call("agent_run", { provider: "codex", prompt: "same top-level task", cwd: root, master_session_id: "external-master", task_intent: "analysis" });
  assert(!topRun.isError, toolText(topRun)); assert.match(toolText(topRun), /status: completed/);
  const shared = await external.call("agent_run", { provider: 'codex', prompt: 'v6 build', cwd: root, master_session_id: 'external-master', task_intent: 'analysis', run_id: 'v6-demand-1', run_title: '同一需求', workflow_stage: 'execute', label: '实现模型接入链路' });
  assert(!shared.isError, toolText(shared));
  const sharedId = toolText(shared).match(/^session_id: ([^\s]+)/m)[1]; started.push(sharedId);
  const continuation = await external.call('agent_reply', { session_id: sharedId, prompt: 'v6 fix', background: false, run_id: 'v6-demand-1', workflow_stage: 'execute', label: '修复模型接入问题' });
  assert(!continuation.isError, toolText(continuation));
  const newDemand = await external.call('agent_reply', { session_id: sharedId, prompt: 'v6 new requirement', background: false, run_id: 'v6-demand-2', task_intent: 'analysis' });
  assert(!newDemand.isError, toolText(newDemand));
  const snapshots = store.parseBridgeEventsIncremental(store.eventsPath(sharedId), 'codex', { allTurns: true }).turns;
  assert.deepEqual(snapshots.map(turn => turn.runId), ['v6-demand-1', 'v6-demand-1', 'v6-demand-2']);
  assert.deepEqual(snapshots.map(turn => turn.roleLabel), ['实现模型接入链路', '修复模型接入问题', '']);
  assert.equal(snapshots[2].workflowStage, '', 'new demand does not inherit the previous stage');
  const sharedDetail = (await (await fetch(base + '/api/session?id=' + sharedId)).json()).session;
  assert.equal(sharedDetail.collaborationTurns.length, 3);
  assert.equal(sharedDetail.collaborationTurns[0].roleLabel, '实现模型接入链路', 'turn snapshots survive session metadata changes');
  console.log('PASS UI v6 runner/MCP: same-demand resume, new-demand reuse, immutable labels/stages and full collaboration projection');
  const topBatch = await external.call("agent_batch", { provider: "codex", cwd: root, master_session_id: "external-master", task_intent: "analysis", max_parallel: 2,
    tasks: Array.from({ length: 5 }, () => ({ prompt: "FIXTURE_GATE same top-level batch task" })) });
  assert(!topBatch.isError, toolText(topBatch));
  const batchId = toolText(topBatch).match(/Agent batch ([^:]+):/)?.[1]; assert(batchId);
  const batchTasks = store.readJsonSafe(store.batchPath(batchId)).tasks;
  const batchIds = batchTasks.map((task) => task.sessionId); assert.equal(batchIds.length, 5); started.push(...batchIds);
  await until(() => batchIds.filter((id) => ["starting", "running"].includes(store.readLiveState(id)?.status)).length === 2, "top-level batch maxParallel=2");
  assert.equal(batchIds.filter((id) => store.readLiveState(id)?.status === "queued").length, 3);
  assert(batchIds.every((id) => tree.readDispatchTree(id).used === 0));
  batchIds.forEach(release); await until(() => batchIds.every((id) => store.readLiveState(id)?.status === "completed"), "top-level batch completion");
  const automatic = await external.call("agent_batch", { provider: "codex", cwd: root, task_intent: "analysis", tasks: [{ prompt: "automatic top-level A" }, { prompt: "automatic top-level B" }] });
  assert(!automatic.isError, toolText(automatic));
  const automaticBatch = store.readJsonSafe(store.batchPath(toolText(automatic).match(/Agent batch ([^:]+):/)[1]));
  const automaticMaster = automaticBatch.masterSessionId;
  assert(store.getSessionMeta(automaticMaster)?.external);
  const automaticIds = automaticBatch.tasks.map((task) => task.sessionId); started.push(...automaticIds);
  assert(automaticIds.every((id) => { const meta = store.getSessionMeta(id); return meta.masterSessionId === automaticMaster && meta.parentSessionId === automaticMaster && meta.rootSessionId === automaticMaster && tree.dispatchRootId(meta) === id; }));
  await until(() => automaticIds.every((id) => store.readLiveState(id)?.status === "completed"), "automatic batch complete");

  const platformId = await start("FIXTURE_GATE platform master task", { role: "master", taskIntent: "analysis" });
  const platformClient = clientFor(platformId);
  const platformWorkers = await Promise.all([0, 1, 2, 3].map(() => spawnChild(platformClient, "FIXTURE_GATE platform master task", { task_intent: "analysis" })));
  await until(() => platformWorkers.every((id) => store.readLiveState(id)?.status === "running"), "platform master has unrestricted top-level dispatch");
  assert(platformWorkers.every((id) => { const meta = store.getSessionMeta(id); return meta.depth === 1 && meta.rootSessionId === id && meta.parentSessionId === platformId && meta.masterSessionId === platformId && tree.readDispatchTree(id).used === 0; }));
  assert.equal(tree.readDispatchTree(platformId), null);
  assert.deepEqual(new Set(runner.activeDescendants(platformId)), new Set(platformWorkers));
  const stopMaster = await post(`/api/interrupt?id=${platformId}`);
  assert(stopMaster.data.ok); assert(!stopMaster.data.needsConfirm);
  await until(() => store.readLiveState(platformId)?.status === "interrupted", "master interruption completes");
  await until(() => platformWorkers.every((id) => store.readLiveState(id)?.status === "interrupted"), "platform master interruption cascades to its Workers");
  console.log("PASS nested top-level baseline: 20 repeated dispatches bypass B/D/allowNested; unidentified callers unrestricted; four starts run; agent_run and batch preserve behavior; master interruption cascades");

  store.writeSettings({ dispatch: { allowNested: true, budget: 16, maxDepth: 3 } });
  const firstWriter = await start("FIXTURE_GATE first top-level writer", { masterSessionId: "queue-master", conflictPolicy: "queue" });
  const peerWriter = await runner.startWorkerSession({ provider: "codex", cwd: root, prompt: "FIXTURE_GATE peer top-level writer", masterSessionId: "queue-master", conflictPolicy: "queue" });
  assert(peerWriter.ok && peerWriter.queued); started.push(peerWriter.sessionId);
  assert.equal(store.readLiveState(peerWriter.sessionId).queueInfo.reason, "workspace");
  assert.notEqual(store.getSessionMeta(firstWriter).rootSessionId, store.getSessionMeta(peerWriter.sessionId).rootSessionId);
  const writerClient = clientFor(firstWriter);
  const nestedWriter = await spawnChild(writerClient, "FIXTURE_GATE nested writer shares parent lock");
  await until(() => store.readLiveState(nestedWriter)?.status === "running", "nested writer bypasses its ancestor's write lock");
  assert.equal(store.getSessionMeta(nestedWriter).rootSessionId, firstWriter);
  const writerWait = writerClient.call("agent_wait", { session_id: nestedWriter, timeout_sec: 40 });
  release(firstWriter); await until(() => store.readLiveState(firstWriter)?.status === "completed", "top writer finished while descendant remains");
  assert.equal(store.readLiveState(peerWriter.sessionId).status, "queued", "the descendant retains its tree's workspace lock");
  release(nestedWriter); assert(!(await writerWait).isError);
  await until(() => store.readLiveState(peerWriter.sessionId)?.status === "running", "foreign tree acquires released workspace");
  release(peerWriter.sessionId); await until(() => store.readLiveState(peerWriter.sessionId)?.status === "completed", "peer writer complete");

  const repo = join(root, "worktree-fixture"); mkdirSync(repo);
  const git = (...args) => execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init"); git("config", "user.name", "Fixture"); git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(repo, "fixture.txt"), "temporary fixture\n"); git("add", "."); git("commit", "-m", "fixture");
  const isolatedFirst = await start("FIXTURE_GATE first worktree policy", { cwd: repo, masterSessionId: "worktree-master", conflictPolicy: "worktree" });
  const isolatedSecond = await start("FIXTURE_GATE second worktree policy", { cwd: repo, masterSessionId: "worktree-master", conflictPolicy: "worktree" });
  assert.notEqual(store.getSessionMeta(isolatedFirst).cwd, store.getSessionMeta(isolatedSecond).cwd);
  assert(store.getSessionMeta(isolatedSecond).isolation?.worktree);
  assert.notEqual(store.getSessionMeta(isolatedFirst).rootSessionId, store.getSessionMeta(isolatedSecond).rootSessionId);
  // A platform master's writable top-level batch: writers conflicting with an active session get worktrees at launch.
  const masterBatch = await platformClient.call("agent_batch", { provider: "codex", cwd: repo, max_parallel: 2, tasks: [{ prompt: "FIXTURE_GATE master auto worktree A" }, { prompt: "FIXTURE_GATE master auto worktree B" }] });
  assert(!masterBatch.isError, toolText(masterBatch));
  const masterBatchId = toolText(masterBatch).match(/Agent batch ([^:]+):/)?.[1]; assert(masterBatchId);
  const masterTasks = store.readJsonSafe(store.batchPath(masterBatchId)).tasks;
  assert.equal(masterTasks.length, 2);
  await until(() => masterTasks.every((task) => ["running", "starting"].includes(store.readLiveState(task.sessionId)?.status)), "master batch tasks launched");
  const masterCwds = masterTasks.map((task) => store.getSessionMeta(task.sessionId).cwd);
  // Earlier gated sessions still write to this checkout, so neither task may edit it directly.
  assert.notEqual(masterCwds[0], masterCwds[1]); assert(masterTasks.every((task) => store.getSessionMeta(task.sessionId).isolation?.worktree));
  const worktreeIds = [isolatedFirst, isolatedSecond, ...masterTasks.map((task) => task.sessionId)]; started.push(...masterTasks.map((task) => task.sessionId));
  worktreeIds.forEach(release); await until(() => worktreeIds.every((id) => store.readLiveState(id)?.status === "completed"), "isolated worktree tasks completed");
  console.log("PASS nested workspace baseline: sibling top-level trees queue or use distinct worktrees; descendants share only their own root's lock; master batch isolates conflicting tasks");

  // A depth-1 Worker has only 6 binary descendants through D=3. Use D=8 so
  // B=16, rather than depth, is binding; the top-level Worker is free.
  store.writeSettings({ dispatch: { budget: 16, maxDepth: 8 } });
  const recursive = await start('NESTED_FIXTURE {"path":"root"}', { masterSessionId: "recursive-master" });
  await until(() => store.readLiveState(recursive)?.status === "completed", "binary fake CLI completes at quota");
  // Each worker publishes live completion before its sessions index update.
  // The parent's wait can therefore finish while a child still holds that lock.
  await until(() => {
    const members = Object.values(store.readSessionsIndex().sessions).filter((s) => s.rootSessionId === recursive);
    return members.length === 17 && members.every((s) => s.status === "completed");
  }, "all binary descendants publish completion");
  const ledger = tree.readDispatchTree(recursive), members = Object.values(store.readSessionsIndex().sessions).filter((s) => s.rootSessionId === recursive);
  assert.equal(ledger.used, 16); assert.equal(members.length, 17); assert.equal(ledger.limit, 16);
  assert.equal(members.filter((s) => s.depth >= 2).length, 16);
  assert.equal(store.getSessionMeta(recursive).depth, 1);
  assert(members.every((s) => s.status === "completed"));
  assert(Object.values(ledger.members).every((member) => !member.waiting), "MCP must reacquire slots before sending its wait response and exiting");
  assert(members.every((s) => s.parentSessionId && s.masterSessionId === "recursive-master"));
  assert.equal(statSync(tree.treePath(recursive)).mode & 0o777, 0o600);
  const records = readFileSync(join(process.env.CLEF_FIXTURE_DIR, "nested.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert(records.some((r) => r.type === "dispatch" && !r.isError && r.text.includes("额度已用完")));
  assert(records.filter((r) => r.type === "wait").every((r) => !r.isError));
  assert(records.filter((r) => r.type === "tools").every((r) => r.blocking && r.identity.root === recursive && r.identity.turn && r.identity.role === "worker"));
  console.log("PASS nested recursive fake CLI: two dispatches per node, B=16 exactly, server-owned lineage, blocking waits yield slots, no same-workspace deadlock");

  store.writeSettings({ dispatch: { budget: 16, maxDepth: 3 } });
  const rootId = await start("FIXTURE_GATE root task"), rootClient = clientFor(rootId);
  const child = await spawnChild(rootClient, "FIXTURE_GATE indexing");
  await until(() => store.readLiveState(child)?.status === "running", "child shares root workspace");
  const currentTree = await (await fetch(`${base}/api/sessions?scope=current&source=bridge&masterSessionId=${store.getSessionMeta(rootId).masterSessionId}`)).json();
  assert(currentTree.sessions.some((s) => s.sessionId === rootId) && currentTree.sessions.some((s) => s.sessionId === child), "a standalone Worker's monitor link includes both the root and descendants");
  const childClient = clientFor(child);
  const upward = await childClient.call("agent_reply", { session_id: rootId, prompt: "wrong direction", master_session_id: rootId });
  assert(upward.isError); assert.match(toolText(upward), /后代|祖先/);
  const upwardInterrupt = await childClient.call("agent_interrupt", { session_id: rootId });
  assert(upwardInterrupt.isError);
  const repeated = await childClient.call("agent_start", { provider: "codex", prompt: "FIXTURE_GATE root task", cwd: root });
  assert(repeated.isError); assert.match(toolText(repeated), /原任务/);
  // Concurrent waits are real MCP requests; waiting ancestors release tree slots.
  const waits = [rootClient.call("agent_wait", { session_id: child, timeout_sec: 40 }).catch(() => null)];
  const grand = await spawnChild(childClient, "FIXTURE_GATE separate parser");
  await until(() => store.readLiveState(grand)?.status === "running", "grandchild");
  const grandClient = clientFor(grand);
  waits.push(childClient.call("agent_wait", { session_id: grand, timeout_sec: 40 }).catch(() => null));
  assert.equal(store.getSessionMeta(grand).depth, 3);
  const tooDeep = await grandClient.call("agent_start", { provider: "codex", prompt: "fourth layer", cwd: root });
  assert(tooDeep.isError); assert.match(toolText(tooDeep), /最大派发深度 3/);
  const admitted = await spawnChild(rootClient, "FIXTURE_GATE fills parallel slot");
  await until(() => store.readLiveState(admitted)?.status === "running", "last available slot");
  const admitted2 = await spawnChild(rootClient, "FIXTURE_GATE fills final parallel slot");
  await until(() => store.readLiveState(admitted2)?.status === "running", "third descendant slot");
  const queued = await spawnChild(rootClient, "FIXTURE_GATE queued child");
  assert.equal(store.readLiveState(queued).status, "queued"); assert.equal(store.readLiveState(queued).queueInfo.reason, "dispatch");
  const before = [rootId, child, grand, admitted, admitted2, queued];
  const interrupted = await post(`/api/interrupt?id=${rootId}`);
  assert.equal(interrupted.status, 200); assert(!interrupted.data.needsConfirm);
  assert(interrupted.data.ok); assert.equal(interrupted.data.cascadedCount, 5);
  await until(() => before.every((id) => store.readLiveState(id)?.status === "interrupted"), "entire active/queued subtree interrupted");
  await Promise.all(waits);
  console.log("PASS nested identity/depth/cascade: upward reply/interrupt denied; ancestor prompt refused; D=3; excess concurrency queued; one-click stop interrupts every descendant");

  store.writeSettings({ dispatch: { budget: 2, maxDepth: 3 } });
  const budgetRoot = await start("FIXTURE_GATE budget root", { masterSessionId: "budget-master" }), budgetClient = clientFor(budgetRoot);
  const first = await spawnChild(budgetClient, "do small independent task");
  await until(() => store.readLiveState(first)?.status === "completed", "budget first child");
  const beforeQuota = await spawnChild(budgetClient, "do second independent task");
  await until(() => store.readLiveState(beforeQuota)?.status === "completed", "budget second child");
  const exhausted = await budgetClient.call("agent_start", { provider: "codex", prompt: "do another task", cwd: root });
  assert.equal(exhausted.isError, false); assert.match(toolText(exhausted), /额度已用完.*2\/2/);
  assert(!toolText(exhausted).includes("session_id: undefined"));
  const budgetPeer = await runner.startWorkerSession({ provider: "codex", prompt: "independent budget peer", cwd: root, masterSessionId: "budget-master", taskIntent: "analysis" });
  assert(budgetPeer.ok && !budgetPeer.exhausted); started.push(budgetPeer.sessionId);
  await until(() => store.readLiveState(budgetPeer.sessionId)?.status === "completed", "a peer subtree remains available after exhaustion");
  const crossTree = await budgetClient.call("agent_reply", { session_id: budgetPeer.sessionId, prompt: "reply to another tree" });
  assert(crossTree.isError); assert.match(toolText(crossTree), /后代|其他分支/);
  const denied = await fetch(base + "/api/dispatch-budget", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: budgetRoot }) });
  assert.equal(denied.status, 403);
  const topUp = await post("/api/dispatch-budget", { sessionId: budgetRoot });
  assert.equal(topUp.data.limit, 10); assert.equal(topUp.data.used, 2);
  assert.equal(tree.readDispatchTree(budgetPeer.sessionId).limit, 2);
  assert.equal(tree.readDispatchTree(budgetPeer.sessionId).used, 0);
  const second = await spawnChild(budgetClient, "another task after user top-up");
  await until(() => store.readLiveState(second)?.status === "completed", "post top-up child");
  assert.equal(tree.readDispatchTree(budgetRoot).used, 3);
  release(budgetRoot);
  await until(() => store.readLiveState(budgetRoot)?.status === "completed", "root round finished");
  const stale = await budgetClient.call("agent_start", { provider: "codex", prompt: "from residual MCP", cwd: root });
  assert(stale.isError); assert.match(toolText(stale), /轮次已结束/);
  unlinkSync(join(process.env.CLEF_FIXTURE_DIR, `${budgetRoot}.release`));
  const resumed = await runner.startWorkerSession({ sessionId: budgetRoot, prompt: "FIXTURE_GATE new round" }); assert(resumed.ok);
  await until(() => store.readLiveState(budgetRoot)?.status === "running", "new root turn");
  const staleAgain = await budgetClient.call("agent_start", { provider: "codex", prompt: "old MCP during new round", cwd: root });
  assert(staleAgain.isError); assert.equal(tree.readDispatchTree(budgetRoot).used, 3);
  const currentChild = await spawnChild(clientFor(budgetRoot), "current round is allowed");
  await until(() => store.readLiveState(currentChild)?.status === "completed", "current round child");
  release(budgetRoot);
  await until(() => store.readLiveState(budgetRoot)?.status === "completed", "resumed root completion");
  console.log("PASS nested budget/stale MCP: exhaustion is a successful hint; authenticated +8 enables dispatch; resume keeps budget; residual MCP denied after completion and during a newer round");

  store.writeSettings({ dispatch: { allowNested: false, budget: 16 } });
  const disabledRoot = await start("FIXTURE_GATE nested disabled"), disabledClient = clientFor(disabledRoot);
  const disabled = await disabledClient.call("agent_start", { provider: "codex", prompt: "subtask", cwd: root }); assert(disabled.isError); assert.match(toolText(disabled), /已关闭/);
  release(disabledRoot); await until(() => store.readLiveState(disabledRoot)?.status === "completed", "disabled root complete");
  store.writeSettings({ dispatch: { allowNested: true } });
  for (const provider of ["claude", "antigravity"]) {
    const id = await start(`NESTED_FIXTURE ${JSON.stringify({ path: provider })}`, { provider });
    await until(() => store.readLiveState(id)?.status === "completed", `${provider} nested tree`);
    const sessions = store.readSessionsIndex().sessions;
    const providerRecords = readFileSync(join(process.env.CLEF_FIXTURE_DIR, "nested.jsonl"), "utf8").trim().split("\n").map(JSON.parse)
      .filter((r) => r.type === "tools" && tree.dispatchRootId(sessions[r.sessionId]) === id);
    assert(providerRecords.some((r) => r.sessionId === id));
    assert(providerRecords.every((r) => r.blocking && r.identity.root === sessions[id].rootSessionId));
    if (provider === "claude") assert(providerRecords.every((r) => r.timeout === "43200000"));
  }
  for (const provider of ["codex", "antigravity"]) {
    const readonly = await runner.startWorkerSession({ provider, cwd: root, prompt: "FIXTURE_GATE readonly", permissionMode: "ask", readOnly: true }); assert(readonly.ok); started.push(readonly.sessionId);
    await until(() => store.readLiveState(readonly.sessionId)?.status === "running", "readonly running");
    const client = clientFor(readonly.sessionId, provider), before = Object.keys(store.readSessionsIndex().sessions).sort(), title = store.getSessionMeta(readonly.sessionId).title;
    assert(Object.hasOwn(await client.request("initialize"), "instructions"));
    assert((await client.request("tools/list")).tools.some(t=>t.name==="agent_start"));
    const delegated=await client.call("agent_start",{provider:"codex",cwd:root,prompt:"original distinct readonly child",task_intent:"analysis"});assert(!delegated.isError,toolText(delegated));
    const childId=toolText(delegated).match(/^session_id: (\S+)/m)[1];started.push(childId);await until(()=>store.readLiveState(childId)?.status==="completed","readonly task child complete");assert.equal(store.getSessionMeta(childId).permissionMode,"ask");assert(!store.getSessionMeta(childId).readOnly);
    assert(!(await client.call("agent_name_session",{session_id:childId,title:"readonly task delegates"})).isError);
    assert.equal(store.getSessionMeta(childId).title,"readonly task delegates");
    release(readonly.sessionId); await until(() => store.readLiveState(readonly.sessionId)?.status === "completed", "readonly completed");
  }
  console.log("PASS nested adapter roles: all three fake CLIs dispatch with identity; single-task readonly Codex/agy retain tools, settings-default delegation and naming");
} finally {
  for (const client of clients) client.close();
  for (const id of started) if (["queued", "starting", "running", "interrupting"].includes(store.readLiveState(id)?.status)) runner.interruptSession(id);
  server.closeAllConnections?.(); await new Promise((resolve) => server.close(resolve));
}
