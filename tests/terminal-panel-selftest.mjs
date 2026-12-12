import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { installFakeClis } from "./fixtures/environment.mjs";

const home = realpathSync(mkdtempSync(join(os.tmpdir(), "clef-terminal-test-")));
os.homedir = () => home;
syncBuiltinESMExports();
Object.assign(process.env, { HOME: home, ZDOTDIR: home, CODEX_HOME: join(home, "codex"), CLEF_CODEX_HOME: join(home, "codex-home"),
  BRIDGE_CODEX_HOME: join(home, "codex-home"), CLAUDE_CONFIG_DIR: join(home, "claude"), CLEF_HOME: join(home, ".clef"),
  SHELL: "/bin/bash", CLEF_UPDATER_DISABLED: "1" });
installFakeClis(home);
writeFileSync(join(home, ".bash_profile"), "PS1='fixture-shell$ '\n");

const first = "520d5797-4ca4-4fea-b56a-af8761103ba9", second = "a96d06b3-6778-4c21-bbfb-2ab87e812efc";
const cwd = join(home, "session-a"), alternate = join(cwd, "sub directory"), other = join(home, "session-b");
mkdirSync(alternate, { recursive: true }); mkdirSync(other);
const store = await import("../core/store.mjs");
for (const [sessionId, title, directory] of [[first, "第一个终端会话", cwd], [second, "第二个终端会话", other]]) {
  store.upsertSessionMeta(sessionId, { sessionId, title, provider: "codex", cwd: directory, status: "completed" });
  const turnId = `fixture-${sessionId}`;
  store.appendEvent(sessionId, { type: "turn_start", turnId, prompt: title });
  store.appendEvent(sessionId, { type: "turn_complete", turnId, status: "completed", finalMessage: title });
}

const { server } = await import("../monitor/server.mjs");
await new Promise((resolve) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const token = (await (await fetch(base)).text()).match(/name="bridge-token" content="([^"]+)"/)[1];
const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Bridge-Token": token, ...headers }, body: JSON.stringify(body) });
const until = async (condition, reason) => {
  for (let i = 0; i < 100; i++) { if (condition()) return; await setTimeout(50); }
  throw Error(reason);
};
function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; throw error; }
}

