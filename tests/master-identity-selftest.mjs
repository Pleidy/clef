#!/usr/bin/env node
/** Real stdio connections, detached and resident fake Workers, and the monitor. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import os from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { mcpClient, toolText } from "./fixtures/mcp-client.mjs";
import { installResidentClis } from "./fixtures/resident-environment.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-master-identity-")), project = join(root, "fixtures-project");
os.homedir = () => root;
syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"),
  CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLEF_UPDATER_DISABLED: "1" });
installResidentClis(root);
mkdirSync(project);
execFileSync("git", ["init", "-q", project]);

const ownerEnv = { CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", CLEF_SESSION_HOST: "", CLEF_HOST_GENERATION: "", AGENT_BRIDGE_ROLE: "", AGENT_BRIDGE_MASTER_SESSION: "" };
const sessionEnv = { CLAUDE_CODE_HOST_SESSION_ID: "local_fixture_desktop", CLAUDE_CODE_SESSION_ID: "fixture-desktop-process-a",
  CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS: "fixture-launch", CLAUDE_CODE_ENTRYPOINT: "fixture-desktop", CLAUDE_CODE_SSE_PORT: "1",
  CLAUDE_CODE_SESSION_ACCESS_TOKEN: "fixture-access-marker", CLAUDE_CODE_REMOTE_SESSION_ID: "fixture-remote",
  CLAUDE_CODE_CHILD_NOTES_DIR: "fixture-notes", CLAUDE_CODE_HOST_SHORT_SCRATCHPAD: "1", CLAUDE_CODE_HOST_SHORT_TEMP_DIRS: "1", CLAUDE_CODE_DESKTOP_APP_VERSION: "fixture-version",
  CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: "1", CLAUDE_CODE_ACCOUNT_UUID: "fixture-account", CLAUDE_CODE_ORGANIZATION_UUID: "fixture-org", CLAUDE_CODE_USER_EMAIL: "fixture@example.invalid",
  CLAUDE_CODE_MESSAGING_TOKEN: "fixture-message-marker", CLAUDE_CODE_MESSAGING_ENDPOINT: "fixture-endpoint" };
const cleanEnv = Object.fromEntries([...Object.keys(sessionEnv), "CLAUDE_PROJECT_DIR"].map((key) => [key, ""]));
const configEnv = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CLAUDE_CODE_PLUGIN_DIRS: join(root, "plugins") };
const envProbe = join(root, "worker-env-probe.mjs"), envLog = join(root, "worker-env-fields.jsonl");
writeFileSync(envProbe, `import { appendFileSync } from "node:fs";
import { basename } from "node:path";
const name = basename(process.argv[1] || "");
if (["worker-exec.mjs", "session-host.mjs", "fake-resident-cli.mjs"].includes(name)) {
  const inherited = ${JSON.stringify(Object.keys(sessionEnv))}.filter(key => Object.hasOwn(process.env, key));
  const configOK = Object.entries(${JSON.stringify(configEnv)}).every(([key, value]) => process.env[key] === value);
  appendFileSync(${JSON.stringify(envLog)}, JSON.stringify({ name, inherited, configOK }) + "\\n");
}
`);
process.env.NODE_OPTIONS += ` --import=${pathToFileURL(envProbe).href}`;

const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port);
await new Promise((resolve) => reservation.close(resolve));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs"), runtime = await import("../core/session-runtime.mjs");
const { dispatchRootId, readDispatchTree } = await import("../core/dispatch-tree.mjs");
const { server } = await import("../monitor/server.mjs");
store.writeSettings({ residentSessions: { enabled: false } });
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([a-f0-9]+)"/)[1];
const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token }, body: JSON.stringify(body || {}) });
const clients = [], workers = new Set();
function connect(caller, env = {}) {
  const client = mcpClient({ ...ownerEnv, ...cleanEnv, ...configEnv, AGENT_BRIDGE_CALLER: caller, ...env });
  clients.push(client);
  return client;
}
function accepted(result) {
  const output = toolText(result);
  assert(!result.isError, output);
  return output;
}
async function dispatch(client, name, args, meta) {
  const result = await client.request("tools/call", { name, arguments: { cwd: project, task_intent: "analysis", ...args }, ...(meta ? { _meta: meta } : {}) });
  const output = accepted(result), sessionId = output.match(/^session_id: (\S+)/m)?.[1];
  assert(sessionId, output);
  workers.add(sessionId);
  return sessionId;
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, label) {
  for (let i = 0; i < 600; i++) {
    if (fn()) return;
    await wait(25);
  }
  throw new Error(`Fixture timed out: ${label}`);
}
const complete = (...ids) => until(() => ids.every((id) => store.getSessionMeta(id)?.status === "completed"), "Worker completion");
const release = (id) => writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${id}.release`), "go");
function assertGroup(sessionId, masterId, parentId = masterId) {
  const child = store.getSessionMeta(sessionId);
  assert.equal(child.sessionRole, "worker");
  assert.equal(child.masterSessionId, masterId);
  assert.equal(child.rootSessionId, masterId);
  assert.equal(child.parentSessionId, parentId);
  const master = store.getSessionMeta(masterId);
  assert.equal(master.role, "master");
  assert.equal(master.external, true);
  assert.equal(master.masterSessionId, masterId);
  assert.equal(master.rootSessionId, masterId);
  assert.equal(store.readLiveState(masterId), null);
  return master;
}

let browser;
try {
  const desktop = connect("claude", { ...sessionEnv, CLAUDE_PROJECT_DIR: root });
  const init = await desktop.request("initialize", { clientInfo: { name: "fixture-client-value", version: "fixture-version-value", sessionHint: "fixture-hint-value" } });
  assert(!init.instructions.includes("外部会话可传"));
  const deskA = await dispatch(desktop, "agent_start", { provider: "codex", prompt: "桌面派发一", master_title: "桌面协作验证", master_cwd: project, run_id: "desktop-round" }, { clientSession: "fixture-meta-value" });
  const desktopGroup = store.getSessionMeta(deskA).masterSessionId, desktopMaster = assertGroup(deskA, desktopGroup);
  assert.equal(desktopMaster.nativeSessionId, sessionEnv.CLAUDE_CODE_HOST_SESSION_ID);
  assert.equal(desktopMaster.masterCaller, "claude-desktop");
  assert.equal(desktopMaster.cwd, project);
  const firstPid = desktop.child.pid;
  desktop.close();
  const reconnect = connect("claude", { ...sessionEnv, CLAUDE_CODE_SESSION_ID: "fixture-desktop-process-b" });
  assert.notEqual(reconnect.child.pid, firstPid);
  await reconnect.request("initialize", { clientInfo: { name: "fixture-reconnect-value" } });
  const deskB = await dispatch(reconnect, "agent_run", { provider: "codex", prompt: "桌面重连派发二", master_title: "重连时的新标题", run_id: "desktop-round" });
  const reconnectedMaster = assertGroup(deskB, desktopGroup);
  assert.equal(reconnectedMaster.title, "桌面协作验证");
  assert.equal(reconnectedMaster.createdAtMs, desktopMaster.createdAtMs);
  await complete(deskA, deskB);
  const logs = readFileSync(store.logPath("_mcp"), "utf8");
  assert(logs.includes('{"clientInfo":["name","version","sessionHint"]}') && logs.includes('{"_meta":["clientSession"]}'));
  assert(!logs.includes("fixture-"));
  console.log("PASS Claude Desktop: real MCP stdio reconnect reuses host identity and origin; metadata logs contain field names only");

  const cli = connect("claude", { CLAUDE_CODE_SESSION_ID: "fixture-cli-session", CLAUDE_PROJECT_DIR: project });
  const review = await dispatch(cli, "agent_review", { provider: "codex", prompt: "CLI 审查", run_title: "CLI 首轮" });
  const cliGroup = store.getSessionMeta(review).masterSessionId, cliMaster = assertGroup(review, cliGroup);
  assert.notEqual(cliGroup, desktopGroup);
  assert.equal(cliMaster.nativeSessionId, "fixture-cli-session");
  assert.equal(cliMaster.masterCaller, "claude-cli");
  assert.equal(cliMaster.cwd, project);
  assert.equal(cliMaster.title, "CLI 首轮");
  const labels = ["整理工作区索引", "修复 git 路径映射"];
  const batchOutput = accepted(await cli.call("agent_batch", { provider: "codex", cwd: project, task_intent: "analysis", max_parallel: 1, run_id: "cli-other-round",
    tasks: [{ label: labels[0], prompt: "FIXTURE_GATE first batch task" }, { label: labels[1], prompt: "second batch task" }] }));
  const batchId = batchOutput.match(/^Agent batch (\S+):/m)[1], batch = store.readJsonSafe(store.batchPath(batchId));
  const batchIds = batch.tasks.map((task) => task.sessionId);
  assert.equal(batch.masterSessionId, cliGroup);
  assert.equal(store.getSessionMeta(batchIds[1]).status, "queued");
  for (const id of batchIds) workers.add(id);
  const checkBatch = () => batchIds.forEach((id, i) => {
    assertGroup(id, cliGroup);
    const child = store.getSessionMeta(id);
    assert.equal(child.title, labels[i]);
    assert.equal(child.masterTitle, labels[i]);
    assert.equal(child.roleLabel, labels[i]);
    assert(batchOutput.includes(labels[i]));
  });
  checkBatch();
  release(batchIds[0]);
  await complete(review, ...batchIds);
  checkBatch();
  console.log("PASS Claude CLI: native identity groups review and batch across runs; queued and completed titles retain Chinese labels");

  const codex = connect("codex"), otherCodex = connect("codex");
  const top = await dispatch(codex, "agent_start", { provider: "codex", prompt: "FIXTURE_GATE first writer", task_intent: "write", conflict_policy: "queue" });
  await until(() => store.readLiveState(top)?.status === "running", "top-level writer running");
  const codexGroup = store.getSessionMeta(top).masterSessionId;
  assert.equal(assertGroup(top, codexGroup).masterCaller, "codex");
  const peer = await dispatch(codex, "agent_start", { provider: "codex", prompt: "second writer", task_intent: "write", conflict_policy: "queue" });
  assertGroup(peer, codexGroup);
  assert.equal(store.readLiveState(peer).queueInfo?.reason, "workspace");
  const nested = connect("codex", { ...sessionEnv, CLEF_SESSION_ID: top, CLEF_ROOT_ID: codexGroup, CLEF_TURN_ID: store.readLiveState(top).turnId, AGENT_BRIDGE_ROLE: "worker" });
  const descendant = await dispatch(nested, "agent_start", { provider: "codex", prompt: "nested writer", task_intent: "write", conflict_policy: "queue", master_session_id: "forged-owner" });
  assertGroup(descendant, codexGroup, top);
  assert.equal(dispatchRootId(store.getSessionMeta(descendant)), top);
  assert.equal(readDispatchTree(top).used, 1);
  assert.equal(readDispatchTree(peer).used, 0);
  assert.equal(readDispatchTree(codexGroup), null);
  await complete(descendant);
  assert.equal(store.readLiveState(peer).status, "queued");
  release(top);
  await complete(top, peer);
  const other = await dispatch(otherCodex, "agent_run", { provider: "codex", prompt: "separate connection" });
  const otherGroup = store.getSessionMeta(other).masterSessionId;
  assert.notEqual(otherGroup, codexGroup);
  assertGroup(other, otherGroup);
  const reply = await dispatch(otherCodex, "agent_reply", { session_id: top, prompt: "续接原会话", master_session_id: "ignored-on-resume", background: false });
  assert.equal(reply, top);
  assertGroup(reply, codexGroup);
  assert.equal(store.getSessionMeta("ignored-on-resume"), null);
  const firstReply = await dispatch(otherCodex, "agent_reply", { session_id: randomUUID(), prompt: "先前未登记的原生会话", background: false });
  assertGroup(firstReply, otherGroup);
  const question = await dispatch(otherCodex, "agent_run", { provider: "codex", prompt: "FIXTURE_QUESTION 自动识别归属后结案" });
  assert.equal(store.readLiveState(question).status, "waiting_input");
  accepted(await otherCodex.call("agent_resolve_waiting", { session_id: question, decision: "主会话自行处理" }));
  await complete(question);
  const override = await dispatch(reconnect, "agent_run", { provider: "codex", prompt: "显式切换归组", master_session_id: "explicit-fixture" });
  assertGroup(override, "explicit-fixture");
  const fallback = await runner.startWorkerSession({ role: "worker", provider: "codex", cwd: project, prompt: "直接调用 runner", taskIntent: "analysis", waitForCompletion: true });
  assert(fallback.ok, fallback.error);
  assertGroup(fallback.sessionId, store.getSessionMeta(fallback.sessionId).masterSessionId);
  const agy = connect("antigravity"), otherAgy = connect("antigravity");
  const agyA = await dispatch(agy, "agent_start", { provider: "codex", prompt: "Antigravity first" });
  const agyB = await dispatch(agy, "agent_start", { provider: "codex", prompt: "Antigravity second" });
  const agyOther = await dispatch(otherAgy, "agent_start", { provider: "codex", prompt: "Antigravity separate connection" });
  const agyGroup = store.getSessionMeta(agyA).masterSessionId;
  assert.equal(assertGroup(agyB, agyGroup).masterCaller, "antigravity");
  assert.notEqual(store.getSessionMeta(agyOther).masterSessionId, agyGroup);
  await complete(agyA, agyB, agyOther);
  console.log("PASS Codex and Antigravity: one group per connection; override, nested ownership, independent locks and budgets, and reply affinity");

  store.writeSettings({ residentSessions: { enabled: true } });
  const resident = connect("claude", sessionEnv);
  const residentId = await dispatch(resident, "agent_run", { provider: "claude", prompt: "常驻环境测试", run_id: "resident-round" });
  assertGroup(residentId, desktopGroup);
  assert.equal(store.getSessionMeta(residentId).residentTransport, "stream-json");
  const envRecords = readFileSync(envLog, "utf8").trim().split("\n").map(JSON.parse);
  for (const name of ["worker-exec.mjs", "session-host.mjs", "fake-resident-cli.mjs"]) {
    const records = envRecords.filter((record) => record.name === name);
    assert(records.length && records.every((record) => record.inherited.length === 0), name);
  }
  assert(envRecords.some((record) => record.name === "session-host.mjs" && record.configOK));
  assert(envRecords.some((record) => record.name === "fake-resident-cli.mjs" && record.configOK));
  console.log("PASS Worker environment: host, exec and CLI omit inherited Claude session fields and retain CLI configuration");

  const listed = JSON.parse(accepted(await reconnect.call("agent_list_sessions", { master_session_id: desktopGroup })));
  assert.deepEqual(new Set(listed.sessions.map((row) => row.sessionId)), new Set([deskA, deskB, residentId]));
  for (const id of [desktopGroup, desktopMaster.nativeSessionId]) {
    const replyResult = await reconnect.call("agent_reply", { session_id: id, prompt: "外部记录不可运行" });
    assert(replyResult.isError && /外部主会话/.test(toolText(replyResult)));
  }
  assert.equal((await post("/api/dispatch-budget", { sessionId: desktopGroup })).status, 400);
  assert.equal((await post(`/api/delete?id=${desktopGroup}`)).status, 409);
  const summary = await (await fetch(`${base}/api/sessions?scope=current&source=bridge&masterSessionId=${desktopGroup}`)).json();
  assert.deepEqual(new Set(summary.sessions.map((row) => row.sessionId)), new Set([desktopGroup, deskA, deskB, residentId]));
  assert(summary.sessions.find((row) => row.sessionId === desktopGroup)?.external);

  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: 'localStorage.setItem("clef.historyView", "compact");' });
  await cdp("Page.navigate", { url: `${base}/?masterSessionId=${desktopGroup}&sessionId=${deskB}` });
  const row = JSON.stringify(`#list-items .chain-card[data-master-id="${desktopGroup}"]`);
  await waitFor(`document.querySelector(${row})?.textContent.includes("Claude 桌面端")`);
  assert(await evaluate(`[...document.querySelectorAll('#list-items .session-row')].every((row) => row.matches('.chain-card[data-master-id="${desktopGroup}"]'))`));
  await evaluate(`document.querySelector(${row}).click()`);
  const sourceInfo = "document.querySelector('[data-block-key=external-source]')?.textContent.includes('Claude 桌面端') && document.querySelector('#detail-composer').classList.contains('hidden')";
  await waitFor("!document.getElementById('hub-board').classList.contains('hidden')");
  await waitFor("document.querySelector('.vr-main')?.textContent.includes('桌面协作验证') && document.querySelector('.vr-main-cli').textContent.includes('Claude 桌面端')");
  await evaluate("document.querySelector('.vr-main').click()");
  await waitFor(`${sourceInfo} && new URLSearchParams(location.search).get('sessionId') === ${JSON.stringify(desktopGroup)}`);
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS browser: one sidebar group, source title and client on the hub, and no composer on the external detail view");

  await runtime.shutdownSessionHost(residentId);
  const clear = await post("/api/clear-history");
  assert(clear.ok);
  assert.equal(store.getSessionMeta(desktopGroup), null);
  console.log("PASS read-only external records: no resume or quota, deletion preserves linked Workers, finished groups clear together");
} finally {
  browser?.close();
  for (const client of clients) client.close();
  for (const id of workers) {
    if (store.isTurnActive(store.readLiveState(id), store.getSessionMeta(id)).active) runner.interruptSession(id);
  }
  for (const entry of Object.values(runtime.hosts())) await runtime.shutdownSessionHost(entry.sessionId);
  if (existsSync(join(runtime.HOSTS_DIR, "supervisor.json"))) {
    const { pid } = store.readJsonSafe(join(runtime.HOSTS_DIR, "supervisor.json"), {});
    if (store.isPidAlive(pid)) process.kill(pid, "SIGTERM");
  }
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
