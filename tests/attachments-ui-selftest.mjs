#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { startTestChrome } from "./fixtures/chrome.mjs";

assert.equal(process.env.CLEF_SMOKE_ISOLATED_HOME, "1", "run through tests/run-regressions.mjs");
const port = Number(process.env.AGENT_BRIDGE_PORT);
assert.notEqual(port, 43917);
const store = await import("../core/store.mjs");
const runtime = await import("../core/session-runtime.mjs");
store.writeSettings({ providers: { codex: { enabled: true }, claude: { enabled: false }, antigravity: { enabled: false } }, residentSessions: { enabled: false } });
const pdf = join(process.env.HOME, "验收说明.pdf"), notes = join(process.env.HOME, "说明.txt");
const folder = join(process.env.HOME, "资料目录");
mkdirSync(join(folder, "子目录"), { recursive: true });
writeFileSync(join(folder, "子目录", "目录内容.txt"), "目录内容");
writeFileSync(pdf, "%PDF-1.7");
writeFileSync(notes, "一段 UTF-8 文本");
const png = readFileSync(new URL("../monitor/favicon.png", import.meta.url), "base64");
const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
let browser, sessionId;
try {
  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__nativeActions = [];
    window.webkit = { messageHandlers: { agentBridge: { postMessage: async (message) => {
      window.__nativeActions.push(message);
      return message.action === "getWindowState" ? { foreground: true } : true;
    } } } };
    localStorage.setItem("clef.newSession.lastUsed", JSON.stringify({ noProject: true }));
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function(body) {
      this.upload.dispatchEvent(new ProgressEvent("progress", { lengthComputable: true, loaded: 3, total: 5 }));
      setTimeout(() => send.call(this, body), 250);
    };
  ` });
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const paste = (id, files, text = "") => evaluate(`(() => {
    const data = new DataTransfer();
    for (const name of ${JSON.stringify(files)}) data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png)}), c => c.charCodeAt())], name, { type: "image/png" }));
    if (${JSON.stringify(text)}) data.setData("text/plain", ${JSON.stringify(text)});
    document.getElementById(${JSON.stringify(id)}).dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);
  const setFiles = async (selector, files) => {
    const element = await cdp("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)})` });
    await cdp("DOM.setFileInputFiles", { objectId: element.result.objectId, files });
  };
  const key = (key) => evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`);

  await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/` });
  await waitFor("document.querySelector('#new-attachment-menu summary')");
  await click("#btn-new-session");
  await waitFor("!document.getElementById('detail-new-chat').classList.contains('hidden') && !document.getElementById('btn-start-session').disabled");
  await click("#new-attachment-menu summary");
  assert.equal(await evaluate("[...document.querySelectorAll('#new-attachment-menu button')].map(n => n.textContent).join('/')"), "选择文件…/选择文件夹…");
  assert.match(await evaluate("document.querySelector('#new-attachment-menu .attachment-menu-hint').textContent"), /也可以粘贴截图⌘V/);
  await cdp("Page.setInterceptFileChooserDialog", { enabled: true });
  await click('#new-attachment-menu [data-attachment-pick="file"]');
  await setFiles("#new-attachment-menu input[multiple]:not([webkitdirectory])", [pdf, notes]);
  await waitFor("document.querySelectorAll('#new-attachments .attachment-card').length === 2");
  await paste("new-prompt", ["新聊天截图.png"]);
  assert(await evaluate("document.querySelector('#new-attachments progress')?.value === 60 && document.querySelector('#btn-start-session').disabled"));
  await waitFor("!document.getElementById('btn-start-session').disabled");
  assert.match(await evaluate("document.getElementById('new-attachment-status').textContent"), /当前执行端将通过文件路径读取图片。/);

  await evaluate(`(() => {
    const input = document.getElementById("new-prompt");
    input.value = "查看上传的资料";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await click("#btn-start-session");
  await waitFor("document.querySelector('#detail-stream .attachment-image-grid img')?.naturalWidth > 0 && !document.getElementById('detail-composer').classList.contains('hidden')");
  sessionId = new URL(await evaluate("location.href")).searchParams.get("sessionId");
  const firstTurn = store.readSessionCommands(sessionId).turns[0];
  assert.deepEqual(firstTurn.attachments.map((item) => item.kind), ["file", "text", "image"]);
  assert(await evaluate("document.querySelector('#detail-stream .msg-user').firstElementChild.matches('.attachment-image-grid')"));
  const pdfPath = firstTurn.attachments[0].path;
  await click("#detail-stream .attachment-file-menu summary");
  await click('#detail-stream [data-attachment-action="openWithPreview"]');
  assert(await evaluate(`window.__nativeActions.some(a => a.action === "openWithPreview" && a.path === ${JSON.stringify(pdfPath)})`));
  await click("#detail-stream .attachment-file-menu summary");
  await click('#detail-stream [data-attachment-action="revealInFinder"]');
  assert(await evaluate(`window.__nativeActions.some(a => a.action === "revealInFinder" && a.path === ${JSON.stringify(pdfPath)})`));
  console.log("PASS new composer select/paste, upload progress and native file-card actions");

  await click("#composer-attachment-menu summary");
  await click('#composer-attachment-menu [data-attachment-pick="folder"]');
  await setFiles("#composer-attachment-menu input[webkitdirectory]", [folder]);
  await waitFor("document.getElementById('composer-attachments').textContent.includes('文件夹 · 1 个文件')");
  await evaluate(`(() => {
    const node = document.getElementById("detail-stream"), data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png)}), c => c.charCodeAt())], "拖入截图.png", { type: "image/png" }));
    window.__fileDrag = data;
    node.dispatchEvent(new DragEvent("dragenter", { dataTransfer: data, bubbles: true, cancelable: true }));
  })()`);
  assert(await evaluate("!document.querySelector('#attachment-drop-zone').classList.contains('hidden')"));
  await evaluate("document.getElementById('detail-stream').dispatchEvent(new DragEvent('drop',{dataTransfer:window.__fileDrag,bubbles:true,cancelable:true}))");
  assert(await evaluate("document.querySelector('#attachment-drop-zone').classList.contains('hidden')"));
  await paste("composer-input", ["粘贴截图.png"]);
  await paste("composer-input", [], "长文本".repeat(125000));
  await waitFor("document.querySelectorAll('#composer-attachments .attachment-card').length === 4 && !document.querySelector('#btn-composer-send').disabled");
  assert.match(await evaluate("document.querySelector('#composer-attachments .text-attachment').textContent"), /粘贴文本.txt/);
  await click("#btn-composer-send");
  await waitFor("Array.from(document.querySelectorAll('#detail-stream .attachment-image-grid')).some(n => n.querySelectorAll('button').length === 2)");
  await evaluate("Array.from(document.querySelectorAll('#detail-stream .attachment-image-grid')).find(n=>n.querySelectorAll('button').length===2).querySelector('button').click()");
  assert.equal(await evaluate("document.getElementById('attachment-gallery-count').textContent"), "1 / 2");
  await key("ArrowRight");
  assert.equal(await evaluate("document.getElementById('attachment-gallery-count').textContent"), "2 / 2");
  await key("Escape");
  assert(await evaluate("document.getElementById('image-lightbox').classList.contains('hidden')"));
  console.log("PASS main composer folder, drag overlay, long paste and multi-image lightbox");

  await evaluate(`(() => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(51 * 1024 * 1024)], "大图.png", { type: "image/png" }));
    document.getElementById("composer-input").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  })()`);
  assert.match(await evaluate("document.querySelector('#composer-attachments .has-error').textContent"), /51 MB · 超过单个附件 50 MB 上限/);
  assert(await evaluate("document.querySelector('#btn-composer-send').disabled"));
  await click("#composer-attachments [data-remove-attachment]");
  await evaluate(`(() => {
    const data = new DataTransfer();
    for (let i = 0; i < 21; i++) data.items.add(new File(["内容"], i + ".txt", { type: "text/plain" }));
    document.getElementById("detail-stream").dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
  })()`);
  await waitFor("document.querySelectorAll('#composer-attachments .text-attachment').length === 20");
  assert.match(await evaluate("document.getElementById('composer-attachment-status').textContent"), /每条消息最多添加 20 个附件。移除一个后可继续添加。/);
  await click("#composer-attachments [data-remove-attachment]");
  assert.equal(await evaluate("document.querySelectorAll('#composer-attachments .attachment-card').length"), 19);
  console.log("PASS draft size/count errors and removal");

  const clientMessageId = randomUUID();
  store.appendEvent(sessionId, { type: "command.accepted", commandType: "send", clientMessageId, content: { prompt: "编辑后重发", attachments: firstTurn.attachments } });
  store.appendEvent(sessionId, { type: "command.rejected", clientMessageId, error: "测试投递失败" });
  await waitFor(`document.querySelector('[data-action="restore-command"][data-client-message-id="${clientMessageId}"]')`);
  await click(`[data-action="restore-command"][data-client-message-id="${clientMessageId}"]`);
  assert.equal(await evaluate("document.querySelectorAll('#composer-attachments .attachment-card').length"), 3);
  assert.equal(await evaluate("document.querySelector('#composer-input').value"), "编辑后重发");
  await click("#btn-composer-send");
  await waitFor("document.querySelector('#composer-attachments').children.length === 0");
  await waitFor(`fetch('/api/session?id=${sessionId}').then(r => r.json()).then(({ session }) => session.turns.some(t => t.clientMessageId !== "${clientMessageId}" && t.userMessage === "编辑后重发" && t.attachments.length === 3))`);
  assert.equal(browser.exceptions.length, 0);
  console.log("PASS failed command restores and resends its attachments");
} finally {
  browser?.close();
  if (sessionId) await runtime.shutdownSessionHost(sessionId);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