let browser;
try {
  assert.equal((await post("/api/terminal-panel", { action: "connect" }, { Origin: "https://foreign.example.test" })).status, 403);
  assert.equal((await post("/api/terminal-panel", { action: "connect" }, { "X-Bridge-Token": "wrong" })).status, 403);
  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const screen = ".terminal-instance:not([hidden]) .xterm-rows";
  const output = () => evaluate(`document.querySelector(${JSON.stringify(screen)})?.textContent || ''`);
  const has = (value) => waitFor(`document.querySelector(${JSON.stringify(screen)})?.textContent.includes(${JSON.stringify(value)})`);
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const command = async (text) => {
    await evaluate("document.querySelector('.terminal-instance:not([hidden]) textarea').focus()");
    await cdp("Input.insertText", { text });
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  };
  const startJobs = async (name) => {
    const file = join(home, `${name}.pids`);
    await command(`sleep 120 & printf '%s %s\\n' $$ $! > '${file}'`);
    await until(() => existsSync(file) && readFileSync(file, "utf8").trim().split(" ").length === 2, `PID 文件未写入 ${name}`);
    const pids = readFileSync(file, "utf8").trim().split(" ").map(Number);
    assert(pids.every((pid) => Number.isInteger(pid) && pid > 1 && alive(pid)));
    return pids;
  };
  const closure = (pids) => until(() => pids.every((pid) => !alive(pid)), "终端 shell 或后台任务未回收");

  await cdp("Page.navigate", { url: `${base}/?sessionId=${first}` });
  await waitFor(`document.querySelector('.terminal-cwd')?.textContent === ${JSON.stringify(cwd)}`);
  assert(await evaluate("document.querySelector('.terminal-toggle').getAttribute('aria-expanded') === 'false' && document.querySelector('.terminal-count').textContent.includes('0 个标签页')"));
  assert(await evaluate("document.querySelector('.terminal-external').textContent.includes('在外部终端打开')"));
  await click(".terminal-toggle");
  await has("fixture-shell$");
  await command("printf 'cwd=<%s>\\n' \"$PWD\"");
  await has(`cwd=<${cwd}>`);
  await command("printf '\\033[31m%s%s\\033[0m\\n' '中' '文颜色'");
  await has("中文颜色");
  assert(await evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(screen + " .xterm-fg-1")})).some(node => node.textContent === '中文颜色')`));
  await command("printf 'before-size:%s\\n' \"$(stty size)\"");
  await waitFor(`(/before-size:\\d+ \\d+/).test(document.querySelector(${JSON.stringify(screen)})?.textContent || '')`);
  const originalRows = Number((await output()).match(/before-size:(\d+) (\d+)/)[1]);
  const grip = await evaluate("(() => { const r = document.querySelector('.terminal-grip').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...grip, button: "left", buttons: 1, clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: grip.x, y: grip.y - 64, button: "left", buttons: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: grip.x, y: grip.y - 64, button: "left", clickCount: 1 });
  await waitFor("document.querySelector('.terminal-grip').getAttribute('aria-valuenow') === '300'");
  await evaluate("document.querySelector('.terminal-grip').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}))");
  await waitFor("document.querySelector('.terminal-grip').getAttribute('aria-valuenow') === '316'");
  await command("printf 'after-size:%s\\n' \"$(stty size)\"");
  await waitFor(`(/after-size:\\d+ \\d+/).test(document.querySelector(${JSON.stringify(screen)})?.textContent || '')`);
  assert(Number((await output()).match(/after-size:(\d+) (\d+)/)[1]) > originalRows);
  assert(await evaluate("document.querySelector('#composer-input').getBoundingClientRect().bottom < document.querySelector('.terminal-panel').getBoundingClientRect().top"));
  console.log("PASS authenticated terminal stream, cwd, Chinese, ANSI color, drag, keyboard and PTY resize");

  await command(`cd '${alternate}'`);
  const initialJobs = await startJobs("before-reload");
  await command("printf 'preserved-%s\\n' 'buffer'");
  await has("preserved-buffer");
  await waitFor(`JSON.parse(localStorage.getItem(${JSON.stringify(`clef.terminal:${first}`)})).tabs[0].cwd === ${JSON.stringify(alternate)}`);
  await click(".terminal-tabs [data-terminal-add]");
  await has("fixture-shell$");
  await command("printf 'new-tab=<%s>\\n' \"$PWD\"");
  await has(`new-tab=<${cwd}>`);
  await click('[data-terminal-tab="1"]');
  await has("preserved-buffer");
  await click(".terminal-toggle");
  assert(await evaluate("document.querySelector('.terminal-count').textContent.includes('2 个标签页')"));
  await evaluate(`window.__agentBridgeSelect(${JSON.stringify(second)})`);
  await waitFor(`document.querySelector('.terminal-cwd')?.textContent === ${JSON.stringify(other)}`);
  assert(initialJobs.every(alive));
  await evaluate(`window.__agentBridgeSelect(${JSON.stringify(first)})`);
  await waitFor(`document.querySelector('.terminal-cwd')?.textContent === ${JSON.stringify(cwd)}`);
  await click(".terminal-toggle");
  await has("preserved-buffer");
  assert(initialJobs.every(alive));

  await evaluate("window.__oldTerminalPage = true");
  await cdp("Page.reload", {});
  await waitFor("!window.__oldTerminalPage && document.querySelector('.terminal-panel.is-open') && document.querySelectorAll('[data-terminal-tab]').length === 2");
  await has("fixture-shell$");
  await closure(initialJobs);
  assert(!(await output()).includes("preserved-buffer"));
  assert.equal(await evaluate("document.querySelector('.terminal-grip').getAttribute('aria-valuenow')"), "316");
  await command("printf 'restored=<%s>\\n' \"$PWD\"");
  await has(`restored=<${alternate}>`);
  const sessionJobs = await startJobs("for-session-close");
  await click('[data-terminal-tab="2"]');
  await has("fixture-shell$");
  const tabJobs = await startJobs("for-tab-close");
  await click('[data-terminal-close="2"]');
  await closure(tabJobs);
  assert(sessionJobs.every(alive));
  const deletion = await post("/api/sessions/command", { type: "session-delete", sessionId: first });
  assert((await deletion.json()).ok);
  await closure(sessionJobs);
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS collapse and selection preserve live tabs, reload restores tabs and cwd, tab and session close reap shell jobs");
} finally {
  browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
