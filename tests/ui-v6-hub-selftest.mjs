#!/usr/bin/env node
/** Legacy hub acceptance: real-record shape, loading, endpoints and title previews. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "clef-v6-hub-"));
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_UPDATER_DISABLED: "1" });
const { monitorUiFixture } = await import("./desktop-ui-selftest.mjs");
const fixture = monitorUiFixture(), { $, boot, settle, Element } = fixture;
boot(); await settle();
const ui = fixture.ui, css = readFileSync(new URL("../monitor/styles.css", import.meta.url), "utf8");

const prompts = [
  "任务：【构建任务】审核接口与权限边界（说明）。其它细节。",
  "【审核】用户已确认：修订兼容方案（仅修改当前需求）。",
  "任务：/fixture/Clef 实现模型接入与调用链（参考文档）。",
  "任务：根据审核意见修订流式错误处理与协议兼容方案。",
  "【修复任务】任务：修复流式输出错误。",
  "用户已确认：复核修复范围与测试结果。",
  "任务：请调整协议映射与错误处理。",
  "【用户原话】主线颜色与主会话颜色统一。",
  "用户已确认：核对完整验收结论。下一句无需显示。",
];
assert.equal(ui.hubStepTitle({ provider: "codex", label: "B1 · 固化任务标题", prompt: prompts[0] }), "固化任务标题");
assert.equal(ui.hubStepTitle({ provider: "codex", prompt: prompts[0] }), "审核接口与权限边界");
assert.equal(ui.hubStepTitle({ provider: "codex", prompt: prompts[1] }), "修订兼容方案");
assert.equal(ui.hubStepTitle({ provider: "codex", prompt: "【任务要求】\n不 commit\n/fixture/Clef", summary: "完成协议兼容性修复。详细内容另见记录。" }), "完成协议兼容性修复");
assert.equal(ui.hubStepTitle({ provider: "codex", workflowStage: "review" }), "Codex 审核");
assert.equal(ui.hubStepTitle({ provider: "codex" }), "Codex 任务");
const longTitle = ui.hubStepTitle({ provider: "codex", prompt: prompts[3] });
assert.equal(longTitle, "根据审核意见修订流式错误处理与协议兼容方案");
assert.equal(ui.hubStepTitle({ prompt: prompts[3] }), longTitle);
console.log("PASS UI v6 legacy titles: frozen title, cleaned prompt sentence, summary sentence, phase fallback and full tooltip source");

// Eight earlier sessions occupy seven old rounds; the ninth session has nine old turns.
const masterId = "external-master", startedAtMs = Date.now() - 40 * 3600000;
const session = (id, createdAtMs) => ({ sessionId: id, source: "bridge", masterSessionId: masterId, masterCaller: "claude", provider: "codex", status: "completed", createdAtMs, updatedAtMs: createdAtMs + 1000 });
const older = Array.from({ length: 8 }, (_, index) => {
  const value = session(`earlier-${index}`, startedAtMs + Math.max(0, index - 1) * 2 * 3600000);
  value.collaborationTurns = [{ turnId: `old-${index}`, index: 1, startedAtMs: value.createdAtMs, completedAtMs: value.updatedAtMs, status: "completed", prompt: "任务：核对早期执行结果。" }];
  return value;
});
const legacy = session("legacy-nine-turns", startedAtMs + 18 * 3600000);
legacy.collaborationTurns = prompts.map((prompt, index) => ({ turnId: `legacy-${index + 1}`, index: index + 1, status: "completed", prompt, startedAtMs: legacy.createdAtMs + index * 10000, completedAtMs: legacy.createdAtMs + index * 10000 + 5000, durationMs: 5000, usage: { total: (index + 1) * 1000 } }));
legacy.activeTurnId = "legacy-9"; legacy.updatedAtMs = legacy.collaborationTurns.at(-1).completedAtMs + 1;
const rows = [...older, legacy]; fixture.setRows(rows);
const summaries = rows.map(({ collaborationTurns, ...summary }) => summary);
Object.assign(ui.state, { snapshot: { ...ui.state.snapshot, sessions: summaries }, selectedId: legacy.sessionId, canvas: "detail", viewMode: "hub", hubDetails: {} });
ui.renderHubBoard(summaries.at(-1));
assert($("hub-board").innerHTML.includes("正在载入步骤…"));
assert(!$("hub-board").querySelector(".vr-readings") && !$("hub-board").querySelector(".vr-node"));
for (const placeholder of ["00 / 00", "0 / 0", "本轮 1ms", "— tokens"]) assert(!$("hub-board").innerHTML.includes(placeholder));
await settle();
const run = ui.collaborationRuns(summaries).at(-1), board = $("hub-board");
assert.equal(run.number, 8); assert.equal(run.steps.length, 9);
assert.deepEqual(Array.from(run.steps, step => step.sessionTag), Array.from({ length: 9 }, (_, index) => `A·T${index + 1}`));
assert.equal(new Set(run.steps.map(step => step.title)).size, 9);
assert.equal(run.status, "done"); assert(!run.loading);
assert.equal(run.completedAtMs, legacy.collaborationTurns.at(-1).completedAtMs);
assert(board.querySelector('.vr-end.complete').querySelector('[data-task-status="done"]'));
assert.equal(board.querySelector(".vr-round-state").textContent, "已完成");
assert.equal(board.querySelectorAll(".vr-node").length, 9);
for (const node of board.querySelectorAll(".vr-node")) {
  assert(!node.querySelector(".vr-node-title").textContent.includes("未记录"));
  assert(node.querySelector(".vr-node-title").textContent.replace(/…$/, "").length >= 5);
  assert(!/fixture|（|任务：|【/.test(node.querySelector(".vr-node-title").textContent));
}
console.log("PASS UI v6 real-data shape: loading has no fake readings, the eighth task has nine distinct old titles, A·T1–T9 and a four-state legacy status");

ui.state.viewMode = "single"; ui.state.hubDetails = {};
const managedMaster = { ...session(masterId, legacy.createdAtMs - 1000), masterSessionId: masterId, sessionRole: "master", provider: "claude", status: "running", collaborationTurns: [] };
const explicit = { ...legacy, runId: "explicit", collaborationTurns: legacy.collaborationTurns.map(turn => ({ ...turn, runId: "explicit" })) };
ui.state.snapshot.runs = [{ runId: "explicit", masterSessionId: masterId, title: "复核结果", status: "running", sessionIds: [explicit.sessionId] }];
const awaiting = ui.collaborationRuns([managedMaster, explicit])[0];
assert(awaiting.allReturned && awaiting.status === "running");
const holder = new Element("hub-board"); holder.innerHTML = ui.renderHubRun(awaiting, [managedMaster, explicit], managedMaster);
assert(holder.querySelector(".vr-end.returned").textContent.includes("收尾"));
assert(holder.querySelector('.vr-wrap-up').querySelector('[data-hub-action="complete-run"]'));
ui.state.snapshot.sessions = [managedMaster, explicit]; ui.state.selectedId = explicit.sessionId; ui.renderHubBoard(explicit);
assert.equal(board.querySelector(".vr-round-state").textContent, "进行中");
ui.state.snapshot.runs = [];
const activeLegacy = { ...legacy, status: "running", activeTurnId: "next-turn" };
assert.equal(ui.collaborationRuns([activeLegacy])[0].status, "running");
const laterActivity = { ...legacy, turns: [{ turnId: "native-next", startedAtMs: legacy.updatedAtMs + 1000, status: "completed" }] };
assert.equal(ui.collaborationRuns([laterActivity])[0].status, "done", "legacy status comes from the task's recorded steps");
const actorB = { ...legacy, sessionId: "second-actor", runId: "letters", createdAtMs: startedAtMs - 1000, collaborationTurns: [{ ...legacy.collaborationTurns[0], turnId: "second-actor-turn", startedAtMs: legacy.createdAtMs + 500, completedAtMs: legacy.createdAtMs + 600 }] };
const actorRun = ui.collaborationRuns([{ ...legacy, runId: "letters" }, actorB])[0];
assert.equal(actorRun.steps[0].sessionTag, "A·T1", "letters follow the first turn within the round, not global session creation");
assert.equal(actorRun.steps.find(step => step.sessionId === actorB.sessionId).sessionTag, "B·T1");
console.log("PASS UI v6 completion: returned steps open wrap-up, recorded tasks display their server state, and actor letters follow task order");

const resumedOld = { ...older[0], status: "running", activeTurnId: "resumed-old", turnStartedAtMs: Date.now(),
  collaborationTurns: [...older[0].collaborationTurns, { turnId: "resumed-old", index: 2, startedAtMs: Date.now(), status: "running", prompt: "续接早期任务" }] };
const laterActive = { ...older[3], status: "running", activeTurnId: "later-active", turnStartedAtMs: Date.now(),
  collaborationTurns: [...older[3].collaborationTurns, { turnId: "later-active", index: 2, startedAtMs: Date.now(), status: "running", prompt: "另一轮进行中" }] };
const showRounds = (records) => {
  fixture.setRows(records);
  Object.assign(ui.state, { snapshot: { ...ui.state.snapshot, sessions: records }, selectedId: records[0].sessionId, hubDetails: {}, hubRuns: {}, viewMode: "hub" });
  ui.renderHubBoard(records[0]);
};
showRounds([resumedOld, legacy]);
assert.equal(board.querySelector(".vr-round-heading").querySelector("h2").textContent, "协作任务 1");
const selectedRound = board.querySelector(".v6-history-popover").querySelector(".hub-history-choice.selected");
assert(selectedRound.textContent.startsWith("协作任务 1"));
assert.equal(selectedRound.querySelector(".hub-task-current").textContent, "当前");
assert([...board.querySelectorAll(".hub-history-choice")].filter((node) => !node.classList.contains("selected")).every((node) => !node.querySelector(".hub-task-current")));
assert.equal(ui.liveSessions(resumedOld)[0].sessionId, resumedOld.sessionId);
showRounds([resumedOld, laterActive, legacy]);
assert.equal(board.querySelector(".vr-round-heading").querySelector("h2").textContent, "协作任务 2", "newest active task wins over later completed task");
showRounds([older[0], legacy]);
assert.equal(board.querySelector(".vr-round-heading").querySelector("h2").textContent, "协作任务 2", "without activity use the latest task");
const waitingOld = { ...resumedOld, status: "waiting_input", questionInfo: { riskLevel: "high", question: "等待旧轮确认", options: ["继续"] },
  collaborationTurns: resumedOld.collaborationTurns.map((turn) => turn.turnId === resumedOld.activeTurnId ? { ...turn, status: "waiting_input" } : turn) };
const waitingNew = { ...laterActive, status: "waiting_input", questionInfo: { riskLevel: "normal", question: "等待另一轮确认", options: ["继续"] },
  collaborationTurns: laterActive.collaborationTurns.map((turn) => turn.turnId === laterActive.activeTurnId ? { ...turn, status: "waiting_input" } : turn) };
showRounds([waitingOld, legacy]);
assert.equal(board.querySelector(".vr-round-heading").querySelector("h2").textContent, "协作任务 1");
assert(board.querySelector(".hub-attention"), "the unresolved old round must keep its question visible");
assert.equal(board.querySelector(".hub-history-choice.selected").querySelector(".hub-task-current").textContent, "当前");
assert.equal(ui.liveSessions(waitingOld)[0].sessionId, waitingOld.sessionId);
showRounds([waitingOld, laterActive, legacy]);
assert.equal(board.querySelector(".vr-round-heading").querySelector("h2").textContent, "协作任务 2");
showRounds([resumedOld, waitingNew, legacy]);
assert.equal(board.querySelector(".vr-round-heading").querySelector("h2").textContent, "协作任务 1", "running precedes a more recent question");
showRounds([waitingOld, waitingNew, legacy]);
assert.equal(board.querySelector(".vr-round-heading").querySelector("h2").textContent, "协作任务 2", "latest unresolved question wins when nothing runs");
showRounds([{ ...waitingOld, status: "completed" }, legacy]);
assert.equal(board.querySelector(".vr-round-heading").querySelector("h2").textContent, "协作任务 2", "a resolved old question does not steal the current task");
ui.updateSilenceBadge({ status: "running", updatedAtMs: Date.now() - 11 * 60_000 });
assert.equal($("detail-silence").textContent, "已 11 分钟无输出"); assert(!$("detail-silence").classList.contains("hidden"));
ui.updateSilenceBadge({ status: "completed", updatedAtMs: Date.now() - 11 * 60_000 });
assert($("detail-silence").classList.contains("hidden"));
console.log("PASS rounds/silence UI: running precedes unresolved waiting_input, then latest; resolved questions excluded; history badge and split agree; silence only informs");

// Exhaustive v7 geometry lives in ui-v7-selftest; retain legacy completion rendering here.
holder.innerHTML = ui.renderHubRun(run, rows);
board.innerHTML = '<header class="vr-canvas-head"><div class="canvas-ratio"><output></output></div></header>' + holder.innerHTML;
board.querySelector('.vr-canvas').clientWidth = 1104;
board.querySelector('.vr-viewport').clientWidth = 1104;
ui.drawHubFlows();
assert(board.querySelector('.vr-svg').innerHTML.includes('vr-boundary-path'));
console.log("PASS legacy hub: the completed task uses the continuous layout and compact endpoint");

const longStep = { ...run.steps[0], durationMs: (49*3600 + 61)*1000, usage: { total: 12345678900 }, prompt: prompts[3], label: "", roleLabel: "", taskTitle: "" };
longStep.title = ui.hubStepTitle(longStep); longStep.fullTitle = ui.hubStepTitle(longStep, true);
assert.equal(ui.hubStepDuration(longStep), "49:01:01");
assert.equal(ui.hubStepDuration({ durationMs: 61250, status: "completed" }), "01:01");
const metricRun = { ...run, steps: [longStep], current: longStep };
holder.innerHTML = ui.renderHubRun(metricRun, [legacy]);
assert.equal(holder.querySelector(".vr-clock").textContent, "49:01:01");
assert(!holder.querySelector(".vr-node-meta"));
assert(holder.querySelector(".vr-inspector-metrics").textContent.includes("12.35B"));
assert.equal(holder.querySelector(".vr-node-title").title, longStep.fullTitle);
assert.match(css, /\.vr-node-title\s*\{[^}]*-webkit-line-clamp:2/);
console.log("PASS UI v6 metrics: hour-based long durations, large token units/exact tooltip and truncated titles with full hover text");

// Verify the actual API projection, without binding a socket or touching the real monitor.
process.env.CLEF_HUB_PREVIEW_API_KEY = "fixture-preview-secret";
const store = await import("../core/store.mjs");
store.appendEvent("preview", { type: "turn_start", turnId: "preview-1", prompt: "任务：修复协议映射错误。 apiKey=fixture-preview-secret token=unregistered-token Bearer another-bearer sk-example-token " + "长指令".repeat(200) });
store.appendEvent("preview", { type: "turn_complete", turnId: "preview-1", status: "completed", finalMessage: "已完成修复" });
store.upsertSessionMeta("preview", { provider: "codex", cwd: root, title: "Preview", status: "completed" });
const { buildSingleDetail } = await import("../monitor/server.mjs");
const preview = (await buildSingleDetail("preview")).session.collaborationTurns[0];
assert([...preview.prompt].length <= 200 && preview.prompt.startsWith("任务：修复协议映射错误"));
for (const secret of ["fixture-preview-secret", "unregistered-token", "another-bearer", "sk-example-token"]) assert(!preview.prompt.includes(secret));
assert(preview.prompt.includes("[REDACTED]") && !Object.hasOwn(preview, "userMessage"));
assert(!Object.hasOwn(preview, "runId"), "legacy evidence remains absent");
assert.equal(ui.hubStepTitle({ ...preview, provider: "codex" }), "修复协议映射错误");
console.log("PASS UI v6 prompt projection: redacted 200-character preview, no full prompt field and preserved legacy evidence");
