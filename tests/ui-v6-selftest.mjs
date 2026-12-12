#!/usr/bin/env node
/** Actual UI/model and installer lifecycle, with local data and fake processes only. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "clef-ui-v6-"));
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_UPDATER_DISABLED: "1" });
const { monitorUiFixture } = await import("./desktop-ui-selftest.mjs");
const fixture = monitorUiFixture(), { $, boot, settle, Element, requests } = fixture;
boot(); await settle();
const ui = fixture.ui, css = readFileSync(new URL("../monitor/styles.css", import.meta.url), "utf8");
await ui.loadSettingsData(); ui.state.canvas = "settings"; ui.renderSettingsProviders();
Object.assign(ui.state.cliAuth, { opencode: { status: "ok", installSource: "homebrew", version: "1.2.9" }, pi: { status: "missing" } });
ui.state.cliLatest.opencode = { source: "homebrew", version: "1.2.10", canUpdate: true };
ui.renderCliOverview();
for (const row of $("settings-cli-table").querySelectorAll(".cli-row")) {
  assert.equal(row.children.length, 5);
  assert(row.querySelector('[data-cli-action="detail"]'));
  assert(row.querySelectorAll('.cli-main-action').length <= 1);
  const menu = row.querySelector(".cli-more");
  assert.deepEqual(menu.querySelectorAll("button").map(node => node.dataset.cliAction), ["detail", "detect"]);
  assert(menu.querySelector("a"));
}
const api = $("settings-custom-list").querySelector(".cli-custom-card");
assert.equal(api.children.length, 5); assert(api.querySelector('[data-cli-action="detail"]'));
assert.equal(api.querySelectorAll('[role="switch"]').length, 1);
assert.match(css, /\.cli-actions\s*\{[^}]*display:flex/);
assert.match(css, /\.cli-main-action\s*\{[^}]*height:28px;[^}]*white-space:nowrap/);
console.log("PASS UI v6 settings: aligned five cells, compact main slot, visible details and detect/docs-only menu, API configuration retained");

const dialog = $("cli-install-dialog"); $("detail-settings").appendChild(dialog);
const clickCli = async (action, provider, extra = {}) => {
  const button = new Element(); button.dataset = { cliAction: action, provider, ...extra };
  await $("detail-settings").listeners.click({ target: button }); await settle();
};
const startsBefore = requests.filter(item => item.path === "/api/providers/install").length;
await clickCli("update", "opencode");
assert(dialog.open && dialog.innerHTML.includes("brew upgrade anomalyco/tap/opencode"));
assert(dialog.querySelector('[data-cli-command]') && !dialog.querySelector("textarea"));
assert(dialog.innerHTML.includes("写入位置") && dialog.innerHTML.includes("预计耗时"));
assert.equal(requests.filter(item => item.path === "/api/providers/install").length, startsBefore);
await dialog.querySelector('[data-cli-action="start-task"]').emit("click"); await settle();
const posted = JSON.parse(requests.filter(item => item.path === "/api/providers/install").at(-1).body);
assert.equal(posted.methodId, "homebrew"); assert(!Object.hasOwn(posted, "command"));
assert(dialog.innerHTML.includes("实时日志") && dialog.innerHTML.includes("fixture live install log"));
await dialog.querySelector('[data-cli-action="cancel-task"]').emit("click"); await settle();
assert(dialog.innerHTML.includes("任务已取消"));
fixture.setTasks([{ id: "success", provider: "opencode", methodId: "homebrew", action: "update", command: "brew upgrade anomalyco/tap/opencode", state: "succeeded", log: "done", startedAtMs: 1000, completedAtMs: 2000, auth: { version: "1.2.10", status: "ok" } }]);
await ui.loadProviderTasks(); assert(dialog.innerHTML.includes("更新完成") && dialog.innerHTML.includes("v1.2.10"));
fixture.setTasks([{ ...ui.state.cliTasks[0], state: "failed", error: "fixture permission denied", exitCode: 1 }]);
await ui.loadProviderTasks(); assert(dialog.innerHTML.includes("fixture permission denied") && dialog.innerHTML.includes("复制手动命令"));
await clickCli("close-install", "opencode"); assert(!dialog.open);
await clickCli("install", "pi");
assert(dialog.innerHTML.includes("官方远程脚本") && dialog.querySelector("#cli-install-method"));
assert(dialog.innerHTML.includes("继续安装") && dialog.innerHTML.includes("复制命令自行安装"));
await clickCli("close-install", "pi");
console.log("PASS UI v6 install UI: confirmation before execution, registered IDs, progress/logs, success/version, failure/manual command, cancellation and method selection");

const start = Date.now() - 100000;
const master = { sessionId: "master", masterSessionId: "master", sessionRole: "master", provider: "claude", status: "running", title: "接入多执行端模型", createdAtMs: start, updatedAtMs: start };
const providers = ["antigravity", "claude", "codex"], actors = new Map();
const titles = ["审核接口与权限边界", "根据审核意见修订方案", "实现模型接入与调用链", "检查协议与兼容性", "修复流式输出与错误处理", "复核修复范围与测试结果", "调整协议映射与错误处理", "确认旧版兼容性检查范围"];
for (let index = 0; index < 8; index++) {
  const provider = providers[index === 4 || index === 6 ? 2 : index === 5 ? 1 : index % 3], id = `child-${provider}`;
  if (!actors.has(id)) actors.set(id, { sessionId: id, masterSessionId: "master", parentSessionId: "master", provider, createdAtMs: start + index * 1000, updatedAtMs: start + 99000, runId: "demand", status: "completed", collaborationTurns: [] });
  const actor = actors.get(id), status = index === 6 ? "running" : index === 7 ? "waiting_input" : "completed";
  const turn = { turnId: `t-${index}`, index: actor.collaborationTurns.length + 1, provider, runId: "demand", runTitle: "执行端调用链", workflowStage: index === 0 ? "review" : "execute", label: `第 3 轮 · B${index + 1} · ${titles[index]}`, status, startedAtMs: start + index * 1000 + 1, completedAtMs: status === "completed" ? start + (index + 1) * 1000 : 0, durationMs: 1000, usage: { total: (index + 1) * 100 }, summary: `第 ${index + 1} 步真实执行摘要` };
  actor.collaborationTurns.push(turn); actor.activeTurnId = turn.turnId; actor.status = status;
  actor.currentStep = { label: "对齐协议映射字段" };
  if (status === "waiting_input") actor.questionInfo = { riskLevel: "normal", question: "包含兼容性检查吗？", options: ["包含", "仅本次"] };
}
const rows = [master, ...actors.values()]; fixture.setRows(rows);
Object.assign(ui.state, { snapshot: { ...ui.state.snapshot, sessions: rows }, selectedId: "master", canvas: "detail", viewMode: "hub", hubDetails: {} });
ui.renderHubBoard(master); await settle();
let runs = ui.collaborationRuns(rows), run = runs[0], board = $("hub-board");
assert.equal(run.steps.length, 8); assert.equal(runs.length, 1);
assert.deepEqual(Array.from(run.steps, step => step.turnId), Array.from({ length: 8 }, (_, i) => `t-${i}`));
assert.equal(run.usage, 3600); assert(!run.inferred);
assert(run.steps[2].sessionId === run.steps[4].sessionId && run.steps[4].sessionId === run.steps[6].sessionId);
assert.equal(run.steps[0].title, titles[0]); assert.equal(run.steps[4].sessionTag.split("·")[1], "T2");
assert.equal(board.querySelectorAll('.vr-node').length, 8);
assert.equal(board.querySelectorAll('.hub-attention').length, 1);
assert(board.querySelector('.vr-workspace.has-question') && board.querySelector('.vr-main') && board.querySelector('.vr-end.future'));
assert(board.querySelector('.vr-node[data-step="7"]').querySelector('.vr-node-status') && board.querySelector(".vr-round-facts").textContent.includes("6 / 8 步"));
assert(board.innerHTML.includes("--vr-master:var(--provider-claude") && board.innerHTML.includes("--actor:var(--provider-antigravity"));
assert(!board.querySelector('[data-hub-action="diff"]') && !board.querySelector('.hub-history'));
for (const node of board.querySelectorAll('.vr-node')) {
  assert.equal(node.querySelectorAll('button').length, 0);
  assert(node.querySelector('.vr-node-title').title && node.querySelector('.vr-clock') && !node.querySelector('.vr-node-meta'));
}
await ui.handleHubAction({ dataset: { hubAction: "step", stepKey: run.steps[0].key } });
assert.equal(board.querySelector('.vr-inspector').dataset.selected, "1");
assert(board.querySelector('.vr-node[data-step="7"]').querySelector('.vr-node-status') && board.querySelector(".vr-round-facts").textContent.includes("6 / 8 步"));
assert(board.querySelector('.vr-inspector').querySelector('[data-hub-action="view-turn"]'));
const waitingStep = run.steps[7]; waitingStep.summary = '<agent_bridge_question risk="normal">{"question":"包含兼容性检查吗？","options":["包含","仅本次"]}</agent_bridge_question>';
ui.state.hubSteps[run.key] = waitingStep.key;
const waitingMarkup = ui.renderHubRun(run, rows, master);
assert(waitingMarkup.includes('data-selected="8"') && !waitingMarkup.includes('&lt;agent_bridge_question'));
assert.equal(ui.hubStepTitle({ provider: "codex", label: "B1", roleLabel: "第 2 轮 · 修订兼容方案" }), "修订兼容方案");
console.log("PASS UI v6 flow: per-turn order and usage, immutable cleaned titles, repeated-session turns, current/selection independence, pending-only questions and inspector actions");

const layoutSteps = Array.from({ length: 14 }, (_, i) => ({ number: i + 1, state: "done" }));
const layout = ui.hubFlowLayout(layoutSteps, 1104);
assert.deepEqual(Array.from(layout.rows, row => row.direction), [1, -1, 1, -1, 1]);
assert.deepEqual(Array.from(layout.rows, row => row.list.length), [3, 3, 3, 3, 2]);
for (const row of layout.rows) for (let i = 1; i < row.nodes.length; i++) assert(Math.sign(row.nodes[i].x - row.nodes[i - 1].x) === row.direction);
assert(layout.end.x >= 0 && layout.end.x + layout.end.w <= 1104);
assert.equal(ui.hubFlowLayout(layoutSteps.slice(0, 2), 1104).height, 255);
const canvas = board.querySelector('.vr-canvas'); canvas.clientWidth = 824; canvas.querySelector('.vr-viewport').clientWidth = 824; ui.drawHubFlows();
const svg = canvas.querySelector('.vr-svg').innerHTML;
assert(svg.includes('data-turn-side="right"') && svg.includes('data-turn-side="left"'));
assert(svg.includes('data-direction="-1"') && svg.includes('data-provider="codex"'));
assert(svg.includes('--route-color:var(--provider-antigravity') && svg.includes('data-spine-step="7"'));
assert.match(css, /stroke-width:3\.5/); assert.match(css, /\.vr-svg \.vr-send,\.vr-svg \.vr-back-path\s*\{[^}]*stroke-width:1\.1/);
assert(css.includes("stroke-dasharray:7 7") && css.includes("stroke-width:1.7"));
console.log("PASS UI v6 geometry: 3+3+3+3+2 alternating rows, compact short flow, same-side U, provider branch paths and 4.5/1.1px progress semantics");

// A later demand reuses the same child without moving any earlier turn.
const reused = rows.find(row => row.provider === "codex");
reused.collaborationTurns.push({ turnId: "new-demand", provider: "codex", runId: "demand-2", runTitle: "下一项需求", label: "验证新需求运行边界", startedAtMs: start + 200000, completedAtMs: start + 201000, status: "completed", usage: { total: 50 } });
reused.runId = "demand-2"; reused.status = "completed"; reused.activeTurnId = "new-demand";
ui.renderHubBoard(master); runs = ui.collaborationRuns(rows);
assert.equal(runs.length, 2); assert.equal(runs[0].steps.length, 8); assert.equal(runs[1].steps.length, 1);
assert.equal(board.querySelectorAll('.vr-node').length, 8, "the earlier round is still active");
await ui.handleHubAction({ dataset: { hubAction: "choose-run", runKey: runs[1].key } });
assert.equal(board.querySelectorAll('.vr-node').length, 1); assert(board.querySelector(".vr-history-tag") && board.querySelector(".hub-history-choice"));
assert(!board.querySelector('.hub-attention'));
assert(!board.querySelector('.vr-workspace.has-question'));
await ui.handleHubAction({ dataset: { hubAction: "current-run" } });
assert.equal(board.querySelectorAll('.vr-node').length, 8);
// The old task returns before the server reports the next one complete.
for (const actor of rows) {
  actor.status = "completed";
  for (const turn of actor.collaborationTurns || []) if (["running", "waiting_input"].includes(turn.status)) Object.assign(turn, { status: "completed", completedAtMs: start + 150000 });
}
reused.collaborationTurns.at(-1).workflowStage = "verify";
master.provider = "codex"; master.status = "completed";
master.collaborationTurns = [{ turnId: "master-end", runId: "demand-2", startedAtMs: start + 199000, completedAtMs: start + 202000, status: "completed" }];
ui.state.snapshot.runs = [{ runId: "demand-2", masterSessionId: master.sessionId, title: "下一项需求", status: "done", completedAtMs: start + 202000, completedBy: "delivered", sessionIds: [reused.sessionId] }];
ui.state.hubDetails = {}; ui.renderHubBoard(master);
assert(board.querySelector('.vr-end.complete') && board.querySelector('.vr-node.done'));
assert(board.innerHTML.includes("结果已送达主会话") && board.innerHTML.includes("--vr-master:var(--provider-codex"));
const legacy = { ...reused, sessionId: "legacy", activeTurnId: null, runId: "legacy-run",
  turns: [{ turnId: "native-other", status: "completed", finalMessage: "其它原生会话记录", steps: [] }],
  collaborationTurns: [{ turnId: "old", status: "completed", startedAtMs: start - 5000, completedAtMs: start - 4000, finalMessage: "旧步骤真实结果", steps: [] }] };
ui.state.snapshot.sessions = [master, legacy]; ui.state.snapshot.runs = []; ui.state.hubDetails = {}; fixture.setRows([master, legacy]);
ui.renderHubBoard(master);
assert(board.querySelector('.hub-history-choice').querySelector('[data-task-status="done"]') && board.innerHTML.includes("未记录"));
await ui.handleHubAction({ dataset: { hubAction: "view-turn", id: legacy.sessionId, turnId: "old" } }); await settle();
assert.equal(ui.state.detailTurnId, "old"); assert(requests.some(item => item.path.includes('turnId=old')));
assert($("detail-stream").children.some(node => node.innerHTML.includes("所选步骤的完整记录")));
assert($("detail-stream").children.some(node => node.innerHTML.includes("旧步骤真实结果")));
await ui.handleHubAction({ dataset: { hubAction: "view-session", id: legacy.sessionId } }); await settle();
assert.equal(ui.state.detailTurnId, "");
assert($("detail-stream").children.some(node => node.innerHTML.includes("其它原生会话记录")));
console.log("PASS UI v6 history/completion: cross-demand reuse keeps prior turns, selected round replaces canvas, return-current, master provider color, true completion and old-record inference");

// Backend plans and process lifecycle: capture registered shell arguments; never spawn a real installer.
const { createProviderInstaller } = await import("../core/provider-install.mjs");
const { CLI_INSTALL } = await import("../core/cli-install.mjs");
const children = [], commands = [], probes = []; let source = "npm", probeStatus = "ok";
const settings = { providers: Object.fromEntries(["codex", "claude", "antigravity", "opencode", "pi", "dsh"].map(id => [id, { enabled: false }])), customProviders: [] };
const installer = createProviderInstaller({
  probeEnv: async () => {},
  auth: { clearCache() {}, async inspect({ provider }) { probes.push(provider); return { auth: { [provider]: { status: probeStatus, installSource: source, version: "1.2.3", requirements: [] } } }; } },
  settingsReader: () => settings, settingsWriter: value => { for (const [id, profile] of Object.entries(value.providers || {})) Object.assign(settings.providers[id], profile); return settings; }, resetIntegrations() {},
  env: { SHELL: "/bin/sh", SAMPLE_API_KEY: "v6-secret-chunks" },
  run: async (_bin, args) => {
    commands.push(args[1]);
    if (args[1].startsWith("brew info ")) return { stdout: JSON.stringify({ formulae: [{ full_name: "anomalyco/tap/opencode", tap: "anomalyco/tap", installed: [{ version: "1.2.9" }], versions: { stable: "1.2.10" } }], casks: [{ token: "codex", installed: ["1.2.3"], version: "1.2.4" }] }) };
    return { stdout: args[1] === "node -p process.versions.node" ? "24.10.0" : args[1].startsWith("npm view ") ? "1.2.4" : "/fixture/prefix" };
  },
  spawnProcess: (bin, args, options) => { const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 2147000000; child.command = args[1]; assert(options.detached); children.push(child); return child; },
});
await assert.rejects(installer.start({ provider: "codex", methodId: "npm", action: "install", command: "echo arbitrary" }), /非法字段/);
await assert.rejects(installer.plan({ provider: "codex", methodId: "arbitrary", action: "install" }), /无效/);
for (const methodId of ["npm", "homebrew", "script"]) {
  source = methodId;
  const plan = await installer.plan({ provider: "codex", methodId, action: "update" });
  assert.equal(plan.command, CLI_INSTALL.codex.commands.find(method => method.id === methodId).updateCommand);
  const task = await installer.start({ provider: "codex", methodId, action: "update" });
  const child = children.at(-1); assert.equal(child.command, plan.command);
  child.stdout.write("v6-secret-"); child.stdout.write("chunks\n"); child.emit("close", 0, null); await settle();
  const done = installer.get(task.id); assert.equal(done.state, "succeeded"); assert(done.log.includes("[REDACTED]") && !done.log.includes("v6-secret-chunks"));
}
source = "homebrew";
assert.equal((await installer.latest("opencode")).version, "1.2.10");
assert.equal((await installer.plan({ provider: "opencode", methodId: "homebrew", action: "update" })).sourceLabel, "Homebrew · anomalyco/tap/opencode");
source = "script";
const failure = await installer.start({ provider: "codex", methodId: "script", action: "install" });
children.at(-1).emit("close", 2, null); await settle();
assert.equal(installer.get(failure.id).state, "failed"); assert.match(installer.get(failure.id).error, /退出码 2/);
const cancellation = await installer.start({ provider: "codex", methodId: "script", action: "install" });
installer.cancel(cancellation.id); children.at(-1).emit("close", null, "SIGTERM"); await settle();
assert.equal(installer.get(cancellation.id).state, "cancelled");
assert(probes.length >= 10); assert(commands.some(command => command.startsWith("brew info ")));
assert(commands.includes("brew info --json=v2 --cask codex"));
console.log("PASS UI v6 installer backend: all registered npm/brew/script updates, read-only source/version facts, strict request whitelist, redacted progress, re-detection, failure and cancellation; no real install/network");

const store = await import("../core/store.mjs");
for (let i = 0; i < 55; i++) {
  store.appendEvent("turn-fixture", { type: "turn_start", turnId: `t-${i}`, provider: "codex", runId: i < 2 ? "demand-one" : "demand-two", workflowStage: i === 0 ? "design" : "execute", label: `标题-${i}`, roleLabel: `角色-${i}`, taskIntent: "analysis", masterSessionId: "master-fixture", parentSessionId: "master-fixture", ts: 1000 + i * 10 });
  store.appendEvent("turn-fixture", { type: "turn_complete", turnId: `t-${i}`, status: "completed", usage: { input_tokens: 100, output_tokens: 20 }, durationMs: 5, ts: 1005 + i * 10 });
}
let turns = store.parseBridgeEventsIncremental(store.eventsPath("turn-fixture"), "codex", { allTurns: true }).turns;
assert.equal(turns.length, 55); assert.equal(turns[0].runId, "demand-one"); assert.equal(turns[0].label, "标题-0"); assert.equal(turns[0].usage.total, 120);
assert.equal(store.parseBridgeEventsIncremental(store.eventsPath("turn-fixture"), "codex").turns.length, 20);
store.appendEvent("turn-fixture", { type: "turn_start", turnId: "legacy-no-snapshot", ts: 9000 });
turns = store.parseBridgeEventsIncremental(store.eventsPath("turn-fixture"), "codex", { allTurns: true }).turns;
assert(!Object.hasOwn(turns.at(-1), "runId"));
store.upsertSessionMeta("turn-fixture", { provider: "codex", title: "旧步骤读取", cwd: root, status: "completed" });
const { buildSingleDetail } = await import("../monitor/server.mjs");
const focusedDetail = await buildSingleDetail("turn-fixture", { turnId: "t-0" });
assert.equal(focusedDetail.session.focusedTurn.turnId, "t-0"); assert.equal(focusedDetail.session.focusedTurn.label, "标题-0");
const normalDetail = await buildSingleDetail("turn-fixture");
assert.equal(normalDetail.session.focusedTurn, undefined); assert.notEqual(normalDetail.etag, focusedDetail.etag);
console.log("PASS UI v6 event projection: immutable turn metadata and normalized usage, full-round history beyond chat's last 20, no invented snapshot for legacy events");

const { installFakeClis } = await import("./fixtures/environment.mjs");
installFakeClis(root); store.writeSettings({ providers: { codex: { enabled: true } } });
for (let index = 0; index < 3; index++) {
  const runId = index < 2 ? "worker-demand-one" : "worker-demand-two", label = ["实现模型接入链路", "修复协议映射问题", "审核下一需求边界"][index];
  const job = { sessionId: "snapshot-worker", turnId: `worker-${index}`, provider: "codex", mode: index ? "resume" : "new", nativeSessionId: index ? "fixture-snapshot-worker" : "", prompt: "fixture snapshot", title: label,
    runId, runTitle: runId, workflowStage: index === 2 ? "review" : "execute", roleLabel: label, taskIntent: "analysis", permissionMode: "read-only", cwd: root, masterSessionId: "snapshot-master", parentSessionId: "snapshot-master", rootSessionId: "snapshot-worker", depth: 1 };
  store.upsertSessionMeta(job.sessionId, { ...job, status: "starting", activeTurnId: job.turnId });
  store.writeLiveState(job.sessionId, { ...job, status: "starting", turnStartedAtMs: Date.now() }, { allowNewTurn: true });
  const jobFile = join(root, `job-${index}.json`); writeFileSync(jobFile, JSON.stringify(job));
  execFileSync(process.execPath, [fileURLToPath(new URL("../core/worker-exec.mjs", import.meta.url)), jobFile], { env: process.env, timeout: 20000, stdio: "pipe" });
}
const actualTurns = store.parseBridgeEventsIncremental(store.eventsPath("snapshot-worker"), "codex", { allTurns: true }).turns;
assert.deepEqual(actualTurns.map(turn => turn.runId), ["worker-demand-one", "worker-demand-one", "worker-demand-two"]);
assert.deepEqual(actualTurns.map(turn => turn.label), ["实现模型接入链路", "修复协议映射问题", "审核下一需求边界"]);
assert(actualTurns.every(turn => turn.status === "completed" && turn.taskIntent === "analysis" && turn.parentSessionId === "snapshot-master"));
console.log("PASS UI v6 real worker with fake CLI: run_id, stage, title and lineage frozen in each actual turn_start; no monitor restart or model request");
