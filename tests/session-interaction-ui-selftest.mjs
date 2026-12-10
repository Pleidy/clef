#!/usr/bin/env node
/** P1 cards: real monitor/Chrome, fake protocols, light/dark/narrow screenshots. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { installResidentClis } from "./fixtures/resident-environment.mjs";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { mcpApproval, questionRequest, formRequest, unsupportedRequests } from "./fixtures/p1-interactions.mjs";
const root = mkdtempSync(join(os.tmpdir(), "clef-p1-ui-")); os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_UPDATER_DISABLED: "1", CLEF_SESSION_HOST: "", CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "", CLEF_READ_ONLY: "0" });
installResidentClis(root);
const reservation = createServer(); await new Promise((r) => reservation.listen(0, "127.0.0.1", r)); process.env.AGENT_BRIDGE_PORT = String(reservation.address().port); await new Promise((r) => reservation.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs"), runtime = await import("../core/session-runtime.mjs");
store.writeSettings({ providers: { codex: { enabled: true, modelProfiles: [{ id: "default", alias: "默认", model: "fixture-model", effort: "", permissionMode: "auto", guardrails: { enabled: false, text: "" } }] } } });
const { server } = await import("../monitor/server.mjs"); await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const out = join(store.APP_ROOT, "docs/design/delegation-p1"); mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), until = async (fn, name) => { const end = Date.now() + 30000; while (Date.now() < end) { if (await fn()) return; await sleep(30); } throw Error(name); };
const start = async (requests, mode = "auto", extra = {}) => { const file = join(root, `${crypto.randomUUID()}.json`); writeFileSync(file, JSON.stringify({ requests, ...extra })); process.env.CLEF_INTERACTION_SCENARIO = file; const r = await runner.startWorkerSession({ provider: "codex", permissionMode: mode, cwd: root, role: "master", taskIntent: "analysis", prompt: "原创笔记交互验证" }); assert(r.ok, r.error); return r.sessionId; };
let browser;
try {
  browser = await startTestChrome(); const { cdp, evaluate, waitFor, pause } = browser;
  const navigate = async (id) => { await evaluate("window.__oldDocument=true"); await cdp("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/?sessionId=${id}` }); await waitFor("!window.__oldDocument&&document.readyState==='complete'&&document.getElementById('composer-input')"); };
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const set = (selector, value) => evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const snapshots = async (name) => { for (const [theme, width] of [["light", 1440], ["dark", 1440], ["light", 390]]) { await cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 2, mobile: false }); await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }); await pause(90); assert(await evaluate("document.documentElement.scrollWidth<=innerWidth"), name + " overflow"); const p = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); writeFileSync(join(out, `${name}-${width === 390 ? "narrow" : theme}.png`), Buffer.from(p.data, "base64")); } };
  const question = await start([questionRequest()], "auto", { echoAnswers: true }); await until(() => store.readLiveState(question)?.status === "waiting_input", "question pending");
  await navigate(question); await waitFor("document.querySelector('#composer-approvals [data-native-interaction]')");
  assert.equal(await evaluate("document.querySelector('[data-question-id=private] input').type"), "password");
  assert(await evaluate("document.getElementById('detail-alert').classList.contains('hidden')"), "native question must not also show legacy yes/no gate");
  assert.equal(await evaluate("document.getElementById('detail-status-pill').textContent"), "等待输入");
  assert((await evaluate("document.getElementById('composer-input').placeholder")).includes("排队"));
  await snapshots("question"); await navigate(question); await waitFor("document.querySelector('[data-native-interaction]')");
  const secret = "ui-private-fixture"; await set("[data-question-id=style] select", "简洁"); await set("[data-question-id=private] input", secret);
  store.appendEvent(question, { type: "interaction.notice", turnId: store.readLiveState(question).turnId, method: "fixture/state", reason: "保持回答中的表单" });
  await waitFor("document.querySelector('.interaction-notice')"); assert.equal(await evaluate("document.querySelector('[data-question-id=private] input').value"), secret, "SSE patch preserves private field in DOM only");
  await evaluate("document.querySelector('#composer-approvals form').requestSubmit()"); await until(() => store.readLiveState(question)?.status === "completed", "question answered"); await waitFor("!document.querySelector('#composer-approvals form')"); await navigate(question); await waitFor("!document.getElementById('detail-composer').classList.contains('hidden')"); assert.equal(await evaluate("document.querySelectorAll('[data-native-interaction]').length"), 0);
  for (const path of [store.eventsPath(question), store.logPath(question)]) if (existsSync(path)) assert(!readFileSync(path, "utf8").includes(secret));
  assert(!(await evaluate("JSON.stringify(localStorage)")).includes(secret));
  console.log("PASS P1 question UI: choice/password/free text, refresh pending, SSE preserves input, response closes and stays closed after refresh; no secret in logs or localStorage");
  const form = await start([formRequest()]); await until(() => store.readLiveState(form)?.status === "waiting_input", "form pending"); await navigate(form); await waitFor("document.querySelector('[data-form-field=title]')");
  await set('[data-form-field="title"] input', "原创笔记"); await click('[data-form-field="publish"] input'); await set('[data-form-field="tone"] select', "brief"); await snapshots("form");
  await evaluate("document.querySelector('#composer-approvals form').requestSubmit()"); await until(() => store.readLiveState(form)?.status === "completed", "form submitted"); await waitFor("!document.querySelector('[data-native-interaction]')");
  const cancelled = await start([questionRequest()]); await until(() => store.readLiveState(cancelled)?.status === "waiting_input", "cancel question"); await navigate(cancelled); await waitFor("document.querySelector('[data-action=cancel-interaction]')"); await click('[data-action="cancel-interaction"]'); await until(() => store.readLiveState(cancelled)?.status === "completed", "cancel completes");
  console.log("PASS P1 form UI: string/boolean/enum, typed submission and cancel; themed narrow cards without overflow");
  const third = await start([mcpApproval("third", "notes", "save")], "read-only"); await until(() => store.readSessionCommands(third).turns[0]?.approvals?.some((a) => a.status === "pending"), "third approval"); await navigate(third); await waitFor("document.querySelector('#composer-approvals [data-action=resolve-approval]')");
  await snapshots("mcp-approval"); await click('#composer-approvals [data-decision="session"]'); await until(() => store.readLiveState(third)?.status === "completed", "third accepted"); await waitFor("!document.querySelector('#composer-approvals .approval-card')");
  const notices = await start(unsupportedRequests()); await until(() => store.readLiveState(notices)?.status === "completed", "notices complete"); await navigate(notices); await waitFor("document.querySelectorAll('.interaction-notice').length===3");
  assert.equal(await evaluate("document.querySelector('.interaction-notice a').getAttribute('href')"), "https://example.invalid/authorize");
  assert(await evaluate("document.getElementById('detail-stream').innerText.includes('future/client/request')")); await snapshots("notices"); await navigate(notices); await waitFor("document.querySelectorAll('.interaction-notice').length===3");
  assert.deepEqual(browser.exceptions, []); console.log("PASS MCP approval uses existing four buttons; URL/unsupported/unknown notices stay visible outside collapsed steps and survive refresh");
  writeFileSync(join(out, "ui-checks.json"), JSON.stringify({ passed: true, screenshots: 12, themes: ["light", "dark"], widths: [1440, 390], secretInEvents: false, exceptions: 0 }, null, 2));
} finally {
  browser?.close(); for (const h of Object.values(runtime.hosts())) if (store.isPidAlive(h.pid)) runtime.hostControl(h.sessionId, { type: "shutdown" });
  await until(() => Object.values(runtime.hosts()).every((h) => !runtime.isHostPid(h.pid, h.sessionId)), "all interaction UI hosts close");
  server.closeAllConnections(); await new Promise((r) => server.close(r)); const supervisor = store.readJsonSafe(join(runtime.HOSTS_DIR, "supervisor.json"), {}); if (store.isPidAlive(supervisor.pid)) process.kill(supervisor.pid, "SIGTERM");
}
