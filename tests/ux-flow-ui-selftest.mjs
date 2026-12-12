#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { startTurnContentMonitor } from "./fixtures/turn-content-monitor.mjs";

const monitor = await startTurnContentMonitor("ux-flow-ui");
const { base, cwd, store } = monitor;
const clef = join(cwd, "Clef"), goRun = join(cwd, "goRun");
let browser;
try {
  for (const project of [clef, goRun]) execFileSync("git", ["init", "-q", project]);
  const now = new Date().setHours(12, 0, 0, 0);
  const pinned = randomUUID(), orphan = randomUUID(), master = randomUUID(), reused = randomUUID(), inner = randomUUID();
  const original = "cc1209｜旧项目｜历史步骤（3）";
  const rows = Array.from({ length: 7 }, (_, index) => ({
    sessionId: randomUUID(), cwd: clef, title: `项目会话 ${index + 1}`, updatedAtMs: now - index * 60_000,
  }));
  const sessions = Object.fromEntries([
    ...rows,
    { sessionId: pinned, cwd: clef, title: "置顶笔记", pinned: true, updatedAtMs: now - 60 * 60_000 },
    { sessionId: orphan, cwd, title: original, updatedAtMs: now - 60_000 },
    { sessionId: master, cwd: goRun, title: "发布主会话", sessionRole: "master", masterSessionId: master, updatedAtMs: now },
  ].map((row) => [row.sessionId, { provider: "codex", status: "completed", sessionRole: "worker", createdAtMs: row.updatedAtMs, ...row }]));

  function seedStep({ sessionId, runId, runTitle, label, status, at, archived = false }) {
    const turnId = randomUUID();
    store.appendEvent(sessionId, { type: "turn_start", turnId, runId, runTitle, provider: "codex", masterSessionId: master, label, prompt: "执行本步骤", ts: at });
    if (status !== "queued") {
      store.appendEvent(sessionId, { type: "turn_complete", turnId, status, finalMessage: "步骤记录", ts: at + 1000 });
      if (status === "completed") store.appendEvent(sessionId, { type: "turn.result_delivered", turnId, ts: at + 1500 });
    }
    sessions[sessionId] = { sessionId, provider: "codex", sessionRole: "worker", masterSessionId: master, cwd: goRun, archived,
      title: sessions[sessionId]?.title || label, roleLabel: label, runId, runTitle, status, activeTurnId: turnId,
      createdAtMs: sessions[sessionId]?.createdAtMs || at, turnStartedAtMs: at, updatedAtMs: at + 1000 };
    return turnId;
  }
  const firstTurn = seedStep({ sessionId: reused, runId: "first", runTitle: "复核启动", label: "核对安装", status: "completed", at: now - 30_000 });
  seedStep({ sessionId: reused, runId: "current", runTitle: "准备发布", label: "核对新版本", status: "queued", at: now - 15_000 });
  seedStep({ sessionId: inner, runId: "needs-review", runTitle: "整理发布结果", label: "复查报告", status: "failed", at: now - 12_000 });
  seedStep({ sessionId: randomUUID(), runId: "old", runTitle: "整理旧脚本", label: "核对归档", status: "completed", at: now - 10_000, archived: true });
  store.atomicWriteJson(store.SESSIONS_FILE, { sessions });

  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const text = (selector) => evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(node => node.textContent.trim())`);
  const search = (query) => evaluate(`(() => {const input = document.getElementById("input-search"); input.value = ${JSON.stringify(query)}; input.dispatchEvent(new Event("input", {bubbles: true})); })()`);
  const composerVisible = '!document.getElementById("detail-composer").classList.contains("hidden")';
  const takeover = "#btn-child-takeover", crumb = "#child-breadcrumb", tasks = "#list-items .session-row[data-run-id]";
  const open = async (id) => {
    await evaluate("window.beforeNavigation = true");
    await cdp("Page.navigate", { url: `${base}/?sessionId=${id}` });
    await waitFor(`!window.beforeNavigation && document.querySelector('#detail-content:not(.hidden) #detail-stream > [data-block-key]:not([data-block-key="loading"])') && document.querySelector('#list-items .session-row') && new URLSearchParams(location.search).get("sessionId") === '${id}'`);
  };
  const clefGroup = '.sidebar-project-group[aria-label="Clef"]';

  await open(master);
  assert(await evaluate(composerVisible));
  assert.deepEqual(await text("#list-items .list-section-head > span:first-child"), ["置顶", "进行中", "今天"]);
  for (const [run, status, title] of [
    ["current", "running", "准备发布"], ["needs-review", "attention", "整理发布结果"], ["first", "done", "复核启动"], ["old", "archived", "整理旧脚本"],
  ]) {
    assert.deepEqual(await text(`${tasks}[data-run-id="${run}"] .row-title`), [title]);
    assert(await evaluate(`document.querySelector('${tasks}[data-run-id="${run}"] [data-task-status="${status}"]') !== null`));
  }
  assert.deepEqual(await text(`#list-items .session-row[data-id="${reused}"], #list-items .session-row[data-id="${inner}"]`), []);
  assert.deepEqual(await text(`#list-items [data-id="${orphan}"] .row-title`), ["历史步骤"]);
  await search(original);
  assert.deepEqual(await text("#list-items .row-title"), ["历史步骤"]);
  assert.equal(store.getSessionMeta(orphan).title, original);
  await search("");
  console.log("PASS time groups and one row per recorded task, original-title search, linked steps and unlinked history");

  await click('[data-sidebar-mode="project"]');
  const projectLabels = await text(".sidebar-project-toggle");
  assert.equal(projectLabels[0], "最近");
  assert.deepEqual(projectLabels.slice(1).sort(), ["Clef", "goRun"]);
  assert.equal((await text("#list-items .row-title"))[0], "置顶笔记");
  assert.deepEqual(await text(`${clefGroup} .row-title`), rows.slice(0, 5).map((row) => row.title));
  assert(await evaluate(`document.querySelector('${tasks}[data-run-id="current"] .task-status-dot') !== null`));
  await click(`${clefGroup} .sidebar-project-more`);
  assert.deepEqual(await text(`${clefGroup} .row-title`), rows.map((row) => row.title));
  await click(`${clefGroup} .sidebar-project-toggle`);
  assert.deepEqual(await text(`${clefGroup} .row-title`), []);
  await open(master);
  await waitFor(`document.querySelector('[data-sidebar-mode="project"]').getAttribute('aria-pressed') === 'true' && document.querySelector('${clefGroup} .sidebar-project-toggle').getAttribute('aria-expanded') === 'false'`);
  await click(`${clefGroup} .sidebar-project-toggle`);
  assert.deepEqual(await text(`${clefGroup} .row-title`), rows.slice(0, 5).map((row) => row.title));
  console.log("PASS project keys, pinned and recent ordering, five rows by activity, expansion and persisted collapse/layout");

  await click('[data-sidebar-mode="time"]');
  await click("#btn-sidebar-filters");
  assert.deepEqual(await text(".sidebar-filter-choices .source-tab"), ["Clef 会话", "本机 CLI 记录", "全部"]);
  assert.deepEqual(await text("#sidebar-status-legend .task-status"), ["进行中", "需要你处理", "已完成", "已归档"]);
  assert(await evaluate("[...document.querySelectorAll('.status-tab')].every(button => getComputedStyle(button).whiteSpace === 'nowrap' && button.scrollWidth <= button.clientWidth)"));
  await click('[data-status="attention"]');
  assert.deepEqual(await text("#list-items .row-title"), ["整理发布结果"]);
  await click('[data-status="archived"]');
  assert.deepEqual(await text("#list-items .row-title"), ["整理旧脚本"]);
  await click('[data-status="all"]');
  await click("#btn-sidebar-filters");
  console.log("PASS filter labels, single-line state buttons and status filtering using task records");

  await click('#list-items [data-run-id="first"]');
  await waitFor(`document.querySelector('[data-hub-action="view-turn"][data-turn-id="${firstTurn}"]')`);
  await click(`[data-hub-action="view-turn"][data-turn-id="${firstTurn}"]`);
  await waitFor(`document.querySelector('#detail-stream .hub-focused-turn') && document.querySelector('${crumb} button').textContent === '复核启动'`);
  assert.deepEqual(await text(`${crumb} > *`), ["goRun", "›", "复核启动", "›", "核对安装"]);
  assert(!(await evaluate(composerVisible)));
  assert.deepEqual(await text(takeover), ["接管对话"]);
  await click(takeover);
  assert(await evaluate(`${composerVisible} && document.activeElement.id === 'composer-input'`));
  await click(`${crumb} button`);
  await waitFor("!document.getElementById('hub-board').classList.contains('hidden') && document.querySelector('.vr-workspace')?.dataset.run.endsWith(':first')");

  await open(inner);
  assert(!(await evaluate(composerVisible)), "the other child still requires takeover");
  await open(reused);
  assert(await evaluate(composerVisible), "the first child's takeover survives reload");
  assert.deepEqual(await text(`${crumb} > strong`), ["核对新版本"]);
  await click(takeover);
  assert(!(await evaluate(composerVisible)));
  await open(master);
  assert(await evaluate(composerVisible));
  assert(await evaluate("document.getElementById('child-takeover').classList.contains('hidden')"));
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS child breadcrumb returns to its original task, and takeover is independently remembered and reversible");
} finally {
  await browser?.close();
  await monitor.close();
}
