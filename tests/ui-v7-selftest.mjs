#!/usr/bin/env node
/** UI v7 acceptance against the actual frontend; geometry and processes are simulated, no browser. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter, once } from "node:events";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeFileSync, mkdirSync } from "node:fs";
import { installFakeClis } from "./fixtures/environment.mjs";
import vm from "node:vm";
const home = mkdtempSync(join(tmpdir(), "clef-ui-v7-"));
Object.assign(process.env, { HOME: home, CLEF_HOME: join(home, ".clef"), CODEX_HOME: join(home, ".codex"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(home);
const { monitorUiFixture } = await import("./desktop-ui-selftest.mjs");
const fixture = monitorUiFixture(), { $, boot, settle, storage, requests, listeners, windowListeners, Element } = fixture;
boot(); await settle(); let ui = fixture.ui;
const css = readFileSync(new URL("../monitor/styles.css", import.meta.url), "utf8");
const source = readFileSync(new URL("../monitor/app.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../monitor/index.html", import.meta.url), "utf8");
const steps = (count) => Array.from({ length: count }, (_, i) => ({ number: i + 1, state: i % 3 ? "done" : "running" }));
const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
for (const width of [540, 700, 1000, 1600]) {
  let previous = 0;
  for (const count of [1, 2, 4, 7, 8, 15, 40]) {
    const layout = ui.hubFlowLayout(steps(count), width), cards = [layout.main, ...layout.nodes, layout.end];
    for (const [i, card] of cards.entries()) {
      assert(card.x >= 0 && card.y >= 0 && card.x + card.w <= width && card.y + card.h <= layout.height, `${count}/${width}: card bounds`);
      for (const other of cards.slice(i + 1)) assert(!overlap(card, other), `${count}/${width}: overlap`);
    }
    assert.equal(layout.main.h, 96); assert.equal(layout.end.w, 124); assert.equal(layout.end.h, 54);
    for (const row of layout.rows) {
      assert.equal(row.start, row.direction === 1 ? row.left : Math.max(row.left + row.perRow * 268, layout.rows[row.row - 1].finish));
      assert.equal(row.left, row.row === 0 ? 214 : 24);
      assert.equal(row.y, 144 + row.row * 205);
      for (const node of row.nodes) { assert.equal(node.w, 240); assert.equal(node.h, 100); assert.equal(node.y + node.h, row.y - 18); }
      if (row.row) assert(row.nodes.every(node => node.y >= layout.main.y + layout.main.h + 12));
    }
    assert(layout.contentWidth <= width, `${count}/${width}: no horizontal overflow`);
    if (layout.rows.length === 1) { assert(layout.contentWidth >= previous, `${count}/${width}: compact single-row width is monotonic`); previous = layout.contentWidth; }
    if (layout.end.below) assert(layout.end.y > layout.rows.at(-1).y);
  }
}
assert.equal(ui.hubFlowLayout(steps(15), 1000).rows[0].perRow, 2);
assert.equal(ui.hubFlowLayout(steps(15), 1000).rows[1].perRow, 3);
assert.equal(ui.hubFlowLayout(steps(15), 700).rows[0].perRow, 1);
assert.equal(ui.hubFlowLayout(steps(15), 700).rows[1].perRow, 2);
assert.equal(ui.hubFlowLayout(steps(1), 1000).height, 255);
assert(!/is-short|is-long|vr-node-badge|vr-node-meta/.test(source));
assert.match(css, /\.vr-node\s*\{[^}]*width:240px;\s*height:100px;\s*padding:9px 10px/);
assert.match(css, /\.vr-node-title\s*\{[^}]*-webkit-line-clamp:2/);
assert.match(css, /\.vr-node-top\s*\{[^}]*min-width:0;width:100%/);
assert.match(css, /\.vr-clock\s*\{[^}]*flex:none/);
console.log("PASS v7 geometry: 1/2/4/7/8/15/40 × 540/700/1000/1600; bounds, no overlaps, fixed pitch, reverse starts, compact widths and endpoint fallback");

const now = Date.now();
const master = { sessionId: "v7-master", masterSessionId: "v7-master", sessionRole: "master", provider: "claude", title: "Master", status: "running", createdAtMs: now - 10000 };
const child = (id, status, time = now) => ({ sessionId: id, masterSessionId: master.sessionId, rootSessionId: id, parentSessionId: master.sessionId,
  provider: "codex", title: "完整任务标题：保留全部标题并由两行省略控制显示", currentStep: { label: "核对当前执行动作" }, status, createdAtMs: time, turnStartedAtMs: time, activeTurnId: id + "-turn",
  collaborationTurns: [{ turnId: id + "-turn", index: 1, runId: "v7-run", label: "完整任务标题：保留全部标题并由两行省略控制显示", startedAtMs: time, status }],
  turns: [{ turnId: id + "-turn", status: "completed", finalMessage: "record", steps: [] }] });
const rows = [master, ...Array.from({ length: 7 }, (_, i) => child("flow-" + i, "running", now + i))];
fixture.setRows(rows); Object.assign(ui.state, { snapshot: { sessions: rows }, selectedId: master.sessionId, canvas: "detail", viewMode: "hub" });
ui.renderHubBoard(master); $("hub-board").classList.remove("hidden");
const canvas = $("hub-board").querySelector(".vr-canvas"), viewport = canvas.querySelector(".vr-viewport"); canvas.clientWidth = 700; viewport.clientWidth = 700; viewport.clientHeight = 320;
ui.drawHubFlows();
const expected = ui.hubFlowLayout(steps(7), 700), svg = canvas.querySelector(".vr-svg").innerHTML;
const wraps = [...svg.matchAll(/class="vr-wrap[^>]*d="([^"]+)"/g)].map(match => match[1]);
assert.equal(wraps.length, expected.rows.length - 1);
for (const [index, wrap] of wraps.entries()) {
  const prev = expected.rows[index], next = expected.rows[index + 1];
  assert(wrap.startsWith(`M${prev.finish} ${prev.y} `)); assert(wrap.endsWith(` H${next.start}`));
  assert(wrap.includes(` ${next.y} `), "U bend reaches the next trunk");
}
assert.equal($("hub-board").querySelector(".vr-node-title").title, rows[1].collaborationTurns[0].label);
assert($("hub-board").querySelector(".vr-node-title").textContent.length<=29);
assert.equal($("hub-board").querySelector(".vr-main").dataset.hubAction, "view-session");
assert($("hub-board").querySelector(".vr-inspector-copy").textContent.includes("实时 · 当前动作：核对当前执行动作"));
for (const zoom of [.5, 1, 1.5]) {
  ui.setHubZoom(zoom);
  const logical = 700, layout = ui.hubFlowLayout(steps(7), logical);
  const stage = canvas.querySelector(".vr-stage"), sizer = canvas.querySelector(".vr-sizer");
  assert.equal(stage.style.width, `${layout.contentWidth}px`); assert.equal(stage.style.height, `${layout.height}px`); assert.equal(stage.style.transform, `scale(${zoom})`);
  assert.equal(sizer.style.width, `${Math.max(700, layout.contentWidth * zoom)}px`); assert.equal(sizer.style.height, `${Math.max(320, layout.height * zoom)}px`);
  assert.equal($("hub-board").querySelector(".canvas-ratio").querySelector("output").textContent, `${zoom * 100}%`);
}
const fit = ui.fitHubZoom(steps(7), 700, 320); assert(fit >= .01 && fit <= 1);
const fitLayout = ui.hubFlowLayout(steps(7), ui.hubLogicalWidth(700, fit));
assert(fitLayout.height * fit <= 320 && fitLayout.contentWidth * fit <= 700);
if (fit < 1) assert(fitLayout.height * (fit + .01) > 320 || fitLayout.contentWidth * (fit + .01) > 700, "fit is maximal");
ui.setHubZoom(1); let prevented = false;
listeners.keydown({ key: "+", metaKey: true, target: new Element(), preventDefault() { prevented = true; } });
assert(prevented && ui.hubZoom() === 1.1);
const input = new Element(); input.tagName = "INPUT"; prevented = false;
listeners.keydown({ key: "-", metaKey: true, target: input, preventDefault() { prevented = true; } }); assert(!prevented && ui.hubZoom() === 1.1);
listeners.keydown({ key: "0", metaKey: true, target: new Element(), preventDefault() {} }); assert.equal(ui.hubZoom(), 1);
for (const modifier of [{ctrlKey:true},{altKey:true}]) {
  prevented=false; listeners.keydown({key:"+",metaKey:true,...modifier,target:new Element(),preventDefault(){prevented=true;}});
  assert(!prevented && ui.hubZoom()===1);
}
for(const type of ["gesturestart","gesturechange","wheel"]) assert.doesNotThrow(()=>$("hub-board").listeners[type]({target:{},ctrlKey:true,scale:2,deltaY:1,preventDefault(){throw new Error("unrelated target");}}));
$("hub-board").listeners.gesturestart({ target: canvas, preventDefault() {} });
$("hub-board").listeners.gesturechange({ target: canvas, scale: .7, preventDefault() {} }); assert.equal(ui.hubZoom(), .7);
$("hub-board").listeners.wheel({ target: canvas, ctrlKey: true, deltaY: -10, preventDefault() {} }); assert(ui.hubZoom() > .7);
for (let i = 0; i < 55; i++) { $("hub-board").dataset.master = `zoom-${i}`; ui.setHubZoom(.6); }
assert.equal(Object.keys(JSON.parse(storage.get("clef.hubZoom"))).length, 50); assert(!ui.state.hubZoom.has("zoom-0"));
$("hub-board").dataset.master = "v7-master";
console.log("PASS v7 canvas: continuous U paths, full titles, clickable master, 50/100/150% stage/sizer sizes, maximal fit, keyboard/input gating, gestures and 50-entry storage");

// The fixed first-row origin is retained, including capacity-boundary widths.
for (const width of [540, 545, 736, 741, 932, 937]) {
  const layout = ui.hubFlowLayout(steps(8), width);
  assert.equal(layout.rows[0].start, 214);
  assert.equal(layout.rows[1].start, Math.max(24+layout.rows[1].perRow*268,layout.rows[0].finish));
  for (const row of layout.rows) for (let index=1;index<row.nodes.length;index++) assert.equal(Math.abs(row.nodes[index].x-row.nodes[index-1].x),268);
}
for (const width of [380, 430]) for (const zoom of [.5, 1, 1.5]) {
  canvas.clientWidth = viewport.clientWidth = width; ui.setHubZoom(zoom);
  const layout = ui.hubFlowLayout(steps(7), ui.hubLogicalWidth(width, zoom));
  const stageWidth = layout.contentWidth, stage = canvas.querySelector(".vr-stage");
  assert.equal(stage.style.width, `${stageWidth}px`);
  assert.equal(canvas.querySelector(".vr-sizer").style.width, `${Math.max(width, stageWidth*zoom)}px`);
  assert.equal(Number(canvas.querySelector(".vr-svg").getAttribute("viewBox").split(" ")[2]), stageWidth);
  for (const card of [layout.main,...layout.nodes,layout.end]) assert(card.x>=0 && card.x+card.w<=stageWidth);
  for (const row of layout.rows) assert(Math.max(row.start,row.finish)+24<=stageWidth);
  if(zoom===1) assert(stageWidth>width, "the narrow viewport can scroll to the rightmost card and bend");
}
fixture.setRows([master,rows[1]]); ui.state.snapshot.sessions=[master,rows[1]]; ui.renderHubBoard(master);
const fitCanvas=$("hub-board").querySelector(".vr-canvas"), fitViewport=fitCanvas.querySelector(".vr-viewport");
fitCanvas.clientWidth=fitViewport.clientWidth=1000; fitViewport.computedMaxHeight="640px";
ui.setHubZoom(.5); fitViewport.clientHeight=640;
await ui.handleHubAction({dataset:{hubAction:"zoom-fit"}});
assert.equal(ui.hubZoom(),1,"fit uses the fixed viewport height, independent of the scaled stage");
assert.equal(fitCanvas.querySelector(".vr-sizer").style.height,"640px");
fixture.setRows(rows); ui.state.snapshot.sessions=rows; ui.renderHubBoard(master); await settle();
console.log("PASS v7 review canvas: reverse-row alignment, 380/430px content bounds at 50/100/150%, and fit returning from 50% to 100%");

const queue = [], observers = [];
class Observer {
  constructor(callback) { this.callback = callback; this.targets = []; this.unobserved = []; observers.push(this); }
  observe(target) { this.targets.push(target); }
  unobserve(target) { this.targets = this.targets.filter(item => item !== target); this.unobserved.push(target); }
}
boot("", 1300, { resizeObserver: Observer, raf: fn => queue.push(fn), persist: true }); await settle(); ui = fixture.ui; await ui.handleHubAction({ dataset: { workspaceView: "hub" } });
assert.equal(observers.length, 1); assert.deepEqual(observers[0].targets.slice(0, 2), [$("hub-board"), $("live-workspace")]);
assert(observers[0].targets.includes($("hub-board").querySelector(".vr-viewport")));
while (queue.length) queue.shift()();
const resize = (width, height) => observers[0].callback([{ target: $("hub-board"), contentRect: { width, height } }]);
resize(1000, 300); resize(1001, 400); assert.equal(queue.length, 1, "width changes merge into one frame"); queue.shift()();
resize(1001, 900); resize(1001.5, 950); assert.equal(queue.length, 1, "height changes refit the fixed viewport"); queue.shift()();
resize(1002.5, 950); assert.equal(queue.length, 1); queue.shift()();
const watchedViewport = $("hub-board").querySelector(".vr-viewport"), watchedFlow = $("hub-board").querySelector(".vr-canvas");
const gestureBase=ui.hubZoom();
$("hub-board").listeners.gesturestart({ target: watchedFlow, preventDefault() {} });
for (const scale of [.8, .7, .6]) $("hub-board").listeners.gesturechange({ target: watchedFlow, scale, preventDefault() {} });
assert.equal(queue.length, 1, "gesture changes merge into one frame");
while (queue.length) queue.shift()();
assert.equal(ui.hubZoom(), Math.round(gestureBase*.6*100)/100, "the merged gesture applies its latest scale from the auto-fit zoom");
watchedFlow.clientWidth = watchedViewport.clientWidth = 687;
ui.setHubZoom(1); while (queue.length) queue.shift()();
observers[0].callback([
  { target: $("hub-board"), contentRect: { width: 1200, height: 500 } },
  { target: watchedViewport, contentRect: { width: 687, height: 200 } },
]);
assert.equal(queue.length, 1, "board and viewport changes share one drawing frame"); queue.shift()();
watchedViewport.clientWidth = 679;
observers[0].callback([{ target: watchedViewport, contentRect: { width: 679, height: 300 } }]);
assert.equal(queue.length, 1, "an 8px loss inside the viewport redraws without a board resize"); queue.shift()();
assert.equal(watchedFlow.querySelector(".vr-stage").style.width, `${ui.hubFlowLayout(steps(7),679).contentWidth}px`);
assert.equal(watchedFlow.querySelector(".vr-sizer").style.width, "679px");
watchedViewport.clientHeight=600;
observers[0].callback([{ target: watchedViewport, contentRect: { width: 679, height: 600 } }]);
assert.equal(queue.length,1,"viewport height changes refit once");queue.shift()();
observers[0].callback([{ target: watchedViewport, contentRect: { width:679,height:600 } }]);
assert.equal(queue.length,0,"unchanged viewport does not create a drawing loop");
ui.setHubZoom(1.2);while(queue.length)queue.shift()();
Object.defineProperty(watchedViewport,"offsetHeight",{value:600,configurable:true});
watchedViewport.clientHeight=592;
observers[0].callback([{target:watchedViewport,contentRect:{width:679,height:592}}]);
assert.equal(queue.length,1);queue.shift()();assert.equal(ui.hubZoom(),1.2,"a horizontal scrollbar does not reset user zoom to auto-fit");
watchedViewport.clientHeight=600;delete watchedViewport.offsetHeight;
observers[0].callback([{target:watchedViewport,contentRect:{width:679,height:600}}]);while(queue.length)queue.shift()();
watchedViewport.clientWidth = 679.5;
observers[0].callback([{ target: watchedViewport, contentRect: { width: 679.5, height: 600 } }]);
assert.equal(queue.length, 0);
watchedViewport.clientWidth = 680;
observers[0].callback([{ target: watchedViewport, contentRect: { width: 680, height: 600 } }]);
assert.equal(queue.length, 1); queue.shift()();
void ui.handleHubAction({ dataset: { hubAction: "step", stepKey: $("hub-board").querySelectorAll(".vr-node")[1].dataset.stepKey } });
const replacementViewport = $("hub-board").querySelector(".vr-viewport");
assert.notEqual(replacementViewport, watchedViewport);
assert(observers[0].unobserved.includes(watchedViewport));
assert(!observers[0].targets.includes(watchedViewport) && observers[0].targets.includes(replacementViewport));
assert.equal(observers[0].targets.length, 3, "only the current viewport remains observed");
while (queue.length) queue.shift()();
watchedViewport.clientWidth = 640;
observers[0].callback([{ target: watchedViewport, contentRect: { width: 640, height: 600 } }]);
assert.equal(queue.length, 0, "queued entries from the replaced viewport are ignored");
assert.match(css, /\.vr-viewport\s*\{[^}]*scrollbar-gutter:stable/);
assert.match(css, /\.vr-content\s*\{[^}]*height:100%;[^}]*grid-template-rows:48px minmax\(0,1fr\)/);
assert(!source.match(/window.addEventListener\("resize",[\s\S]*?scheduleHubDraw/));
console.log("PASS v7 resize: stable scrollbar gutter, board/current-viewport observer, ≥1px width trigger, 8px internal width recovery, merged frames, DOM replacement/unobserve, stale entries ignored and no height loop");

boot("", 1300, { resizeObserver: Observer }); await settle(); ui = fixture.ui;
const liveRows = [master, child("wait-old", "waiting_input", now - 6000), child("run-2", "running", now - 2000), child("run-1", "running", now - 3000),
  child("start", "starting", now - 1000), child("stop", "interrupting", now), child("queue", "queued"), child("done", "completed")];
liveRows[1].questionInfo = { riskLevel: "normal", question: "如何继续？", options: ["继续", "调整"] };
fixture.setRows(liveRows); Object.assign(ui.state, { snapshot: { sessions: liveRows }, selectedId: master.sessionId, viewMode: "hub", canvas: "detail" });
assert.deepEqual(Array.from(ui.liveSessions(), row => row.sessionId), ["wait-old", "run-1", "run-2", "start", "stop"]);
await ui.handleHubAction({ dataset: { workspaceView: "live" } }); await settle();
assert.equal(ui.state.livePanes.length, 5);
assert.equal(ui.state.livePanes[0].element.querySelectorAll('[data-question-choice="1"]').length, 2);
assert(ui.state.livePanes[0].element.querySelector('[data-hub-action="resolve-waiting"]'));
assert(ui.state.livePanes[1].element.querySelector('[data-hub-action="stop"]'));
assert(ui.state.livePanes.every(pane => pane.element.querySelector('[data-hub-action="view-session"]')));
const waitingPane=ui.state.livePanes[0], waitingHead=waitingPane.element.querySelector(".live-pane-head");
const openButton=waitingHead.querySelector('[data-hub-action="view-session"]'); openButton.focus();
const runningPane=ui.state.livePanes[1], stopNode=runningPane.element.querySelector('[data-hub-action="stop"]'); stopNode.disabled=true;
await ui.pollPanes(); ui.renderLiveWorkspace();
assert.equal(waitingHead.querySelector('[data-hub-action="view-session"]'),openButton);
assert.equal(fixture.activeElement,openButton);
assert.equal(runningPane.element.querySelector('[data-hub-action="stop"]'),stopNode); assert(stopNode.disabled); stopNode.disabled=false;
await listeners.click({target:waitingPane.element.querySelector('[data-action="question-other"]')});
const answer=waitingPane.element.querySelector("textarea"); answer.value="保留输入与选区"; answer.selectionStart=1;answer.selectionEnd=4;
listeners.input({target:answer}); fixture.setPaneUnchanged(waitingPane.sessionId);
await ui.pollPanes(); ui.renderLiveWorkspace();
assert.equal(waitingPane.element.querySelector("textarea"),answer); assert.equal(fixture.activeElement,answer);
assert.equal(answer.value,"保留输入与选区"); assert.deepEqual([answer.selectionStart,answer.selectionEnd],[1,4]);
fixture.setPaneUnchanged(waitingPane.sessionId,false); answer.blur();
const firstActor=waitingPane.element.querySelector(".pane-tag").textContent;
master.sessionRole="worker"; ui.renderLiveWorkspace();
assert.equal(waitingPane.element.querySelector(".pane-tag").textContent,firstActor); assert.equal(firstActor,"A·T1"); master.sessionRole="master";
const liveGrid = $("live-grid"), liveRegion = $("live-region"), liveWorkspace = $("live-workspace"), liveObserver = observers.at(-1);
for (const [width, columns] of [[300, 1], [540, 1], [832, 2], [1132, 2], [1350, 3], [1800, 4]]) {
  liveRegion.clientWidth = width;
  liveObserver.callback([{ target: liveWorkspace, contentRect: { width: width + 28, height: 500 } }]);
  assert.equal(liveRegion.style["--live-columns"], String(columns));
}
assert.equal(ui.liveColumnCount(1, 1600), 1);
ui.state.viewMode = "hub"; liveRegion.clientWidth = 420; windowListeners.resize();
assert.equal(liveRegion.style["--live-columns"], "4", "hidden live view does not relayout");
ui.state.viewMode = "live"; windowListeners.resize(); assert.equal(liveRegion.style["--live-columns"], "1");
assert.match(css, /\.live-region\s*\{[^}]*overflow-x:auto;[^}]*scroll-snap-type:x mandatory/);
assert.match(css, /\.live-pane\s*\{[^}]*clamp\(420px,[^}]*480px[^}]*scroll-snap-align:center/);
assert.match(css, /\.live-pane-scroll\s*\{[^}]*overflow-y:auto;[^}]*overscroll-behavior-y:contain/);
assert(ui.state.livePanes.every(p => p.element.querySelector(".live-group-heading").querySelector("h3").textContent));
ui.state.livePanes.forEach(({element}, i) => { element.clientWidth = 420; element.offsetLeft = i * 432; });
liveRegion.scrollWidth = 5 * 432 - 12; liveRegion.scrollLeft = 0; liveRegion.listeners.scroll();
assert.equal($("live-position").textContent, "1 / 5"); assert($("live-prev").disabled);
liveRegion.listeners.wheel({ deltaY: 90, deltaX: 0, preventDefault() { assert.fail("vertical wheel must reach the output"); } });
liveRegion.listeners.wheel({ deltaY: 0, deltaX: 100, preventDefault() { assert.fail("native trackpad scrolling must remain enabled"); } });
let shifted = false;
liveRegion.listeners.wheel({ shiftKey: true, deltaY: 90, deltaX: 0, preventDefault() { shifted = true; } });
assert(shifted && runningPane.element.scrolled);
liveRegion.scrollLeft = 4 * 432; liveRegion.listeners.scroll();
assert.equal($("live-position").textContent, "5 / 5"); assert($("live-next").disabled);
await $("live-prev").emit("click"); assert(ui.state.livePanes[3].element.scrolled);
liveRegion.scrollLeft = 0; liveRegion.scrollWidth = 420; liveRegion.listeners.scroll();
assert($("live-nav").classList.contains("hidden"));
const loading = ui.makePane("run-1");
loading.element = runningPane.element;
const summaryRow = liveRows.find(row => row.sessionId === loading.sessionId), originalTurns = summaryRow.turns;
delete summaryRow.turns; summaryRow.lastPreview = "最新进度";
ui.renderPane(loading);
assert(loading.element.querySelector(".live-pane-stream").children[0].innerHTML.includes("最新进度<small>正在加载会话详情…"));
summaryRow.turns = originalTurns; loading.session = summaryRow;
ui.renderPane(loading);
assert(!loading.element.querySelector(".live-pane-stream").children.some(node => node.dataset.blockKey === "loading"));
const nativeInsert=liveGrid.insertBefore.bind(liveGrid);
liveGrid.insertBefore=(element,before)=>{nativeInsert(element,before);element.querySelector(".live-pane-scroll").scrollTop=0;};
for(const follow of [false,true]) {
 const moving=ui.state.livePanes.find(item=>item.sessionId==="run-2"), scroll=moving.element.querySelector(".live-pane-scroll");
 moving.autoFollow=follow; scroll.scrollHeight=600; scroll.scrollTop=17;
 const record=liveRows.find(item=>item.sessionId==="run-2"); record.status="waiting_input";record.turnStartedAtMs=now-7000;
 ui.renderLiveWorkspace(); assert.equal(ui.state.livePanes[0],moving); assert.equal(scroll.scrollTop,follow?600:17);
 record.status="running";record.turnStartedAtMs=now-2000; ui.renderLiveWorkspace();
}
liveGrid.insertBefore=nativeInsert;
const pane = ui.state.livePanes[1], kept = pane.element; fixture.setPaneUnchanged(pane.sessionId);
pane.element.querySelector(".live-pane-stream").innerHTML = ""; ui.invalidatePanes(); await ui.pollPanes();
assert(pane.element.querySelector(".live-pane-stream").children.length, "unchanged etag still renders invalidated folds"); fixture.setPaneUnchanged(pane.sessionId, false);
liveRows.push(child("new-run", "running", now + 100)); await ui.poll();
assert(ui.state.livePanes.some(p => p.sessionId === "new-run")); assert.equal(ui.state.livePanes.find(p => p.sessionId === pane.sessionId).element, kept);
liveRows.find(row => row.sessionId === "run-2").status = "completed"; await ui.pollPanes();
assert(!ui.state.livePanes.some(p => p.sessionId === "run-2"), "detail status removes the pane immediately");
assert(requests.filter(r => r.path.startsWith("/api/sessions?")).at(-1).path.includes("etag="));
for (const row of liveRows) if (row !== master && row.status !== "queued") row.status = "completed";
await ui.poll(); assert.equal(ui.state.livePanes.length, 0); assert(!$("live-empty").classList.contains("hidden")); assert.equal($("live-empty-title").textContent, "当前任务没有实时会话");
const other = { ...master, sessionId: "other-master", masterSessionId: "other-master" }; liveRows.push(other, { ...child("other-live", "running"), masterSessionId: other.sessionId });
liveRows.push(
  { ...master, sessionId: "external-master", masterSessionId: "external-master", external: true },
  { ...master, sessionId: "native-live", masterSessionId: "", source: "native", readonlyNative: true },
);
await ui.pollList(true); ui.selectSessionGroup(other.sessionId); assert.equal(ui.state.livePanes.length, 0); assert.equal($("live-grid").children.length, 0);
assert.equal($("global-live-label").textContent, "实时 · 3", "global live counts both running platform masters and the child, excluding running external and native records");
await ui.handleHubAction({ dataset: { workspaceView: "live" } }); assert.deepEqual(Array.from(ui.state.livePanes, p => p.sessionId), ["other-live"]);
ui.selectSession("other-live"); await settle(); assert(!html.includes('id="workspace-toolbar"') && $("detail-workspace-tabs").querySelector('[data-workspace-view="hub"]'));
assert(!html.includes('data-workspace-view="single"') && !html.includes('data-workspace-view="split"'));
console.log("PASS v7 live: automatic list polling/add/remove, waiting-first ordering within the task, master/queue exclusions, horizontal pane navigation, loading and question actions, unchanged-etag folds and workspace cleanup");

const cacheRows = ["stream", "hub", "detail", "cold"].map((id, index) => ({
  ...child(id, "running", now + index), masterSessionId: "", title: id,
}));
const [streamed, hubCached, selected, cold] = cacheRows;
fixture.setRows(cacheRows); ui.setPanes([]);
Object.assign(ui.state, {
  snapshot: { sessions: cacheRows.map(({ turns, ...summary }) => summary) },
  selectedId: selected.sessionId, detailSession: selected, detailEtag: "detail-tag",
  streamSessions: { stream: streamed },
  hubDetails: { stream: { session: streamed, etag: "stream-tag" }, hub: { session: hubCached, etag: "hub-tag" } },
});
const beforeEnter = requests.length;
const entering = ui.handleHubAction({ dataset: { workspaceView: "global-live" } });
for (const record of [streamed, hubCached, selected]) {
  const restored = ui.state.livePanes.find(p => p.sessionId === record.sessionId);
  assert.equal(restored.session, record, "reuse the original full session object");
  assert.equal(restored.etag, record.sessionId + "-tag");
}
await entering;
assert.deepEqual(requests.slice(beforeEnter).filter(r => r.path.startsWith("/api/session?")).map(r => r.path), ["/api/session?id=cold&etag="]);
const coldPane = ui.state.livePanes.find(p => p.sessionId === cold.sessionId);
ui.state.canvas = "new"; ui.setPanes([coldPane]);
Object.assign(ui.state.streamSessions, { detail: selected, cold, expired: { sessionId: "expired" } });
ui.state.hubDetails.expired = { session: ui.state.streamSessions.expired };
fixture.setRows([streamed]); await ui.pollList(true);
assert.deepEqual(Object.keys(ui.state.streamSessions).sort(), ["cold", "detail", "stream"]);
assert(!ui.state.hubDetails.expired, "the shared hub reference must not retain the expired projection");
console.log("PASS v7 live: 3 cached sessions retain identity and ETags, only 1 cold request, snapshot prunes expired cache entries");

const lifecycleRows = [master, child("cleanup-run", "running"), child("cleanup-done", "completed"),
  { ...child("cleanup-wait", "waiting_input"), questionInfo: { question: "选择后继续？", options: ["继续", "调整"] } }];
const showLive = async () => {
  lifecycleRows.find(row => row.sessionId === "cleanup-run").status = "running"; delete ui.state.stopping["cleanup-run"]; delete ui.state.stopCooldown["cleanup-run"];
  fixture.setRows(lifecycleRows); ui.setPanes([]);
  Object.assign(ui.state, { snapshot: { sessions: lifecycleRows, runningCount: 1 }, selectedId: master.sessionId,
    detailSession: null, viewMode: "live", canvas: "detail", userBackedOut: false });
  ui.render(); await ui.pollPanes(true); await settle();
  assert.equal(ui.state.livePanes.length, 2);
};
await showLive();
for (const canvas of ["settings", "new"]) {
  ui.state.canvas = canvas; ui.state.lastListPollAtMs = Date.now();
  let before = requests.length; await ui.poll();
  assert.equal(requests.length, before, `${canvas}: no list or pane fetch in the fast-poll interval`);
  ui.state.lastListPollAtMs = Date.now() - 6000;
  before = requests.length; await ui.poll();
  assert.deepEqual(requests.slice(before).map(request => request.path.split("?")[0]), ["/api/sessions"], `${canvas}: background list sync only`);
}
ui.state.canvas = "detail";
const choicePane = ui.state.livePanes.find(pane => pane.sessionId === "cleanup-wait");
const choice = choicePane.element.querySelector('[data-question-choice="1"]');
const beforeChoice = requests.length; await ui.sendQuestionChoice(choice); await settle();
const reply = JSON.parse(requests.slice(beforeChoice).find(request => request.path === "/api/reply").body);
assert.deepEqual(reply, { id: "cleanup-wait", prompt: "继续", choice: "继续", questionTurnId: "cleanup-wait-turn" });
assert(choice.disabled && choicePane.element.querySelector(".question-choice-feedback").textContent.includes("用户已选择"));
const beforeResolve = requests.length;
await ui.handleHubAction(choicePane.element.querySelector('[data-hub-action="resolve-waiting"]'));
assert(requests.slice(beforeResolve).some(request => request.path === "/api/session/resolve-waiting"));
assert(!ui.state.livePanes.some(pane => pane.sessionId === "cleanup-wait"));
lifecycleRows.at(-1).status = "waiting_input";
lifecycleRows.at(-1).questionInfo = { question: "选择后继续？", options: ["继续", "调整"] };
await showLive();
const stopPane = ui.state.livePanes.find(pane => pane.sessionId === "cleanup-run");
const beforeStop = requests.length;
await ui.handleHubAction(stopPane.element.querySelector('[data-hub-action="stop"]'));
assert(!stopPane.element.querySelector(".live-pane-head").innerHTML.includes("is-confirming"));
await ui.pollPanes(); ui.renderLiveWorkspace();
const stops = requests.slice(beforeStop).filter(request => request.path === "/api/sessions/command" && JSON.parse(request.body).type === "stop");
assert.equal(stops.length, 1); assert.equal(JSON.parse(stops[0].body).sessionId, "cleanup-run");
const assertCleared = reason => {
  assert.equal(ui.state.livePanes.length, 0, reason);
  assert.equal($("live-grid").children.length, 0, reason);
};
await $("btn-back").emit("click"); await settle(); assertCleared("back to list clears all panes");
await showLive(); ui.selectSession("cleanup-done", { direct: true }); await settle(); ui.state.userBackedOut = true;
const deleteButton = new Element(); deleteButton.tagName = "BUTTON";
Object.assign(deleteButton.dataset, { action: "delete-session", id: "cleanup-done", compact: "1" }); deleteButton.classList.add("confirming");
listeners.click({ target: deleteButton, stopPropagation() {} }); await settle(); assertCleared("deleting the selected session clears its siblings' panes");
await showLive(); fixture.setSessionNotFound("cleanup-run"); ui.state.selectedId = "cleanup-run"; ui.state.userBackedOut = true;
await ui.pollDetail(true); assertCleared("404 clears all panes"); fixture.setSessionNotFound("cleanup-run", false);
await showLive();
const completedRows = lifecycleRows.map(row => ({ ...row, status: "completed" }));
fixture.setRows(completedRows); ui.state.snapshot.sessions = completedRows; ui.state.userBackedOut = true;
await ui.executeClearHistory(new Element(), "清理已完成"); await settle(); assertCleared("clearing history drops stale running panes");
await showLive();
const autoMaster = { ...master, sessionId: "auto-master", masterSessionId: "auto-master" };
const autoRows = [autoMaster, { ...child("auto-child", "completed"), masterSessionId: autoMaster.sessionId }];
fixture.setRows(autoRows); ui.state.snapshot.sessions = autoRows; ui.state.selectedId = null; ui.state.detailSession = null;
ui.render(); assertCleared("automatic workspace selection clears old panes");
assert(autoRows.some(row => row.sessionId === ui.state.selectedId));
console.log("PASS v7 review live: stable head/input/selection, confirmation/reply/resolve actions, reorder scroll retention, settings/new background polling and all five pane cleanup paths");

await ui.loadSettingsData(); ui.state.canvas = "settings"; ui.renderSettingsProviders();
const table = $("settings-cli-table"), rowFor = id => table.querySelector(`.cli-provider[data-provider-key="cli-${id}"]`);
const probe = (auth, { checking = false, task = null, latest = {} } = {}) => {
  ui.state.cliAuth.codex = auth; ui.state.cliLatest.codex = latest; ui.state.cliTasks = task ? [{ provider: "codex", ...task }] : [];
  checking ? ui.state.cliChecking.add("codex") : ui.state.cliChecking.delete("codex"); ui.renderCliOverview(); return rowFor("codex");
};
for (const [auth, options, label, action] of [
  [{ status: "ok", version: "1.0", installSource: "npm" }, { latest: { source: "npm", version: "1.1" } }, "已授权", "update"],
  [{ status: "unauthenticated", version: "1.0" }, {}, "未登录", ""],
  [{ status: "missing" }, { latest: { version: "0.2.2-rc.5" } }, "未安装", "install"],
  [{ status: "version-unmet", version: "1.0", requirements: [{ label: "CLI ≥1.1", ok: false }] }, {}, "CLI 版本过低", "update"],
  [{ status: "version-unmet", nodeVersion: "20.0", requirements: [{ label: "Node ≥22.13", ok: false }] }, {}, "Node 版本过低", "dependency"],
  [{ status: "warn" }, {}, "暂未确认", ""], [{ status: "unknown" }, {}, "尚未检测", ""],
  [{ status: "ok", version: "1.0" }, { checking: true }, "检测中…", ""],
  [{ status: "ok", version: "1.0" }, { task: { action: "install", state: "running" } }, "安装中…", "task"],
  [{ status: "ok", version: "1.0" }, { task: { action: "update", state: "running" } }, "更新中…", "task"],
  [{ status: "ok", version: "1.0" }, { task: { action: "update", state: "checking" } }, "重新检测中…", "task"],
]) {
  const row = probe(auth, options), button = row.querySelector(".cli-main-action");
  assert.equal(row.querySelector(".cli-state").textContent, label); assert.equal(button?.dataset.cliAction || "", action);
  assert.equal(Boolean(row.querySelector(".cli-switch").disabled), Boolean(options.task));
  if (button) assert(!/v\d/.test(button.textContent));
  if (options.checking || options.task) assert(row.querySelector(".cli-version").textContent.includes("v1.0"));
}
assert(probe({ status: "ok", version: "1.0" }, { latest: { canUpdate: true } }).querySelector(".cli-version").textContent.includes("可更新"));
assert.equal(rowFor("codex").querySelector(".cli-main-action").textContent, "更新");
assert(probe({ status: "ok", version: "1.0" }, { latest: { version: "1.0" } }).textContent.includes("已是最新"));
assert(probe({ status: "ok", version: "1.0" }).textContent.includes("最新版未确认"));
for(const status of ["ok","unauthenticated"]) assert(!probe({status},{latest:{version:"1.0"}}).textContent.includes("已是最新"));
assert(probe({status:"version-unmet",requirements:[{label:"Node ≥22.13",ok:false}]}).textContent.includes("未检测到 Node"));
ui.state.settings.providers.codex.enabled = true; fixture.setEnableProbeStatus("missing"); probe({ status: "missing" });
const click = async button => { await $("detail-settings").listeners.click({ target: button }); await settle(); };
ui.state.cliPanel=null; ui.state.settingsDetail="";
const closing=$("detail-settings").listeners.click({target:rowFor("codex").querySelector(".cli-switch")});
assert(!ui.state.cliChecking.has("codex")); assert(!rowFor("codex").textContent.includes("检测中")); await closing; await settle();
assert.equal(ui.state.settings.providers.codex.enabled,false); assert(!ui.state.cliDialogOpen); assert(!rowFor("codex").classList.contains("focused"));
probe({ status: "missing" }); assert(!rowFor("codex").querySelector(".cli-switch").disabled);
const beforeEnable = requests.length; await click(rowFor("codex").querySelector(".cli-switch"));
assert(requests.slice(beforeEnable).some(req => req.path === "/api/providers/enable" && JSON.parse(req.body).enabled));
assert.equal(ui.state.cliPanel.mode, "install"); assert.equal(ui.state.cliPanel.enableAfter, true); assert(ui.state.cliDialogOpen);
ui.state.cliDialogOpen = false; await click(rowFor("codex").querySelector(".cli-caption")); assert.equal(ui.state.settingsDetail, "codex");
ui.state.settingsDetail = ""; await click(rowFor("codex").querySelector("summary")); assert.equal(ui.state.settingsDetail, "");
assert.equal(rowFor("codex").querySelector('button[data-cli-action="detail"]').tagName, "BUTTON");
assert.equal($("settings-custom-list").querySelector(".cli-custom-card").children.length, 5);
assert.match(css, /@media\(max-width:899px\)[\s\S]*?\.cli-row > \.cli-status \{ grid-column:2; grid-row:2/);
ui.state.settingsDetail=""; ui.state.cliDialogOpen=false; fixture.setEnableProbeStatus("ok");
await click(rowFor("codex").querySelector(".cli-switch"));
assert(ui.state.settings.providers.codex.enabled && !rowFor("codex").classList.contains("focused"));
fixture.setEnableFailure("fixture network disconnected"); await click(rowFor("codex").querySelector(".cli-switch"));
assert($("desktop-feedback").textContent.includes("fixture network disconnected")); assert(!$("desktop-feedback").classList.contains("hidden"));
fixture.setEnableFailure("");
await click($("settings-custom-list").querySelector(".cli-name"));
assert.equal(ui.state.settingsDetail,$("settings-custom-providers-body").querySelector(".custom-provider-card").dataset.zone);
assert(!/^button,a\):focus-visible/m.test(css)); assert(!/@media[^{}]+\{\s*\}/.test(css)); assert(!css.includes(".cli-row.off"));
const lightRoot=css.slice(0,css.indexOf("@media"));
for(const [name,value] of Object.entries({"board-split-bg":"#f3f6fa","board-pane-bg":"#ffffff","board-pane-border":"#dbe3ef","board-pane-head":"#fafbff","board-pane-divider":"#e8ecf3"})) assert(lightRoot.includes(`--${name}: ${value}`));
for(const value of ["--board-split-bg: #13171e","--board-pane-bg: #1a1c20","--board-pane-border: #364052","--board-pane-head: #20252f","--board-pane-divider: #323b4a"]) assert(css.includes(value));
console.log("PASS v7 settings: all nine status classes and task phases, correct primary actions/versions, busy-only switch lock, close missing enabled CLI, recheck→install+enable, row/name details and 3-column API cards");

// Exercise startup guards and the actual regression accounting with fake child streams.
const smokeSource = readFileSync(new URL("./desktop-ui-smoke.mjs", import.meta.url), "utf8");
const demoSource = readFileSync(new URL("./fixtures/ui-redesign-demo.mjs", import.meta.url), "utf8");
const runnerSource = readFileSync(new URL("./run-regressions.mjs", import.meta.url), "utf8");
const guard = smokeSource.slice(smokeSource.indexOf("if ((process.env.CODEX_SANDBOX"), smokeSource.indexOf("const fixtureRoot"));
const outcomes = [];
for (const env of [{ CODEX_SANDBOX: "seatbelt" }, { AGENT_BRIDGE_ROLE: "worker" }]) {
  let code = 0, output = "";
  assert.throws(() => vm.runInNewContext(guard, { process: { env, exit(value) { code = value; throw new Error("guard-exit"); } }, console: { log(value) { output += value + "\n"; } } }), /guard-exit/);
  assert.equal(code, 2); assert.equal(output, "blocked: sandboxed\n"); outcomes.push({ code, output });
}
const loop = smokeSource.slice(smokeSource.indexOf("  for (let i = 0; i < 200"), smokeSource.indexOf("  assert(existsSync(activePort)"));
const signalOutput = await vm.runInNewContext(`(async()=>{try{${loop}}catch(error){return error.message;}})()`, { existsSync: () => false, activePort: "unused", chrome: { exitCode: null, signalCode: "SIGABRT" }, sleep() { throw new Error("must not wait"); } });
assert.equal(signalOutput, "blocked: chrome aborted (SIGABRT)"); outcomes.push({ code: 2, output: signalOutput + "\n" });
for (const outcome of [...outcomes, { code: 0, output: "blocked: synthetic\n" }, {code:1,output:"blocked: error must fail\n"}]) {
  let summary;
  const context = { process: { execPath: "node", argv: ["node", "fixture-runner", "smoke", "desktop-ui-smoke.mjs"], env: {} },
    console: { log() {} }, URL, fileURLToPath: () => "/fixture/tests", join,
    mkdtempSync: () => "/fixture/regressions", mkdirSync() {}, readdirSync: () => ["desktop-ui-smoke.mjs"], tmpdir: () => "/fixture", installFakeClis() {},
    writeFileSync(path, value) { if (path.endsWith("results.json")) summary = JSON.parse(value); },
    spawn() { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); queueMicrotask(() => { child.stdout.emit("data", outcome.output); child.emit("exit", outcome.code); }); return child; } };
  const body = runnerSource.replace(/^#!.*\n/, "").replace(/^import .*;\n/gm, "").replaceAll("import.meta.url", '"file:///fixture/tests/run-regressions.mjs"');
  await vm.runInNewContext(`(async()=>{${body}})()`, context);
  assert.deepEqual([summary.blocked, summary.passed, summary.failed], outcome.code===1?[0,0,1]:[1,0,0]);
}
for (const text of [smokeSource, demoSource]) { assert(text.includes('"--use-mock-keychain", "--password-store=basic"')); assert(text.includes("chrome.signalCode !== null")); }
assert(demoSource.includes("HOME: chromeHome"));
console.log("PASS v7 smoke: CODEX_SANDBOX / AGENT_BRIDGE_ROLE guard, immediate simulated SIGABRT, fixed keychain flags/real Chrome HOME; each outcome reports blocked 1 / passed 0 / failed 0 without launching a browser");

// Reuse the browser smoke's seed code, stopping before Chrome setup. The real
// monitor must retain both running sessions after its dead-worker grace period.
const store = await import("../core/store.mjs");
const { buildSessionsList, buildSingleDetail } = await import("../monitor/server.mjs");
const fixtureProcesses = [];
const seedDeclarations = smokeSource.slice(smokeSource.indexOf("const masterId ="), smokeSource.indexOf("const fixtureWorkers ="));
const seedBody = smokeSource.slice(smokeSource.indexOf("  mkdirSync(process.env.CLEF_FIXTURE_DIR"), smokeSource.indexOf("  const chromePath ="))
  .replaceAll("import.meta.url", JSON.stringify(new URL("./desktop-ui-smoke.mjs", import.meta.url).href));
await vm.runInNewContext(`(async()=>{${seedDeclarations}
  const fixtureWorkers = [];
  try {
    ${seedBody}
    await verifySeeds(seeds, masterId);
  } finally {
    for (const worker of fixtureWorkers) worker.kill("SIGTERM");
  }
})()`, {
  fixtureRoot: home, store, process, URL, fileURLToPath, join, mkdirSync, writeFileSync, once,
  spawn(command, args, options) {
    assert.equal(command, process.execPath); assert.equal(args[0], "-e");
    const childProcess = spawn(command, args, options); fixtureProcesses.push(childProcess); return childProcess;
  },
  async verifySeeds(seeds, masterId) {
    const runningSeeds = seeds.filter(seed => seed.status === "running");
    assert.equal(runningSeeds.length, 2);
    for (const seed of runningSeeds) {
      const live = store.readLiveState(seed.sessionId);
      assert.notEqual(live.pid, process.pid); assert(store.isWorkerAlive(live.pid, seed.sessionId));
      store.atomicWriteJson(store.livePath(seed.sessionId), { ...live, updatedAtMs: Date.now() - 10000 });
    }
    const snapshot = buildSessionsList({ source: "bridge" });
    for (const seed of runningSeeds) assert.equal(snapshot.sessions.find(row => row.sessionId === seed.sessionId).status, "running");
    const records = await Promise.all(snapshot.sessions.filter(row => row.masterSessionId === masterId).map(async row => (await buildSingleDetail(row.sessionId)).session));
    assert.equal(records.filter(row => row.sessionId !== masterId && ["running", "starting", "interrupting", "waiting_input"].includes(row.status)).length, 5);
    fixture.setRows(records);
    Object.assign(ui.state, { snapshot: { ...snapshot, sessions: records }, selectedId: masterId, canvas: "detail", viewMode: "hub", hubDetails: {} });
    ui.renderHubBoard(records.find(row => row.sessionId === masterId));
    assert.equal($("hub-board").querySelectorAll(".vr-node.running").length, 2);
    const flow = $("hub-board").querySelector(".vr-canvas"); flow.clientWidth = flow.querySelector(".vr-viewport").clientWidth = 1000;
    ui.drawHubFlows(); ui.setHubZoom(1.5);
    assert.equal((flow.querySelector(".vr-svg").innerHTML.match(/class="vr-current-anchor"/g) || []).length, 2);
    assert.equal(flow.querySelector(".vr-stage").style.transform, "scale(1.5)");
  },
});
await Promise.all(fixtureProcesses.map(childProcess => childProcess.exitCode === null && childProcess.signalCode === null ? once(childProcess, "exit") : Promise.resolve()));
assert.equal(fixtureProcesses.length, 2); assert(fixtureProcesses.every(childProcess => childProcess.signalCode === "SIGTERM"));
console.log("PASS v7 smoke seeds: live fixture PIDs/session identities survive the real monitor's grace period; 5 live sessions, 2 running cards/current anchors and zoom; fixture processes cleaned up without a browser");

const originalArgv=process.argv;
try { process.argv=[process.execPath,"/fixture/importer.mjs","--capture"]; await import("./fixtures/ui-redesign-demo.mjs"); }
finally { process.argv=originalArgv; }
console.log("PASS v7 review fixtures: a failing blocked-prefix test is failed, and importing the demo with --capture does not exit");
