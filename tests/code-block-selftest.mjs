import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { startTurnContentMonitor } from "./fixtures/turn-content-monitor.mjs";

const monitor = await startTurnContentMonitor("code-block");
const { store, cwd, base } = monitor;
const id = randomUUID(), turnId = "code-reply", startedAtMs = Date.now();
const fence = String.fromCharCode(96).repeat(3);
const source = [
  "type MatchPart = { text: string; hit: boolean };",
  "/* 保留注释",
  "   以及原始换行 */",
  ...Array.from({ length: 18 }, (_, index) => "  const value" + index + " = " + index + ";"),
  '\tconst hiddenNeedle = "<img> 原始\u00a0空格 & 符号";',
].join("\r\n") + "\r\n";
const reply = "这是完整代码。\r\n" + fence + "ts\r\n" + source + fence;
const emit = (event) => store.appendEvent(id, { ...event, turnId });
const live = (text) => store.writeLiveState(id, { status: "running", turnId, turnStartedAtMs: startedAtMs,
  currentStep: { kind: "thinking", startedAtMs }, stream: { text } });
store.upsertSessionMeta(id, { provider: "codex", cwd, title: "代码块演示", status: "running", sessionRole: "master", activeTurnId: turnId });
emit({ type: "turn_start", prompt: "给出 TypeScript 代码。" });
live(reply);

let browser;
try {
  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const click = (selector) => evaluate("document.querySelector(" + JSON.stringify(selector) + ").click()");
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: 'Object.defineProperty(navigator, "clipboard", { value: { async writeText(text) { window.copiedCode = text; } } });' });
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await cdp("Page.navigate", { url: base + "/?sessionId=" + id });
  await waitFor('document.querySelector("#detail-stream .turn-live-stream .code-block")');
  assert.equal(await evaluate('document.querySelector(".code-language").textContent'), "TypeScript");
  assert.equal(await evaluate('document.querySelector(".code-lines").clientHeight'), 175);
  assert.equal(await evaluate('document.querySelector(".code-footer").textContent'), "展开全部（22 行）");
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".syntax-keyword")).color'), "rgb(110, 45, 183)");
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".syntax-keyword")).color'), "rgb(216, 180, 254)");
  assert.equal(await evaluate('document.querySelector(".code-lines img")'), null);
  await click(".copy-code");
  await waitFor('document.querySelector(".copy-code").textContent === "已复制"');
  assert.equal(await evaluate("window.copiedCode"), source, "clipboard includes hidden lines and original line endings");
  await waitFor('document.querySelector(".copy-code").textContent === "复制"');
  console.log("PASS S3 language label, light/dark highlighting, first 10 lines and original clipboard contents");

  await click(".code-footer");
  assert.equal(await evaluate('document.querySelector(".code-footer").textContent'), "收起代码");
  await evaluate('window.originalCode = document.querySelector(".code-block"); window.originalCode.querySelector("pre").scrollTop = 65;');
  const final = reply + "\n\n补充说明。";
  live(final);
  await waitFor('document.querySelector(".turn-live-stream").textContent.includes("补充说明")');
  assert(await evaluate('document.querySelector(".code-block") === window.originalCode && window.originalCode.querySelector("pre").scrollTop === 65'));
  await click(".code-footer");
  await click("#btn-session-search");
  await evaluate('const input = document.querySelector("#session-search-input"); input.value = "const hiddenNeedle"; input.dispatchEvent(new Event("input", { bubbles: true }));');
  await waitFor('document.querySelector("#session-search-count").textContent === "1/1"');
  assert(await evaluate('document.querySelector(".code-block").classList.contains("is-expanded")'));
  const marks = await evaluate('[...document.querySelectorAll(".code-lines mark.is-current")].map((mark) => mark.textContent)');
  assert(marks.length > 1, "the match crosses syntax spans");
  assert.equal(marks.join(""), "const hiddenNeedle");
  await click(".copy-code");
  assert.equal(await evaluate("window.copiedCode"), source);
  await click("#btn-search-close");
  assert(await evaluate('document.querySelector(".code-lines .syntax-keyword") && !document.querySelector(".code-lines mark")'));

  emit({ type: "message", text: final, id: "reply" });
  emit({ type: "turn_complete", status: "completed", finalMessage: final });
  store.writeLiveState(id, { status: "completed", turnId, completedAtMs: Date.now() });
  await waitFor('document.querySelector("[data-block-key=\\"turn:code-reply\\"] .code-block.is-expanded")');
  console.log("PASS S3 stream reconciliation preserves expansion and scroll; search reveals hidden results across tokens");

  const samples = {
    js: "const result = true;", json: '{"ready":true}', sh: 'echo "ok"', bash: 'echo "ok"', zsh: 'echo "ok"', py: "return True",
    go: "var value = 42", rust: "let value = 42;", swift: 'let value = "ok"', java: "return true;", kotlin: "val value = 42",
    c: "return 0;", cpp: "return true;", css: "div { color: red; }", html: "<div>内容</div>", xml: '<node value="on"/>',
    yaml: "ready: true", toml: "ready = true", sql: "SELECT 1;", diff: "@@ -1 +1 @@\n-before\n+after", md: "# 标题",
  };
  const sampleReply = Object.entries(samples).map(([lang, text]) => fence + lang + "\n" + text + "\n" + fence).join("\n\n");
  store.appendEvent(id, { type: "turn_start", turnId: "languages", prompt: "检查高亮语言。" });
  store.appendEvent(id, { type: "turn_complete", turnId: "languages", status: "completed", finalMessage: sampleReply });
  await waitFor('document.querySelector("[data-block-key=\\"turn:languages\\"]")');
  const highlighted = await evaluate('[...document.querySelectorAll("[data-block-key=\\"turn:languages\\"] .code-block")].map((block) => Boolean(block.querySelector("code .syntax-keyword, code .syntax-type, code .syntax-value")) && !block.querySelector(".code-footer"))');
  assert.deepEqual(highlighted, Object.keys(samples).map(() => true));
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS S3 all requested language tags highlight; short blocks have no fold control");
} finally {
  browser?.close();
  await monitor.close();
}
