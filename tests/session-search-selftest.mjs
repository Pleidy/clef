import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { mcpClient } from "./fixtures/mcp-client.mjs";
import { startTurnContentMonitor } from "./fixtures/turn-content-monitor.mjs";

if (process.argv[2] === "scan") {
  const search = (await import("../monitor/session-search.mjs")).createSessionSearch();
  try {
    let result;
    for (let n = 0; n < 80; n++) {
      result = await search.search("完整工具回执");
      if (!result.indexing) break;
      await pause(30);
    }
    assert.equal(result.hits?.[0]?.source, "tool");
    assert(!existsSync(join(process.env.CLEF_HOME, "state", "conversation-search.sqlite")));
  } finally { await search.close(); }
  process.exit(0);
}

const fixture = await startTurnContentMonitor("session-search");
const { store, cwd, base } = fixture;
const oldId = randomUUID(), otherId = randomUUID();
const now = Date.now();
let browser;
try {
  for (const [sessionId, title] of [[oldId, "归档前的项目记录"], [otherId, "本周的项目记录"]]) {
    store.upsertSessionMeta(sessionId, { sessionId, title, cwd, provider: "codex", status: "completed", createdAtMs: now - 60000 });
  }
  for (let n = 1; n <= 24; n++) {
    const turnId = `t${n}`, ts = now - 60000 + n * 1000;
    store.appendEvent(oldId, { type: "turn_start", turnId, ts, prompt: n === 1 ? "先找关键线索" : `旧会话的第 ${n} 条用户消息` });
    if (n === 1) store.appendEvent(oldId, { type: "action", turnId, id: "output", label: "核对资料", kind: "toolCall", output: `${"音".repeat(1700)}完整工具回执` });
    store.appendEvent(oldId, { type: "turn_complete", turnId, ts: ts + 100, status: "completed", finalMessage: n === 1 ? "已经确认关键线索" : `旧会话的第 ${n} 条回复` });
  }
  store.appendEvent(otherId, { type: "turn_start", turnId: "first", prompt: "关键线索属于另一段对话" });
  store.appendEvent(otherId, { type: "turn_complete", turnId: "first", status: "completed", finalMessage: "好的，继续" });

  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const type = query => evaluate(`(() => { const input = document.querySelector("#input-search"); input.value = ${JSON.stringify(query)}; input.dispatchEvent(new Event("input", {bubbles: true})); })()`);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await cdp("Page.navigate", { url: `${base}/?sessionId=${otherId}` });
  await waitFor('document.querySelector("#detail-stream").textContent.includes("好的，继续")');
  assert.equal(await evaluate(`(() => { const input = document.querySelector("#input-search"); input.value = "关键线索";
    input.dispatchEvent(new Event("input", {bubbles: true})); return document.querySelector(".conversation-search-status strong").textContent; })()`), "正在建立全文索引");
  await waitFor('document.querySelectorAll(".conversation-hit-group").length === 2');
  assert.equal(await evaluate('document.querySelectorAll(".conversation-hit").length'), 2, "multiple matches in one turn produce one row");
  assert.equal(await evaluate('document.querySelectorAll(".conversation-hit mark").length'), 2);
  // Node 22.13 ships node:sqlite without FTS5 on macOS arm64.
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const { fts5 } = db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS fts5").get();
  db.close();
  const index = join(store.STATE_DIR, "conversation-search.sqlite");
  if (fts5) assert.equal(statSync(index).mode & 0o777, 0o600);
  else assert(!existsSync(index), "journal search should not create an unusable SQLite index");
  const oldTurn = `[data-search-session="${oldId}"][data-search-turn="t1"]`;
  await click(oldTurn);
  await waitFor('document.querySelector(\'.conversation-located-turn[data-block-key="turn:t1"] mark\')?.textContent === "关键线索"');
  assert(await evaluate('document.querySelector(".conversation-location").textContent.includes("第 1 轮 · 已定位")'));
  assert.equal(await evaluate('document.querySelector("#input-search").value'), "关键线索");
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(oldTurn)}).getAttribute("aria-current")`), "true");
  console.log(`PASS ${fts5 ? "private FTS5 index" : "journal search without FTS5"} groups by session and jumps to a highlighted turn outside the recent window`);

  await type("完整工具回执");
  await waitFor('document.querySelector(".conversation-hit-meta")?.textContent.includes("工具输出")');
  await click(oldTurn);
  await waitFor('document.querySelector(".flow-action-detail mark.conversation-search-mark")?.textContent === "完整工具回执"');
  await type("回执");
  await waitFor('document.querySelector(".conversation-hit-snippet mark")?.textContent === "回执"');
  await type("新增增量段落");
  await waitFor('document.querySelector(".conversation-search-status strong")?.textContent === "未找到匹配的会话内容"');
  const record = JSON.stringify({ type: "message", turnId: "first", ts: Date.now(), text: "新增增量段落", phase: "final" }) + "\n";
  execFileSync(process.execPath, ["-e", 'require("node:fs").appendFileSync(process.argv[1], process.argv[2])', store.eventsPath(otherId), record]);
  await waitFor('document.querySelector(".conversation-hit-snippet mark")?.textContent === "新增增量段落"');
  assert.equal(await evaluate('document.querySelector(".conversation-hit").dataset.searchSession'), otherId);
  await type("无匹配的独特检索短语");
  await waitFor('document.querySelector("[data-clear-conversation-search]")');
  await click("[data-clear-conversation-search]");
  await waitFor('document.querySelector("#input-search").value === "" && document.querySelectorAll(".session-row").length === 2');
  console.log("PASS tool text past preview length, two-character terms, cross-process appends and clearing the query");

  const fallbackHome = join(dirname(cwd), "scan-state");
  const fallbackEvents = join(fallbackHome, "state", "events");
  mkdirSync(fallbackEvents, { recursive: true });
  copyFileSync(store.eventsPath(oldId), join(fallbackEvents, `${oldId}.jsonl`));
  execFileSync(process.execPath, ["--no-experimental-sqlite", fileURLToPath(import.meta.url), "scan"], { env: { ...process.env, CLEF_HOME: fallbackHome } });
  const mcp = mcpClient();
  try {
    assert((await mcp.request("initialize")).protocolVersion);
    assert(!/sqlite.*experimental/i.test(mcp.stderr()));
  } finally { mcp.close(); }
  console.log("PASS journal scanning without node:sqlite and a clean MCP initialization");
} finally {
  browser?.close();
  await fixture.close();
}
