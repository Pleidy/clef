#!/usr/bin/env node
// Real mobile shell and session handoff. Only the monitor responses are fixtures.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPipeChrome } from "./fixtures/chrome-pipe.mjs";

const output = mkdtempSync(join(tmpdir(), "clef-mobile-home-"));
const monitor = new URL("../monitor/", import.meta.url);
const design = new URL("../docs/design/mobile/home/", import.meta.url);
const approvalImage = new URL("../_archive/v1/_render/approval-reference.png", design);
const panels = existsSync(design) && existsSync(approvalImage)
  ? readdirSync(design).filter(name => /^home-\d\d-.*\.png$/.test(name)).sort() : [];
if (!panels.length) console.log("SKIP mobile home design references unavailable, using the bundled icon for upload checks");
const reference = readFileSync(panels.length ? approvalImage : new URL("favicon.png", monitor));
const now = new Date().setHours(15, 42, 24, 0);
const model = "gpt-6.2-sol", project = "Clef", title = "整理发布前检查";
const question = "发布说明要加入设置迁移步骤吗？";
const prompt = "复核窄屏审批卡\n参考附图，检查 390 pt 下的审批说明。\n确认两个操作按钮均能完整显示。";
const computerName = "工作室 MacBook Pro";
const me = { ok: true, computerName, entry: { kind: "lan" }, device: { id: "phone", readOnly: false } };
const providers = ["codex", "claude", "antigravity", "opencode"].map((id, i) =>
  ({ id, label: ["Codex", "Claude Code", "Antigravity", "OpenCode"][i], enabled: i !== 3 }));
const models = ["跟随 CLI 默认", "GPT-6.1-Sol", "GPT-6.2-Sol", "GPT-6.2-Astra", "GPT-6-Astra"].map((label, i) =>
  ({ label, id: i ? label.toLowerCase() : "", efforts: ["low", "medium", "high", "xhigh", "ultra", "max"] }));
const catalog = {
  codex: { models, mode: "native_env", modelProfiles: [{ id: "default", model, effort: "max", permissionMode: "full-access", fast: false }] },
  claude: { models: [{ id: "opus", label: "Opus", efforts: ["high"] }], modelProfiles: [{ id: "default", model: "opus", effort: "high", permissionMode: "ask" }] },
};
const auth = { codex: { status: "ok" }, claude: { status: "ok" }, antigravity: { status: "ok" }, opencode: { status: "missing" } };
function session(sessionId, name, project, provider, status, seconds, label, lastPreview = label) {
  const turnStartedAtMs = now - seconds * 1000;
  return { sessionId, title: name, source: "bridge", sessionRole: "master", masterSessionId: sessionId, activeTurnId: sessionId,
    createdAtMs: turnStartedAtMs, updatedAtMs: now, turnStartedAtMs, status, provider, project, projectLabel: project,
    projectRoot: "/work/" + project, projectRootExists: true, lastPreview, currentStep: { label }, pendingApprovals: [],
    ...(status === "completed" || status === "failed" ? { completedAtMs: now, lastDurationMs: seconds * 1000 } : {}) };
}
const release = { ...session("release", title, project, "codex", "running", 684, "汇总发布检查结果"),
  runId: "release-run", model: "GPT-6.2-Sol", effort: "max", permissionMode: "full-access" };
const docs = { ...session("docs", "核对文档与迁移说明", project, "claude", "completed", 312, "已完成"),
  masterSessionId: "release", sessionRole: "worker", runId: release.runId, createdAtMs: now - 564000, updatedAtMs: now - 252000 };
const verify = { ...session("verify", "核对发布验证项", project, "codex", "running", 166, "比对发布测试清单", "已核对 8 项发布验证。"),
  masterSessionId: "release", sessionRole: "worker", runId: release.runId, roleLabel: "发布验证" };
