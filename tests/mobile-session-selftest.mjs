#!/usr/bin/env node
/** Real mobile shell, local fixture responses and replayed EventSource messages. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startPipeChrome } from "./fixtures/chrome-pipe.mjs";

const out = mkdtempSync(join(tmpdir(), "clef-mobile-session-"));
const page = join(out, "replay.html"), monitor = new URL("../monitor/", import.meta.url);
const shell = readFileSync(new URL("mobile/index.html", monitor), "utf8");
writeFileSync(page, shell.replaceAll("/m/shared/", monitor.href).replaceAll("/m/", monitor.href + "mobile/"));
const now = new Date(2026, 11, 12, 15, 42, 37).getTime();
const sessionId = "a7f3c920-7c8b-4f10-b2ad-9369d7e52c18";
const turnId = "round-1";
const base = { sessionId, title: "整理发布前检查", provider: "codex", masterCallerLabel: "Claude Code",
  masterSessionId: "master", runId: "task-1", cwd: "/Users/Lin/Projects/Clef", project: "Clef", status: "running", model: "GPT-6.2-Sol",
  effort: "max", permissionMode: "full-access", activeTurnId: turnId, turnStartedAtMs: now - 4000, updatedAtMs: now,
  contextUsage: { used: 53760, limit: 256000 }, capabilities: { steering: "inject", contextUsage: true }, pendingApprovals: [] };
const task = { runId: base.runId, masterSessionId: "master", sessionIds: [sessionId], status: "running" };
const plan = n => ["核对发布条件", "验证会话交互", "更新发布清单"].map((text, i) =>
  ({ text, status: i < n ? "completed" : i === n ? "in_progress" : "pending" }));
const thought = { id: "reason", kind: "reasoning", status: "running", startedAtMs: now - 4000, detail: "先核对版本号和发布工作区。\n接着跑会话回归" };
const turn = { turnId, startedAtMs: now - 35000, status: "running", userMessage: "整理发布前检查。核对版本与会话回归，再把核对结果补到发布清单里。",
  plan: plan(0), usage: { total: 8240 }, steps: [thought] };
const first = { ...base, currentStep: thought, turns: [turn] };

function replay(session, task, timestamp) {
  window.clock = timestamp;
  Date.now = () => window.clock;
  window.calls = [];
  const models = ["跟随 CLI 默认", "GPT-6.1-Sol", "GPT-6.2-Sol", "GPT-6.2-Astra", "GPT-6-Astra"].map((label, index) =>
    ({ id: index ? label : "", label, efforts: ["low", "medium", "high", "xhigh", "ultra", "max"] }));
  const mock = {
    me: { ok: true, computerName: "工作室 MacBook Pro", device: { id: "phone", readOnly: false }, entry: { kind: "lan" } },
    session: { session }, providers: { providers: [{ id: "codex", label: "Codex" }, { id: "claude", label: "Claude Code" }, { id: "antigravity", label: "Antigravity" }] },
    models: { catalog: { codex: { models } } },
  };
  const fetchResource = window.fetch;
  window.fetch = async (url, options = {}) => {
    if (url.startsWith("data:")) return fetchResource(url);
    const path = url.split("?")[0].replace("/m/api/", "");
    if (options.method !== "POST") return Response.json(mock[path]);
    if (path === "attachments") {
      const name = new URLSearchParams(url.split("?")[1]).get("name");
      calls.push({ path, size: options.body.size, name });
      return Response.json({ id: "photo-" + calls.length, path: "/project/" + name, name, kind: "image", mimeType: "image/png" });
    }
    const body = JSON.parse(options.body);
    calls.push({ path, ...body });
    if (path.startsWith("run/")) return Response.json({ ok: true, run: { ...task, status: path === "run/complete" ? "done" : "running" } });
    return Response.json({ ok: true, clientMessageId: body.clientMessageId });
  };
  window.EventSource = class extends EventTarget {
    constructor(url) { super(); window.source = this; this.url = url; }
    close() { this.closed = true; }
  };
  window.emit = (type, data) => source.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  window.click = selector => document.querySelector(selector).click();
  window.inputText = text => {
    const textarea = document.querySelector(".ms-editor textarea");
    textarea.value = text;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  };
  window.photo = (selector, name) => {
    const file = document.querySelector(selector), transfer = new DataTransfer();
    const canvas = document.createElement("canvas");
    canvas.width = 120; canvas.height = 96;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = selector === "[capture]" ? "silver" : "ghostwhite";
    ctx.fillRect(0, 0, 120, 96);
    ctx.fillStyle = "royalblue";
    ctx.fillRect(65, 65, 45, 15);
    ctx.fillStyle = "black";
    ctx.fillText("Clef", 10, 20);
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), c => c.charCodeAt(0));
    transfer.items.add(new File([bytes], name, { type: "image/png" }));
    file.files = transfer.files;
    file.dispatchEvent(new Event("change", { bubbles: true }));
  };
}

console.log("Screenshots", out);
const browser = await startPipeChrome();
try {
  const { evaluate, cdp, waitFor } = browser;
  const click = selector => evaluate(`click(${JSON.stringify(selector)})`);
  const action = name => click(`[data-ms="${name}"]`);
  const text = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).innerText`);
  const calls = () => evaluate("calls");
  const publish = (patch, t, reset = false) => {
    const data = { sessionId, reset, patch, turns: t ? [t] : [], turnOrder: [turnId] };
    return evaluate(`emit('projection', ${JSON.stringify(data)})`);
  };
  const shot = async name => {
    await evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))");
    const issues = await evaluate(`[...document.querySelectorAll(".ms-log, .ms-session, .ms-head, footer, .ms-panel, button")].filter(el => {
      if (!el.clientWidth) return false;
      const rect = el.getBoundingClientRect();
      return el.scrollWidth > el.clientWidth + 2 || rect.right > 391 || rect.left < -1 ||
        (el.tagName === "BUTTON" && (rect.width < 44 || rect.height < 44));
    }).map(el => [el.className, el.innerText.slice(0, 20)])`);
    const { data } = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    writeFileSync(join(out, name + ".png"), Buffer.from(data, "base64"));
    assert.deepEqual(issues, [], name + " bounds: " + JSON.stringify(issues));
    assert(await evaluate('document.querySelector(".ms-log").getBoundingClientRect().bottom <= document.querySelector("footer").getBoundingClientRect().top + 1'));
  };
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${replay})(${JSON.stringify(first)}, ${JSON.stringify(task)}, ${now})` });
  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp("Page.navigate", { url: pathToFileURL(page).href + "#/session/" + sessionId });
  await waitFor("window.source && document.querySelector('.ms-thought')");
  assert(await evaluate(`source.url.includes("sessionIds=${sessionId}")`));
  await evaluate(`document.documentElement.style.setProperty("--safe-top", "54px");
    document.documentElement.style.setProperty("--safe-bottom", "30px");
    emit("list", {snapshot:{runs:[${JSON.stringify(task)}],sessions:[${JSON.stringify(base)}]}})`);
  await shot("chat-01-thinking");
  assert.match(await text(".ms-now"), /00:04/);
  await action("details");
  assert.match(await text(".ms-panel"), /7c8b-4f10/);
  await shot("chat-02-details");
  const close = () => click(".sheet-header .icon-button");
  await close();
  const reason = { ...thought, status: "completed", durationMs: 8000, detail: thought.detail + "，确认发送和排队行为。" };
  const cmd = { id: "cmd", kind: "commandExecution", detail: "node tests/composer-menus-selftest.mjs", status: "running", startedAtMs: now - 3000,
    liveOutput: ["1","2","3","4","5","6","7","✓ 模型与权限选择","✓ 附件与键盘导航","✓ 发送、插话与排队","› 正在核对停止状态"].join("\n") };
  await publish({ currentStep: cmd, turnStartedAtMs: now - 13000 }, { ...turn, steps: [reason, cmd], plan: plan(1) });
  assert.equal(await evaluate("document.querySelectorAll('.ms-tail > div').length"), 4);
  await shot("chat-03-command");
  await click(".ms-command summary");
  cmd.liveOutput += "\n通过";
  await publish({ currentStep: cmd }, { ...turn, steps: [reason, cmd] });
  assert.match(await text(".ms-command details[open] pre"), /通过/);
  const questionInfo = { question: "把签名检查设为发布阻塞项吗？", impact: "我可以在清单里把签名检查标为发布前必须通过。", options: ["设为阻塞项", "仅记录"] };
  const waiting = { ...turn, steps: [], plan: plan(2), status: "waiting_input", notices: [{ kind: "warning", message: "工作室 MacBook Pro 缺少签名证书。" }] };
  await publish({ currentStep: null, status: "waiting_input", questionInfo, turnStartedAtMs: now - 24000, completedAtMs: now - 2000 }, waiting);
  await shot("chat-04-question");
  await action("answer");
  const answer = (await calls()).at(-1);
  assert.equal(answer.path, "reply");
  assert.equal(answer.questionTurnId, turnId);
  assert.equal(answer.prompt, questionInfo.options[0]);
  console.log("PASS planning, clocks, live output, notices and question");
  const edit = { id: "edit", kind: "fileChange", status: "running", startedAtMs: now - 5000,
    changes: [{ path: "docs/release-checklist.md", added: 18, removed: 3 }, { path: "README.zh-CN.md", added: 4, removed: 1 }] };
  const steps = [reason, { id: "git", kind: "commandExecution", detail: "git status --short", status: "completed", durationMs: 1000 },
    { ...cmd, status: "completed", durationMs: 12000, outputPreview: "✓ 停止状态\n4 项通过 · 退出码 0" }];
  const editing = { ...turn, steps: [...steps, edit], plan: plan(2) };
  const updated = { ...base, currentStep: edit, turnStartedAtMs: now - 35000, userDecision: { questionTurnId: turnId, text: "签名检查设为阻塞项", atMs: now } };
  await publish(updated, editing, true);
  await shot("chat-05-editing");
  await click(".ms-past summary");
  edit.changes[0].added = 22;
  edit.changes[1].added = 6;
  await evaluate("clock += 2000");
  await publish({ currentStep: edit }, editing);
  assert.match(await text(".ms-past[open]"), /退出码 0/);
  assert.match(await text(".ms-file"), /\+22/);
  await shot("chat-06-steps-expanded");
  await click(".ms-past summary");
  const reply = "会话回归已通过，发布前检查清单已更新。\n发布前请先安装签名证书，再运行签名检查。\n已把签名检查列为发布阻塞项。";
  const writing = { ...base, turnStartedAtMs: now - 50000, currentStep: { kind: "agentMessage", startedAtMs: now - 3000 }, liveStream: { text: reply.slice(0, 29) } };
  const written = { ...turn, steps, plan: plan(3) };
  await publish(writing, written, true);
  await shot("chat-07-streaming");
  await publish({ liveStream: { text: reply } });
  assert.equal(await text(".ms-reply"), reply);
  assert.equal(await evaluate("document.querySelectorAll('.ms-reply').length"), 1);

  const approval = { approvalId: "read", tool: "读取训练同步日志", status: "pending", ts: now - 7000,
    input: { file_path: "logs/training-sync.log" }, reason: "核对同一条训练记录是否在重试时被重复写入。" };
  const claude = { ...base, title: "排查训练记录重复同步", project: "goRun", provider: "claude", model: "Sonnet", effort: "high", permissionMode: "ask",
    masterCallerLabel: "", turnStartedAtMs: now - 47000, pendingApprovals: [approval] };
  const logs = { ...turn, plan: [], userMessage: "排查训练记录重复同步，找出同一条训练记录被重复写入的原因。", steps: [],
    latestMessage: "我会先检查同一条记录的重试时间和同步 ID。", approvals: [approval] };
  await publish(claude, logs, true);
  await shot("chat-08-approval");
  assert.equal(await evaluate("document.querySelectorAll('[data-ms=approve]').length"), 4);
  await evaluate("ClefMobile.me.device.readOnly = true");
  await publish({}, logs);
  await shot("chat-09-read-only");
  await action("approve");
  assert.equal((await calls()).length, 1);
  assert(!await evaluate("document.querySelector('.ms-editor, .ms-options button:enabled')"));
  await evaluate("ClefMobile.me.device.readOnly = false");
  await publish({}, logs);
  await action("approve");
  const approved = (await calls()).at(-1);
  assert.deepEqual([approved.path, approved.type, approved.approvalId, approved.decision], ["sessions/command", "approve", "read", "once"]);
  const read = { kind: "toolCall", id: "log", toolInput: approval.input, status: "running", label: "正在读取日志", startedAtMs: now - 1000 };
  await publish({ pendingApprovals: [], currentStep: read }, { ...logs, steps: [read], approvals: [{ ...approval, status: "resolved", decision: "once" }] });
  await shot("chat-10-approved");
  assert.match(await text(".ms-receipt"), /已批准/);
  const native = { ...approval, interaction: { kind: "question", message: "选择范围", questions: [{ id: "range", question: "范围", options: [{ label: "本周" }] }] } };
  await publish({ pendingApprovals: [native], status: "waiting_input", questionInfo: { nativeInteraction: true } });
  await evaluate("document.querySelector('.ms-request select').value = '本周'");
  await action("submit");
  assert.deepEqual((await calls()).at(-1).answers, { range: { answers: ["本周"] } });
  console.log("PASS projection deltas, step disclosure, streaming, approvals, read-only and native answers");

  await publish(updated, editing, true);
  await evaluate("inputText('附上窄屏审批卡的实拍和截图。'); photo('[capture]', '审批卡实拍.png')");
  await waitFor("document.querySelectorAll('.ms-photos img').length === 1");
  await evaluate("photo('[multiple]', '窄屏审批卡.png')");
  await waitFor("document.querySelectorAll('.ms-photos img').length === 2");
  await shot("chat-11-attachments");
  await action("send");
  await shot("chat-12-send-options");
  await action("queue");
  await waitFor("calls.at(-1).queue && !document.querySelector('.ms-photos img')");
  assert.equal((await calls()).at(-1).attachments.length, 2);
  assert((await calls()).filter(c => c.path === "attachments").every(c => c.size > 0));
  await action("settings");
  await shot("chat-13-settings");
  const back = () => click(".sheet-header [data-ms=settings]");
  for (const [name, file] of [["provider", "14-provider"], ["model", "15-model"], ["effort", "16-effort"], ["permissionMode", "17-permission"]]) {
    await action(name);
    await shot("chat-" + file);
    if (name === "provider") {
      assert(!await evaluate("document.querySelector('.ms-choice:enabled')"));
      await back();
    } else {
      const value = ({ model: "GPT-6.2-Astra", effort: "high", permissionMode: "auto-review" })[name];
      await click(`[data-value="${value}"]`);
    }
  }
  await action("fast");
  await action("toggle-fast");
  await shot("chat-18-fast");
  await back();
  await click(".ms-panel [data-ms=usage]");
  assert.match(await text(".ms-panel"), /53,760/);
  await shot("chat-19-context");
  await close();
  assert.match(await text(".ms-meta"), /GPT-6.2-Sol/);
  await action("quick");
  await action("inject");
  const injected = (await calls()).at(-1);
  assert.deepEqual([injected.prompt, injected.model, injected.effort, injected.permissionMode, injected.fast, injected.immediate, injected.queue],
    ["继续", "GPT-6.2-Astra", "high", "auto-review", true, false, undefined]);
  await action("menu");
  await shot("chat-20-menu");
  await action("stop");
  assert.equal((await calls()).at(-1).type, "stop");
  await publish({ status: "interrupting" });
  await shot("chat-21-stopping");
  await publish({ status: "interrupted" });
  assert.match(await text(".ms-action"), /继续/);
  console.log("PASS photo upload, queue, next-turn options, steering and stop");

  await publish(updated, { ...editing, steps: [] }, true);
  await evaluate("window.dispatchEvent(new Event('offline')); photo('[multiple]', '确认.png')");
  await waitFor("document.querySelector('.ms-photos img')");
  for (const prompt of ["附上窄屏审批卡的实拍和截图。", "签名证书留给我处理。"]) {
    await evaluate(`inputText(${JSON.stringify(prompt)})`);
    await action("send");
  }
  const local = await evaluate("JSON.parse(localStorage.getItem('clef.mobile.outbox.phone'))");
  assert.equal(local.length, 2);
  assert(local[0].body.attachments[0].preview.startsWith("data:image/png"));
  await shot("chat-22-offline");
  assert.match(await text(".ms-notice"), /与电脑连接已断开/);
  await evaluate("window.dispatchEvent(new Event('online'))");
  assert.equal(await evaluate("ClefMobile.connection"), "reconnecting");
  await shot("chat-23-reconnecting");
  assert.match(await text(".ms-notice"), /恢复后将按顺序发送 2 条消息/);
  await evaluate("source.onopen()");
  await waitFor("!localStorage.getItem('clef.mobile.outbox.phone')");
  const sent = (await calls()).slice(-2);
  assert.deepEqual(sent.map(c => c.clientMessageId), local.map(m => m.body.clientMessageId));
  assert(sent.every(c => c.queue));
  const queuedMessages = sent.map((message, i) => ({ id: message.clientMessageId, prompt: message.prompt, attachments: message.attachments, queued: true, createdAtMs: now + i * 1000 }));
  await publish({ ...writing, queuedMessages, liveStream: { text: reply.slice(0, -6) } }, written, true);
  await shot("chat-24-reconnected-queue");
  assert.match(await text(".ms-notice"), /按顺序发送 2 条消息/);
  await action("queue-edit");
  await action("save");
  assert.equal((await calls()).at(-1).type, "queue-edit");
  await action("queue-remove");
  assert.equal((await calls()).at(-1).targetId, queuedMessages[0].id);
  await action("queue-send-now");
  assert.equal((await calls()).at(-1).type, "queue-send-now");
  console.log("PASS offline persistence, ordered reconnect, stable message IDs and queue actions");
  const result = { ...turn, status: "completed", steps: [], plan: [], finalMessage: reply, durationMs: 66000, completedAtMs: now + 30000,
    changes: { fileCount: 2, files: edit.changes, added: 28, removed: 4 } };
  await publish({ ...base, status: "completed", lastDurationMs: 66000 }, result, true);
  await shot("chat-25-result");
  assert.equal(await evaluate("document.querySelectorAll('.ms-cursor').length"), 0);
  await action("complete");
  await waitFor('document.querySelector(".ms-badge").textContent.includes("已完成")');
  assert.equal((await calls()).at(-1).path, "run/complete");
  await action("menu");
  await shot("chat-26-completed-menu");
  await action("reopen");
  await waitFor('document.querySelector(".ms-badge").textContent.includes("进行中")');
  assert.equal((await calls()).at(-1).path, "run/reopen");
  await action("menu");
  await action("archive");
  assert.equal((await calls()).at(-1).value, true);
  await publish({ archived: true });
  await shot("chat-27-archived");
  await action("archive");
  assert.equal((await calls()).at(-1).value, false);
  await action("menu");
  await action("pin");
  assert.equal((await calls()).at(-1).type, "session-pin");
  await action("menu");
  await action("rename");
  await action("save");
  assert.equal((await calls()).at(-1).type, "session-rename");
  console.log("PASS result, run completion/reopen, archiving and session menu");

  const master = { ...base, title: "复核窄屏审批卡", sessionRole: "master", masterSessionId: sessionId, masterCallerLabel: "手机发起",
    status: "starting", runId: "", contextUsage: null, turnStartedAtMs: now + 1000 };
  const prompt = { ...turn, status: "starting", steps: [], plan: [], userMessage: "复核窄屏审批卡\n参考附图，检查 390 pt 下的审批说明。\n确认两个操作按钮均能完整显示。",
    attachments: [{ kind: "file", name: "窄屏审批卡.png", size: 24000 }] };
  await publish(master, prompt, true);
  await shot("home-21-new-starting");
  assert(await evaluate("document.querySelector('.ms-action button').disabled"));
  await publish({ status: "running", contextUsage: { used: 5200, limit: 256000 } },
    { ...prompt, status: "running", latestMessage: "我会对照附图检查窄屏布局，先确认说明和操作区的换行。" });
  await shot("home-22-new-session");
  const long = "进度\n".repeat(12) + "```js\nconst ok = true;\n```";
  await publish({ status: "failed", error: "测试中断" }, { ...result, status: "failed", finalMessage: long });
  assert(await evaluate("document.querySelector('.ms-long:not([open]) .code-block') !== null"));
  await click(".ms-long summary");
  assert.match(await text(".code-block"), /const ok/);
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await publish({ status: "running", currentStep: { ...read, progressMessage: "已读取 10 / 20 条记录" } }, { ...prompt, status: "running" });
  assert.match(await text(".ms-progress"), /10 \/ 20/);
  await shot("session-dark");
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS startup, shared code rendering, progress and dark mode");
} finally { browser.close(); }
// Chrome helpers may inherit the fixture's stderr pipe after the browser exits.
process.exit();
