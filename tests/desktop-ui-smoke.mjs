#!/usr/bin/env node
/** Optional browser smoke with a temporary profile. CLEF_TEST_CHROME_ARGS appends a JSON array of flags; empty by default. */
import assert from "node:assert/strict";
import { installFakeClis } from "./fixtures/environment.mjs";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
const fixtureRoot = mkdtempSync(join(tmpdir(), "clef-ui-smoke-data-"));
const chromeHome = process.env.HOME;
os.homedir = () => fixtureRoot; syncBuiltinESMExports();
Object.assign(process.env, { HOME: fixtureRoot, ZDOTDIR: fixtureRoot, CLEF_HOME: join(fixtureRoot, ".clef"), CLEF_CODEX_HOME: join(fixtureRoot, "codex-home"), BRIDGE_CODEX_HOME: join(fixtureRoot, "codex-home"), CODEX_HOME: join(fixtureRoot, ".codex"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(fixtureRoot);
const store = await import("../core/store.mjs");
store.writeSettings({ customProviders: [{ id: "v5-browser-api", name: "V5 连接样例", protocol: "openai-responses", defaultDriver: "codex", runMode: "cli", baseUrl: "https://fixture.invalid/v1", apiKey: "fixture-only-key", standard: { model: "fixture-model", effort: "" }, models: ["fixture-model"] }] });
const masterId = "aaaaaaaa-1111-4111-8111-111111111111";
const secondMasterId = "dddddddd-1111-4111-8111-111111111111";
const createdAtMs = Date.now() - 60_000;
const seeds = [
  { sessionId: masterId, provider: "antigravity", sessionRole: "master", workflowStage: "design", title: "Clef 架构升级与并发治理", status: "waiting_input", questionInfo: { riskLevel: "high", question: "确认主会话方案？", options: ["继续", "修改"] }, taskIntent: "analysis" },
  { sessionId: "aaaaaaaa-2222-4222-8222-222222222222", provider: "claude", workflowStage: "review", title: "方案审核", roleLabel: "方案审核", status: "completed", taskIntent: "analysis", modelTier: "deep" },
  ...[1, 2, 3, 4].map((n) => ({ sessionId: `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, "0")}`, provider: n === 3 ? "claude" : "codex", workflowStage: "execute", title: `B${n} · ${["工作区锁内核", "中控与分屏 UI", "权限与规则审查", "回归测试与文档"][n - 1]}`, roleLabel: `B${n} · ${["工作区锁内核", "中控与分屏 UI", "权限与规则审查", "回归测试与文档"][n - 1]}`, taskIntent: n === 3 ? "analysis" : "write", status: n === 4 ? "queued" : n === 3 ? "waiting_input" : "running", questionInfo: n === 3 ? { riskLevel: "high", question: '{"question":"确认排队策略？","options":["FIFO","手动"]}' } : null, mode: "new", queueInfo: n === 4 ? { reason: "workspace", enqueuedAtMs: Date.now() - 42_000, blockedBy: ["bbbbbbbb-0000-4000-8000-000000000001"] } : null })),
  { sessionId: "cccccccc-0000-4000-8000-000000000001", provider: "antigravity", workflowStage: "verify", title: "验收审查", status: "completed", taskIntent: "analysis" },
  { sessionId: "history-question", runId: "old-round", provider: "claude", workflowStage: "review", title: "历史待确认", status: "waiting_input", questionInfo: { riskLevel: "high", question: "历史轮继续？" } },
  { sessionId: "normal-question", runId: "old-round", provider: "claude", workflowStage: "execute", title: "待主会话确认", status: "waiting_input", questionInfo: { riskLevel: "normal", question: "普通问题由主会话处理？" } },
  { sessionId: secondMasterId, masterSessionId: secondMasterId, masterTitle: "双窗协作", provider: "codex", sessionRole: "master", workflowStage: "design", title: "双窗协作", status: "completed", taskIntent: "analysis" },
  ...[1, 2].map((n) => ({ sessionId: `dddddddd-0000-4000-8000-${String(n).padStart(12, "0")}`, masterSessionId: secondMasterId, masterTitle: "双窗协作", provider: "codex", workflowStage: "execute", title: `双窗任务 ${n}`, status: "completed", taskIntent: "analysis" })),
  { sessionId: "v5-sidebar-row", masterSessionId: null, masterTitle: null, provider: "codex", workflowStage: "execute", title: "侧栏悬停布局检查", status: "completed" },
];
for (const [index, seed] of seeds.entries()) {
  const session = { ...seed, cwd: fixtureRoot, masterSessionId: masterId, masterTitle: "Clef 架构升级与并发治理", masterCaller: "antigravity", nativeSessionId: `fixture-${index}`, permissionMode: "auto", modelTier: "standard", ...seed,
    createdAtMs: seed.runId === "old-round" ? createdAtMs - 10000 + index : createdAtMs + index * 100, updatedAtMs: Date.now(), runId: seed.runId || "build-v3", runTitle: "B+C 工作区防冲突 · 中控分屏", activeTurnId: "turn", turnStartedAtMs: createdAtMs, usage: { input: 1000, output: 100, total: 1100, cacheRead: 900 }, totalCommands: index };
  store.upsertSessionMeta(seed.sessionId, session);
  store.writeLiveState(seed.sessionId, { ...session, turnId: "turn", pid: seed.status === "running" ? process.pid : null, currentStep: { kind: seed.status === "queued" ? "queued" : "thinking", label: seed.status === "queued" ? "排队等待工作区释放" : "思考中" }, finalMessage: seed.status === "completed" ? "已完成方案核对" : "" });
  if (seed.status !== "queued") {
    store.appendEvent(seed.sessionId, { type: "turn_start", turnId: "turn", prompt: seed.title, provider: seed.provider, runId: session.runId, runTitle: session.runTitle, workflowStage: seed.workflowStage, label: seed.roleLabel || seed.title, masterSessionId: session.masterSessionId, ts: session.createdAtMs });
    store.appendEvent(seed.sessionId, { type: "message", turnId: "turn", phase: "commentary", text: `已检查 ${seed.title}，正在处理当前任务。\n${"真实会话输出与增量更新。 ".repeat(30)}` });
    if (["completed", "waiting_input"].includes(seed.status)) store.appendEvent(seed.sessionId, { type: "turn_complete", turnId: "turn", status: seed.status, durationMs: 1000,
      finalMessage: seed.questionInfo ? `<agent_bridge_question risk="${seed.questionInfo.riskLevel}">${JSON.stringify({ waitingInput: true, ...seed.questionInfo })}</agent_bridge_question>` : "已完成方案核对", questionInfo: seed.questionInfo ? { waitingInput: true, ...seed.questionInfo } : null });
  }
}
const chromePath = process.env.CLEF_TEST_CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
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
// macOS Chrome needs the login HOME; its profile and every Clef/CLI path stay temporary.
const chrome = spawn(chromePath, ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--remote-debugging-port=0", ...JSON.parse(process.env.CLEF_TEST_CHROME_ARGS || "[]"), `--user-data-dir=${profile}`, "about:blank"], { env: { ...process.env, HOME: chromeHome }, stdio: ["ignore", "ignore", "pipe"] });
let chromeErrors = "";
chrome.stderr.on("data", (b) => { chromeErrors = (chromeErrors + b).slice(-8000); });
let socket;
try {
  const activePort = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 200 && !existsSync(activePort); i++) { if (chrome.exitCode !== null) throw new Error(`Chrome did not start DevTools: ${chromeErrors}`); await sleep(100); }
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
  await waitFor("!document.getElementById('hub-board').classList.contains('hidden') && document.querySelectorAll('.hub-current-run .vr-node').length===6");
  assert.equal(await evaluate("document.querySelectorAll('.master-row').length"), 2);
  assert(await evaluate("document.querySelector('#provider-filters [data-provider=antigravity]').textContent==='Antigravity' && document.querySelector('#provider-filters [data-provider=antigravity]').title==='Antigravity'"));
  assert(await evaluate("(() => {const heads=[...document.querySelectorAll('#list-items > .list-section-head')];return heads.length===2 && heads[0].textContent.includes('· 1') && heads[1].textContent.includes('· 2');})()"));
  // The three-group popup preserves full provider names and fits the sidebar.
  await evaluate("document.getElementById('btn-sidebar-filters').click();window.__filterButtons=[...document.getElementById('provider-filters').children]");
  for (const count of [1, 7, 16, 32]) {
    await evaluate(`(() => {
      const filters=document.getElementById('provider-filters');filters.replaceChildren();
      const labels=['全部','Codex','Claude Code','Agy','OpenCode','pi','dsh'];
      for(let i=0;i<${count};i++) { const button=document.createElement('button');button.className='filter-chip';button.textContent=labels[i] || (i===7 ? 'FutureDriverWithAVeryLongUnbrokenLabel' : 'Future Driver '+i);filters.appendChild(button); }
    })()`);
    for (const sidebarWidth of [312, 260, 200]) {
      await evaluate(`document.querySelector('.pane-list').style.width='${sidebarWidth}px'`);
      const layout = await evaluate(`(() => {
        const filters=document.getElementById('provider-filters'), box=filters.getBoundingClientRect(), status=document.querySelector('.sidebar-filter-choices.status-tabs');
        return {wrap:getComputedStyle(filters).flexWrap,overflowX:getComputedStyle(filters).overflowX,noScroll:filters.scrollWidth<=filters.clientWidth,count:filters.children.length,
          separateCounts:box.bottom<=status.getBoundingClientRect().top && status.scrollWidth<=status.clientWidth,
          buttons:[...filters.children].map(button=>{const r=button.getBoundingClientRect();return button.scrollWidth<=button.clientWidth && r.left>=box.left-1 && r.right<=box.right+1 && r.top>=box.top-1 && r.bottom<=box.bottom+1;})};
      })()`);
      assert.equal(layout.count, count); assert.equal(layout.wrap, "wrap"); assert.equal(layout.overflowX, "visible");
      assert(layout.noScroll && layout.separateCounts && layout.buttons.every(Boolean), `filter clipping: ${count} buttons at ${sidebarWidth}px: ${JSON.stringify(layout)}`);
    }
  }
  await evaluate("document.getElementById('provider-filters').replaceChildren(...window.__filterButtons);delete window.__filterButtons;document.querySelector('.pane-list').style.width=''");
  await evaluate("document.getElementById('btn-sidebar-filters').click()");
  assert(await evaluate("document.getElementById('sidebar-filter-menu').classList.contains('hidden')"));
  for (const width of [280, 240]) {
    await evaluate(`document.getElementById('app').style.gridTemplateColumns='${width}px minmax(0,1fr)';document.querySelector('.session-row[data-id="v5-sidebar-row"]').focus()`);
    const row = await evaluate(`(() => {const row=document.querySelector('.session-row[data-id="v5-sidebar-row"]'), provider=row.querySelector('.row-provider'), actions=row.querySelector('.row-hover-actions'), meta=row.querySelector('.row-meta-text');return {height:row.getBoundingClientRect().height,title:getComputedStyle(row.querySelector('.row-title')).fontSize,meta:getComputedStyle(meta).fontSize,replaced:getComputedStyle(meta).display==='none',staticActions:getComputedStyle(actions).position==='static',overlap:provider.getBoundingClientRect().right>actions.getBoundingClientRect().left+.5,inside:actions.getBoundingClientRect().right<=row.getBoundingClientRect().right};})()`);
    assert.deepEqual(row, { height: 42, title: "13.5px", meta: "10.5px", replaced: true, staticActions: true, overlap: false, inside: true }, `v5 sidebar at ${width}px`);
  }
  await evaluate("document.activeElement.blur();document.getElementById('app').style.gridTemplateColumns=''");
  await evaluate("document.querySelector('.vr-node.queued').click()");
  assert(await evaluate("document.querySelector('.vr-inspector').textContent.includes('切 worktree 并行')"));
  assert.equal(await evaluate("document.querySelectorAll('.hub-attention-item').length"), 2);
  assert(await evaluate("!document.getElementById('hub-attention-normal-question') && !document.getElementById('hub-attention-history-question')"));
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  assert(await evaluate("getComputedStyle(document.querySelector('.hub-current-run .vr-workspace')).gridTemplateColumns.split(' ').length===2"));
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1320, height: 900, deviceScaleFactor: 1, mobile: false });
  assert(await evaluate(`document.querySelector('.hub-attention').textContent.includes('确认排队策略？') && !document.querySelector('.hub-attention').textContent.includes('"question"') `));
  assert(await evaluate("document.querySelector('.vr-history') && !document.querySelector('.hub-history') && !document.querySelector('[data-hub-action=diff]')"));
  assert(await evaluate("[...document.querySelectorAll('#list-items .compact-session-row')].every(n=>n.getBoundingClientRect().height===42 && n.children.length===2)"));
  assert(await evaluate("[...document.querySelectorAll('.vr-node-top')].every(node=>node.scrollWidth<=node.clientWidth+1)"), "provider identity and state must fit inside every step");
  assert.equal(await evaluate("document.getElementById('split-view-label').textContent"), "分屏");
  await evaluate("document.querySelector('[data-workspace-view=split]').click()");
  assert(await evaluate("!document.getElementById('split-empty').classList.contains('hidden') && document.querySelectorAll('.live-pane').length===0 && document.getElementById('split-empty-title').textContent.includes('4 个会话')"));
  await evaluate("document.querySelector('#split-empty [data-hub-action=auto-split]').click()");
  await waitFor("document.querySelectorAll('.live-pane').length===4 && Array.from(document.querySelectorAll('.live-pane-stream')).filter(n=>n.textContent.trim()).length===4");
  assert(await evaluate(`document.getElementById('split-view-label').textContent==='分屏 · 4' && [...document.querySelectorAll('.live-pane-stream')].some(n=>n.textContent.includes('确认排队策略？') && n.textContent.includes('FIFO')) && [...document.querySelectorAll('.live-pane-stream')].every(n=>!n.textContent.includes('agent_bridge_question') && !n.textContent.includes('"waitingInput"'))`));
  assert(await evaluate("document.getElementById('split-grid').dataset.layout==='horizontal' && document.getElementById('split-grid').dataset.count==='4' && document.getElementById('split-grid').scrollWidth>document.getElementById('split-grid').clientWidth"));
  assert(await evaluate("!document.querySelector('.live-pane-badges,.live-pane-foot,.split-footer,#split-chain-context') && getComputedStyle(document.querySelector('.live-pane-stream')).fontSize==='11.5px' && Math.round(document.querySelector('.live-pane-head').getBoundingClientRect().height)===32 && Math.round(document.getElementById('workspace-toolbar').getBoundingClientRect().height)===40"));
  await evaluate("window.__paneKept=document.querySelectorAll('.live-pane')[1]; window.__paneStreamKept=window.__paneKept.querySelector('.live-pane-stream').firstElementChild; window.__paneKept.querySelector('.live-pane-scroll').scrollTop=0");
  await sleep(1200);
  assert(await evaluate("document.querySelectorAll('.live-pane')[1]===window.__paneKept && window.__paneKept.querySelector('.live-pane-stream').firstElementChild===window.__paneStreamKept"));
  const paneScreenshot = await cdp("Page.captureScreenshot", { format: "png" });
  mkdirSync(join(fixtureRoot, "screenshots"), { recursive: true });
  writeFileSync(join(fixtureRoot, "screenshots/ui-split-smoke.png"), Buffer.from(paneScreenshot.data, "base64"));
  for (const layout of ["single", "grid", "horizontal"]) {
    await evaluate(`document.querySelector('[data-hub-action="layout"][data-layout="${layout}"]').click()`);
    assert(await evaluate(`document.getElementById('split-grid').dataset.layout==='${layout}' && document.querySelectorAll('.live-pane').length===4 && document.querySelectorAll('.live-pane')[1]===window.__paneKept && window.__paneKept.querySelector('.live-pane-stream').firstElementChild===window.__paneStreamKept && window.__paneKept.querySelector('.live-pane-scroll').scrollTop===0`));
    assert.equal(await evaluate("document.querySelectorAll('.live-pane:not(.hidden)').length"), layout === "single" ? 1 : 4);
  }
  await evaluate("document.querySelector('[data-hub-action=maximize]').click()");
  assert(await evaluate("document.querySelectorAll('.live-pane.is-maximized').length===1"));
  await evaluate("document.querySelector('.live-pane.is-maximized [data-hub-action=maximize]').click(); document.querySelector('[data-workspace-view=hub]').click()");
  await waitFor("!document.getElementById('hub-board').classList.contains('hidden')");
  const boardScreenshot = await cdp("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(fixtureRoot, "screenshots/ui-hub-smoke.png"), Buffer.from(boardScreenshot.data, "base64"));
  await evaluate(`window.__agentBridgeSelect('${secondMasterId}')`);
  assert(await evaluate(`(async () => {const descriptor=(await(await fetch('/api/providers')).json()).providers.find(p=>p.id==='codex'), label=document.querySelector('.master-row[data-master-id="${secondMasterId}"] .chain-provider');return label.textContent===descriptor.label && label.style.getPropertyValue('--provider-color').includes(descriptor.color);})()`));
  assert.equal(await evaluate("document.querySelectorAll('#split-grid .live-pane').length"), 0, "changing master groups clears all previous pane DOM");
  await evaluate("document.querySelector('[data-workspace-view=hub]').click()");
  await waitFor("document.getElementById('hub-board').textContent.includes('一键分屏 (2)')");
  await evaluate("document.querySelector('[data-workspace-view=split]').click()");
  assert.equal(await evaluate("document.querySelectorAll('#split-grid .live-pane').length"), 0);
  assert.equal(await evaluate("document.getElementById('split-view-label').textContent"), "分屏");
  await evaluate("document.querySelector('#split-empty [data-hub-action=auto-split]').click()");
  await waitFor("document.querySelectorAll('#split-grid .live-pane').length===2 && document.getElementById('split-grid').dataset.count==='2'");
  assert(await evaluate("(() => { const panes=[...document.querySelectorAll('#split-grid .live-pane')].map(n=>n.getBoundingClientRect()); return Math.abs(panes[0].width-panes[1].width)<1 && Math.abs(panes[0].height-panes[1].height)<1 && document.getElementById('split-grid').scrollWidth<=document.getElementById('split-grid').clientWidth+1; })()"));
  await evaluate(`window.__agentBridgeSelect('${masterId}')`);
  assert.equal(await evaluate("document.querySelectorAll('#split-grid .live-pane').length"), 0);
  await evaluate("document.querySelector('[data-workspace-view=single]').click()");
  await waitFor("!document.getElementById('detail-content').classList.contains('hidden')");
  await waitFor("document.querySelector('#detail-stream .bridge-question-summary')?.textContent.includes('确认主会话方案？')");
  assert(await evaluate(`!document.getElementById('detail-stream').textContent.includes('agent_bridge_question') && !document.getElementById('detail-stream').textContent.includes('"waitingInput"')`));
  await evaluate("document.getElementById('btn-bridge-info').click()");
  await waitFor("document.querySelectorAll('.integration-row').length===3");
  assert(await evaluate("Boolean(document.querySelector('[data-mode=deep]')) && !document.querySelector('[data-mode=plan]') && document.querySelectorAll('#settings-providers-body [data-guardrails-text]').length===6"));
  assert(await evaluate("!document.querySelector('#settings-nav select') && !document.getElementById('custom-provider-picker')"));
  await evaluate("document.getElementById('btn-add-custom-provider').click()");
  assert(await evaluate("!document.getElementById('custom-provider-picker') && document.querySelector('.custom-provider-card.is-active-panel [data-custom-field=name]').value==='' && document.querySelector('.custom-provider-card.is-active-panel [data-custom-field=runMode]').value==='cli'"));
  await evaluate("document.querySelector('[data-cli-action=close-detail]').click()");
  await evaluate("document.querySelector('[data-settings-tab=general]').click()");
  assert(await evaluate("!document.getElementById('settings-pane-general').classList.contains('hidden') && document.getElementById('settings-conflict-policy').closest('section').id==='settings-pane-general' && !document.getElementById('settings-default-provider') && !document.getElementById('btn-save-general').classList.contains('hidden')"));
  assert(await evaluate("document.getElementById('settings-dispatch-allow').checked && document.getElementById('settings-dispatch-budget').value==='16' && document.getElementById('settings-dispatch-depth').value==='3'"));
  // A page-only desktop mock verifies payloads without triggering native actions/configuration changes.
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `window.__nativeCalls=[]; window.webkit={messageHandlers:{agentBridge:{postMessage:async (body)=>{window.__nativeCalls.push(body); if(body.action==='pickDirectory') return '/private/tmp'; if(body.action==='getLaunchAtLogin')return {enabled:false};return true;}}}};` });
  await cdp("Page.reload");
  await waitFor("Boolean(document.querySelector('[data-source=all]')) && typeof window.__agentBridgeSelect === 'function'");
  await waitFor("window.__nativeCalls?.some(c=>c.action==='updateBadge') && document.querySelectorAll('.master-row').length===2");
  await evaluate("document.querySelector('[data-workspace-view=single]').click()");
  await waitFor("Boolean(document.querySelector('[data-action=desktop-terminal]'))");
  await evaluate("document.querySelector('[data-action=desktop-terminal]').click()");
  const terminal = await evaluate("window.__nativeCalls.find(c=>c.action==='openTerminal')");
  assert.deepEqual(Object.keys(terminal).sort(), ["action", "sessionId"]);
  await evaluate("document.getElementById('btn-new-session').click()");
  await waitFor("!document.getElementById('detail-new-chat').classList.contains('hidden')");
  await evaluate("document.getElementById('btn-pick-directory').click()");
  await waitFor("document.getElementById('new-cwd').value === '/private/tmp'");
  assert(await evaluate("!document.getElementById('new-driver') && !document.getElementById('new-task-mode') && !document.getElementById('new-as-master')"));
  assert(await evaluate("(() => {const row=document.querySelector('.new-chat-toolbar');return row.children[1].classList.contains('permission-picker') && row.children[3].classList.contains('provider-picker') && row.children[4].classList.contains('model-picker') && row.children[5].classList.contains('effort-picker');})()"));
  // Intercept /api/start in the page: exercise form serialization without starting any worker.
  await evaluate(`window.__originalFetch=window.fetch; window.fetch=(url,opts)=>{if(url==='/api/start'){window.__startBody=JSON.parse(opts.body); return Promise.resolve(new Response(JSON.stringify({ok:false,error:'fixture: request captured'}),{status:400,headers:{'Content-Type':'application/json'}}));}return window.__originalFetch(url,opts);}; document.getElementById('new-permission').value='read-only'; document.getElementById('new-permission').dispatchEvent(new Event('change'));document.getElementById('new-prompt').value='UI fixture only';document.getElementById('new-session-form').requestSubmit();`);
  await waitFor("Boolean(window.__startBody)");
  const startBody = await evaluate("window.__startBody");
  assert.deepEqual(Object.keys(startBody).sort(), ["asMaster", "customProviderId", "cwd", "effort", "model", "permissionMode", "prompt", "provider", "title"]);
  assert.equal(startBody.permissionMode, "read-only");
  assert.equal(startBody.asMaster, true);
  assert.equal(startBody.cwd, "/private/tmp");
  await evaluate("document.getElementById('btn-close-new-session').click(); document.getElementById('btn-bridge-info').click()");
  await waitFor("document.querySelectorAll('.integration-row').length === 3");
  assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
  for (const scheme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await evaluate("document.querySelector('[data-settings-tab=providers]').click()");
    assert(await evaluate("[...document.querySelectorAll('#settings-cli-table .cli-identity')].every(n=>{const icon=n.children[0].getBoundingClientRect(),text=n.children[1].getBoundingClientRect();return icon.width===36 && icon.right+11<=text.left && getComputedStyle(n).gridTemplateColumns.split(' ').length===2;})"));
    assert(await evaluate(`(() => {const app=document.getElementById('app'), header=document.querySelector('#settings-cli-table .cli-columns'), columns=[...header.children].map(n=>n.getBoundingClientRect().left), rows=[...document.querySelectorAll('#settings-cli-table .cli-row,#settings-custom-list .cli-custom-card')];return document.querySelectorAll('#settings-custom-list .cli-custom-card').length===1 && getComputedStyle(app).gridTemplateColumns.split(' ').length===1 && rows.every(row=>row.children.length===5 && [...row.children].every((n,i)=>Math.abs(n.getBoundingClientRect().left-columns[i])<1) && row.querySelector('.cli-primary-slot').querySelectorAll('button').length<=1 && Boolean(row.querySelector('.cli-detail-link'))) && [...document.querySelectorAll('.cli-enable')].every(n=>n.children.length===1 && !n.textContent.trim()) && header.getBoundingClientRect().right<=innerWidth;})()`), 'v5 aligned five-column CLI and populated API tables, switch-only enable and full-width settings shell');
    await evaluate("document.querySelector('.cli-more summary').focus()");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    assert(await evaluate("document.querySelector('.cli-more').open && document.querySelector('.cli-more [data-cli-action=detect]').getBoundingClientRect().height>0"));
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    assert(await evaluate("!document.querySelector('.cli-more').open && document.activeElement===document.querySelector('.cli-more summary') && document.getElementById('app').classList.contains('settings-open')"));
    await evaluate("document.querySelector('.cli-more summary').click();document.querySelector('.cli-heading').click()");
    assert(await evaluate("!document.querySelector('.cli-more').open"));
    const capture = await cdp("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(fixtureRoot, `screenshots/ui-settings-${scheme}.png`), Buffer.from(capture.data, "base64"));
  }
  // Finish only the local fixture sessions; production port 43917 is never used.
  for (const seed of seeds.filter(item => item.masterSessionId !== secondMasterId && item.sessionId !== secondMasterId && item.sessionId !== 'v5-sidebar-row').sort((a, b) => Number(a.sessionId === masterId) - Number(b.sessionId === masterId))) {
    store.writeLiveState(seed.sessionId, { ...store.readLiveState(seed.sessionId), status: "completed", questionInfo: null, pid: null, completedAtMs: Date.now(), updatedAtMs: Date.now(), currentStep: { kind: "done", label: "已完成" } });
    store.appendEvent(seed.sessionId, { type: "turn_complete", turnId: "turn", status: "completed", durationMs: 1000, finalMessage: "本轮已完成", questionInfo: null });
  }
  await evaluate(`document.getElementById('btn-close-settings').click();window.__agentBridgeSelect('${masterId}');document.querySelector('[data-workspace-view=hub]').click()`);
  await waitFor("!document.querySelector('.hub-attention') && document.querySelector('.hub-current-run .vr-end-a.complete')");
  assert(await evaluate("!document.querySelector('.hub-global-stats,.hub-stage-progress,.hub-result-summary,#hub-board .question-decision-receipt') && getComputedStyle(document.querySelector('.vr-round-heading h2')).fontSize==='25px' && !document.querySelector('.vr-workspace.has-question') && Math.abs(document.querySelector('.vr-workspace').getBoundingClientRect().width-document.querySelector('.vr-canvas').getBoundingClientRect().width)<2 && Boolean(document.querySelector('.vr-boundary-path').getAttribute('d'))"));
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  for (const scheme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await sleep(150); // Let existing theme transitions settle before visual capture.
    const capture = await cdp("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(fixtureRoot, `screenshots/ui-v5-complete-${scheme}.png`), Buffer.from(capture.data, "base64"));
  }
  const singleTask = 'dddddddd-0000-4000-8000-000000000001';
  for (const id of [singleTask, secondMasterId]) {
    store.upsertSessionMeta(id, { runId: 'single-v6', activeTurnId: 'single-turn', updatedAtMs: Date.now() });
    store.writeLiveState(id, { ...store.readLiveState(id), turnId: 'single-turn', status: 'completed', completedAtMs: Date.now() });
    store.appendEvent(id, { type: 'turn_start', turnId: 'single-turn', provider: 'codex', runId: 'single-v6', label: '核对完整验收结论', workflowStage: 'verify' });
    store.appendEvent(id, { type: 'turn_complete', turnId: 'single-turn', status: 'completed', finalMessage: '已确认全部结果' });
  }
  await evaluate(`window.__agentBridgeSelect('${secondMasterId}');document.querySelector('[data-workspace-view=hub]').click()`);
  await waitFor("Boolean(document.querySelector('.vr-canvas.is-short .vr-end-a.complete'))");
  assert(await evaluate("document.querySelectorAll('.vr-canvas .vr-node').length===1 && document.querySelector('.vr-canvas').getBoundingClientRect().height===340 && !document.querySelector('.hub-attention') && !document.querySelector('.hub-history')"));
  for (const scheme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await sleep(150);
    const capture = await cdp("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(fixtureRoot, `screenshots/ui-v5-single-${scheme}.png`), Buffer.from(capture.data, "base64"));
  }
  const screenshot = await cdp("Page.captureScreenshot", { format: "png" });
  mkdirSync(join(fixtureRoot, "screenshots"), { recursive: true });
  writeFileSync(join(fixtureRoot, "screenshots/ui-smoke.png"), Buffer.from(screenshot.data, "base64"));
  console.log("PASS browser and desktop-mock UI: UI v5 continuous flow and task hierarchy; 1/7/16/32 wrapped filters at 312/260/200px without clipping/full titles, 42px shared rows, filter popup, readable detail/pane questions, direct blank provider form; general tab, empty/explicit split; dynamic 2/4 panes; horizontal/grid/single preserve DOM/scroll; compact 40px toolbar/32px pane heads; cross-master zero orphans; maximize, tiers/guardrails, settings, directory picker, sessionId-only terminal, start whitelist; 0 JS exceptions");
  console.log(`Screenshot: ${join(fixtureRoot, "screenshots/ui-smoke.png")}`);
} finally {
  socket?.close();
  chrome.kill("SIGTERM");
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
