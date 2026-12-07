#!/usr/bin/env node
/**
 * Reproduce stage-2 UI with fake CLIs and a fresh temporary HOME/state.
 *   node tests/fixtures/ui-redesign-demo.mjs [--port 43918]
 *   CLEF_TEST_CHROME_BIN=/path/to/chrome-headless-shell node tests/fixtures/ui-redesign-demo.mjs --capture
 *   ... node tests/fixtures/ui-redesign-demo.mjs --capture-running  # only stage-3 running screenshot
 * CLEF_TEST_CHROME_ARGS optionally appends a JSON array of browser flags (default []).
 * No worker is started. Ctrl-C stops only this fixture monitor; temp data is kept.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeClis } from "./environment.mjs";

export async function seedUiRedesignDemo() {
  const root = mkdtempSync(join(os.tmpdir(), "clef-ui-redesign-"));
  os.homedir = () => root; syncBuiltinESMExports();
  Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"), XDG_STATE_HOME: join(root, "state"), XDG_CACHE_HOME: join(root, "cache"), PI_CODING_AGENT_DIR: join(root, ".pi/agent"), DSH_HOME: join(root, ".dsh"), CLEF_UPDATER_DISABLED: "1" });
  installFakeClis(root);
  const store = await import("../../core/store.mjs");
  const now = Date.now(), cwd = join(root, "workspace");
  mkdirSync(cwd);
  store.writeSettings({ defaultProvider: "codex", workspaceConflictPolicy: "queue", experimentalProviders: process.argv.includes("--capture-providers") });
  const ids = { attention: "demo-attention", running: "demo-running", history: "demo-history", empty: "demo-empty" };
  const question = (text, riskLevel = "high", options = ["按原方案继续", "调整方案后继续"]) => ({ waitingInput: true, riskLevel, question: text, options, impact: "按选择推进当前协作任务", recommendedAction: riskLevel === "normal" ? "auto_answer_by_master" : "ask_user_first" });
  function record(masterId, id, patch) {
    const createdAtMs = now - 3_600_000 + (patch.sequence || 0) * 1000;
    const session = { sessionId: id, masterSessionId: masterId, masterTitle: "Clef 架构升级与中控分屏", masterCaller: "antigravity", provider: "codex", sessionRole: "worker", title: id, status: "completed", cwd, permissionMode: "auto", modelTier: "standard", taskIntent: "write", mode: "new", activeTurnId: "demo-turn", createdAtMs, turnStartedAtMs: now - 138_000,
      usage: { input: 74_000, cacheRead: 70_000, cacheWrite: 0, output: 5200, reasoning: 800, total: 79_200 }, lastDurationMs: 134_000, ...patch };
    store.upsertSessionMeta(id, session);
    store.writeLiveState(id, { ...session, turnId: "demo-turn", currentStep: { kind: "thinking", label: patch.activity || "检查修改并运行相关测试" } });
    store.appendEvent(id, { ts: createdAtMs, type: "turn_start", turnId: "demo-turn", prompt: session.title });
    store.appendEvent(id, { ts: now - 1000, type: "message", turnId: "demo-turn", phase: "commentary", text: `${patch.activity || "已经完成代码检查，正在核对当前工作区状态。"}\n${"演示数据只存在于临时状态目录。\n".repeat(12)}` });
    if (!["running", "queued"].includes(session.status)) store.appendEvent(id, { ts: now - 500, type: "turn_complete", turnId: "demo-turn", status: session.status, durationMs: 134_000, finalMessage: session.questionInfo ? `<agent_bridge_question risk="${session.questionInfo.riskLevel}">${JSON.stringify(session.questionInfo)}</agent_bridge_question>` : "已完成实现与回归核对。", questionInfo: session.questionInfo });
  }
  function group(masterId, title, attention = false) {
    const shared = { masterTitle: title };
    // The external/native caller does not necessarily have sessionRole=master.
    record(masterId, masterId, { ...shared, title, provider: "antigravity", taskIntent: "analysis", sequence: 0, ...(attention ? { status: "waiting_input", questionInfo: question("本轮继续按工作区写锁 + FIFO 排队方案推进吗？") } : {}) });
    record(masterId, `${masterId}-old-review`, { ...shared, runId: "round-1", runTitle: "架构升级方案审查", workflowStage: "review", provider: "claude", title: "架构方案审查", sequence: 1, ...(attention ? { status: "waiting_input", questionInfo: question('{"question":"历史轮的工作区边界采用哪种方案？","options":["按仓库根目录识别","显式指定工作区"],"impact":"确定工作区分组方式"}') } : {}) });
    record(masterId, `${masterId}-design`, { ...shared, runId: "round-2", runTitle: "B+C 工作区防冲突 · 中控分屏", workflowStage: "design", provider: "antigravity", title: "方案设计与任务拆解", taskIntent: "analysis", modelTier: "deep", sequence: 20 });
    record(masterId, `${masterId}-review`, { ...shared, runId: "round-2", runTitle: "B+C 工作区防冲突 · 中控分屏", workflowStage: "review", provider: "claude", title: "方案审核", taskIntent: "analysis", modelTier: "deep", sequence: 21 });
    const titles = ["工作区锁内核", "中控与分屏 UI", "权限与规则审查", "回归测试与文档"];
    titles.forEach((title, index) => record(masterId, `${masterId}-task-${index + 1}`, { ...shared, runId: "round-2", runTitle: "B+C 工作区防冲突 · 中控分屏", workflowStage: "execute", sequence: 22 + index, provider: index === 2 ? "claude" : "codex", title: `cx1207｜Clef｜${title}（Codex）`, roleLabel: `B${index + 1} · ${title}`, taskIntent: index === 2 ? "analysis" : "write", status: index === 3 ? "queued" : attention && index === 2 ? "waiting_input" : "running", activity: ["核对锁释放顺序与 FIFO 排队行为", "绘制流程节点与分屏交互", "审核权限规则与风险分类", "等待工作区释放后运行回归"][index],
      ...(index === 3 ? { queueInfo: { reason: "workspace", blockedBy: [`${masterId}-task-1`], enqueuedAtMs: now - 42_000 } } : {}),
      ...(attention && index === 2 ? { questionInfo: question("模块 1 的排队策略选哪种实现？", "high", ["方案原设计：自动排队 + 写锁 FIFO", "简化版：提示冲突后手动选择"]) } : {}) }));
  }
  group(ids.attention, "Clef 架构升级与中控分屏", true);
  group(ids.running, "Clef 并发治理与工作区防冲突");
  const nestedShared = { rootSessionId: `${ids.running}-task-2`, runId: "round-2", workflowStage: "execute", taskIntent: "analysis" };
  record(ids.running, "demo-nested-layout", { ...nestedShared, parentSessionId: `${ids.running}-task-2`, depth: 2, title: "核对窄屏节点布局", roleLabel: "窄屏布局检查", provider: "claude", status: "running", sequence: 26 });
  record(ids.running, "demo-nested-links", { ...nestedShared, parentSessionId: `${ids.running}-task-2`, depth: 2, title: "验证扇出与汇合连线", roleLabel: "流程连线验证", provider: "codex", status: "completed", sequence: 27 });
  record(ids.running, "demo-nested-narrow", { ...nestedShared, parentSessionId: "demo-nested-layout", depth: 3, title: "窄屏回归截图", roleLabel: "窄屏回归截图", provider: "antigravity", status: "running", sequence: 28 });
  const { withDispatchTree } = await import("../../core/dispatch-tree.mjs");
  withDispatchTree(`${ids.running}-task-2`, store.readSessionsIndex().sessions, store.readSettings().dispatch, () => {});
  record(ids.history, ids.history, { title: "Clef 阶段验收与方案整合", masterTitle: "Clef 阶段验收与方案整合", provider: "antigravity", sequence: 0 });
  for (const [index, stage] of ["review", "execute", "execute", "execute", "verify"].entries()) record(ids.history, `history-${index}`, { masterTitle: "Clef 阶段验收与方案整合", title: ["升级方案审核", "工作区锁内核", "中控分屏界面", "测试与文档", "验收与整合"][index], workflowStage: stage, runId: "history-round", runTitle: "架构升级方案审查与构建", provider: index === 0 ? "claude" : index === 4 ? "antigravity" : "codex", sequence: index + 1 });
  record(ids.history, "history-current", { masterTitle: "Clef 阶段验收与方案整合", title: "回归修正与方案收尾", roleLabel: "回归修正与方案收尾", workflowStage: "execute", runId: "history-current", runTitle: "验收修正", status: "running", sequence: 20 });
  record(ids.empty, ids.empty, { title: "双会话协作与代码审查", masterTitle: "双会话协作与代码审查", provider: "antigravity", sequence: 0 });
  [1, 2].forEach((n) => record(ids.empty, `empty-${n}`, { title: n === 1 ? "实现与回归" : "独立代码审查", masterTitle: "双会话协作与代码审查", runId: "split-round", runTitle: "实现与审查", workflowStage: "execute", provider: n === 1 ? "codex" : "claude", status: "running", sequence: n }));
  return { root, ids };
}

async function captureDemo(baseUrl, demo) {
  const chromePath = process.env.CLEF_TEST_CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const profile = join(demo.root, "chrome-profile");
  const chrome = spawn(chromePath, ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--remote-debugging-port=0", ...JSON.parse(process.env.CLEF_TEST_CHROME_ARGS || "[]"), `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let stderr = "", socket;
  chrome.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-8000); });
  try {
    const activePort = join(profile, "DevToolsActivePort");
    for (let i = 0; i < 200 && !existsSync(activePort) && chrome.exitCode === null; i++) await sleep(100);
    assert(existsSync(activePort), `Chrome did not start DevTools: ${stderr}`);
    const debugPort = readFileSync(activePort, "utf8").split("\n")[0];
    const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    socket = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl);
    await new Promise((accept, reject) => { socket.addEventListener("open", accept, { once: true }); socket.addEventListener("error", reject, { once: true }); });
    let counter = 0; const pending = new Map(), exceptions = [];
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails);
      if (!message.id) return;
      const handler = pending.get(message.id);
      if (handler) { pending.delete(message.id); clearTimeout(handler.timer); message.error ? handler.reject(new Error(JSON.stringify(message.error))) : handler.resolve(message.result); }
    });
    const cdp = (method, params = {}) => new Promise((resolve, reject) => { const id = ++counter, timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 25000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); });
    const evaluate = async (expression) => { const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
    const waitFor = async (expression) => { for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await sleep(100); } throw new Error(`UI timeout: ${expression}; ${JSON.stringify({ exceptions, body: await evaluate("document.body?.innerText.slice(0,1500)") })}`); };
    await cdp("Page.enable"); await cdp("Runtime.enable");
    const output = fileURLToPath(new URL("../../docs/design/ui-v2/impl-screens/", import.meta.url));
    mkdirSync(output, { recursive: true });
    const screenshots = [];
    async function shot(name, master, width, height, action = "", ready = "") {
      await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
      await cdp("Page.navigate", { url: `${baseUrl}/?sessionId=${master}` });
      await waitFor("typeof window.__agentBridgeSelect==='function' && document.querySelectorAll('.master-row').length===4");
      await evaluate(`document.querySelector('[data-workspace-view=hub]').click()`);
      await waitFor("!document.getElementById('hub-board').classList.contains('hidden') && document.querySelectorAll('.hub-flow-lines path').length>0");
      if (action) await evaluate(action);
      if (ready) await waitFor(ready);
      await evaluate("document.fonts.ready"); await sleep(250);
      const audit = await evaluate(`(() => {const board=document.getElementById('hub-board'), cards=[...board.querySelectorAll('.hub-flow-card')].filter(n=>n.getBoundingClientRect().height), rows=[...document.querySelectorAll('.master-row')],filterRow=document.querySelector('.filter-bar-row'),filters=document.getElementById('provider-filters'),status=filterRow.querySelector('.compact-status');return {filterOverlap:filters.getBoundingClientRect().bottom>status.getBoundingClientRect().top,filterOverflow:getComputedStyle(filters).overflowX,filterWrap:getComputedStyle(filters).flexWrap,filtersComplete:[...filters.children].every(button=>{const b=button.getBoundingClientRect(),f=filters.getBoundingClientRect();return button.scrollWidth<=button.clientWidth&&b.left>=f.left-1&&b.right<=f.right+1&&b.top>=f.top-1&&b.bottom<=f.bottom+1}),visibleCardCount:document.querySelectorAll('#list-items .master-row,#list-items .session-row').length,sectionTitles:[...document.querySelectorAll('.list-section-head > span')].map(n=>n.textContent),viewport:innerWidth,boardOverflow:board.scrollWidth>board.clientWidth+1,rows:rows.map(n=>({height:n.getBoundingClientRect().height,metaAlign:getComputedStyle(n.querySelector('.chain-meta')).textAlign,metaOverflow:getComputedStyle(n.querySelector('.chain-meta')).textOverflow,metaLines:Math.round(n.querySelector('.chain-meta').getBoundingClientRect().height/parseFloat(getComputedStyle(n.querySelector('.chain-meta')).lineHeight))})),cards:cards.length,paths:board.querySelectorAll('.hub-flow-lines path').length,direction:getComputedStyle(board.querySelector('.hub-flow-diagram')).getPropertyValue('--flow-direction').trim()};})()`);
      assert(!audit.filterOverlap && audit.filterOverflow === "visible" && audit.filterWrap === "wrap" && audit.filtersComplete, `${name}: provider filters overlap counts`);
      assert(audit.rows.every((row) => row.metaAlign === "left" && row.metaOverflow === "ellipsis"), `${name}: sidebar metadata must align left and ellipsize`);
      assert.equal(audit.sectionTitles[0], "进行中 / 待确认（4）");
      assert(!audit.boardOverflow, `${name}: horizontal overflow`);
      assert(audit.rows.every((row) => row.metaLines === 1 && row.height <= 65), `${name}: sidebar rows must stay compact`);
      if (name === "03c-narrow") assert.equal(audit.direction, "vertical");
      if (name === "01-hub-attention") assert.equal(await evaluate("document.querySelectorAll('.hub-attention-item').length"), 3);
      if (name === "02-hub-running") {
        assert.equal(await evaluate("document.querySelectorAll('.hub-attention').length"), 0);
        assert(await evaluate("document.querySelectorAll('.hub-descendants').length>=2 && !document.querySelector('.hub-summary').textContent.includes('派发 ') && document.querySelector('[data-flow-session=demo-running-task-2] .hub-node-budget').textContent.includes('派发 3/16')"));
      }
      const png = await cdp("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(output, `${name}.png`), Buffer.from(png.data, "base64"));
      screenshots.push({ file: `${name}.png`, viewport: [width, height], scale: 2, audit });
      console.log(`SCREEN ${name}: ${audit.cards} cards, ${audit.paths} SVG paths, ${audit.direction}`);
    }
    if (process.argv.includes("--capture-providers")) {
      const openTab = (tab) => `(async()=>{document.getElementById('btn-bridge-info').click();for(let i=0;i<100&&!document.querySelector('[data-settings-tab=${tab}]');i++)await new Promise(r=>setTimeout(r,100));document.querySelector('[data-settings-tab=${tab}]').click()})()`;
      await shot("09-settings-opencode", demo.ids.running, 1440, 1050, openTab("opencode"), "Boolean(document.querySelector('[data-zone=opencode] [data-action=launch-cli-auth]'))");
      assert(await evaluate("document.querySelectorAll('#settings-nav [data-settings-tab]').length>=8 && document.getElementById('settings-experimental-providers').checked"));
      await shot("10-new-providers", demo.ids.running, 1440, 1050, "(async()=>{document.getElementById('btn-new-session').click();for(let i=0;i<100&&!document.querySelector('[data-new-provider=opencode]');i++)await new Promise(r=>setTimeout(r,100));document.querySelector('[data-new-provider=opencode]').click()})()", "Boolean(document.querySelector('#new-provider-tabs [data-new-provider=dsh]'))");
      await shot("11-integrations-providers", demo.ids.running, 1440, 1050, openTab("integrations"), "document.querySelectorAll('#settings-integrations-body .integration-row').length===6");
      writeFileSync(join(output, "stage4-exports.json"), JSON.stringify({ screenshots, javascriptExceptions: exceptions.length }, null, 2) + "\n");
      assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
      return;
    }
    const runningAction = "document.querySelectorAll('.hub-descendants').forEach(n=>n.open=true)";
    if (process.argv.includes("--capture-running")) {
      await shot("02-hub-running", demo.ids.running, 1440, 1100, runningAction);
      const report = join(output, "exports.json"), previous = JSON.parse(readFileSync(report, "utf8"));
      writeFileSync(report, JSON.stringify({ ...previous, screenshots: previous.screenshots.map((item) => item.file === "02-hub-running.png" ? screenshots[0] : item), javascriptExceptions: exceptions.length }, null, 2) + "\n");
      return;
    }
    await shot("01-hub-attention", demo.ids.attention, 1440, 1280);
    await shot("02-hub-running", demo.ids.running, 1440, 1100, runningAction);
    await shot("03-split-empty", demo.ids.empty, 1440, 900, "document.querySelector('[data-workspace-view=split]').click()");
    await shot("03b-history", demo.ids.history, 1440, 1000, "document.querySelector('.hub-history-run').open=true");
    await shot("03c-narrow", demo.ids.running, 1180, 1100);
    await shot("04-sidebar", demo.ids.attention, 1440, 1000);
    await shot("05-settings-general", demo.ids.running, 1440, 1000, "document.getElementById('btn-bridge-info').click();document.querySelector('[data-settings-tab=general]').click()");
    await shot("06-session-question", demo.ids.attention, 1440, 1000, "document.querySelector('[data-workspace-view=single]').click()", "Boolean(document.querySelector('#detail-stream .bridge-question-summary'))");
    assert(await evaluate("!document.getElementById('detail-stream').textContent.includes('agent_bridge_question') && document.querySelector('#detail-stream .bridge-question-summary').textContent.includes('本轮继续')"));
    await shot("07-split-question", demo.ids.attention, 1440, 1000, "document.querySelector('.hub-summary .hub-more > summary').click();document.querySelector('.hub-summary [data-hub-action=add-pane]').click();document.getElementById('split-picker-session').value='demo-attention';document.querySelector('[data-hub-action=confirm-pane]').click()", "Boolean(document.querySelector('.live-pane-stream .bridge-question-summary'))");
    assert(await evaluate("document.getElementById('split-view-label').textContent==='分屏 · 1' && !document.querySelector('.live-pane-stream').textContent.includes('agent_bridge_question')"));
    await shot("08-provider-template-menu", demo.ids.running, 1440, 1000, "document.getElementById('btn-bridge-info').click();document.querySelector('[data-settings-tab=general]').click();document.getElementById('btn-add-custom-provider').click()", "document.getElementById('custom-provider-picker').open");
    assert(await evaluate("!document.querySelector('#settings-nav select') && document.querySelectorAll('[data-custom-template]').length===2"));
    assert.equal(exceptions.length, 0, JSON.stringify(exceptions));
    writeFileSync(join(output, "exports.json"), JSON.stringify({ screenshots, javascriptExceptions: exceptions.length }, null, 2) + "\n");
  } finally { socket?.close(); chrome.kill("SIGTERM"); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = await seedUiRedesignDemo();
  const portIndex = process.argv.indexOf("--port");
  let requestedPort = portIndex >= 0 ? Number(process.argv[portIndex + 1]) : 0;
  if (!requestedPort) {
    const reservation = createNetServer();
    await new Promise((accept) => reservation.listen(0, "127.0.0.1", accept));
    requestedPort = reservation.address().port;
    await new Promise((accept) => reservation.close(accept));
  }
  process.env.AGENT_BRIDGE_PORT = String(requestedPort);
  const { server } = await import("../../monitor/server.mjs");
  await new Promise((accept) => server.listen(requestedPort, "127.0.0.1", accept));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  console.log(JSON.stringify({ home: demo.root, state: join(demo.root, ".clef/state"), urls: Object.fromEntries(Object.entries(demo.ids).map(([key, id]) => [key, `${baseUrl}/?sessionId=${id}`])) }, null, 2));
  const close = () => { server.closeAllConnections(); server.close(); };
  if (process.argv.includes("--capture") || process.argv.includes("--capture-running") || process.argv.includes("--capture-providers")) {
    try { await captureDemo(baseUrl, demo); }
    finally { close(); }
  } else {
    process.once("SIGINT", close); process.once("SIGTERM", close);
  }
}
