#!/usr/bin/env node
/** Confirmed UI v3 behavior: local fixtures, the real frontend and shared option resolution. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakeClis } from "./fixtures/environment.mjs";
const root = mkdtempSync(join(tmpdir(), "clef-ui-v3-"));
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const store = await import("../core/store.mjs");
const { PROVIDER_IDS, getAdapter } = await import("../adapters/index.mjs");
const { resolveSessionOptions, buildEffectivePrompt, checkDispatchActor } = await import("../core/runner.mjs");
const { providersPayload, validateSettingsUpdate, validateStartRequest } = await import("../monitor/server.mjs");
const legacy = join(root, "legacy-settings.json");
writeFileSync(legacy, JSON.stringify({ defaultProvider: "claude", providers: { codex: { enabled: true }, claude: { enabled: true } } }));
assert(!Object.hasOwn(store.DEFAULT_SETTINGS, "defaultProvider"));
assert(!Object.hasOwn(store.readSettings(legacy), "defaultProvider"));
store.writeSettings({ defaultProvider: "pi" }, legacy);
assert(!Object.hasOwn(JSON.parse(readFileSync(legacy)), "defaultProvider"));
assert(!Object.hasOwn(providersPayload(), "defaultProvider"));
assert.throws(() => validateSettingsUpdate({ defaultProvider: "codex" }), /非法字段/);
for (const file of ["monitor/app.js", "monitor/index.html", "mcp/server.mjs", "cli.mjs"]) assert(!readFileSync(new URL(`../${file}`, import.meta.url), "utf8").includes("settings.defaultProvider"), file);
console.log("PASS UI v3 settings: legacy defaultProvider ignored and removed on save; absent from defaults, public registry and update whitelist; MCP/CLI have no global preference");

let settings = store.writeSettings({ providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: id === "claude" || id === "pi" }])) });
assert.equal(resolveSessionOptions({}, { settings }).provider, "claude");
assert.equal(resolveSessionOptions({ provider: "pi" }, { settings }).provider, "pi");
assert.equal(resolveSessionOptions({}, { settings, existing: { provider: "codex" } }).provider, "codex");
assert.throws(() => resolveSessionOptions({ provider: "claude" }, { settings, existing: { provider: "codex" } }), /不能切换/);
settings.customProviders = [{ id: "messages", protocol: "anthropic", defaultDriver: "codex" }, { id: "responses", protocol: "openai-responses", defaultDriver: "codex", standard: { model: "fixture-model" } }];
assert.equal(resolveSessionOptions({ customProviderId: "messages" }, { settings }).provider, "claude");
assert.equal(resolveSessionOptions({ customProviderId: "responses" }, { settings }).provider, "pi");
assert.throws(() => resolveSessionOptions({ provider: "codex", customProviderId: "responses" }, { settings }), /尚未启用/);
for (const profile of Object.values(settings.providers)) profile.enabled = false;
assert.throws(() => resolveSessionOptions({}, { settings }), /在 Clef 设置 → 执行端中开启/);
assert.throws(() => resolveSessionOptions({ customProviderId: "responses" }, { settings }), /在 Clef 设置 → 执行端中开启/);
assert(PROVIDER_IDS.every((id) => !settings.providers[id].enabled));
console.log("PASS UI v3 routing: explicit choice, managed continuation, first enabled registration and compatible enabled custom driver; no automatic enable or Codex fallback");

settings = store.writeSettings({ providers: { codex: { enabled: true, permissionMode: "turbo", allowMasterOrchestration: false } } });
const request = validateStartRequest({ provider: "codex", cwd: root, prompt: "read only", permissionMode: "ask", readOnly: true, asMaster: true }, settings);
assert(request.asMaster);
const options = resolveSessionOptions({ ...request, role: "master" }, { settings });
assert.equal(options.role, "master"); assert.equal(options.permissionMode, "ask"); assert(options.readOnly); assert.equal(options.allowMasterOrchestration, false);
assert(validateStartRequest({ provider: "codex", cwd: root, prompt: "new master" }, settings).asMaster);
const preamble = buildEffectivePrompt("inspect", { ...options, isNew: true, sessionId: "readonly-master", cwd: root });
assert(!preamble.includes("执行规范") && !preamble.includes("行为约束") && preamble.includes("只读约束"));
for (const provider of ["codex", "claude"]) {
  const command = getAdapter(provider).buildCommand({ ...options, provider, prompt: "inspect", cwd: root });
  assert.equal(command.sandbox, "read-only");
  assert(!command.args.some((arg) => arg.includes("mcp_servers.clef.enabled=true") || arg.includes("master-mcp.json")));
}
store.upsertSessionMeta("readonly-master", { provider: "codex", sessionRole: "master", permissionMode: "read-only", readOnly: true, rootSessionId: "readonly-master", depth: 0 });
store.writeLiveState("readonly-master", { status: "running", turnId: "read-turn", dispatchAllowed: false });
assert(checkDispatchActor({ sessionId: "readonly-master", turnId: "read-turn" }).ok);
console.log("PASS UI v3 read-only master: role independent of permission/profile switch; master request/preamble retained, read-only adapter sandbox and dispatch denial retained");

const { monitorUiFixture } = await import("./desktop-ui-selftest.mjs");
const fixture = monitorUiFixture();
const { $, boot, settle, storage, requests, groups, listeners, Element, window } = fixture;
boot(); await settle();
let ui = fixture.ui;
assert.equal(ui.state.source, "bridge"); assert.equal(ui.state.provider, "all"); assert.equal(ui.state.statusFilter, "all");
assert.equal(ui.state.filtersOpen, false);
await $("btn-sidebar-filters").emit("click");
assert.equal($("btn-sidebar-filters")["aria-expanded"], "true");
assert(!$("sidebar-filter-menu").classList.contains("hidden"));
await listeners.click({ target: groups.source.find((button) => button.dataset.source === "native") }); await settle();
assert.equal(JSON.parse(storage.get("clef.sidebarFilters")).source, "native");
ui.state.search = "keep this search"; ui.resetSidebarFilters(); await settle();
assert.equal(ui.state.search, "keep this search");
assert.deepEqual(JSON.parse(storage.get("clef.sidebarFilters")), { source: "bridge", provider: "all", status: "all" });
assert(!storage.get("clef.sidebarFilters").includes("search"));
await listeners.keydown({ key: "Escape", target: new Element() });
assert($("sidebar-filter-menu").classList.contains("hidden"));
storage.set("clef.sidebarFilters", JSON.stringify({ source: "native", provider: "claude", status: "history", search: "never restore" }));
boot("", 1300, { persist: true }); await settle(); ui = fixture.ui;
assert.equal(ui.state.source, "native"); assert.equal(ui.state.provider, "claude"); assert.equal(ui.state.statusFilter, "done"); assert.equal(ui.state.search, "");
boot("?source=bridge&provider=pi&status=active&masterSessionId=scope-fixture", 1300, { persist: true }); await settle(); ui = fixture.ui;
assert.equal(ui.state.source, "bridge"); assert.equal(ui.state.provider, "pi"); assert.equal(ui.state.statusFilter, "running");
assert.equal(ui.state.masterSessionId, "scope-fixture");
assert(groups.provider.some((button) => button.dataset.provider === "pi"), "disabled historical drivers remain filterable");
console.log("PASS UI v3 sidebar filters: defaults, URL priority including disabled historical drivers, local persistence without search, reset and Escape; master scope remains independent");

boot(); await settle(); await window.__agentBridgeNewSession(); ui = fixture.ui;
assert.equal($("new-permission").value, "ask");
assert.equal($("new-provider").value, "codex"); assert.equal($("new-model").value, "gpt-6.1-sol"); assert.equal($("new-effort").value, "high");
$("new-cwd").value = "/chosen-project";
$("new-model").value = "gpt-6.2-sol"; await $("new-model").emit("change"); assert.equal($("new-effort").value, "medium");
$("new-effort").value = "xhigh"; await $("new-effort").emit("change");
$("new-provider").value = "custom:fixture-custom:claude"; await $("new-provider").emit("change");
assert.equal($("new-model").value, "custom-build"); assert.equal($("new-effort").value, ""); assert($("new-effort-button").disabled);
assert.equal($("new-cwd").value, "/chosen-project");
assert($("new-provider").options.some((option) => option.value === "custom:fixture-custom:fake"));
$("new-provider").value = "codex"; await $("new-provider").emit("change");
assert.equal($("new-model").value, "gpt-6.2-sol"); assert.equal($("new-effort").value, "high");
assert.equal(JSON.parse(storage.get("clef.newSession.lastUsed")).cwd, "/chosen-project", "folder selection persists before sending");
assert.equal(JSON.parse(storage.get("clef.newSession.lastUsed")).provider, undefined, "changing provider/model still does not persist an unsuccessful session");
ui.state.settings.providers.codex.allowMasterOrchestration = false;
$("new-permission").value = "ask"; await $("new-permission").emit("change");
$("new-prompt").value = "ui v3 fixture"; await $("new-session-form").emit("submit"); await settle();
const sent = JSON.parse(requests.filter((entry) => entry.path === "/api/sessions/command" && JSON.parse(entry.body).start).at(-1).body).start;
assert(sent.asMaster); assert.equal(sent.permissionMode, "ask"); assert(!Object.hasOwn(sent, "modelTier"));
const last = JSON.parse(storage.get("clef.newSession.lastUsed"));
assert.equal(last.provider, "codex"); assert.equal(last.modelsByChoice.codex, "gpt-6.2-sol"); assert.equal(last.cwd, "/chosen-project");
for (const field of ["effort", "prompt", "permissionMode", "apiKey"]) assert(!Object.hasOwn(last, field));
boot("", 1300, { persist: true }); await settle(); await window.__agentBridgeNewSession(); ui = fixture.ui;
assert.equal($("new-model").value, "gpt-6.2-sol"); assert.equal($("new-effort").value, "high"); assert.equal($("new-permission").value, "ask");
assert.equal($("new-cwd").value, "/chosen-project", "the remembered folder takes precedence, including before the next send");
console.log("PASS UI v3 creation: cascades, raw first effort and no invented effort, per-choice model, stable directory, automatic permission, folder preference plus successful-only model memory and read-only master payload");

storage.set("clef.newSession.lastUsed", JSON.stringify({ provider: "fake", customProviderId: "fixture-custom", driver: "fake", cwd: "/last-project", modelsByChoice: { "custom:fixture-custom:fake": "custom-build" } }));
boot("", 1300, { persist: true }); await settle(); ui = fixture.ui; ui.state.selectedId = null; ui.state.detailSession = null;
await window.__agentBridgeNewSession();
assert.equal($("new-provider").value, "custom:fixture-custom:fake"); assert.equal($("new-model").value, "custom-build"); assert.equal($("new-cwd").value, "/last-project");
ui.state.providers.find((provider) => provider.id === "fake").customProtocols = [];
ui.populateProviderChoices(); assert.equal($("new-provider").value, "codex");
ui.state.newModelsByChoice.codex = "removed-model";
ui.populateNewChatControlsForProvider("codex"); assert.equal($("new-model").value, "gpt-6.1-sol");
ui.state.modelCatalog.codex.models[0].efforts = ["", "high"];
ui.populateNewChatControlsForProvider("codex"); assert.equal($("new-effort").value, "high"); assert($("new-effort-button").innerHTML.includes("High"));
ui.state.settings.providers.codex.enabled = false; ui.populateProviderChoices(); assert.equal($("new-provider").value, "claude");
for (const profile of Object.values(ui.state.settings.providers)) profile.enabled = false;
$("new-prompt").value = "keep draft"; ui.populateProviderChoices();
assert($("btn-start-session").disabled && $("new-provider-button").disabled && $("new-model-button").disabled && $("new-effort-button").disabled);
assert.equal($("new-prompt").value, "keep draft"); assert.equal($("new-cwd").value, "/last-project");
console.log("PASS UI v3 memory fallback: provider+driver and directory restore, incompatible/disabled/removed choices, missing model and empty first effort; all-off state keeps draft and directory");

const row = { sessionId: "compact-fixture", provider: "codex", providerLabel: "Codex", masterCallerLabel: "Desktop", title: "Compact", status: "completed", updatedAtMs: Date.now(), usage: { total: 100, input: 100, cacheRead: 90 } };
for (const candidate of [row, { ...row, legacy: true }, { ...row, readonlyNative: true }, { ...row, status: "running" }, { ...row, status: "waiting_input", questionInfo: { riskLevel: "high" } }, { ...row, sessionRole: "master" }]) {
  const markup = ui.renderSessionRow(candidate);
  assert(markup.includes("session-row compact-session-row")); assert.equal((markup.match(/class="row-top"/g) || []).length, 1); assert.equal((markup.match(/class="row-bottom"/g) || []).length, 1);
}
const chain = ui.renderSessionGroup({ isChain: true, sessions: [row, { ...row, sessionId: "second" }], latest: row, masterSessionId: row.sessionId, updatedAtMs: row.updatedAtMs, usage: row.usage });
assert(chain.includes('class="session-row compact-session-row chain-card master-row'));
assert.equal((chain.match(/class="row-top"/g) || []).length, 1); assert.equal((chain.match(/class="row-bottom"/g) || []).length, 1);
boot(); await settle(); ui = fixture.ui; await ui.loadSettingsData(); ui.renderSettingsProviders();
const html = readFileSync(new URL("../monitor/index.html", import.meta.url), "utf8"), css = readFileSync(new URL("../monitor/styles.css", import.meta.url), "utf8");
assert(!html.includes('id="settings-default-provider"'));
for (const row of $("settings-cli-table").querySelectorAll(".cli-row")) {
  assert(row.children[0].classList.contains("cli-row-mark"));
  assert(row.children[1].classList.contains("cli-identity"));
  assert(row.children[0].querySelector(".provider-mark"));
  if (row.dataset.provider !== "fake") assert(row.children[0].querySelector("svg").classList.contains("official-cli-icon"));
  assert.equal(row.querySelector('[data-cli-action="detail"]').tagName, "BUTTON");
}
assert.match(css, /\.cli-row\s*\{[^}]*grid-template-columns:36px minmax\(140px,1.1fr\) minmax\(160px,1fr\) auto 36px/);
assert(/\.session-row\.compact-session-row\s*\{[^}]*height: 42px;/.test(css));
assert(css.includes("--cli-blue: #74a7ff") && css.includes("@media (prefers-color-scheme: dark)"));
assert(!css.includes("docs/design/") && !html.includes("docs/design/"));
console.log("PASS UI v3 structure/theme: all session kinds share two-line geometry; settings marks and names occupy separate grid columns; shared SVG geometry; both themes live in product CSS");

const completedAtMs = Date.now() - 5000;
const hubMaster = { ...row, sessionId: 'stages-master', masterSessionId: 'stages-master', sessionRole: 'master', status: 'completed', completedAtMs: completedAtMs + 1000,
  collaborationTurns: [{ turnId: 'master-1', runId: 'round-1', startedAtMs: completedAtMs - 2000, completedAtMs: completedAtMs + 1000, status: 'completed' }] };
const executed = { ...row, sessionId: 'stage-task', masterSessionId: hubMaster.sessionId, rootSessionId: 'stage-task', depth: 1, runId: 'round-1', workflowStage: 'execute', createdAtMs: completedAtMs - 1000, completedAtMs, updatedAtMs: completedAtMs,
  activeTurnId: 'child-1', collaborationTurns: [{ turnId: 'child-1', provider: 'codex', runId: 'round-1', workflowStage: 'execute', status: 'completed', startedAtMs: completedAtMs - 1000, completedAtMs }] };
const roundFor = (master, child) => ui.collaborationRuns([master, child])[0];
const record = { runId: executed.runId, masterSessionId: hubMaster.sessionId, title: '构建任务', sessionIds: [executed.sessionId], status: 'done', completedAtMs, completedBy: 'delivered' };
ui.state.snapshot.runs = [record];
const completed = ui.renderHubRun(roundFor(hubMaster, executed), [hubMaster, executed], hubMaster);
assert(completed.includes('vr-end complete') && completed.includes('结果已送达主会话'));
assert.equal((completed.match(/data-flow-session=/g) || []).length, 1, 'no fabricated design/review child steps');
ui.state.snapshot.runs = [{ ...record, status: 'running', completedAtMs: null, completedBy: null }];
for (const status of ['running', 'queued', 'waiting_input']) {
  const active = { ...executed, status, collaborationTurns: [{ ...executed.collaborationTurns[0], status, completedAtMs: 0 }] };
  const markup = ui.renderHubRun(roundFor(hubMaster, active), [hubMaster, active], hubMaster);
  assert(markup.includes('vr-end future') && !markup.includes('任务收尾'));
}
const busyMaster = { ...hubMaster, status: 'running', collaborationTurns: [{ ...hubMaster.collaborationTurns[0], status: 'running', completedAtMs: 0 }] };
assert(!ui.renderHubRun(roundFor(hubMaster, executed), [hubMaster, executed], hubMaster).includes('vr-end complete'));
ui.state.snapshot.runs = [record];
assert(ui.renderHubRun(roundFor(busyMaster, executed), [busyMaster, executed], busyMaster).includes('vr-end complete'));
assert(ui.renderHubRun(ui.collaborationRuns([executed])[0], [executed]).includes('vr-end complete'));
console.log('PASS task stages: completion comes from the server even when the master is busy or external; no fabricated design/review steps');

const waitingQuestion = { ...executed, status: "waiting_input", activeTurnId: "question-ui-turn", questionInfo: { riskLevel: "normal", question: "如何继续？", options: ["保留布局", "重新设计"] },
  collaborationTurns: [{ ...executed.collaborationTurns[0], turnId: "question-ui-turn", status: "waiting_input", completedAtMs: 0 }] };
const holder = new Element("hub-board");
holder.innerHTML = ui.renderQuestionChoices(waitingQuestion);
assert(holder.innerHTML.includes("保留布局") && holder.innerHTML.includes("重新设计") && holder.innerHTML.includes("其它"));
const otherButton = holder.querySelector('[data-action="question-other"]');
await listeners.click({ target: otherButton });
assert(!holder.querySelector(".question-other-form").classList.contains("hidden"));
holder.querySelector("textarea").value = "保留布局，缩短各行的高度";
await ui.sendQuestionChoice(holder.querySelector('[data-action="question-submit-other"]'));
assert.deepEqual(JSON.parse(requests.filter((item) => item.path === "/api/reply").at(-1).body), {
  id: executed.sessionId, prompt: "保留布局，缩短各行的高度", choice: "其它", questionTurnId: "question-ui-turn",
});
assert(holder.querySelector(".question-choice-feedback").textContent.includes("已告知主会话"));
assert.equal(ui.renderQuestionChoices({ ...waitingQuestion, status: "completed" }), "");
ui.state.snapshot.sessions = [hubMaster, waitingQuestion]; ui.state.selectedId = waitingQuestion.sessionId;
ui.renderHubBoard(waitingQuestion);
assert($("hub-board").innerHTML.includes('data-action="question-other"') && $("hub-board").innerHTML.includes("如何继续？"));
console.log("PASS question UI: hub/detail share choices and Other field; free input immediately posts the selected question turn and shows receipt; terminal questions have no controls");
