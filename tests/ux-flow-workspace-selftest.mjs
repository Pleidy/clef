#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { startTurnContentMonitor } from "./fixtures/turn-content-monitor.mjs";

const monitor = await startTurnContentMonitor("ux-flow-workspace");
const { base, cwd, store } = monitor;
const { changeRun } = await import("../core/runs.mjs");
const { makeWorktree } = await import("../core/worktrees.mjs");
const clef = join(cwd, "Clef"), goRun = join(cwd, "goRun");
let browser;
try {
  for (const project of [clef, goRun]) execFileSync("git", ["init", "-q", "-b", "main", project]);
  execFileSync("git", ["-C", clef, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture", "--allow-empty"]);
  const isolation = makeWorktree(clef, "codex", "package", randomUUID());
  writeFileSync(join(isolation.worktree, "build.txt"), "worktree change");

  const start = Date.now() - 10_000, releaseMaster = randomUUID(), syncMaster = randomUUID();
  for (const [id, title, project] of [[releaseMaster, "发布主会话", clef], [syncMaster, "同步主会话", goRun]]) {
    store.upsertSessionMeta(id, { sessionRole: "master", masterSessionId: id, provider: "codex", cwd: project, title, createdAtMs: start, status: "completed" });
  }
  let order = 0;
  function seed({ sessionId = randomUUID(), sessionRole = "worker", masterSessionId = releaseMaster, runId, runTitle, title, status = "completed", finalMessage = "步骤已返回。", questionInfo, ...extra }) {
    const turnId = randomUUID(), at = start + ++order * 100;
    const session = { sessionId, masterSessionId, runId, runTitle, title, roleLabel: title, status, questionInfo, provider: "codex",
      cwd: masterSessionId === releaseMaster ? clef : goRun, createdAtMs: at, updatedAtMs: Date.now(), turnStartedAtMs: at, ...extra };
    store.upsertSessionMeta(sessionId, { ...session, sessionRole, activeTurnId: turnId });
    store.writeLiveState(sessionId, { ...session, turnId, ...(status === "running" && { runMode: "direct" }) });
    store.appendEvent(sessionId, { type: "turn_start", turnId, masterSessionId, runId, runTitle, label: title, provider: "codex", prompt: `处理${title}`, ts: at });
    if (["completed", "waiting_input"].includes(status)) store.appendEvent(sessionId, { type: "turn_complete", turnId, status, finalMessage, questionInfo, ts: at + 50 });
    return { sessionId, turnId };
  }
  function finish({ sessionId, turnId }) {
    const completedAtMs = Date.now();
    store.appendEvent(sessionId, { type: "turn_complete", turnId, status: "completed", finalMessage: "核对结果已返回。", ts: completedAtMs });
    store.writeLiveState(sessionId, { ...store.readLiveState(sessionId), status: "completed", completedAtMs, updatedAtMs: completedAtMs });
    store.upsertSessionMeta(sessionId, { status: "completed", completedAtMs, updatedAtMs: completedAtMs });
  }

  const wrap = { runId: "wrap", runTitle: "整理发布检查" };
  const tree = seed({ ...wrap, title: "核对构建产物", cwd: isolation.cwd, isolation, finalMessage: "产物校验通过。详细校验写入日志。" });
  const pending = seed({ ...wrap, title: "确认签名安排", status: "waiting_input", finalMessage: "签名安排已列出。",
    questionInfo: { riskLevel: "high", question: "是否保留签名步骤？", options: ["保留", "移除"] } });
  const checking = seed({ ...wrap, title: "检查发布说明", status: "running" });
  const releaseNext = seed({ runId: "next", runTitle: "准备下一版本", title: "草拟变更清单", status: "running" });
  const syncing = seed({ masterSessionId: syncMaster, runId: "sync", runTitle: "优化跑步同步", title: "检查同步日志", status: "running" });
  const output = (step, text) => store.appendEvent(step.sessionId, { type: "message", turnId: step.turnId, phase: "commentary", text });
  output(checking, "已核对版本号、安装方式和签名说明，正在逐项检查发布清单。\n\n- 安装包版本与应用内版本一致\n- 本地构建步骤已更新\n- 正在检查中英文发布说明中的链接");
  output(releaseNext, "已整理本次变更，正在按模块核对剩余条目。");
  output(syncing, "正在比对设备时间与服务端最近一次同步记录。");
  seed({ masterSessionId: syncMaster, runId: "queued", runTitle: "稍后复核", title: "排队复核", status: "queued" });
  const delivered = seed({ runId: "delivered", runTitle: "整理安装结果", title: "复核安装" });
  store.appendEvent(delivered.sessionId, { type: "turn.result_delivered", turnId: delivered.turnId });
  seed({ runId: "old", runTitle: "整理旧脚本", title: "检查旧脚本", archived: true });

  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const texts = (selector) => evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.textContent.trim())`);
  const summary = (runId) => store.readJsonSafe(store.RUNS_FILE, {})[runId];
  const viewport = async (width, height, theme = "light") => {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    await browser.pause(250);
  };
  const capture = async (name) => {
    const { data } = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    const path = join(cwd, `live-${name}.png`);
    writeFileSync(path, Buffer.from(data, "base64"));
    console.log("Screenshot", path);
  };
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.streams = [];
    window.EventSource = class extends EventSource {
      constructor(url) { super(url); window.streams.push(this); }
    };
  ` });
  await cdp("Page.navigate", { url: `${base}/?masterSessionId=${syncMaster}&sessionId=${syncMaster}` });
  await waitFor("document.querySelector('#global-live-label')?.textContent === '实时 · 4' && document.querySelector('#list-items [data-run-id=sync]')");
  assert.deepEqual(await texts('#list-items [data-run-id="wrap"]'), []);
  assert(await evaluate("document.getElementById('btn-global-live').classList.contains('is-attention')"));
  await click("#btn-global-live");
  await waitFor("document.querySelectorAll('#live-groups .live-pane').length === 4");
  assert.deepEqual(await texts("#live-groups .live-pane .live-group-heading h3"), ["整理发布检查", "整理发布检查", "准备下一版本", "优化跑步同步"]);
  assert.deepEqual(await texts("#live-groups .live-pane .live-group-project"), ["Clef", "Clef", "Clef", "goRun"]);
  assert.deepEqual(await texts("#live-pane-count"), ["4 个窗格"]);
  assert.deepEqual(await texts("#live-groups .live-group:first-child .pane-title"), ["确认签名安排", "检查发布说明"]);
  assert.deepEqual(await texts("#live-status-legend .task-status"), ["进行中", "需要你处理", "已完成", "已归档"]);
  assert(await evaluate("document.getElementById('btn-global-live').getAttribute('aria-pressed') === 'true'"));
  await waitFor(`(() => {
    const stream = window.streams.at(-1);
    const ids = new URL(stream.url).searchParams.get('sessionIds').split(',');
    return stream.readyState === EventSource.OPEN && ${JSON.stringify([pending, checking, releaseNext, syncing].map((step) => step.sessionId))}.every(id => ids.includes(id));
  })()`);
  await evaluate(`window.originalFetch = window.fetch; window.fetch = (url, options) => String(url).startsWith('/api/session?') ? Promise.reject(Error('SSE only')) : window.originalFetch(url, options)`);
  store.appendEvent(checking.sessionId, { type: "message", turnId: checking.turnId, phase: "commentary", text: "跨任务增量输出已到达" });
  await waitFor(`document.querySelector('[data-pane-key="${checking.sessionId}"] .live-pane-stream')?.textContent.includes('跨任务增量输出已到达')`);
  await evaluate("window.fetch = window.originalFetch");
  console.log("PASS global live ignores the scoped sidebar, groups and counts panes, and receives SSE output across masters");

  await evaluate(`
    window.rail = document.getElementById('live-region');
    window.liveOutput = document.querySelector('[data-pane-key="${checking.sessionId}"] .live-pane-scroll');
    window.atBottom = () => liveOutput.scrollHeight - liveOutput.scrollTop - liveOutput.clientHeight < 2;
    window.centered = (element) => Math.abs(element.offsetLeft + element.offsetWidth / 2 - rail.scrollLeft - rail.clientWidth / 2) < 2;
  `);
  await waitFor("!rail.querySelector('.live-pane-loading') && document.getElementById('live-position').textContent === '1 / 4'");
  for (const [width, height, theme] of [[1440, 900, "light"], [1100, 800, "light"], [1100, 800, "dark"], [1440, 900, "dark"], [390, 740, "light"]]) {
    await viewport(width, height, theme);
    assert(await evaluate(`(() => {
      const panes = [...rail.querySelectorAll('.live-pane')], first = panes[0];
      return rail.scrollWidth > rail.clientWidth && rail.scrollHeight === rail.clientHeight &&
        getComputedStyle(rail).scrollSnapType === 'x mandatory' && first.offsetWidth >= Math.min(420, rail.clientWidth) &&
        first.offsetWidth <= Math.min(480, rail.clientWidth) && panes.every((pane, i) =>
          pane.offsetTop === first.offsetTop && pane.offsetHeight === rail.clientHeight &&
          pane.offsetWidth === first.offsetWidth && (!i || pane.offsetLeft >= panes[i-1].offsetLeft + first.offsetWidth) &&
          pane.querySelector('.live-pane-head').scrollWidth <= pane.clientWidth);
    })()`), `full-height, non-wrapping columns at ${width} in ${theme}`);
    await capture(`${width}x${height}-${theme}`);
  }
  await viewport(1440, 900);
  await evaluate("rail.scrollLeft = 0");
  output(checking, Array.from({ length: 65 }, (_, i) => `发布检查第 ${i + 1} 项已核对。`).join("\n\n"));
  await waitFor("liveOutput.scrollHeight > liveOutput.clientHeight + 400 && atBottom()");
  const point = await evaluate("({x: liveOutput.getBoundingClientRect().left + 80, y: liveOutput.getBoundingClientRect().top + 100})");
  const wheel = (deltaX, deltaY, modifiers = 0) => cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX, deltaY, modifiers });
  await wheel(0, -300);
  await waitFor("!atBottom() && rail.scrollLeft === 0");
  const pausedAt = await evaluate("liveOutput.scrollTop");
  output(checking, "暂停跟随后新增的输出");
  await waitFor("liveOutput.textContent.includes('暂停跟随后新增的输出')");
  assert.equal(await evaluate("liveOutput.scrollTop"), pausedAt);
  output(syncing, Array.from({ length: 55 }, (_, i) => `同步记录第 ${i + 1} 项已核对。`).join("\n\n"));
  await waitFor(`document.querySelector('[data-pane-key="${syncing.sessionId}"] .live-pane-stream').textContent.includes('同步记录第 55 项')`);
  await click(`[data-pane-key="${checking.sessionId}"] [data-hub-action="view-session"]`);
  await waitFor("document.querySelector('#detail-content:not(.hidden) #detail-stream')?.textContent.includes('暂停跟随后新增的输出')");
  assert(await evaluate("!liveOutput.isConnected && !rail.querySelector('.live-pane')"));
  // Read the actual turn blocks in the click task, before a fetch or a new SSE projection can return.
  const restored = await evaluate(`(() => {
    const requests = [];
    window.fetch = (url, options) => {
      if (String(url).startsWith('/api/session?')) requests.push(String(url));
      return window.originalFetch(url, options);
    };
    document.getElementById('btn-global-live').click();
    window.fetch = window.originalFetch;
    const panes = [...rail.querySelectorAll('.live-pane')];
    window.liveOutput = panes[1].querySelector('.live-pane-scroll');
    const following = panes[3].querySelector('.live-pane-scroll');
    const expected = ['确认签名安排', '跨任务增量输出已到达', '已整理本次变更', '正在比对设备时间'];
    return {
      requests, count: panes.length,
      content: panes.every((pane, index) => !pane.querySelector('.live-pane-loading') &&
        pane.querySelector('.live-pane-stream .turn-group')?.textContent.includes(expected[index])),
      pausedAtTop: liveOutput.scrollHeight > liveOutput.clientHeight && liveOutput.scrollTop === 0,
      followingAtBottom: following.scrollTop > 0 && following.scrollHeight - following.scrollTop - following.clientHeight < 2,
    };
  })()`);
  assert.deepEqual(restored, { requests: [], count: 4, content: true, pausedAtTop: true, followingAtBottom: true });
  console.log("PASS 4 live panes rebuilt with prior turns in the click task, 0 detail requests, paused at top and following at bottom");
  await evaluate("liveOutput.scrollTop = liveOutput.scrollHeight");
  await waitFor("atBottom()");
  await click("#live-next");
  await waitFor("centered(liveOutput.closest('.live-pane')) && document.getElementById('live-position').textContent === '2 / 4'");
  await click("#live-prev");
  await waitFor("rail.scrollLeft === 0 && document.getElementById('live-prev').disabled");
  await wheel(180, 0);
  await waitFor("centered(liveOutput.closest('.live-pane'))");
  await wheel(0, -140, 8);
  await waitFor("rail.scrollLeft === 0");
  const joinSync = title => seed({ masterSessionId: syncMaster, runId: "sync", runTitle: "优化跑步同步", title, status: "running" });
  const manual = joinSync("复核同步结果");
  await waitFor("document.getElementById('live-position').textContent === '1 / 5'");
  await browser.pause(450);
  assert.equal(await evaluate("rail.scrollLeft"), 0, "manual scrolling pauses new-pane navigation");
  await evaluate("window.realNow = Date.now; Date.now = () => window.realNow() + 10001");
  const automatic = joinSync("复核同步时间");
  await waitFor("document.getElementById('live-next').disabled && document.getElementById('live-position').textContent === '6 / 6'");
  await evaluate("Date.now = window.realNow");
  assert.deepEqual(await texts("#live-groups .live-group:last-child .pane-title"), ["检查同步日志", "复核同步结果", "复核同步时间"]);
  finish(automatic); finish(manual);
  await waitFor("rail.querySelectorAll('.live-pane').length === 4");
  console.log("PASS live columns, native horizontal and Shift wheel snap, independent vertical follow, navigation, and 10s manual pause");

  finish(checking);
  await waitFor("document.querySelector('#global-live-label').textContent === '实时 · 3'");
  await click(`[data-pane-key="${pending.sessionId}"] [data-hub-action="open-run"]`);
  await waitFor(`document.querySelector('.vr-workspace')?.dataset.run === '${releaseMaster}:wrap' && document.querySelector('.vr-wrap-up [data-hub-action="complete-run"]')`);
  assert.deepEqual(await texts(".vr-round-heading h2"), ["整理发布检查"]);
  assert.deepEqual(await texts(".vr-end strong"), ["收尾"]);
  assert.deepEqual(await texts(".vr-end .task-status"), ["需要你处理"]);
  assert.deepEqual(await texts(".vr-wrap-up-result"), ["产物校验通过。", "签名安排已列出。", "核对结果已返回。"]);
  assert.deepEqual(await texts(".vr-canvas-head .task-status-legend .task-status"), ["进行中", "需要你处理", "已完成", "已归档"]);
  assert.deepEqual(await texts(".vr-history > summary"), ["任务"]);
  const statuses = await evaluate("Object.fromEntries([...document.querySelectorAll('.hub-history-choice')].map(button => [button.dataset.runKey.split(':').at(-1), button.querySelector('.task-status').dataset.taskStatus]))");
  assert.deepEqual(statuses, { next: "running", wrap: "attention", delivered: "done", old: "archived" });
  await click('[data-hub-action="wrap-up"]');
  assert(await evaluate("document.activeElement.id === 'hub-wrap-up'"));
  assert.deepEqual(await texts(".vr-wrap-up-followup h4"), ["待合并工作树 · 1"]);
  assert(await evaluate("document.querySelector('.vr-wrap-up .hub-attention').textContent.includes('是否保留签名步骤？')"));

  await click('.vr-round-heading [data-workspace-view="live"]');
  await waitFor("document.querySelectorAll('#live-grid .live-pane').length === 1");
  assert.deepEqual(await texts("#live-grid .pane-title"), ["确认签名安排"]);
  await click('#live-workspace-tabs [data-workspace-view="hub"]');
  await waitFor("!document.getElementById('hub-board').classList.contains('hidden') && document.querySelector('.vr-wrap-up .hub-attention')");
  await evaluate("window.confirmations = []; window.confirm = (message) => { window.confirmations.push(message); return false; }");
  await click(`.vr-wrap-up [data-hub-action="merge"][data-id="${tree.sessionId}"]`);
  await waitFor("window.confirmations.length === 1");
  await click(`.vr-wrap-up [data-hub-action="cleanup"][data-id="${tree.sessionId}"]`);
  await waitFor("window.confirmations.length === 2");
  const confirmations = await evaluate("window.confirmations");
  assert(confirmations[0].includes(`确认合并 ${isolation.branch} 回 main？`) && confirmations[0].includes("build.txt"));
  assert(confirmations[1].includes(`确认放弃 ${isolation.branch}？`));
  assert(existsSync(isolation.worktree));
  await click(`.vr-wrap-up [data-hub-action="resolve-waiting"][data-id="${pending.sessionId}"]`);
  await waitFor("document.querySelector('.vr-wrap-up')?.textContent.includes('已结案问题') && !document.querySelector('.vr-wrap-up .hub-attention')");
  assert.equal(store.readLiveState(pending.sessionId).status, "completed");
  console.log("PASS one-click task navigation, task-scoped live panes, four states in the picker, returned step summaries, worktree confirmations, and question resolution");

  await click('.vr-wrap-up [data-hub-action="complete-run"]');
  await waitFor("document.querySelector('.vr-end .task-status')?.dataset.taskStatus === 'done' && document.querySelector('.vr-wrap-up [data-hub-action=reopen-run]')");
  assert.equal(summary("wrap").completedBy, "user");
  assert.equal(await evaluate("document.querySelector('.vr-wrap-up footer time').dateTime"), new Date(summary("wrap").completedAtMs).toISOString());
  assert((await texts(".vr-wrap-up footer"))[0].includes("手动标记完成"));
  assert.equal((await texts(".vr-wrap-up-summary p"))[0], "产物校验通过；签名安排已列出；核对结果已返回。");
  await click('.vr-wrap-up [data-hub-action="reopen-run"]');
  await waitFor("document.querySelector('.vr-end .task-status')?.dataset.taskStatus === 'attention' && document.querySelector('.vr-wrap-up [data-hub-action=complete-run]')");
  assert.equal(summary("wrap").completedAtMs, null);
  assert(changeRun("wrap", { by: "master", summary: "主会话已汇总发布结果。" }).ok);
  await waitFor("document.querySelector('.vr-wrap-up-summary p')?.textContent === '主会话已汇总发布结果。'");
  assert((await texts(".vr-wrap-up footer"))[0].includes("主会话标记完成"));

  await click(".vr-history > summary");
  await click(`[data-run-key="${releaseMaster}:delivered"]`);
  await waitFor("document.querySelector('.vr-wrap-up footer')?.textContent.includes('结果已送达主会话')");
  await click('.vr-round-heading [data-workspace-view="live"]');
  assert.deepEqual(await texts("#live-empty h3, #live-empty p"), ["当前任务没有实时会话", "可在中控版面查看步骤结果。"]);
  await click("#btn-global-live");
  finish(releaseNext); finish(syncing);
  await waitFor("document.querySelector('#global-live-label').textContent === '实时 · 0' && !document.getElementById('live-empty').classList.contains('hidden')");
  assert.deepEqual(await texts("#live-empty h3"), ["当前没有实时会话"]);
  assert(await evaluate("document.getElementById('live-nav').classList.contains('hidden')"));
  await capture("empty");
  assert(!(await evaluate("document.getElementById('btn-global-live').classList.contains('is-attention')")));
  console.log("PASS manual completion and reopening persist on the server, all completion methods display, and scoped/global empty states update");

  const externalMaster = randomUUID();
  store.upsertSessionMeta(externalMaster, { sessionRole: "master", masterSessionId: externalMaster, provider: "claude",
    masterCaller: "claude-cli", cwd: goRun, title: "外部主会话占位", external: true, status: "running" });
  seed({ masterSessionId: "", title: "已归档会话", status: "running", archived: true });
  const orphan = seed({ masterSessionId: "", title: "独立修复", status: "running" });
  const pane = ({ sessionId }) => `#live-groups [data-pane-key="${sessionId}"]`;
  await waitFor(`document.querySelector('#global-live-label').textContent === '实时 · 1' && document.querySelector('${pane(orphan)} .live-pane-stream')?.textContent.includes('处理独立修复')`);
  assert.deepEqual(await texts("#live-groups .live-group-heading h3"), ["独立修复"]);
  assert(await evaluate("rail.scrollWidth === rail.clientWidth && rail.querySelector('.live-pane').offsetHeight === rail.clientHeight && document.getElementById('live-nav').classList.contains('hidden')"));
  await capture("single");
  assert.deepEqual(await texts(`${pane(orphan)} [data-hub-action="open-run"]`), []);
  await waitFor(`window.streams.at(-1)?.readyState === EventSource.OPEN && window.streams.at(-1).url.includes('${orphan.sessionId}')`);
  await evaluate(`window.fetch = (url, options) => String(url).startsWith('/api/session?') ? Promise.reject(Error('SSE only')) : window.originalFetch(url, options)`);
  store.appendEvent(orphan.sessionId, { type: "message", turnId: orphan.turnId, phase: "commentary", text: "独立会话增量输出" });
  await waitFor(`document.querySelector('${pane(orphan)} .live-pane-stream')?.textContent.includes('独立会话增量输出')`);
  await evaluate("window.fetch = window.originalFetch");
  await click(`${pane(orphan)} [data-hub-action="view-session"]`);
  await waitFor(`document.querySelector('#detail-content:not(.hidden) #detail-stream')?.textContent.includes('独立会话增量输出') && new URLSearchParams(location.search).get('sessionId') === '${orphan.sessionId}'`);
  console.log("PASS unlinked running worker counts, renders, gets SSE updates and opens directly, with archived sessions and external placeholders excluded");

  const chatId = randomUUID();
  const chat = seed({ sessionId: chatId, sessionRole: "master", masterSessionId: chatId, runId: "chat", runTitle: "直接对话任务", title: "直接对话", status: "running" });
  const master = seed({ sessionId: releaseMaster, sessionRole: "master", title: "发布主会话", status: "running" });
  const child = seed({ runId: "shared", runTitle: "发布任务", title: "发布步骤", status: "running" });
  const orphanStep = seed({ masterSessionId: "", runId: "shared", title: "独立任务步骤", status: "running" });
  const orphanPeer = seed({ masterSessionId: "", runId: "shared", runTitle: "独立任务", title: "独立任务复核", status: "starting" });
  const otherOrphan = seed({ masterSessionId: "", title: "另一独立会话", status: "interrupting" });
  const untitledRun = seed({ masterSessionId: "", runId: orphan.sessionId, title: "等待独立确认", status: "waiting_input",
    questionInfo: { riskLevel: "high", question: "是否继续？" } });
  await waitFor("document.getElementById('global-live-label').textContent === '实时 · 8'");
  await click("#btn-global-live");
  assert.deepEqual(await evaluate(`Object.fromEntries([...document.querySelectorAll('#live-groups .live-group')].map(group => [
    group.querySelector('h3').textContent, [...group.querySelectorAll('.live-pane')].map(pane => pane.dataset.paneKey)
  ]))`), {
    "等待独立确认": [untitledRun.sessionId],
    "独立修复": [orphan.sessionId],
    "直接对话任务": [chat.sessionId],
    "发布任务": [master.sessionId, child.sessionId],
    "独立任务": [orphanStep.sessionId, orphanPeer.sessionId],
    "另一独立会话": [otherOrphan.sessionId],
  });
  assert.deepEqual(await texts("#live-groups .live-group:first-child h3"), ["等待独立确认"]);
  await click(`${pane(master)} [data-hub-action="open-run"]`);
  await waitFor(`document.querySelector('.vr-workspace')?.dataset.run === '${releaseMaster}:shared'`);
  await click('.vr-round-heading [data-workspace-view="live"]');
  assert.deepEqual(await texts("#live-grid .pane-title"), ["发布步骤"]);
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS unlinked groups use run or session identity, active masters count and join their tasks, and scoped live still shows only linked steps");
} finally {
  await browser?.close();
  await monitor.close();
}
