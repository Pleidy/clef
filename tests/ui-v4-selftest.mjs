#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = mkdtempSync(join(tmpdir(), "clef-ui-v4-"));
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex") });
const { monitorUiFixture } = await import("./desktop-ui-selftest.mjs");
const fixture = monitorUiFixture(), { $, boot, settle, Element, requests, storage } = fixture;
boot(); await settle(); let ui = fixture.ui;
const css = readFileSync(new URL("../monitor/styles.css", import.meta.url), "utf8");
assert(/\.session-row\.compact-session-row\s*\{[^}]*height: 42px;[^}]*min-height: 42px;/.test(css));
assert(/\.list-section-head, \.list-section-head:first-child\s*\{[^}]*height: 22px;/.test(css));
assert(css.includes("top: 5px; bottom: 5px; width: 2px;"));
assert(!/\.app:not\(\.sidebar-collapsed\)\s*\{/.test(css) && css.includes(".app:not(.sidebar-collapsed):not(.settings-open)"), "settings page must keep its full-width grid when the sidebar grid rule applies");
const row = { sessionId: "v4-row", provider: "codex", providerLabel: "Codex", masterCallerLabel: "Desktop", title: "Compact row", status: "completed", updatedAtMs: Date.now(), usage: { input: 100, total: 123 } };
for (const extra of [{}, { legacy: true }, { readonlyNative: true }, { sessionRole: "master" }, { status: "running" }, { status: "waiting_input", questionInfo: { riskLevel: "normal" } }]) {
  const markup = ui.renderSessionRow({ ...row, ...extra });
  assert(markup.includes('class="row-top"') && markup.includes('class="row-bottom"')); assert(markup.includes("123"));
}
console.log("PASS UI v4 sidebar: 42px shared rows, 22px headings, 2px selection and retained status/provider/time/usage for every session type");

const now = Date.now(), master = { ...row, sessionId: "v4-master", masterSessionId: "v4-master", sessionRole: "master", title: "Command desk", status: "running", turnStartedAtMs: now - 5000 };
const workers = Array.from({ length: 6 }, (_, i) => ({ ...row, sessionId: `v4-task-${i}`, parentSessionId: master.sessionId, masterSessionId: master.sessionId,
  rootSessionId: `v4-task-${i}`, depth: 1, runId: "v4-round", runTitle: "Current", workflowStage: "execute", roleLabel: `Task ${i + 1}`,
  status: ["completed", "running", "waiting_input", "queued", "completed", "completed"][i], mode: "new", createdAtMs: now + i, completedAtMs: now - 1000,
  lastPreview: "A long task summary that belongs in the tooltip", questionInfo: i === 2 ? { riskLevel: "normal", question: "Which density?", options: ["36px", "38px"] } : null,
  queueInfo: i === 3 ? { reason: "workspace", blockedBy: ["v4-task-1"] } : null,
  isolation: i === 0 ? { worktree: "/fixture/worktree", branch: "clef/task", baseBranch: "main" } : null }));
workers.forEach((worker, i) => { worker.activeTurnId = `t${i}`; worker.collaborationTurns = [{ turnId: `t${i}`, provider: worker.provider, runId: worker.runId, workflowStage: worker.workflowStage, label: worker.roleLabel,
  status: worker.status, startedAtMs: worker.createdAtMs, completedAtMs: worker.status === 'completed' ? now + 100 : 0, summary: worker.lastPreview }]; });
ui.state.snapshot.sessions = [master, ...workers]; ui.state.selectedId = master.sessionId; ui.renderHubBoard(master);
let board = $("hub-board").innerHTML;
assert(!board.includes("hub-global-stats") && board.includes("vr-round-facts") && board.includes("vr-workspace") && board.includes("vr-main"));
assert.equal($("hub-board").querySelectorAll('.vr-node').length, 6);
assert(board.includes('data-action="question-other"') && board.includes("待主会话确认"));
const run = ui.collaborationRuns([master, ...workers])[0]; ui.state.hubSteps[run.key] = run.steps[0].key; ui.renderHubBoard(master);
assert($("hub-board").innerHTML.includes("合并回 main") && $("hub-board").innerHTML.includes("A long task summary"));
assert(!board.includes("一键分屏") && !board.includes("查看 diff") && !board.includes("手动选择会话"));
workers.forEach((worker) => { Object.assign(worker, { status: 'completed', questionInfo: null }); Object.assign(worker.collaborationTurns[0], { status: 'completed', completedAtMs: now + 100 }); });
master.status = 'completed'; master.collaborationTurns = [{ turnId: 'master-turn', runId: 'v4-round', status: 'completed', startedAtMs: now - 5000, completedAtMs: now + 200 }];
workers[2].userDecision = { questionTurnId: 'old-question', choice: '其它', text: 'Use 36px', atMs: now };
ui.state.snapshot.runs = [{ runId: 'v4-round', masterSessionId: master.sessionId, title: 'Current', status: 'done', completedAtMs: now + 200, completedBy: 'master', sessionIds: workers.map((worker) => worker.sessionId) }];
ui.renderHubBoard(master); board = $("hub-board").innerHTML;
assert(!board.includes("用户已选择，已告知主会话") && !board.includes("Use 36px"));
assert(!$("hub-board").querySelector('.vr-workspace.has-question') && !$("hub-board").querySelector('.hub-attention'));
assert(!board.includes('data-action="question-other"')); assert($("hub-board").querySelector('.vr-end.complete'));
console.log('PASS UI v4 retained requirements in v6: real turn nodes, neighboring questions, selected-step actions, whole-flow completion and closed questions only in session detail');

for (const profile of Object.values(ui.state.settings.providers)) profile.enabled = false;
ui.state.settings.customProviders = [{ id: "direct-choice", name: "Direct", protocol: "openai-chat", runMode: "direct", defaultDriver: "", standard: { model: "chat-model", effort: "" }, models: ["chat-model"] }];
ui.state.newLastUsed = { provider: "direct", customProviderId: "direct-choice", driver: "direct", runMode: "direct", cwd: "/last-cli-folder" };
ui.populateProviderChoices();
assert.equal($("new-provider").value, "custom:direct-choice:direct"); assert.equal($("btn-start-session").disabled, false);
assert($("new-capability-hint").textContent.includes("仅对话")); assert.equal($("new-project-name").disabled, true);
const choice = ui.providerChoice($("new-provider").value); assert.equal(choice.runMode, "direct");
ui.saveNewSessionLastUsed(choice, "", "chat-model");
const saved = JSON.parse(storage.get("clef.newSession.lastUsed")); assert.equal(saved.runMode, "direct"); assert.equal(saved.cwd, "/last-cli-folder");
$("new-prompt").value = "plain text only";
await $("new-session-form").emit("submit"); await settle();
const payload = JSON.parse(requests.filter((item) => item.path === "/api/sessions/command" && JSON.parse(item.body).start).at(-1).body).start;
assert.equal(payload.provider, "direct"); assert.equal(payload.cwd, ""); assert(!Object.hasOwn(payload, "permissionMode"));
console.log("PASS UI v4 direct selection: no CLI required, explicit capability, remembered mode/model, hidden directory/permission semantics and a text-only start payload");

boot(); await settle(); ui = fixture.ui;
const holder = new Element("settings-custom-list");
holder.innerHTML = ui.renderCustomProvider({ id: "direct-form", name: "Direct", protocol: "openai-chat", runMode: "direct", baseUrl: "https://fixture.invalid/v1", apiKey: "secret-should-not-render", hasApiKey: true, models: ["model"], standard: { model: "model", effort: "" } });
assert(!holder.innerHTML.includes("secret-should-not-render"));
const form = holder.querySelector(".custom-provider-card");
assert(form.querySelector('[data-cli-driver]').classList.contains("hidden"));
assert.equal(ui.collectCustomProvider(form).runMode, "direct");
form.querySelector('[data-custom-field="name"]').value = "";
assert.throws(() => ui.collectCustomProvider(form), /名称/);
assert(form.querySelector('[data-custom-error="name"]').textContent.includes("名称"));
await ui.loadSettingsData(); ui.renderSettingsProviders();
const savedForm = $("settings-custom-providers-body").querySelector(".custom-provider-card");
ui.state.modelCatalog[savedForm.dataset.zone] = { models: [{ id: "custom-build", efforts: ["low", "high"] }], updatedAtMs: Date.now() };
const effort = savedForm.querySelector('[data-effort-select]'); effort.value = "high";
const before = requests.filter((item) => item.path === "/api/provider/models").length;
await savedForm.querySelector('[data-custom-field="baseUrl"]').emit("input");
assert.equal(ui.state.modelCatalog[savedForm.dataset.zone], undefined);
assert.equal(effort.value, "high", "editing the endpoint preserves the manually configured model capabilities");
assert.equal(requests.filter((item) => item.path === "/api/provider/models").length, before);
savedForm.querySelector('[data-custom-field="runMode"]').value = "direct";
await savedForm.querySelector('[data-custom-field="runMode"]').emit("change");
savedForm.querySelector('[data-model-select]').value = "";
await savedForm.querySelector('[data-action="refresh-zone-models"]').emit("click");
const pull = JSON.parse(requests.filter((item) => item.path === "/api/provider/models").at(-1).body);
assert.equal(pull.provider.modelProfiles[0].model, "", "a model list can be fetched before the default model is known");
assert(savedForm.querySelectorAll('[data-model-field="id"]').some((item) => item.value === "pulled-model"));
console.log("PASS UI v4 form: direct capabilities, default-model collection, field errors and no rendered saved API key");
