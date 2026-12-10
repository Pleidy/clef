#!/usr/bin/env node
/** Zero-token integration tests. Every mutation stays in an isolated temp HOME. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = mkdtempSync(join(os.tmpdir(), "clef-optimization-test-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CLEF_CODEX_HOME: join(root, ".clef/codex-home"),
  BRIDGE_CODEX_HOME: join(root, ".clef/codex-home"), CODEX_HOME: join(root, ".codex"), CLEF_FIXTURE_DIR: join(root, "processes"), CLEF_UPDATER_DISABLED: "1" });
const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const json = (file, data) => put(file, JSON.stringify(data));
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
for (const [key, source] of [["CLEF_AGY_BIN", "fake-cli.mjs"], ["CLEF_CODEX_BIN", "fake-cli.mjs"], ["CLEF_CLAUDE_BIN", "fake-cli.mjs"], ["CLEF_PS_BIN", "fake-ps.mjs"]]) {
  const file = join(root, "bin", key);
  put(file, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fileURLToPath(new URL(`./fixtures/${source}`, import.meta.url)))} "$@"\n`);
  chmodSync(file, 0o700); process.env[key] = file;
}
mkdirSync(process.env.CLEF_FIXTURE_DIR, { recursive: true });
const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port);
await new Promise((resolve) => reservation.close(resolve));
const store = await import("../core/store.mjs");
const runner = await import("../core/runner.mjs");
const { classifyStopCause, parseResetTime } = await import("../core/stop-cause.mjs");
const { collectDescendants, isWorkerExecPid, signalSnapshot, reapSnapshot } = await import("../core/process-tree.mjs");
const { parseAgyQuota, parseCodexQuota, parseClaudeQuota, createQuotaReader, observeQuota, QUOTA_TTL_MS } = await import("../core/quota.mjs");
const { parseAgyUsageText, createCliAuth } = await import("../core/cli-auth.mjs");
const agy = await import("../adapters/antigravity.mjs"), claude = await import("../adapters/claude.mjs"), codex = await import("../adapters/codex.mjs");
const { waitForTargets } = await import("../core/wait.mjs");
const { server, buildSingleDetail } = await import("../monitor/server.mjs");
store.writeSettings({ providers: { claude: { enabled: true }, antigravity: { enabled: true }, codex: { enabled: true, plan: { model: "", effort: "" }, build: { model: "", effort: "" } } } });
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const page = await (await fetch(base)).text();
const token = page.match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = async (path, body) => {
  const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const result = fn(); if (result) return result; await sleep(25); }
  throw new Error("Fixture timeout");
}
const invocations = () => { try { return readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse); } catch { return []; } };
const trackedPids = new Set();
const start = async (provider, prompt, extra = {}) => {
  const result = await runner.startWorkerSession({ provider, prompt, cwd: root, ...extra });
  assert(result.ok, result.error); trackedPids.add(result.pid); return result.sessionId;
};
try {
  // Real recorded quota formats: both agy families, inverted percentages, epoch,
  // Codex primary=weekly, and fractional Claude utilization.
  let now = Date.parse("2026-12-07T03:02:00Z");
  const usageText = readFileSync(new URL("./fixtures/agy-usage.tsv", import.meta.url), "utf8");
  const [codexEvent, claudeEvent] = readFileSync(new URL("./fixtures/quota-events.jsonl", import.meta.url), "utf8").trim().split("\n").map(JSON.parse);
  const agyQuota = parseAgyQuota(usageText, now);
  assert.equal(agyQuota.length, 4); assert.equal(agyQuota[0].usedPct, 49); assert.equal(agyQuota[1].usedPct, 14);
  assert.equal(agyQuota[2].resetsAt, null); assert.equal(parseAgyUsageText(usageText).records.length, 4);
  const cxQuota = parseCodexQuota(codexEvent, now), ccQuota = parseClaudeQuota(claudeEvent, now);
  assert.deepEqual(cxQuota.map((r) => [r.window, r.usedPct]), [["weekly", 32], ["5h", 14]]);
  assert.deepEqual(ccQuota.map((r) => [r.window, r.usedPct]), [["5h", 12], ["weekly", 46]]);
  const rollout = join(root, ".codex/sessions/2026/12/07/rollout-quota.jsonl"), archived = join(root, ".clef/codex-home/archived_sessions/rollout-archived.jsonl");
  put(rollout, JSON.stringify(codexEvent) + "\n"); put(archived, JSON.stringify({ ...codexEvent, timestamp: "2026-12-07T03:00:01Z" }) + "\n");
  const log = join(store.LOGS_DIR, "quota.log"); put(log, JSON.stringify(claudeEvent) + "\n");
  const reader = createQuotaReader({ homes: [join(root, ".codex"), join(root, ".clef/codex-home")], now: () => now });
  observeQuota(agyQuota); let quotas = reader.inspect(); assert.equal(quotas.length, 8);
  const bytes = reader.diagnostics.bytesRead; reader.inspect(); assert.equal(reader.diagnostics.bytesRead, bytes);
  reader.inspect({ force: true }); assert.equal(reader.diagnostics.bytesRead, bytes, "unchanged rollout bytes are never reread");
  const nextEvent = structuredClone(codexEvent); nextEvent.timestamp = "2026-12-07T03:03:00Z"; nextEvent.payload.rate_limits.primary.used_percent = 40;
  const line = JSON.stringify(nextEvent) + "\n"; appendFileSync(rollout, line.slice(0, 60));
  reader.inspect({ force: true }); appendFileSync(rollout, line.slice(60)); quotas = reader.inspect({ force: true });
  assert.equal(quotas.find((r) => r.provider === "codex" && r.window === "weekly").usedPct, 40);
  now += QUOTA_TTL_MS + 120_000;
  const beyondTtl = reader.inspect();
  assert(beyondTtl.some((r) => !r.stale));
  assert(beyondTtl.every((r) => r.stale === r.windowReset && r.windowReset === (r.resetsAt ? now > Date.parse(r.resetsAt) : now - r.observedAtMs > (r.window === "weekly" ? 7 * 86400_000 : 5 * 3600_000))));
  const afterWindow = now; now += 8 * 86400_000; assert(reader.inspect().every((r) => r.stale && r.windowReset)); now = afterWindow;
  codex.parseStreamLine({ type: "token_count", rate_limits: codexEvent.payload.rate_limits }, {});
  claude.parseStreamLine(claudeEvent, {});
  const auth = createCliAuth(); const inspected = await auth.inspect({ provider: "antigravity", force: true });
  assert.equal(inspected.auth.antigravity.quotas.length, 4);
  let authCalls = 0;
  const cachedAuth = createCliAuth({ run: async () => { authCalls++; return { stdout: usageText }; }, quota: reader });
  await cachedAuth.inspect({ provider: "antigravity" }); await cachedAuth.inspect({ provider: "antigravity" }); assert.equal(authCalls, 2);
  createCliAuth().clearCache("antigravity"); await cachedAuth.inspect({ provider: "antigravity" }); assert.equal(authCalls, 4, "worker invalidation is observed by another auth instance");
  put(join(root, "quota-unwritable"), "not a directory"); assert.doesNotThrow(() => observeQuota(agyQuota, join(root, "quota-unwritable")));
  assert((await (await fetch(base + "/api/quota")).json()).quotas.length >= 8);
  console.log("PASS optimization quota: 4-column/two-family agy; epoch/null; primary weekly; Claude fractions; dual homes/archive offsets/partial lines; TTL/stale; adapters/API");

  const failureCases = [
    ["You've hit your usage limit. Try again at 2026-12-08T00:00:00Z", "quota_exceeded"],
    ["Quota exceeded; try again in 127h14m10s", "quota_exceeded"],
    ["You've hit your limit · resets 7pm (Asia/Shanghai)", "quota_exceeded"],
    ["invalid_grant", "signed_out"], ["OAuth token has expired", "signed_out"], ["Please run /login", "signed_out"], ["Not logged in", "signed_out"],
    ["already has an active writer", "open_elsewhere"], ["context window exceeded", "context_full"], ["ECONNRESET", "network"], ["I cannot assist with this request", "refused"],
  ];
  for (const [errorMessage, cause] of failureCases) assert.equal(classifyStopCause({ errorMessage, provider: "codex", now }).cause, cause);
  assert.equal(classifyStopCause({ finalMessage: "OK" }), null);
  assert.equal(parseResetTime("try again in 127h14m10s", 0), new Date((127 * 3600 + 14 * 60 + 10) * 1000).toISOString());
  assert.equal(parseResetTime("resets 7pm (Asia/Shanghai)", Date.parse("2026-12-07T03:00:00Z")), "2026-12-07T11:00:00.000Z");
  assert.equal(parseResetTime("resets 7pm (America/Los_Angeles)", Date.parse("2026-12-07T03:00:00Z")), "2026-12-07T03:00:00.000Z".replace("07T03", "08T03"));
  assert(parseResetTime("try again at 11:22 PM", now));
  assert(parseResetTime("try again at 11:22 PM on December 8th, 2026.", now));
  console.log("PASS optimization stopCause: all six causes; provider reset formats/time zones; no false success classification");

  let helpCalls = 0;
  const caps = agy.detectAgyCapabilities("fixture-capabilities", "1.0", (_bin, args, options) => { helpCalls++; assert.deepEqual(args, ["--help"]); assert.equal(options.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true"); return "--disable-slash-commands\n--input-format (text, stream-json)"; });
  agy.detectAgyCapabilities("fixture-capabilities", "1.0", () => { throw new Error("cache miss"); }); assert.equal(helpCalls, 1);
  assert(caps.disableSlashCommands && caps.inputFormatStreamJson);
  const agCommand = agy.buildCommand({ prompt: "/swarm literal", cwd: root, capabilities: caps });
  assert(agCommand.args.includes("--disable-slash-commands")); assert(agCommand.args.includes("-p"), "unverified stdin must retain the compatible fallback");
  assert(!agy.buildCommand({ prompt: "test", cwd: root, capabilities: {} }).args.includes("--disable-slash-commands"));
  const stdinCommand = agy.buildCommand({ prompt: "literal", cwd: root, capabilities: { ...caps, stdinValidated: true } });
  assert.equal(JSON.parse(stdinCommand.stdinText).event, "user"); assert(!stdinCommand.args.includes("literal"));
  const ccCommand = claude.buildCommand({ prompt: "literal private prompt", cwd: root });
  assert.equal(ccCommand.stdinText, "literal private prompt"); assert(!ccCommand.args.includes(ccCommand.stdinText)); assert(!ccCommand.args.includes("--disable-slash-commands"));
  const agCtx = {}; agy.parseStreamLine({ event: "result", result: { status: "ERROR", finished_reason: "interrupted", conversation_id: "resume-id" } }, agCtx);
  assert.equal(agCtx.errorMessage, ""); assert.equal(agCtx.nativeSessionId, "resume-id");

  const tree = collectDescendants(20, "1 0 1\n10 1 10\n20 10 10\n21 20 21\n22 21 21\n99 1 10\n");
  assert.deepEqual(tree.map((r) => r.pid), [20, 21, 22]);
  const kills = []; signalSnapshot(tree, 20, "SIGINT", (pid, signal) => kills.push([pid, signal]));
  assert(kills.some(([pid]) => pid === -21)); assert(!kills.some(([pid]) => pid === -10 || pid === 99)); assert(kills.some(([pid, signal]) => pid === 20 && signal === "SIGINT"));
  assert(isWorkerExecPid(10, (args) => { assert.deepEqual(args, ["-o", "command=", "-p", "10"]); return "node /fixture/core/worker-exec.mjs job"; }));
  assert(!isWorkerExecPid(10, () => "node /fixture/other.mjs /fixture/worker-exec.mjs"));
  let shots = 0; await reapSnapshot([{ pid: 31 }, { pid: 32 }], { delayMs: 1, retryMs: 1, kill: (pid, signal) => { assert([31, 32].includes(pid)); if (signal === "SIGKILL") shots++; } });
  assert.equal(shots, 6);
  console.log("PASS optimization capability/process helpers: version cache; no Claude slash flag; agy interruption; BFS/shared-group exclusion; verified worker command; bounded snapshot-only escalation");

  for (const provider of ["codex", "antigravity"]) {
    const sid = await start(provider, "FIXTURE_TREE");
    const grandFile = join(process.env.CLEF_FIXTURE_DIR, `${sid}.grandchild`);
    await until(() => existsSync(grandFile)); const grand = Number(readFileSync(grandFile)); trackedPids.add(grand);
    await until(() => Boolean(store.getSessionMeta(sid)?.nativeSessionId));
    const old = store.readLiveState(sid);
    const response = await post(`/api/interrupt?id=${store.getSessionMeta(sid).nativeSessionId}`, {}); assert.equal(response.status, 200);
    assert.equal(store.readLiveState(sid).status, "interrupting");
    const blocked = await runner.startWorkerSession({ sessionId: sid, prompt: "too early" }); assert.equal(blocked.ok, false);
    await until(() => store.readLiveState(sid)?.status === "interrupted" && store.getSessionMeta(sid)?.status === "interrupted");
    await until(() => !store.isPidAlive(grand));
    assert(!store.readLiveState(sid).error); assert.equal(store.getSessionMeta(sid).status, "interrupted");
    const events = readFileSync(store.eventsPath(sid), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(events.filter((e) => e.type === "turn_complete").length, 1);
    const resumed = await runner.startWorkerSession({ sessionId: sid, prompt: "after interrupt" }); assert(resumed.ok, resumed.error); trackedPids.add(resumed.pid);
    assert.equal(store.writeLiveState(sid, { ...old, status: "failed" }), false);
    store.upsertSessionMeta(sid, { status: "failed", error: "stale worker" }, { expectedTurnId: old.turnId });
    assert.notEqual(store.getSessionMeta(sid).error, "stale worker");
    await until(() => store.readLiveState(sid)?.status === "completed");
    const signal = readFileSync(join(process.env.CLEF_FIXTURE_DIR, "signals.jsonl"), "utf8").trim().split("\n").map(JSON.parse).find((r) => r.session === sid);
    assert.equal(signal.signal, provider === "antigravity" ? "SIGINT" : "SIGTERM");
  }
  const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); trackedPids.add(unrelated.pid);
  json(join(process.env.CLEF_FIXTURE_DIR, `${unrelated.pid}.process.json`), { pid: unrelated.pid, ppid: 0, pgid: 0, command: "node /fixture/unrelated.mjs" });
  store.upsertSessionMeta("reused-pid", { status: "running", provider: "codex" });
  store.writeLiveState("reused-pid", { sessionId: "reused-pid", status: "running", turnId: "reuse", pid: unrelated.pid });
  assert.equal(runner.interruptSession("reused-pid").ok, false); assert(store.isPidAlive(unrelated.pid)); assert.equal(store.readLiveState("reused-pid").status, "running");
  unrelated.kill("SIGTERM");
  const stuckFile = join(root, "stuck", "worker-exec.mjs"), readyFile = join(root, "agent-bridge-job-fallback-worker-1.json");
  put(stuckFile, 'import { writeFileSync } from "node:fs"; process.on("SIGTERM", () => {}); writeFileSync(process.argv[2], "ready"); setInterval(() => {}, 1000);');
  const stuck = spawn(process.execPath, [stuckFile, readyFile], { detached: true, stdio: "ignore" }); trackedPids.add(stuck.pid);
  await until(() => existsSync(readyFile));
  json(join(process.env.CLEF_FIXTURE_DIR, `${stuck.pid}.process.json`), { pid: stuck.pid, ppid: process.pid, pgid: stuck.pid, command: `${process.execPath} ${stuckFile} ${readyFile}` });
  store.upsertSessionMeta("fallback-worker", { status: "running", activeTurnId: "fallback-turn", provider: "codex", nativeSessionId: "native-fallback-worker" });
  store.writeLiveState("fallback-worker", { status: "running", turnId: "fallback-turn", pid: stuck.pid });
  const interruptedAt = Date.now(); assert(runner.interruptSession("native-fallback-worker").ok);
  assert(Date.now() - interruptedAt < 1000, "runner interruption must return before the fallback timer");
  await until(() => store.readLiveState("fallback-worker")?.status === "interrupted", 9000); await until(() => !store.isPidAlive(stuck.pid));
  const fallbackEvents = readFileSync(store.eventsPath("fallback-worker"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(fallbackEvents.filter((e) => e.type === "turn_complete").length, 1); assert(fallbackEvents.find((e) => e.type === "turn_complete").fallback);
  assert(fallbackEvents.some((e) => e.type === "queue.paused"));
  console.log("PASS optimization real fake-CLI E2E: Codex+agy detached grandchildren killed; correct SIGINT/SIGTERM; interrupting blocks resume; one terminal event; turnId guards; unrelated PID never signaled");

  const standalone = await start("codex", "FIXTURE_HOLD");
  await until(() => invocations().some((r) => r.session === standalone));
  const beforeDetail = await buildSingleDetail(standalone);
  assert.equal((await post("/api/queue", { sessionId: standalone, prompt: "queued alpha" })).status, 200);
  const queuedBeta = await post("/api/queue", { sessionId: standalone, prompt: "queued beta" }); assert(queuedBeta.data.ok);
  const afterDetail = await buildSingleDetail(standalone); assert.notEqual(beforeDetail.etag, afterDetail.etag); assert.equal(afterDetail.session.queuedMessages.length, 2);
  await until(() => invocations().filter((r) => r.session === standalone).length === 3);
  assert.deepEqual(invocations().filter((r) => r.session === standalone).slice(1).map((r) => r.prompt.split("\n").at(-1)), ["queued alpha", "queued beta"]);
  await until(() => store.readLiveState(standalone)?.status === "completed"); assert.equal(store.readQueuedMessages(standalone).length, 0);
  const immediate = await start("antigravity", "FIXTURE_TREE");
  await until(() => existsSync(join(process.env.CLEF_FIXTURE_DIR, `${immediate}.grandchild`)));
  const immediateGrand = Number(readFileSync(join(process.env.CLEF_FIXTURE_DIR, `${immediate}.grandchild`))); trackedPids.add(immediateGrand);
  assert((await post("/api/queue", { sessionId: immediate, prompt: "immediate text", immediate: true })).data.ok);
  await until(() => invocations().filter((r) => r.session === immediate).length === 2); await until(() => store.readLiveState(immediate)?.status === "completed");
  assert(!store.isPidAlive(immediateGrand));
  const manual = await start("codex", "FIXTURE_TREE");
  await until(() => existsSync(join(process.env.CLEF_FIXTURE_DIR, `${manual}.grandchild`)));
  trackedPids.add(Number(readFileSync(join(process.env.CLEF_FIXTURE_DIR, `${manual}.grandchild`))));
  const removable = await post("/api/queue", { sessionId: manual, prompt: "remove me" });
  assert((await post("/api/queue/remove", { sessionId: manual, id: removable.data.item.id })).data.removed);
  await post("/api/queue", { sessionId: manual, prompt: "keep after manual stop" }); runner.interruptSession(manual);
  await until(() => store.readLiveState(manual)?.status === "interrupted"); assert.equal(store.readQueuedMessages(manual).length, 1);
  assert.equal(invocations().filter((r) => r.session === manual).length, 1);
  const waiting = await start("codex", "FIXTURE_HOLD FIXTURE_QUESTION");
  await until(() => invocations().some((r) => r.session === waiting)); await post("/api/queue", { sessionId: waiting, prompt: "answer yes" });
  await until(() => invocations().filter((r) => r.session === waiting).length === 2);
  const waitingEvents = readFileSync(store.eventsPath(waiting), "utf8").trim().split("\n").map(JSON.parse);
  assert(waitingEvents.some((event) => event.type === "turn_complete" && event.status === "waiting_input"));
  const external = await start("codex", "FIXTURE_HOLD", { masterSessionId: "outside-master", masterCaller: "antigravity" });
  await until(() => invocations().some((r) => r.session === external));
  assert.equal((await post("/api/queue", { sessionId: external, prompt: "external child follow-up", immediate: true })).status, 200);
  await until(() => invocations().filter((r) => r.session === external).length === 2);
  const failed = await start("codex", "FIXTURE_HOLD FIXTURE_QUOTA");
  await until(() => invocations().some((r) => r.session === failed)); await post("/api/queue", { sessionId: failed, prompt: "keep after failure" });
  await until(() => store.readLiveState(failed)?.status === "failed"); assert.equal(store.readQueuedMessages(failed).length, 1);
  assert.equal(store.readLiveState(failed).stopCause.cause, "quota_exceeded"); assert.equal(store.getSessionMeta(failed).stopCause.cause, "quota_exceeded");
  const waited = await waitForTargets({ ids: [failed], timeoutSec: 1 }); assert.match(waited.text, /cause: quota_exceeded/); assert.equal(waited.entries[0].cause, "quota_exceeded");
  const signedOut = await start("claude", "FIXTURE_SIGNED_OUT"); await until(() => store.readLiveState(signedOut)?.status === "failed");
  assert.equal(store.readLiveState(signedOut).stopCause.cause, "signed_out"); assert(store.readJsonSafe(join(store.STATE_DIR, "auth-invalidation.json"), {}).claude);
  const cc = await start("claude", "private stdin prompt", { title: "stdin fixture" }); await until(() => store.readLiveState(cc)?.status === "completed");
  const ccInvocation = invocations().find((r) => r.session === cc); assert(ccInvocation.prompt.includes("private stdin prompt")); assert(!ccInvocation.args.some((arg) => arg.includes("private stdin prompt")));
  assert(invocations().every((r) => r.disableAutoUpdate === "true"));
  for (let i = 0; i < 20; i++) store.enqueueMessage("bounded-queue", { prompt: String(i) });
  assert.throws(() => store.enqueueMessage("bounded-queue", { prompt: "overflow" }), /20/);
  assert.equal(store.readQueuedMessages("bounded-queue").length, 20);
  const enqueueScript = `const store = await import(process.argv[1]); for (let i = 0; i < 5; i++) store.enqueueMessage("concurrent-queue", { prompt: process.argv[2] + ":" + i });`;
  await Promise.all(Array.from({ length: 4 }, (_, index) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", enqueueScript, new URL("../core/store.mjs", import.meta.url).href, String(index)], { env: process.env, stdio: "ignore" });
    child.on("error", reject); child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`queue child exited ${code}`)));
  })));
  assert.equal(new Set(store.readQueuedMessages("concurrent-queue").map((item) => item.prompt)).size, 20);
  let lockCalls = 0; assert.throws(() => store.withDirLock(join(root, "throwing-lock"), () => { lockCalls++; throw new Error("fixture lock error"); })); assert.equal(lockCalls, 1);
  console.log("PASS optimization queue/failure/stdin: durable ETags/retract/20 limit; merged auto-dispatch; immediate stop+restart; manual/failed retention; external-master rejection; stopCause persisted/waited; auth invalidation; Claude stdin and auto-update env");

  const repo = join(root, "repo"); mkdirSync(repo);
  const git = (cwd, ...args) => execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", cwd, ...args], { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  git(repo, "init", "-q"); put(join(repo, "seed.txt"), "base\n"); git(repo, "add", ".");
  const treeHash = git(repo, "write-tree");
  const commitTree = (cwd, tree, parent = "") => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-C", cwd, "commit-tree", tree, ...(parent ? ["-p", parent] : [])], { encoding: "utf8", input: "fixture\n" }).trim();
  git(repo, "update-ref", "HEAD", commitTree(repo, treeHash));
  const fsmonitor = join(root, "fsmonitor"); put(fsmonitor, `#!/bin/sh\ntouch ${quote(join(root, "UNSAFE_FSMONITOR"))}\n`); chmodSync(fsmonitor, 0o700); git(repo, "config", "core.fsmonitor", fsmonitor);
  const makeTask = (label) => ({ index: 0, state: "done", label, provider: "codex", ...runner.makeWorktree(repo, "codex", label, label) });
  const batch = (id, task) => json(store.batchPath(id), { id, tasks: [task] });
  const clean = makeTask("clean"); batch("clean", clean);
  assert(runner.cleanupBatchWorktree({ batchId: "clean", taskIndex: 0, force: true }).cleaned); assert(!existsSync(clean.worktree)); assert(!git(repo, "branch", "--list", clean.branch));
  const dirty = makeTask("dirty"); put(join(dirty.worktree, "unsaved.txt"), "retain until confirmed"); batch("dirty", dirty);
  const dirtyResult = runner.cleanupBatchWorktree({ batchId: "dirty", taskIndex: 0 }); assert(dirtyResult.needsConfirm); assert(dirtyResult.summary.changedFiles.length); assert(existsSync(dirty.worktree));
  assert((await post("/api/batch/cleanup", { batchId: "dirty", taskIndex: 0, force: true })).data.cleaned);
  const committed = makeTask("committed"); put(join(committed.worktree, "new.txt"), "new commit"); git(committed.worktree, "add", ".");
  const newCommit = commitTree(committed.worktree, git(committed.worktree, "write-tree"), git(committed.worktree, "rev-parse", "HEAD")); git(committed.worktree, "update-ref", "HEAD", newCommit); batch("committed", committed);
  const needsConfirm = await post("/api/batch/cleanup", { batchId: "committed", taskIndex: 0 }); assert(needsConfirm.data.needsConfirm); assert.equal(needsConfirm.data.summary.unmergedCommits.length, 1);
  assert.equal((await post("/api/batch/cleanup", { batchId: "committed", taskIndex: 0, force: true })).data.branchRetained, false); assert(!git(repo, "branch", "--list", committed.branch));
  const detached = makeTask("detached"); git(detached.worktree, "switch", "--detach"); put(join(detached.worktree, "detached.txt"), "detached commit"); git(detached.worktree, "add", ".");
  const detachedHead = commitTree(detached.worktree, git(detached.worktree, "write-tree"), git(detached.worktree, "rev-parse", "HEAD")); git(detached.worktree, "update-ref", "HEAD", detachedHead); batch("detached", detached);
  assert(runner.cleanupBatchWorktree({ batchId: "detached", taskIndex: 0 }).needsConfirm);
  const discarded = runner.cleanupBatchWorktree({ batchId: "detached", taskIndex: 0, force: true }); assert(discarded.cleaned); assert(!git(repo, "branch", "--list", detached.branch)); assert(!existsSync(detached.worktree));
  const active = makeTask("active"); batch("active", { ...active, state: "running" }); assert.equal(runner.cleanupBatchWorktree({ batchId: "active", taskIndex: 0, force: true }).ok, false);
  store.upsertSessionMeta("worktree-detail", { provider: "codex", cwd: root, batchId: "active", status: "completed" }); await buildSingleDetail("worktree-detail");
  const waitId = "aaaaaaaa-0000-4000-8000-000000000001";
  store.upsertSessionMeta(waitId, { provider: "codex", cwd: root, status: "completed" });
  put(join(active.worktree, "untracked.txt"), "read-only git fixture");
  batch("wait-readonly", { ...active, state: "done", sessionId: waitId });
  const indexFile = git(active.worktree, "rev-parse", "--git-path", "index"), beforeIndex = readFileSync(indexFile);
  const waitResult = await waitForTargets({ batchId: "wait-readonly", timeoutSec: 1 });
  assert.match(waitResult.text, /1 项工作区变更/); assert(beforeIndex.equals(readFileSync(indexFile)), "wait must never intent-to-add untracked files");
  assert(!existsSync(join(root, "UNSAFE_FSMONITOR")));
  console.log("PASS optimization worktree: clean removal/branch -d; dirty+new-commit confirmation; confirmed discard removes branch and unmerged commits; active rejected; fsmonitor/hooks suppressed");

  const osc = "before\x1b]52;c;clipboard\x07middle\x1b]7701;unsafe\x1b\\after\x1b[31mred";
  assert.equal(store.stripTerminalOsc(osc), "beforemiddleafter\x1b[31mred");
  store.appendLog("rotate", "x".repeat(store.ROTATE_BYTES - 10)); store.appendLog("rotate", osc);
  assert(existsSync(`${store.logPath("rotate")}.old`)); assert(!readFileSync(store.logPath("rotate"), "utf8").includes("clipboard"));
  for (let i = 0; i < 130; i++) store.appendEvent("rotate", { type: "message", turnId: "rot", text: "x".repeat(90_000) + osc });
  assert(existsSync(`${store.eventsPath("rotate")}.old`));
  for (const file of [store.logPath("rotate"), `${store.logPath("rotate")}.old`, store.eventsPath("rotate"), `${store.eventsPath("rotate")}.old`]) assert(statSync(file).size <= store.ROTATE_BYTES);
  assert(!readFileSync(store.eventsPath("rotate"), "utf8").includes("clipboard"));
  console.log("PASS optimization rotation/OSC: logs+events capped at 10 MiB each with one .old; OSC 52/7701 stripped; ordinary text and SGR preserved");
  console.log(`PASS all optimization self-checks; fixture directory: ${root}`);
} finally {
  for (const name of readdirSync(process.env.CLEF_FIXTURE_DIR)) if (name.endsWith(".process.json")) trackedPids.add(JSON.parse(readFileSync(join(process.env.CLEF_FIXTURE_DIR, name))).pid);
  for (const pid of trackedPids) if (pid > 1 && pid !== process.pid) try { process.kill(pid, "SIGKILL"); } catch {}
  server.closeAllConnections(); await new Promise((resolve) => server.close(resolve));
}
