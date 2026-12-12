#!/usr/bin/env node
/** Execute the real frontend in a small DOM harness; no browser, server or native mutation. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { CUSTOM_PROVIDER_TEMPLATES } from "../core/store-base.mjs";
import { PROVIDER_IDS, getDescriptor } from "../adapters/index.mjs";
const html = readFileSync(new URL("../monitor/index.html", import.meta.url), "utf8");
const productVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
assert.equal(html.match(/id="sidebar-version-label">([^<]+)<\/span>/)[1], `Clef v${productVersion}`);
assert.equal(html.match(/id="snav-update-badge">([^<]+)<\/span>/)[1], `v${productVersion}`);
const source = readFileSync(new URL("../monitor/app.js", import.meta.url), "utf8");
const composerMenus = readFileSync(new URL("../monitor/composer-menus.js", import.meta.url), "utf8");
const attachments = readFileSync(new URL("../monitor/attachments.js", import.meta.url), "utf8");
const turnContent = readFileSync(new URL("../monitor/turn-content.js", import.meta.url), "utf8");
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
  constructor(id = "") { this.id = id; this.className = ""; this.classList = new Classes(this); this.dataset = {}; this.value = ""; this.textContent = ""; this.listeners = {}; this.children = []; this.scrollTop = 0; this.scrollHeight = 100; this.clientHeight = 100; this.clientWidth = 0; this.tagName = "DIV"; this.style = { setProperty(key, value) { this[key] = value; } }; }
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
    } else parseFormHTML(this, value);
  }
  get innerHTML() { return this._html || ""; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  setAttribute(key, value) { this[key] = value; }
  removeAttribute(key) { delete this[key]; }
  getAttribute(key) { return this[key] ?? null; }
  matches(selector) { return selector.split(",").some((part) => fixtureMatches(this, part.trim())); }
  querySelectorAll(selector) { const result = []; const visit = (node) => { for (const child of node.children) { if (child.matches(selector)) result.push(child); visit(child); } }; visit(this); return result; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  appendChild(child) { this.children.push(child); child.parent = this; return child; }
  get childNodes() { return this.children; }
  requestSubmit() { return this.listeners.submit?.({ preventDefault() {}, target: this }); }
  get parentNode() { return this.parent || null; }
  get parentElement() { return this.parent || null; }
  normalize() {}
  get firstElementChild() { return this.children[0] || null; }
  insertBefore(child, before) { if (child.parent) child.remove(); const i = before ? this.children.indexOf(before) : -1; this.children.splice(i < 0 ? this.children.length : i, 0, child); child.parent = this; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  replaceWith(child) { if (this.parent) { const owner = this.parent; const i = owner.children.indexOf(this); const children = child.tagName === "#FRAGMENT" ? child.children : [child]; owner.children.splice(i, 1, ...children); for (const item of children) item.parent = owner; this.parent = null; } }
  get offsetWidth() { return this.clientWidth; }
  get offsetHeight() { return this.clientHeight; }
  getBoundingClientRect() { return { top: 0 }; }
  scrollTo({ top }) { this.scrollTop = top; }
  scrollIntoView() { this.scrolled = true; }
  focus() { document.activeElement = this; }
  blur() { if (document.activeElement === this) document.activeElement = null; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) || null; }
  contains(node) { for (let current = node; current; current = current.parent) if (current === this) return true; return false; }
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
  const id = selector.match(/#([\w-]+)/)?.[1];
  if (id && node.id !== id) return false;
  const tag = selector.match(/^[A-Za-z][\w-]*/)?.[0];
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  for (const m of selector.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(m[1])) return false;
  for (const m of selector.matchAll(/\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/g)) {
    const value = m[1].startsWith("data-") ? node.dataset[m[1].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] : node[m[1]];
    if (value === undefined || (m[2] !== undefined && value !== m[2])) return false;
  }
  return Boolean(tag || id || /[.\[]/.test(selector));
}
function parseFormHTML(root, html) {
  const stack = [root];
  for (const token of html.matchAll(/<\/?([\w-]+)\b([^>]*)>/g)) {
    const tag = token[1].toUpperCase();
    if (token[0].startsWith("</")) { if (stack.length > 1 && stack.at(-1).tagName === tag) { const node = stack.pop(); node._html = html.slice(node._contentStart, token.index); node.textContent = decodeHTML(node._html.replace(/<[^>]*>/g, "")); } continue; }
    const node = new Element(); node.tagName = tag; node._contentStart = token.index + token[0].length;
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
    if (!["INPUT", "BR", "HR", "IMG"].includes(tag) && !token[0].endsWith("/>")) stack.push(node);
  }
}
const elements = new Map();
for (const m of html.matchAll(/<([\w-]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
  const el = new Element(m[3]); el.tagName = m[1].toUpperCase(); el.className = m[2].match(/class="([^"]*)"/)?.[1] || ""; elements.set(el.id, el);
}
const groups = { source: [], scope: [], status: [], provider: [] };
for (const m of html.matchAll(/<button\b[^>]*class="([^"]*)"[^>]*data-(source|scope|status|provider)="([^"]+)"[^>]*>/g)) { const el = new Element(); el.className = m[1]; el.dataset[m[2]] = m[3]; groups[m[2]].push(el); }
const workspaceButtons = [];
for (const match of html.matchAll(/<button\b[^>]*data-(?:workspace-view|hub-action|settings-tab)=[^>]*>[\s\S]*?<\/button>/g)) {
  const holder = new Element(); parseFormHTML(holder, match[0]);
  const button = holder.children[0];
  workspaceButtons.push(button.id && elements.has(button.id) ? Object.assign(elements.get(button.id), { dataset: button.dataset }) : button);
}
const $ = (id) => { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); };
const settingsScroller = new Element(); settingsScroller.className = "settings-scroll"; $("detail-settings").appendChild(settingsScroller);
$("cli-detail-drawer").appendChild($("cli-install-record"));
const sourceTabs = new Element();
sourceTabs.className = "seg-tabs source-tabs";
const listeners = {};
const listenerGroups = {};
const document = {
  hidden: false, hasFocus: () => foregroundWindow,
  getElementById: $,
  querySelector: (selector) => selector === ".source-tabs" ? sourceTabs : { getAttribute: () => "fixture-token" },
  querySelectorAll: (selector) => selector === ".provider-zone-card[data-zone]" ? [...$("settings-providers-body").querySelectorAll(selector), ...$("settings-custom-providers-body").querySelectorAll(selector)] : selector.includes("source-tab") ? groups.source : selector.includes("scope-tab") ? groups.scope : selector.includes("status-tab") ? groups.status : selector.includes("filter-chip") ? groups.provider : [...new Set([...workspaceButtons, ...elements.values()].flatMap((node) => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]))],
  createElement: (tag) => { const el = new Element(); el.tagName = tag.toUpperCase(); return el; },
  addEventListener: (type, fn) => {
    (listenerGroups[type] ||= []).push(fn);
    listeners[type] = (event) => { for (const handler of listenerGroups[type]) handler(event); };
  },
};
const bridgeID = "12345678-abcd-1234-abcd-123456789012";
const nativeID = "abcdef12-abcd-1234-abcd-123456789012";
let modelRevision = 0;
let foregroundWindow = true; const notificationClaims = new Set();
let bridgeStatus = "running", bridgeCreated = false, createdSessionId = "", nativeVersion = 0, integrationEnabled = true, fixtureRows = null;
let integrationNeedsRepair = false;
let cleanupNeedsConfirm = false, paneDeferred = null;
let allInstallProviders = false, cliAuthFixture = null;
let enableProbeStatus = "ok", enableFailure = "", providerTasks = [], cliAuthDeferred = null;
const sessionNotFound = new Set(), commandSessions = new Map();
let auditListDeferred = null, auditWorktreeSummary = null;
const auditMissingDetails = new Set();
const copiedTexts = [];
let worktreeFailure = "";
const paneUnchanged = new Set();
const requests = [], calls = [];
const usage = { input: 9000, cacheRead: 7500, cacheWrite: 500, output: 1000, reasoning: 400, total: 10000 };
const baseSession = { cwd: "/private/tmp", project: "tmp", projectRoot: "/private/tmp", projectRootExists: true, title: "Fixture", provider: "claude", providerLabel: "Claude", masterCallerLabel: "Desktop", updatedAtMs: Date.now(), createdAtMs: Date.now(), nativeSessionId: nativeID, takeoverCommand: "safe command", currentStep: { kind: "done", label: "已完成" } };
const native = () => ({ ...baseSession, sessionId: nativeID, source: "native", readonlyNative: true, status: "completed", title: `Native ${nativeVersion}`, usage: { ...usage, mainThreadOnly: true }, turns: [{ turnId: "one", status: "completed", userMessage: "Look at image", userImages: [{ kind: "nativeClaudeImage", uuid: "image-uuid", idx: 0, mediaType: "image/png" }], steps: [], finalMessage: `Native reply [桌面端打开](clef://session/${bridgeID}) · [无效链接](clef://session/not-valid-id)` }] });
const bridge = () => ({ ...baseSession, sessionId: bridgeID, source: "bridge", status: bridgeStatus, readonlyNative: false, turns: [] });
const response = (body) => ({ ok: true, status: 200, json: async () => body });
const fetch = async (path, options = {}) => {
  requests.push({ path, ...options });
  const url = new URL(path, "http://127.0.0.1:43917");
  if (url.pathname === "/api/sessions" && auditListDeferred) return new Promise((resolve) => auditListDeferred.push({ resolve, path }));
  if (url.pathname === "/api/session" && sessionNotFound.has(url.searchParams.get("id"))) return { ok: false, status: 404, json: async () => ({}) };
  if (url.pathname === "/api/session" && auditMissingDetails.has(url.searchParams.get("id"))) return response({ session: null });
  if (url.pathname === "/api/sessions") {
    const all = fixtureRows || [bridge(), native(), ...(bridgeCreated ? [{ ...bridge(), sessionId: createdSessionId }] : [])];
    const source = url.searchParams.get("source");
    const sessions = all.filter((s) => source === "all" || (source === "native") === Boolean(s.readonlyNative));
    return response({ sessions, etag: String(requests.length), runningCount: bridgeStatus === "running" ? 1 : 0, waitingHighCount: 0, counts: { all: sessions.length, history: 1, active: 1 }, desktop: { running: bridgeStatus === "running" ? 1 : 0, waitingHigh: 0, sessions: [{ sessionId: bridgeID, title: "Fixture", status: bridgeStatus, attention: bridgeStatus === "completed" ? { turnId: "fixture-first", reason: "completed", atMs: 1 } : null, readAtMs: 0 }] } });
  }
  if (url.pathname === "/api/session" && paneDeferred) return new Promise((resolve) => paneDeferred.set(url.searchParams.get("id"), resolve));
  if (url.pathname === "/api/session" && paneUnchanged.has(url.searchParams.get("id"))) return response({ unchanged: true });
  if (url.pathname === "/api/session") {
    const session = fixtureRows?.find((s) => s.sessionId === url.searchParams.get("id")) || commandSessions.get(url.searchParams.get("id")) || (url.searchParams.get("id") === nativeID ? native() : { ...bridge(), sessionId: url.searchParams.get("id") });
    const turnId = url.searchParams.get('turnId');
    return response({ session: turnId ? { ...session, focusedTurn: session.collaborationTurns?.find(turn => turn.turnId === turnId) || null } : session, etag: String(requests.length) });
  }
  if (url.pathname === "/api/project-info") {
    const cwd = url.searchParams.get("cwd") || "";
    const projectRoot = cwd.split("/.clef/worktrees/")[0];
    return response({ name: projectRoot.split("/").filter(Boolean).at(-1), root: projectRoot, exists: Boolean(cwd) && !/missing|deleted/.test(cwd) });
  }
  if (url.pathname === "/api/sessions/command") {
    const management = JSON.parse(options.body);
    if (management.type === "notification-claim") { const claimed = !notificationClaims.has(management.targetId); notificationClaims.add(management.targetId); return response({ ok: true, claimed }); }
    if (management.type === "session-read") return response({ ok: true });
    const body = JSON.parse(options.body), { sessionId, clientMessageId, type } = body;
    let row = fixtureRows?.find((s) => s.sessionId === sessionId) || commandSessions.get(sessionId);
    if (body.start) { bridgeCreated = true; createdSessionId = sessionId; row = { ...bridge(), ...body.start, sessionId, status: "completed", turns: [] }; commandSessions.set(sessionId, row); }
    if (!row) { row = { ...bridge(), sessionId }; commandSessions.set(sessionId, row); }
    if (type === "send" || type === "resume") {
      if (["running", "starting", "queued", "interrupting"].includes(row.status)) (row.queuedMessages ||= []).push({ id: clientMessageId, clientMessageId, prompt: body.prompt, queued: true });
      else { (row.turns ||= []).push({ turnId: clientMessageId, clientMessageId, commandType: type, userMessage: body.prompt, status: "completed", steps: [], finalMessage: "fixture reply" }); row.status = "completed"; }
    } else if (type === "stop") { row.status = "interrupted"; row.queuePaused = true; for (const t of row.turns || []) if (["running", "starting"].includes(t.status)) t.status = "interrupted"; }
    else if (type === "queue-remove") row.queuedMessages = (row.queuedMessages || []).filter((q) => q.id !== body.targetId);
    else if (type === "queue-edit") { const q = row.queuedMessages.find((q) => q.id === body.targetId); if (q) q.prompt = body.prompt; }
    return response({ ok: true, accepted: true, sessionId, clientMessageId });
  }
  if (url.pathname === "/api/dispatch-budget") {
    const row = fixtureRows.find((s) => s.sessionId === JSON.parse(options.body).sessionId);
    row.dispatchBudget.limit += 8;
    return response({ ok: true, ...row.dispatchBudget });
  }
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
    if (auditWorktreeSummary && !payload.confirm && !payload.force) return response({ ok: true, needsConfirm: true, summary: auditWorktreeSummary });
    if (!payload.confirm && !payload.force) return response({ ok: true, needsConfirm: true, summary: { branch: "clef/upload-abcd1234", baseBranch: "main", commitCount: 2, unmergedCommits: ["abc feature", "def tests"], changedFiles: ["?? pending.txt"], files: ["upload.js", "pending.txt"], shortstat: "1 file changed, 2 insertions(+)" } });
    if (worktreeFailure) return response({ ok: false, error: worktreeFailure });
    const row = fixtureRows.find((session) => session.sessionId === payload.sessionId);
    if (row) Object.assign(row.isolation, { cleanedAtMs: Date.now(), ...(payload.confirm ? { mergedAtMs: Date.now() } : {}) });
    return response({ ok: true, cleaned: true, merged: payload.confirm === true });
  }
  if (url.pathname === "/api/providers" && registryFailure) return { ok: false, json: async () => { throw new SyntaxError("Unexpected token <"); } };
  if (url.pathname === "/api/cli-auth") {
    if (cliAuthFixture === false) throw new Error("fixture detection unavailable");
    if (cliAuthDeferred) return new Promise((resolve) => cliAuthDeferred.push(resolve));
    return response({ ok: true, auth: cliAuthFixture || {} });
  }
  if (url.pathname === "/api/providers/tasks") return response({ ok: true, tasks: providerTasks.map((task) => ({ ...task })) });
  if (url.pathname === "/api/providers/latest") return response({ ok: true, latest: { version: null, message: "最新版暂未确认" } });
  if (url.pathname === "/api/providers/enable") {
    if (enableFailure) throw new Error(enableFailure);
    const body = JSON.parse(options.body), settings = JSON.parse(JSON.stringify(window.__testUi.state.settings));
    const ok = !body.enabled || !["missing", "version-unmet"].includes(enableProbeStatus);
    if (ok) settings.providers[body.provider].enabled = body.enabled;
    return response({ ok, provider: body.provider, enabled: settings.providers[body.provider].enabled, settings,
      status: enableProbeStatus, auth: { status: enableProbeStatus, summary: "fixture probe", installSource: "npm", version: "1.2.3" }, ...(!ok ? { error: "fixture missing CLI" } : {}) });
  }
  if (url.pathname === "/api/providers/install-plan") {
    const body = JSON.parse(options.body), method = getDescriptor(body.provider).install.commands.find((entry) => entry.id === body.methodId);
    return response({ ok: true, plan: { ...body, command: body.action === "update" ? method.updateCommand : method.command, source: method.source,
      network: true, scriptRisk: method.scriptRisk, shell: "/bin/sh", writeLocation: "fixture install directory", prerequisites: { satisfied: true } } });
  }
  if (url.pathname === "/api/providers/install") {
    const body = JSON.parse(options.body);
    const task = { ...body, id: "fixture-install", state: "running", phase: "installing", command: getDescriptor(body.provider).install.commands.find((entry) => entry.id === body.methodId).command,
      log: "fixture live install log", startedAtMs: Date.now(), completedAtMs: null, exitCode: null };
    providerTasks.push(task); return response({ ok: true, task: { ...task } });
  }
  if (url.pathname === "/api/providers/install-cancel") { const task = providerTasks.find((item) => item.id === JSON.parse(options.body).id); Object.assign(task, { state: "cancelled", completedAtMs: Date.now(), error: "任务已取消" }); return response({ ok: true, task }); }
  if (url.pathname === "/api/providers") return response({ ok: true, allProviders: [...PROVIDER_IDS.map((id) => getDescriptor(id)), { ...getDescriptor("codex"), id: "fake", label: "Fixture Driver" }], providers: [
    ...PROVIDER_IDS.filter((id) => window.__testUi?.state?.settings?.providers?.[id]?.enabled ?? !getDescriptor(id).experimental).map((id) => ({ ...getDescriptor(id), enabled: true })),
    { ...getDescriptor("codex"), id: "fake", enabled: true, aliases: [], label: "Fixture Driver", customProtocols: ["anthropic"], capabilities: { ...getDescriptor("codex").capabilities, master: false } },
  ], templates: [], protocols: [{ id: "anthropic", label: "Anthropic Messages 兼容" }, { id: "openai-responses", label: "OpenAI Responses 兼容" }, { id: "openai-chat", label: "OpenAI Chat Completions 兼容" }] });
  if (url.pathname === "/api/settings") {
    const settings = {
      onboarding: { completedAt: 1, integrationSkippedAt: null, promptedTargets: ["claude", "codex", "antigravity"] },
      customProviders: [{ id: "fixture-custom", name: "Fixture Messages", protocol: "anthropic", defaultDriver: "claude", baseUrl: "https://fixture.invalid", hasApiKey: true, apiKeyMasked: "••••••••", models: [{ id: "custom-plan", label: "custom-plan", efforts: [] }, { id: "custom-build", label: "custom-build", efforts: [] }], deep: { model: "custom-plan", effort: "" }, standard: { model: "custom-build", effort: "" } }],
      providers: {
        ...Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: false }])),
        fake: { enabled: true },
        codex: { enabled: true, deep: { model: "gpt-6.2-sol", effort: "xhigh" }, standard: { model: "gpt-6.1-sol", effort: "high" }, permissionMode: "auto", defaultCwd: "", allowMasterOrchestration: true },
        claude: { enabled: true, deep: { model: "opus", effort: "high" }, standard: { model: "sonnet", effort: "low" }, authMode: "native_env", permissionMode: "auto", defaultCwd: "", allowMasterOrchestration: true },
        antigravity: { enabled: true, deep: { model: "", effort: "" }, standard: { model: "", effort: "" }, permissionMode: "auto", defaultCwd: "", allowMasterOrchestration: true },
      },
    };
    const catalog = {
      codex: { label: "Codex", models: ["gpt-6.1-sol", "gpt-6.2-sol"], efforts: ["low", "medium", "high", "xhigh", "ultra", "max"], defaultModel: "gpt-6.1-sol", defaultEffort: "max" },
      claude: { label: "Claude Code", models: ["", "opus", "sonnet"], efforts: ["", "low", "medium", "high", "xhigh", "max"], defaultModel: "", defaultEffort: "" },
      antigravity: { label: "Antigravity", models: [""], efforts: ["", "low", "medium", "high", "xhigh", "max"], defaultModel: "", defaultEffort: "" },
    };
    if (options.method === "POST") {
      const patch = JSON.parse(options.body), merged = JSON.parse(JSON.stringify(window.__testUi.state.settings));
      for (const [id, profile] of Object.entries(patch.providers || {})) merged.providers[id] = { ...merged.providers[id], ...profile };
      if (patch.customProviders) merged.customProviders = patch.customProviders.map(({ apiKey, ...p }) => ({ ...p, hasApiKey: Boolean(apiKey) || merged.customProviders.some((old) => old.id === p.id && old.hasApiKey), apiKeyMasked: "••••••••" }));
      return response({ ok: true, settings: merged, catalog });
    }
    return response({ ok: true, settings, catalog });
  }
  if (url.pathname === "/api/models" || url.pathname === "/api/models/refresh") {
    if (url.pathname.endsWith("refresh")) modelRevision++;
    return response({ ok: true, catalog: {
      codex: { models: [{ id: "gpt-6.1-sol", label: "Fixture model", efforts: ["low", "high"] }, { id: "gpt-6.2-sol", label: "Fixture plan", efforts: ["medium", "xhigh"] }, ...(modelRevision ? [{ id: "newly-refreshed", label: "New model", efforts: ["low"] }] : [])] },
      "fixture-custom": { models: [{ id: "custom-plan", efforts: [] }, { id: "custom-build", efforts: [] }] },
    } });
  }
  if (url.pathname === "/api/provider/test") return response({ ok: true, message: "直接 API 请求成功", durationMs: 200, testedAtMs: Date.now() });
  if (url.pathname === "/api/provider/models") return response({ ok: true, models: [{ id: "pulled-model", efforts: ["low", "high"] }] });
  if (url.pathname === "/api/proxy-test") return response({ ok: true, region: "US" });
  if (url.pathname === "/api/bridge-info") return response({ port: 43917, pid: 123, codexHome: "/fixture", authHardened: true, nodeVersion: "22.13.0", nodePath: "/fixture/runtime/current/bin/node", gitAvailable: false });
  if (url.pathname === "/api/integrations/toggle") { integrationEnabled = JSON.parse(options.body).enabled; integrationNeedsRepair = false; return response({ ok: true }); }
  if (url.pathname === "/api/integrations") return response({ targets: Object.fromEntries(["claude", "codex", "antigravity"].map((target) => [target, { label: target, enabled: integrationEnabled, mcp: integrationEnabled, skill: target === "claude" ? true : null, targetsSynced: integrationEnabled && !(target === "codex" && integrationNeedsRepair), needsRepair: target === "codex" && integrationNeedsRepair, cli: { installed: true, name: target, path: "/fixture/cli", version: "1.0.0" } }])) });
  return response({ ok: true });
};
let registryFailure = false;
const unsupportedBridgeActions = new Set();
const windowListeners = {};
const window = {
  innerWidth: 1300,
  addEventListener(type, handler) {
    const previous = windowListeners[type];
    windowListeners[type] = previous ? (event) => { previous(event); handler(event); } : handler;
  },
  webkit: { messageHandlers: { agentBridge: { postMessage: async (body) => { calls.push(body); if (unsupportedBridgeActions.has(body.action)) throw Error("未知操作或包含不允许的字段"); return body.action === "getWindowState" ? { foreground: foregroundWindow } : body.action === "pickDirectory" ? "/private/tmp" : body.action === "getLaunchAtLogin" ? { enabled: false } : true; } } } },
};
let timer = 0;
const storage = new Map();
function boot(search = "", width = 1300, { persist = false, resizeObserver = null, raf = null } = {}) {
  if (!persist) storage.clear();
  document.activeElement = null;
  for (const id of ["new-provider", "new-model", "new-cwd", "new-title", "new-prompt"]) $(id).value = "";
  window.innerWidth = width;
  $("live-grid").clientWidth = $("live-workspace").clientWidth = 1000;
  for (const type of Object.keys(windowListeners)) delete windowListeners[type];
  delete window.__testUi;
  for (const type of Object.keys(listenerGroups)) delete listenerGroups[type];
  const fixtureLocation = { search, pathname: "/", hash: "" };
  window.history = { state: null, entries: [null], index: 0,
    replaceState(state, _title, value) { this.state = state; this.entries[this.index] = state; const url = new URL(value, "http://127.0.0.1:43917"); fixtureLocation.search = url.search; fixtureLocation.pathname = url.pathname; fixtureLocation.hash = url.hash; },
    pushState(state, title, value) { this.entries = [...this.entries.slice(0, this.index + 1), state]; this.index += 1; this.replaceState(state, title, value); },
    go(delta) { this.index = Math.max(0, Math.min(this.entries.length - 1, this.index + delta)); this.state = this.entries[this.index]; windowListeners.popstate?.({ type: "popstate", state: this.state }); },
    back() { this.go(-1); } };
  const context = vm.createContext({ crypto: { randomUUID }, localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }, document, window, fetch, URL, URLSearchParams, location: fixtureLocation, navigator: { clipboard: { writeText: async (value) => { copiedTexts.push(value); } } }, CSS: { escape: (s) => s }, getComputedStyle: (node) => ({ maxHeight: node.computedMaxHeight || "640px", getPropertyValue: () => node.flowDirection || "horizontal" }), setTimeout: () => ++timer, clearTimeout() {}, setInterval: () => ++timer, requestAnimationFrame: raf || ((fn) => fn()), ...(resizeObserver ? { ResizeObserver: resizeObserver } : {}), console });
  // Native child/text-node reconciliation is exercised by ui-v9-selftest in Chrome.
  // This small DOM keeps its original HTML parsing boundary for legacy behavior tests.
  const instrumented = source.replace(/\}\)\(\);\s*$/, "syncMarkup = (container, html) => { container.innerHTML = html; }; window.__testUi = { desktopCall, notifyAttention, runStatusLabel, renderFlowItem, modelProfiles, state, sessionRouteLabel, renderLiveStatusRow, buildCompletedTurnDescriptor, buildActiveTurnDescriptor, renderDetailView, updateNewDirectory, renderRecentCwds, readNewProject, updateSilenceBadge, sessionSearch, runSessionSearch, highlightSessionSearch, moveSessionSearch, renderQuotaPanelHtml, selectSession, selectSessionGroup, liveSessions, syncLivePanes, makePane, setPanes, renderPane, poll, invalidatePanes, hubZoom, setHubZoom, hubLogicalWidth, fitHubZoom, scheduleHubDraw, liveColumnCount, pollDetail, executeClearHistory, pollList, pollPanes, handleHubAction, render, renderLiveWorkspace, renderHubBoard, renderHubRun, collaborationRuns, hubFlowLayout, drawHubFlows, hubStepTitle, hubStepDuration, pollHubDetails, compactSessionRow, renderSessionRow, renderSessionGroup, loadSidebarFilters, resetSidebarFilters, saveSidebarFilters, toggleSidebarFilters, updateFilterUI, setNewMenu, newProviderChoices, providerChoice, saveNewSessionLastUsed, applySettingsTab, collectCustomProvider, renderCustomProvider, renderQuestionChoices, sendQuestionChoice, questionDetails, loadSettingsData, loadProviderRegistry, renderSettingsProviders, populateProviderChoices, populateNewChatControlsForProvider, syncNewSessionAvailability, renderInstallGuideHtml, loadCliAuth, renderCliOverview, renderCliDialog, prepareCliMethods, loadProviderTasks };})();");
  context.NodeFilter = { SHOW_TEXT: 4 };
  vm.runInContext(turnContent, context, { filename: "monitor/turn-content.js" });
  vm.runInContext(composerMenus, context, { filename: "monitor/composer-menus.js" });
  vm.runInContext(attachments, context, { filename: "monitor/attachments.js" });
  vm.runInContext(instrumented, context, { filename: "monitor/app.js" });
}
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
export function monitorUiFixture() { return { boot, settle, $, storage, requests, groups, listeners, windowListeners, Element, window, get ui() { return window.__testUi; }, setRows(value) { fixtureRows = value; }, setTasks(value) { providerTasks = value; }, setAuth(value) { cliAuthFixture = value; }, get activeElement() { return document.activeElement; }, setEnableFailure(value) { enableFailure = value; }, setSessionNotFound(id, missing = true) { missing ? sessionNotFound.add(id) : sessionNotFound.delete(id); }, setEnableProbeStatus(value) { enableProbeStatus = value; }, setPaneUnchanged(id, value = true) { value ? paneUnchanged.add(id) : paneUnchanged.delete(id); } }; }
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
boot();
await settle();
assert.deepEqual(groups.source.map((el) => el.dataset.source), ["bridge", "native", "all"]);
assert(groups.source.find((el) => el.dataset.source === "bridge").classList.contains("active"));
assert($("provider-filters").innerHTML.includes('data-provider="antigravity" title="Antigravity">Antigravity</button>'));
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
integrationNeedsRepair = true;
await $("btn-bridge-info").emit("click");
await settle();
assert(!$("detail-settings").classList.contains("hidden"));
assert.equal(($("settings-integrations-body").innerHTML.match(/class="integration-row"/g) || []).length, 3);
assert.equal(($("settings-providers-body").innerHTML.match(/class="provider-zone-card/g) || []).length, 7);
assert($("settings-integrations-body").innerHTML.includes("目标列表未同步") && $("settings-integrations-body").innerHTML.includes(">修复</button>"));
assert($("settings-system-body").innerHTML.includes("22.13.0") && $("settings-system-body").innerHTML.includes("未检测到 Git，工作树功能不可用"));
const repair = new Element(); repair.dataset = { action: "toggle-integration", target: "codex", enabled: "false" };
await listeners.click({ target: repair }); await settle();
assert(requests.some((request) => request.path === "/api/integrations/toggle" && JSON.parse(request.body).enabled === true));
assert(!$("settings-integrations-body").innerHTML.includes("需要修复"));
await $("btn-close-settings").emit("click");
assert($("detail-settings").classList.contains("hidden"));
foregroundWindow = false; bridgeStatus = "completed";
await $("btn-list-refresh").emit("click");
await settle();
assert.equal(calls.filter((c) => c.action === "notify").length, 1);
nativeVersion++;
await $("btn-list-refresh").emit("click");
await settle();
assert.equal(calls.filter((c) => c.action === "notify").length, 1);
foregroundWindow = true;
await $("btn-new-session").emit("click");
await settle();
assert(!$("detail-new-chat").classList.contains("hidden"));
assert(!$("btn-pick-directory").classList.contains("hidden"));
await $("btn-pick-directory").emit("click");
assert.equal($("new-cwd").value, "/private/tmp");
$("new-provider").value = "codex";
await $("new-provider").emit("change");
$("new-permission").value = "ask";
await $("new-permission").emit("change");
assert(!ids.has("new-as-master"));
$("new-prompt").value = "Fixture only";
await $("new-session-form").emit("submit");
await settle();
const start = requests.find((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).start);
assert.deepEqual(Object.keys(JSON.parse(start.body)).sort(), ["clientMessageId", "sessionId", "start", "type"]);
assert.deepEqual(Object.keys(JSON.parse(start.body).start).sort(), ["asMaster", "attachments", "customProviderId", "cwd", "effort", "fast", "model", "noProject", "permissionMode", "prompt", "provider", "title"]);
assert.equal(JSON.parse(start.body).start.permissionMode, "ask");
assert.equal(JSON.parse(start.body).start.asMaster, true);
assert.equal(start.headers["X-Bridge-Token"], "fixture-token");
assert($("detail-new-chat").classList.contains("hidden"));
assert(groups.source.find((el) => el.dataset.source === "bridge").classList.contains("active"));
assert(requests.filter((r) => r.path.startsWith("/api/sessions?")).at(-1).path.includes("source=bridge"));
console.log("PASS UI DOM: default/new-session bridge; full-pane new chat & settings; bottom usage bar; native source/images/composer; integration rows; bridge-only notifications; directory picker; sessionId-only terminal; token-protected start whitelist");

const fixtureTime = Date.now();
const session = (id, patch = {}) => {
  const value = { ...baseSession, sessionId: id, source: "bridge", readonlyNative: false, status: "completed", title: id, turns: [], ...patch };
  const turnId = value.turns.at(-1)?.turnId || `turn-${id}`; value.activeTurnId = turnId;
  value.collaborationTurns = [{ turnId, index: 1, provider: value.provider, status: value.status, startedAtMs: value.createdAtMs, completedAtMs: ["completed", "failed"].includes(value.status) ? value.updatedAtMs : 0,
    roleLabel: value.roleLabel || value.title, workflowStage: value.workflowStage, runId: value.runId, runTitle: value.runTitle, usage: value.usage, summary: value.lastPreview }];
  return value;
};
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
assert.equal((listHTML.match(/class="session-row compact-session-row chain-card/g) || []).length, 3, "a linked singleton is also represented by a chain row");
assert(listHTML.includes("Latest &lt;master&gt; title"));
assert(listHTML.includes("3 步"));
assert(listHTML.includes("<span>进行中</span>") && listHTML.includes('<span class="history-time-head">今天</span>'));
assert(!listHTML.includes("历史会话 ·") && !listHTML.includes('data-action="select" data-id="one-master"'));
assert.equal(window.__testUi.state.viewMode, "hub");
assert(!$("hub-board").classList.contains("hidden"));
assert($("hub-board").innerHTML.includes("vr-end") && !$("hub-board").innerHTML.includes("hub-stage-progress"));
assert(listHTML.includes('title="总计 20,000'));
assert(listHTML.includes('title="总计约 10,321'));
assert(listHTML.indexOf('data-master-id="master-chain"') < listHTML.indexOf('data-id="normal-wait"'));
assert(!listHTML.includes('data-action="select" data-id="chain-1"'));
assert(!listHTML.includes('data-action="delete-session" data-id="chain-2"'));
assert($("hub-board").innerHTML.includes('data-step-key="chain-1:turn-chain-1"'));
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
console.log("PASS chain/usage UI: linked singleton grouping, native exclusion, chain ordering/search/time partitions, sibling navigation, merged token summaries and usage modes");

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
assert(!sourceTabs.classList.contains("hidden"));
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
assert(!ids.has("new-task-mode") && !ids.has("new-driver"));
for (const id of ["codex", "claude", "antigravity"]) {
  $("new-provider").value = id; await $("new-provider").emit("change");
  assert.equal($("new-permission").value, "ask");
}
$("new-provider").value = "codex"; await $("new-provider").emit("change");
assert.equal($("new-model").value, "gpt-6.1-sol");
assert.deepEqual($("new-effort").options.map((option) => option.value), ["", "high", "low"]);
assert.equal($("new-effort").value, "high");
$("new-model").value = "gpt-6.2-sol"; await $("new-model").emit("change");
assert.equal($("new-effort").value, "medium");
$("new-model").value = "gpt-6.1-sol"; await $("new-model").emit("change");
assert.equal($("new-effort").value, "low");
assert(!$("new-effort").options.some((option) => option.value === "max"));
assert(!ids.has("btn-new-model-refresh") && !ids.has("new-model-search") && !ids.has("btn-new-custom-model"));
$("new-permission").value = "full-access"; await $("new-permission").emit("change");
assert($("new-permission-button").classList.contains("turbo"));
assert($("new-permission-menu").innerHTML.includes("可不受限地访问互联网和电脑上的文件"));
$("new-provider").value = "custom:fixture-custom:claude"; await $("new-provider").emit("change");
assert.equal($("new-model").value, "custom-build");
assert($("new-effort-button").disabled);
assert($("new-provider").options.some((option) => option.value === "custom:fixture-custom:fake"));
const fakeInfo = window.__testUi.state.providers.find((provider) => provider.id === "fake");
fakeInfo.customProtocols = [];
window.__testUi.populateProviderChoices();
assert(!$("new-provider").options.some((option) => option.value === "custom:fixture-custom:fake"));
fakeInfo.customProtocols = ["anthropic"];
window.__testUi.populateProviderChoices();
$("new-provider").value = "custom:fixture-custom:fake"; await $("new-provider").emit("change");
assert.equal(window.__testUi.providerChoice($("new-provider").value).provider, "fake");
$("new-provider").value = "custom:fixture-custom:claude"; await $("new-provider").emit("change");
assert.equal($("new-effort").value, "");
$("new-cwd").value = "/private/tmp"; $("new-prompt").value = "custom fixture";
await $("new-session-form").emit("submit"); await settle();
const customStart = JSON.parse(requests.filter((request) => request.path === "/api/sessions/command" && JSON.parse(request.body).start).at(-1).body).start;
assert.equal(customStart.provider, "claude"); assert.equal(customStart.customProviderId, "fixture-custom");
assert(!Object.hasOwn(customStart, "modelTier")); assert.equal(customStart.permissionMode, "ask"); assert(customStart.asMaster);
assert(!Object.hasOwn(customStart, "apiKey"));

await $("btn-bridge-info").emit("click");
await settle();
const cards = $("settings-providers-body").querySelectorAll(".provider-zone-card");
assert.equal(cards.length, 7);
assert(cards.some((card) => card.dataset.zone === "fake"));
assert($("settings-cli-table").innerHTML.includes("Fixture Driver"));
assert(!ids.has("settings-default-provider"));
for (const card of cards) {
  assert(card.querySelector('.named-profile[data-profile-id="default"]'));
  for (const preset of card.querySelectorAll(".named-profile")) {
    assert(preset.querySelector("[data-model-select]")); assert(preset.querySelector("[data-model-custom]"));
    assert(preset.querySelector('[data-profile-field="alias"]'));
  }
  assert(!card.querySelector('[data-zone-field="binPath"]') && !card.querySelector('[data-zone-field="defaultCwd"]'));
}
const codexCard = cards.find((card) => card.dataset.zone === "codex"), codexPlan = codexCard.querySelector('[data-profile-id="deep"]');
codexPlan.querySelector("[data-model-select]").value = "__custom__";
await codexPlan.querySelector("[data-model-select]").emit("change");
codexPlan.querySelector("[data-model-custom]").value = "manual-codex";
codexPlan.querySelector('[data-zone-field="permissionMode"]').value = "full-access";
await codexPlan.querySelector('[data-zone-field="permissionMode"]').emit("change");
window.__testUi.applySettingsTab("codex"); await $("btn-save-settings").emit("click");
let saved = JSON.parse(requests.filter((r) => r.path === "/api/settings" && r.method === "POST").at(-1).body);
assert.equal(saved.providers.codex.modelProfiles.find((p) => p.id === "deep").model, "manual-codex");
assert.equal(saved.providers.codex.modelProfiles.find((p) => p.id === "deep").permissionMode, "full-access");
assert(!Object.hasOwn(saved.providers.codex, "binPath") && !Object.hasOwn(saved, "customProviders"));
const customCard = $("settings-custom-providers-body").querySelector(".custom-provider-card");
assert.equal(customCard.querySelector('[data-custom-field="apiKey"]').value, "");
assert(customCard.querySelector('[data-custom-field="apiKey"]').placeholder.includes("输入新 Key"));
assert(customCard.querySelector('[data-action="toggle-provider-key"]').classList.contains("hidden"));
await $("btn-add-custom-provider").emit("click");
const added = $("settings-custom-providers-body").querySelectorAll(".custom-provider-card").at(-1), stableId = added.dataset.customId;
assert.match(stableId, /^[a-f0-9-]{36}$/);
added.querySelector('[data-custom-field="name"]').value = "New responses";
added.querySelector('[data-custom-field="baseUrl"]').value = "https://new.invalid/v1";
added.querySelector('[data-custom-field="apiKey"]').value = "fixture-settings-key";
added.querySelector('[data-profile-id="default"]').querySelector('[data-model-select]').value = "__custom__";
added.querySelector('[data-model-custom]').value = "new-custom";
await $("btn-save-settings").emit("click");
saved = JSON.parse(requests.filter((r) => r.path === "/api/settings" && r.method === "POST").at(-1).body);
assert.equal(saved.customProviders.find((p) => p.id === stableId).modelProfiles[0].model, "new-custom");
assert.equal(window.__testUi.state.settingsDetail, stableId);
assert(!$("cli-detail-drawer").classList.contains("hidden"));
await $("btn-add-custom-provider").emit("click");
const invalid = $("settings-custom-providers-body").querySelectorAll(".custom-provider-card").at(-1);
assert.equal(invalid.querySelector('[data-custom-field="name"]').value, "");
window.__testUi.applySettingsTab("claude"); await $("btn-save-settings").emit("click");
saved = JSON.parse(requests.filter((r) => r.path === "/api/settings" && r.method === "POST").at(-1).body);
assert(saved.providers.claude && !saved.customProviders);
window.__testUi.applySettingsTab(invalid.dataset.zone); await $("btn-reset-settings").emit("click");
assert.equal(window.__testUi.state.settingsDetail, "");
console.log("PASS UI v9 settings: named profiles, no paths/directories, per-detail manual save, saved-key placeholder, stable UUID and invalid draft isolation");
await window.__agentBridgeNewSession();
window.__testUi.state.settings.customProviders.push({ id: "chat", name: "Chat", protocol: "openai-chat", defaultDriver: "", deep: { model: "chat-model", effort: "" }, standard: { model: "chat-model", effort: "" } });
window.__testUi.populateProviderChoices();
assert(!$("new-provider").options.some((option) => option.value.startsWith("custom:chat:")));
$("new-provider").value = "custom:chat:"; await $("new-provider").emit("change");
const beforeChatStart = requests.filter((request) => request.path === "/api/sessions/command" && JSON.parse(request.body).start).length;
$("new-prompt").value = "chat fixture"; await $("new-session-form").emit("submit");
assert.equal(requests.filter((request) => request.path === "/api/sessions/command" && JSON.parse(request.body).start).length, beforeChatStart);
assert($("btn-start-session").disabled);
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
console.log("PASS V3 UI: Sliders icon; named dispatch profiles; model-only menus; real Codex effort linkage; independent permissions/Turbo menu; saved custom IDs and key blank preservation; folded advanced settings; proxy test; split settings payload; deep-link select buttons; no caller controls/queries");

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
assert($("detail-meta").innerHTML.includes("请求批准") && !$("detail-meta").innerHTML.includes(">plan<"));
await $("btn-child-takeover").emit("click");
assert($("composer-hint").innerHTML.includes("请求批准") && !$("composer-hint").innerHTML.includes("plan"));
$("composer-input").blur();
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
assert($("detail-meta").innerHTML.includes("完全访问权限") && !$("detail-meta").innerHTML.includes("bypassPermissions"));
assert($("composer-hint").innerHTML.includes("完全访问权限") && !$("composer-hint").innerHTML.includes("bypassPermissions"));
window.__agentBridgeSelect("agy-auto");
await settle();
assert($("detail-meta").innerHTML.includes("请求批准") && !$("detail-meta").innerHTML.includes("accept-edits+sandbox"));
// Verify denied waiting_input alert hides usage bar, offers permission upgrade, and quick-reply POSTs immediately
window.__agentBridgeSelect("denied-wait");
await settle();
assert(!$("detail-alert").classList.contains("hidden"));
assert($("detail-usage-bar").classList.contains("hidden"));
assert($("detail-alert").innerHTML.includes("使用请求批准继续"));
assert($("detail-alert").innerHTML.includes('data-permission-mode="ask"'));
const quickBtn = new Element();
quickBtn.dataset = { action: "quick-reply", reply: "已批准，使用请求批准继续执行", permissionMode: "auto" };
quickBtn.textContent = "使用请求批准继续";
await listeners.click({ target: quickBtn, stopPropagation() {} });
await settle();
const replyReq = requests.filter((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "send").at(-1);
assert(replyReq, "clicking quick-reply must immediately submit a send command");
const replyBody = JSON.parse(replyReq.body); assert.equal(typeof replyBody.clientMessageId, "string");
assert.deepEqual({ ...replyBody, clientMessageId: "client-id" }, {
  clientMessageId: "client-id", type: "send", immediate: false, attachments: [],
  sessionId: "denied-wait",
  prompt: "已批准，使用请求批准继续执行",
  model: "", effort: "",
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
    currentStep: { kind: "agentMessage", label: "正在生成回复…", startedAtMs: Date.now() - 3000 },
    liveStream: { text: "正在逐字输出实时内容…", thinking: "", thinkingTokens: 320, activeTool: "" },
    turns: [{ turnId: "t-live", status: "running", userMessage: "stream test", steps: [{ id: "s1", kind: "toolCall", label: "读取文件: app.js", status: "completed" }] }],
  }),
];
boot("?sessionId=stream-live");
await settle();
const streamHtml = $("detail-stream").children.map((c) => c.innerHTML).join("");
assert(streamHtml.includes("正在逐字输出实时内容…"), "liveStream.text must render inside active turn");
assert.equal((streamHtml.match(/class="live-status-row"/g) || []).length, 1);
assert(streamHtml.includes('class="live-status-main">正在生成回复</span>'), 'token totals and a stale thinking label do not imply active reasoning');
assert(streamHtml.includes("读取文件: app.js"), "refined Read tool label must render");
console.log("PASS UI STREAMING: live-stream plain-text preview, truthful response status row, refined tool labels");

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
fixtureRows[0].masterSessionId = "question-master";
fixtureRows.push(session("question-master", { sessionRole: "master", masterSessionId: "question-master" }));
await window.__testUi.pollList(true);
await window.__testUi.handleHubAction({ dataset: { workspaceView: "live" } }); await settle();
assertQuestionText(window.__testUi.state.livePanes[0].element.querySelector(".live-pane-stream").children.map((child) => child.innerHTML).join(""));
fixtureRows = [session("question-stream", { status: "waiting_input", questionInfo: { riskLevel: "high", question: "选择哪种布局？", options: ["横向", "纵向"] }, turns: [{ turnId: "question-turn", status: "waiting_input", finalMessage: `报告正文。\n${questionTag}`, steps: [{ id: "read", kind: "toolCall", label: "读取 app.js", status: "completed" }, { id: "question", kind: "agentMessage", detail: questionTag }] }] })];
boot("?sessionId=question-stream"); await settle();
assertQuestionText($("detail-stream").children.map((child) => child.innerHTML).join(""));
window.__testUi.state.expandedTurns.add("question-stream:question-turn"); window.__testUi.render();
assertQuestionText($("detail-stream").children.map((child) => child.innerHTML).join(""));
fixtureRows[0].masterSessionId = "question-master";
fixtureRows.push(session("question-master", { sessionRole: "master", masterSessionId: "question-master" }));
await window.__testUi.pollList(true);
await window.__testUi.handleHubAction({ dataset: { workspaceView: "live" } }); await settle();
assertQuestionText(window.__testUi.state.livePanes[0].element.querySelector(".live-pane-stream").children.map((child) => child.innerHTML).join(""));
console.log("PASS acceptance UI: compact provider labels/full titles; card counts; template picker; readable bridge questions in collapsed/expanded detail and live/completed split streams");


// Running composer uses capabilities and accepts all managed-session messages.
fixtureRows = [{ ...bridge(), sessionId: "queue-ui", masterSessionId: "", status: "running", queuedMessages: [{ id: "queued-one", prompt: "queued text" }] }];
boot("?sessionId=queue-ui"); await settle();
assert(!$("detail-composer").classList.contains("hidden")); assert.equal($("composer-input").disabled, false);
assert.equal($("btn-composer-send").title, "停止"); assert($("queue-list").innerHTML.includes("queued text"));
$("composer-input").value = "send later"; await $("composer-form").emit("submit"); await settle();
assert(requests.some((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "send" && JSON.parse(r.body).prompt === "send later" && JSON.parse(r.body).immediate === false));
$("composer-input").value = "interrupt now";
$("composer-input").listeners.keydown({ key: "Enter", metaKey: true, preventDefault() {} }); await settle();
assert(requests.some((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "send" && JSON.parse(r.body).prompt === "interrupt now" && JSON.parse(r.body).immediate === true));
const removeRow = new Element(); removeRow.classList.add("queue-item"); removeRow.dataset = { queueId: "queued-one", sessionId: "queue-ui" };
const remove = new Element(); remove.dataset.action = "queue-remove"; removeRow.appendChild(remove);
await listeners.click({ target: remove }); await settle();
assert(requests.some((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "queue-remove" && JSON.parse(r.body).targetId === "queued-one"));
fixtureRows = [{ ...bridge(), sessionId: "external-ui", status: "running", masterSessionId: "external-master", sessionRole: "worker" }];
boot("?sessionId=external-ui"); await settle();
assert($("detail-composer").classList.contains("hidden"));
await $("btn-child-takeover").emit("click");
assert(!$("composer-input").disabled && !$("btn-composer-send").disabled); assert($("composer-key-hint").textContent.includes("结果不会同步到主会话"));
const sentCount = requests.filter((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "send").length;
$("composer-input").value = "external child can queue";
$("composer-input").listeners.keydown({ key: "Enter", metaKey: true, preventDefault() {} }); await settle();
assert.equal(requests.filter((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "send").length, sentCount + 1);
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
console.log("PASS optimization UI queue/quota/status: running queue+Cmd-Enter; retract; external-child allowed; platform-master allowed; interrupting/silence; failed queue retention; signed-out advice; used-percent/stale/reset bars");

// Search expands the actual lazy renderer's turn, group and action keys.
fixtureRows = [{ ...bridge(), sessionId: "search-ui", status: "completed", turns: [{ turnId: "search-turn", status: "completed", userMessage: "search prompt", finalMessage: "final answer", steps: [
  { id: "cmd-a", kind: "commandExecution", label: "cmd", detail: "echo needle", outputPreview: "hidden NEEDLE output", status: "completed" },
  { id: "cmd-b", kind: "commandExecution", label: "cmd", detail: "pwd", status: "completed" },
] }] }];
boot("?sessionId=search-ui"); await settle();
let prevented = false;
listeners.keydown({ key: "f", metaKey: true, preventDefault() { prevented = true; }, stopImmediatePropagation() {}, target: new Element() });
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
assert(window.__testUi.sessionSearch.hits[0][0].scrolled); assert.equal(window.__testUi.state.autoFollow, false);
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
assert.equal(window.__testUi.state.viewMode, "single");
await window.__testUi.handleHubAction({ dataset: { workspaceView: "hub" } }); await settle();
assert($("list-items").innerHTML.includes('data-task-status="attention"') && $("list-items").innerHTML.includes("需要你处理"));
assert.equal(($("list-items").innerHTML.match(/class="session-row compact-session-row chain-card/g) || []).length, 1);
assert($("hub-board").innerHTML.includes("当前构建") && $("hub-board").innerHTML.includes("Claude Code"));
await window.__testUi.handleHubAction({ dataset: { hubAction: "step", stepKey: "pane-4:turn-4" } });
assert($("hub-board").innerHTML.includes("切 worktree 并行") && $("hub-board").innerHTML.includes("取消排队"));
assert(!$("hub-board").innerHTML.includes("一键分屏") && $("hub-board").innerHTML.includes("标为已处理"));
await window.__testUi.handleHubAction({ dataset: { workspaceView: "live" } }); await settle();
assert.equal(window.__testUi.state.livePanes.length, 3);
assert(document.querySelectorAll(".live-view-label").some((label) => label.innerHTML.includes("实时会话")));
assert($("live-empty").classList.contains("hidden"));
const ui = window.__testUi;
const master = ui.state.snapshot.sessions.find((s) => s.sessionId === "hub-master");
Object.assign(master, { provider: "codex", masterCaller: "desktop", sessionRole: "worker", status: "waiting_input", questionInfo: { riskLevel: "high", question: '{"question":"确认主会话方案？","options":["继续","修改"],"impact":"调整协作方案"}' } });
const old = session("hub-old", { masterSessionId: "hub-master", runId: "r1", runTitle: "历史审查", workflowStage: "review", createdAtMs: 1, status: "waiting_input", questionInfo: { riskLevel: "high", question: "历史问题仍需确认？" } });
const normal = session("hub-normal", { masterSessionId: "hub-master", runId: "r2", workflowStage: "execute", status: "waiting_input", questionInfo: { riskLevel: "normal", question: "普通问题交给主会话？" } });
ui.state.snapshot.sessions.push(old, normal);
ui.state.viewMode = "hub"; ui.render();
const board = $("hub-board").innerHTML;
assert($("list-items").innerHTML.includes(`style="--provider-color:var(--provider-codex, ${getDescriptor("codex").color})" title="Codex">`), "root provider wins over its desktop caller");
assert.equal($("hub-board").querySelectorAll(".hub-attention-item").length, 3, "master and selected-round questions are rendered; other rounds stay in history");
assert(!board.includes("历史问题仍需确认？") && board.includes("普通问题交给主会话"));
assert(board.includes("待主会话确认"));
assert.equal($("hub-board").querySelectorAll(".hub-stage-progress").length, 0);
assert.equal($("hub-board").querySelectorAll(".vr-svg").length, 1);
assert.equal($("hub-board").querySelectorAll(".vr-end").length, 1);
assert.equal($("hub-board").querySelectorAll(".hub-master-stage").length, 0);
assert($("hub-board").querySelector(".vr-history") && !$("hub-board").querySelector(".hub-history"));
assert(board.includes('aria-label="画布比例"') && board.includes('data-hub-action="zoom-fit"'));
assert(!$("list-items").innerHTML.includes("0 排队"));
assert(!$("list-items").innerHTML.includes("group-activity"));
assert.equal(ui.questionDetails(master).options.join("/"), "继续/修改");
const subtreeRoot = ui.state.snapshot.sessions.find((s) => s.sessionId === "pane-1");
const peerRoot = ui.state.snapshot.sessions.find((s) => s.sessionId === "pane-2");
Object.assign(subtreeRoot, { rootSessionId: "pane-1", parentSessionId: "hub-master", depth: 1, dispatchBudget: { used: 5, limit: 16 } });
Object.assign(peerRoot, { rootSessionId: "pane-2", parentSessionId: "hub-master", depth: 1, dispatchBudget: { used: 1, limit: 9 } });
const child = session("nested-child", { masterSessionId: "hub-master", rootSessionId: "pane-1", parentSessionId: "pane-1", depth: 2, status: "running" });
ui.state.snapshot.sessions.push(child); ui.render();
await ui.handleHubAction({ dataset: { hubAction: "step", stepKey: "pane-1:turn-1" } });
assert($("hub-board").innerHTML.includes("派发 5/16") && $("hub-board").innerHTML.includes("hub-descendants"));
assert(!$("hub-board").querySelector(".vr-round-heading").querySelector(".hub-node-budget"));
assert($("hub-board").querySelector(".vr-inspector").querySelector(".hub-node-budget"));
await ui.handleHubAction({ dataset: { hubAction: "step", stepKey: "pane-2:turn-2" } });
assert($("hub-board").innerHTML.includes("派发 1/9"));
await ui.handleHubAction({ dataset: { hubAction: "step", stepKey: "pane-1:turn-1" } });
assert.equal(($("list-items").innerHTML.match(/class="session-row compact-session-row chain-card/g) || []).length, 1, "different subtree roots retain their master group");
subtreeRoot.dispatchBudget.limit = 5; ui.render();
assert($("hub-board").innerHTML.includes("追加 8 个额度"));
const stopButton = { dataset: { hubAction: "stop", id: "pane-1" } };
await ui.handleHubAction(stopButton);
assert(!stopButton.dataset.confirm);
assert(requests.some((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).sessionId === "pane-1" && JSON.parse(r.body).type === "stop"));
await ui.handleHubAction({ dataset: { hubAction: "add-budget", id: subtreeRoot.sessionId } });
assert.equal(subtreeRoot.dispatchBudget.limit, 13);
assert.equal(peerRoot.dispatchBudget.limit, 9);
ui.state.snapshot.sessions = ui.state.snapshot.sessions.filter((s) => ![old.sessionId, normal.sessionId, child.sessionId].includes(s.sessionId));
master.provider = "claude"; delete master.masterCaller; master.sessionRole = "master"; master.status = "completed"; master.questionInfo = null;
delete subtreeRoot.dispatchBudget; delete peerRoot.dispatchBudget;
ui.applySettingsTab("general");
assert.equal(ui.state.settingsTab, "general");
assert(!$("settings-pane-general").classList.contains("hidden") && $("settings-pane-providers").classList.contains("hidden") && !$("btn-save-general").classList.contains("hidden"));
const general = html.match(/<section id="settings-pane-general"[\s\S]*?(?=<section id="settings-pane-providers")/)[0];
assert(general.includes('id="settings-conflict-policy"') && !general.includes('id="settings-default-provider"'));
for (const id of ["settings-dispatch-allow", "settings-dispatch-budget", "settings-dispatch-depth"]) assert(general.includes(`id="${id}"`));
assert.equal($("settings-dispatch-allow").checked, true);
assert.equal(Number($("settings-dispatch-budget").value), 16);
assert.equal(Number($("settings-dispatch-depth").value), 3);
assert.equal((html.match(/id="settings-conflict-policy"/g) || []).length, 1);
console.log("PASS stage 2 UI: external master; tagged question presentation across all rounds; normal questions remain amber; stage status and flat task cards; optional lineage/budget; history has no split trigger; general contains conflict policy without global default; compact sidebar");
subtreeRoot.status = "running"; delete ui.state.stopping[subtreeRoot.sessionId]; delete ui.state.stopCooldown[subtreeRoot.sessionId];
await ui.handleHubAction({ dataset: { workspaceView: "live" } }); await settle();
const panes = ui.state.livePanes;
assert.equal(panes.length, 3); assert.equal(ui.state.viewMode, "live");
assert.equal($("live-grid").children.length, 3); assert.equal($("live-grid").dataset.count, "3");
assert(panes.every((pane) => ["etag", "inFlight", "seq", "autoFollow", "session"].every((key) => Object.hasOwn(pane, key))));
assert(panes.every((pane) => !["hub-master", "pane-4"].includes(pane.sessionId)));
const untouched = panes[1], node = untouched.element, body = node.querySelector(".live-pane-scroll");
body.scrollTop = 13; untouched.autoFollow = false;
const previousEtag = untouched.etag, previousStream = node.querySelector(".live-pane-stream").children[0];
paneUnchanged.add(untouched.sessionId);
await ui.pollPanes();
assert.equal(untouched.etag, previousEtag); assert.equal(untouched.element, node); assert.equal(body.scrollTop, 13);
assert.equal(node.querySelector(".live-pane-stream").children[0], previousStream);
paneUnchanged.clear();
paneDeferred = new Map(); const polling = ui.pollPanes();
await settle(); assert.equal(paneDeferred.size, 3);
const requestCount = requests.length;
await ui.pollPanes(); assert.equal(requests.length, requestCount, "inFlight suppresses duplicate pane requests");
const closing = panes[0]; ui.setPanes(panes.filter((pane) => pane !== closing));
for (const [id, resolve] of paneDeferred) resolve(response({ session: fixtureRows.find((s) => s.sessionId === id), etag: `next-${id}` }));
paneDeferred = null; await polling;
assert.equal(closing.etag.startsWith("next-"), false, "removed panes ignore their in-flight response");
ui.renderLiveWorkspace();
const orphan = new Element(); orphan.className = "live-pane"; $("live-grid").appendChild(orphan);
ui.renderLiveWorkspace(); assert(!$("live-grid").children.includes(orphan));
ui.selectSession("pane-3", { direct: true }); await settle();
assert($("detail-alert").innerHTML.includes('data-hub-action="resolve-waiting"'));
const resolveAt = requests.length;
await ui.handleHubAction({ dataset: { hubAction: "resolve-waiting", id: "pane-3" } }); await settle();
assert.deepEqual(JSON.parse(requests.slice(resolveAt).find((r) => r.path === "/api/session/resolve-waiting").body), { sessionId: "pane-3" });
assert($("detail-alert").classList.contains("hidden"));
for (const count of [2, 3]) {
  const masterSessionId = `group-${count}`;
  fixtureRows.push(session(masterSessionId, { sessionRole: "master", masterSessionId }),
    session(`${masterSessionId}-wait`, { masterSessionId, runId: "new", status: "waiting_input", createdAtMs: 1 }),
    session(`${masterSessionId}-old`, { masterSessionId, runId: "old", status: "waiting_input", createdAtMs: 0 }),
    ...Array.from({ length: count - 1 }, (_, n) => session(`${masterSessionId}-${n}`, { masterSessionId, runId: "new", status: "running", createdAtMs: 2 + n })));
  await ui.pollList(true); ui.selectSessionGroup(masterSessionId); await settle();
  assert.equal(ui.state.livePanes.length, 0); assert.equal($("live-grid").querySelectorAll(".live-pane").length, 0);
  assert.equal(ui.liveSessions().length, count);
  await ui.handleHubAction({ dataset: { workspaceView: "live" } }); await settle();
  assert.equal(ui.state.livePanes.length, count); assert.equal($("live-grid").children.length, count);
  assert.equal(ui.state.livePanes[0].sessionId, `${masterSessionId}-wait`);
  const preserved = [...ui.state.livePanes]; ui.selectSession(`${masterSessionId}-0`); await settle();
  assert(preserved.every((pane) => ui.state.livePanes.includes(pane)));
}
const freshQuota = ui.renderQuotaPanelHtml([{ provider: "claude", family: "Claude", usedPct: 20, window: "5h", observedAtMs: Date.now() - 600_000, windowReset: false }]);
assert(freshQuota.includes("同步") && freshQuota.includes("随每次 CLI 对话自动更新") && !freshQuota.includes("is-stale"));
fixtureRows = [session("only-one", {})]; boot("?sessionId=only-one"); await settle(); window.__testUi.selectSessionGroup("only-one");
assert.equal(window.__testUi.state.viewMode, "single");
assert(!ids.has("workspace-toolbar") && $("btn-back-hub").classList.contains("hidden"));
fixtureRows = [session("standalone-worker", { rootSessionId: "standalone-worker", parentSessionId: null, depth: 1, dispatchBudget: { used: 1, limit: 16 } }),
  session("standalone-descendant", { masterSessionId: "standalone-worker", rootSessionId: "standalone-worker", parentSessionId: "standalone-worker", depth: 2 })];
boot("?sessionId=standalone-worker"); await settle(); window.__testUi.selectSessionGroup("standalone-worker");
assert($("hub-board").querySelector('[data-master-id="standalone-worker"]'));
assert($("hub-board").innerHTML.includes("standalone-descendant"));
console.log("PASS live UI: automatic panes for the selected task, waiting-first ordering, queue/master exclusions, incremental DOM/scroll, concurrent GETs, removed-response guards and cross-workspace cleanup");

// Stage 4: experimental provider controls and permission upgrade are registry driven.
fixtureRows = [session("denied-generic", { provider: "opencode", status: "completed", activeTurnId: "denied-turn", turns: [{ turnId: "denied-turn", status: "completed", userMessage: "original network check", permissionMode: "ask", finalMessage: "permission denied" }], deniedActions: [{ tool_name: "bash", tool_input: { command: "curl https://fixture.invalid" }, reason: "permission denied" }] })];
boot("?sessionId=denied-generic"); await settle();
assert($("detail-denied-actions").innerHTML.includes("被拒绝的操作"));
assert($("detail-denied-actions").innerHTML.includes("以完全访问重试本轮"));
const turboBtn = new Element(); turboBtn.dataset = { action: "sandbox-retry", sessionId: "denied-generic", turnId: "denied-turn" };
await listeners.click({ target: turboBtn, stopPropagation() {} }); await settle();
assert.equal(JSON.parse(requests.filter((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "send").at(-1).body).retryTurnId, "denied-turn");
await window.__testUi.loadSettingsData();
for (const id of ["opencode", "pi", "dsh"]) window.__testUi.state.settings.providers[id] = { ...window.__testUi.state.settings.providers[id], enabled: true };
await window.__testUi.loadProviderRegistry(true);
window.__testUi.renderSettingsProviders(); window.__testUi.populateProviderChoices();
assert($("settings-cli-table").innerHTML.includes('aria-checked="true"'));
assert($("provider-filters").innerHTML.includes("opencode") && $("provider-filters").innerHTML.includes("dsh"));
assert($("settings-providers-body").querySelector('[data-zone="dsh"]'));
assert($("settings-providers-body").innerHTML.includes("allowSessionLogUpload"));
assert($("new-provider").options.some((option) => option.value === "opencode"));
for (const id of ["opencode", "pi", "dsh"]) window.__testUi.state.settings.providers[id].enabled = false;
await window.__testUi.loadProviderRegistry(true); window.__testUi.populateProviderChoices();
assert(!$("new-provider").options.some((option) => option.value === "opencode"));
console.log("PASS stage4 UI: per-driver enabled visibility on/off; dsh preview/upload switch; generic deniedAction and immediate turbo resume");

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
window.__testUi.selectSession("worktree-ui", { direct: true }); await settle();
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
window.__testUi.selectSessionGroup("worktree-master"); await settle(); await window.__testUi.handleHubAction({ dataset: { workspaceView: "hub" } }); await settle();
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
await window.__testUi.selectSession("worktree-ui", { direct: true }); await settle();
assert($("detail-worktree").innerHTML.includes("已重新创建工作树"));
assert(!$("detail-worktree").innerHTML.includes("已放弃并删除工作树及分支"));

allInstallProviders = true;
cliAuthFixture = Object.fromEntries(PROVIDER_IDS.map((id) => [id, { status: "missing", installed: false, summary: `未安装 ${id}`, detail: "请安装后重新检测", requirements: [{ label: "可执行文件", ok: false }] }]));
boot(); await settle();
await window.__testUi.loadSettingsData();
await window.__testUi.loadProviderRegistry(true);
window.__testUi.renderSettingsProviders();
assert.equal($("settings-providers-body").querySelectorAll(".provider-zone-card").length, 7);
for (const id of PROVIDER_IDS) {
  assert($("settings-cli-table").innerHTML.includes(`data-provider="${id}"`));
  window.__testUi.applySettingsTab(id); await settle();
  assert.equal(window.__testUi.state.settingsTab, "providers");
  assert.equal(window.__testUi.state.settingsDetail, id);
  assert(!$("cli-detail-drawer").classList.contains("hidden"));
  const guide = window.__testUi.renderInstallGuideHtml(id);
  const install = getDescriptor(id).install;
  assert(guide.includes(install.docsUrl)); assert(guide.includes("重新检测") && guide.includes("安装后如何生效"));
  assert(guide.includes("✗") && guide.includes(getDescriptor(id).binEnv));
  assert(guide.includes('data-action="copy"'));
}
assert(!$("new-provider").options?.some((option) => option.value === "dsh"), "viewing install guides does not enable experimental drivers");
await window.__testUi.loadSettingsData();
for (const id of ["opencode", "pi", "dsh"]) window.__testUi.state.settings.providers[id] = { ...window.__testUi.state.settings.providers[id], enabled: true };
await window.__testUi.loadProviderRegistry(true); window.__testUi.populateProviderChoices();
for (const id of PROVIDER_IDS) {
  $("new-provider").value = id;
  for (const status of ["missing", "version-unmet", "unauthenticated", "ok"]) {
    window.__testUi.state.cliAuth[id] = { status, summary: `${id} ${status}`, detail: "安装/认证引导", version: "1.0.0", requirements: [{ label: "已检测要求", ok: status === "ok" }] };
    window.__testUi.populateNewChatControlsForProvider(id);
    assert.equal($("btn-start-session").disabled, ["missing", "version-unmet"].includes(status), `${id}/${status}`);
    assert(!ids.has("new-auth-hint"));
  }
}
const installCopy = new Element(); installCopy.dataset = { action: "copy", text: getDescriptor("pi").install.commands[0].command };
await listeners.click({ target: installCopy, stopPropagation() {} }); await settle();
assert(copiedTexts.includes(installCopy.dataset.text));
$("new-provider").value = "codex";
window.__testUi.state.cliAuth.codex = { status: "missing", summary: "未安装 Codex" }; window.__testUi.syncNewSessionAvailability();
assert($("btn-start-session").disabled);
cliAuthFixture = { codex: { status: "ok", summary: "已授权", requirements: [{ label: "可执行文件", ok: true }] } };
const redetect = new Element(); redetect.dataset = { action: "refresh-cli-auth", provider: "codex" };
await listeners.click({ target: redetect }); await settle();
assert(!$("btn-start-session").disabled); assert.equal(window.__testUi.state.cliAuth.codex.status, "ok");
assert(requests.some((request) => { const url = new URL(request.path, "http://fixture.invalid"); return url.pathname === "/api/cli-auth" && url.searchParams.get("force") === "1" && url.searchParams.get("provider") === "codex"; }));
await window.__agentBridgeNewSession(); await settle();
window.__testUi.state.cliAuth.claude = { status: "unauthenticated", summary: "原生未登录" };
$("new-provider").value = "custom:fixture-custom:claude"; window.__testUi.populateNewChatControlsForProvider($("new-provider").value);
assert(!$("btn-start-session").disabled, "configured custom API Key does not need native login");
window.__testUi.state.cliAuth.claude.status = "missing"; window.__testUi.syncNewSessionAvailability();
assert($("btn-start-session").disabled, "custom credentials still require the executable");
window.__testUi.state.cliAuth.claude.status = "warn"; window.__testUi.syncNewSessionAvailability();
assert(!$("btn-start-session").disabled, "an unknown probe does not add a default restriction");
console.log("PASS install UI: all six settings entries open while missing; requirements/commands/copy/docs/activation; four states, start disabled only when the CLI cannot run; settings guidance; re-detection enables start; custom API Key and unknown state remain open");

// Audit B4/O3: exercise the real split renderer while the API etag stays fixed.
fixtureRows = [{ ...bridge(), masterSessionId: "audit-master", sessionId: "audit-pane", status: "running", turns: [{ turnId: "audit-turn", status: "completed",
  userMessage: "long prompt ".repeat(100), finalMessage: "done", steps: [
    { id: "audit-command", kind: "commandExecution", label: "pwd", detail: "pwd", outputPreview: "command output", status: "completed" },
    { id: "audit-command-2", kind: "commandExecution", label: "ls", detail: "ls", outputPreview: "file list", status: "completed" },
  ] }] }];
boot("?sessionId=audit-pane"); await settle();
const auditUi = window.__testUi;
await auditUi.handleHubAction({ dataset: { workspaceView: "live" } }); await settle();
const auditPane = auditUi.state.livePanes[0];
for (const [action, field, value] of [
  ["toggle-turn", "turnKey", "audit-pane:audit-turn"],
  ["toggle-prompt", "promptKey", "audit-pane:audit-turn"],
  ["toggle-group", "groupKey", "audit-pane:audit-turn:group-commandExecution-0"],
  ["toggle-action", "key", "audit-pane:audit-turn:audit-command"],
]) {
  auditPane.renderedEtag = auditPane.etag;
  auditPane.element.querySelector(".live-pane-stream").innerHTML = "";
  const button = new Element(); button.dataset = { action, [field]: value };
  await listeners.click({ target: button }); await settle();
  assert(auditPane.element.querySelector(".live-pane-stream").children.length > 0, `${action} must render even with unchanged etag`);
}
fixtureRows[0].status = "running"; auditPane.session.status = "running";
await auditUi.handleHubAction({ dataset: { hubAction: "stop", id: "audit-pane" } });
auditUi.renderLiveWorkspace(); auditUi.renderLiveWorkspace();
assert(!auditPane.element.querySelector(".live-pane-head").innerHTML.includes("is-confirming"));
const interruptCount = requests.filter((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "stop").length;
await auditUi.handleHubAction({ dataset: { hubAction: "stop", id: "audit-pane", confirm: "1" } });
assert.equal(requests.filter((r) => r.path === "/api/sessions/command" && JSON.parse(r.body).type === "stop").length, interruptCount, "repeat stop is ignored during the stopping/cooldown interval");

auditListDeferred = [];
const auditPoll = auditUi.pollList(); await settle();
await auditUi.pollList(true); await auditUi.pollList(true);
assert.equal(auditListDeferred.length, 1);
auditListDeferred[0].resolve(response({ unchanged: true })); await settle();
assert.equal(auditListDeferred.length, 2); assert(!auditListDeferred[1].path.includes("etag="));
auditListDeferred[1].resolve(response({ unchanged: true })); auditListDeferred = null; await auditPoll;
assert.equal(auditUi.state.listPendingForce, false); assert.equal(auditUi.state.listInFlight, false);
console.log("PASS audit B4 UI: all four split toggles render at unchanged etag; stop buttons execute once without confirmation and ignore repeated clicks; overlapping force polls coalesce and resend");

allInstallProviders = true;
await auditUi.loadSettingsData();
for (const id of ["opencode", "pi", "dsh"]) auditUi.state.settings.providers[id] = { ...auditUi.state.settings.providers[id], enabled: false };
await auditUi.loadProviderRegistry(true); auditUi.renderSettingsProviders(); auditUi.populateProviderChoices();
assert(!$("new-provider").options.some((option) => ["opencode", "pi", "dsh"].includes(option.value)));
assert.equal($("settings-cli-table").querySelectorAll(".cli-provider").length, 7);
auditUi.state.settings.providers.pi.enabled = true;
await auditUi.loadProviderRegistry(true); auditUi.renderSettingsProviders();
auditUi.populateProviderChoices(); assert($("new-provider").options.some((option) => option.value === "pi"));
auditUi.state.settings.providers.pi.enabled = false;
$("new-provider").value = "pi"; auditUi.state.settingsLoaded = true;
await window.__agentBridgeNewSession(); assert.equal($("new-provider").value, "codex");
for (const profile of Object.values(auditUi.state.settings.providers)) profile.enabled = false;
await auditUi.loadProviderRegistry(true); auditUi.populateProviderChoices(); auditUi.syncNewSessionAvailability();
assert(!$("new-provider-empty").classList.contains("hidden")); assert($("btn-start-session").disabled);
auditUi.state.cliAuth = { codex: { installed: true, status: "version-unmet" } }; auditUi.syncNewSessionAvailability();
assert(!$("new-provider-empty").innerHTML.includes('data-action="enable-detected-driver"'));
auditUi.state.cliAuth.codex.status = "ok"; auditUi.syncNewSessionAvailability();
assert($("new-provider-empty").innerHTML.includes("检测到本机已安装"));
const enableDetected = $("new-provider-empty").querySelector('[data-action="enable-detected-driver"]');
assert(enableDetected && !auditUi.state.settings.providers.codex.enabled, "detected CLIs stay off until clicked");
enableProbeStatus = "ok"; await listeners.click({ target: enableDetected }); await settle();
assert(auditUi.state.settings.providers.codex.enabled);
for (const profile of Object.values(auditUi.state.settings.providers)) profile.enabled = false;
auditUi.state.cliAuth = Object.fromEntries(Object.keys(auditUi.state.settings.providers).map((id) => [id, { installed: false, status: "missing" }]));
auditUi.syncNewSessionAvailability(); assert($("new-provider-empty").innerHTML.includes("安装一个 CLI 即可开始"));
auditUi.state.cliAuth = {}; cliAuthFixture = false;
await auditUi.loadCliAuth({ all: true }); cliAuthFixture = null;
assert($("new-provider-empty").innerHTML.includes("安装一个 CLI 即可开始") && !$("new-provider-empty").innerHTML.includes("正在检测本机 CLI"));
console.log("PASS clean Mac UI: executable path saved; Node/Git info; broken MCP repair; first-use detection stays off until explicit enable and shows install entries");
console.log("PASS provider settings UI: per-driver enabled choices; six-driver overview and configuration drawer; disabled last choice falls back and all-off blocks new sessions");

fixtureRows[0].status = "completed"; auditPane.session.status = "completed";
const sharedIsolation = { worktree: "/fixture/shared-audit", branch: "clef/audit", baseBranch: "main", diff: { files: ["one"], shortstat: "one change" } };
fixtureRows[0].isolation = sharedIsolation;
fixtureRows.push({ ...fixtureRows[0], sessionId: "audit-duplicate" }, { ...fixtureRows[0], sessionId: "audit-missing", isolation: { ...sharedIsolation, worktree: "/fixture/missing-audit" } });
auditUi.state.snapshot.sessions = fixtureRows; auditUi.state.canvas = "detail";
auditUi.state.masterSessionId = ""; auditUi.state.selectedId = "audit-pane";
for (const row of fixtureRows) row.masterSessionId = "audit-master";
auditMissingDetails.add("audit-missing");
auditUi.renderHubBoard(fixtureRows[0]);
assert(!$("hub-board").querySelector('[data-hub-action="diff"]'));
auditWorktreeSummary = { branch: "clef/audit", baseBranch: "main", files: Array.from({ length: 20 }, (_, n) => `file-${n}`),
  unmergedCommits: Array.from({ length: 20 }, (_, n) => `commit-${n}`), changedFiles: Array.from({ length: 20 }, (_, n) => `changed-${n}`) };
let auditConfirmation = ""; window.confirm = (message) => { auditConfirmation = message; return false; };
await auditUi.handleHubAction({ dataset: { hubAction: "merge", id: "audit-pane" } });
for (const prefix of ["file", "commit", "changed"]) { assert(auditConfirmation.includes(`${prefix}-11`)); assert(!auditConfirmation.includes(`${prefix}-12`)); }
assert(auditConfirmation.includes("另有 8 项")); auditWorktreeSummary = null;
const deleteAuditPane = new Element(); deleteAuditPane.dataset = { action: "delete-session", id: "audit-pane" }; deleteAuditPane.classList.add("confirming");
await listeners.click({ target: deleteAuditPane, stopPropagation() {} }); await settle();
assert(!auditUi.state.livePanes.some((pane) => pane.sessionId === "audit-pane"));
assert(!$("live-grid").children.includes(auditPane.element));
const styles = readFileSync(new URL("../monitor/styles.css", import.meta.url), "utf8");
assert(styles.includes(".send-btn.is-stopping"));
for (const selector of [".live-workspace", ".live-pane", ".live-pane-head"]) {
  const rule = styles.slice(styles.indexOf(`${selector} {`)).split("}")[0]; assert(rule.includes("var(--board-"), selector);
}
assert(styles.includes("--board-pane-bg: #1a1c20"));
console.log("PASS audit O3/B4 UI: removed hub diff entry; 12-item confirmation summaries; deleting removes pane; existing selectors use dark variables with light fallbacks");

// The installer UI must confirm a registered method before posting a task.
boot(); await settle(); await window.__testUi.loadSettingsData();
const installUi = window.__testUi;
$("detail-settings").appendChild($("settings-cli-table"));
installUi.state.canvas = "settings"; installUi.renderSettingsProviders();
enableProbeStatus = "missing";
await $("settings-cli-table").querySelector('[data-cli-action="enable"][data-provider="opencode"]').emit("click"); await settle();
assert.equal(installUi.state.settings.providers.opencode.enabled, false);
assert.equal($("settings-cli-table").querySelectorAll(".cli-inline").length, 0);
const installDialog = $("cli-install-dialog"); $("detail-settings").appendChild(installDialog);
assert(installDialog.open && installDialog.innerHTML.includes(getDescriptor("opencode").install.commands[0].command));
const tasksBeforeConfirm = requests.filter((request) => request.path === "/api/providers/install").length;
const methodSelect = installDialog.querySelector("#cli-install-method"); methodSelect.value = "script"; await methodSelect.emit("change");
assert(installDialog.innerHTML.includes("官方远程脚本") && installDialog.innerHTML.includes("继续安装"));
assert.equal(requests.filter((request) => request.path === "/api/providers/install").length, tasksBeforeConfirm);
await installDialog.querySelector('[data-cli-action="start-task"]').emit("click"); await settle();
const installBody = JSON.parse(requests.filter((request) => request.path === "/api/providers/install").at(-1).body);
assert.deepEqual(installBody, { provider: "opencode", methodId: "script", action: "install", enableAfter: true });
assert(!Object.hasOwn(installBody, "command"));
assert(installDialog.innerHTML.includes("fixture live install log"));
installUi.state.cliDialogOpen = false; installUi.renderCliDialog(); await installUi.loadProviderTasks();
assert(!installDialog.open, "background polling does not reopen a dismissed dialog");
await $("detail-settings").listeners.click({ target: Object.assign(new Element(), { dataset: { cliAction: "task", provider: "opencode" } }) });
assert(installDialog.open && installDialog.innerHTML.includes("fixture live install log"));
await installDialog.querySelector('[data-cli-action="cancel-task"]').emit("click"); await settle();
assert.equal(providerTasks[0].state, "cancelled"); assert(installDialog.innerHTML.includes("任务已取消"));
providerTasks = []; installUi.state.cliTasks = [];
enableProbeStatus = "unauthenticated";
await $("settings-cli-table").querySelector('[data-cli-action="enable"][data-provider="opencode"]').emit("click"); await settle();
assert(installUi.state.settings.providers.opencode.enabled);
assert(installUi.state.cliAuth.opencode.status === "unauthenticated");
assert(!source.includes("docs/design/") && !styles.includes("docs/design/"));
for (const token of ["--cli-blue: #2563eb", "--cli-blue: #74a7ff", "width: 660px"]) assert(styles.includes(token));
console.log("PASS unified CLI interaction: failed enable stays off; modal confirmation; registered-ID execution; logs/reentry/cancel; authenticated settings and themes");

cliAuthDeferred = [];
const staleProbe = installUi.loadCliAuth({ provider: "opencode" });
const freshProbe = installUi.loadCliAuth({ provider: "opencode", force: true });
cliAuthDeferred[1](response({ ok: true, auth: { opencode: { status: "ok", summary: "fresh probe" } } }));
await freshProbe;
cliAuthDeferred[0](response({ ok: true, auth: { opencode: { status: "missing", summary: "stale probe" } } }));
await staleProbe; cliAuthDeferred = null;
assert.equal(installUi.state.cliAuth.opencode.status, "ok");

}

// A newer page must tolerate a desktop binary that predates automatic actions.
{
  boot(); await settle();
  const ui = window.__testUi;
  unsupportedBridgeActions.add("getWindowState"); unsupportedBridgeActions.add("updateBadge"); unsupportedBridgeActions.add("notify");
  $("desktop-feedback").classList.add("hidden");
  const from = calls.length;
  await Promise.all(Array.from({ length: 5 }, () => ui.desktopCall("getWindowState")));
  for (let i = 0; i < 3; i++) {
    await ui.desktopCall("getWindowState"); await ui.desktopCall("updateBadge", { running: i, waitingHigh: 0 }); await ui.desktopCall("notify", { sessionId: bridgeID, title: "完成", body: "原创便签" });
  }
  for (const action of unsupportedBridgeActions) assert.equal(calls.slice(from).filter(call => call.action === action).length, 1, action + " is probed once, including concurrent requests");
  assert($("desktop-feedback").classList.contains("hidden"), "background bridge failures are silent");
  const attention = turnId => ({ notificationsEnabled: true, sessions: [{ sessionId: bridgeID, title: "原创便签", attention: { turnId, reason: "completed", atMs: 100 }, readAtMs: 0 }] });
  foregroundWindow = true; let before = requests.length;
  await ui.notifyAttention(attention("legacy-foreground"));
  assert(!requests.slice(before).some(r => r.body && JSON.parse(r.body).type === "notification-claim"), "hasFocus fallback suppresses foreground notifications");
  foregroundWindow = false; before = requests.length;
  await ui.notifyAttention(attention("legacy-background"));
  assert(requests.slice(before).some(r => r.body && JSON.parse(r.body).targetId === "legacy-background"), "hasFocus fallback detects background attention");
  foregroundWindow = true; document.hidden = true; before = requests.length;
  await ui.notifyAttention(attention("legacy-hidden"));
  assert(requests.slice(before).some(r => r.body && JSON.parse(r.body).targetId === "legacy-hidden"), "hidden document is never foreground");
  assert($("desktop-feedback").classList.contains("hidden"));
  unsupportedBridgeActions.add("openTerminal");
  await ui.desktopCall("openTerminal", { sessionId: bridgeID }); await ui.desktopCall("openTerminal", { sessionId: bridgeID });
  assert.equal(calls.slice(from).filter(call => call.action === "openTerminal").length, 1);
  assert.equal($("desktop-feedback").textContent, "桌面应用版本较旧，请更新 Clef 应用");
  unsupportedBridgeActions.clear(); foregroundWindow = true; document.hidden = false;
  console.log("PASS legacy desktop bridge: silent automatic failures, one probe/action, focus/visibility notification fallback and readable user-action feedback");
}
{
  const ui = window.__testUi, now = Date.now(), turnStart = now - 15 * 60000;
  const empty = { id: "encrypted", kind: "reasoning", status: "completed", detail: "", durationMs: 14700 };
  const completed = ui.renderFlowItem(empty, "feedback");
  assert(completed.includes("14.7 秒") && !/thinking-toggle|thinking-chevron|thinking-detail|aria-expanded/.test(completed));
  const live = ui.renderFlowItem({ ...empty, status: "running", startedAtMs: now - 2000 }, "feedback");
  assert(live.includes("正在思考") && !/thinking-summary|thinking-detail|thinking-chevron/.test(live));
  assert(ui.renderFlowItem({ ...empty, detail: "先核对原创便签。" }, "feedback").includes("thinking-chevron"));
  const session = { status: "running", turnStartedAtMs: turnStart, turns: [{ status: "running", steps: [empty] }] };
  assert.equal(ui.runStatusLabel(null, session), "进行中");
  assert.equal(ui.runStatusLabel({ kind: "thinking", startedAtMs: turnStart }, session), "进行中");
  const reasoning = { kind: "thinking", id: "active", status: "running", startedAtMs: now - 2000 };
  const status = ui.renderLiveStatusRow(reasoning, session, turnStart);
  assert(status.includes("正在思考") && status.includes('data-start="' + reasoning.startedAtMs + '"') && !status.includes('data-start="' + turnStart + '"'));
  assert(ui.runStatusLabel({ kind: "commandExecution", label: "ls -la", status: "running" }, session).startsWith("正在执行"));
  console.log("PASS reasoning states: empty blocks are labels, actual reasoning uses its own clock, gaps and commands never use whole-turn thinking time");
}
