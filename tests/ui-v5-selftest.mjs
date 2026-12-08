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
  codex: { status: "ok", installSource: "npm", version: "0.173.0" }, claude: { status: "ok", installSource: "npm", version: "2.1.330" },
  antigravity: { status: "ok", installSource: "npm", version: "1.5.25" }, opencode: { status: "ok", installSource: "npm", version: "1.2.9" }, pi: { status: "missing" }, dsh: { status: "missing" },
});
Object.assign(ui.state.cliLatest, { codex: { source: "npm", version: "0.174.0" }, claude: { source: "npm", version: "2.1.337" }, opencode: { source: "npm", version: "1.19.6" } });
ui.renderCliOverview();
const table = $("settings-cli-table"), cliRows = table.querySelectorAll('.cli-row');
assert.equal(table.querySelector('.cli-columns').children.length, 5);
assert.equal(cliRows.length, ui.state.installProviders.length, 'all registered CLI rows, including the fixture driver');
for (const row of cliRows) {
  assert.equal(row.children.length, 5);
  assert(row.querySelector('.cli-primary-slot').querySelectorAll('button').length <= 1);
  assert(row.querySelector('.cli-actions').querySelector('[data-cli-action="detail"]'));
  const action = row.querySelector('.cli-primary-slot').querySelector('button');
  if (action) assert(['install', 'update'].includes(action.dataset.cliAction));
  const menu = row.querySelector('.cli-more');
  assert.equal(menu.querySelector('summary').tagName, 'SUMMARY');
  assert(menu.querySelector('summary')['aria-label']);
  assert(menu.querySelector('[data-cli-action="detect"]') && !menu.querySelector('[data-cli-action="detail"]') && menu.querySelector('a'));
  const enable = row.querySelector('.cli-enable');
  assert.equal(enable.children.length, 1);
  assert.equal(enable.children[0].role, 'switch');
  assert(enable.children[0]['aria-label']);
}
assert(table.innerHTML.includes('更新到 v0.174.0'));
assert.equal(cliRows[2].querySelector('.cli-primary-slot').children.length, 0);
const api = $("settings-custom-list");
assert.equal(api.querySelector('.cli-columns').children.length, 5);
assert.equal(api.querySelector('.cli-custom-card').children.length, 5);
assert(api.querySelector('.cli-more [data-cli-action="detail"]') || api.querySelector('[data-cli-action="detail"]'));
assert.equal(api.querySelectorAll('[role="switch"]').length, 0, 'API providers keep their existing configuration model');
const menu = cliRows[0].querySelector('.cli-more');
let focusReturned = 0; menu.querySelector('summary').focus = () => focusReturned++;
ui.state.canvas = 'settings'; menu.open = true;
listeners.keydown({ key: 'Escape', target: menu.querySelector('[data-cli-action="detect"]'), preventDefault() {} });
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
console.log("PASS UI v5 settings: both tables have five cells; install/update only, empty primary slot, visible details, detect/docs in native details, switches labelled without duplicate text, Escape returns focus, outside click closes, detect reuses the existing API");

const master = { ...base, sessionId: 'v5-master', masterSessionId: 'v5-master', sessionRole: 'master', status: 'running', workflowStage: 'execute', runId: 'v5-round', turnStartedAtMs: now - 90000 };
const workers = ['completed', 'running', 'running', 'waiting_input', 'queued'].map((status, i) => ({
  ...base, sessionId: `v5-task-${i}`, masterSessionId: master.sessionId, parentSessionId: master.sessionId, rootSessionId: `v5-task-${i}`, depth: 1,
  activeTurnId: `t${i}`, status, runId: 'v5-round', workflowStage: 'execute', roleLabel: `Task ${i + 1}`, turnStartedAtMs: now - 20000,
  collaborationTurns: [{ turnId: `t${i}`, provider: 'codex', runId: 'v5-round', workflowStage: 'execute', roleLabel: `Task ${i + 1}`, status, startedAtMs: now - 20000 + i, completedAtMs: status === 'completed' ? now - 1000 : 0, usage: { total: 100 } }],
  currentStep: { kind: 'command', label: `实时步骤 ${i + 1}` },
  questionInfo: i === 3 ? { riskLevel: 'normal', question: '采用 42px？', options: ['40px', '42px'] } : null,
  queueInfo: i === 4 ? { reason: 'workspace', blockedBy: ['v5-task-1'], enqueuedAtMs: now - 5000 } : null,
}));
ui.state.canvas = 'detail'; ui.state.snapshot.sessions = [master, ...workers]; ui.state.selectedId = master.sessionId;
ui.renderHubBoard(master);
let board = $("hub-board");
assert.equal(board.querySelectorAll('.vr-node').length, 5);
assert.equal(board.querySelectorAll('.vr-node.running').length, 2);
assert.equal(board.querySelectorAll('.vr-node.waiting').length, 1);
assert.equal(board.querySelectorAll('.vr-node.queued').length, 1);
assert(board.innerHTML.includes('实时步骤 2') && board.innerHTML.includes('实时步骤 3'));
assert(board.querySelector('.vr-clock.live-elapsed'));
assert.equal(board.querySelectorAll('.hub-attention').length, 1);
assert(board.querySelector('.vr-workspace.has-question') && board.querySelector('[data-action="question-other"]'));
assert(board.querySelector('.vr-end-a.future'));
for (const obsolete of ['.hub-global-stats', '.hub-stage-progress', '.hub-result-summary', '.question-decision-receipt', '[data-hub-action="diff"]']) assert.equal(board.querySelectorAll(obsolete).length, 0);
workers.forEach(worker => { Object.assign(worker, { status: 'completed', questionInfo: null }); Object.assign(worker.collaborationTurns[0], { status: 'completed', completedAtMs: now - 1000 }); });
master.status = 'completed'; master.collaborationTurns = [{ turnId: 'master-turn', runId: 'v5-round', startedAtMs: now - 90000, completedAtMs: now, status: 'completed' }];
ui.renderHubBoard(master); board = $("hub-board");
assert.equal(board.querySelectorAll('.hub-attention').length, 0);
assert(!board.querySelector('.vr-workspace.has-question') && board.querySelector('.vr-end-a.complete'));
ui.state.snapshot.sessions = [master, workers[0]]; ui.renderHubBoard(master);
assert($("hub-board").querySelector('.vr-canvas.is-short'));
assert.equal($("hub-board").querySelectorAll('[data-flow-session]').length, 1);
console.log('PASS UI v5 retained requirements in v6: live steps, pending-only questions, full-width finished flow, compact single task and no fabricated master phases');
