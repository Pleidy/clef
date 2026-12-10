#!/usr/bin/env node
/** Actual new-chat + exec fallback, SSE, stable diff DOM and in-app confirmation. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { installResidentClis } from "./fixtures/resident-environment.mjs";
import { startTestChrome } from "./fixtures/chrome.mjs";
const root = mkdtempSync(join(os.tmpdir(), "clef-c-acceptance-ui-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"), CLEF_CODEX_HOME: join(root, "codex"), BRIDGE_CODEX_HOME: join(root, "codex"), CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", CLEF_SESSION_HOST: "", AGENT_BRIDGE_ROLE: "", CLEF_UPDATER_DISABLED: "1" });
installResidentClis(root, { all: true });
const reserve = createServer(); await new Promise((r) => reserve.listen(0, "127.0.0.1", r)); process.env.AGENT_BRIDGE_PORT = String(reserve.address().port); await new Promise((r) => reserve.close(r));
const store = await import("../core/store.mjs"), runtime = await import("../core/session-runtime.mjs");
const work = join(root, "work"); mkdirSync(work); writeFileSync(join(work, "notes.txt"), "before\n");
store.writeSettings({ providers: { opencode: { enabled: true } }, customProviders: [{ id: "ocgo-ui", name: "ocgo", enabled: true, protocol: "openai-responses", defaultDriver: "opencode", baseUrl: "https://fixture.invalid/v1", apiKey: "fake-ocgo-key", models: [{ id: "fixture-model", efforts: ["high"] }], modelProfiles: [{ id: "default", alias: "默认", model: "fixture-model", effort: "high", permissionMode: "auto", guardrails: { enabled: false, text: "" } }] }] });
const { server } = await import("../monitor/server.mjs");
await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const requests = []; server.on("request", (req) => { if (req.method === "GET") requests.push(new URL(req.url, "http://fixture").pathname); });
// git restore may unlink before rewriting. Absence is an intermediate state,
// not a failed assertion; still require the exact restored content.
const fileEquals = (path, expected) => {
  try { return readFileSync(path, "utf8") === expected; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, label) => { const end = Date.now() + 30000; while (Date.now() < end) { if (await fn()) return; await sleep(30); } throw Error(label); };
let browser, id;
try {
  process.env.CLEF_C_BAD_HANDSHAKE = "1";
  browser = await startTestChrome(); const { cdp, evaluate, waitFor } = browser;
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `window.__frames=[];window.__streams=[];const NativeStream=window.EventSource;window.EventSource=class extends NativeStream{constructor(url){super(url);window.__streams.push(this);this.addEventListener('projection',e=>{const d=JSON.parse(e.data);window.__frames.push({id:d.sessionId,title:d.patch.title,status:d.patch.status,turns:d.turnOrder.length})})}};window.confirm=()=>{throw Error('native confirm forbidden')}` });
  const navigate = async (url) => {
    await evaluate("window.__previousAcceptanceDocument=true");
    await cdp("Page.navigate", { url });
    // Server HTML contains buttons before app.js registers their handlers.
    // A navigation may also briefly leave the previous document queryable.
    await waitFor("!window.__previousAcceptanceDocument&&typeof window.__agentBridgeSelect==='function'");
  };
  await cdp("Network.enable");
  await cdp("Network.setBlockedURLs", { urls: ["*/app.js"] });
  await cdp("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });
  await waitFor("document.getElementById('btn-new-session')");
  assert(await evaluate("typeof window.__agentBridgeSelect==='undefined'"), "static button existence is not application readiness");
  await cdp("Network.setBlockedURLs", { urls: [] });
  await navigate(`http://127.0.0.1:${server.address().port}/`);
  console.log("PASS UI readiness: static HTML before app.js is not clickable app state; navigation waits for the new initialized document");
  await evaluate("document.getElementById('btn-new-session').click()");
  await waitFor("document.querySelector('#new-provider-menu [data-value=\"custom:ocgo-ui:opencode\"]')");
  await evaluate(`document.getElementById('new-provider-button').click();document.querySelector('[data-new-option=provider][data-value="custom:ocgo-ui:opencode"]').click();document.getElementById('new-cwd').value=${JSON.stringify(work)};document.getElementById('new-prompt').value='initial exec fallback';document.getElementById('new-prompt').dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('new-session-form').requestSubmit()`);
  await until(() => { id = Object.keys(store.readSessionsIndex().sessions)[0]; return id && store.readLiveState(id)?.status === "completed"; }, "new-chat fallback complete");
  assert.equal(store.getSessionMeta(id).capabilities.transport, "exec");
  const starts = readFileSync(store.eventsPath(id), "utf8").trim().split("\n").map(JSON.parse).filter(event => event.type === "turn_start");
  const shadowHead = join(store.STATE_DIR, "sessions", id, "checkpoints", "shadow.git", "HEAD");
  assert(starts.length >= 2 && statSync(shadowHead).birthtimeMs >= starts[1].ts, "a failed native handshake must not create a checkpoint before the exec worker is ready");
  assert.equal(store.parseBridgeEventsIncremental(store.eventsPath(id)).turns[0].changes?.restorable, true, "fallback retains file tracking");

  await waitFor("document.querySelectorAll('#detail-stream .msg-user').length===1&&document.getElementById('detail-status-pill').textContent.includes('已完成')");
  // An unscoped page selects its first session after the initial list arrives.
  await navigate(`http://127.0.0.1:${server.address().port}/`);
  await waitFor("document.querySelectorAll('#detail-stream .msg-user').length===1");
  await waitFor(`window.__streams.at(-1)?.readyState===1&&new URL(window.__streams.at(-1).url).searchParams.get('sessionIds').split(',').includes('${id}')`);
  const result = await evaluate(`(()=>{const e=document.getElementById('composer-input');e.value='FIXTURE_GATE first follow-up';e.dispatchEvent(new Event('input',{bubbles:true}));const t=performance.now();document.getElementById('composer-form').requestSubmit();return {ms:performance.now()-t,visible:document.getElementById('detail-stream').textContent.includes('FIXTURE_GATE first follow-up')}})()`);
  assert(result.visible && result.ms < 100, JSON.stringify(result));
  await until(() => store.readLiveState(id)?.status === "running", "exec follow-up running");
  await waitFor("document.getElementById('detail-status-pill').textContent.includes('运行')&&document.querySelectorAll('#detail-stream .msg-user').length===2");
  // running precedes the exec checkpoint and spawn. The invocation is emitted
  // only after beginCheckpoint completes, so it fences the before-image.
  await until(() => existsSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl")) && readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").some(line => {
    const invocation = JSON.parse(line);
    return invocation.session === id && invocation.prompt.includes("FIXTURE_GATE first follow-up");
  }), "first follow-up CLI ready after checkpoint");
  writeFileSync(join(work, "notes.txt"), "after\n"); writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${id}.release`), "1");
  await until(() => store.readLiveState(id)?.status === "completed", "exec follow-up complete");
  await waitFor("document.querySelectorAll('#detail-stream .msg-user').length===2&&document.querySelector('.turn-diff')");
  delete process.env.CLEF_C_BAD_HANDSHAKE;
  console.log("PASS new-chat exec fallback: first follow-up optimistic bubble <100ms, running header and completion reconcile without refresh");

  await evaluate("document.querySelector('.turn-diff>summary').click()");
  await waitFor("document.querySelector('.file-diff .diff-code')");
  await evaluate("document.querySelector('.file-diff>summary').click()"); await sleep(200);
  await evaluate("window.__turn=document.querySelector('.turn-group:last-child');window.__diff=document.querySelector('.turn-diff');window.__file=document.querySelector('.file-diff');window.__patch=document.querySelector('.diff-code');window.__scroll=document.getElementById('detail-scroll').scrollTop;window.__mutations=0;window.__observer=new MutationObserver(records=>window.__mutations+=records.length);window.__observer.observe(document.getElementById('detail-stream'),{subtree:true,childList:true,attributes:true,characterData:true})");
  const idleRequests = requests.length;
  for (let i = 0; i < 3; i++) { await evaluate("window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'))"); await sleep(2700); }
  assert.equal(requests.slice(idleRequests).filter((p) => ["/api/session", "/api/sessions"].includes(p)).length, 0, "healthy SSE has no idle polling, including focus/visibility events");
  assert(await evaluate("window.__streams.at(-1).readyState===1&&window.__diff===document.querySelector('.turn-diff')&&window.__file===document.querySelector('.file-diff')&&window.__diff.open&&window.__file.open&&window.__patch===document.querySelector('.diff-code')&&window.__turn===document.querySelector('.turn-group:last-child')&&window.__mutations===0&&window.__scroll===document.getElementById('detail-scroll').scrollTop"));
  store.upsertSessionMeta(id, { title: "SSE title update" });
  store.writeLiveState(id, { ...store.readLiveState(id), title: "SSE title update" });
  try { await waitFor("document.getElementById('switcher-title').textContent.includes('SSE title update')"); }
  catch (error) { throw Error(`${error.message}\n${JSON.stringify(await evaluate("({title:document.getElementById('switcher-title').textContent,streams:window.__streams.map(s=>({url:s.url,state:s.readyState})),frames:window.__frames.slice(-6)})"))}`); }
  const afterUpdate = await evaluate("({turn:window.__turn===document.querySelector('.turn-group:last-child'),diff:window.__diff===document.querySelector('.turn-diff'),file:window.__file===document.querySelector('.file-diff'),patch:window.__patch===document.querySelector('.diff-code'),open:window.__diff.open&&window.__file.open,mutations:window.__mutations})");
  assert(afterUpdate.turn && afterUpdate.diff && afterUpdate.file && afterUpdate.patch && afterUpdate.open, JSON.stringify(afterUpdate));
  await evaluate("window.__observer.disconnect()");
  console.log("PASS SSE stability: automatic-selection subscription, zero idle GETs over 8s/focus/visibility, stable expanded diff/patch nodes and scroll across a real projection");

  await evaluate("document.querySelector('.turn-group:last-child .turn-actions>summary').click();document.querySelector('.turn-group:last-child [data-feature=rewind]').click()");
  await waitFor("document.getElementById('restore-confirm-dialog').open");
  assert(await evaluate("document.getElementById('restore-confirm-submit').textContent==='回退'&&document.getElementById('restore-confirm-description').textContent.includes('聊天记录')&&document.getElementById('restore-confirm-files').textContent.includes('notes.txt')"));
  await evaluate("document.getElementById('restore-confirm-dialog').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
  assert.equal(readFileSync(join(work, "notes.txt"), "utf8"), "after\n");
  await evaluate("document.querySelector('.diff-undo').click()"); await waitFor("document.getElementById('restore-confirm-dialog').open");
  const out = join(store.APP_ROOT, "docs/design/chat-coverage/second-acceptance"); mkdirSync(out, { recursive: true });
  for (const theme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }); await sleep(150);
    const shot = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); writeFileSync(join(out, `confirm-${theme}.png`), Buffer.from(shot.data, "base64"));
  }
  await evaluate("document.getElementById('restore-confirm-cancel').click()"); assert.equal(readFileSync(join(work, "notes.txt"), "utf8"), "after\n");
  await evaluate("document.querySelector('.diff-undo').click()"); await waitFor("document.getElementById('restore-confirm-dialog').open");
  await evaluate("document.getElementById('restore-confirm-dialog').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))");
  await until(() => fileEquals(join(work, "notes.txt"), "before\n"), "in-app undo restores actual file");
  await waitFor("document.querySelector('.turn-diff').textContent.includes('已撤销')");
  assert.equal(await evaluate("document.querySelectorAll('.context-usage').length"), 0, "exec OpenCode has no native context limit; no invented ring");
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS in-app undo/rewind: file list and history warning, cancel/Esc, Enter restores file; light/dark dialogs and truthful exec context visibility");

  await evaluate("document.getElementById('btn-bridge-info').click()");
  await waitFor("document.getElementById('settings-resident-enabled')");
  await evaluate("document.querySelector('[data-settings-tab=general]').click();const e=document.getElementById('settings-resident-enabled');e.checked=false;e.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('btn-save-general').click()");
  await until(() => store.readSettings().residentSessions.enabled === false, "manual settings save disables residents");
  const offWork = join(root, "off-work"); mkdirSync(offWork); writeFileSync(join(offWork, "off.txt"), "before\n");
  const { startWorkerSession } = await import("../core/runner.mjs");
  const off = await startWorkerSession({ provider: "opencode", customProviderId: "ocgo-ui", cwd: offWork, prompt: "FIXTURE_GATE resident off", role: "master", taskIntent: "analysis" }); assert(off.ok, off.error);
  await until(() => store.readLiveState(off.sessionId)?.status === "running", "resident-off exec running");
  // runner's running state precedes the checkpoint and CLI spawn. Edit only
  // after the fixture has actually launched, so the before-image is stable.
  await until(() => existsSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl")) && readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").some((line) => JSON.parse(line).session === off.sessionId), "resident-off CLI ready");
  writeFileSync(join(offWork, "off.txt"), "changed\n"); writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${off.sessionId}.release`), "1");
  await until(() => store.readLiveState(off.sessionId)?.status === "completed", "resident-off files complete");
  assert.equal(store.getSessionMeta(off.sessionId).capabilities.transport, "exec"); assert(!readFileSync(store.eventsPath(off.sessionId), "utf8").includes('"type":"host.fallback"'));
  await navigate(`http://127.0.0.1:${server.address().port}/?sessionId=${off.sessionId}`);
  await waitFor("document.querySelector('.turn-diff')"); await evaluate("document.querySelector('.turn-diff>summary').click()"); await waitFor("document.querySelector('.file-diff .diff-code')");
  assert.equal(await evaluate("document.querySelectorAll('.context-usage').length"), 0);
  await evaluate("document.querySelector('.diff-undo').click()"); await waitFor("document.getElementById('restore-confirm-dialog').open");
  await evaluate("document.getElementById('restore-confirm-submit').click()"); await until(() => fileEquals(join(offWork, "off.txt"), "before\n"), "resident-off undo");
  console.log("PASS settings resident-off: direct exec keeps real file diff/undo; unavailable context ring stays hidden");
  writeFileSync(join(out, "ui-checks.json"), JSON.stringify({ passed: true, followUpBubbleMs: result.ms, idleMs: 8100, idleSessionRequests: 0, idleDomMutations: 0, stableDiffNodes: true, residentOffUndo: true, screenshots: ["confirm-light.png", "confirm-dark.png"] }, null, 2) + "\n");
} finally {
  delete process.env.CLEF_C_BAD_HANDSHAKE;
  browser?.close();
  for (const host of Object.values(runtime.hosts())) runtime.hostControl(host.sessionId, { type: "shutdown" });
  await until(() => Object.values(runtime.hosts()).every((h) => !runtime.isHostPid(h.pid, h.sessionId)), "host cleanup");
  const supervisor = store.readJsonSafe(join(runtime.HOSTS_DIR, "supervisor.json"), {}); if (store.isPidAlive(supervisor.pid)) process.kill(supervisor.pid, "SIGTERM");
  server.closeAllConnections(); await new Promise((r) => server.close(r));
}
