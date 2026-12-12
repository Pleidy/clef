#!/usr/bin/env node
/** P2 direct @ delegation in the real monitor, using only isolated fake CLIs. */
import assert from "node:assert/strict";
import os from "node:os";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { installResidentClis } from "./fixtures/resident-environment.mjs";
import { startTestChrome } from "./fixtures/chrome.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-p2-ui-"));
os.homedir = () => root;
syncBuiltinESMExports();
Object.assign(process.env, {
  HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, "codex"),
  CLEF_CODEX_HOME: join(root, "codex"), BRIDGE_CODEX_HOME: join(root, "codex"),
  CLAUDE_CONFIG_DIR: join(root, "claude"), CLEF_SESSION_HOST: "", CLEF_HOST_GENERATION: "",
  CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", CLEF_UPDATER_DISABLED: "1",
});
installResidentClis(root, { all: true });
const reservation = createServer();
await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port);
await new Promise(resolve => reservation.close(resolve));
const store = await import("../core/store.mjs");
const runner = await import("../core/runner.mjs");
const runtime = await import("../core/session-runtime.mjs");
const providers = ["codex", "claude", "opencode", "antigravity", "pi", "dsh"];
store.writeSettings({
  providers: Object.fromEntries(providers.map(id => [id, { enabled: id !== "dsh", permissionMode: id === "opencode" ? "full-access" : "ask" }])),
  customProviders: [
    { id: "p2-proxy", name: "ocgo", defaultDriver: "codex", protocol: "openai-responses", baseUrl: "https://fixture.invalid", apiKey: "fixture-p2-key", models: [{ id: "deepseek-v4.1-flash" }] },
    { id: "p2-disabled", name: "未启用代理端", enabled: false, protocol: "openai-responses", baseUrl: "https://fixture.invalid", apiKey: "fixture-p2-key", models: [{ id: "fixture" }] },
    { id: "p2-direct", name: "直接 API", runMode: "direct", protocol: "openai-chat", baseUrl: "https://fixture.invalid", apiKey: "fixture-p2-key", models: [{ id: "fixture" }] },
  ],
});
const work = join(root, "project");
mkdirSync(work);
const parentId = "p2-ui-parent";
store.upsertSessionMeta(parentId, { provider: "codex", cwd: work, title: "原创委派主会话", sessionRole: "master", masterSessionId: parentId, rootSessionId: parentId, masterCaller: "desktop", status: "completed", permissionMode: "ask" });
const { server } = await import("../monitor/server.mjs");
await new Promise(resolve => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const out = process.env.CLEF_SMOKE_ISOLATED_HOME === "1" ? root : join(store.APP_ROOT, "docs/design/delegation-p2");
mkdirSync(out, { recursive: true });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (fn, label) => {
  const end = Date.now() + 30000;
  while (Date.now() < end) { if (await fn()) return; await pause(20); }
  throw Error(label);
};
let browser;
const screenshots = [];
try {
  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__p2Commands=[];window.__p2Reads=[];window.__p2Projections=0;
    const originalFetch=window.fetch.bind(window);
    const settingsReady=new URLSearchParams(location.search).has("holdSettings")
      ? new Promise(resolve=>{window.__p2ReleaseSettings=()=>{window.__p2ReleaseSettings=null;resolve();};})
      : null;
    window.fetch=(path,options={})=>{
      const url=new URL(path,location.href);
      if(url.pathname==='/api/sessions/command')window.__p2Commands.push(JSON.parse(options.body));
      if(['/api/session','/api/sessions'].includes(url.pathname))window.__p2Reads.push(url.pathname);
      if(url.pathname==='/api/settings'&&settingsReady)return settingsReady.then(()=>originalFetch(path,options));
      return originalFetch(path,options);
    };
    const NativeEventSource=window.EventSource;
    window.EventSource=class extends NativeEventSource{
      constructor(...args){super(...args);window.__p2Stream=this;this.addEventListener('projection',()=>window.__p2Projections++);}
    };` });
  const nav = async (id, holdSettings = false) => {
    await evaluate("window.__p2Old=true");
    await cdp("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/?sessionId=${id}${holdSettings ? "&holdSettings" : ""}` });
    await waitFor("!window.__p2Old&&document.querySelector('[data-composer-menu=permission]')&&window.__p2Stream?.readyState===1");
  };
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const input = (id, text) => evaluate(`(()=>{const n=document.getElementById(${JSON.stringify(id)});n.focus();n.value=${JSON.stringify(text)};n.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const key = (id, name) => evaluate(`document.getElementById(${JSON.stringify(id)}).dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(name)},bubbles:true,cancelable:true}))`);
  const shots = async name => {
    for (const [theme, width] of [["light", 1440], ["dark", 1440], ["light", 390]]) {
      await cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 2, mobile: false });
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await evaluate("document.fonts.ready.then(()=>true)");
      await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      assert(await evaluate("document.documentElement.scrollWidth<=innerWidth"), name + " overflow");
      if (name.includes("mention")) {
        const box = await evaluate("document.getElementById('delegation-mention-menu').getBoundingClientRect().toJSON()");
        assert(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= 900, `picker inside ${width}×900 viewport: ${JSON.stringify(box)}`);
      }
      const png = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      const file = `${name}-${width === 390 ? "narrow" : theme}.png`;
      writeFileSync(join(out, file), Buffer.from(png.data, "base64"));
      screenshots.push(file);
    }
  };
  await nav(parentId, true);
  await input("composer-input", "@");
  await evaluate("window.__p2ReleaseSettings()");
  await waitFor("document.querySelectorAll('#delegation-mention-menu [role=option]').length===6");
  const names = await evaluate("[...document.querySelectorAll('#delegation-mention-menu strong')].map(n=>n.textContent)");
  assert(names.includes("ocgo") && !names.includes("dsh") && !names.includes("直接 API") && !names.includes("未启用代理端"));
  await key("composer-input", "ArrowDown");
  assert.equal(await evaluate("document.querySelector('#delegation-mention-menu [aria-selected=true]').id"), "mention-option-1");
  await key("composer-input", "Tab");
  assert.equal(await evaluate("document.querySelector('#composer-references .is-route .composer-reference-label').textContent"), "@Claude Code");
  assert.equal(await evaluate("document.getElementById('composer-input').value"), "");
  assert(await evaluate("document.getElementById('delegation-mention-menu').classList.contains('hidden')"));
  await input("composer-input", "@");
  await shots("composer-mention");
  await key("composer-input", "Escape");
  assert(await evaluate("document.getElementById('delegation-mention-menu').classList.contains('hidden')&&window.__p2Commands.every(c=>c.type!=='stop')"));
  console.log("PASS P2 composer picker: enabled targets/proxy once, disabled/direct excluded, arrows/Tab/Esc and themed narrow viewport");

  await click("#composer-references [data-remove-reference]");
  await input("composer-input", "@opencode 写一个 hello2.txt");
  assert.equal(await evaluate("document.getElementById('btn-composer-send').dataset.command"), "delegate");
  const optimistic = await evaluate("(()=>{document.getElementById('composer-form').requestSubmit();return Boolean(document.querySelector('#detail-stream .delegation-card'))&&!document.querySelector('#detail-stream .turn-active')})()");
  assert(optimistic, "@ card appears synchronously, with no optimistic model round");
  await until(() => store.readSessionCommands(parentId).commands.some(c => c.commandType === "delegate" && c.result?.childSessionId), "child accepted");
  const command = store.readSessionCommands(parentId).commands.find(c => c.commandType === "delegate");
  const childId = command.result.childSessionId;
  await until(() => store.readLiveState(childId)?.status === "completed", "child completed");
  await waitFor("document.querySelector('#detail-stream .delegation-summary')&&document.querySelector('.delegation-status').textContent==='已完成'");
  assert.equal(store.readSessionCommands(parentId).turns.length, 0);
  assert(!runtime.hosts()[parentId]);
  assert.equal(store.getSessionMeta(childId).permissionMode, "full-access");
  assert.equal(store.readSessionCommands(childId).turns[0].userMessage, "写一个 hello2.txt");
  assert.equal(await evaluate("document.querySelectorAll('#detail-stream .turn-group').length"), 0);
  assert((await evaluate("document.querySelector('.delegation-card').textContent")).includes("完全访问权限 · 设置默认"));
  assert.equal(await evaluate("document.querySelectorAll('#composer-approvals .approval-card').length"), 0);
  await shots("delegation-result");
  const stable = await evaluate("(()=>{window.__p2Card=document.querySelector('.delegation-card');return window.__p2Reads.length})()");
  await pause(3400);
  assert.equal(await evaluate("window.__p2Reads.length"), stable, "SSE-connected @ result needs no polling");
  assert(await evaluate("window.__p2Card===document.querySelector('.delegation-card')"), "unchanged result preserves DOM");
  await nav(parentId);
  await waitFor("document.querySelector('.delegation-summary')");
  await click('.delegation-card [data-action=select]');
  await waitFor(`new URL(location.href).searchParams.get('sessionId')===${JSON.stringify(childId)}`);
  console.log("PASS P2 @ flow: instant card, no parent turn/CLI, default child tier without elevation, SSE completion summary, persistent card and child entry");

  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await click("#btn-new-session");
  await waitFor("!document.getElementById('detail-new-chat').classList.contains('hidden')");
  await input("new-prompt", "@ocg");
  await waitFor("document.querySelectorAll('#delegation-mention-menu [role=option]').length===1");
  await shots("new-chat-mention");
  await key("new-prompt", "Enter");
  assert.equal(await evaluate("document.querySelector('#new-references .is-route .composer-reference-label').textContent"), "@ocgo");
  assert.equal(await evaluate("document.getElementById('new-prompt').value"), "");
  await input("new-prompt", "写一条原创便签");
  await click("#btn-start-session");
  await waitFor("document.querySelector('#detail-stream .delegation-summary')");
  const newId = await evaluate("new URL(location.href).searchParams.get('sessionId')");
  const newCommand = store.readSessionCommands(newId).commands.find(c => c.commandType === "delegate");
  assert(newCommand?.result?.childSessionId);
  assert.equal(store.getSessionMeta(newCommand.result.childSessionId).customProviderId, "p2-proxy");
  assert.equal(store.getSessionMeta(newCommand.result.childSessionId).model, "deepseek-v4.1-flash");
  assert.equal(store.getSessionMeta(newCommand.result.childSessionId).permissionMode, "ask");
  assert.equal(store.readSessionCommands(newId).turns.length, 0);
  assert(!runtime.hosts()[newId]);
  console.log("PASS P2 new-chat picker: keyboard selection directly creates proxy child, keeps master model unstarted");

  // A real pending dispatch proves the P3 card is a binary confirmation, not a tool approval.
  const active = await runner.startWorkerSession({ provider: "codex", role: "master", cwd: work, taskIntent: "analysis", prompt: "原创权限确认 HOLD" });
  assert(active.ok, active.error);
  await until(() => store.readLiveState(active.sessionId)?.status === "running", "confirmation parent running");
  await nav(active.sessionId);
  const higher = runner.startWorkerSession({ provider: "opencode", permissionMode: "full-access", cwd: work, prompt: "原创确认任务", taskIntent: "analysis", dispatchFrom: { sessionId: active.sessionId, turnId: active.turnId }, masterSessionId: active.sessionId });
  await waitFor("document.querySelector('#composer-approvals .approval-card')?.textContent.includes('确认子会话权限')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#composer-approvals .approval-actions button')].map(n=>n.textContent)"), ["允许", "拒绝"]);
  await shots("delegation-elevation");
  await click('#composer-approvals [data-decision="once"]');
  const allowed = await higher;
  assert(allowed.ok, allowed.error);
  await waitFor("!document.querySelector('#composer-approvals .approval-card')");
  const again = runner.startWorkerSession({ provider: "opencode", permissionMode: "full-access", cwd: work, prompt: "另一条原创确认任务", taskIntent: "analysis", dispatchFrom: { sessionId: active.sessionId, turnId: active.turnId }, masterSessionId: active.sessionId });
  await waitFor("document.querySelector('#composer-approvals [data-decision=deny]')");
  await click('#composer-approvals [data-decision="deny"]');
  assert.equal((await again).ok, false);
  await waitFor("!document.querySelector('#composer-approvals .approval-card')");
  assert.deepEqual(browser.exceptions, []);
  writeFileSync(join(out, "ui-checks.json"), JSON.stringify({ passed: true, screenshots, exceptions: 0, noMasterRound: true, binaryElevation: true }, null, 2) + "\n");
  console.log("PASS P3 elevation correction: only allow/deny, one-time scope, both decisions close cards; light/dark/narrow evidence");
} finally {
  browser?.close();
  for (const host of Object.values(runtime.hosts())) if (host.pid) runtime.hostControl(host.sessionId, { type: "shutdown" });
  await until(() => Object.values(runtime.hosts()).every(h => !runtime.isHostPid(h.pid, h.sessionId)), "UI hosts closed");
  const supervisor = store.readJsonSafe(join(runtime.HOSTS_DIR, "supervisor.json"), {});
  if (store.isPidAlive(supervisor.pid)) process.kill(supervisor.pid, "SIGTERM");
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
