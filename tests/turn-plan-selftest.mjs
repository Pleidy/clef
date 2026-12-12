import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { startTurnContentMonitor } from "./fixtures/turn-content-monitor.mjs";

// Wire-format fixtures for Codex app-server/exec and Claude stream-json.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/native-protocol/turn-plans.json", import.meta.url), "utf8"));
const monitor = await startTurnContentMonitor("turn-plan");
const { store, cwd, base } = monitor;
let browser;
try {
  const { NativeTransport } = await import("../core/session-protocols.mjs");
  const codex = await import("../adapters/codex.mjs");
  const claude = await import("../adapters/claude.mjs");
  const codexId = randomUUID(), claudeId = randomUUID(), execId = randomUUID();
  const emit = (sessionId, turnId, event) => store.appendEvent(sessionId, { ...event, turnId });
  const timeline = (id) => store.parseBridgeEventsIncremental(store.eventsPath(id)).turns;
  const statuses = (plan) => plan.map((item) => item.status);
  const start = (id, turnId, provider, prompt) => {
    const startedAtMs = Date.now();
    store.upsertSessionMeta(id, { provider, cwd, title: prompt, status: "running", sessionRole: "master" });
    emit(id, turnId, { type: "turn_start", prompt });
    store.writeLiveState(id, { status: "running", turnId, turnStartedAtMs: startedAtMs, currentStep: { kind: "running", startedAtMs } });
  };
  const finish = (id, turnId, status, finalMessage) => {
    emit(id, turnId, { type: "turn_complete", status, finalMessage });
    store.writeLiveState(id, { status, turnId, completedAtMs: Date.now() });
    store.upsertSessionMeta(id, { status });
  };

  const execContext = {};
  start(execId, "exec-plan", "codex", "跟踪 exec 的待办");
  for (const [index, frame] of fixture.codexExec.entries()) {
    const [event] = codex.parseStreamLine(frame, execContext);
    assert.equal(event.type, "plan");
    emit(execId, "exec-plan", event);
    assert.deepEqual(statuses(timeline(execId)[0].plan), index === 0 ? ["pending"] : ["completed", "pending"]);
  }
  finish(execId, "exec-plan", "completed", "检查已结束。");
  assert.equal(timeline(execId)[0].steps.length, 0);

  const claudeContext = {};
  start(claudeId, "claude-plan", "claude", "核对清单文案和键盘操作");
  const claudeEvents = fixture.claude.flatMap((frame) => claude.parseStreamLine(frame, claudeContext));
  const claudePlans = claudeEvents.filter((event) => event.type === "plan");
  assert.deepEqual(claudePlans.map((plan) => statuses(plan.items)), [["in_progress", "pending"], ["completed", "in_progress"]]);
  assert(!claudeEvents.some((event) => event.type === "action" || event.activeTool === "TodoWrite"));
  for (const event of claudePlans) emit(claudeId, "claude-plan", event);
  finish(claudeId, "claude-plan", "completed", "本轮已结束。");
  assert.deepEqual(timeline(claudeId)[0].plan, claudePlans.at(-1).items);
  assert.equal(timeline(claudeId)[0].steps.length, 0);
  console.log("PASS S8 Codex exec todo_list and Claude TodoWrite normalize complete snapshots without ordinary tool rows");

  start(codexId, "plan", "codex", "检查候选菜单");
  const transport = Object.assign(new EventEmitter(), { provider: "codex", pending: new Map() });
  Object.setPrototypeOf(transport, NativeTransport.prototype);
  transport.on("turn", (native) => emit(codexId, "plan", { type: "turn.native", ...native }));
  transport.on("event", (event) => emit(codexId, "plan", event));
  transport.onFrame(fixture.codexAppServer[0]);
  transport.onFrame(fixture.codexAppServer[1]);
  assert.deepEqual(statuses(timeline(codexId)[0].plan), ["completed", "in_progress", "pending"]);

  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const card = 'document.querySelector("#detail-stream .plan-card")';
  const clickPlan = () => evaluate(card + '.querySelector("summary").click()');
  const label = (selector) => evaluate(card + ".querySelector(" + JSON.stringify(selector) + ").textContent");
  await cdp("Page.navigate", { url: base + "/?sessionId=" + codexId });
  await waitFor(card);
  assert.equal(await label("summary strong"), "计划");
  assert.equal(await label(".plan-state"), "运行中");
  assert.equal(await label(".plan-count"), "1 / 3 项完成");
  assert.deepEqual(await evaluate("[..." + card + '.querySelectorAll("li small")].map((row) => row.textContent)'), ["已完成", "进行中", "待开始"]);
  assert(await evaluate('Boolean(document.querySelector(".turn-active-head > .msg-user ~ .plan-card"))'));
  await evaluate("window.planBeforeUpdate = " + card);
  await clickPlan();
  transport.onFrame(fixture.codexAppServer[2]);
  await waitFor(card + '?.querySelector(".plan-count").textContent === "2 / 3 项完成"');
  assert(await evaluate(card + " === window.planBeforeUpdate && !window.planBeforeUpdate.open"));
  await clickPlan();
  assert.equal(await label("li.active > small"), "进行中");
  assert.equal(await evaluate(card + '.querySelector("li.active > span:nth-child(2)").textContent'), "检查深浅色");
  await clickPlan();

  transport.onFrame(fixture.codexAppServer[3]);
  finish(codexId, "plan", "completed", "菜单已检查。");
  await waitFor('document.querySelector("[data-block-key=\\"turn:plan\\"] .plan-card")');
  assert.equal(await evaluate(card + ".open"), false);
  assert.equal(await label("summary strong"), "待办清单");
  assert.equal(await label(".plan-state"), "已完成");
  assert.equal(await label(".plan-count"), "3 / 3 项完成");
  assert.equal(await evaluate(card + '.querySelectorAll(".plan-task-icon.done").length'), 3);
  store.appendEvent(codexId, { type: "turn_start", turnId: "later", prompt: "继续看普通回复" });
  emit(codexId, "later", { type: "turn_complete", status: "completed", finalMessage: "本轮没有计划。" });
  await waitFor('document.querySelector("[data-block-key=\\"turn:later\\"]")');
  assert.equal(await evaluate('document.querySelectorAll("#detail-stream .plan-card").length'), 1);
  assert.deepEqual(timeline(codexId).map((turn) => turn.plan?.length), [3, undefined]);
  console.log("PASS S8 Codex live progress, collapsed updates, completed history and per-turn isolation");

  await evaluate("window.__agentBridgeSelect(" + JSON.stringify(claudeId) + ")");
  await waitFor(card + '?.querySelector(".plan-count").textContent === "1 / 2 项完成"');
  assert.equal(await label(".plan-state"), "已结束");
  assert.equal(await label("li.active > small"), "进行中");
  assert.equal(await evaluate('document.querySelector("#detail-stream").textContent.includes("TodoWrite")'), false);
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS S8 Claude completed turn keeps the last reported task statuses");
} finally {
  browser?.close();
  await monitor.close();
}
