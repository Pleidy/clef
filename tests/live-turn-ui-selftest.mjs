#!/usr/bin/env node
/** Replay session detail and projection events in the real monitor page, entirely over file:// and CDP. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startPipeChrome } from "./fixtures/chrome-pipe.mjs";

const out = mkdtempSync(join(tmpdir(), "clef-live-turn-ui-"));
const page = join(out, "replay.html"), monitor = new URL("../monitor/", import.meta.url);
const html = readFileSync(new URL("index.html", monitor), "utf8");
writeFileSync(page, html.replace(/(href|src)="\//g, `$1="${monitor.href}`));
const now = Date.now(), start = now - 778_000;
const command = { id: "cmd", kind: "commandExecution", status: "running", detail: "node check.js", startedAtMs: now - 5000,
  liveOutput: Array.from({ length: 24 }, (_, i) => `检查第 ${i + 1} 项 · 通过`).join("\n") };
const edit = { id: "edit", kind: "fileChange", status: "running", label: "正在修改文件…",
  changes: [{ path: "src/report.js", added: 3, removed: 1 }] };
const tool = { id: "tool", kind: "toolCall", label: "MCP · 核对记录", status: "running",
  toolInput: { limit: 20 }, progressMessage: "已读取 10 / 20 条记录" };
const turn = { turnId: "run", status: "running", userMessage: "更新检查报告，并核对结果。", startedAtMs: start + 1000,
  processStartedAtMs: start + 2000, steps: [edit, tool, command], notices: [
    { kind: "model_rerouted", fromModel: "model-a", toModel: "model-b", message: "原模型暂时不可用。" },
    { kind: "config_warning", message: "已忽略无效的配置项。" },
  ] };
const session = { sessionId: "replay", masterSessionId: "replay", sessionRole: "master", source: "bridge", provider: "codex",
  providerLabel: "Codex", title: "检查报告", cwd: "/project", project: "示例项目", status: "running", activeTurnId: turn.turnId,
  turnStartedAtMs: start, updatedAtMs: now, createdAtMs: start, totalTurns: 1, turns: [turn],
  currentStep: { kind: command.kind, id: command.id, detail: command.detail, startedAtMs: command.startedAtMs, status: "running" } };

function replay(detail, time) {
  window.clock = time;
  Date.now = () => window.clock;
  const catalog = { models: [""], efforts: [""], defaultModel: "", defaultEffort: "" };
  const provider = { id: "codex", label: "Codex", aliases: [], enabled: true, defaults: {}, capabilities: {}, catalog };
  const responses = {
    "/api/session": { session: detail, etag: "first" },
    "/api/sessions": { sessions: [{ ...detail, turns: undefined }], runningCount: 1, etag: "list" },
    "/api/providers": { ok: true, providers: [provider], protocols: [] },
    "/api/settings": { settings: { providers: { codex: { enabled: true } }, customProviders: [], onboarding: { completedAt: 1 } } },
    "/api/models": { ok: true, catalog: {} },
    "/api/editors": { ok: true, editors: [] },
    "/api/integrations": { targets: {} },
  };
  window.fetch = async path => Response.json(responses[new URL(path, location.href).pathname] || { ok: true });
  window.EventSource = class extends EventTarget {
    constructor() {
      super();
      window.source = this;
      queueMicrotask(() => this.onopen?.());
    }
    close() {}
  };
  window.findInTurn = selector => document.querySelector("#detail-stream " + selector);
  window.atBottom = el => el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
}

const browser = await startPipeChrome();
try {
  const { cdp, evaluate, waitFor } = browser;
  const publish = async () => {
    const { turns, ...patch } = session;
    const projection = { sessionId: session.sessionId, patch, turns, turnOrder: [turn.turnId], etag: crypto.randomUUID() };
    await evaluate(`source.dispatchEvent(new MessageEvent("projection", { data: ${JSON.stringify(JSON.stringify(projection))} }))`);
  };
  const texts = selector => evaluate(`[...document.querySelectorAll(${JSON.stringify("#detail-stream " + selector)})].map(el => el.textContent.trim())`);
  const click = selector => evaluate(`findInTurn(${JSON.stringify(selector)}).click()`);
  const viewport = (width, height) => cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  const shot = async (name, theme = "light") => {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    await evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))");
    assert(await evaluate("document.getElementById('detail-scroll').scrollWidth <= document.getElementById('detail-scroll').clientWidth"), name);
    const { data } = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    writeFileSync(join(out, name + ".png"), Buffer.from(data, "base64"));
  };
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${replay})(${JSON.stringify(session)}, ${now})` });
  await viewport(1280, 960);
  await cdp("Page.navigate", { url: pathToFileURL(page).href + "?sessionId=replay" });
  await waitFor("window.source && findInTurn('.flow-live-output')");
  assert.deepEqual(await texts(".turn-notice strong"), ["模型已由 model-a 改为 model-b", "配置警告"]);
  assert.deepEqual(await texts(".turn-notice.is-rerouted"), ["模型已由 model-a 改为 model-b 原模型暂时不可用。"]);
  assert.deepEqual(await texts(".flow-changes li"), ["src/report.js+3−1"]);
  assert.deepEqual(await texts(".flow-tool-progress"), [tool.progressMessage]);
  assert.deepEqual(await texts(".live-status-time"), ["5 秒"]);
  assert.deepEqual(await texts(".live-turn-time"), ["本轮已用 12 分 58 秒"]);
  await evaluate(`
    window.output = findInTurn(".flow-live-output");
    window.card = output.closest(".flow-action");
    window.fileRow = findInTurn(".flow-changes li");
    window.progress = findInTurn(".flow-tool-progress");
    window.timer = findInTurn(".live-status-time");
  `);
  assert(await evaluate("output.scrollTop > 0 && atBottom(output) && getComputedStyle(output).fontFamily.includes('monospace')"));
  await shot("live");
  await viewport(390, 960);
  await shot("narrow", "dark");
  await viewport(1280, 960);

  await evaluate(`
    window.mutations = [];
    window.observer = new MutationObserver(records => mutations.push(...records));
    observer.observe(findInTurn(".turn-active-steps"), { childList: true, subtree: true, characterData: true });
  `);
  command.liveOutput += "\n结果 <ok> & 已记录";
  await publish();
  assert(await evaluate("mutations.length === 1 && mutations[0].target === output.firstChild && atBottom(output)"));
  assert.equal(await evaluate("output.textContent"), command.liveOutput);
  await evaluate("observer.disconnect(); findInTurn('.flow-input-details').open = true");
  await click("[data-step-key=cmd] button");
  assert(await evaluate("output.classList.contains('is-expanded') && atBottom(output)"));
  await evaluate("output.scrollTop = 36");
  command.liveOutput += "\n正在汇总";
  edit.changes[0].added++;
  edit.changes.push({ path: "src/summary.js", added: 9, removed: 0 });
  tool.progressMessage = "已读取 18 / 20 条记录";
  await publish();
  assert(await evaluate(`
    output === findInTurn(".flow-live-output") && output.scrollTop === 36 && card === output.closest(".flow-action") &&
    output.classList.contains("is-expanded") && findInTurn(".flow-input-details").open && timer === findInTurn(".live-status-time") &&
    fileRow === findInTurn(".flow-changes li") && progress === findInTurn(".flow-tool-progress")
  `));
  assert.deepEqual(await texts(".flow-changes li"), ["src/report.js+4−1", "src/summary.js+9−0"]);
  assert.deepEqual(await texts(".flow-tool-progress"), [tool.progressMessage]);
  await evaluate("output.scrollTop = 0");
  command.liveOutput = command.liveOutput.replace("正在汇总", "汇总完毕");
  await publish();
  assert(await evaluate("output.scrollTop === 0 && output.textContent.endsWith('汇总完毕')"));
  await evaluate("output.scrollTop = output.scrollHeight; clock += 1000");
  await waitFor("timer.textContent === '6 秒' && findInTurn('.live-turn-time').textContent === '本轮已用 12 分 59 秒'");
  command.liveOutput += "\n已写入报告";
  await publish();
  assert(await evaluate("atBottom(output) && output.textContent.endsWith('已写入报告')"));
  command.status = "completed";
  command.outputPreview = "已完成 24 项检查。";
  await publish();
  assert(await evaluate("!findInTurn('.flow-live-output') && card.innerText.includes('已完成 24 项检查。')"));
  console.log("PASS command text-only changes, follow/pause/resume, preserved expansion, file counts, tool progress and both clocks");

  edit.status = tool.status = "completed";
  edit.detail = edit.changes.map(file => file.path).join("\n");
  const thought = { id: "reason", kind: "reasoning", status: "running", startedAtMs: now - 3000, detail: "" };
  turn.steps.push({ id: "prior", kind: "reasoning", status: "completed", durationMs: 12000, detail: "先核对检查项。" }, thought);
  session.currentStep = { kind: "thinking", status: "running", startedAtMs: now };
  await publish();
  assert.deepEqual(await texts(".live-thinking-time"), ["· 4 秒"]);
  assert(await evaluate(`!findInTurn('[data-thinking-id=reason] .thinking-detail') && !findInTurn('[data-thinking-id=reason] button') && !findInTurn('.live-status-main')`));
  thought.detail = "检查汇总结果。";
  await publish();
  await click("[data-thinking-id=reason] .thinking-toggle");
  await evaluate("window.summary = findInTurn('[data-thinking-id=reason] .thinking-detail')");
  thought.detail += " 再确认行数。";
  await publish();
  assert(await evaluate("summary === findInTurn('[data-thinking-id=reason] .thinking-detail') && summary.offsetHeight > 0"));
  assert.equal(await evaluate("summary.textContent"), thought.detail);
  await shot("thinking", "dark");
  console.log("PASS empty thinking label, current block clock, summary arrival and streaming with the same open detail node");

  thought.status = "completed";
  thought.durationMs = 4000;
  const first = "已核对报告。", second = "检查项目全部通过。";
  session.currentStep = { kind: "agentMessage", status: "running", startedAtMs: now - 1000 };
  session.liveStream = { text: first };
  await publish();
  assert.deepEqual(await texts(".live-status-main"), ["正在生成回复"]);
  assert.deepEqual(await texts(".live-status-time"), ["2 秒"]);
  assert.deepEqual(await texts(".live-stream-text"), [first]);
  turn.steps.push({ id: "reply1", kind: "agentMessage", status: "completed", detail: first });
  session.liveStream.text = "";
  await publish();
  assert.deepEqual(await texts(".flow-prose"), [first]);
  assert.deepEqual(await texts(".live-stream-text"), []);
  session.currentStep.startedAtMs = now;
  session.liveStream.text = second;
  await publish();
  assert.deepEqual(await texts(".live-status-time"), ["1 秒"]);
  assert.deepEqual(await texts(".flow-prose"), [first]);
  assert.deepEqual(await texts(".live-stream-text"), [second]);
  turn.notices.push({ kind: "warning", message: "检查耗时较长。" }, { kind: "deprecation", message: "旧格式即将停用。" },
    { kind: "guardian_warning", message: "请核对文件访问范围。" });
  await publish();
  assert.deepEqual(await texts(".is-warning strong"), ["配置警告", "警告", "弃用提醒", "安全警告"]);
  await shot("reply");
  turn.steps.push({ id: "reply2", kind: "agentMessage", status: "completed", detail: second });
  session.liveStream = null;
  session.currentStep = null;
  turn.status = session.status = "completed";
  turn.durationMs = 779_000;
  turn.finalMessage = second;
  await publish();
  assert.deepEqual(await texts(".turn-notice strong"), ["模型已由 model-a 改为 model-b", "配置警告", "警告", "弃用提醒", "安全警告"]);
  assert.deepEqual(await texts(".flow-prose"), [second]);
  assert.equal(await evaluate("!!findInTurn('.live-status-row')"), false);
  await click(".turn-duration-btn");
  await click(".flow-group-toggle");
  await click(".thinking-toggle");
  assert.deepEqual(await texts(".flow-prose"), [first, second]);
  assert.deepEqual(await texts(".flow-changes li"), ["src/report.js+4−1", "src/summary.js+9−0"]);
  assert.deepEqual(await texts(".flow-tool-progress"), [tool.progressMessage]);
  assert(await evaluate("findInTurn('.thinking-detail').innerText.includes('再确认行数。')"));
  await shot("history");
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS separate reply segments, new clock for same status, all notice types and completed history");
  console.log("Screenshots", out);
} finally {
  browser.close();
}
