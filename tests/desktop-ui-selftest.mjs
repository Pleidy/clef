#!/usr/bin/env node
/** Execute the real frontend in a small DOM harness; no browser, server or native mutation. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { CUSTOM_PROVIDER_TEMPLATES } from "../core/store-base.mjs";
import { PROVIDER_IDS, getDescriptor } from "../adapters/index.mjs";
const html = readFileSync(new URL("../monitor/index.html", import.meta.url), "utf8");
const productVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
assert.equal(html.match(/id="sidebar-version-label">([^<]+)<\/span>/)[1], `Clef v${productVersion}`);
assert.equal(html.match(/id="snav-update-badge">([^<]+)<\/span>/)[1], `v${productVersion}`);
const source = readFileSync(new URL("../monitor/app.js", import.meta.url), "utf8");
const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
for (const match of source.matchAll(/\$\("([^"]+)"\)/g)) assert(ids.has(match[1]) || match[1] === "integration-feedback", `Missing HTML element: ${match[1]}`);
class Classes {
  constructor(owner) { this.owner = owner; }
  contains(name) { return this.owner.className.split(/\s+/).includes(name); }
  add(name) { if (!this.contains(name)) this.owner.className += ` ${name}`; }
  remove(name) { this.owner.className = this.owner.className.split(/\s+/).filter((v) => v !== name).join(" "); }
  toggle(name, force) { const next = force ?? !this.contains(name); next ? this.add(name) : this.remove(name); return next; }
}
class Element {
  constructor(id = "") { this.id = id; this.className = ""; this.classList = new Classes(this); this.dataset = {}; this.value = ""; this.textContent = ""; this.listeners = {}; this.children = []; this.scrollTop = 0; this.scrollHeight = 100; this.clientHeight = 100; this.tagName = "DIV"; }
  set innerHTML(value) {
    this._html = value; this.children = [];
    if (this.tagName === "TEMPLATE") {
      if (value.includes('class="live-pane"')) {
        const holder = new Element(); parseFormHTML(holder, value); this.content = { firstElementChild: holder.children[0] }; return;
      }
      const child = new Element(); child._html = value;
      for (const m of value.matchAll(/data-([a-z-]+)="([^"]*)"/g)) child.dataset[m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = m[2];
      this.content = { firstElementChild: child };
    } else if (this.tagName === "SELECT") {
      this.options = [...value.matchAll(/<option\b([^>]*)>/g)].map((m) => ({ value: decodeHTML(m[1].match(/value="([^"]*)"/)?.[1] || ""), selected: /\bselected\b/.test(m[1]) }));
      this.value = (this.options.find((m) => m.selected) || this.options[0])?.value || "";
    } else if (this.id === "provider-filters") {
      parseFormHTML(this, value); groups.provider = this.children;
    } else if (this.id === "hub-board" || this.id === "custom-provider-templates" || value.includes("provider-zone-card")) parseFormHTML(this, value);
  }
  get innerHTML() { return this._html || ""; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  setAttribute(key, value) { this[key] = value; }
  removeAttribute(key) { delete this[key]; }
  matches(selector) { return selector.split(",").some((part) => fixtureMatches(this, part.trim())); }
  querySelectorAll(selector) { const result = []; const visit = (node) => { for (const child of node.children) { if (child.matches(selector)) result.push(child); visit(child); } }; visit(this); return result; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  appendChild(child) { this.children.push(child); child.parent = this; return child; }
  get parentNode() { return this.parent || null; }
  get parentElement() { return this.parent || null; }
  normalize() {}
  get firstElementChild() { return this.children[0] || null; }
  insertBefore(child, before) { if (child.parent) child.remove(); const i = before ? this.children.indexOf(before) : -1; this.children.splice(i < 0 ? this.children.length : i, 0, child); child.parent = this; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  replaceWith(child) { if (this.parent) { const owner = this.parent; const i = owner.children.indexOf(this); const children = child.tagName === "#FRAGMENT" ? child.children : [child]; owner.children.splice(i, 1, ...children); for (const item of children) item.parent = owner; this.parent = null; } }
  getBoundingClientRect() { return { top: 0 }; }
  scrollTo({ top }) { this.scrollTop = top; }
  scrollIntoView() { this.scrolled = true; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) || null; }
  async emit(type) {
    const event = { preventDefault() {}, stopPropagation() {}, target: this };
    for (let node = this; node; node = node.parent) await node.listeners[type]?.(event);
  }

}
function decodeHTML(value) { return value.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"); }
function fixtureMatches(node, selector) {
  if (selector.includes(" > ")) {
    const [parent, child] = selector.split(" > ");
    return fixtureMatches(node, child) && (parent === ":scope" || Boolean(node.parent && fixtureMatches(node.parent, parent)));
  }
  const tag = selector.match(/^[A-Za-z][\w-]*/)?.[0];
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  for (const m of selector.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(m[1])) return false;
  for (const m of selector.matchAll(/\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/g)) {
    const value = m[1].startsWith("data-") ? node.dataset[m[1].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] : node[m[1]];
    if (value === undefined || (m[2] !== undefined && value !== m[2])) return false;
  }
  return Boolean(tag || /[.\[]/.test(selector));
}
function parseFormHTML(root, html) {
  const stack = [root];
  for (const token of html.matchAll(/<\/?([\w-]+)\b([^>]*)>/g)) {
    const tag = token[1].toUpperCase();
    if (token[0].startsWith("</")) { if (stack.length > 1 && stack.at(-1).tagName === tag) stack.pop(); continue; }
    const node = new Element(); node.tagName = tag;
    const attrs = token[2];
    for (const m of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
      const value = decodeHTML(m[2] ?? "");
      if (m[1] === "class") node.className = value;
      else if (m[1].startsWith("data-")) node.dataset[m[1].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
      else node[m[1]] = m[2] === undefined ? true : value;
    }
    if (tag === "TEXTAREA") node.value = decodeHTML(html.slice(token.index + token[0].length).split("</textarea>")[0]);
    stack.at(-1).appendChild(node);
    if (tag === "OPTION" && (node.selected || !node.parent._hasOption)) { node.parent.value = node.value; node.parent._hasOption = true; }
    if (!["INPUT", "BR", "HR", "IMG"].includes(tag)) stack.push(node);
  }
}
const elements = new Map();
for (const m of html.matchAll(/<([\w-]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
  const el = new Element(m[3]); el.tagName = m[1].toUpperCase(); el.className = m[2].match(/class="([^"]*)"/)?.[1] || ""; elements.set(el.id, el);
}
const groups = { source: [], scope: [], status: [], provider: [] };
for (const m of html.matchAll(/<button\b[^>]*class="([^"]*)"[^>]*data-(source|scope|status|provider)="([^"]+)"[^>]*>/g)) { const el = new Element(); el.className = m[1]; el.dataset[m[2]] = m[3]; groups[m[2]].push(el); }
const workspaceButtons = [];
for (const match of html.matchAll(/<button\b[^>]*data-(?:workspace-view|hub-action)=[^>]*>[\s\S]*?<\/button>/g)) {
  const holder = new Element(); parseFormHTML(holder, match[0]);
  const button = holder.children[0];
  workspaceButtons.push(button.id && elements.has(button.id) ? Object.assign(elements.get(button.id), { dataset: button.dataset }) : button);
}
const $ = (id) => { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); };
const sourceTabs = new Element();
sourceTabs.className = "seg-tabs source-tabs";
const listeners = {};
const listenerGroups = {};
const document = {
  hidden: false,
  getElementById: $,
  querySelector: (selector) => selector === ".source-tabs" ? sourceTabs : { getAttribute: () => "fixture-token" },
  querySelectorAll: (selector) => selector.includes("source-tab") ? groups.source : selector.includes("scope-tab") ? groups.scope : selector.includes("status-tab") ? groups.status : selector.includes("filter-chip") ? groups.provider : workspaceButtons.filter((button) => button.matches(selector)),
  createElement: (tag) => { const el = new Element(); el.tagName = tag.toUpperCase(); return el; },
  addEventListener: (type, fn) => {
    (listenerGroups[type] ||= []).push(fn);
    listeners[type] = (event) => { for (const handler of listenerGroups[type]) handler(event); };
  },
};
const bridgeID = "12345678-abcd-1234-abcd-123456789012";
const nativeID = "abcdef12-abcd-1234-abcd-123456789012";
let modelRevision = 0;
let bridgeStatus = "running", bridgeCreated = false, nativeVersion = 0, integrationEnabled = true, fixtureRows = null;
let cleanupNeedsConfirm = false, paneDeferred = null;
let allInstallProviders = false, cliAuthFixture = null;
const copiedTexts = [];
let worktreeFailure = "";
const paneUnchanged = new Set();
const requests = [], calls = [];
const usage = { input: 9000, cacheRead: 7500, cacheWrite: 500, output: 1000, reasoning: 400, total: 10000 };
const baseSession = { cwd: "/private/tmp", title: "Fixture", provider: "claude", providerLabel: "Claude", masterCallerLabel: "Desktop", updatedAtMs: Date.now(), createdAtMs: Date.now(), nativeSessionId: nativeID, takeoverCommand: "safe command", currentStep: { kind: "done", label: "已完成" } };
const native = () => ({ ...baseSession, sessionId: nativeID, source: "native", readonlyNative: true, status: "completed", title: `Native ${nativeVersion}`, usage: { ...usage, mainThreadOnly: true }, turns: [{ turnId: "one", status: "completed", userMessage: "Look at image", userImages: [{ kind: "nativeClaudeImage", uuid: "image-uuid", idx: 0, mediaType: "image/png" }], steps: [], finalMessage: `Native reply [桌面端打开](clef://session/${bridgeID}) · [无效链接](clef://session/not-valid-id)` }] });
const bridge = () => ({ ...baseSession, sessionId: bridgeID, source: "bridge", status: bridgeStatus, readonlyNative: false, turns: [] });
const response = (body) => ({ ok: true, status: 200, json: async () => body });
const fetch = async (path, options = {}) => {
  requests.push({ path, ...options });
  const url = new URL(path, "http://127.0.0.1:43917");
  if (url.pathname === "/api/sessions") {
    const all = fixtureRows || [bridge(), native(), ...(bridgeCreated ? [{ ...bridge(), sessionId: "desktop-created" }] : [])];
    const source = url.searchParams.get("source");
    const sessions = all.filter((s) => source === "all" || (source === "native") === Boolean(s.readonlyNative));
    return response({ sessions, etag: String(requests.length), runningCount: bridgeStatus === "running" ? 1 : 0, waitingHighCount: 0, counts: { all: sessions.length, history: 1, active: 1 }, desktop: { running: bridgeStatus === "running" ? 1 : 0, waitingHigh: 0, sessions: [{ sessionId: bridgeID, title: "Fixture", status: bridgeStatus }] } });
  }
  if (url.pathname === "/api/session" && paneDeferred) return new Promise((resolve) => paneDeferred.set(url.searchParams.get("id"), resolve));
  if (url.pathname === "/api/session" && paneUnchanged.has(url.searchParams.get("id"))) return response({ unchanged: true });
  if (url.pathname === "/api/session") return response({ session: fixtureRows?.find((s) => s.sessionId === url.searchParams.get("id")) || (url.searchParams.get("id") === nativeID ? native() : { ...bridge(), sessionId: url.searchParams.get("id") }), etag: String(requests.length) });
  if (url.pathname === "/api/start") { bridgeCreated = true; return response({ ok: true, sessionId: "desktop-created" }); }
  if (url.pathname === "/api/dispatch-budget") {
    const row = fixtureRows.find((s) => s.sessionId === JSON.parse(options.body).sessionId);
    row.dispatchBudget.limit += 8;
    return response({ ok: true, ...row.dispatchBudget });
  }
  if (url.pathname === "/api/interrupt") return response(url.searchParams.get("confirm") === "1" ? { ok: true } : { ok: true, needsConfirm: true, message: "同时中断 2 个子会话", descendantCount: 2 });
  if (url.pathname === "/api/session/resolve-waiting") {
    const row = fixtureRows?.find((s) => s.sessionId === JSON.parse(options.body).sessionId);
    if (row) Object.assign(row, { status: "completed", questionInfo: null });
    return response({ ok: Boolean(row) });
  }
  if (url.pathname === "/api/batch/cleanup") return response(cleanupNeedsConfirm && !JSON.parse(options.body).force
    ? { ok: true, needsConfirm: true, summary: { changedFiles: ["?? unsaved.txt"], unmergedCommits: ["abc new commit"] } }
    : { ok: true, cleaned: true, branchRetained: true });
  if (["/api/session/merge-worktree", "/api/session/discard-worktree"].includes(url.pathname)) {
    const payload = JSON.parse(options.body);
    if (!payload.confirm && !payload.force) return response({ ok: true, needsConfirm: true, summary: { branch: "clef/upload-abcd1234", baseBranch: "main", commitCount: 2, unmergedCommits: ["abc feature", "def tests"], changedFiles: ["?? pending.txt"], files: ["upload.js", "pending.txt"], shortstat: "1 file changed, 2 insertions(+)" } });
    if (worktreeFailure) return response({ ok: false, error: worktreeFailure });
    const row = fixtureRows.find((session) => session.sessionId === payload.sessionId);
    if (row) Object.assign(row.isolation, { cleanedAtMs: Date.now(), ...(payload.confirm ? { mergedAtMs: Date.now() } : {}) });
    return response({ ok: true, cleaned: true, merged: payload.confirm === true });
  }
  if (url.pathname === "/api/providers" && registryFailure) return { ok: false, json: async () => { throw new SyntaxError("Unexpected token <"); } };
  if (url.pathname === "/api/cli-auth") return response({ ok: true, auth: cliAuthFixture || {} });
  if (url.pathname === "/api/providers") return response({ ok: true, allProviders: allInstallProviders ? [...PROVIDER_IDS.map((id) => getDescriptor(id)), { ...getDescriptor("codex"), id: "fake", label: "Fixture Driver" }] : undefined, defaultProvider: "codex", providers: [
    ...PROVIDER_IDS.filter((id) => !getDescriptor(id).experimental || window.__testUi?.state?.settings?.experimentalProviders).map((id) => getDescriptor(id)),
    { ...getDescriptor("codex"), id: "fake", aliases: [], label: "Fixture Driver", customProtocols: ["anthropic"], capabilities: { ...getDescriptor("codex").capabilities, master: false } },
  ], templates: CUSTOM_PROVIDER_TEMPLATES, protocols: [{ id: "anthropic", label: "Anthropic Messages 兼容" }, { id: "openai-responses", label: "OpenAI Responses 兼容" }, { id: "openai-chat", label: "OpenAI Chat Completions 兼容" }] });
  if (url.pathname === "/api/settings") {
    const settings = {
      defaultProvider: "codex",
      customProviders: [{ id: "fixture-custom", name: "Fixture Messages", protocol: "anthropic", defaultDriver: "claude", baseUrl: "https://fixture.invalid", hasApiKey: true, apiKeyMasked: "••••••••", deep: { model: "custom-plan", effort: "" }, standard: { model: "custom-build", effort: "" } }],
      providers: {
        codex: { deep: { model: "gpt-6.2-sol", effort: "xhigh" }, standard: { model: "gpt-6.1-sol", effort: "high" }, permissionMode: "auto", defaultCwd: "", allowMasterOrchestration: true },
        claude: { deep: { model: "opus", effort: "high" }, standard: { model: "sonnet", effort: "low" }, authMode: "native_env", permissionMode: "auto", defaultCwd: "", allowMasterOrchestration: true },
        antigravity: { deep: { model: "", effort: "" }, standard: { model: "", effort: "" }, permissionMode: "auto", defaultCwd: "", allowMasterOrchestration: true },
      },
    };
    const catalog = {
      codex: { label: "Codex", models: ["gpt-6.1-sol", "gpt-6.2-sol"], efforts: ["low", "medium", "high", "xhigh", "ultra", "max"], defaultModel: "gpt-6.1-sol", defaultEffort: "max" },
      claude: { label: "Claude Code", models: ["", "opus", "sonnet"], efforts: ["", "low", "medium", "high", "xhigh", "max"], defaultModel: "", defaultEffort: "" },
      antigravity: { label: "Antigravity", models: [""], efforts: ["", "low", "medium", "high", "xhigh", "max"], defaultModel: "", defaultEffort: "" },
    };
    return response({ ok: true, settings, catalog });
  }
  if (url.pathname === "/api/models" || url.pathname === "/api/models/refresh") {
    if (url.pathname.endsWith("refresh")) modelRevision++;
    return response({ ok: true, catalog: {
      codex: { models: [{ id: "gpt-6.1-sol", label: "Fixture model", efforts: ["low", "high"] }, { id: "gpt-6.2-sol", label: "Fixture plan", efforts: ["medium", "xhigh"] }, ...(modelRevision ? [{ id: "newly-refreshed", label: "New model", efforts: ["low"] }] : [])] },
      "fixture-custom": { models: [{ id: "custom-plan", efforts: [] }, { id: "custom-build", efforts: [] }] },
    } });
  }
  if (url.pathname === "/api/proxy-test") return response({ ok: true, region: "US" });
  if (url.pathname === "/api/bridge-info") return response({ port: 43917, pid: 123, codexHome: "/fixture", authHardened: true });
  if (url.pathname === "/api/integrations/toggle") { integrationEnabled = JSON.parse(options.body).enabled; return response({ ok: true }); }
  if (url.pathname === "/api/integrations") return response({ targets: Object.fromEntries(["claude", "codex", "antigravity"].map((target) => [target, { label: target, enabled: integrationEnabled, mcp: integrationEnabled, cli: { installed: true, name: target, path: "/fixture/cli", version: "1.0.0" } }])) });
  return response({ ok: true });
};
let registryFailure = false;
const window = { innerWidth: 1300, addEventListener() {}, webkit: { messageHandlers: { agentBridge: { postMessage: async (body) => { calls.push(body); return body.action === "pickDirectory" ? "/private/tmp" : body.action === "getLaunchAtLogin" ? { enabled: false } : true; } } } } };
let timer = 0;
function boot(search = "", width = 1300) {
  window.innerWidth = width;
  for (const type of Object.keys(listenerGroups)) delete listenerGroups[type];
  const context = vm.createContext({ document, window, fetch, URLSearchParams, location: { search }, navigator: { clipboard: { writeText: async (value) => { copiedTexts.push(value); } } }, CSS: { escape: (s) => s }, getComputedStyle: (node) => ({ getPropertyValue: () => node.flowDirection || "horizontal" }), setTimeout: () => ++timer, clearTimeout() {}, setInterval: () => ++timer, requestAnimationFrame: (fn) => fn(), console });
  const instrumented = source.replace(/\}\)\(\);\s*$/, "window.__testUi = { state, sessionSearch, runSessionSearch, highlightSessionSearch, moveSessionSearch, renderQuotaPanelHtml, selectSession, selectSessionGroup, autoSplitCandidates, autoSplit, addPane, pollList, pollPanes, handleHubAction, render, renderSplitWorkspace, renderHubBoard, renderHubRun, collaborationRuns, drawHubFlows, applySettingsTab, questionDetails, loadProviderRegistry, renderSettingsProviders, populateProviderChoices, populateNewChatControlsForProvider, renderNewAuthHint, renderInstallGuideHtml, loadCliAuth };})();");
  vm.runInContext(instrumented, context, { filename: "monitor/app.js" });
}
boot();
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
await settle();
assert.deepEqual(groups.source.map((el) => el.dataset.source), ["bridge", "native", "all"]);
assert(groups.source.find((el) => el.dataset.source === "bridge").classList.contains("active"));
assert($("provider-filters").innerHTML.includes('data-provider="antigravity" title="Antigravity">Agy</button>'));
assert($("provider-filters").innerHTML.includes('data-provider="fake" title="Fixture Driver">Fixture Driver</button>'));
assert(requests[0].path.includes("source=bridge"));
assert(calls.some((c) => c.action === "updateBadge"));
assert(!calls.some((c) => c.action === "notify"));
window.__agentBridgeSelect(nativeID);
await settle();
assert($("detail-composer").classList.contains("hidden"));
assert($("detail-meta").innerHTML.includes("原生 Claude"));
assert($("detail-meta").innerHTML.includes('data-action="desktop-terminal"'));
assert($("detail-stream").children[0].innerHTML.includes("/api/native-image?"));
await listeners.click({ target: groups.source.find((el) => el.dataset.source === "native"), stopPropagation() {} });
await settle();
assert(requests.some((r) => r.path.includes("source=native")));
assert(!$("list-items").innerHTML.includes('data-action="clear-history"'));
const terminal = new Element(); terminal.dataset = { action: "desktop-terminal", id: nativeID };
await listeners.click({ target: terminal, stopPropagation() {} });
await settle();
const payload = calls.find((c) => c.action === "openTerminal");
assert.deepEqual(Object.keys(payload).sort(), ["action", "sessionId"]);
assert(html.indexOf('id="log-drawer"') < html.indexOf('id="detail-usage-bar"') && html.indexOf('id="detail-usage-bar"') < html.indexOf('id="detail-composer"'));
await $("btn-bridge-info").emit("click");
await settle();
assert(!$("detail-settings").classList.contains("hidden"));
assert.equal(($("settings-integrations-body").innerHTML.match(/class="integration-row"/g) || []).length, 3);
assert.equal(($("settings-providers-body").innerHTML.match(/class="provider-zone-card/g) || []).length, 4);
await $("btn-close-settings").emit("click");
assert($("detail-settings").classList.contains("hidden"));
bridgeStatus = "completed";
await $("btn-list-refresh").emit("click");
await settle();
assert.equal(calls.filter((c) => c.action === "notify").length, 1);
nativeVersion++;
await $("btn-list-refresh").emit("click");
await settle();
assert.equal(calls.filter((c) => c.action === "notify").length, 1);
await $("btn-new-session").emit("click");
await settle();
assert(!$("detail-new-chat").classList.contains("hidden"));
assert(!$("btn-pick-directory").classList.contains("hidden"));
await $("btn-pick-directory").emit("click");
assert.equal($("new-cwd").value, "/private/tmp");
$("new-provider").value = "codex";
await $("new-provider").emit("change");
$("new-permission").value = "read-only";
await $("new-permission").emit("change");
assert.equal($("new-as-master").checked, false);
$("new-prompt").value = "Fixture only";
await $("new-session-form").emit("submit");
await settle();
const start = requests.find((r) => r.path === "/api/start");
assert.deepEqual(Object.keys(JSON.parse(start.body)).sort(), ["asMaster", "customProviderId", "cwd", "effort", "model", "modelTier", "permissionMode", "prompt", "provider", "title"]);
assert.equal(JSON.parse(start.body).permissionMode, "read-only");
assert.equal(JSON.parse(start.body).asMaster, false);
assert.equal(start.headers["X-Bridge-Token"], "fixture-token");
assert($("detail-new-chat").classList.contains("hidden"));
assert(groups.source.find((el) => el.dataset.source === "bridge").classList.contains("active"));
assert(requests.filter((r) => r.path.startsWith("/api/sessions?")).at(-1).path.includes("source=bridge"));
console.log("PASS UI DOM: default/new-session bridge; full-pane new chat & settings; bottom usage bar; native source/images/composer; integration rows; bridge-only notifications; directory picker; sessionId-only terminal; token-protected start whitelist");

const fixtureTime = Date.now();
const session = (id, patch = {}) => ({ ...baseSession, sessionId: id, source: "bridge", readonlyNative: false, status: "completed", title: id, turns: [], ...patch });
const step = (n, patch = {}) => session(`chain-${n}`, { masterSessionId: "master-chain", masterCallerLabel: "Antigravity", masterTitle: n === 3 ? "Latest <master> title" : "Old master title", createdAtMs: fixtureTime - 100_000 + n * 1000, updatedAtMs: fixtureTime - 50_000 + n * 1000, lastDurationMs: n * 53_000, usage, ...patch });
fixtureRows = [
  session("standalone", { updatedAtMs: fixtureTime + 10_000 }),
  step(3, { provider: "antigravity", providerLabel: "Antigravity", usage: null, rawUsage: { unknown: 1e9 } }),
  step(1, { provider: "codex", providerLabel: "Codex", legacy: true, title: "unique child match" }),
  step(2, { status: "running", turnStartedAtMs: fixtureTime - 1000 }),
  session("history-2", { masterSessionId: "history", createdAtMs: fixtureTime - 5000, usage: { total: 321, estimatedOnly: true } }),
  session("history-1", { masterSessionId: "history", createdAtMs: fixtureTime - 6000, usage }),
  session("normal-wait", { status: "waiting_input", questionInfo: { riskLevel: "normal", question: "confirm" } }),
  session("one-master", { masterSessionId: "singleton" }),
  session("estimated", { usage: { total: 128_000, estimatedOnly: true } }),
  session("zero", { usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 } }),
  { ...native(), masterSessionId: "master-chain" },
  { ...native(), sessionId: "native-2", masterSessionId: "master-chain" },
];
boot("?source=all");
await settle();
let listHTML = $("list-items").innerHTML;
assert.equal((listHTML.match(/class="chain-card/g) || []).length, 2);
assert(listHTML.includes("Latest &lt;master&gt; title"));
assert(listHTML.includes("3 步"));
assert(listHTML.includes("进行中 / 待确认（2）") && listHTML.includes("历史会话（7）"), "section counts describe visible cards, including mixed standalone/native rows");
assert(!listHTML.includes("chain-steps"));
assert.equal(window.__testUi.state.viewMode, "hub");
assert(!$("hub-board").classList.contains("hidden"));
assert($("hub-board").innerHTML.includes("hub-flow-diagram"));
assert(listHTML.includes('title="总计 20,000'));
assert(listHTML.includes('title="总计约 10,321'));
assert(listHTML.indexOf('data-master-id="master-chain"') < listHTML.indexOf('data-id="normal-wait"'));
assert(!listHTML.includes('data-action="select" data-id="chain-1"'));
assert(!listHTML.includes('data-action="delete-session" data-id="chain-2"'));
assert($("hub-board").innerHTML.includes('data-action="delete-session" data-id="chain-1"'));
const chainBar = $("detail-chain-bar");
const chainButton = new Element(); chainButton.dataset = { action: "select", id: "chain-1" };
await listeners.click({ target: chainButton, stopPropagation() {} });
await settle();
assert(chainBar.innerHTML.includes('data-id="chain-1" aria-current="step"'));

const usageBar = $("detail-usage-bar");
const textOnly = (html) => html.replace(/<[^>]*>/g, "");
assert(!usageBar.classList.contains("hidden"));
assert(textOnly(usageBar.innerHTML).includes("输入 9K (90.0%)"));
assert(textOnly(usageBar.innerHTML).includes("新输入 1K"));
assert(textOnly(usageBar.innerHTML).includes("缓存命中 83.3%"));
assert(textOnly(usageBar.innerHTML).includes("缓存写 500"));
assert(textOnly(usageBar.innerHTML).includes("输出 1K (10.0%) · 思考 400"));
assert.deepEqual([...usageBar.innerHTML.matchAll(/style="width:([\d.]+)%"/g)].map((m) => Number(m[1])), [75, 15, 10]);
assert(usageBar.innerHTML.includes('title="缓存命中 7,500 Token"'));
assert(usageBar.innerHTML.includes('title="新输入 1,000 · 缓存写 500 Token"'));

for (const query of ["unique child match", "latest <master> title", "OLD MASTER TITLE"]) {
  $("input-search").value = query;
  await $("input-search").emit("input");
  assert($("list-items").innerHTML.includes('data-master-id="master-chain"'));
  assert(!$("list-items").innerHTML.includes('class="chain-steps"'));
  assert(!$("list-items").innerHTML.includes('data-id="standalone"'));
}
$("input-search").value = "";
await $("input-search").emit("input");
fixtureRows.push(session("high-wait", { status: "waiting_input", questionInfo: { riskLevel: "high", question: "risk" } }));
await $("btn-list-refresh").emit("click");
await settle();
assert($("list-items").innerHTML.indexOf('data-id="high-wait"') < $("list-items").innerHTML.indexOf('data-master-id="master-chain"'));
await $("btn-clear-history-settings").emit("click");
await $("btn-clear-history-settings").emit("click");
await settle();
assert(chainBar.innerHTML.includes('data-id="chain-1" aria-current="step"'));
// Selecting the aggregate routes a chain to the hub; search keeps one aggregate row.
const selectChainHead = new Element(); selectChainHead.dataset = { action: "select-chain", masterId: "master-chain", latestId: "chain-3" };
await listeners.click({ target: selectChainHead, stopPropagation() {} }); await settle();
assert.equal(window.__testUi.state.viewMode, "hub");
assert(!$("hub-board").classList.contains("hidden"));
$("input-search").value = "unique child match"; await $("input-search").emit("input");
assert($("list-items").innerHTML.includes('data-master-id="master-chain"'));
assert(!$("list-items").innerHTML.includes('class="chain-steps"'));
$("input-search").value = ""; await $("input-search").emit("input");
for (const id of [nativeID, "estimated", "chain-3", "one-master", "zero"]) {
  window.__agentBridgeSelect(id);
  await settle();
  if (id === nativeID) {
    assert(textOnly(usageBar.innerHTML).includes("仅主线程"));
    assert(chainBar.classList.contains("hidden"));
  } else if (id === "estimated") {
    assert(textOnly(usageBar.innerHTML).includes("总计 约 128K"));
    assert(!usageBar.innerHTML.includes("usage-ratio") && !usageBar.innerHTML.includes("新输入"));
  } else if (id === "chain-3") {
    assert(usageBar.classList.contains("hidden"));
  } else if (id === "one-master") {
    assert(chainBar.classList.contains("hidden") && usageBar.classList.contains("hidden"));
  } else {
    assert(!/NaN|Infinity/.test(usageBar.innerHTML));
    assert(!textOnly(usageBar.innerHTML).includes("缓存写") && !textOnly(usageBar.innerHTML).includes("思考"));
  }
}
console.log("PASS chain/usage UI: bridge/legacy grouping and native/singleton exclusion; chain ordering/search/active partitions/selection; running delete hidden; sibling navigation; merged token summaries; exact ratios/tooltips; estimated/raw-only/zero/main-thread modes");

const allFixtureRows = fixtureRows;
fixtureRows = [step(1), step(3)];
boot();
await settle();
assert.equal(window.__testUi.state.selectedId, "chain-3");
assert.equal(window.__testUi.state.viewMode, "hub");
fixtureRows = allFixtureRows;
for (const [query, expected] of [["", "bridge"], ["?source=invalid", "bridge"], ["?source=native", "native"], ["?source=all", "all"], ["?source=bridge", "bridge"]]) {
  const from = requests.length;
  boot(query);
  await settle();
  assert(groups.source.find((el) => el.dataset.source === expected).classList.contains("active"));
  assert(requests.slice(from).find((r) => r.path.startsWith("/api/sessions?")).path.includes(`source=${expected}`));
}
boot("?masterSessionId=master-chain");
await settle();
assert(sourceTabs.classList.contains("hidden"));
assert(!$("scope-row").classList.contains("hidden"));
await listeners.click({ target: groups.scope.find((el) => el.dataset.scope === "all"), stopPropagation() {} });
await settle();
assert(!sourceTabs.classList.contains("hidden"));
console.log("PASS source whitelist/scope UI: bridge fallback for missing/invalid URL; native/all/bridge URL accepted; source tabs hidden only in current scope");

// Exercise V3 controls and delegated settings events against the actual frontend.
boot();
await settle();
await $("btn-new-session").emit("click");
await settle();
assert.equal($("new-task-mode").value, "standard");
for (const id of ["codex", "claude", "antigravity"]) {
  $("new-provider").value = id; await $("new-provider").emit("change");
  assert($("new-driver-field").classList.contains("hidden"));
  assert($("new-driver-summary").classList.contains("hidden"));
  assert.equal($("new-driver").options.length, 0);
}
$("new-provider").value = "codex"; await $("new-provider").emit("change");
assert.equal($("new-permission").value, "auto");
assert.equal($("new-model").value, "gpt-6.1-sol");
assert.deepEqual($("new-effort").options.map((o) => o.value), ["", "low", "high"]);
assert.equal($("new-effort").value, "high");
$("new-task-mode").value = "deep";
await $("new-task-mode").emit("change");
assert.equal($("new-model").value, "gpt-6.2-sol");
assert.equal($("new-effort").value, "xhigh");
$("new-model").value = "gpt-6.1-sol";
await $("new-model").emit("change");
assert.equal($("new-effort").value, "");
assert(!$("new-effort").options.some((o) => o.value === "max"));
await $("btn-new-model-refresh").emit("click");
assert($("new-model").options.some((o) => o.value === "newly-refreshed"));
assert.equal(requests.filter((r) => r.path === "/api/models/refresh").at(-1).headers["X-Bridge-Token"], "fixture-token");
$("new-permission").value = "turbo";
await $("new-permission").emit("change");
assert($("new-permission-warning").classList.contains("permission-danger"));
assert($("new-permission-warning").textContent.includes("绕过审批与沙箱"));
$("new-provider").value = "antigravity";
await $("new-provider").emit("change");
assert($("new-permission-warning").textContent.includes("自动回落 accept-edits"));
$("new-provider").value = "custom:fixture-custom";
await $("new-provider").emit("change");
assert.equal($("new-model").value, "custom-plan");
assert.deepEqual($("new-driver").options.map((option) => option.value), ["claude", "fake"]);
assert(!$("new-driver-field").classList.contains("hidden"));
assert($("new-driver-summary").classList.contains("hidden"));
const fakeInfo = window.__testUi.state.providers.find((provider) => provider.id === "fake");
fakeInfo.customProtocols = [];
await $("new-provider").emit("change");
assert($("new-driver-field").classList.contains("hidden"));
assert(!$("new-driver-summary").classList.contains("hidden"));
assert.equal($("new-driver-summary").textContent, "执行端：Claude Code");
fakeInfo.customProtocols = ["anthropic"];
await $("new-provider").emit("change");
assert.equal($("new-driver").value, "claude");
window.__testUi.state.settings.customProviders[0].defaultDriver = "fake";
$("new-provider").value = "codex"; await $("new-provider").emit("change");
$("new-provider").value = "custom:fixture-custom"; await $("new-provider").emit("change");
assert.equal($("new-driver").value, "fake", "defaultDriver wins over the first compatible driver");
window.__testUi.state.settings.customProviders[0].defaultDriver = "claude";
$("new-driver").value = "claude"; await $("new-driver").emit("change");
$("new-driver").value = "fake"; await $("new-driver").emit("change");
assert($("new-as-master").disabled && !$("new-as-master").checked);
$("new-driver").value = "claude"; await $("new-driver").emit("change");
assert.equal($("new-effort").value, "");
await $("btn-new-model-refresh").emit("click");
assert.equal(JSON.parse(requests.filter((r) => r.path === "/api/models/refresh").at(-1).body).customProviderId, "fixture-custom");
$("new-cwd").value = "/private/tmp";
$("new-prompt").value = "custom fixture";
await $("new-session-form").emit("submit");
await settle();
const customStart = JSON.parse(requests.filter((r) => r.path === "/api/start").at(-1).body);
assert.equal(customStart.provider, "claude"); assert.equal(customStart.customProviderId, "fixture-custom");
assert.equal(customStart.modelTier, "deep"); assert.equal(customStart.permissionMode, "auto");
assert(!Object.hasOwn(customStart, "apiKey"));

await $("btn-bridge-info").emit("click");
await settle();
const cards = $("settings-providers-body").querySelectorAll(".provider-zone-card");
assert.equal(cards.length, 4);
assert(cards.some((card) => card.dataset.zone === "fake"));
assert($("settings-nav-builtin").innerHTML.includes("Fixture Driver"));
assert.deepEqual($("settings-default-provider").options.map((option) => option.value), ["codex", "claude", "antigravity", "fake"]);
for (const card of cards) {
  assert.equal(card.querySelectorAll(".model-preset").length, 2);
  for (const preset of card.querySelectorAll(".model-preset")) {
    assert(preset.querySelector("[data-model-select]"));
    assert(preset.querySelector('[data-action="refresh-zone-models"]'));
    assert(preset.querySelector("[data-model-custom]"));
  }
}
const codexCard = cards.find((card) => card.dataset.zone === "codex");
const codexPlan = codexCard.querySelector('[data-mode="deep"]');
codexPlan.querySelector("[data-model-select]").value = "gpt-6.1-sol";
await codexPlan.querySelector("[data-model-select]").emit("change");
assert.deepEqual(codexPlan.querySelector("[data-effort-select]").options.map((o) => o.value), ["", "low", "high"]);
codexPlan.querySelector("[data-model-select]").value = "__custom__";
await codexPlan.querySelector("[data-model-select]").emit("change");
assert(!codexPlan.querySelector("[data-model-custom]").classList.contains("hidden"));
codexPlan.querySelector("[data-model-custom]").value = "manual-codex";
await codexPlan.querySelector('[data-action="refresh-zone-models"]').emit("click");
assert.equal(codexPlan.querySelector("[data-model-custom]").value, "manual-codex");
codexCard.querySelector('[data-zone-field="permissionMode"]').value = "turbo";
await codexCard.querySelector('[data-zone-field="permissionMode"]').emit("change");
assert(codexCard.querySelector("[data-permission-notice]").classList.contains("permission-danger"));
const claudeCard = cards.find((card) => card.dataset.zone === "claude");
claudeCard.querySelector('[data-proxy-field="enabled"]').checked = true;
claudeCard.querySelector('[data-proxy-field="allowedRegions"]').value = "us, jp";
await claudeCard.querySelector('[data-action="proxy-test"]').emit("click");
const proxyRequest = requests.filter((r) => r.path === "/api/proxy-test").at(-1);
assert.deepEqual(JSON.parse(proxyRequest.body).proxyGuard.allowedRegions, ["US", "JP"]);
assert.equal(proxyRequest.headers["X-Bridge-Token"], "fixture-token");
assert(claudeCard.querySelector("[data-proxy-result]").textContent.includes("US"));
const customCard = $("settings-custom-providers-body").querySelector(".custom-provider-card");
assert.equal(customCard.querySelector('[data-custom-field="apiKey"]').value, "");
assert(customCard.querySelector('[data-custom-field="apiKey"]').placeholder.includes("留空保留"));
assert(customCard.querySelector(".zone-advanced") && !customCard.querySelector(".zone-advanced").open);
assert(customCard.querySelector('[data-custom-field="protocol"]').children.length === 3);
await $("btn-add-custom-provider").emit("click");
assert($("custom-provider-picker").open);
assert.equal($("settings-custom-providers-body").querySelectorAll(".custom-provider-card").length, 1, "opening the picker does not create a draft");
await $("custom-provider-templates").querySelector('[data-custom-template=""]').emit("click");
assert(!$("custom-provider-picker").open);
const added = $("settings-custom-providers-body").querySelectorAll(".custom-provider-card").at(-1);
assert.notEqual(added, customCard);
added.querySelector('[data-custom-field="name"]').value = "New responses";
added.querySelector('[data-custom-field="protocol"]').value = "openai-responses";
await added.querySelector('[data-custom-field="protocol"]').emit("change");
assert.equal(added.querySelector('[data-custom-field="defaultDriver"]').value, "codex");
added.querySelector('[data-custom-field="baseUrl"]').value = "https://new.invalid/v1";
added.querySelector('[data-custom-field="apiKey"]').value = "sk-only-in-settings-payload";
added.querySelector('[data-mode="standard"]').querySelector("[data-model-select]").value = "__custom__";
added.querySelector('[data-mode="standard"]').querySelector("[data-model-custom]").value = "new-custom";
customCard.querySelector('[data-custom-field="defaultDriver"]').value = "fake";
await customCard.querySelector('[data-custom-field="defaultDriver"]').emit("change");
await $("btn-save-settings").emit("click");
const savedRequest = requests.filter((r) => r.path === "/api/settings" && r.method === "POST").at(-1);
const saved = JSON.parse(savedRequest.body);
assert.equal(saved.providers.codex.deep.model, "manual-codex");
assert.equal(saved.providers.codex.permissionMode, "turbo");
assert.equal(saved.providers.claude.authMode, "native_env");
assert.deepEqual(saved.providers.claude.proxyGuard.allowedRegions, ["US", "JP"]);
assert.equal(saved.customProviders[0].apiKey, ""); assert.equal(saved.customProviders[0].id, "fixture-custom");
assert.equal(saved.customProviders[1].standard.model, "new-custom");
assert.equal(saved.customProviders[0].defaultDriver, "fake");
assert.equal(saved.customProviders[1].defaultDriver, "codex");
await $("btn-add-custom-provider").emit("click");
await $("custom-provider-templates").querySelector('[data-custom-template="deepseek"]').emit("click");
assert(!html.includes('id="custom-provider-template"'), "the navigation has no template select");
const deepseek = $("settings-custom-providers-body").querySelectorAll(".custom-provider-card").at(-1);
assert.equal(deepseek.querySelector('[data-custom-field="name"]').value, "DeepSeek");
assert.equal(deepseek.querySelector('[data-custom-field="protocol"]').value, "anthropic");
assert.equal(deepseek.querySelector('[data-custom-field="baseUrl"]').value, "https://api.deepseek.com/anthropic");
assert.equal(deepseek.querySelector('[data-custom-field="defaultDriver"]').value, "claude");
assert.equal(deepseek.querySelector('[data-custom-field="apiKey"]').value, "");
assert.equal(deepseek.querySelector('[data-mode="deep"]').querySelector('[data-model-select]').value, "deepseek-v4-pro");
assert.equal(deepseek.querySelector('[data-mode="standard"]').querySelector('[data-model-select]').value, "deepseek-flash");
await $("btn-save-settings").emit("click");
const templateSaved = JSON.parse(requests.filter((request) => request.path === "/api/settings" && request.method === "POST").at(-1).body).customProviders.find((provider) => provider.name === "DeepSeek");
assert.deepEqual(templateSaved.models, ["deepseek-v4-pro", "deepseek-flash"]);
assert.equal(templateSaved.apiKey, "");
await window.__agentBridgeNewSession();
window.__testUi.state.settings.customProviders.push({ id: "chat", name: "Chat", protocol: "openai-chat", defaultDriver: "", deep: { model: "chat-model", effort: "" }, standard: { model: "chat-model", effort: "" } });
$("new-provider").value = "custom:chat"; await $("new-provider").emit("change");
assert($("new-driver").disabled); assert.equal($("new-driver").value, "");
assert($("new-driver-field").classList.contains("hidden"));
assert.equal($("new-driver-summary").textContent, "暂无兼容执行端");
const beforeChatStart = requests.filter((request) => request.path === "/api/start").length;
$("new-prompt").value = "chat fixture"; await $("new-session-form").emit("submit");
assert.equal(requests.filter((request) => request.path === "/api/start").length, beforeChatStart);
assert($("new-session-error").textContent.includes("暂无兼容执行端"));
console.log("PASS provider UI: descriptor-only fourth driver; independent compatible driver choices; three protocols/defaultDriver; DeepSeek template/key/models; chat availability hint");
assert(!JSON.stringify(saved).includes("hasApiKey"));
assert(!$("settings-custom-providers-body").innerHTML.includes("sk-only-in-settings-payload"));
window.__agentBridgeSelect(nativeID);
await settle();
const deepHTML = $("detail-stream").children.map((c) => c.innerHTML).join("");
assert(deepHTML.includes(`data-action="select" data-id="${bridgeID}"`));
assert(!deepHTML.includes('data-action="select" data-id="not-valid-id"'));
assert(!html.includes("select-caller") && !source.includes("select-caller") && !source.includes("state.caller"));
assert(requests.filter((r) => r.path.startsWith("/api/sessions?")).every((r) => !new URL(r.path, "http://fixture").searchParams.has("caller")));
assert(html.includes('M3 5h18M3 12h18M3 19h18'));
console.log("PASS V3 UI: Sliders icon; Plan/Build presets; real Codex effort linkage; authenticated refresh with manual fallback; all permissions/Turbo warning/Agy fallback; saved custom IDs and key blank preservation; folded advanced settings; proxy test; split settings payload; deep-link select buttons; no caller controls/queries");

// 4-fix regression suite: bottom alert + instant quick-reply, auto-follow chain latest, Chinese permission labels (zero raw plan/bypassPermissions)
assert(
  html.indexOf('id="detail-usage-bar"') < html.indexOf('id="detail-alert"') &&
  html.indexOf('id="detail-alert"') < html.indexOf('id="detail-composer"'),
  "detail-alert must sit inside bottom dock between detail-usage-bar and detail-composer"
);
const fBase = Date.now() - 10_000;
fixtureRows = [
  session("follow-1", {
    masterSessionId: "master-follow",
    provider: "claude",
    providerLabel: "Claude",
    status: "completed",
    sandbox: "plan",
    readOnly: true,
    permissionMode: "read-only",
    createdAtMs: fBase,
    updatedAtMs: fBase + 500,
    usage,
  }),
  session("turbo-1", {
    provider: "antigravity",
    providerLabel: "Antigravity",
    status: "completed",
    sandbox: "bypassPermissions",
    permissionMode: "turbo",
    createdAtMs: fBase - 2000,
    updatedAtMs: fBase - 1500,
  }),
  session("agy-auto", {
    provider: "antigravity",
    providerLabel: "Antigravity",
    status: "completed",
    sandbox: "accept-edits+sandbox",
    permissionMode: "auto",
    createdAtMs: fBase - 3000,
    updatedAtMs: fBase - 2500,
  }),
  session("denied-wait", {
    provider: "antigravity",
    providerLabel: "Antigravity",
    status: "waiting_input",
    sandbox: "plan",
    readOnly: true,
    permissionMode: "read-only",
    deniedCount: 2,
    questionInfo: { riskLevel: "high", question: "子会话有操作被权限模式拒绝：Bash", impact: "被拒绝的操作：Bash" },
    createdAtMs: fBase - 4000,
    updatedAtMs: fBase - 3500,
    usage,
  }),
];
boot("?sessionId=follow-1");
await settle();
assert.equal(requests.filter((r) => r.path.startsWith("/api/session?")).at(-1).path.includes("id=follow-1"), true);
// Permission badges: read-only (zero raw 'plan'), turbo (zero raw 'bypassPermissions'), agy auto -> 允许编辑
assert($("detail-meta").innerHTML.includes("只读权限") && !$("detail-meta").innerHTML.includes(">plan<"));
assert($("composer-hint").innerHTML.includes("只读权限") && !$("composer-hint").innerHTML.includes("plan"));
// Spawn newer active session in same chain -> auto-follows from completed follow-1 to follow-2
fixtureRows.push(session("follow-2", {
  masterSessionId: "master-follow",
  provider: "claude",
  providerLabel: "Claude",
  status: "running",
  createdAtMs: fBase + 2000,
  updatedAtMs: fBase + 2000,
}));
await $("btn-list-refresh").emit("click");
await settle();
assert.equal(requests.filter((r) => r.path.startsWith("/api/session?")).at(-1).path.includes("id=follow-2"), true);
// User clicks back to older step follow-1 -> spawning follow-3 must NOT steal focus
const backOld = new Element(); backOld.dataset = { action: "select", id: "follow-1" };
await listeners.click({ target: backOld, stopPropagation() {} });
await settle();
fixtureRows.find((s) => s.sessionId === "follow-2").status = "completed";
fixtureRows.push(session("follow-3", {
  masterSessionId: "master-follow",
  provider: "claude",
  providerLabel: "Claude",
  status: "running",
  createdAtMs: fBase + 4000,
  updatedAtMs: fBase + 4000,
}));
await $("btn-list-refresh").emit("click");
await settle();
assert.equal(requests.filter((r) => r.path.startsWith("/api/session?")).at(-1).path.includes("id=follow-1"), true);
// Composer draft blocks auto-follow even on latest step
const pickLatest = new Element(); pickLatest.dataset = { action: "select", id: "follow-3" };
await listeners.click({ target: pickLatest, stopPropagation() {} });
await settle();
fixtureRows.find((s) => s.sessionId === "follow-3").status = "completed";
$("composer-input").value = "unsent draft";
fixtureRows.push(session("follow-4", {
  masterSessionId: "master-follow",
  provider: "claude",
  providerLabel: "Claude",
  status: "running",
  createdAtMs: fBase + 6000,
  updatedAtMs: fBase + 6000,
}));
await $("btn-list-refresh").emit("click");
await settle();
assert.equal(requests.filter((r) => r.path.startsWith("/api/session?")).at(-1).path.includes("id=follow-3"), true);
$("composer-input").value = "";
// Verify turbo & agy auto badges
window.__agentBridgeSelect("turbo-1");
await settle();
assert($("detail-meta").innerHTML.includes("完全放行") && !$("detail-meta").innerHTML.includes("bypassPermissions"));
assert($("composer-hint").innerHTML.includes("完全放行") && !$("composer-hint").innerHTML.includes("bypassPermissions"));
window.__agentBridgeSelect("agy-auto");
await settle();
assert($("detail-meta").innerHTML.includes("允许编辑") && !$("detail-meta").innerHTML.includes("accept-edits+sandbox"));
// Verify denied waiting_input alert hides usage bar, offers permission upgrade, and quick-reply POSTs immediately
window.__agentBridgeSelect("denied-wait");
await settle();
assert(!$("detail-alert").classList.contains("hidden"));
assert($("detail-usage-bar").classList.contains("hidden"));
assert($("detail-alert").innerHTML.includes("切换为自动权限并继续"));
assert($("detail-alert").innerHTML.includes('data-permission-mode="auto"'));
const quickBtn = new Element();
quickBtn.dataset = { action: "quick-reply", reply: "已批准，切换为自动权限并继续执行", permissionMode: "auto" };
quickBtn.textContent = "切换为自动权限并继续";
await listeners.click({ target: quickBtn, stopPropagation() {} });
await settle();
const replyReq = requests.filter((r) => r.path === "/api/reply").at(-1);
assert(replyReq, "clicking quick-reply must immediately POST /api/reply");
assert.deepEqual(JSON.parse(replyReq.body), {
  id: "denied-wait",
  prompt: "已批准，切换为自动权限并继续执行",
  permissionMode: "auto",
});
assert.equal($("composer-input").value, "");
console.log("PASS UI 4-FIXES: chain auto-follow + old-step/draft guard; bottom detail-alert + instant quick-reply with permissionMode; Chinese permission badges with zero plan/bypassPermissions");

// Live streaming preview & thinking token status rendering
fixtureRows = [
  session("stream-live", {
    provider: "claude",
    providerLabel: "Claude",
    status: "running",
    turnStartedAtMs: Date.now() - 4000,
    currentStep: { kind: "thinking", label: "思考中 · 约 320 tokens", startedAtMs: Date.now() - 3000 },
    liveStream: { text: "正在逐字输出实时内容…", thinking: "", thinkingTokens: 320, activeTool: "" },
    turns: [{ turnId: "t-live", status: "running", userMessage: "stream test", steps: [{ id: "s1", kind: "toolCall", label: "读取文件: app.js", status: "completed" }] }],
  }),
];
boot("?sessionId=stream-live");
await settle();
const streamHtml = $("detail-stream").children.map((c) => c.innerHTML).join("");
assert(streamHtml.includes("正在逐字输出实时内容…"), "liveStream.text must render inside active turn");
assert(streamHtml.includes("思考中 · 约 320 tokens"), "thinkingTokens progress label must render in live status row");
assert(streamHtml.includes("读取文件: app.js"), "refined Read tool label must render");
console.log("PASS UI STREAMING: live-stream plain-text preview, thinkingTokens status row, refined tool labels");

// Bridge questions use the same readable assistant renderer in detail and panes.
const questionTag = '<agent_bridge_question risk="high">{"waitingInput":true,"riskLevel":"high","question":"选择哪种布局？","options":["横向","纵向"],"impact":"调整显示"}</agent_bridge_question>';
const visibleText = (html) => html.replace(/<[^>]*>/g, "");
const assertQuestionText = (html) => {
  const text = visibleText(html);
  assert(text.includes("选择哪种布局？") && text.includes("横向") && text.includes("纵向"));
  assert(!/agent_bridge_question|waitingInput|riskLevel|&quot;question&quot;/.test(text));
};
fixtureRows[0].liveStream.text = questionTag;
fixtureRows[0].sessionId = "question-live";
boot("?sessionId=question-live"); await settle();
assertQuestionText($("detail-stream").children.map((child) => child.innerHTML).join(""));
window.__testUi.addPane("question-live"); await settle();
assertQuestionText(window.__testUi.state.panes[0].element.querySelector(".live-pane-stream").children.map((child) => child.innerHTML).join(""));
fixtureRows = [session("question-stream", { status: "waiting_input", questionInfo: { riskLevel: "high", question: "选择哪种布局？", options: ["横向", "纵向"] }, turns: [{ turnId: "question-turn", status: "waiting_input", finalMessage: `报告正文。\n${questionTag}`, steps: [{ id: "read", kind: "toolCall", label: "读取 app.js", status: "completed" }, { id: "question", kind: "agentMessage", detail: questionTag }] }] })];
boot("?sessionId=question-stream"); await settle();
assertQuestionText($("detail-stream").children.map((child) => child.innerHTML).join(""));
window.__testUi.state.expandedTurns.add("question-stream:question-turn"); window.__testUi.render();
assertQuestionText($("detail-stream").children.map((child) => child.innerHTML).join(""));
window.__testUi.addPane("question-stream"); await settle();
assertQuestionText(window.__testUi.state.panes[0].element.querySelector(".live-pane-stream").children.map((child) => child.innerHTML).join(""));
console.log("PASS acceptance UI: compact provider labels/full titles; card counts; template picker; readable bridge questions in collapsed/expanded detail and live/completed split streams");


// Running composer and queue ownership are enforced through the real handlers.
fixtureRows = [{ ...bridge(), sessionId: "queue-ui", masterSessionId: "", status: "running", queuedMessages: [{ id: "queued-one", prompt: "queued text" }] }];
boot("?sessionId=queue-ui"); await settle();
assert(!$("detail-composer").classList.contains("hidden")); assert.equal($("composer-input").disabled, false);
assert.equal($("btn-composer-send").textContent, "排队发送"); assert($("queue-list").innerHTML.includes("queued text"));
$("composer-input").value = "send later"; await $("composer-form").emit("submit"); await settle();
assert(requests.some((r) => r.path === "/api/queue" && JSON.parse(r.body).prompt === "send later" && JSON.parse(r.body).immediate === false));
$("composer-input").value = "interrupt now";
$("composer-input").listeners.keydown({ key: "Enter", metaKey: true, preventDefault() {} }); await settle();
assert(requests.some((r) => r.path === "/api/queue" && JSON.parse(r.body).prompt === "interrupt now" && JSON.parse(r.body).immediate === true));
const remove = new Element(); remove.dataset.action = "remove-queued"; remove.dataset.queueId = "queued-one";
await listeners.click({ target: remove }); await settle();
assert(requests.some((r) => r.path === "/api/queue/remove" && JSON.parse(r.body).id === "queued-one"));
fixtureRows = [{ ...bridge(), sessionId: "external-ui", status: "running", masterSessionId: "external-master", sessionRole: "worker" }];
boot("?sessionId=external-ui"); await settle();
assert($("composer-input").disabled && $("btn-composer-send").disabled); assert($("composer-hint").innerHTML.includes("外部主会话"));
const sentCount = requests.filter((r) => r.path === "/api/queue").length;
$("composer-input").value = "must not queue";
$("composer-input").listeners.keydown({ key: "Enter", metaKey: true, preventDefault() {} }); await $("composer-form").emit("submit"); await settle();
assert.equal(requests.filter((r) => r.path === "/api/queue").length, sentCount);
fixtureRows = [{ ...bridge(), sessionId: "platform-master", status: "interrupting", sessionRole: "master", masterSessionId: "platform-master", updatedAtMs: Date.now() - 12 * 60_000 }];
boot("?sessionId=platform-master"); await settle();
assert.equal($("composer-input").disabled, false); assert.equal($("detail-status-pill").textContent, "正在中断…");
assert(!$("detail-silence").classList.contains("hidden")); assert($("detail-silence").textContent.includes("12 分钟"));
fixtureRows = [{ ...bridge(), sessionId: "failed-ui", status: "failed", stopCause: { cause: "signed_out", summary: "登录已失效", resetsAt: null }, queuedMessages: [{ id: "kept", prompt: "retained queue" }] }];
boot("?sessionId=failed-ui"); await settle();
assert($("detail-alert").innerHTML.includes("重新授权")); assert($("queue-list").innerHTML.includes("已暂停"));
const quotaHtml = window.__testUi.renderQuotaPanelHtml([{ provider: "codex", family: "Codex", window: "weekly", usedPct: 95, resetsAt: "2026-12-08T00:00:00Z", stale: true, windowReset: true }]);
assert(quotaHtml.includes('value="95"') && quotaHtml.includes("已用 95%") && quotaHtml.includes("周期已重置 · 下次对话更新") && quotaHtml.includes("重置"));
fixtureRows = [{ ...bridge(), sessionId: "cleanup-ui", status: "completed", batchInfo: { id: "cleanup-batch", doneCount: 1, totalCount: 1, tasks: [{ index: 0, sessionId: "cleanup-ui", state: "completed", worktree: "/fixture/worktree", branch: "fixture-branch", diff: { files: ["?? unsaved.txt"] } }] } }];
cleanupNeedsConfirm = true;
let confirmation = ""; window.confirm = (message) => { confirmation = message; return true; };
boot("?sessionId=cleanup-ui"); await settle();
assert($("detail-batch-card").innerHTML.includes("放弃工作树"));
const cleanupButton = new Element(); Object.assign(cleanupButton.dataset, { action: "cleanup-worktree", batchId: "cleanup-batch", taskIndex: "0" });
await listeners.click({ target: cleanupButton }); await settle();
assert(confirmation.includes("未提交变更将丢失") && confirmation.includes("未合并提交及分支将被删除"));
const cleanupRequests = requests.filter((r) => r.path === "/api/batch/cleanup");
assert.equal(cleanupRequests.length, 2); assert.equal(JSON.parse(cleanupRequests[1].body).force, true); assert.equal(cleanupButton.disabled, false);
console.log("PASS optimization UI queue/quota/status: running queue+Cmd-Enter; retract; external-master disabled; platform-master allowed; interrupting/silence; failed queue retention; signed-out advice; used-percent/stale/reset bars");

// Search expands the actual lazy renderer's turn, group and action keys.
fixtureRows = [{ ...bridge(), sessionId: "search-ui", status: "completed", turns: [{ turnId: "search-turn", status: "completed", userMessage: "search prompt", finalMessage: "final answer", steps: [
  { id: "cmd-a", kind: "commandExecution", label: "cmd", detail: "echo needle", outputPreview: "hidden NEEDLE output", status: "completed" },
  { id: "cmd-b", kind: "commandExecution", label: "cmd", detail: "pwd", status: "completed" },
] }] }];
boot("?sessionId=search-ui"); await settle();
let prevented = false;
listeners.keydown({ key: "f", metaKey: true, preventDefault() { prevented = true; }, target: new Element() });
assert(prevented && !$("session-search-bar").classList.contains("hidden"));
const stream = $("detail-stream"), queryAll = stream.querySelectorAll.bind(stream);
stream.querySelectorAll = (selector) => selector === "[data-group-key]"
  ? stream.children.flatMap((child) => [...child.innerHTML.matchAll(/data-group-key="([^"]+)"/g)].map((match) => { const button = new Element(); button.dataset.groupKey = match[1]; return button; }))
  : queryAll(selector);
$("session-search-input").value = "needle"; await $("session-search-input").emit("input");
assert(window.__testUi.state.expandedTurns.has("search-ui:search-turn"));
assert(window.__testUi.state.expandedActions.has("search-ui:search-turn:cmd-a"));
assert([...window.__testUi.state.expandedGroups].some((key) => key.startsWith("search-ui:search-turn:grp:")));
assert(stream.children.some((child) => child.innerHTML.includes("hidden NEEDLE output")));
stream.querySelectorAll = queryAll;

// A minimal real text-node tree checks highlighting/navigation independently of
// the harness's HTML serializer (which intentionally doesn't parse prose nodes).
class TextNode extends Element {
  constructor(text) { super(); this.nodeValue = text; this.tagName = "#TEXT"; this.textContent = text; }
  matches() { return false; }
}
document.createTextNode = (text) => new TextNode(text);
document.createDocumentFragment = () => { const fragment = new Element(); fragment.tagName = "#FRAGMENT"; return fragment; };
document.createTreeWalker = (root) => {
  const nodes = []; const visit = (node) => { if (node.tagName === "#TEXT") nodes.push(node); for (const child of node.children) visit(child); }; visit(root);
  let i = 0; return { nextNode: () => nodes[i++] || null };
};
stream.children = []; const prose = new Element(); prose.tagName = "P"; stream.appendChild(prose); prose.appendChild(new TextNode("needle and NEEDLE"));
window.__testUi.highlightSessionSearch();
assert.equal($("session-search-count").textContent, "1/2"); assert.equal(window.__testUi.sessionSearch.hits.length, 2);
$("session-search-input").listeners.keydown({ key: "Enter", preventDefault() {} }); assert.equal($("session-search-count").textContent, "2/2");
$("session-search-input").listeners.keydown({ key: "Enter", shiftKey: true, preventDefault() {} }); assert.equal($("session-search-count").textContent, "1/2");
assert(window.__testUi.sessionSearch.hits[0].scrolled); assert.equal(window.__testUi.state.autoFollow, false);
listeners.keydown({ key: "Escape", preventDefault() {}, target: new Element() });
assert($("session-search-bar").classList.contains("hidden")); assert.equal(stream.querySelectorAll("mark.session-search-hit").length, 0);
console.log("PASS optimization UI search: Cmd-F; folded turn/group/command output expands; case-insensitive highlights; Enter/Shift-Enter navigation; scroll and Esc cleanup");


// v3.0 board and pane orchestration with the actual frontend and deferred GET responses.
fixtureRows = [session("hub-master", { sessionRole: "master", masterSessionId: "hub-master", masterTitle: "协作验收", workflowStage: "design" }),
  session("hub-review", { masterSessionId: "hub-master", workflowStage: "review", taskIntent: "analysis", modelTier: "deep", runId: "r2", runTitle: "当前构建" }),
  ...[1, 2, 3, 4].map((n) => session(`pane-${n}`, { masterSessionId: "hub-master", runId: "r2", runTitle: "当前构建", workflowStage: "execute", roleLabel: `B${n}`, mode: "new",
    status: n === 4 ? "queued" : n === 3 ? "waiting_input" : "running", questionInfo: n === 3 ? { riskLevel: "high", question: "确认发布？" } : null,
    queueInfo: n === 4 ? { reason: "workspace", blockedBy: ["pane-1"], enqueuedAtMs: Date.now() } : null,
    turns: [{ turnId: `turn-${n}`, status: "completed", finalMessage: `output-${n}`, steps: [] }] }))];
boot("?sessionId=hub-master"); await settle();
window.__testUi.selectSessionGroup("hub-master"); await settle();
assert.equal(window.__testUi.state.viewMode, "hub");
assert($("list-items").innerHTML.includes("waiting_high"));
assert.equal(($("list-items").innerHTML.match(/class="chain-card/g) || []).length, 1);
assert($("hub-board").innerHTML.includes("当前构建") && $("hub-board").innerHTML.includes("方案审核"));
assert($("hub-board").innerHTML.includes("切 worktree 并行") && $("hub-board").innerHTML.includes("取消排队"));
assert($("hub-board").innerHTML.includes("一键分屏 (4)") && $("hub-board").innerHTML.includes("标为已处理"));
await window.__testUi.handleHubAction({ dataset: { workspaceView: "split" } });
assert.equal(window.__testUi.state.panes.length, 0);
assert.equal($("split-view-label").textContent, "分屏");
assert(!$("split-empty").classList.contains("hidden"));
assert.equal($("split-empty-title").textContent, "当前轮有 4 个会话可以分屏查看");
const ui = window.__testUi;
const master = ui.state.snapshot.sessions.find((s) => s.sessionId === "hub-master");
Object.assign(master, { provider: "codex", masterCaller: "desktop", sessionRole: "worker", status: "waiting_input", questionInfo: { riskLevel: "high", question: '{"question":"确认主会话方案？","options":["继续","修改"],"impact":"调整协作方案"}' } });
const old = session("hub-old", { masterSessionId: "hub-master", runId: "r1", runTitle: "历史审查", workflowStage: "review", createdAtMs: 1, status: "waiting_input", questionInfo: { riskLevel: "high", question: "历史问题仍需确认？" } });
const normal = session("hub-normal", { masterSessionId: "hub-master", runId: "r2", workflowStage: "execute", status: "waiting_input", questionInfo: { riskLevel: "normal", question: "普通问题交给主会话？" } });
ui.state.snapshot.sessions.push(old, normal);
ui.state.viewMode = "hub"; ui.render();
const board = $("hub-board").innerHTML;
assert($("list-items").innerHTML.includes(`style="--provider-color:${getDescriptor("codex").color}" title="Codex">Codex</span>`), "root provider wins over its desktop caller");
assert.equal($("hub-board").querySelectorAll(".hub-attention-item").length, 3, "master, current and historical questions are aggregated");
assert(board.includes("确认主会话方案？") && !board.includes('&quot;question&quot;:'));
assert(!board.slice(board.indexOf('<section class="hub-attention"'), board.indexOf('<section class="hub-current-run"')).includes("普通问题交给主会话"));
assert(board.includes("待主会话确认") && !board.includes("派发 0/") && !board.includes("hub-descendants"));
assert.equal($("hub-board").querySelectorAll(".hub-flow-group").length, 1);
assert.equal($("hub-board").querySelectorAll(".hub-flow-lines").length, 2);
const graph = $("hub-board").querySelector(".hub-flow-diagram");
graph.offsetWidth = 1000; graph.offsetHeight = 500;
graph.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500 });
const shapes = graph.children.filter((node) => node.matches(".hub-flow-stage,.hub-flow-group"));
shapes.forEach((node, index) => {
  const rect = () => ({ left: index * 240, top: node.classList.contains("hub-flow-group") ? 0 : 200, width: 210, height: node.classList.contains("hub-flow-group") ? 500 : 100 });
  node.getBoundingClientRect = rect;
  if (!node.classList.contains("hub-flow-group")) node.querySelector(".hub-flow-card").getBoundingClientRect = rect;
  else node.querySelectorAll(".hub-flow-card").forEach((card, n) => { card.getBoundingClientRect = () => ({ left: index * 240 + 17, top: n * 90 + 30, width: 176, height: 80 }); });
});
ui.drawHubFlows();
const connectors = graph.querySelector(".hub-flow-lines").innerHTML;
assert(connectors.includes('marker-end="url(#hub-arrow-0)"') && !connectors.includes("NaN"));
assert((connectors.match(/<path /g) || []).length >= 14, "stage connections plus fork/join rails and task branches");
graph.flowDirection = "vertical"; ui.drawHubFlows();
assert.notEqual(graph.querySelector(".hub-flow-lines").innerHTML, connectors, "narrow layouts redraw vertical arrows");

assert(board.includes('data-hub-action="highlight" data-id="pane-1">等 B'));
const history = $("hub-board").querySelector(".hub-history");
assert.equal(history.querySelectorAll('[data-hub-action="auto-split"]').length, 0);
assert.equal(history.querySelectorAll(".hub-flow-group").length, 0, "single-session history is a straight flow");
assert(!board.includes("缩放"));
assert(!$("list-items").innerHTML.includes("0 排队"));
assert(!$("list-items").innerHTML.includes("group-activity"));
assert.equal(ui.questionDetails(master).options.join("/"), "继续/修改");
const subtreeRoot = ui.state.snapshot.sessions.find((s) => s.sessionId === "pane-1");
const peerRoot = ui.state.snapshot.sessions.find((s) => s.sessionId === "pane-2");
Object.assign(subtreeRoot, { rootSessionId: "pane-1", parentSessionId: "hub-master", depth: 1, dispatchBudget: { used: 5, limit: 16 } });
Object.assign(peerRoot, { rootSessionId: "pane-2", parentSessionId: "hub-master", depth: 1, dispatchBudget: { used: 1, limit: 9 } });
const child = session("nested-child", { masterSessionId: "hub-master", rootSessionId: "pane-1", parentSessionId: "pane-1", depth: 2, status: "running" });
ui.state.snapshot.sessions.push(child); ui.render();
assert($("hub-board").innerHTML.includes("派发 5/16") && $("hub-board").innerHTML.includes("hub-descendants"));
assert($("hub-board").innerHTML.includes("派发 1/9"));
assert(!$("hub-board").querySelector(".hub-summary").querySelector(".hub-node-budget"));
assert($("hub-board").querySelector('[data-flow-session="pane-1"]').querySelector(".hub-node-budget"));
assert.equal(($("list-items").innerHTML.match(/class="chain-card/g) || []).length, 1, "different subtree roots retain their master group");
subtreeRoot.dispatchBudget.limit = 5; ui.render();
assert($("hub-board").innerHTML.includes("追加 8 个额度"));
const stopButton = { dataset: { hubAction: "stop", id: "pane-1" } };
await ui.handleHubAction(stopButton);
assert.equal(stopButton.dataset.confirm, "1"); assert.equal(stopButton.textContent, "同时中断 2 个子会话");
await ui.handleHubAction(stopButton);
assert(requests.some((r) => r.path.includes("/api/interrupt?id=pane-1&confirm=1")));
await ui.handleHubAction({ dataset: { hubAction: "add-budget", id: subtreeRoot.sessionId } });
assert.equal(subtreeRoot.dispatchBudget.limit, 13);
assert.equal(peerRoot.dispatchBudget.limit, 9);
ui.state.snapshot.sessions = ui.state.snapshot.sessions.filter((s) => ![old.sessionId, normal.sessionId, child.sessionId].includes(s.sessionId));
master.provider = "claude"; delete master.masterCaller; master.sessionRole = "master"; master.status = "completed"; master.questionInfo = null;
delete subtreeRoot.dispatchBudget; delete peerRoot.dispatchBudget;
ui.applySettingsTab("general");
assert.equal(ui.state.settingsTab, "general");
assert(!$("settings-pane-general").classList.contains("hidden") && $("settings-pane-providers").classList.contains("hidden") && !$("settings-footer").classList.contains("hidden"));
const general = html.match(/<section id="settings-pane-general"[\s\S]*?<\/section>/)[0];
assert(general.includes('id="settings-conflict-policy"') && general.includes('id="settings-default-provider"'));
for (const id of ["settings-dispatch-allow", "settings-dispatch-budget", "settings-dispatch-depth"]) assert(general.includes(`id="${id}"`));
assert.equal($("settings-dispatch-allow").checked, true);
assert.equal(Number($("settings-dispatch-budget").value), 16);
assert.equal(Number($("settings-dispatch-depth").value), 3);
assert.equal((html.match(/id="settings-conflict-policy"/g) || []).length, 1);
console.log("PASS stage 2 UI: external master; tagged question presentation across all rounds; normal questions remain amber; parallel/straight graphs; optional lineage/budget; history has no split trigger; general contains conflict policy/default driver; compact sidebar");
window.__testUi.autoSplit(); await settle();
assert.equal($("split-view-label").textContent, "分屏 · 4");
assert($("split-empty").classList.contains("hidden"));
const panes = window.__testUi.state.panes;
assert.equal(panes.length, 4); assert.equal(window.__testUi.state.viewMode, "split");
assert.equal($("split-grid").children.length, 4);
assert.equal(window.__testUi.state.splitLayout, "horizontal"); assert.equal($("split-grid").dataset.layout, "horizontal"); assert.equal($("split-grid").dataset.count, "4");
assert(panes.every((pane) => !pane.element.querySelector(".live-pane-badges") && !pane.element.querySelector(".live-pane-foot")));
assert(!html.includes("split-chain-context") && !html.includes("split-footer") && !source.includes("split-sync-label"));
assert(panes.every((pane) => ["etag", "inFlight", "seq", "autoFollow", "session"].every((key) => Object.hasOwn(pane, key))));
const untouched = panes[1], node = untouched.element, body = node.querySelector(".live-pane-scroll");
body.scrollTop = 13; untouched.autoFollow = false;
const previousEtag = untouched.etag, previousStream = node.querySelector(".live-pane-stream").children[0];
paneUnchanged.add(untouched.sessionId);
await window.__testUi.pollPanes();
assert.equal(untouched.etag, previousEtag); assert.equal(untouched.element, node); assert.equal(body.scrollTop, 13);
assert.equal(node.querySelector(".live-pane-stream").children[0], previousStream);
paneUnchanged.clear();
paneDeferred = new Map();
const polling = window.__testUi.pollPanes();
await settle(); assert.equal(paneDeferred.size, 4, "four requests are in flight concurrently");
const requestCount = requests.length;
await window.__testUi.pollPanes(); assert.equal(requests.length, requestCount, "per-pane inFlight suppresses duplicate requests");
const closing = panes[0], closedKey = closing.key;
await window.__testUi.handleHubAction({ dataset: { hubAction: "close-pane", pane: closedKey } });
for (const [id, resolve] of paneDeferred) resolve(response({ session: fixtureRows.find((s) => s.sessionId === id), etag: `next-${id}` }));
paneDeferred = null; await polling;
assert(!window.__testUi.state.panes.includes(closing)); assert.equal($("split-grid").children.length, 3);
const remaining = window.__testUi.state.panes[0];
await window.__testUi.handleHubAction({ dataset: { hubAction: "maximize", pane: remaining.key } });
assert.equal(window.__testUi.state.maximizedPane, remaining.key);
await window.__testUi.handleHubAction({ dataset: { hubAction: "maximize", pane: remaining.key } });
assert.equal(window.__testUi.state.maximizedPane, null);
window.__testUi.addPane("hub-review", remaining.key); await settle();
assert.equal(window.__testUi.state.panes[0].sessionId, "hub-review");
const keptPanes = [...window.__testUi.state.panes];
assert(!$("split-grid").children.includes(remaining.element), "replacing a pane removes its old DOM");
const layoutKept = keptPanes[1].element, layoutBody = layoutKept.querySelector(".live-pane-scroll"), layoutStream = layoutKept.querySelector(".live-pane-stream").firstElementChild;
layoutBody.scrollTop = 17; keptPanes[1].autoFollow = false;
for (const layout of ["single", "grid", "horizontal"]) {
  await window.__testUi.handleHubAction({ dataset: { hubAction: "layout", layout } });
  assert.equal(window.__testUi.state.panes.length, 3); assert.equal($("split-grid").children.length, 3);
  assert.equal($("split-grid").dataset.layout, layout); assert.equal($("split-grid").dataset.count, "3");
  assert(keptPanes.every((pane, index) => window.__testUi.state.panes[index] === pane && $("split-grid").children[index] === pane.element));
  assert.equal(window.__testUi.state.maximizedPane, layout === "single" ? keptPanes[0].key : null);
}
assert.equal(keptPanes[1].element, layoutKept); assert.equal(layoutBody.scrollTop, 17); assert.equal(layoutKept.querySelector(".live-pane-stream").firstElementChild, layoutStream);
const orphan = new Element(); orphan.className = "live-pane"; orphan.dataset.paneKey = "orphan"; $("split-grid").appendChild(orphan);
const unrelated = new Element(); unrelated.className = "non-pane"; $("split-grid").appendChild(unrelated);
window.__testUi.renderSplitWorkspace();
assert(!$("split-grid").children.includes(orphan)); assert($("split-grid").children.includes(unrelated), "orphan cleanup only removes live panes"); unrelated.remove();
window.__testUi.selectSession("pane-3"); await settle();
assert($("detail-alert").innerHTML.includes('data-hub-action="resolve-waiting"') && $("detail-alert").innerHTML.includes("标为已处理"));
const resolveAt = requests.length;
await window.__testUi.handleHubAction({ dataset: { hubAction: "resolve-waiting", id: "pane-3" } }); await settle();
const resolveReq = requests.slice(resolveAt).find((r) => r.path === "/api/session/resolve-waiting");
assert.deepEqual(JSON.parse(resolveReq.body), { sessionId: "pane-3" });
assert(requests.slice(resolveAt).some((r) => r.path.startsWith("/api/sessions?")) && requests.slice(resolveAt).some((r) => r.path.startsWith("/api/session?")));
assert($("detail-alert").classList.contains("hidden"));

for (const count of [2, 3]) {
  const masterSessionId = `group-${count}`;
  fixtureRows.push(session(masterSessionId, { sessionRole: "master", masterSessionId }),
    session(`${masterSessionId}-old`, { masterSessionId, runId: "old", status: "running", createdAtMs: 1 }),
    ...Array.from({ length: count }, (_, n) => session(`${masterSessionId}-${n}`, { masterSessionId, runId: "new", workflowStage: "execute", createdAtMs: 2 + n })));
  await window.__testUi.pollList(true);
  if (count === 2) window.__testUi.selectSession(masterSessionId);
  else window.__testUi.selectSessionGroup(masterSessionId);
  assert.equal(window.__testUi.state.panes.length, 0); assert.equal($("split-grid").querySelectorAll(".live-pane").length, 0, "switching master groups leaves zero orphan panes");
  window.__testUi.selectSessionGroup(masterSessionId); await settle();
  assert($("hub-board").innerHTML.includes(`一键分屏 (${count})`));
  const candidates = window.__testUi.autoSplitCandidates(); assert.equal(candidates.length, count); assert(candidates.every((s) => s.runId === "new"));
  window.__testUi.autoSplit(); await settle();
  assert.equal(window.__testUi.state.panes.length, count); assert.equal($("split-grid").children.length, count);
  assert.equal(workspaceButtons.find((b) => b.dataset.hubAction === "auto-split").textContent, `一键分屏 (${count})`);
  const preserved = [...window.__testUi.state.panes];
  window.__testUi.selectSession(`${masterSessionId}-0`); await settle();
  assert(preserved.every((pane) => window.__testUi.state.panes.includes(pane)), "same-master navigation preserves panes");
  await window.__testUi.handleHubAction({ dataset: { workspaceView: "split" } });
  window.__testUi.autoSplit(); await settle(); assert.equal($("split-grid").children.length, count);
}
const freshQuota = window.__testUi.renderQuotaPanelHtml([{ provider: "claude", family: "Claude", usedPct: 20, window: "5h", observedAtMs: Date.now() - 600_000, windowReset: false }]);
assert(freshQuota.includes("同步") && freshQuota.includes("随每次 CLI 对话自动更新") && !freshQuota.includes("is-stale"));
fixtureRows = [session("only-one", {})]; boot("?sessionId=only-one"); await settle(); window.__testUi.selectSessionGroup("only-one");
assert.equal(window.__testUi.state.viewMode, "single");
assert.equal(window.__testUi.autoSplitCandidates()[0].sessionId, "only-one", "a workspace without a collaboration wave falls back to its session");
fixtureRows = [session("standalone-worker", { rootSessionId: "standalone-worker", parentSessionId: null, depth: 1, dispatchBudget: { used: 1, limit: 16 } }),
  session("standalone-descendant", { masterSessionId: "standalone-worker", rootSessionId: "standalone-worker", parentSessionId: "standalone-worker", depth: 2 })];
boot("?sessionId=standalone-worker"); await settle(); window.__testUi.selectSessionGroup("standalone-worker");
assert($("hub-board").querySelector('[data-flow-session="standalone-worker"]'));
assert($("hub-board").innerHTML.includes("派发 1/16") && $("hub-board").innerHTML.includes("standalone-descendant"));
console.log("PASS V3 hub/split: dynamic current-wave 2/3/4 panes; manual resolution refresh; horizontal/grid/single preserve DOM/scroll; cross-master zero orphans; compact panes; four concurrent incremental GETs; per-pane/closed-response guards; replace/maximize; windowReset quota semantics");

// Stage 4: experimental provider controls and permission upgrade are registry driven.
fixtureRows = [session("denied-generic", { provider: "opencode", status: "completed", deniedActions: [{ tool_name: "bash", tool_input: { command: "curl https://fixture.invalid" }, reason: "permission denied" }] })];
boot("?sessionId=denied-generic"); await settle();
assert($("detail-denied-actions").innerHTML.includes("被拒绝的操作"));
assert($("detail-denied-actions").innerHTML.includes("以 turbo 续接"));
const turboBtn = new Element(); turboBtn.dataset = { action: "quick-reply", reply: "以 turbo 续接", permissionMode: "turbo" };
await listeners.click({ target: turboBtn, stopPropagation() {} }); await settle();
assert.equal(JSON.parse(requests.filter((r) => r.path === "/api/reply").at(-1).body).permissionMode, "turbo");
window.__testUi.state.settings.experimentalProviders = true;
await window.__testUi.loadProviderRegistry(true);
window.__testUi.renderSettingsProviders(); window.__testUi.populateProviderChoices();
assert($("settings-experimental-providers").checked);
assert($("provider-filters").innerHTML.includes("opencode") && $("provider-filters").innerHTML.includes("dsh"));
assert($("settings-providers-body").innerHTML.includes("开发者预览"));
assert($("settings-providers-body").innerHTML.includes("allowSessionLogUpload"));
assert($("new-provider-tabs").innerHTML.includes("OpenCode"));
window.__testUi.state.settings.experimentalProviders = false;
await window.__testUi.loadProviderRegistry(true); window.__testUi.populateProviderChoices();
assert(!$("new-provider-tabs").innerHTML.includes("OpenCode"));
console.log("PASS stage4 UI: registry experimental visibility on/off; dsh preview/upload switch; generic deniedAction and immediate turbo resume");

registryFailure = true;
await assert.rejects(window.__testUi.loadProviderRegistry(true), /监听服务版本与页面不一致/);
assert(!$('provider-registry-error').classList.contains('hidden'));
registryFailure = false;
await window.__testUi.loadProviderRegistry();
assert($('provider-registry-error').classList.contains('hidden'));
assert(window.__testUi.state.providers.length > 0);
console.log("PASS registry UI: non-JSON failure is visible and a subsequent request succeeds without a cached rejection");

fixtureRows = [session("worktree-master", { sessionRole: "master", masterSessionId: "worktree-master", status: "completed" }),
  session("worktree-ui", { masterSessionId: "worktree-master", status: "completed", workspaceWarning: "主工作区有 1 项未提交改动，工作树基于最新提交创建，子会话看不到这些改动；如需包含请先提交", isolation: { worktree: "/fixture/.clef/worktrees/upload-abcd1234", branch: "clef/upload-abcd1234", baseBranch: "main" } })];
boot("?sessionId=worktree-ui"); await settle();
assert($("detail-worktree").innerHTML.includes("clef/upload-abcd1234 → main"));
assert($("detail-worktree").innerHTML.includes("合并回 main") && $("detail-worktree").innerHTML.includes("放弃工作树"));
assert($("detail-worktree").innerHTML.includes("子会话看不到这些改动"));
const mergeUiButton = new Element(); mergeUiButton.dataset = { action: "merge-worktree", id: "worktree-ui" };
window.confirm = (message) => { confirmation = message; return false; };
await listeners.click({ target: mergeUiButton }); await settle();
assert(confirmation.includes("2 个未合并提交") && confirmation.includes("1 file changed") && confirmation.includes("abc feature"));
assert(!requests.some((request) => request.path === "/api/session/merge-worktree" && JSON.parse(request.body).confirm));
window.confirm = () => true;
worktreeFailure = "合并冲突，已中止合并：\nupload.js";
await listeners.click({ target: mergeUiButton }); await settle();
assert($("detail-worktree").innerHTML.includes("合并冲突，已中止合并") && $("detail-worktree").innerHTML.includes("upload.js"));
window.__testUi.selectSessionGroup("worktree-master"); await settle();
assert($("hub-board").innerHTML.includes("clef/upload-abcd1234 → main"));
assert($("hub-board").innerHTML.includes("合并回 main") && $("hub-board").innerHTML.includes("放弃工作树"));
assert($("hub-board").innerHTML.includes("合并冲突，已中止合并"));
worktreeFailure = "";
await window.__testUi.handleHubAction({ dataset: { hubAction: "merge", id: "worktree-ui" } }); await settle();
assert(fixtureRows[1].isolation.cleanedAtMs && fixtureRows[1].isolation.mergedAtMs);
assert(requests.some((request) => request.path === "/api/session/merge-worktree" && JSON.parse(request.body).confirm === true));
fixtureRows[1].isolation = { worktree: "/fixture/.clef/worktrees/upload-abcd1234", branch: "clef/upload-abcd1234", baseBranch: "main" };
window.confirm = (message) => { confirmation = message; return true; };
await window.__testUi.handleHubAction({ dataset: { hubAction: "cleanup", id: "worktree-ui" } }); await settle();
assert(confirmation.includes("未提交变更将丢失") && confirmation.includes("未合并提交及分支将被删除") && confirmation.includes("pending.txt"));
assert(requests.some((request) => request.path === "/api/session/discard-worktree" && JSON.parse(request.body).force === true));
console.log("PASS worktree UI: detail/hub show branch and base; commit/diff confirmation; cancel; visible conflict; confirmed merge/discard; loss disclosure and source dirty notice");

fixtureRows[1].isolation = { worktree: "/fixture/.clef/worktrees/upload-abcd1234", branch: "clef/upload-abcd1234", baseBranch: "main", recreatedAtMs: Date.now() + 1 };
fixtureRows[1].workspaceNotice = "已重新创建工作树";
await window.__testUi.selectSession("worktree-ui"); await settle();
assert($("detail-worktree").innerHTML.includes("已重新创建工作树"));
assert(!$("detail-worktree").innerHTML.includes("已放弃并删除工作树及分支"));

allInstallProviders = true;
cliAuthFixture = Object.fromEntries(PROVIDER_IDS.map((id) => [id, { status: "missing", installed: false, summary: `未安装 ${id}`, detail: "请安装后重新检测", requirements: [{ label: "可执行文件", ok: false }] }]));
boot(); await settle();
await window.__testUi.loadProviderRegistry(true);
window.__testUi.renderSettingsProviders();
assert.equal($("settings-providers-body").querySelectorAll(".provider-zone-card").length, 7);
for (const id of PROVIDER_IDS) {
  assert($("settings-nav-builtin").innerHTML.includes(`data-settings-tab="${id}"`));
  window.__testUi.applySettingsTab(id); await settle();
  assert.equal(window.__testUi.state.settingsTab, id);
  const guide = window.__testUi.renderInstallGuideHtml(id);
  const install = getDescriptor(id).install;
  assert(guide.includes(install.docsUrl)); assert(guide.includes("重新检测") && guide.includes("安装后如何生效"));
  assert(guide.includes("✗") && guide.includes(getDescriptor(id).binEnv));
  assert(guide.includes('data-action="copy"'));
}
assert(!$("new-provider-tabs").innerHTML.includes("dsh"), "viewing install guides does not enable experimental drivers");
window.__testUi.state.settings.experimentalProviders = true;
await window.__testUi.loadProviderRegistry(true); window.__testUi.populateProviderChoices();
for (const id of PROVIDER_IDS) {
  $("new-provider").value = id;
  for (const status of ["missing", "version-unmet", "unauthenticated", "ok"]) {
    window.__testUi.state.cliAuth[id] = { status, summary: `${id} ${status}`, detail: "安装/认证引导", version: "1.0.0", requirements: [{ label: "已检测要求", ok: status === "ok" }] };
    window.__testUi.populateNewChatControlsForProvider(id);
    assert.equal($("btn-start-session").disabled, ["missing", "version-unmet"].includes(status), `${id}/${status}`);
    if (status !== "ok") assert($("new-auth-hint").innerHTML.includes(getDescriptor(id).install.docsUrl));
  }
}
const installCopy = new Element(); installCopy.dataset = { action: "copy", text: getDescriptor("pi").install.commands[0].command };
await listeners.click({ target: installCopy, stopPropagation() {} }); await settle();
assert(copiedTexts.includes(installCopy.dataset.text));
$("new-provider").value = "codex";
window.__testUi.state.cliAuth.codex = { status: "missing", summary: "未安装 Codex" }; window.__testUi.renderNewAuthHint();
assert($("btn-start-session").disabled);
cliAuthFixture = { codex: { status: "ok", summary: "已授权", requirements: [{ label: "可执行文件", ok: true }] } };
const redetect = new Element(); redetect.dataset = { action: "refresh-cli-auth", provider: "codex" };
await listeners.click({ target: redetect }); await settle();
assert(!$("btn-start-session").disabled); assert.equal(window.__testUi.state.cliAuth.codex.status, "ok");
assert(requests.some((request) => request.path.includes("/api/cli-auth?force=1&provider=codex")));
await window.__agentBridgeNewSession(); await settle();
window.__testUi.state.cliAuth.claude = { status: "unauthenticated", summary: "原生未登录" };
$("new-provider").value = "custom:fixture-custom"; window.__testUi.populateNewChatControlsForProvider($("new-provider").value);
assert(!$("btn-start-session").disabled, "configured custom API Key does not need native login");
window.__testUi.state.cliAuth.claude.status = "missing"; window.__testUi.renderNewAuthHint();
assert($("btn-start-session").disabled, "custom credentials still require the executable");
window.__testUi.state.cliAuth.claude.status = "warn"; window.__testUi.renderNewAuthHint();
assert(!$("btn-start-session").disabled, "an unknown probe does not add a default restriction");
console.log("PASS install UI: all six settings entries open while missing; requirements/commands/copy/docs/activation; four states, start disabled only when the CLI cannot run; inline guidance; re-detection enables start; custom API Key and unknown state remain open");
