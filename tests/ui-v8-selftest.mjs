#!/usr/bin/env node
/** UI v8 behavior on the actual frontend; browser geometry lives in desktop-ui-smoke. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { monitorUiFixture } = await import("./desktop-ui-selftest.mjs");
const fixture = monitorUiFixture(), { $, boot, settle, requests, storage, Element, listeners, window } = fixture;
boot(); await settle(); let ui = fixture.ui;
const now = Date.now();
const master = { sessionId: "v8-master", masterSessionId: "v8-master", sessionRole: "master", provider: "codex", providerLabel: "Codex", masterCallerLabel: "Desktop",
  source: "bridge", status: "completed", title: "cx1209｜Clef｜Hi,你能为我做什么（1）", cwd: "/Clef/.clef/worktrees/deleted", project: "Clef", projectRoot: "/Clef", projectRootExists: true,
  permissionMode: "auto", model: "gpt-6.1-sol", effort: "max", createdAtMs: now - 10000, updatedAtMs: now, turns: [] };
const choose = (session) => { fixture.setRows([session]); Object.assign(ui.state, { snapshot: { sessions: [session] }, selectedId: session.sessionId, detailSession: session, viewMode: "single", canvas: "detail" }); ui.renderDetailView(session); };
choose(master);
assert.equal($("composer-input").placeholder, "向此会话发送追问…"); assert.equal($("btn-composer-send").title, "发送");
assert(!$("composer-hint").innerHTML.includes("直连子会话")); assert($("composer-hint").innerHTML.includes("请求批准")); assert($("composer-hint").querySelector('[data-composer-menu="model"]'));
assert.equal($("detail-meta").innerHTML, ""); assert($("detail-provider-mark").innerHTML.includes("provider-mark-codex")); assert(!$("detail-meta").innerHTML.includes("→"));
$("btn-switcher").listeners.click({ stopPropagation() {} }); await settle(); assert(!$("switcher-options").innerHTML.includes("→"));
$("composer-input").value = "用户下一句话";
const before = requests.filter((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "send").length;
await $("composer-form").emit("submit"); await settle();
assert.equal(requests.filter((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "send").length, before + 1); assert(!$("btn-composer-send").classList.contains("confirming")); assert.equal($("btn-composer-send").title, "发送"); assert.equal($("composer-input").value, "");
const worker = { ...master, sessionId: "v8-worker", masterSessionId: master.sessionId, sessionRole: "worker" }; choose(worker);
assert($("detail-composer").classList.contains("hidden")); ui.state.childTakeovers.add(worker.sessionId); ui.renderDetailView(worker);
assert($("detail-meta").innerHTML.includes("→")); assert($("composer-key-hint").textContent.includes("结果不会同步到主会话")); assert(!$("composer-input").placeholder.includes("二次确认")); assert.equal($("btn-composer-send").title, "发送");
$("composer-input").value = "子会话续接"; const previous = requests.filter((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "send").length;
await $("composer-form").emit("submit"); await settle(); assert.equal(requests.filter((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "send").length, previous + 1); assert(!$("btn-composer-send").classList.contains("confirming"));
console.log("PASS UI v8 composer: master header/dropdown route, original prompt, one-send action and stable send label; worker hint and immediate sending");

const running = { ...master, status: "running", turnStartedAtMs: now - 42000, currentStep: { kind: "thinking", label: "思考中", status: "running", startedAtMs: now - 1000 } };
const active = ui.buildActiveTurnDescriptor(running, { turnId: "live", status: "running", userMessage: "Hi，你能为我做什么", steps: [] });
assert.equal((active.renderHead().match(/class="live-elapsed"/g) || []).length, 0); assert(active.renderStatus().includes("live-elapsed")); assert(active.renderStatus().includes("正在思考"));
assert(!active.statusSig.includes(String(running.currentStep.startedAtMs))); assert(!active.statusShapeSig.includes(String(running.currentStep.startedAtMs)));
const ended = ui.buildCompletedTurnDescriptor(master, { turnId: "stopped", status: "interrupted", durationMs: 187000, userMessage: "检查启动脚本", steps: [] }).renderHtml();
assert(ended.includes("已停止") && ended.includes("用时 3 分 07 秒") && !ended.includes("live-elapsed"));
choose({ ...master, status: "interrupted", turns: [{ turnId: "stale", status: "running", startedAtMs: now - 10000, userMessage: "旧轮次", steps: [] }] });
assert(!$("detail-stream").children.some((node) => node.innerHTML.includes("进行中")), "stale rollout does not keep a completed session ticking");
console.log("PASS UI v8 time: one status-row clock, stable start-time signature, interrupted duration is fixed, ended-session fallback");

const full = "修正会话页标题，保留现有侧边栏结构与元信息行";
assert.equal(ui.hubStepTitle({ label: "desktop-master-fix", provider: "codex", prompt: `[执行规范]\n1. 你当前是子执行器。\n\n[行为约束]\n保持约束。\n\n用户反馈：「标题不清楚」。\n请${full}。后一句。` }), full);
assert.equal(ui.hubStepTitle({ roleLabel: "中文可读步骤标题", prompt: "另一任务。" }), "中文可读步骤标题");
assert.equal(ui.hubStepTitle({ label: "a_b-42", summary: "已修正启动脚本的目录与退出码。更多内容。" }), "已修正启动脚本的目录与退出码");
assert.equal(ui.hubStepTitle({ label: "slug", provider: "codex", workflowStage: "review" }), "Codex 审核");
const child = { ...worker, title: full, activeTurnId: "child-turn", currentStep: { label: "正在读取 core/runner.mjs" },
  collaborationTurns: [{ turnId: "child-turn", runId: "v8-round", runTitle: "桌面体验修正", roleLabel: "desktop-master-fix", prompt: full + "。", summary: "## 已完成\n- **修正** [会话标题](https://example.invalid)，并保留 `Codex`。", status: "completed", startedAtMs: now - 5000, completedAtMs: now }] };
const records = [master, child]; fixture.setRows(records); Object.assign(ui.state, { snapshot: { sessions: records }, selectedId: master.sessionId, detailSession: null, viewMode: "hub", hubDetails: {} });
ui.renderHubBoard(master); await settle();
const board = $("hub-board"), title = board.querySelector(".vr-node-title"), inspector = board.querySelector(".vr-inspector");
assert.equal(title.title, full); assert(!title.textContent.includes("desktop-master-fix")); assert(inspector.textContent.includes("desktop-master-fix")); assert(!inspector.querySelector(".vr-inspector-copy").textContent.includes("**"));
assert(!board.querySelector(".vr-project") && !board.querySelector(".vr-canvas-note") && !board.querySelector(".vr-round-kicker"));
const actions = board.querySelector(".vr-project-actions"); assert(actions.querySelector(".workspace-views")); assert(board.querySelector(".vr-canvas-head").querySelector(".vr-history"));
assert(board.querySelector(".v6-history-popover").textContent.includes("主会话累计"));
await listeners.click({ target: board.querySelector('[data-workspace-view="live"]') }); await settle(); assert.equal(ui.state.viewMode, "live");
await listeners.click({ target: new Element() });
await ui.handleHubAction({ dataset: { workspaceView: "hub" } }); assert.equal(ui.state.viewMode, "hub");
console.log("PASS UI v8 hub: readable complete sentences, slug in inspector, plain summary, compact header/history and reused view-switch behavior");

const recentRows = [master, { ...worker, sessionId: "gorun", project: "goRun", projectRoot: "/goRun", projectRootExists: true },
  { ...worker, sessionId: "non-repo", project: "无", projectRoot: "/scratch", projectRootExists: true }, { ...worker, sessionId: "deleted", projectRoot: "/deleted", projectRootExists: false }, { ...worker, sessionId: "duplicate" }];
fixture.setRows(recentRows); Object.assign(ui.state, { snapshot: { sessions: recentRows }, selectedId: master.sessionId, detailSession: master });
storage.set("clef.newSession.lastUsed", JSON.stringify({ cwd: "/deleted-project" })); ui.state.newLastUsed = { cwd: "/deleted-project" }; ui.state.newSessionInitialized = false;
await window.__agentBridgeNewSession(); await settle(); assert.equal($("new-cwd").value, "/Clef"); assert.equal($("new-project-name").textContent, "Clef");
ui.renderRecentCwds(); const menu = $("new-recent-cwds").innerHTML;
assert(menu.includes("/Clef") && menu.includes("/goRun") && !menu.includes("worktrees") && !menu.includes("/deleted"));
assert(!menu.includes("/scratch") && !menu.includes("<strong>无</strong>"));
assert.equal(ui.state.newLastUsed.cwd, "/Clef", "the selected valid project replaces the deleted remembered directory");
storage.set("clef.newSession.lastUsed", JSON.stringify({ cwd: "/Clef/.clef/worktrees/old" })); boot("", 1300, { persist: true }); await settle(); ui = fixture.ui; assert.equal(ui.state.newLastUsed.cwd, "");
const html = readFileSync(new URL("../monitor/index.html", import.meta.url), "utf8"); assert(!html.includes('id="workspace-toolbar"')); assert(html.includes('id="btn-pick-directory"') && html.includes('id="btn-new-manual-cwd"'));
console.log("PASS UI v8 directories: selected project root/name, unique existing roots, removed remembered/deleted worktrees and scratch folders, original directory entry points retained");
