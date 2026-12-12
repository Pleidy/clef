#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTestChrome } from "./fixtures/chrome.mjs";

const output = mkdtempSync(join(tmpdir(), "clef-mobile-shell-"));
const assets = new URL("../monitor/mobile/", import.meta.url);
const entry = { kind: "tailnet", host: "my-mac.tailnet.ts.net", url: "http://my-mac.tailnet.ts.net:43918", label: "Tailscale MagicDNS" };
const computerName = "工作室 MacBook Pro";
const me = { ok: true, computerName, entry, device: { id: "phone1", name: "iPhone", readOnly: false } };
const sessions = [
  ["approval", "排查训练记录重复同步", "goRun", "claude", "waiting_input", "申请读取本机同步日志", 370],
  ["foldable", "适配折叠屏导航", "app-harmonyos", "antigravity", "failed", "展开态导航校验失败", 275],
  ["release", "整理发布前检查", "Clef", "codex", "running", "汇总发布检查结果", 680],
  ["sync", "优化跑步记录同步", "goRun", "codex", "running", "复核断点续传", 500],
  ["diagnostics", "梳理诊断导出字段", "Clef", "codex", "running", "对照会话与运行日志", 260],
  ["contrast", "修正深色主题对比度", "app-harmonyos", "antigravity", "completed", "统一列表与导航的文字对比度", 378],
  ["settings", "调整独立应用设置布局", "Clef", "codex", "completed", "对齐设置分栏和按钮间距", 582],
].map(([sessionId, title, project, provider, status, lastPreview, duration], i) => ({
  sessionId, title, project, provider, status, lastPreview, updatedAtMs: Date.now() - i * 1000,
  turnStartedAtMs: Date.now() - duration * 1000, pendingApprovals: i ? [] : [{ reason: lastPreview }],
  lastDurationMs: duration * 1000,
}));
const snapshot = { sessions, runs: [] };
const clients = new Set(), requests = [];
let auth = "unpaired", pairing, startPayload, disconnected = 0;
function pushList() {
  for (const res of clients) res.write(`event: list\ndata: ${JSON.stringify({ snapshot })}\n\n`);
}
function drop() { for (const res of clients) res.end(); }