const run = { runId: release.runId, masterSessionId: "release", sessionIds: ["docs", "verify"], title, createdAtMs: release.createdAtMs, updatedAtMs: now, status: "running" };
const approve = { ...session("approval", "排查训练记录重复同步", "goRun", "claude", "waiting_input", 374, "申请读取本机同步日志"),
  pendingApprovals: [{ reason: "等待批准读取日志", displayCommand: "logs/training-sync.log" }] };
const failed = session("foldable", "适配折叠屏导航", "app-harmonyos", "antigravity", "failed", 275, "展开态导航校验失败");
const sync = session("sync", "优化跑步记录同步", "goRun", "codex", "running", 504, "复核断点续传", "已定位网络恢复后的续传入口。");
const diagnostics = session("diagnostics", "梳理诊断导出字段", project, "codex", "running", 264, "对照会话与运行日志", "已核对会话 ID 和执行端字段。");
const contrast = session("contrast", "修正深色主题对比度", "app-harmonyos", "antigravity", "completed", 378, "统一列表与导航的文字对比度");
const layout = session("layout", "调整独立应用设置布局", project, "codex", "completed", 582, "对齐设置分栏和按钮间距");
const home = [release, docs, verify, approve, failed, sync, diagnostics, contrast, layout];
home.forEach((s, i) => { s.updatedAtMs = now - i * 1000; });
const turn = (turnId, label, ago, duration, summary) => ({ turnId, label, runId: run.runId, startedAtMs: now - ago * 1000, status: duration ? "completed" : "running",
  ...(duration ? { completedAtMs: now + (duration - ago) * 1000, durationMs: duration * 1000 } : {}), summary });
const request = { ...turn("release", "确认设置迁移步骤", 3), status: "waiting_input", questionInfo: { question, riskLevel: "high" } };
const turns = {
  release: [turn("split", "拆分发布前检查", 684, 90), request],
  docs: [turn("docs", docs.title, 564, 312, "已核对发布说明和迁移文档的版本号。")],
  verify: [turn("verify", verify.title, 166)],
};
const archiveTime = new Date(2026, 11, 8, 10, 42).getTime();
const archived = { ...session("old", "整理旧版路由配置", "app-harmonyos", "antigravity", "completed", 392, "已完成"),
  archived: true, runId: "old-run", createdAtMs: archiveTime - 392000, recordUpdatedAtMs: archiveTime + 60000, completedAtMs: archiveTime };
const oldChild = { ...archived, title: "确认迁移映射", sessionRole: "worker", sessionId: "old-child", provider: "codex" };
const oldRun = { runId: "old-run", masterSessionId: "old", sessionIds: ["old-child"], status: "archived", title: archived.title, createdAtMs: archived.createdAtMs,
  completedAtMs: archiveTime, updatedAtMs: archiveTime, summary: "整理 12 条旧路由，确认 2 条兼容映射，并记录在迁移文档中。" };
for (const [i, s] of [archived, oldChild].entries()) turns[s.sessionId] = [{ turnId: s.sessionId, runId: oldRun.runId, startedAtMs: archiveTime - (i ? 152 : 392) * 1000,
  durationMs: i ? 152000 : 186000, status: "completed", label: i ? s.title : "梳理旧路由引用" }];

const clients = new Set(), posts = [], uploads = [];
let snapshot = { sessions: home, runs: [run] }, started, holdRefresh, releaseRefresh;
function publish(type = "list", data = { snapshot }) {
  for (const client of clients) client.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}
