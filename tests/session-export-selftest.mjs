import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { startTurnContentMonitor } from "./fixtures/turn-content-monitor.mjs";

const fixture = await startTurnContentMonitor("session-export");
const { store, cwd, base } = fixture;
const id = randomUUID(), title = "导出会话样例", downloads = join(dirname(cwd), "Downloads");
const archive = join(downloads, `${title}.zip`), jsonFile = join(downloads, `${title}.json`), plain = join(downloads, `${title}.md`);
const binary = Buffer.from([0, 19, 255, 4]), tool = `${"x".repeat(2000)}\n工具完整返回`;
let browser;
try {
  mkdirSync(downloads);
  store.upsertSessionMeta(id, { sessionId: id, title, cwd, provider: "codex", status: "completed", createdAtMs: Date.now() - 1000 });
  const uploads = join(cwd, ".clef", "attachments", id);
  mkdirSync(uploads, { recursive: true });
  const binaryId = randomUUID(), binaryPath = join(uploads, `${binaryId}-image.png`);
  const folderId = randomUUID(), folderPath = join(uploads, `${folderId}-资料`);
  mkdirSync(join(folderPath, "inner"), { recursive: true });
  writeFileSync(join(folderPath, "inner", "data.bin"), binary);
  writeFileSync(binaryPath, binary);
  const attachments = [
    { id: "legacy-text", name: "说明 (旧).txt", text: "历史文本附件", mimeType: "text/plain" },
    { id: binaryId, name: "image.png", kind: "image", path: binaryPath, mimeType: "image/png", size: binary.length },
    { id: folderId, name: "资料", kind: "file", path: folderPath, mimeType: "application/x-clef-folder", size: binary.length, fileCount: 1 },
  ];
  for (let n = 1; n <= 22; n++) {
    const turnId = `turn-${n}`;
    store.appendEvent(id, { type: "turn_start", turnId, prompt: n === 1 ? "最早的问题" : `第 ${n} 条问题`, ...(n === 1 ? { attachments } : {}) });
    if (n === 1) store.appendEvent(id, { type: "action", turnId, id: "tool", kind: "toolCall", label: "执行示例工具", detail: "示例参数", output: tool });
    store.appendEvent(id, { type: "turn_complete", turnId, status: "completed", finalMessage: n === 1 ? "最早的回复" : `第 ${n} 条回复` });
  }

  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const open = async () => {
    await click('[data-action="toggle-meta-more"]');
    await click('[data-action="export-session"]');
    await waitFor('document.querySelector("#session-export-dialog").open');
  };
  const save = async () => {
    await click('#session-export-form [type="submit"]');
    await waitFor('document.querySelector("#export-location-dialog").open');
    await click('#export-location-dialog [type="submit"]');
    await waitFor('document.querySelector("#session-export-title").textContent === "导出完成"');
  };
  await cdp("Page.navigate", { url: `${base}/?sessionId=${id}` });
  await waitFor('document.querySelector("[data-action=toggle-meta-more]") && document.querySelector("#detail-stream").textContent.includes("第 22 条回复")');
  await open();
  assert(await evaluate('document.querySelector("#session-export-form").elements.tools.checked && document.querySelector("#session-export-form").elements.attachments.checked'));
  assert.equal(await evaluate('document.querySelector("#session-export-name").textContent'), `${title}.zip`);
  await save();
  const unpack = name => execFileSync("/usr/bin/unzip", ["-p", archive, name]);
  const md = unpack(`${title}.md`).toString();
  assert(md.includes("最早的问题") && md.includes("最早的回复") && md.includes("工具完整返回") && md.includes("第 22 条回复"));
  assert(md.includes("attachments/%E8%AF%B4%E6%98%8E%20%28%E6%97%A7%29.txt"));
  assert(md.includes("attachments/%E8%B5%84%E6%96%99/"));
  assert.equal(unpack("attachments/说明 (旧).txt").toString(), "历史文本附件");
  assert.deepEqual(unpack("attachments/image.png"), binary);
  assert.deepEqual(unpack("attachments/资料/inner/data.bin"), binary);
  assert.equal(await evaluate('document.querySelector("#session-export-path").textContent'), archive);
  await click('#session-export-receipt [data-close-export]');
  console.log("PASS Markdown ZIP includes the full transcript, complete tool output and relative text, image and folder links");

  await open();
  await click('[name="format"][value="json"]');
  await click('[name="tools"]');
  assert.equal(await evaluate('document.querySelector("#session-export-name").textContent'), `${title}.json`);
  await save();
  const data = JSON.parse(readFileSync(jsonFile, "utf8")), first = data.turns[0];
  assert.equal(data.turns.length, 22);
  assert(!first.steps.some(step => step.kind === "toolCall"));
  assert.equal(first.attachments[0].text, "历史文本附件");
  assert.deepEqual(Buffer.from(first.attachments[1].data, "base64"), binary);
  assert.deepEqual(Buffer.from(first.attachments[2].entries.find(entry => entry.name === "inner/data.bin").data, "base64"), binary);
  await click('#session-export-receipt [data-close-export]');
  await open();
  await click('[name="attachments"]');
  assert.equal(await evaluate('document.querySelector("#session-export-name").textContent'), `${title}.md`);
  await save();
  assert(existsSync(plain));
  const text = readFileSync(plain, "utf8");
  assert(text.includes("工具完整返回") && !text.includes("attachments/"));
  console.log("PASS Markdown and JSON save with independent tool and attachment choices, and the receipt shows the saved file");

  const nativeId = randomUUID(), nativeDirectory = join(process.env.CLAUDE_CONFIG_DIR, "projects", "archive");
  mkdirSync(nativeDirectory, { recursive: true });
  const messages = Array.from({ length: 52 }, (_, n) => [
    { type: "user", uuid: randomUUID(), cwd, message: { content: `原生历史问题 ${n + 1}` } },
    { type: "assistant", uuid: randomUUID(), cwd, message: { id: `native-${n}`, content: [{ type: "text", text: `原生历史回复 ${n + 1}` }] } },
  ]).flat();
  writeFileSync(join(nativeDirectory, `${nativeId}.jsonl`), messages.map(message => JSON.stringify(message)).join("\n") + "\n");
  const { nativeSessions } = await import("../core/native-sessions.mjs");
  assert.equal((await nativeSessions.detail(nativeId)).turns.length, 20);
  const native = await nativeSessions.detail(nativeId, { allTurns: true });
  assert.equal(native.turns.length, 52);
  assert.equal(native.turns[0].finalMessage, "原生历史回复 1");
  console.log("PASS native conversation export retains turns older than the visible history window");
} finally {
  browser?.close();
  await fixture.close();
}
