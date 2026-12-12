#!/usr/bin/env node
/** Desktop pairing over file:// and CDP, with the phone endpoint and WK bridge stubbed. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startPipeChrome } from "./fixtures/chrome-pipe.mjs";

const out = mkdtempSync(join(tmpdir(), "clef-phone-settings-ui-"));
const monitor = new URL("../monitor/", import.meta.url), page = join(out, "settings.html");
const html = readFileSync(new URL("index.html", monitor), "utf8");
writeFileSync(page, html.replace(/(href|src)="\//g, '$1="' + monitor.href).replace("</head>", '<meta name="bridge-token" content="phone-test"></head>'));

function replay() {
  window.clock = new Date(2026, 11, 12, 15, 42).getTime();
  Date.now = () => clock;
  const providers = ["codex", "claude", "antigravity", "opencode", "pi", "dsh"].map((id, i) => ({
    id, label: id, aliases: [], customProtocols: [], enabled: i < 3, defaults: {}, capabilities: {}, install: {},
    catalog: { models: [""], efforts: [""], defaultModel: "", defaultEffort: "" },
  }));
  const settings = { providers: Object.fromEntries(providers.map(p => [p.id, { enabled: p.enabled }])), customProviders: [], onboarding: { completedAt: 1 } };
  const responses = {
    "/api/sessions": { sessions: [], runningCount: 0, etag: "list" },
    "/api/providers": { ok: true, providers, protocols: [] },
    "/api/providers/tasks": { ok: true, tasks: [] },
    "/api/cli-auth": { ok: true, auth: {} },
    "/api/settings": { settings },
    "/api/models": { ok: true, catalog: {} },
    "/api/editors": { ok: true, editors: [] },
    "/api/integrations": { ok: true, targets: {} },
  };
  window.EventSource = class extends EventTarget { close() {} };
  window.mock = { active: true, notifications: [], posts: [], gets: 0 };
  window.webkit = { messageHandlers: { agentBridge: { async postMessage(message) {
    if (message.action === "getWindowState") return { foreground: mock.active };
    if (message.action === "notifyPairing") mock.notifications.push(message);
    return true;
  } } } };

  window.mesh = { kind: "tailnet", host: "my-mac.tailnet.ts.net", url: "http://my-mac.tailnet.ts.net:43918", label: "Tailscale MagicDNS", lanOnly: false };
  window.lan = { kind: "lan", host: "192.168.1.32", url: "http://192.168.1.32:43918", label: "局域网", lanOnly: true };
  window.phone = { ok: true, enabled: false, starting: false, port: 43918, computerName: "工作室 MacBook Pro",
    entry: mesh, entries: [mesh, lan], pending: [], devices: [
      { id: "first", name: "iPhone 14", browser: "Safari", online: false, readOnly: false, lastSeenAt: clock - 50 * 60000, pairedAt: clock - 86400000 },
      { id: "second", name: "Pixel 8", browser: "Chrome", online: false, readOnly: true, lastSeenAt: clock - 1114 * 60000, pairedAt: clock - 172800000 },
    ] };
  let index = 0;
  function issueCode() {
    phone.pairing = { url: `${phone.entry.url}/m/pair?c=clef-demo-abcdef0123456789-${++index}`, expiresAt: clock + 600000, readOnly: false };
  }
  window.scan = (requestId, verifyCode = "482716") => {
    phone.pending.push({ requestId, verifyCode, deviceName: "iPhone", browser: "Safari", readOnly: phone.pairing.readOnly,
      requestedAt: clock, expiresAt: clock + 120000 });
    issueCode();
  };
  window.fetch = async (path, options = {}) => {
    const key = new URL(path, location.href).pathname;
    if (key !== "/api/phone") return Response.json(responses[key] || { ok: true });
    if (options.headers?.["X-Bridge-Token"] !== "phone-test") return Response.json({ ok: false }, { status: 403 });
    phone.pending = phone.pending.filter(r => r.expiresAt > clock);
    if (options.method === "POST") {
      const body = JSON.parse(options.body);
      mock.posts.push(body);
      const device = phone.devices.find(d => d.id === body.deviceId);
      switch (body.action) {
        case "enable": phone.starting = true; issueCode(); break;
        case "disable": phone.enabled = false; break;
        case "set-entry": phone.entry = phone.entries.find(e => e.kind === body.kind); issueCode(); break;
        case "refresh-code": issueCode(); break;
        case "set-readonly": phone.pairing.readOnly = body.readOnly; break;
        case "approve":
        case "deny": {
          const request = phone.pending.find(r => r.requestId === body.requestId);
          if (body.action === "approve") phone.devices.unshift({ id: "added", name: request.deviceName, browser: request.browser,
            readOnly: request.readOnly, online: true, lastSeenAt: clock, pairedAt: clock });
          phone.pending = phone.pending.filter(r => r !== request);
          break;
        }
        case "rename": device.name = body.name; break;
        case "set-permission": device.readOnly = body.readOnly; break;
        case "remove": phone.devices = phone.devices.filter(d => d !== device); break;
      }
    } else mock.gets++;
    return Response.json(phone.enabled || phone.starting ? phone : { ok: true, enabled: false, computerName: phone.computerName });
  };
  window.findPhone = selector => document.querySelector("#settings-pane-phone " + selector);
  window.qrPath = () => findPhone(".qr-border path")?.getAttribute("d");
}
const browser = await startPipeChrome();
try {
  const { cdp, evaluate, waitFor } = browser;
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const action = name => click(`[data-phone="${name}"]`);
  const openPhone = async () => {
    await click('[data-settings-tab="general"]');
    await click('[data-settings-tab="phone"]');
  };
  const shot = async name => {
    await evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))");
    assert(await evaluate(`!document.querySelector("#settings-pane-phone").closest(".hidden")
      && document.querySelector(".settings-scroll").scrollWidth <= document.querySelector(".settings-scroll").clientWidth
      && findPhone(".sp-hero").getBoundingClientRect().top > 0`), name);
    const { data } = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
  };
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${replay})()` });
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await cdp("Page.navigate", { url: pathToFileURL(page).href });
  await waitFor(`window.findPhone && findPhone("#phone-enable")`);
  await click("#btn-bridge-info");
  await click('[data-settings-tab="phone"]');
  await waitFor(`findPhone(".pair-desktop-intro") && document.querySelector("#settings-enabled-count").textContent === "3/6"`);
  assert.equal(await evaluate('findPhone("#phone-enable").checked'), false);
  await shot("pair-01-desktop-off");
  await click("#phone-enable");
  await waitFor(`findPhone("#phone-enable").disabled && findPhone(".desk-starting-content")`);
  await shot("pair-02-desktop-starting");
  await evaluate("phone.starting = false; phone.enabled = true; clock += 22000");
  await waitFor(`findPhone(".pair-timer time")?.textContent === "09:38"`);
  assert(await evaluate(`findPhone(".entry-address code").textContent === mesh.url && findPhone(".entry-head").innerText.includes("Tailscale MagicDNS") && !!qrPath()`));
  assert.deepEqual(await evaluate(`[...document.querySelectorAll(".desk-device-table tbody tr")].map(row => row.querySelector("time").textContent)`), ["今天 14:52", "昨天 21:08"]);
  await shot("pair-03-desktop-magicdns");

  const oldCode = await evaluate("qrPath()");
  await action("refresh-code");
  await waitFor(`findPhone(".pair-timer time").textContent === "10:00"`);
  assert.notEqual(await evaluate("qrPath()"), oldCode);
  await action("set-entry");
  await waitFor(`findPhone(".entry-address code").textContent === lan.url`);
  await click("#phone-readonly");
  await waitFor(`phone.pairing.readOnly && findPhone("#phone-readonly").checked`);
  assert(await evaluate(`findPhone(".entry-hint").innerText.includes("仅限同一 Wi-Fi") && findPhone(".pair-inline").textContent === "改用组网地址"`));
  await shot("pair-05-desktop-entry-switched");
  await evaluate("phone.entries = [lan]; phone.pairing.readOnly = false; clock += 18000");
  await openPhone();
  await waitFor(`findPhone(".mesh-guide-text") && document.querySelector("#desktop-feedback").classList.contains("hidden")`);
  await shot("pair-04-desktop-lan");
  await evaluate("phone.entries = [mesh, lan]");
  await openPhone();
  await waitFor(`findPhone('[data-phone="set-entry"]')`);
  await action("set-entry");
  await waitFor(`findPhone(".entry-address code").textContent === mesh.url`);
  console.log("PASS off, starting, MagicDNS, code refresh, LAN-only, entry switching and read-only pairing");

  await click("#btn-close-settings");
  await evaluate(`mock.active = false; scan("notice")`);
  await waitFor("mock.notifications.length === 1");
  assert.deepEqual(await evaluate("mock.notifications[0]"), { action: "notifyPairing", requestId: "notice", deviceName: "iPhone" });
  assert(await evaluate(`document.querySelector("#detail-settings").classList.contains("hidden") && !findPhone("dialog").open`));
  await click("#btn-bridge-info");
  await waitFor(`findPhone(".pair-card-actions").innerText.includes("正在核对") && document.querySelector("#desktop-feedback").classList.contains("hidden")`);
  // System banners are outside the WebView. Only capture the real background page.
  await shot("pair-08-desktop-notification");
  await click("#btn-close-settings");
  await evaluate(`mock.active = true; window.__agentBridgePairing("notice")`);
  await waitFor(`findPhone("dialog").open && findPhone(".verify-digits")?.textContent === "482716"`);
  assert.deepEqual(await evaluate(`[...findPhone("dialog").querySelectorAll("dd")].map(el => el.textContent)`), ["iPhone", "Safari", "完整权限"]);
  await shot("pair-09-desktop-verify");
  await evaluate("clock += 1000");
  await action("deny");
  await waitFor(`!findPhone("dialog").open && document.querySelector("#desktop-feedback").textContent.includes("已拒绝")`);
  assert.equal(await evaluate("phone.devices.length"), 2);
  await shot("pair-11-desktop-denied");
  await evaluate(`scan("next")`);
  await waitFor(`findPhone("dialog").open`);
  await evaluate("clock += 1000");
  await action("approve");
  await waitFor(`!findPhone("dialog").open && findPhone("tbody tr").innerText.includes("当前在线") && findPhone("tbody").rows.length === 3`);
  await shot("pair-10-desktop-approved");
  assert.equal(await evaluate("mock.notifications.length"), 1);
  console.log("PASS background pairing notification, click through, verification, denial and approval");

  await action("more");
  await action("edit");
  await evaluate(`findPhone(".device-name-input").value = "随身 iPhone"; clock += 13000; phone.devices[0].lastSeenAt = clock`);
  await waitFor(`document.querySelector("#desktop-feedback").classList.contains("hidden")`);
  assert.equal(await evaluate(`findPhone(".device-name-input").value`), "随身 iPhone");
  await shot("pair-21-desktop-device-rename");
  await action("rename");
  await waitFor(`findPhone("tbody tr strong")?.textContent === "随身 iPhone"`);
  await action("more");
  const point = await evaluate(`(() => { const r = findPhone('[data-phone="set-permission"]').getBoundingClientRect(); return { x: r.x + 40, y: r.y + 12 }; })()`);
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await shot("pair-22-desktop-device-permission");
  await action("set-permission");
  await waitFor(`findPhone("tbody tr .pair-pill")?.textContent.includes("只读")`);
  await action("more");
  await action("confirm-remove");
  assert(await evaluate(`findPhone("dialog").open && findPhone("dialog h2").textContent.includes("随身 iPhone") && phone.devices.length === 3`));
  await shot("pair-23-desktop-device-remove");
  await action("cancel-remove");
  assert.equal(await evaluate("phone.devices.length"), 3);
  await action("more");
  await action("confirm-remove");
  await action("remove");
  await waitFor(`!findPhone("dialog").open && findPhone("tbody").rows.length === 2`);
  assert.deepEqual(await evaluate("mock.posts.slice(-3)"), [
    { action: "rename", deviceId: "added", name: "随身 iPhone" },
    { action: "set-permission", deviceId: "added", readOnly: true },
    { action: "remove", deviceId: "added" },
  ]);
  console.log("PASS rename across a poll, permission, removal cancellation and confirmation");

  await click("#phone-readonly");
  await waitFor("phone.pairing.readOnly");
  await evaluate(`scan("expires", "028715")`);
  await waitFor(`findPhone("dialog").open && findPhone(".verify-digits")?.textContent === "028715"`);
  assert.equal(await evaluate('findPhone(".pair-request-data div:last-child dd").textContent'), "只读");
  await evaluate("clock += 121000");
  await waitFor(`!findPhone("dialog").open && !!findPhone(".pair-timer time")`);
  await evaluate("clock += 480000");
  await waitFor(`findPhone(".pair-timer time").textContent === "00:00" && !qrPath()`);
  await click("#phone-enable");
  await waitFor(`findPhone(".pair-desktop-intro") && !phone.enabled`);
  const reads = await evaluate("mock.gets");
  await new Promise(resolve => setTimeout(resolve, 3150));
  assert.equal(await evaluate("mock.gets"), reads);
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS read-only approval details, automatic expiry, countdown and disabled polling");
  console.log("Screenshots", out);
} finally {
  browser.close();
}