const server = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://localhost");
  const send = (data, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
  };
  if (!pathname.startsWith("/m/api/")) {
    if (!pathname.startsWith("/m/")) return res.writeHead(404).end();
    const file = pathname === "/m/" ? "mobile/index.html" : pathname.replace(/^\/m\/(shared\/)?/, (_, shared) => shared ? "" : "mobile/");
    const mime = { js: "text/javascript", html: "text/html", css: "text/css", webmanifest: "application/manifest+json", png: "image/png" };
    res.setHeader("Content-Type", mime[file.split(".").at(-1)]);
    return res.end(readFileSync(new URL(file, monitor)));
  }
  const path = pathname.slice(7);
  if (path === "me") return send(me);
  if (path === "providers") return send({ ok: true, workspaceConflictPolicy: "worktree", providers: providers.slice(0, 3), allProviders: providers });
  if (path === "models") return send({ ok: true, catalog });
  if (path === "cli-auth") return send({ ok: true, auth });
  if (path === "sessions") {
    if (holdRefresh) await new Promise(resolve => { releaseRefresh = resolve; });
    return send(snapshot);
  }
  if (path === "session") {
    const id = searchParams.get("id");
    if (started && started.sessionId === id) return send({ session: started });
    return send({ session: { ...snapshot.sessions.find(s => s.sessionId === id), collaborationTurns: turns[id], turns: [] } });
  }
  if (path === "image") { res.setHeader("Content-Type", "image/png"); return res.end(reference); }
  if (path === "stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    clients.add(res);
    res.on("close", () => clients.delete(res));
    res.write(`event: list\ndata: ${JSON.stringify({ snapshot })}\n\n`);
    return;
  }
  if (req.method !== "POST") return send({ ok: false, error: path }, 404);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  if (path === "attachments") {
    uploads.push(bytes);
    return send({ id: "11111111-2222-3333-4444-555555555555", kind: "image", path: "/work/approval.png", size: bytes.length,
      name: searchParams.get("name"), mimeType: searchParams.get("mimeType") });
  }
  const body = JSON.parse(bytes);
  posts.push({ path, ...body });
  if (path === "sessions/command") {
    const { sessionId, start } = body;
    started = { ...session(sessionId, "复核窄屏审批卡", project, start.provider, "starting", 1, "正在启动"),
      model: start.model, effort: start.effort, fast: start.fast, permissionMode: start.permissionMode, masterCallerLabel: "手机发起",
      currentStep: null, cwd: start.cwd, turns: [{ turnId: sessionId, userMessage: start.prompt, attachments: start.attachments, status: "starting", steps: [], startedAtMs: now - 1000 }] };
    return send({ ok: true, accepted: true, sessionId }, 202);
  }
  if (path.startsWith("session/")) {
    if (!body.confirm && !body.force) return send({ ok: true, needsConfirm: true, summary: { ...verify.isolation, changedFiles: ["release.md"], commitCount: 1 } });
    Object.assign(verify.isolation, { cleanedAtMs: now, mergedAtMs: body.confirm && now });
    return send({ ok: true, merged: Boolean(body.confirm) });
  }
  if (path === "run/complete") Object.assign(run, { status: "done", completedAtMs: now + 112000, completedBy: "user", summary: "发布验证已通过，设置迁移步骤已写入发布说明。" });
  if (path === "run/reopen") Object.assign(run, { status: "running", completedAtMs: null, summary: "" });
  send({ ok: true, run });
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await startPipeChrome();
  const { cdp, evaluate, waitFor } = browser;
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const go = route => evaluate(`ClefMobile.go(${JSON.stringify(route)})`);
  const visible = text => waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`);
  const input = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const shot = async n => {
    const name = typeof n === "number" ? panels[n - 1] ?? `home-${n}.png` : n + ".png";
    await evaluate("document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))");
    const bounds = await evaluate(`[innerWidth,innerHeight,document.documentElement.scrollWidth,document.querySelector(".page").scrollWidth]`);
    assert.deepEqual(bounds, [390, 844, 390, 390], name);
    const { data } = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    const png = Buffer.from(data, "base64");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1170, 2532]);
    writeFileSync(join(output, name), png);
  };
  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, mobile: true, deviceScaleFactor: 3 });
  await cdp("Emulation.setSafeAreaInsetsOverride", { insets: { top: 54, bottom: 30 } });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.clock = ${now - 4000}; Date.now = () => window.clock;
    window.prompts = []; window.confirm = text => { prompts.push(text); return true; };
    window.buzzes = []; navigator.vibrate = ms => buzzes.push(ms);
  ` });
  const base = "http://127.0.0.1:" + server.address().port + "/m/";
  await cdp("Page.navigate", { url: base + "#/" });
  await visible("实时 · 5");
  assert.equal(await evaluate("document.querySelectorAll('.mh-row').length"), 7);
  await shot(1);
  Object.assign(release, { status: "waiting_input", questionInfo: request.questionInfo, currentStep: { label: "等待确认发布说明" } });
  run.status = "attention";
  await evaluate("clock += 4000");
  publish();
  await visible("有一条新询问");
  assert.deepEqual(await evaluate("[buzzes.length,document.querySelector('.mh-row').dataset.go]"), [1, "#/task/release-run"]);
  await shot(2);
  await click("#banner button");
  assert.equal(await evaluate("location.hash"), "#/session/release");
  await go("#/");
  await visible("实时 · 5");
  holdRefresh = true;
  await evaluate("clock += 5000");
  await visible("08:29");
  await evaluate(`
    for (const [name,y] of [["touchstart",0],["touchmove",84],["touchend",84]]) {
      const event = new Event(name);
      event.touches = [{clientY:y}];
      document.querySelector(".mh-main").dispatchEvent(event);
    }`);
  await visible("正在刷新");
  await shot(3);
  holdRefresh = false;
  releaseRefresh();
  await waitFor("document.querySelector('.mh-refresh').hidden");
  snapshot = { sessions: [diagnostics, sync, release].map((s, i) => ({ ...s, status: "completed", questionInfo: null, completedAtMs: now,
    lastDurationMs: [561000, 726000, 796000][i], updatedAtMs: now - i, lastPreview: ["补齐运行时长和执行端字段", "通过断点续传复测", "更新发布清单和迁移说明"][i] })), runs: [] };
  publish();
  await visible("都处理好了");
  await shot(4);
  snapshot = { sessions: home, runs: [run] };
  await evaluate("clock -= 5000; localStorage.setItem('clef.banner','off')");
  publish();
  await visible("等待确认发布说明");
  await click("[data-mode=project]");
  await shot(5);
  await click(".mh-project");
  assert.equal(await evaluate("document.querySelectorAll('.mh-row').length"), 4);
  await click(".mh-project");
  await click("[data-action=search]");
  await input(".mh-controls input", "重复同步");
  await click("[data-action=filter]");
  for (const value of ["attention", "goRun", "claude"]) await click(`[data-filter][data-value="${value}"]`);
  assert.equal(await evaluate("document.querySelectorAll('.mh-row').length"), 1);
  await shot(6);
  await click("[data-action=reset]");
  assert.equal(await evaluate("document.querySelector('.mh-controls b')"), null);
  await click(".mh-count");
  await visible("5 个会话");
  assert.equal(await evaluate("document.querySelectorAll('.mh-live').length"), 5);
  await shot(7);
  await click(".mh-live");
  assert.equal(await evaluate("location.hash"), "#/session/release");
  console.log("PASS home sections, attention via SSE, pull to refresh, clear state, project groups, search filters and live sessions");

  await go("#/");
  await visible("等待确认发布说明");
  await click(".mh-row");
  await visible("拆分发布前检查");
  await visible("核对发布验证项");
  await waitFor("document.querySelectorAll('.mh-steps li').length === 4");
  await shot(8);
  await click("[data-tab=live]");
  assert.equal(await evaluate("document.querySelectorAll('.mh-live').length"), 2);
  await click("[data-tab=hub]");
  await click(".mh-wait button");
  assert.equal(await evaluate("location.hash"), "#/session/release");
  Object.assign(release, { status: "completed", questionInfo: null, completedAtMs: now + 60000 });
  Object.assign(request, { resolvedAtMs: now + 12000, completedAtMs: now, questionInfo: { question: "加入设置迁移步骤" } });
  Object.assign(verify, { status: "completed", completedAtMs: now + 60000, isolation: { worktree: "/work/release", branch: "clef/release-check", baseBranch: "main" } });
  turns.verify = [turn("verify", verify.title, 166, 226, "通过 8 项发布验证，更新了发布检查清单。")];
  await evaluate("clock += 60000");
  await go("#/task/release-run");
  await visible("已结案问题");
  await visible("通过 8 项发布验证");
  await shot(9);
  await click("[data-op=merge]");
  await visible("已合并到 main");
  assert.deepEqual(posts.slice(-2), [{ path: "session/merge-worktree", sessionId: "verify" }, { path: "session/merge-worktree", sessionId: "verify", confirm: true }]);
  await click("[data-op=complete]");
  await visible("重新打开");
  assert.deepEqual(posts.at(-1), { path: "run/complete", runId: run.runId });
  await shot(10);
  await click("[data-op=reopen]");
  await visible("标记完成");
  assert.deepEqual(posts.at(-1), { path: "run/reopen", runId: run.runId });
  delete verify.isolation.cleanedAtMs;
  delete verify.isolation.mergedAtMs;
  run.status = "attention";
  publish();
  await visible("待合并工作树");
  await click("[data-op=discard]");
  await visible("已放弃");
  assert.deepEqual(posts.slice(-2), [{ path: "session/discard-worktree", sessionId: "verify" }, { path: "session/discard-worktree", sessionId: "verify", force: true }]);
  assert.equal(await evaluate("prompts.length === 2 && prompts.every(text => text.includes('release.md'))"), true);
  snapshot = { sessions: [...home, archived, oldChild], runs: [run, oldRun] };
  await go("#/");
  await click('[data-go="#/history"]');
  await visible("整理旧版路由配置");
  await shot("history");
  await click("[data-action=filter]");
  await click("[data-filter=status][data-value=archived]");
  await click(".mh-row");
  await visible("梳理旧路由引用");
  await visible("确认迁移映射");
  assert.equal(await evaluate("document.querySelectorAll('[data-op]').length"), 0);
  await shot(11);
  console.log("PASS task timeline, session links, worktree confirmations, complete, reopen, history and archived run");

  const pick = key => click(`[data-pick="${key}"]`);
  const choose = value => click(`dialog [data-value="${value}"]`);
  const close = () => click("dialog [aria-label=关闭]");
  const photo = async () => {
    await evaluate(`(async () => {
      const input = document.querySelector('[data-file=image]'), transfer = new DataTransfer();
      const image = await (await fetch('/m/api/image')).blob();
      transfer.items.add(new File([image], "窄屏审批卡.png", { type: "image/png" }));
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await waitFor("document.querySelector('.mh-attachments img')?.naturalWidth > 0");
  };
  snapshot = { sessions: home, runs: [run] };
  await evaluate(`clock = ${now}; localStorage.setItem("clef.newSession.lastUsed", JSON.stringify({provider:"codex", cwd:"/work/Clef"}))`);
  await go("#/new");
  await visible("GPT-6.2-Sol");
  await input(".mh-prompt textarea", prompt);
  await click("[role=switch]");
  await photo();
  await shot(12);
  await click("[data-remove-attachment]");
  await click("[role=switch]");
  await pick("project");
  await shot(13);
  await input("dialog input", "goRun");
  assert.equal(await evaluate("document.querySelectorAll('dialog [role=option]:not([hidden])').length"), 1);
  await choose("/work/goRun");
  await visible("goRun");
  await pick("project");
  await choose("/work/Clef");
  await waitFor("document.querySelector('[data-pick=project]').innerText.includes('Clef')");
  await click("[role=switch]");
  await pick("provider");
  await shot(14);
  assert.equal(await evaluate("document.querySelector('dialog [data-value=opencode]').disabled"), true);
  await close();
  for (const [key, num] of [["model", 15], ["effort", 16], ["permissionMode", 17], ["attachment", 18]]) {
    await pick(key);
    await shot(num);
    await close();
  }
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-file]')].map(i=>[i.accept,i.getAttribute('capture') || '',i.multiple])"),
    [["image/*", "environment", false], ["image/*", "", true], ["", "", true]]);
  await pick("model");
  await choose("gpt-6.1-sol");
  await pick("effort");
  await choose("high");
  await pick("permissionMode");
  await choose("auto-review");
  await visible("帮我批准");
  await pick("provider");
  await choose("claude");
  await visible("Opus");
  await pick("provider");
  await choose("codex");
  await visible("GPT-6.1-Sol");
  await pick("model");
  await choose(model);
  await click("[role=switch]");
  await photo();
  auth.codex.status = "unauthenticated";
  await evaluate("document.dispatchEvent(new Event('visibilitychange'))");
  await visible("Codex 未登录");
  assert.equal(await evaluate("document.querySelector('[data-send]').disabled"), true);
  await shot(19);
  auth.codex.status = "ok";
  await evaluate("document.dispatchEvent(new Event('visibilitychange'))");
  await waitFor("!document.querySelector('[data-send]').disabled");
  await evaluate("dispatchEvent(new Event('offline'))");
  await visible("草稿已保留");
  await shot(20);
  await click("[data-send]");
  assert.equal(uploads.length, 0);
  await evaluate("dispatchEvent(new Event('online'))");
  await waitFor("!document.querySelector('[data-send]').disabled");
  assert.equal(await evaluate("document.querySelector('.mh-prompt textarea').value"), prompt);
  await click("[data-send]");
  await visible("正在启动");
  assert.equal(uploads.length, 1);
  assert.ok(uploads[0].equals(reference));
  const command = posts.at(-1);
  assert.equal(command.path, "sessions/command");
  assert.equal(command.type, "send");
  assert.ok(command.clientMessageId && command.sessionId);
  const { attachments, ...start } = command.start;
  assert.deepEqual(start, { provider: "codex", customProviderId: "", model, effort: "max", permissionMode: "full-access",
    fast: true, cwd: "/work/Clef", noProject: false, asMaster: true, prompt, title: "" });
  assert.equal(attachments[0].name, "窄屏审批卡.png");
  assert.equal(await evaluate("location.hash"), "#/session/" + started.sessionId);
  await shot(21);
  await evaluate("clock += 2000");
  started.status = started.turns[0].status = "running";
  started.turns[0].latestMessage = "我会对照附图检查窄屏布局，先确认说明和操作区的换行。";
  started.currentStep = { kind: "agentMessage", label: "正在定位审批卡布局", startedAtMs: started.turnStartedAtMs };
  started.contextUsage = { used: 2000, limit: 100000 };
  publish("projection", { sessionId: started.sessionId, reset: true, patch: started, turns: started.turns, turnOrder: [started.sessionId] });
  await visible("先确认说明和操作区的换行");
  await shot(22);
  await go("#/new");
  await visible("GPT-6.2-Sol");
  assert.equal(await evaluate("document.querySelector('[role=switch]').getAttribute('aria-checked')"), "false");
  console.log("PASS project, provider, model, effort, permission, fast, photo upload, unavailable CLI, offline draft, start command and session transition");

  const before = posts.length;
  me.device.readOnly = true;
  delete verify.isolation.cleanedAtMs;
  await evaluate("ClefMobile.api('/me').then(()=>ClefMobile.go('#/'))");
  await visible("整理发布前检查");
  assert.equal(await evaluate("document.querySelector('[data-go=\"#/new\"]') === null"), true);
  await go("#/task/release-run");
  await visible("待合并工作树");
  assert.equal(await evaluate("document.querySelectorAll('[data-op]').length"), 0);
  await shot("readonly");
  await go("#/new");
  await visible("只读设备");
  assert.equal(await evaluate("document.querySelector('[data-send]').disabled && document.querySelector('[data-pick=attachment]').disabled"), true);
  assert.equal(posts.length, before);
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await go("#/");
  await visible("整理发布前检查");
  await shot("dark");
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS read-only routes, dark mode and 390×844 captures");
} finally {
  console.log("Screenshots " + output);
  browser?.close();
  releaseRefresh?.();
  server.close();
  server.closeAllConnections();
}
