#!/usr/bin/env node
/** v3.0 workspace ledger and exact-turn regressions; only temporary homes and fake CLIs. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import childProcess from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeClis } from "./fixtures/environment.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-workspace-test-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { CLEF_HOME: join(root, ".clef"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CODEX_HOME: join(root, ".codex"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const net = createServer(); await new Promise((r) => net.listen(0, "127.0.0.1", r));
process.env.AGENT_BRIDGE_PORT = String(net.address().port); await new Promise((r) => net.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs");
const { waitForTargets, parseTargetToken } = await import("../core/wait.mjs");
const { createQuotaReader, observeQuota } = await import("../core/quota.mjs");
const { server, buildSingleDetail } = await import("../monitor/server.mjs");
await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const page = await (await fetch(base)).text(), token = page.match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = async (path, body, auth = true) => {
  const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { "X-Bridge-Token": token } : {}) }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 12_000) { const end = Date.now() + timeout; while (Date.now() < end) { const value = fn(); if (value) return value; await sleep(25); } throw new Error("fixture timeout"); }
const dir = (name) => { const path = join(root, name); mkdirSync(path, { recursive: true }); return path; };
const pids = new Set();
const start = async (cwd, prompt = "FIXTURE_GATE", options = {}) => {
  const result = await runner.startWorkerSession({ provider: "codex", cwd, prompt, ...options });
  assert(result.ok, result.error); if (result.pid) pids.add(result.pid); return result;
};
const release = (sid) => writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${sid}.release`), "done");
const completed = (sid) => until(() => store.readLiveState(sid)?.status === "completed");
const running = (sid) => until(() => store.readLiveState(sid)?.status === "running");
const ledger = (cwd) => store.readJsonSafe(store.workspaceLedgerPath(runner.resolveWorktreeRoot(cwd)), null);
const invocations = () => { try { return readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse); } catch { return []; } };
const git = (cwd, ...args) => execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@invalid", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@invalid" } }).trim();
const seedWaiting = ({ masterSessionId = "", riskLevel = "normal", deliveredAtMs = null, associate = true, ...patch } = {}) => {
  const sessionId = randomUUID(), turnId = `waiting-${sessionId}`;
  const questionInfo = { waitingInput: true, question: "Continue?", options: ["yes", "no"], riskLevel, ...(deliveredAtMs ? { deliveredAtMs } : {}) };
  const meta = { provider: "codex", cwd: root, status: "waiting_input", masterSessionId, activeTurnId: turnId, ...patch };
  store.upsertSessionMeta(sessionId, meta);
  store.writeLiveState(sessionId, { ...meta, sessionId, turnId, questionInfo, completedAtMs: Date.now() - 1 });
  store.appendEvent(sessionId, { type: "turn_start", turnId, prompt: "fixture" });
  store.appendEvent(sessionId, { type: "turn_complete", turnId, status: "waiting_input", questionInfo });
  if (associate) store.trackMasterAssociation(masterSessionId, { sessionId });
  return sessionId;
};
try {
  const originalExec = childProcess.execFileSync;
  let rootProbes = 0;
  childProcess.execFileSync = function (bin, args, ...rest) {
    if (args?.includes("rev-parse") && args.includes("--show-toplevel")) rootProbes++;
    return originalExec.call(this, bin, args, ...rest);
  };
  syncBuiltinESMExports();
  try {
    const project = dir("root-cache"), sub = dir("root-cache/sub");
    assert.equal(runner.resolveWorktreeRoot(sub), realpathSync(sub));
    for (let i = 0; i < 10; i++) assert.equal(runner.resolveWorktreeRoot(sub), realpathSync(sub));
    assert.equal(rootProbes, 1, "warm roots do not spawn synchronous git");
    git(project, "init", "-q");
    assert.equal(runner.resolveWorktreeRoot(sub), realpathSync(project));
    assert.equal(rootProbes, 2, "git init invalidates the non-Git cache");
    git(sub, "init", "-q");
    assert.equal(runner.resolveWorktreeRoot(sub), realpathSync(sub));
    assert.equal(rootProbes, 3, "a nested repository changes the boundary");
    const relocated = dir("root-cache-relocated");
    git(sub, "config", "core.worktree", relocated);
    assert.equal(runner.resolveWorktreeRoot(sub), realpathSync(relocated));
    assert.equal(rootProbes, 4, "core.worktree changes invalidate the cached root");
  } finally { childProcess.execFileSync = originalExec; syncBuiltinESMExports(); }
  console.log("PASS workspace root cache: warm paths skip Git; git init, nested repositories and worktree config invalidate");
  const kill = process.kill;
  try { process.kill = () => { const error = new Error("sandbox"); error.code = "EPERM"; throw error; }; assert.equal(store.isPidAlive(12345), true); }
  finally { process.kill = kill; }
  store.atomicWriteJson(store.SETTINGS_FILE, { providers: { codex: { plan: { model: "legacy-deep", effort: "high" }, build: { model: "legacy-standard", effort: "low" } } }, customProviders: [{ id: "custom", name: "Custom", protocol: "openai", baseUrl: "https://fixture.invalid", apiKey: "fixture-secret", model: "custom-model" }] });
  let settings = store.readSettings(); assert.equal(settings.workspaceConflictPolicy, "queue"); assert.equal(settings.providers.codex.modelProfiles.find((p) => p.id === "deep").model, "legacy-deep");
  assert.equal(settings.customProviders[0].modelProfiles[0].guardrails.text, "");
  settings = store.writeSettings({ providers: { codex: { deep: { model: "", effort: "" }, standard: { model: "", effort: "" }, guardrails: { text: "" } } } });
  assert.equal(settings.providers.codex.modelProfiles[0].guardrails.text, ""); assert(!Object.hasOwn(JSON.parse(readFileSync(store.SETTINGS_FILE)).providers.codex, "plan"));
  assert(runner.buildEffectivePrompt("hello", { isNew: true, readOnly: false, taskIntent: "analysis", guardrailsText: " rule " }).includes("[行为约束]\nrule"));
  assert(runner.buildEffectivePrompt("hello", { isNew: false, readOnly: false, taskIntent: "analysis", guardrailsText: "rule" }).includes("[分析约束]"));
  assert(!runner.buildEffectivePrompt("hello", { isNew: false, readOnly: true, guardrailsText: "rule" }).includes("[行为约束]"));
  assert.equal(runner.resolveSessionOptions({ taskMode: "plan" }).modelTier, "standard", "missing deep configuration falls back to default");
  assert.equal(runner.resolveSessionOptions({}, { existing: { provider: "codex", modelTier: "deep", requestedModel: "", requestedEffort: "" } }).modelTier, "deep");
  console.log("PASS workspace settings/prompt: EPERM; legacy tiers; saved empty guardrails; custom defaults; first-turn/analysis injection");

  process.env.CLEF_FIXTURE_REGISTRATION_DELAY_MS = "1500";
  const fifoDir = dir("fifo"), first = await start(fifoDir); await running(first.sessionId);
  assert.equal(store.JOBS_DIR, join(store.STATE_DIR, "jobs"));
  assert(existsSync(store.JOBS_DIR));
  assert(!readdirSync(store.JOBS_DIR).some((name) => name.includes(first.sessionId)), "worker consumes its state/jobs file");
  const second = await start(fifoDir), third = await start(fifoDir);
  assert(second.queued && third.queued); assert.deepEqual(ledger(fifoDir).queue.map((item) => item.sessionId), [second.sessionId, third.sessionId]);
  assert.equal(statSync(store.workspaceLedgerPath(runner.resolveWorktreeRoot(fifoDir))).mode & 0o777, 0o600);
  assert(second.waitCommand.includes(`${second.sessionId}:${second.turnId}`)); assert(runner.isTurnActive(store.readLiveState(second.sessionId)).active);
  assert.equal(store.deleteBridgeSession(second.sessionId), false);
  const queuedReply = await post("/api/reply", { id: second.sessionId, prompt: "queued follow-up" });
  assert.equal(queuedReply.status, 200); assert.equal(queuedReply.data.queued, true);
  assert.equal((await post("/api/queue/remove", { sessionId: second.sessionId, id: queuedReply.data.item.id })).status, 200);
  assert.equal((await post(`/api/delete?id=${second.sessionId}`, {})).status, 409);
  await post("/api/clear-history", {}); assert(store.getSessionMeta(second.sessionId));
  const detail = await buildSingleDetail(second.sessionId); assert.equal(detail.session.currentStep.label, "排队等待工作区释放");
  assert.equal(detail.session.taskIntent, "write");
  release(first.sessionId); await completed(first.sessionId);
  await Promise.all([1, 2].map(() => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", "await (await import(process.argv[1])).drainWorkspaceQueue(process.argv[2]);", fileURLToPath(new URL("../core/runner.mjs", import.meta.url)), runner.resolveWorktreeRoot(fifoDir)], { env: process.env, stdio: "ignore" });
    child.on("error", reject); child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`drain child exited ${code}`)));
  })));
  await running(second.sessionId); assert.equal(store.readLiveState(second.sessionId).turnId, second.turnId); assert.equal(store.readLiveState(third.sessionId).status, "queued");
  await until(() => invocations().filter((entry) => entry.session === second.sessionId).length === 1);
  assert.equal(invocations().filter((entry) => entry.session === second.sessionId).length, 1);
  release(second.sessionId); await completed(second.sessionId); await running(third.sessionId); release(third.sessionId); await completed(third.sessionId);
  delete process.env.CLEF_FIXTURE_REGISTRATION_DELAY_MS;
  console.log("PASS workspace FIFO: atomic reservation; exact IDs; 0600; active queued HTTP guards; concurrent drain claims once; terminal auto-drain");

  const waitingDir = dir("waiting"), waiting = await start(waitingDir, "FIXTURE_QUESTION");
  await until(() => store.readLiveState(waiting.sessionId)?.status === "waiting_input");
  const blocked = await start(waitingDir);
  const result = await waitForTargets({ ids: [`${blocked.sessionId}:${blocked.turnId}`], timeoutSec: 2, pollMsFast: 20 });
  assert.equal(result.timedOut, false); assert.equal(result.entries[0].state, "blocked_waiting_input"); assert.equal(result.entries[0].blockedByInfo[0].sessionId, waiting.sessionId); assert(result.text.includes("Continue?"));
  const master = await start(waitingDir, "master completes", { role: "master" }); await completed(master.sessionId); assert(!master.queued);
  const analysis = await start(waitingDir, "analysis completes", { taskIntent: "analysis", modelTier: "deep" }); await completed(analysis.sessionId); assert(!analysis.queued);
  const analysisWrite = await start(waitingDir, "write after analysis", { sessionId: analysis.sessionId }); assert(analysisWrite.queued); assert.equal(store.getSessionMeta(analysis.sessionId).taskIntent, "write");
  assert.equal((await runner.promoteQueuedToWorktree(analysis.sessionId)).ok, false);
  assert(runner.interruptSession(blocked.sessionId).ok); assert.equal(store.readLiveState(blocked.sessionId).status, "interrupted");
  assert(runner.interruptSession(analysis.sessionId).ok);
  assert(store.deleteBridgeSession(blocked.sessionId)); assert(!ledger(waitingDir).queue.some((item) => item.sessionId === blocked.sessionId));
  const resumed = await start(waitingDir, "answer yes", { sessionId: waiting.sessionId }); await completed(resumed.sessionId);
  console.log("PASS workspace waiting-input: retains write slot; blocked questions wake waiter; masters/analysis bypass; write resume does not inherit analysis; cancel/remove ledger");

  const manualDir = dir("manual-resolve"), manualRoot = runner.resolveWorktreeRoot(manualDir);
  const manualId = seedWaiting({ worktreeRoot: manualRoot, batchId: "manual-resolve-batch" });
  const manualTurn = store.readLiveState(manualId).turnId;
  store.atomicWriteJson(store.batchPath("manual-resolve-batch"), { tasks: [{ sessionId: manualId, turnId: manualTurn, state: "waiting_input" }] });
  store.atomicWriteJson(store.workspaceLedgerPath(manualRoot), { worktreeRoot: manualRoot, active: [{ sessionId: manualId, turnId: manualTurn }], queue: [] });
  const manualQueued = await start(manualDir, "FIXTURE_GATE released by manual resolution"); assert(manualQueued.queued);
  assert.equal((await post("/api/session/resolve-waiting", { sessionId: manualId }, false)).status, 403);
  assert.equal((await post("/api/session/resolve-waiting", { sessionId: manualId, reason: "superseded" })).status, 400);
  const manualResolution = await runner.resolveWaitingSession(manualId); assert(manualResolution.ok, manualResolution.error);
  await running(manualQueued.sessionId);
  const manualLive = store.readLiveState(manualId), manualMeta = store.getSessionMeta(manualId);
  assert.equal(manualLive.status, "completed"); assert.equal(manualLive.questionInfo, null); assert.equal(manualLive.resolvedReason, "manual"); assert.equal(manualLive.currentStep.label, "已处理");
  assert.equal(manualMeta.status, "completed"); assert.equal(manualMeta.questionInfo, null); assert.equal(manualMeta.activeTurnId, manualTurn);
  assert.equal(store.readJsonSafe(store.batchPath("manual-resolve-batch")).tasks[0].state, "done");
  assert(!ledger(manualDir).active.some((item) => item.sessionId === manualId));
  const manualEvents = readFileSync(store.eventsPath(manualId), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(manualEvents.filter((event) => event.type === "turn_complete" && event.resolved && event.turnId === manualTurn).length, 1);
  assert.equal(store.parseBridgeEventsIncremental(store.eventsPath(manualId)).turns.at(-1).questionInfo, null);
  assert.equal((await buildSingleDetail(manualId)).session.currentStep.label, "已处理");
  assert.equal((await runner.resolveWaitingSession(manualId)).ok, false);
  release(manualQueued.sessionId); await completed(manualQueued.sessionId);
  for (const riskLevel of ["normal", "high"]) {
    const id = seedWaiting({ riskLevel });
    const resolved = await post("/api/session/resolve-waiting", { sessionId: id }); assert(resolved.data.ok, resolved.data.error);
    assert.equal(store.readLiveState(id).questionInfo, null); assert.equal(store.getSessionMeta(id).status, "completed");
  }
  const readonlyWaiting = seedWaiting({ readonlyNative: true });
  assert.equal((await runner.resolveWaitingSession(readonlyWaiting)).ok, false);
  assert.equal((await runner.resolveWaitingSession(randomUUID())).ok, false);
  assert.equal((await post("/api/session/resolve-waiting", { sessionId: readonlyWaiting })).status, 400);
  console.log("PASS waiting resolution: authenticated manual normal/high API; readonly/missing rejection; live/meta/event/batch closure; live lock released before FIFO drain");

  const supersedeMaster = "supersede-master", supersedeDir = dir("supersede");
  const delivered = seedWaiting({ masterSessionId: supersedeMaster });
  const undelivered = seedWaiting({ masterSessionId: supersedeMaster });
  const highWaiting = seedWaiting({ masterSessionId: supersedeMaster, riskLevel: "high", deliveredAtMs: Date.now() });
  const orphanWaiting = seedWaiting({ deliveredAtMs: Date.now() });
  const otherMasterWaiting = seedWaiting({ masterSessionId: "other-master", deliveredAtMs: Date.now() });
  const sameBatchWaiting = seedWaiting({ masterSessionId: supersedeMaster, batchId: "same-batch", deliveredAtMs: Date.now() });
  const unassociated = seedWaiting({ masterSessionId: supersedeMaster, deliveredAtMs: Date.now(), associate: false });
  // A stale association cannot pull another master's session into automatic resolution.
  store.trackMasterAssociation(supersedeMaster, { sessionId: otherMasterWaiting });
  const delivery = await waitForTargets({ ids: [delivered], timeoutSec: 1 }); assert(delivery.text.includes("Continue?"));
  const deliveredAtMs = store.readLiveState(delivered).questionInfo.deliveredAtMs; assert(deliveredAtMs);
  assert.equal(delivery.entries[0].live.questionInfo.deliveredAtMs, deliveredAtMs);
  await waitForTargets({ ids: [delivered], timeoutSec: 1 }); assert.equal(store.readLiveState(delivered).questionInfo.deliveredAtMs, deliveredAtMs);
  assert.equal((await runner.resolveWaitingSession(highWaiting, { reason: "superseded" })).ok, false);
  const defaultChild = await start(supersedeDir, "default keeps waiting", { masterSessionId: supersedeMaster }); await completed(defaultChild.sessionId);
  assert.equal(store.readLiveState(delivered).status, "waiting_input");
  const resumedChild = await start(supersedeDir, "resume keeps waiting", { sessionId: defaultChild.sessionId, supersedeWaiting: true }); await completed(resumedChild.sessionId);
  assert.equal(store.readLiveState(delivered).status, "waiting_input");
  const newMaster = await start(supersedeDir, "master keeps waiting", { role: "master", masterSessionId: supersedeMaster, supersedeWaiting: true }); await completed(newMaster.sessionId);
  assert.equal(store.readLiveState(delivered).status, "waiting_input");
  const noMasterChild = await start(supersedeDir, "no master keeps waiting", { supersedeWaiting: true }); await completed(noMasterChild.sessionId);
  assert.equal(store.readLiveState(orphanWaiting).status, "waiting_input"); assert.equal(store.readLiveState(delivered).status, "waiting_input");
  const nextChild = await start(supersedeDir, "explicit next task", { masterSessionId: supersedeMaster, batchId: "same-batch", supersedeWaiting: true }); await completed(nextChild.sessionId);
  assert.equal(store.readLiveState(delivered).status, "completed"); assert.equal(store.readLiveState(delivered).resolvedReason, "superseded");
  assert.equal(store.readLiveState(delivered).currentStep.label, "已完成（主会话已继续）");
  for (const id of [undelivered, unassociated]) assert.equal(store.readLiveState(id).resolvedReason, "superseded", `later sibling also resolves legacy/unassociated ${id}`);
  for (const id of [highWaiting, orphanWaiting, otherMasterWaiting, sameBatchWaiting]) assert.equal(store.readLiveState(id).status, "waiting_input", `must preserve ${id}`);
  const autoLockDir = dir("supersede-lock"), autoLockRoot = runner.resolveWorktreeRoot(autoLockDir);
  const autoLockId = seedWaiting({ masterSessionId: "auto-lock-master", worktreeRoot: autoLockRoot, deliveredAtMs: Date.now() });
  store.atomicWriteJson(store.workspaceLedgerPath(autoLockRoot), { worktreeRoot: autoLockRoot, active: [{ sessionId: autoLockId, turnId: store.readLiveState(autoLockId).turnId }], queue: [] });
  const autoUnlocked = await start(autoLockDir, "automatic resolution precedes registration", { masterSessionId: "auto-lock-master", supersedeWaiting: true });
  assert(!autoUnlocked.queued); await completed(autoUnlocked.sessionId); assert.equal(store.readLiveState(autoLockId).status, "completed");
  console.log("PASS waiting supersession: wait delivery persisted once; later same-master child resolves normal questions including undelivered/unassociated legacy rows; excludes default/resume/master/no-master/same-batch/high");

  const lazyDir = dir("lazy"), deadId = "aaaaaaaa-0000-4000-8000-000000000099";
  store.upsertSessionMeta(deadId, { status: "running", provider: "codex", activeTurnId: "dead", cwd: lazyDir });
  store.writeLiveState(deadId, { sessionId: deadId, turnId: "dead", status: "running", pid: 99999999 });
  store.atomicWriteJson(store.workspaceLedgerPath(runner.resolveWorktreeRoot(lazyDir)), { worktreeRoot: runner.resolveWorktreeRoot(lazyDir), active: [{ sessionId: deadId, turnId: "dead", pid: 99999999 }], queue: [] });
  const reconciled = await start(lazyDir, "after stale pid"); assert(!reconciled.queued); await completed(reconciled.sessionId);

  const exactDir = dir("exact"), exact = await start(exactDir, "first exact"); await completed(exact.sessionId);
  const later = await start(exactDir, "FIXTURE_GATE", { sessionId: exact.sessionId }); await running(later.sessionId);
  const old = await waitForTargets({ ids: [`${exact.sessionId}:${exact.turnId}`], timeoutSec: 1 });
  assert.equal(old.entries[0].state, "done"); assert(old.text.includes("first exact")); assert(!old.text.includes("FIXTURE_GATE"));
  const future = await waitForTargets({ ids: [`${exact.sessionId}:future-turn`], timeoutSec: 1, pollMsFast: 20 });
  assert(future.timedOut); assert.equal(future.entries[0].state, "waiting");
  assert.equal(parseTargetToken(`${exact.sessionId}:bad:token`), null); release(later.sessionId); await completed(later.sessionId);
  const highId = "aaaaaaaa-0000-4000-8000-000000000088";
  store.upsertSessionMeta(highId, { provider: "codex", status: "waiting_input" }); store.writeLiveState(highId, { turnId: "high", status: "waiting_input", questionInfo: { riskLevel: "high", question: "Confirm?" } });
  const highRunning = await start(dir("high-running")); await running(highRunning.sessionId);
  const early = await waitForTargets({ ids: [highId, highRunning.sessionId], timeoutSec: 2 }); assert(early.earlyHighRisk); assert(!early.timedOut);
  release(highRunning.sessionId); await completed(highRunning.sessionId);
  console.log("PASS workspace waiter: dead-PID reconciliation; session:turn historical completion vs not-started; multi-target high-risk wake");

  const batchDir = dir("batch"), batch = await runner.startBatch({ tasks: [{ prompt: "FIXTURE_GATE", label: "first" }, { prompt: "second", label: "second" }, { prompt: "cancel", label: "cancel" }], cwd: batchDir, isolation: "shared", maxParallel: 1 });
  assert(batch.ok); assert(batch.batch.tasks.every((task) => task.sessionId && task.turnId));
  const [b1, b2, b3] = batch.batch.tasks; await running(b1.sessionId); assert.equal(store.getSessionMeta(b2.sessionId).status, "queued");
  assert(runner.interruptSession(b3.sessionId).ok); release(b1.sessionId); await completed(b1.sessionId); await completed(b2.sessionId); assert.equal(store.readLiveState(b2.sessionId).turnId, b2.turnId);
  const resumeBase = await start(dir("batch-resume"), "claude original", { provider: "claude" }); await completed(resumeBase.sessionId);
  const resumeBatch = await runner.startBatch({ tasks: [{ session_id: resumeBase.sessionId, prompt: "claude resumed", label: "resume" }], provider: "codex", cwd: root });
  assert(resumeBatch.ok); assert.equal(resumeBatch.batch.tasks[0].resumeSessionId, resumeBase.sessionId); assert.equal(resumeBatch.batch.tasks[0].provider, "claude"); assert.equal(resumeBatch.batch.tasks[0].worktree, null);
  await completed(resumeBase.sessionId); assert.equal(store.getSessionMeta(resumeBase.sessionId).provider, "claude");

  // Both preflight failure and asynchronous spawn failure must await drain before worker exit.
  const failDir = dir("preflight"), holding = await start(failDir); await running(holding.sessionId);
  store.writeSettings({ customProviders: [{ id: "bad", name: "Missing key", protocol: "openai", baseUrl: "https://fixture.invalid", model: "fixture" }] });
  const failing = await start(failDir, "preflight fails", { customProviderId: "bad" }), next = await start(failDir, "after preflight");
  release(holding.sessionId); await until(() => store.readLiveState(failing.sessionId)?.status === "failed"); await completed(next.sessionId);
  const missingDir = dir("spawn-fail"), missingBin = process.env.CLEF_CLAUDE_BIN;
  process.env.CLEF_CLAUDE_BIN = join(root, "missing-model-cli"); const missing = await start(missingDir, "spawn fails", { provider: "claude" }); process.env.CLEF_CLAUDE_BIN = missingBin;
  const afterMissing = await start(missingDir, "after spawn fail"); await until(() => store.readLiveState(missing.sessionId)?.status === "failed"); await completed(afterMissing.sessionId);
  console.log("PASS workspace batch/failure: preallocated queued IDs; maxParallel cancellation; independent resumeSessionId/provider inheritance; preflight/spawn failure drains");

  const repo = dir("git-repo"); git(repo, "init", "-q"); writeFileSync(join(repo, "file.txt"), "base"); mkdirSync(join(repo, "sub")); writeFileSync(join(repo, "sub", "tracked.txt"), "base"); git(repo, "add", ".");
  const tree = git(repo, "write-tree"), head = git(repo, "commit-tree", tree, "-m", "fixture"); git(repo, "update-ref", "HEAD", head);
  const sub = join(repo, "sub"); assert.equal(runner.resolveWorktreeRoot(sub), realpathSync(repo));
  const owner = await start(repo); await running(owner.sessionId);
  const promote = await start(sub, "FIXTURE_GATE parallel promoted"); assert(promote.queued);
  assert.equal((await post("/api/session/promote-worktree", { sessionId: promote.sessionId }, false)).status, 403);
  const promoted = await post("/api/session/promote-worktree", { sessionId: promote.sessionId }); assert(promoted.data.ok, promoted.data.error);
  await running(promote.sessionId); const promotedMeta = store.getSessionMeta(promote.sessionId); assert(promotedMeta.isolation.worktree); assert.notEqual(promotedMeta.cwd, sub);
  assert(ledger(promotedMeta.cwd).active.some((item) => item.sessionId === promote.sessionId));
  release(promote.sessionId); await completed(promote.sessionId);
  const promotedDetail = await buildSingleDetail(promote.sessionId); assert(promotedDetail.session.isolation.diff);
  const index = git(promotedMeta.cwd, "rev-parse", "--git-path", "index"), indexBefore = readFileSync(index);
  writeFileSync(join(promotedMeta.cwd, "untracked.txt"), "inspect only");
  const wtWait = await waitForTargets({ ids: [`${promote.sessionId}:${promote.turnId}`], timeoutSec: 1 }); assert(wtWait.text.includes(promotedMeta.isolation.worktree)); assert(indexBefore.equals(readFileSync(index)));
  const cleanup = await post("/api/session/cleanup-worktree", { sessionId: promote.sessionId }); assert(cleanup.data.needsConfirm);
  assert((await post("/api/session/cleanup-worktree", { sessionId: promote.sessionId, force: true })).data.cleaned);
  store.writeSettings({ workspaceConflictPolicy: "worktree" });
  const isolated = await start(repo, "policy parallel"); assert(isolated.isolation.worktree && !isolated.queued); await completed(isolated.sessionId);
  assert(runner.cleanupSessionWorktree({ sessionId: isolated.sessionId, force: true }).cleaned);
  release(owner.sessionId); await completed(owner.sessionId);
  const nonGit = dir("fallback"), nonOwner = await start(nonGit); await running(nonOwner.sessionId);
  const fallback = await start(nonGit, "fallback queues"); assert(fallback.queued); release(nonOwner.sessionId); await completed(fallback.sessionId);
  console.log("PASS workspace worktree: canonical repo root/subdir; promote CAS/auth; detail/diff index untouched; shared cleanup API; automatic conflict worktree/non-Git queue fallback");

  let now = 1000;
  observeQuota([{ provider: "codex", family: "null", window: "5h", usedPct: 20, resetsAt: null, observedAtMs: now }, { provider: "claude", family: "weekly", window: "weekly", usedPct: 30, resetsAt: null, observedAtMs: now }, { provider: "antigravity", family: "active", window: "5h", usedPct: 40, resetsAt: new Date(now + 600_000).toISOString(), observedAtMs: now }]);
  const reader = createQuotaReader({ homes: [], now: () => now }); now += 600_001;
  let quotas = reader.inspect(); assert(quotas.find((r) => r.family === "active").windowReset); assert(!quotas.find((r) => r.family === "null").stale);
  assert.equal(quotas.find((r) => r.provider === "claude").syncMode, "passive"); assert.equal(quotas.find((r) => r.provider === "antigravity").syncMode, "active");
  now += 5 * 3600_000; quotas = reader.inspect(); assert(quotas.find((r) => r.family === "null").windowReset); assert(!quotas.find((r) => r.family === "weekly").windowReset);
  now += 7 * 86400_000; assert(reader.inspect().every((r) => r.stale === r.windowReset && r.windowReset));
  console.log("PASS workspace quota: injected clock; explicit/null reset boundaries; weekly vs 5h; active/passive sync; stale equals windowReset");
} finally {
  for (const session of Object.values(store.readSessionsIndex().sessions || {})) {
    const live = store.readLiveState(session.sessionId); if (live?.status === "queued") runner.interruptSession(session.sessionId);
    if (live?.pid && ["running", "starting", "interrupting"].includes(live.status)) { try { process.kill(live.pid, "SIGTERM"); } catch {} }
  }
  server.closeAllConnections(); await new Promise((r) => server.close(r));
}
