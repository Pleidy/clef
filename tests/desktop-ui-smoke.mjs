#!/usr/bin/env node
/** Optional browser smoke with a temporary profile. CLEF_TEST_CHROME_ARGS appends a JSON array of flags; empty by default. */
import assert from "node:assert/strict";
import { installFakeClis } from "./fixtures/environment.mjs";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
if ((process.env.CODEX_SANDBOX || process.env.AGENT_BRIDGE_ROLE) && process.env.CLEF_TEST_CHROME_ALLOW !== "1") {
  console.log("blocked: sandboxed"); process.exit(2);
}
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
const fixtureWorkers = [];
let chrome, server, socket;
try {
  mkdirSync(process.env.CLEF_FIXTURE_DIR, { recursive: true });
  for (const [index, seed] of seeds.entries()) {
    const session = { ...seed, cwd: fixtureRoot, masterSessionId: masterId, masterTitle: "Clef 架构升级与并发治理", masterCaller: "antigravity", nativeSessionId: `fixture-${index}`, permissionMode: "auto", modelTier: "standard", ...seed,
      createdAtMs: seed.runId === "old-round" ? createdAtMs - 10000 + index : createdAtMs + index * 100, updatedAtMs: Date.now(), runId: seed.runId || "build-v3", runTitle: "B+C 工作区防冲突 · 中控分屏", activeTurnId: "turn", turnStartedAtMs: createdAtMs, usage: { input: 1000, output: 100, total: 1100, cacheRead: 900 }, totalCommands: index };
    let pid = null;
    if (seed.status === "running") {
      const worker = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      fixtureWorkers.push(worker);
      await once(worker, "spawn");
      pid = worker.pid;
      // Monitor verifies session-specific worker identity as well as PID liveness.
      writeFileSync(join(process.env.CLEF_FIXTURE_DIR, `${pid}.process.json`), JSON.stringify({ pid, ppid: process.pid, pgid: 0,
        command: `${process.execPath} ${fileURLToPath(new URL("../core/worker-exec.mjs", import.meta.url))} agent-bridge-job-${seed.sessionId}-fixture.json` }));
    }
    store.upsertSessionMeta(seed.sessionId, session);
    store.writeLiveState(seed.sessionId, { ...session, turnId: "turn", pid, currentStep: { kind: seed.status === "queued" ? "queued" : "thinking", label: seed.status === "queued" ? "排队等待工作区释放" : "思考中" }, finalMessage: seed.status === "completed" ? "已完成方案核对" : "" });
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
  ({ server } = await import("../monitor/server.mjs"));
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const profile = mkdtempSync(join(tmpdir(), "agent-bridge-ui-"));
  // macOS Chrome needs the login HOME; its profile and every Clef/CLI path stay temporary.
  chrome = spawn(chromePath, ["--headless=new", "--use-mock-keychain", "--password-store=basic", "--no-sandbox", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--remote-debugging-port=0", ...JSON.parse(process.env.CLEF_TEST_CHROME_ARGS || "[]"), `--user-data-dir=${profile}`, "about:blank"], { env: { ...process.env, HOME: chromeHome }, stdio: ["ignore", "ignore", "pipe"] });
  let chromeErrors = "";
  chrome.stderr.on("data", (b) => { chromeErrors = (chromeErrors + b).slice(-8000); });
  const activePort = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 200 && !existsSync(activePort); i++) { if (chrome.signalCode !== null) throw new Error(`blocked: chrome aborted (${chrome.signalCode})`); if (chrome.exitCode !== null) throw new Error(`Chrome did not start DevTools: ${chromeErrors}`); await sleep(100); }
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
    throw new Error(`UI timeout: ${expression}\n${JSON.stringify(await evaluate("(() => {const view=document.querySelector('.vr-viewport'),stage=document.querySelector('.vr-stage');return {zoom:document.querySelector('.canvas-ratio output')?.textContent,width:innerWidth,height:innerHeight,viewport:view&&[view.clientWidth,view.clientHeight,view.scrollWidth,view.scrollHeight],stage:stage?.getAttribute('style'),title:document.getElementById('switcher-title')?.textContent,stream:document.getElementById('detail-stream')?.textContent.slice(-500)};})()"))}`);
  };
  const waitForHubDraw = async (condition = "true") => {
    await evaluate("new Promise(resolve=>{let last='',stable=0;function frame(){const view=document.querySelector('.vr-viewport'),size=view?[view.offsetWidth,view.offsetHeight].join(','):'';stable=size===last?stable+1:0;last=size;if(stable>=3)resolve();else requestAnimationFrame(frame);}requestAnimationFrame(frame);})");
    return waitFor(`(${condition}) && (() => {
    const stage = document.querySelector('.vr-stage'), viewport = document.querySelector('.vr-viewport');
    if (!stage?.style.height || !stage.style.transform) return false;
    const zoom = parseFloat(document.querySelector('.canvas-ratio output').textContent) / 100;
    const sizer=document.querySelector('.vr-sizer');
    return Math.abs(parseFloat(sizer.style.width)-Math.max(viewport.clientWidth,parseFloat(stage.style.width)*zoom))<1 && Math.abs(parseFloat(sizer.style.height)-Math.max(viewport.clientHeight,parseFloat(stage.style.height)*zoom))<1;
  })()`);
  };
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1320, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/` });
  await waitFor("Boolean(document.querySelector('[data-source=all]')) && typeof window.__agentBridgeSelect === 'function'");
  await waitFor("!document.getElementById('detail-content').classList.contains('hidden') && document.querySelector('#detail-workspace-tabs [data-workspace-view=hub]')");
  await evaluate("document.querySelector('#detail-workspace-tabs [data-workspace-view=hub]').click()");
  await waitForHubDraw("!document.getElementById('hub-board').classList.contains('hidden') && document.querySelectorAll('.vr-node').length===6");
  await waitFor("document.querySelectorAll('.vr-node.running').length===2 && document.querySelectorAll('.vr-current-anchor').length===2");
  assert.equal(await evaluate("document.querySelectorAll('.master-row').length"), 3);
  assert(await evaluate("document.querySelector('#provider-filters [data-provider=antigravity]').textContent==='Antigravity' && document.querySelector('#provider-filters [data-provider=antigravity]').title==='Antigravity'"));
  assert(await evaluate("(() => {const heads=[...document.querySelectorAll('#list-items > .list-section-head')];return heads.length===2 && heads[0].textContent.trim()==='进行中' && heads[1].textContent.trim().startsWith('今天');})()"));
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
  await waitForHubDraw();
  assert(await evaluate("getComputedStyle(document.querySelector('.vr-workspace')).gridTemplateColumns.split(' ').length===2"));
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1320, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitForHubDraw();
  assert(await evaluate(`document.querySelector('.hub-attention').textContent.includes('确认排队策略？') && !document.querySelector('.hub-attention').textContent.includes('"question"') `));
  assert(await evaluate("document.querySelector('.vr-history') && !document.querySelector('.hub-history') && !document.querySelector('[data-hub-action=diff]')"));
  assert(await evaluate("[...document.querySelectorAll('#list-items .compact-session-row')].every(n=>n.getBoundingClientRect().height===42 && n.children.length===2)"));
  assert(await evaluate("[...document.querySelectorAll('.vr-node-top')].every(node=>node.scrollWidth<=node.clientWidth+1)"), "provider identity and state must fit inside every step");
  assert(await evaluate("document.querySelectorAll('.vr-round-heading [data-workspace-view]').length===3 && !document.querySelector('[data-hub-action=auto-split]')"));
  await evaluate("document.querySelector('[data-workspace-view=live]').click()");
  await waitFor("document.querySelectorAll('.live-pane').length===3 && [...document.querySelectorAll('.live-pane-stream')].every(n=>n.textContent.trim())");
  assert(await evaluate("Boolean(document.querySelector('.live-workspace-heading [data-workspace-view=live].active')) && document.querySelectorAll('.live-pane[data-status=waiting_input]').length===1 && !document.querySelector('.live-pane[data-status=queued]')"));
  assert(await evaluate("document.querySelector('.live-pane .question-panel .question-choices') && document.querySelector('.live-pane [data-hub-action=resolve-waiting]')"));
  assert(await evaluate("[...document.querySelectorAll('.live-pane')].every(p=>p.querySelector('[data-hub-action=view-session]')) && !document.querySelector('[data-hub-action=maximize]')"));
  for (const [scheme, split, pane, border, head, divider] of [
    ["light", "rgb(243, 246, 250)", "rgb(255, 255, 255)", "rgb(219, 227, 239)", "rgb(250, 251, 255)", "rgb(232, 236, 243)"],
    ["dark", "rgb(19, 23, 30)", "rgb(26, 28, 32)", "rgb(54, 64, 82)", "rgb(32, 37, 47)", "rgb(50, 59, 74)"],
  ]) {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await waitFor(`getComputedStyle(document.querySelector('.live-pane')).backgroundColor === '${pane}'`);
    assert.deepEqual(await evaluate(`(() => {
      const pane=getComputedStyle(document.querySelector('.live-pane[data-status=running]')), head=getComputedStyle(document.querySelector('.live-pane-head'));
      return [getComputedStyle(document.getElementById('live-workspace')).backgroundColor,pane.backgroundColor,pane.borderTopColor,pane.borderTopWidth,head.backgroundColor,head.borderBottomColor];
    })()`), [split, pane, border, "1px", head, divider], `${scheme}: live pane surfaces and borders`);
  }
  await evaluate(`(() => {
    window.__paneKept=document.querySelectorAll('.live-pane')[1];
    window.__paneStreamKept=window.__paneKept.querySelector('.live-pane-stream').firstElementChild;
    window.__paneKept.querySelector('.live-pane-scroll').scrollTop=0;
    window.__headKept=document.querySelector('.live-pane .open-session');
    window.__stopKept=document.querySelector('.live-pane[data-status=running] [data-hub-action=stop]');
    window.__stopKept.disabled=true;
    document.querySelector('.live-pane [data-action=question-other]').click();
    window.__answerKept=document.querySelector('.live-pane textarea');
    window.__answerKept.value='保持输入与选区';window.__answerKept.dispatchEvent(new Event('input',{bubbles:true}));
    window.__answerKept.setSelectionRange(1,4);
    window.__panePolls=0;window.__pollFetch=window.fetch;
    window.fetch=async (...args)=>{const response=await window.__pollFetch(...args);if(String(args[0]).startsWith('/api/session?'))window.__panePolls++;return response;};
  })()`);
  const pushedId = await evaluate("document.querySelector('.live-pane[data-status=running]').dataset.paneKey");
  store.appendEvent(pushedId, { type: "message", turnId: "turn", text: "SSE incremental fixture output" });
  await waitFor("[...document.querySelectorAll('.live-pane-stream')].some(n=>n.textContent.includes('SSE incremental fixture output'))");
  assert.equal(await evaluate("window.__panePolls"), 0, "connected SSE replaces pane GET polling");
  assert(await evaluate("document.querySelectorAll('.live-pane')[1]===window.__paneKept && window.__paneKept.querySelector('.live-pane-stream').firstElementChild===window.__paneStreamKept"));
  assert(await evaluate(`document.querySelector('.live-pane .open-session')===window.__headKept &&
    document.querySelector('.live-pane[data-status=running] [data-hub-action=stop]')===window.__stopKept && window.__stopKept.disabled &&
    document.querySelector('.live-pane textarea')===window.__answerKept && document.activeElement===window.__answerKept &&
    window.__answerKept.value==='保持输入与选区' && window.__answerKept.selectionStart===1 && window.__answerKept.selectionEnd===4`), "SSE preserves header controls, disabled state, input focus and selection");
  await evaluate("window.fetch=window.__pollFetch;window.__stopKept.disabled=false;window.__answerKept.blur();document.querySelector('.live-pane [data-action=question-other]').click()");
  const paneScreenshot = await cdp("Page.captureScreenshot", { format: "png" });
  mkdirSync(join(fixtureRoot, "screenshots"), { recursive: true });
  writeFileSync(join(fixtureRoot, "screenshots/ui-live-smoke.png"), Buffer.from(paneScreenshot.data, "base64"));
  await evaluate("document.querySelector('[data-workspace-view=hub]').click()");
  await waitForHubDraw("!document.getElementById('hub-board').classList.contains('hidden')");
  await evaluate("window.__clefToggleSidebar()");
  await waitForHubDraw("document.getElementById('app').classList.contains('sidebar-collapsed')");
  assert(await evaluate("getComputedStyle(document.querySelector('.vr-round-heading [data-action=toggle-sidebar]')).display!=='none'"));
  await evaluate("document.querySelector('.vr-round-heading [data-action=toggle-sidebar]').click()");
  await waitForHubDraw("!document.getElementById('app').classList.contains('sidebar-collapsed')");
  // Classic scrollbars must not introduce horizontal overflow at 100% or below.
  for (const [width, height] of [[1320, 900], [1440, 900]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await waitForHubDraw();
    const fixedBoxes = await evaluate("(() => Object.fromEntries(['.vr-round-heading','.vr-canvas','.vr-inspector'].map(selector=>{const r=document.querySelector(selector).getBoundingClientRect();return [selector,[r.x,r.y,r.width,r.height]];})))()");
    assert.equal(fixedBoxes['.vr-round-heading'][3],48); assert.equal(fixedBoxes['.vr-inspector'][3],110);
    assert(await evaluate("!document.getElementById('workspace-toolbar') && document.documentElement.scrollHeight<=innerHeight && document.body.scrollHeight<=innerHeight"));
    assert(await evaluate("(() => {const history=document.querySelector('.vr-history').getBoundingClientRect(),zoom=document.querySelector('.canvas-ratio').getBoundingClientRect();return zoom.left>=history.right&&Math.abs(zoom.y-history.y)<5;})()"));
    for (const percent of [50, 100, 120, 150]) {
      await evaluate(`(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key:'0', metaKey:true, bubbles:true }));
        const action=${percent}<100?'zoom-out':'zoom-in';
        for(let i=0;i<Math.abs(${percent}-100)/10;i++) document.querySelector('[data-hub-action="'+action+'"]').click();
      })()`);
      await waitForHubDraw(`document.querySelector('.canvas-ratio output')?.textContent === '${percent}%'`);
      assert.deepEqual(await evaluate("(() => Object.fromEntries(['.vr-round-heading','.vr-canvas','.vr-inspector'].map(selector=>{const r=document.querySelector(selector).getBoundingClientRect();return [selector,[r.x,r.y,r.width,r.height]];})))()"),fixedBoxes, `${width}px / ${percent}%: zoom cannot move or resize canvas/inspector`);
      const viewport = await evaluate("(() => {const view=document.querySelector('.vr-viewport');return {clientWidth:view.clientWidth,scrollWidth:view.scrollWidth};})()");
      if (percent <= 100) assert(viewport.scrollWidth <= viewport.clientWidth, `${width}px / ${percent}%: horizontal overflow ${JSON.stringify(viewport)}`);
      else assert(await evaluate("(() => {const view=document.querySelector('.vr-viewport');return view.scrollHeight>view.clientHeight||view.scrollWidth>view.clientWidth;})()"), `${width}px / ${percent}%: enlarged content scrolls inside its viewport`);
      assert(await evaluate("document.querySelectorAll('.vr-node.running').length===2 && document.querySelectorAll('.vr-current-anchor').length===2"));
      assert(await evaluate("(() => {const stage=document.querySelector('.vr-stage'),box=stage.getBoundingClientRect();return [...stage.querySelectorAll('.vr-node,.vr-main,.vr-end')].every(n=>{const r=n.getBoundingClientRect();return r.left>=box.left-1&&r.right<=box.right+1&&r.top>=box.top-1&&r.bottom<=box.bottom+1;});})()"));
    }
    await evaluate("document.querySelector('[data-hub-action=zoom-fit]').click()");
    await waitForHubDraw("parseFloat(document.querySelector('.canvas-ratio output')?.textContent)<=100");
    assert(await evaluate("document.querySelector('.vr-viewport').scrollWidth<=document.querySelector('.vr-viewport').clientWidth"));
  }
  // Narrow browser panes: the board follows its own width like the live view (no clipped header/toolbar/inspector).
  for (const [width, height] of [[400, 700], [560, 760], [790, 900]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await waitForHubDraw("!document.getElementById('hub-board').classList.contains('hidden')");
    await evaluate("document.querySelector('[data-hub-action=zoom-fit]').click()");
    await waitForHubDraw("parseFloat(document.querySelector('.canvas-ratio output')?.textContent)<=100");
    const clipped = await evaluate("(() => {const board=document.getElementById('hub-board').getBoundingClientRect();return [...document.querySelectorAll('#hub-board .vr-round-heading *, #hub-board .vr-canvas-head *, #hub-board .vr-inspector *')].filter(el=>{const r=el.getBoundingClientRect();return el.tagName!=='BR'&&el.getClientRects().length&&r.width>0&&r.right>board.right+1;}).map(el=>el.className||el.tagName);})()");
    assert.deepEqual(clipped, [], `${width}px: board chrome overflows ${JSON.stringify(clipped)}`);
    const fit = await evaluate("(() => {const v=document.querySelector('.vr-viewport'),i=document.querySelector('.vr-inspector');return {content:document.querySelector('.vr-content').getBoundingClientRect().width,board:document.getElementById('hub-board').getBoundingClientRect().width,scroll:v.scrollWidth,client:v.clientWidth,ish:i.scrollHeight,ich:i.clientHeight};})()");
    assert(fit.content <= fit.board + 1 && fit.scroll <= fit.client && fit.ish <= fit.ich + 1, `${width}px: board must fit its pane after 适应 ${JSON.stringify(fit)}`);
  }
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1320, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitForHubDraw();
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1320, height: 900, deviceScaleFactor: 1, mobile: false });
  await waitForHubDraw();
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'0',metaKey:true,bubbles:true}))");
  await waitForHubDraw("document.querySelector('.canvas-ratio output')?.textContent==='100%'");
  await evaluate("window.__narrowCanvas=document.createElement('style');document.head.appendChild(window.__narrowCanvas)");
  try {
    for (const width of [380, 430]) {
      await evaluate(`window.__narrowCanvas.textContent='#hub-board .vr-viewport{width:${width}px;max-width:none}'`);
      await waitForHubDraw(`document.querySelector('.vr-viewport').offsetWidth===${width}`);
      for (const percent of [50, 100, 150]) {
        await evaluate(`(() => {
          document.dispatchEvent(new KeyboardEvent('keydown',{key:'0',metaKey:true,bubbles:true}));
          const action=${percent}<100?'zoom-out':'zoom-in';
          for(let i=0;i<Math.abs(${percent}-100)/10;i++) document.querySelector('[data-hub-action="'+action+'"]').click();
        })()`);
        await waitFor(`(() => {
          const view=document.querySelector('.vr-viewport'), stage=document.querySelector('.vr-stage'), zoom=${percent}/100;
          return view.offsetWidth===${width} && stage.style.height && document.querySelector('.canvas-ratio output').textContent==='${percent}%' &&
            parseFloat(stage.style.width)>view.clientWidth;
        })()`);
        assert(await evaluate(`(() => {
          const stage=document.querySelector('.vr-stage'), box=stage.getBoundingClientRect(), view=document.querySelector('.vr-viewport');
          return view.scrollWidth>=Math.ceil(parseFloat(document.querySelector('.vr-sizer').style.width))-1 &&
            [...stage.querySelectorAll('.vr-main,.vr-node,.vr-end')].every(node=>{const r=node.getBoundingClientRect();return r.left>=box.left-1&&r.right<=box.right+1&&r.top>=box.top-1&&r.bottom<=box.bottom+1;}) &&
            [...stage.querySelectorAll('.vr-wrap')].every(path=>{const b=path.getBBox();return b.x>=0&&b.x+b.width<=parseFloat(stage.style.width);});
        })()`), `${width}px / ${percent}%: cards and U bends remain inside the scrollable stage`);
      }
    }
  } finally { await evaluate("window.__narrowCanvas.remove()"); }
  await waitForHubDraw();
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'0',metaKey:true,bubbles:true}))");
  await waitForHubDraw("document.querySelector('.canvas-ratio output')?.textContent==='100%'");
  assert(await evaluate("document.querySelector('.vr-viewport').scrollWidth<=document.querySelector('.vr-viewport').clientWidth"));
  await evaluate("document.querySelector('.vr-history summary').click()");
  assert(await evaluate("document.querySelector('.vr-history').open && document.querySelector('.v6-history-popover').textContent.includes('主会话累计')"));
  const historyCapture=await cdp("Page.captureScreenshot",{format:"png"});
  writeFileSync(join(fixtureRoot,"screenshots/ui-v8-history.png"),Buffer.from(historyCapture.data,"base64"));
  await evaluate("document.querySelector('.vr-history summary').click()");
  const boardScreenshot = await cdp("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(fixtureRoot, "screenshots/ui-hub-smoke.png"), Buffer.from(boardScreenshot.data, "base64"));
  await evaluate(`window.__agentBridgeSelect('${secondMasterId}')`);
  await evaluate("document.querySelector('#detail-workspace-tabs [data-workspace-view=hub]').click()");
  assert(await evaluate(`(async () => {const descriptor=(await(await fetch('/api/providers')).json()).providers.find(p=>p.id==='codex'), label=document.querySelector('.master-row[data-master-id="${secondMasterId}"] .chain-provider');return label.textContent.trim()===descriptor.label && label.style.getPropertyValue('--provider-color').includes(descriptor.color);})()`));
  assert.equal(await evaluate("document.querySelectorAll('#live-grid .live-pane').length"), 0, "changing workspaces clears previous panes");
  await evaluate("document.querySelector('[data-workspace-view=live]').click()");
  await waitFor("!document.getElementById('live-empty').classList.contains('hidden')");
  assert(await evaluate("document.querySelector('.live-view-label').textContent==='实时会话' && document.getElementById('live-empty').textContent.includes('当前任务没有实时会话')"));
  await evaluate(`window.__agentBridgeSelect('${masterId}')`);
  await evaluate("document.querySelector('#detail-workspace-tabs [data-workspace-view=hub]').click()");
  await waitFor("Boolean(document.querySelector('.vr-main[data-hub-action=view-session]'))");
  await evaluate("document.querySelector('.vr-main').click()");
  await waitFor("!document.getElementById('detail-content').classList.contains('hidden')");
  assert(await evaluate("!document.getElementById('workspace-toolbar') && Boolean(document.querySelector('#detail-workspace-tabs [data-workspace-view=hub]'))"));
  await waitFor("document.querySelector('#detail-stream .bridge-question-summary')?.textContent.includes('确认主会话方案？')");
  assert(await evaluate(`!document.getElementById('detail-stream').textContent.includes('agent_bridge_question')`));
  await evaluate("document.getElementById('btn-bridge-info').click()");
  await waitFor("document.querySelectorAll('.integration-row').length===3");
  assert(await evaluate("document.querySelectorAll('#settings-providers-body .named-profile[data-profile-id=default]').length===6 && !document.querySelector('[data-zone-field=binPath]') && !document.querySelector('[data-zone-field=defaultCwd]')"));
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
  await waitFor("window.__nativeCalls?.some(c=>c.action==='updateBadge') && document.querySelectorAll('.master-row').length===3");
  await evaluate("document.querySelector('#detail-workspace-tabs [data-workspace-view=hub]').click()");
  await waitForHubDraw();
  await evaluate("document.querySelector('.vr-main[data-hub-action=view-session]').click()");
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
  // Intercept the new-session command in the page: exercise form serialization without starting any worker.
  await evaluate(`window.__originalFetch=window.fetch; window.fetch=(url,opts)=>{if(url==='/api/sessions/command'&&JSON.parse(opts.body).start){window.__startBody=JSON.parse(opts.body).start; return Promise.resolve(new Response(JSON.stringify({ok:false,error:'fixture: request captured'}),{status:400,headers:{'Content-Type':'application/json'}}));}return window.__originalFetch(url,opts);}; document.getElementById('new-permission').value='ask'; document.getElementById('new-permission').dispatchEvent(new Event('change'));document.getElementById('new-prompt').value='UI fixture only';document.getElementById('new-session-form').requestSubmit();`);
  await waitFor("Boolean(window.__startBody)");
  const startBody = await evaluate("window.__startBody");
  assert.deepEqual(Object.keys(startBody).sort(), ["asMaster", "attachments", "customProviderId", "cwd", "effort", "fast", "model", "noProject", "permissionMode", "prompt", "provider", "title"]);
  assert.equal(startBody.permissionMode, "ask");
  assert.equal(startBody.asMaster, true);
  assert.equal(startBody.cwd, "/private/tmp");
  await evaluate("document.getElementById('btn-close-new-session').click(); document.getElementById('btn-bridge-info').click()");
  await waitFor("document.querySelectorAll('.integration-row').length === 3");
  assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
  for (const scheme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await evaluate("document.querySelector('[data-settings-tab=providers]').click()");
    assert(await evaluate("[...document.querySelectorAll('#settings-cli-table .cli-row')].every(row=>row.children.length===5 && row.querySelector('[data-cli-action=detail]').tagName==='BUTTON' && row.querySelector('.cli-row-mark').getBoundingClientRect().width===28 && row.getBoundingClientRect().right<=innerWidth)"));
    assert(await evaluate("!document.querySelector('.cli-columns') && document.querySelector('#settings-custom-list .cli-custom-card').children.length===5 && [...document.querySelectorAll('.cli-main-action')].every(n=>n.getBoundingClientRect().height===28 && !/v[0-9]/.test(n.textContent))"));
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
  // Keep the enable/disable request in the page mock; no CLI probe is needed.
  await evaluate(`(async () => {
    window.__toggleSettings=(await(await fetch('/api/settings')).json()).settings;window.__toggleFetch=window.fetch;
    window.fetch=(url,options)=>{
      if(url!=='/api/providers/enable')return window.__toggleFetch(url,options);
      const body=JSON.parse(options.body);window.__toggleSettings.providers[body.provider].enabled=body.enabled;
      return Promise.resolve(new Response(JSON.stringify({ok:true,status:'ok',settings:window.__toggleSettings}),{headers:{'Content-Type':'application/json'}}));
    };
  })()`);
  try {
    for (const enabled of [false, true]) {
      await evaluate("document.querySelector('.cli-provider[data-provider-key=cli-codex] .cli-switch').click()");
      await waitFor(`document.querySelector('.cli-provider[data-provider-key=cli-codex] .cli-switch')?.getAttribute('aria-checked')==='${enabled}'`);
      assert(await evaluate("!document.querySelector('.cli-provider[data-provider-key=cli-codex]').classList.contains('focused') && !document.querySelector('.cli-provider[data-provider-key=cli-codex] .cli-state').textContent.includes('检测中')"), `${enabled ? 'enable' : 'disable'} leaves no stale focused/checking state`);
    }
  } finally { await evaluate("window.fetch=window.__toggleFetch"); }
  // Finish only the local fixture sessions; production port 43917 is never used.
  for (const seed of seeds.filter(item => item.masterSessionId !== secondMasterId && item.sessionId !== secondMasterId && item.sessionId !== 'v5-sidebar-row').sort((a, b) => Number(a.sessionId === masterId) - Number(b.sessionId === masterId))) {
    store.writeLiveState(seed.sessionId, { ...store.readLiveState(seed.sessionId), status: "completed", questionInfo: null, pid: null, completedAtMs: Date.now(), updatedAtMs: Date.now(), currentStep: { kind: "done", label: "已完成" } });
    store.appendEvent(seed.sessionId, { type: "turn_complete", turnId: "turn", status: "completed", durationMs: 1000, finalMessage: "本轮已完成", questionInfo: null });
    if (seed.sessionId !== masterId) store.appendEvent(seed.sessionId, { type: "turn.result_delivered", turnId: "turn" });
  }
  await evaluate(`document.getElementById('btn-close-settings').click();window.__agentBridgeSelect('${masterId}');document.querySelector('[data-workspace-view=hub]').click()`);
  await waitForHubDraw("!document.querySelector('.hub-attention') && document.querySelector('.vr-end.complete')");
  assert(await evaluate("!document.querySelector('.hub-global-stats,.hub-stage-progress,.hub-result-summary,#hub-board .question-decision-receipt') && getComputedStyle(document.querySelector('.vr-round-heading h2')).fontSize==='17px' && !document.querySelector('.vr-workspace.has-question') && Math.abs(document.querySelector('.vr-canvas').parentElement.clientWidth-document.querySelector('.vr-canvas').getBoundingClientRect().width)<2 && Boolean(document.querySelector('.vr-boundary-path').getAttribute('d'))"));
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await waitForHubDraw();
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
  store.appendEvent(singleTask, { type: "turn.result_delivered", turnId: "single-turn" });
  await evaluate(`window.__agentBridgeSelect('${secondMasterId}');document.querySelector('[data-workspace-view=hub]').click()`);
  await waitForHubDraw("document.querySelector('.vr-canvas .vr-end.complete') && document.querySelectorAll('.vr-canvas .vr-node').length===1");
  assert(await evaluate("document.querySelectorAll('.vr-canvas .vr-node').length===1 && document.querySelector('.vr-stage').getBoundingClientRect().height===255 && !document.querySelector('.hub-attention') && !document.querySelector('.hub-history')"));
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'0',metaKey:true,bubbles:true}));for(let i=0;i<5;i++)document.querySelector('[data-hub-action=zoom-out]').click()");
  await waitForHubDraw("document.querySelector('.canvas-ratio output')?.textContent==='50%'");
  await evaluate("document.querySelector('[data-hub-action=zoom-fit]').click()");
  await waitForHubDraw("document.querySelector('.canvas-ratio output')?.textContent==='100%'");
  for (const scheme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    await sleep(150);
    const capture = await cdp("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(fixtureRoot, `screenshots/ui-v5-single-${scheme}.png`), Buffer.from(capture.data, "base64"));
  }
  await cdp("Emulation.setDeviceMetricsOverride",{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  const desktopId = "v8-desktop-master", projectDir = join(fixtureRoot,"Clef"); mkdirSync(projectDir);
  for (const name of ["goRun","claude-manager"]) {
    const cwd=join(fixtureRoot,name);mkdirSync(cwd);execFileSync("git",["init","-q",cwd]);
    store.upsertSessionMeta(`project-${name}`,{provider:"codex",cwd,status:"completed",title:name,createdAtMs:Date.now()});
  }
  const desktopStarted=Date.now()-300000, desktopEnded=Date.now()-1000;
  const desktopMeta={provider:"codex",nativeSessionId:"v8-no-native",sessionRole:"master",masterSessionId:desktopId,masterCaller:"desktop",cwd:projectDir,
    title:"cx1209｜Clef｜Hi,你能为我做什么（1）",model:"gpt-6.1-sol",effort:"max",permissionMode:"auto",status:"interrupted",createdAtMs:desktopStarted,updatedAtMs:Date.now(),runId:"chat-v8",runTitle:"桌面聊天"};
  store.upsertSessionMeta(desktopId,desktopMeta);
  store.appendEvent(desktopId,{type:"turn_start",turnId:"chat-1",prompt:"Hi，你能为我做什么",ts:desktopStarted,runId:"chat-v8"});
  store.appendEvent(desktopId,{type:"turn_complete",turnId:"chat-1",status:"completed",durationMs:72000,finalMessage:"可以帮你阅读代码、检查启动脚本、实施修改并验证结果。",ts:desktopStarted+72000});
  store.appendEvent(desktopId,{type:"turn_start",turnId:"chat-2",prompt:"帮我检查一下 monitor 的启动脚本",ts:desktopEnded-187000,runId:"chat-v8"});
  store.appendEvent(desktopId,{type:"turn_complete",turnId:"chat-2",status:"interrupted",durationMs:187000,ts:desktopEnded});
  store.writeLiveState(desktopId,{...desktopMeta,turnId:"chat-2",turnStartedAtMs:desktopEnded-187000,completedAtMs:desktopEnded,pid:null});
  await evaluate(`localStorage.setItem('clef.newSession.lastUsed',JSON.stringify({cwd:${JSON.stringify(join(projectDir,'.clef/worktrees/deleted'))}}))`);
  await cdp("Page.navigate", {url:`http://127.0.0.1:${port}/?sessionId=${desktopId}`});
  await waitFor("document.getElementById('switcher-title')?.textContent.includes('Hi,你能为我做什么') && document.querySelector('.turn-interrupted')");
  assert(await evaluate("document.querySelector('#detail-provider-mark .provider-mark-codex')!==null && !document.getElementById('detail-meta').textContent.includes('→') && !document.getElementById('composer-hint').textContent.includes('直连子会话') && document.getElementById('composer-input').placeholder==='向此会话发送追问…' && document.getElementById('btn-composer-send').title==='继续'"));
  assert(await evaluate("document.getElementById('detail-stream').textContent.includes('用时 3 分 07 秒') && document.getElementById('detail-stream').textContent.includes('已停止') && !document.querySelector('#detail-stream .live-elapsed')"));
  await evaluate("document.getElementById('btn-switcher').click()");
  assert(await evaluate("!document.querySelector('.switcher-opt[data-id=v8-desktop-master] .switcher-opt-sub').textContent.includes('→')"));
  await evaluate("document.getElementById('btn-switcher').click();window.__replyCalls=[];window.__replyFetch=window.fetch;window.fetch=(url,options)=>{if(url==='/api/sessions/command'&&JSON.parse(options.body).type==='send')window.__replyCalls.push(JSON.parse(options.body));return window.__replyFetch(url,options);};const input=document.getElementById('composer-input');input.value='检查脚本';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus()");
  await cdp("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13,text:"\r",unmodifiedText:"\r"});
  await cdp("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
  await waitFor("window.__replyCalls.length===1 && document.getElementById('detail-status-pill').textContent==='已完成'");
  assert.equal(await evaluate("document.getElementById('btn-composer-send').title"),"发送");
  await evaluate("window.fetch=window.__replyFetch");
  const desktopCapture=await cdp("Page.captureScreenshot",{format:"png"});
  writeFileSync(join(fixtureRoot,"screenshots/ui-v8-desktop-done.png"),Buffer.from(desktopCapture.data,"base64"));
  const liveStarted=Date.now()-42000;
  const desktopWorker=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});fixtureWorkers.push(desktopWorker);await once(desktopWorker,"spawn");
  writeFileSync(join(process.env.CLEF_FIXTURE_DIR,`${desktopWorker.pid}.process.json`),JSON.stringify({pid:desktopWorker.pid,ppid:process.pid,pgid:0,command:`${process.execPath} ${fileURLToPath(new URL("../core/worker-exec.mjs",import.meta.url))} agent-bridge-job-${desktopId}-fixture.json`}));
  store.upsertSessionMeta(desktopId,{status:"running",activeTurnId:"chat-3",turnStartedAtMs:liveStarted,updatedAtMs:Date.now()});
  store.appendEvent(desktopId,{type:"turn_start",turnId:"chat-3",prompt:"继续检查",ts:liveStarted,runId:"chat-v8-live"});
  assert(store.writeLiveState(desktopId,{...store.readLiveState(desktopId),status:"running",turnId:"chat-3",pid:desktopWorker.pid,turnStartedAtMs:liveStarted,updatedAtMs:Date.now(),completedAtMs:null,currentStep:{kind:"thinking",label:"思考中",startedAtMs:Date.now()}},{allowNewTurn:true}));
  await waitFor("document.querySelectorAll('#detail-stream .live-elapsed').length===1 && document.querySelector('#detail-stream .live-status-main')?.textContent==='进行中'");
  assert(await evaluate("!!document.querySelector('.live-status-row .live-elapsed') && document.querySelectorAll('#detail-content .live-elapsed').length===1"));
  const runningCapture=await cdp("Page.captureScreenshot",{format:"png"});
  writeFileSync(join(fixtureRoot,"screenshots/ui-v8-desktop-running.png"),Buffer.from(runningCapture.data,"base64"));
  await evaluate("document.getElementById('btn-new-session').click()");
  await waitFor(`!document.getElementById('detail-new-chat').classList.contains('hidden') && document.getElementById('new-cwd').value===${JSON.stringify(projectDir)}`);
  await evaluate("document.getElementById('new-folder-button').click()");
  assert(await evaluate("!document.getElementById('new-recent-cwds').textContent.includes('worktrees') && !document.getElementById('new-recent-cwds').textContent.includes('deleted') && document.getElementById('new-recent-cwds').textContent.includes('goRun') && document.getElementById('new-recent-cwds').textContent.includes('claude-manager') && document.getElementById('new-project-name').textContent==='Clef'"));
  const folderCapture=await cdp("Page.captureScreenshot",{format:"png"});
  writeFileSync(join(fixtureRoot,"screenshots/ui-v8-new-folder.png"),Buffer.from(folderCapture.data,"base64"));
  assert.equal(exceptions.length,0,JSON.stringify(exceptions));
  const screenshot = await cdp("Page.captureScreenshot", { format: "png" });
  mkdirSync(join(fixtureRoot, "screenshots"), { recursive: true });
  writeFileSync(join(fixtureRoot, "screenshots/ui-smoke.png"), Buffer.from(screenshot.data, "base64"));
  console.log("PASS browser and desktop-mock UI v8: 48px hub header; fixed 110px inspector; stable geometry at 50/100/120/150%; native Enter sends once; master chip; one live clock; interrupted clock; clean project folders; automatic live sessions; canvas zoom; compact cards; wrapped filters; 42px shared rows; readable questions; 38px pane headers; settings cards; directory picker; sessionId-only terminal; start whitelist; 0 JS exceptions");
  console.log(`Screenshot: ${join(fixtureRoot, "screenshots/ui-smoke.png")}`);
} catch (error) {
  if (!error.message.startsWith("blocked:")) throw error;
  console.log(error.message); process.exitCode = 2;
} finally {
  socket?.close();
  chrome?.kill("SIGTERM");
  for (const worker of fixtureWorkers) worker.kill("SIGTERM");
  if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}
