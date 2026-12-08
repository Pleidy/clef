#!/usr/bin/env node
/** UI v5 rendering and interactions against the actual frontend; local data only. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { monitorUiFixture } from "./desktop-ui-selftest.mjs";

const fixture = monitorUiFixture(), { $, boot, settle, Element, listeners, requests } = fixture;
boot(); await settle();
const ui = fixture.ui;
const css = readFileSync(new URL("../monitor/styles.css", import.meta.url), "utf8");
assert.match(css, /\.session-row\.compact-session-row\s*\{[^}]*height: 42px;[^}]*min-height: 42px;/);
assert.match(css, /\.compact-session-row \.chain-title\s*\{[^}]*font-size: 13\.5px;[^}]*font-weight: 600;/);
assert.match(css, /\.compact-session-row \.row-meta-line\s*\{[^}]*font-size: 10\.5px;[^}]*color: var\(--fg-faint\)/);
assert.match(css, /\.compact-session-row \.row-hover-actions\s*\{[^}]*position: static;/);
assert(css.includes(':is(:hover,:focus-within):has(.row-hover-actions) .row-meta-text') && css.includes('.row-meta-text { display:none; }'));
assert(css.includes('grid-template-columns:280px minmax(0,1fr)') && css.includes('grid-template-columns:240px minmax(0,1fr)'));
assert(!/\.app:not\(\.sidebar-collapsed\)\s*\{/.test(css));
const now = Date.now();
const base = { provider: "codex", providerLabel: "Codex", masterCallerLabel: "Desktop", title: "V5 fixture", status: "completed", createdAtMs: now - 60000, updatedAtMs: now - 1000, completedAtMs: now - 1000, usage: { total: 840000, input: 800000 }, takeoverCommand: "codex resume fixture" };
for (const extra of [{}, { legacy: true }, { readonlyNative: true }, { sessionRole: "master" }, { status: "running" }, { status: "queued" }, { status: "waiting_input" }]) {
  const holder = new Element("hub-board"); holder.innerHTML = ui.renderSessionRow({ ...base, sessionId: "v5-row", ...extra });
  assert.equal(holder.querySelectorAll('.row-top').length, 1);
  const tail = holder.querySelector('.row-meta-tail');
  assert(tail.querySelector('.row-meta-text'));
  assert(!holder.querySelector('.row-provider').querySelector('.row-hover-actions'));
  if (holder.querySelector('.row-hover-actions')) assert(tail.querySelector('.row-hover-actions'));
}
console.log("PASS UI v5 sidebar: 42px rows, 13.5/10.5px hierarchy, 280/240px rules exclude settings, hover actions share a replacement tail for every session kind");

await ui.loadSettingsData(); ui.renderSettingsProviders();
Object.assign(ui.state.cliAuth, {
  codex: { status: "ok", version: "0.173.0" }, claude: { status: "ok", version: "2.1.330" },
  antigravity: { status: "ok", version: "1.5.25" }, opencode: { status: "ok", version: "1.2.9" }, pi: { status: "missing" }, dsh: { status: "missing" },
});
Object.assign(ui.state.cliLatest, { codex: { version: "0.174.0" }, claude: { version: "2.1.337" }, opencode: { version: "1.19.6" } });
ui.renderCliOverview();
const table = $("settings-cli-table"), cliRows = table.querySelectorAll('.cli-row');
assert.equal(table.querySelector('.cli-columns').children.length, 5);
assert.equal(cliRows.length, ui.state.installProviders.length, 'all registered CLI rows, including the fixture driver');
for (const row of cliRows) {
  assert.equal(row.children.length, 5);
  assert(row.querySelector('.cli-actions').querySelectorAll('button').length <= 1);
  const action = row.querySelector('.cli-actions').querySelector('button');
  if (action) assert(['install', 'update'].includes(action.dataset.cliAction));
  const menu = row.querySelector('.cli-more');
  assert.equal(menu.querySelector('summary').tagName, 'SUMMARY');
  assert(menu.querySelector('summary')['aria-label']);
  assert(menu.querySelector('[data-cli-action="detect"]') && menu.querySelector('[data-cli-action="detail"]') && menu.querySelector('a'));
  const enable = row.querySelector('.cli-enable');
  assert.equal(enable.children.length, 1);
  assert.equal(enable.children[0].role, 'switch');
  assert(enable.children[0]['aria-label']);
}
assert(table.innerHTML.includes('更新到 v0.174.0'));
assert.equal(cliRows[2].querySelector('.cli-actions').children.length, 0);
const api = $("settings-custom-list");
assert.equal(api.querySelector('.cli-columns').children.length, 5);
assert.equal(api.querySelector('.cli-custom-card').children.length, 5);
assert(api.querySelector('.cli-more [data-cli-action="detail"]') || api.querySelector('[data-cli-action="detail"]'));
assert.equal(api.querySelectorAll('[role="switch"]').length, 0, 'API providers keep their existing configuration model');
const menu = cliRows[0].querySelector('.cli-more');
let focusReturned = 0; menu.querySelector('summary').focus = () => focusReturned++;
ui.state.canvas = 'settings'; menu.open = true;
listeners.keydown({ key: 'Escape', target: menu.querySelector('[data-cli-action="detail"]'), preventDefault() {} });
assert.equal(menu.open, false); assert.equal(focusReturned, 1); assert.equal(ui.state.canvas, 'settings');
menu.open = true;
listeners.click({ target: new Element() });
assert.equal(menu.open, false);
menu.open = true;
const beforeDetect = requests.filter(request => request.path.startsWith('/api/cli-auth')).length;
await $("detail-settings").listeners.click({ target: menu.querySelector('[data-cli-action="detect"]') });
await settle();
assert.equal(menu.open, false);
assert(requests.filter(request => request.path.startsWith('/api/cli-auth')).length > beforeDetect);
console.log("PASS UI v5 settings: both tables have five cells; install/update only, empty primary slot, secondary actions/docs in native details, switches labelled without duplicate text, Escape returns focus, outside click closes, detect reuses the existing API");

const master = { ...base, sessionId: 'v5-master', masterSessionId: 'v5-master', sessionRole: 'master', status: 'running', workflowStage: 'execute', runId: 'v5-round', turnStartedAtMs: now - 90000 };
const workers = ['completed', 'running', 'running', 'waiting_input', 'queued'].map((status, i) => ({
  ...base, sessionId: `v5-task-${i}`, masterSessionId: master.sessionId, parentSessionId: master.sessionId, rootSessionId: `v5-task-${i}`, depth: 1,
  status, runId: 'v5-round', workflowStage: 'execute', roleLabel: `Task ${i + 1}`, turnStartedAtMs: now - 20000,
  currentStep: { kind: 'command', label: `实时步骤 ${i + 1}` },
  questionInfo: i === 3 ? { riskLevel: 'normal', question: '采用 42px？', options: ['40px', '42px'] } : null,
  queueInfo: i === 4 ? { reason: 'workspace', blockedBy: ['v5-task-1'], enqueuedAtMs: now - 5000 } : null,
  isolation: i === 0 ? { worktree: '/fixture/worktree', branch: 'clef/v5', baseBranch: 'main' } : null,
}));
ui.state.snapshot.sessions = [master, ...workers]; ui.state.selectedId = master.sessionId;
ui.renderHubBoard(master);
let board = $("hub-board");
assert.equal(board.querySelector('.hub-flow-tasks').querySelectorAll('.hub-task-card').length, 5);
assert.equal(board.querySelectorAll('.hub-dispatch-node.is-running').length, 2);
assert.equal(board.querySelectorAll('.hub-dispatch-node.is-waiting').length, 1);
assert.equal(board.querySelectorAll('.hub-dispatch-node.is-queued').length, 1);
assert(board.innerHTML.includes('实时步骤 2') && board.innerHTML.includes('实时步骤 3'));
assert(board.querySelector('.hub-card-time.live-elapsed'));
assert.equal(board.querySelectorAll('.hub-attention').length, 1);
assert(board.querySelector('.hub-command-grid.has-attention'));
assert(board.querySelector('[data-action="question-other"]'));
assert(board.querySelector('.hub-dispatch-map').querySelector('.hub-acceptance-node.future'));
for (const obsolete of ['.hub-global-stats', '.hub-stage-progress', '.hub-result-summary', '.question-decision-receipt']) assert.equal(board.querySelectorAll(obsolete).length, 0);
assert(board.innerHTML.includes('data-hub-action="auto-split"') && board.innerHTML.includes('data-hub-action="diff"') && board.innerHTML.includes('data-hub-action="add-session"'));
assert(board.innerHTML.includes('合并回 main') && board.innerHTML.includes('取消排队') && board.innerHTML.includes('data-hub-action="highlight"'));
console.log("PASS UI v5 running hub: 1 done / 2 running / 1 waiting / 1 queued, live steps and elapsed, one pending question, connected acceptance endpoint, no duplicate stage/stat/result structures, orchestration actions retained");

workers.forEach(worker => Object.assign(worker, { status: 'completed', questionInfo: null })); master.status = 'completed';
workers[3].userDecision = { text: '42px', atMs: now }; workers[3].resolvedReason = 'master';
ui.renderHubBoard(master); board = $("hub-board");
assert.equal(board.querySelectorAll('.hub-attention').length, 0);
assert.equal(board.querySelectorAll('.question-decision-receipt').length, 0);
assert(board.querySelector('.hub-command-grid.full-width'));
assert(board.querySelector('.hub-dispatch-map').querySelector('.hub-acceptance-node.done'));
assert(board.innerHTML.indexOf('class="hub-acceptance-node') > board.innerHTML.indexOf('class="hub-flow-tasks"'));
ui.state.snapshot.sessions = [master, workers[0]];
ui.renderHubBoard(master); board = $("hub-board");
assert(board.querySelector('.hub-dispatch-map.is-single-task.is-complete'));
assert(board.innerHTML.includes('--flow-height:306px'));
assert.equal(board.querySelectorAll('[data-flow-session]').length, 1, 'master phases do not fabricate children');
assert.equal((board.innerHTML.match(/主会话完成/g) || []).length, 2);
console.log("PASS UI v5 completed hub: handled questions removed entirely, full-width graph, final acceptance complete, one-task 306px layout and only the real execution session");

const review = { ...workers[0], sessionId: 'v5-review', workflowStage: 'review', status: 'running', title: '真实方案审核会话', roleLabel: '真实方案审核会话' };
const verify = { ...workers[0], sessionId: 'v5-verify', workflowStage: 'verify', status: 'running', title: '真实验收会话', roleLabel: '真实验收会话' };
ui.state.snapshot.sessions = [master, workers[0], review, verify]; ui.renderHubBoard(master);
assert($("hub-board").innerHTML.includes('真实方案审核会话'));
assert($("hub-board").querySelector('[data-stage-session="v5-verify"]'));
assert($("hub-board").querySelector('.hub-acceptance-node.current'));
assert.equal($("hub-board").querySelectorAll('[data-flow-session]').length, 1);
ui.state.snapshot.sessions = [master, ...workers, ...[5, 6].map(i => ({ ...workers[0], sessionId: `v5-task-${i}` }))];
ui.renderHubBoard(master);
assert.equal($("hub-board").querySelector('.hub-flow-tasks').querySelectorAll('.hub-task-card').length, 5);
const overflow = $("hub-board").querySelector('.hub-overflow-tasks');
assert(overflow && !overflow.open && $("hub-board").innerHTML.includes('+2 个任务'));
assert.equal(overflow.querySelectorAll('.hub-task-card').length, 2);
console.log("PASS UI v5 stage data and overflow: real review/verification entries retained, active verification never marked accepted, excess execution tasks collapsed after five visible nodes");
