#!/usr/bin/env node
/** Execute the real frontend in a small DOM harness; no browser, server or native mutation. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const html = readFileSync(new URL("../monitor/index.html", import.meta.url), "utf8");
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
      const child = new Element(); child._html = value;
      for (const m of value.matchAll(/data-([a-z-]+)="([^"]*)"/g)) child.dataset[m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = m[2];
      this.content = { firstElementChild: child };
    } else if (this.tagName === "SELECT") {
      this.options = [...value.matchAll(/<option\b([^>]*)>/g)].map((m) => ({ value: decodeHTML(m[1].match(/value="([^"]*)"/)?.[1] || ""), selected: /\bselected\b/.test(m[1]) }));
      this.value = (this.options.find((m) => m.selected) || this.options[0])?.value || "";
    } else if (value.includes("provider-zone-card")) parseFormHTML(this, value);
  }
  get innerHTML() { return this._html || ""; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  setAttribute(key, value) { this[key] = value; }
  removeAttribute(key) { delete this[key]; }
  matches(selector) { return selector.split(",").some((part) => fixtureMatches(this, part.trim())); }
  querySelectorAll(selector) { const result = []; const visit = (node) => { for (const child of node.children) { if (child.matches(selector)) result.push(child); visit(child); } }; visit(this); return result; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  appendChild(child) { this.children.push(child); child.parent = this; return child; }
  get firstElementChild() { return this.children[0] || null; }
  insertBefore(child, before) { if (child.parent) child.remove(); const i = before ? this.children.indexOf(before) : -1; this.children.splice(i < 0 ? this.children.length : i, 0, child); child.parent = this; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  replaceWith(child) { if (this.parent) { const owner = this.parent; const i = owner.children.indexOf(this); owner.children[i] = child; child.parent = owner; this.parent = null; } }
  getBoundingClientRect() { return { top: 0 }; }
  scrollTo({ top }) { this.scrollTop = top; }
  scrollIntoView() {}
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
const $ = (id) => { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); };
const sourceTabs = new Element();
sourceTabs.className = "seg-tabs source-tabs";
const listeners = {};
const document = {
  hidden: false,
  getElementById: $,
  querySelector: (selector) => selector === ".source-tabs" ? sourceTabs : { getAttribute: () => "fixture-token" },
  querySelectorAll: (selector) => selector.includes("source-tab") ? groups.source : selector.includes("scope-tab") ? groups.scope : selector.includes("status-tab") ? groups.status : selector.includes("filter-chip") ? groups.provider : [],
  createElement: (tag) => { const el = new Element(); el.tagName = tag.toUpperCase(); return el; },
  addEventListener: (type, fn) => { listeners[type] = fn; },
};
const bridgeID = "12345678-abcd-1234-abcd-123456789012";
const nativeID = "abcdef12-abcd-1234-abcd-123456789012";
let modelRevision = 0;
let bridgeStatus = "running", bridgeCreated = false, nativeVersion = 0, integrationEnabled = true, fixtureRows = null;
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
  if (url.pathname === "/api/session") return response({ session: fixtureRows?.find((s) => s.sessionId === url.searchParams.get("id")) || (url.searchParams.get("id") === nativeID ? native() : { ...bridge(), sessionId: url.searchParams.get("id") }), etag: String(requests.length) });
  if (url.pathname === "/api/start") { bridgeCreated = true; return response({ ok: true, sessionId: "desktop-created" }); }
  if (url.pathname === "/api/settings") {
    const settings = {
      defaultProvider: "codex",
      customProviders: [{ id: "fixture-custom", name: "Fixture Messages", protocol: "anthropic", baseUrl: "https://fixture.invalid", hasApiKey: true, apiKeyMasked: "••••••••", plan: { model: "custom-plan", effort: "" }, build: { model: "custom-build", effort: "" } }],
      providers: {
        codex: { plan: { model: "gpt-6.2-sol", effort: "xhigh" }, build: { model: "gpt-6.1-sol", effort: "high" }, permissionMode: "auto", defaultCwd: "", allowMasterOrchestration: true },
        claude: { plan: { model: "opus", effort: "high" }, build: { model: "sonnet", effort: "low" }, authMode: "native_env", permissionMode: "auto", defaultCwd: "", allowMasterOrchestration: true },
        antigravity: { plan: { model: "", effort: "" }, build: { model: "", effort: "" }, permissionMode: "auto", defaultCwd: "", allowMasterOrchestration: true },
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
const window = { innerWidth: 1300, addEventListener() {}, webkit: { messageHandlers: { agentBridge: { postMessage: async (body) => { calls.push(body); return body.action === "pickDirectory" ? "/private/tmp" : body.action === "getLaunchAtLogin" ? { enabled: false } : true; } } } } };
let timer = 0;
function boot(search = "", width = 1300) {
  window.innerWidth = width;
  const context = vm.createContext({ document, window, fetch, URLSearchParams, location: { search }, navigator: { clipboard: { writeText: async () => {} } }, CSS: { escape: (s) => s }, setTimeout: () => ++timer, clearTimeout() {}, setInterval: () => ++timer, requestAnimationFrame: (fn) => fn(), console });
  vm.runInContext(source, context, { filename: "monitor/app.js" });
}
boot();
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
await settle();
assert.deepEqual(groups.source.map((el) => el.dataset.source), ["bridge", "native", "all"]);
assert(groups.source.find((el) => el.dataset.source === "bridge").classList.contains("active"));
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
assert.equal(($("settings-providers-body").innerHTML.match(/class="provider-zone-card/g) || []).length, 3);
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
assert.deepEqual(Object.keys(JSON.parse(start.body)).sort(), ["asMaster", "customProviderId", "cwd", "effort", "model", "permissionMode", "prompt", "provider", "taskMode", "title"]);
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
assert(listHTML.includes("Antigravity · 3 步"));
assert(listHTML.includes('title="总计 20,000'));
assert(listHTML.includes('title="总计约 10,321'));
assert(listHTML.indexOf('data-id="chain-1"') < listHTML.indexOf('data-id="chain-2"'));
assert(listHTML.indexOf('data-id="chain-2"') < listHTML.indexOf('data-id="chain-3"'));
assert(listHTML.indexOf('data-id="chain-3"') < listHTML.indexOf("历史会话"));
assert(listHTML.indexOf('data-id="chain-1"') < listHTML.indexOf('data-id="normal-wait"'));
assert.equal(requests.filter((r) => r.path.startsWith("/api/session?")).at(-1).path.includes("id=chain-2"), true);
for (let i = 1; i <= 3; i++) assert(new RegExp('class="[^\\"]*session-row[^\\"]*" role="listitem" tabindex="0" data-action="select" data-id="chain-' + i + '"').test(listHTML));
assert(!listHTML.includes('data-action="delete-session" data-id="chain-2"'));
assert(listHTML.includes('data-action="delete-session" data-id="chain-1"'));
const chainBar = $("detail-chain-bar");
assert(!chainBar.classList.contains("hidden"));
assert(chainBar.innerHTML.includes("主: Antigravity"));
assert(chainBar.innerHTML.indexOf('data-id="chain-1"') < chainBar.innerHTML.indexOf('data-id="chain-2"'));
assert(chainBar.innerHTML.includes('data-id="chain-2" aria-current="step"'));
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
  for (let i = 1; i <= 3; i++) assert($("list-items").innerHTML.includes(`data-id="chain-${i}"`));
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
// Collapse master-chain and verify clicking collapsed header selects LAST step (chain-3)
const toggleChainEl = new Element(); toggleChainEl.dataset = { action: "toggle-chain", masterId: "master-chain" };
await listeners.click({ target: toggleChainEl, stopPropagation() {} });
await settle();
assert($("list-items").innerHTML.includes('class="chain-card is-collapsed'));
assert(!$("list-items").innerHTML.includes('data-action="select" data-id="chain-1"'));
const selectChainHead = new Element(); selectChainHead.dataset = { action: "select-chain", masterId: "master-chain", latestId: "chain-3" };
await listeners.click({ target: selectChainHead, stopPropagation() {} });
await settle();
assert(requests.filter((r) => r.path.startsWith("/api/session?")).at(-1).path.includes("id=chain-3"));
// Search temporarily expands collapsed chain
$("input-search").value = "unique child match";
await $("input-search").emit("input");
assert($("list-items").innerHTML.includes('data-id="chain-1"'));
$("input-search").value = "";
await $("input-search").emit("input");
// Expand back for clean state
await listeners.click({ target: toggleChainEl, stopPropagation() {} });
await settle();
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
assert(requests.filter((r) => r.path.startsWith("/api/session?")).at(-1).path.includes("id=chain-3"));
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
assert.equal($("new-task-mode").value, "build");
assert.equal($("new-permission").value, "auto");
assert.equal($("new-model").value, "gpt-6.1-sol");
assert.deepEqual($("new-effort").options.map((o) => o.value), ["", "low", "high"]);
assert.equal($("new-effort").value, "high");
$("new-task-mode").value = "plan";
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
assert.equal($("new-effort").value, "");
await $("btn-new-model-refresh").emit("click");
assert.equal(JSON.parse(requests.filter((r) => r.path === "/api/models/refresh").at(-1).body).customProviderId, "fixture-custom");
$("new-cwd").value = "/private/tmp";
$("new-prompt").value = "custom fixture";
await $("new-session-form").emit("submit");
await settle();
const customStart = JSON.parse(requests.filter((r) => r.path === "/api/start").at(-1).body);
assert.equal(customStart.provider, "claude"); assert.equal(customStart.customProviderId, "fixture-custom");
assert.equal(customStart.taskMode, "plan"); assert.equal(customStart.permissionMode, "auto");
assert(!Object.hasOwn(customStart, "apiKey"));

await $("btn-bridge-info").emit("click");
await settle();
const cards = $("settings-providers-body").querySelectorAll(".provider-zone-card");
assert.equal(cards.length, 3);
for (const card of cards) {
  assert.equal(card.querySelectorAll(".model-preset").length, 2);
  for (const preset of card.querySelectorAll(".model-preset")) {
    assert(preset.querySelector("[data-model-select]"));
    assert(preset.querySelector('[data-action="refresh-zone-models"]'));
    assert(preset.querySelector("[data-model-custom]"));
  }
}
const codexCard = cards.find((card) => card.dataset.zone === "codex");
const codexPlan = codexCard.querySelector('[data-mode="plan"]');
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
assert(customCard.querySelector('[data-custom-field="protocol"]').children.length === 2);
await $("btn-add-custom-provider").emit("click");
const added = $("settings-custom-providers-body").querySelectorAll(".custom-provider-card").at(-1);
assert.notEqual(added, customCard);
added.querySelector('[data-custom-field="name"]').value = "New responses";
added.querySelector('[data-custom-field="protocol"]').value = "openai";
await added.querySelector('[data-custom-field="protocol"]').emit("change");
added.querySelector('[data-custom-field="baseUrl"]').value = "https://new.invalid/v1";
added.querySelector('[data-custom-field="apiKey"]').value = "sk-only-in-settings-payload";
added.querySelector('[data-mode="build"]').querySelector("[data-model-select]").value = "__custom__";
added.querySelector('[data-mode="build"]').querySelector("[data-model-custom]").value = "new-custom";
await $("btn-save-settings").emit("click");
const savedRequest = requests.filter((r) => r.path === "/api/settings" && r.method === "POST").at(-1);
const saved = JSON.parse(savedRequest.body);
assert.equal(saved.providers.codex.plan.model, "manual-codex");
assert.equal(saved.providers.codex.permissionMode, "turbo");
assert.equal(saved.providers.claude.authMode, "native_env");
assert.deepEqual(saved.providers.claude.proxyGuard.allowedRegions, ["US", "JP"]);
assert.equal(saved.customProviders[0].apiKey, ""); assert.equal(saved.customProviders[0].id, "fixture-custom");
assert.equal(saved.customProviders[1].build.model, "new-custom");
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
