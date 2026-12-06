#!/usr/bin/env node
/** Optional real-browser smoke test, using built-in CDP/WebSocket APIs and a temporary Chrome profile. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
assert(existsSync(chromePath), "Chrome is required only for this optional UI smoke test");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reservation = createServer();
await new Promise((r) => reservation.listen(0, "127.0.0.1", r));
const port = reservation.address().port;
await new Promise((r) => reservation.close(r));
process.env.AGENT_BRIDGE_PORT = String(port);
const { server } = await import("../monitor/server.mjs");
await new Promise((r) => server.listen(port, "127.0.0.1", r));
const profile = mkdtempSync(join(tmpdir(), "agent-bridge-ui-"));
const chrome = spawn(chromePath, ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
let chromeErrors = "";
chrome.stderr.on("data", (b) => { chromeErrors = (chromeErrors + b).slice(-8000); });
let socket;
try {
  const activePort = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 200 && !existsSync(activePort); i++) { if (chrome.exitCode !== null) throw new Error(chromeErrors); await sleep(100); }
  assert(existsSync(activePort), `Chrome did not start DevTools: ${chromeErrors}`);
  const debugPort = Number(readFileSync(activePort, "utf8").split("\n")[0]);
  const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  socket = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let counter = 0;
  const pending = new Map();
  const exceptions = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails);
    if (!message.id) return;
    const result = pending.get(message.id);
    if (result) { pending.delete(message.id); clearTimeout(result.timer); message.error ? result.reject(new Error(JSON.stringify(message.error))) : result.resolve(message.result); }
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++counter;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 25000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = async (expression) => {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await sleep(150); }
    throw new Error(`UI timeout: ${expression}`);
  };
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1320, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/` });
  await waitFor("Boolean(document.querySelector('[data-source=all]')) && typeof window.__agentBridgeSelect === 'function'");
  await evaluate("document.querySelector('[data-source=all]').click()");
  await waitFor("document.querySelectorAll('.session-row').length > 0");
  assert(await evaluate("typeof window.__agentBridgeSelect === 'function'"));
  await evaluate("document.getElementById('btn-new-session').click()");
  await waitFor("!document.getElementById('detail-new-chat').classList.contains('hidden')");
  assert(await evaluate("document.getElementById('btn-pick-directory').classList.contains('hidden')"));
  await evaluate("document.getElementById('btn-close-new-session').click(); document.querySelector('[data-source=native]').click()");
  await waitFor("document.querySelectorAll('.session-row').length > 0 && Array.from(document.querySelectorAll('.session-row .flow-tag')).every(e=>e.textContent.includes('原生'))");
  assert(!(await evaluate("Boolean(document.querySelector('[data-action=clear-history]'))")));
  await evaluate("document.querySelector('.session-row .provider-claude').closest('.session-row').click()");
  await waitFor("document.getElementById('detail-meta').textContent.includes('原生 Claude') && document.getElementById('detail-stream').textContent.length > 20");
  assert(await evaluate("document.getElementById('detail-composer').classList.contains('hidden')"));
  await evaluate("document.getElementById('btn-bridge-info').click()");
  await waitFor("document.querySelectorAll('.integration-row').length === 3");
  // A page-only desktop mock verifies payloads without triggering native actions/configuration changes.
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `window.__nativeCalls=[]; window.webkit={messageHandlers:{agentBridge:{postMessage:async (body)=>{window.__nativeCalls.push(body); if(body.action==='pickDirectory') return '/private/tmp'; if(body.action==='getLaunchAtLogin')return {enabled:false};return true;}}}};` });
  await cdp("Page.reload");
  await waitFor("Boolean(document.querySelector('[data-source=all]')) && typeof window.__agentBridgeSelect === 'function'");
  await evaluate("document.querySelector('[data-source=all]').click()");
  await waitFor("document.querySelectorAll('.session-row').length > 0 && window.__nativeCalls?.some(c=>c.action==='updateBadge')");
  await evaluate("document.querySelector('[data-source=native]').click()");
  await waitFor("Array.from(document.querySelectorAll('.session-row .flow-tag')).every(e=>e.textContent.includes('原生')) && document.querySelectorAll('.session-row').length > 0");
  await evaluate("document.querySelector('.session-row .provider-claude').closest('.session-row').click()");
  await waitFor("Boolean(document.querySelector('[data-action=desktop-terminal]'))");
  await evaluate("document.querySelector('[data-action=desktop-terminal]').click()");
  const terminal = await evaluate("window.__nativeCalls.find(c=>c.action==='openTerminal')");
  assert.deepEqual(Object.keys(terminal).sort(), ["action", "sessionId"]);
  await evaluate("document.getElementById('btn-new-session').click(); document.getElementById('btn-pick-directory').click()");
  await waitFor("document.getElementById('new-cwd').value === '/private/tmp'");
  // Intercept /api/start in the page: exercise form serialization without starting any worker.
  await evaluate(`window.__originalFetch=window.fetch; window.fetch=(url,opts)=>{if(url==='/api/start'){window.__startBody=JSON.parse(opts.body); return Promise.resolve(new Response(JSON.stringify({ok:false,error:'fixture: request captured'}),{status:400,headers:{'Content-Type':'application/json'}}));}return window.__originalFetch(url,opts);}; document.getElementById('new-permission').value='read-only'; document.getElementById('new-permission').dispatchEvent(new Event('change'));document.getElementById('new-prompt').value='UI fixture only';document.getElementById('new-session-form').requestSubmit();`);
  await waitFor("Boolean(window.__startBody)");
  const startBody = await evaluate("window.__startBody");
  assert.deepEqual(Object.keys(startBody).sort(), ["asMaster", "customProviderId", "cwd", "effort", "model", "permissionMode", "prompt", "provider", "taskMode", "title"]);
  assert.equal(startBody.permissionMode, "read-only");
  assert.equal(startBody.asMaster, false);
  assert.equal(startBody.cwd, "/private/tmp");
  await evaluate("document.getElementById('btn-close-new-session').click(); document.getElementById('btn-bridge-info').click()");
  await waitFor("document.querySelectorAll('.integration-row').length === 3");
  assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
  const screenshot = await cdp("Page.captureScreenshot", { format: "png" });
  mkdirSync(new URL("../desktop/build", import.meta.url), { recursive: true });
  writeFileSync(new URL("../desktop/build/ui-smoke.png", import.meta.url), Buffer.from(screenshot.data, "base64"));
  console.log("PASS browser and desktop-mock UI: source switch, readonly composer, integration panel, directory picker, sessionId-only terminal bridge, start whitelist; 0 JS exceptions");
  console.log("Screenshot: desktop/build/ui-smoke.png");
} finally {
  socket?.close();
  chrome.kill("SIGTERM");
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