const server = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://localhost");
  const send = (data, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
  };
  if (!pathname.startsWith("/m/api/")) {
    const name = ["/m/", "/m/pair"].includes(pathname) ? "index.html" : pathname.slice(3).replace(/^shared\//, "../");
    const mime = { css: "text/css", js: "text/javascript", html: "text/html", webmanifest: "application/manifest+json", png: "image/png" };
    if (!pathname.startsWith("/m/")) return res.writeHead(404).end();
    res.setHeader("Content-Type", mime[name.split(".").pop()]);
    // Keep the real home and gear button. Other pages only record the route arguments.
    const page = { "task.js": "task", "new-task.js": "new", "session.js": "session" }[name];
    if (page) return res.end(`ClefMobile.registerPage("${page}", { mount(el, params) { window.params = params; }, unmount() { window.left = true; } });`);
    return res.end(readFileSync(new URL(name, assets)));
  }
  const path = pathname.slice(7);
  requests.push(path);
  if (path === "me") {
    if (auth === "paired" || (auth === "cookie" && req.headers.cookie?.includes("clef_device=test"))) return send(me);
    return send({ ok: false, code: auth }, auth === "entry_changed" ? 421 : 401);
  }
  if (req.method === "POST" && path === "pair/start") {
    let body = "";
    for await (const chunk of req) body += chunk;
    startPayload = JSON.parse(body);
    assert.equal(req.headers.origin, base);
    if (startPayload.code === "old") return send({ ok: false, code: "expired" }, 400);
    return send({ ok: true, computerName, entry, requestId: "abc", verifyCode: "482716", expiresAt: Date.now() + 120000 });
  }
  if (path === "pair/status") {
    assert.equal(searchParams.get("requestId"), "abc");
    if (pairing === "approved") {
      auth = "cookie";
      res.setHeader("Set-Cookie", "clef_device=test; HttpOnly; SameSite=Strict; Path=/");
    }
    return send({ ok: true, status: pairing });
  }
  if (path === "stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    clients.add(res);
    res.on("close", () => clients.delete(res));
    res.write("event: reset\ndata: {}\n\n");
    pushList();
    return;
  }
  if (path === "sessions") return send(snapshot);
  if (path === "providers") return send({ providers: [] });
  if (path === "me/disconnect" && req.method === "POST") {
    disconnected++;
    auth = "unpaired";
    return send({ ok: true });
  }
  send({ ok: false }, 404);
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp("Emulation.setSafeAreaInsetsOverride", { insets: { top: 54, bottom: 30 } });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "navigator.vibrate = undefined" });
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";
  const agent = userAgent => cdp("Emulation.setUserAgentOverride", { userAgent });
  await agent(iphone + " Version/18.0 Mobile Safari/604.1");
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const visible = text => waitFor(`!window.beforeNavigation && document.body?.innerText.includes(${JSON.stringify(text)})`);
  const open = async (path, text) => {
    await evaluate("window.beforeNavigation = true");
    requests.length = 0;
    await cdp("Page.navigate", { url: base + "/m/" + path });
    await visible(text);
    assert.equal(requests[0], "me");
  };
  async function shot(name) {
    await evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))");
    assert.equal(await evaluate("document.documentElement.scrollWidth"), 390, name);
    assert.equal(await evaluate("document.querySelector('.page').scrollWidth"), 390, name);
    const { data } = await cdp("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(output, name + ".png"), Buffer.from(data, "base64"));
  }
  await open("", "扫描二维码配对");
  await shot("pair-06-guide");
  pairing = "pending";
  await open("pair?c=new", "等待电脑确认");
  assert.deepEqual(startPayload, { code: "new", deviceName: "iPhone" });
  assert.equal(await evaluate("document.querySelector('.pair-digits').textContent"), "482716");
  assert.equal(await evaluate("location.search"), "");
  await shot("pair-07-waiting");
  pairing = "approved";
  await visible("配对成功");
  await shot("pair-12-success");
  await click("[data-pair=install]");
  await visible("作为网页 App 打开");
  await shot("pair-13-safari");
  await click("[data-pair=success]");
  await click("[data-pair=enter]");
  await visible("适配折叠屏导航");
  await waitFor("ClefMobile.connection === 'connected'");
  assert.equal(await evaluate("location.hash"), "#/");
  await shot("pair-15-connected");
  console.log("PASS scan, polling, approval cookie, Safari installation and home");

  await evaluate("window.states = []; ClefMobile.onConnection(state => states.push(state))");
  drop();
  await visible("重连中");
  await shot("pair-16-reconnecting");
  await waitFor("ClefMobile.connection === 'connected'");
  await evaluate("dispatchEvent(new Event('offline'))");
  await visible("电脑休眠或离线");
  await shot("pair-17-offline");
  await evaluate("dispatchEvent(new Event('online'))");
  await waitFor("ClefMobile.connection === 'connected'");
  assert.deepEqual(await evaluate("states"), ["reconnecting", "connected", "offline", "reconnecting", "connected"]);
  assert.equal(await evaluate("document.querySelector('#banner').hidden"), true);
  console.log("PASS real SSE reconnect, browser offline/online, state subscription and no repeated reminder");

  await evaluate("window.buzzes = []; navigator.vibrate = value => buzzes.push(value)");
  Object.assign(sessions[2], { status: "waiting_input", updatedAtMs: Date.now(), lastPreview: "等待确认发布说明" });
  pushList();
  await visible("有一条新询问");
  await shot("home-02-attention");
  assert.deepEqual(await evaluate("buzzes"), [150]);
  await click("#banner button");
  assert.equal(await evaluate("params.sessionId"), "release");
  await evaluate("ClefMobile.go('#/task/task%20id?view=live')");
  assert.deepEqual(await evaluate("[left, params.id, params.view]"), [true, "task id", "live"]);
  await evaluate("ClefMobile.go('#/new')");
  assert.equal(await evaluate("document.querySelector('.page').dataset.page"), "new");
  await evaluate("ClefMobile.back()");
  await waitFor("location.hash.startsWith('#/task/')");
  await evaluate("ClefMobile.go('#/live')");
  await visible("全部 Clef 会话");
  await evaluate("ClefMobile.go('#/history')");
  await visible("已完成");
  await evaluate("ClefMobile.go('#/')");
  await visible("适配折叠屏导航");
  console.log("PASS attention increase, vibration, banner action, page lifecycle, route parameters and back");

  await click('[aria-label="我的设备"]');
  await click('[data-setting="vibrate"]');
  await click('[data-setting="banner"]');
  await click('[aria-label="返回"]');
  await visible("适配折叠屏导航");
  sessions[3].status = "failed";
  pushList();
  await waitFor("document.querySelectorAll('.mh-attention').length === 4");
  assert.deepEqual(await evaluate("[buzzes.length, document.querySelector('#banner').hidden]"), [1, true]);
  await click('[aria-label="我的设备"]');
  assert.equal(await evaluate("document.querySelectorAll('.switch[aria-checked=false]').length"), 2);
  await click('[data-setting="banner"]');
  await evaluate("navigator.vibrate = undefined");
  await evaluate("ClefMobile.go('#/'); ClefMobile.go('#/device')");
  assert.equal(await evaluate("document.querySelector('[data-setting=vibrate]').disabled"), true);
  await shot("pair-25-device");
  await evaluate("window.closedCount = 0; ClefMobile.sheet({ title: '确认', body: '<p>弹层正文</p>', onClose() { closedCount++; } })");
  await visible("弹层正文");
  await click("dialog [aria-label=关闭]");
  assert.equal(await evaluate("closedCount"), 1);
  console.log("PASS reminder switches, unsupported vibration, device gear and sheet");

  auth = "paired";
  me.device.readOnly = true;
  me.entry = { kind: "lan", host: "192.168.1.32", url: "http://192.168.1.32:43918", label: "局域网" };
  await open("?lan#/device", "只读");
  assert.equal(await evaluate("ClefMobile.me.device.readOnly"), true);
  await click(".device-disconnect");
  await visible("断开与电脑的配对？");
  await shot("pair-26-disconnect");
  await click("dialog .button:not(.danger)");
  assert.equal(disconnected, 0);
  await click(".device-disconnect");
  await click("dialog .danger");
  await visible("扫描二维码配对");
  assert.equal(disconnected, 1);
  assert.equal(await evaluate("ClefMobile.me"), null);
  console.log("PASS read-only LAN device and disconnect cancellation and confirmation");

  me.device.readOnly = false;
  me.entry = entry;
  await agent(iphone + " CriOS/126.0 Mobile Safari/604.1");
  await open("pair?c=chrome", "等待电脑确认");
  await visible("配对成功");
  await click("[data-pair=install]");
  await visible("点地址栏右侧的共享图标");
  await shot("pair-14-chrome");
  await agent("Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro Build/AP1A) Chrome/120 Mobile");
  auth = "unpaired";
  pairing = "denied";
  await open("pair?c=android", "等待电脑确认");
  assert.equal(startPayload.deviceName, "Pixel 8 Pro");
  await visible("电脑已拒绝配对");
  await shot("pair-20-denied");
  await open("pair?c=old", "配对码已过期");
  await shot("pair-19-expired");
  auth = "expired";
  await open("?expired", "配对码已过期");
  auth = "paired";
  await open("?revoke#/device", "我的设备");
  auth = "revoked";
  await evaluate("ClefMobile.api('/me').catch(error => error.code)");
  await visible("此设备已被移除");
  await shot("pair-24-removed");
  auth = "entry_changed";
  await open("?changed", "重新扫码配对");
  assert.equal(await evaluate("ClefMobile.connection"), "entry_changed");
  await shot("pair-18-address");
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await shot("pair-18-dark");
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS Chrome installation, Android model, denial, expired code, credentials and 401/421 routing");
  console.log("Screenshots", output);
} finally {
  browser?.close();
  drop();
  server.closeAllConnections();
  server.close();
}
