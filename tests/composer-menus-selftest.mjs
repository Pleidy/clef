import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { installResidentClis } from "./fixtures/resident-environment.mjs";
import { startTestChrome } from "./fixtures/chrome.mjs";

const root = realpathSync(mkdtempSync(join(os.tmpdir(), "clef-composer-menus-")));
os.homedir = () => root;
syncBuiltinESMExports();
Object.assign(process.env, {
  HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, "codex"),
  CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, "claude"),
  CLEF_UPDATER_DISABLED: "1", CLEF_SESSION_HOST: "", CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", AGENT_BRIDGE_ROLE: "",
  CLEF_NATIVE_FIXTURE_COMMANDS: JSON.stringify(["compact", "context", "init", "model"].map(name => ({ name, description: name }))),
});
installResidentClis(root, { all: true });
const reserve = createServer();
await new Promise(resolve => reserve.listen(0, "127.0.0.1", resolve));
process.env.AGENT_BRIDGE_PORT = String(reserve.address().port);
await new Promise(resolve => reserve.close(resolve));

const repo = join(root, "palette-project"), cwd = join(repo, "workspace");
mkdirSync(join(cwd, "monitor"), { recursive: true });
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
git("init", "-q");
writeFileSync(join(repo, ".gitignore"), "*.ignored\n");
writeFileSync(join(repo, "outside.txt"), "outside cwd");
writeFileSync(join(cwd, "monitor", "app.js"), "tracked\n");
writeFileSync(join(cwd, "monitor", "styles.css"), "untracked\n");
writeFileSync(join(cwd, "monitor", "secret.ignored"), "ignored\n");
writeFileSync(join(cwd, "changed.txt"), "before\n");
git("add", "workspace/monitor/app.js", "workspace/changed.txt");
const plain = join(root, "plain-project");
mkdirSync(join(plain, "node_modules"), { recursive: true });
writeFileSync(join(plain, "notes.txt"), "notes");
writeFileSync(join(plain, "node_modules", "dependency.txt"), "skip");

const store = await import("../core/store.mjs");
const runtime = await import("../core/session-runtime.mjs");
const runner = await import("../core/runner.mjs");
const { server } = await import("../monitor/server.mjs");
const profile = { id: "default", alias: "默认", model: "fixture-model", effort: "", permissionMode: "ask", guardrails: { enabled: false, text: "" } };
store.writeSettings({ providers: { pi: { enabled: true, modelProfiles: [profile] }, claude: { enabled: true, modelProfiles: [profile] } } });
const listingId = "composer-project-listing";
store.upsertSessionMeta(listingId, { cwd, provider: "pi", status: "completed", title: "项目文件候选" });
await new Promise(resolve => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function until(check, description) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const result = check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw Error(description);
}

const listFiles = async query => {
  const response = await fetch(`${base}/api/project-files?${new URLSearchParams(query)}`);
  assert.equal(response.status, 200);
  return (await response.json()).files;
};
const startSession = async (provider, prompt, title) => {
  const result = await runner.startWorkerSession({ provider, prompt, cwd, role: "master", title });
  assert(result.ok, result.error);
  await until(() => store.readLiveState(result.sessionId)?.status === "completed", `${provider} fixture turn completed`);
  return result.sessionId;
};

let browser;
try {
  const files = await listFiles({ sessionId: listingId, q: "mntr" });
  assert.deepEqual(files.map(file => file.path), ["monitor", "monitor/app.js", "monitor/styles.css"]);
  assert(files.every(file => file.absolutePath === join(cwd, file.path)));
  assert.equal(files[0].kind, "folder");
  writeFileSync(join(cwd, "fresh.txt"), "not in the cached listing");
  assert.deepEqual(await listFiles({ sessionId: listingId, q: "fresh.txt" }), []);
  assert.deepEqual(await listFiles({ sessionId: listingId, q: "outside.txt" }), []);
  assert.deepEqual((await listFiles({ cwd: plain, q: "" })).map(file => file.path), ["notes.txt"]);
  console.log("PASS project files use session cwd, honor Git ignores, cache listings, and skip dependencies outside Git");

  const pi = await startSession("pi", "WRITE original files", "编辑器集成");
  const claude = await startSession("claude", "Native command fixture", "Claude 原生命令");
  browser = await startTestChrome();
  const { cdp, evaluate, waitFor } = browser;
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const type = (value, id = "composer-input", caret = value.length) => evaluate(`(() => {
    const field = document.getElementById(${JSON.stringify(id)});
    field.focus(); field.value = ${JSON.stringify(value)}; field.setSelectionRange(${caret}, ${caret});
    field.dispatchEvent(new Event("input", {bubbles: true}));
  })()`);
  const key = (key, modifiers = {}) => evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, ...${JSON.stringify(modifiers)}, bubbles: true, cancelable: true }))`);
  const command = name => `#composer-commands [data-command-completion="${name}"]`;
  const open = async id => {
    await cdp("Page.navigate", { url: `${base}/?sessionId=${id}` });
    await waitFor("document.getElementById('detail-composer')&&!document.getElementById('detail-composer').classList.contains('hidden')");
  };
  const stopWaiting = () => waitFor("!document.getElementById('composer-commands').classList.contains('hidden')");
  const pressCommand = async name => { await type(`/${name}`); await stopWaiting(); await click(command(name)); };
  const findPalette = text => evaluate(`[...document.querySelectorAll('#command-palette-results [role=option]')].find(row => row.textContent.includes(${JSON.stringify(text)})).click()`);
  const viewport = `(() => {const r=document.getElementById('delegation-mention-menu').getBoundingClientRect();return r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()`;
  await open(pi);

  await type("/");
  await waitFor(`document.querySelector(${JSON.stringify(command("undo"))})?.getAttribute("aria-disabled")===null`);
  await click(command("undo"));
  await waitFor("document.getElementById('restore-confirm-dialog').open");
  assert((await evaluate("document.getElementById('restore-confirm-files').textContent")).includes("changed.txt"));
  await click("#restore-confirm-cancel");
  assert.equal(readFileSync(join(cwd, "changed.txt"), "utf8"), "after\nadded\n");
  await pressCommand("undo");
  await waitFor("document.getElementById('restore-confirm-dialog').open");
  await click("#restore-confirm-submit");
  await until(() => readFileSync(join(cwd, "changed.txt"), "utf8") === "before\n" && !existsSync(join(cwd, "new.txt")), "latest files restored");
  await waitFor("document.querySelector('.turn-diff')?.textContent.includes('已撤销')");
  assert.equal(store.readSessionCommands(pi).turns.length, 1);
  await type("/undo");
  await waitFor(`document.querySelector(${JSON.stringify(command("undo"))})?.getAttribute("aria-disabled")==="true"`);
  assert((await evaluate(`document.querySelector(${JSON.stringify(command("undo"))}).title`)).includes("已撤销"));
  await key("Escape");
  console.log("PASS slash undo restores only the latest files with the existing confirmation and keeps the turn");

  await type("/");
  await click(command("model"));
  await waitFor("document.getElementById('composer-command-options').getBoundingClientRect().height>0&&document.getElementById('composer-command-options').getAttribute('aria-label')==='选择模型'");
  await key("Escape");
  assert(await evaluate("document.getElementById('composer-command-options').classList.contains('hidden')&&!document.getElementById('composer-commands').classList.contains('hidden')"));
  await pressCommand("model");
  await key("Enter");
  assert.equal(await evaluate("document.getElementById('composer-input').value"), "");
  await pressCommand("effort");
  await evaluate("[...document.querySelectorAll('#composer-command-options [role=option]')].find(row=>row.querySelector('strong').textContent==='中等').click()");
  assert((await evaluate("document.querySelector('[data-composer-menu=effort]').textContent")).includes("Medium"));
  await pressCommand("permission");
  await key("ArrowDown");
  await key("Enter");
  assert((await evaluate("document.querySelector('[data-composer-menu=permission]').textContent")).includes("帮我批准"));

  await type("对比 @mntr，保留后文", "composer-input", "对比 @mntr".length);
  await waitFor("document.querySelector('#delegation-mention-menu [title=\"monitor/\"]')");
  assert(await evaluate(viewport));
  await key("Tab");
  assert.equal(await evaluate("document.getElementById('composer-input').value"), "对比 ，保留后文");
  assert.equal(await evaluate("document.querySelector('#composer-references .composer-reference > span').textContent"), "monitor/");
  await type("对比 @apjs，保留后文", "composer-input", "对比 @apjs".length);
  await waitFor("document.querySelector('#delegation-mention-menu [title=\"monitor/app.js\"]')");
  await click('#delegation-mention-menu [title="monitor/app.js"]');
  await click('#composer-references [data-remove-reference="0"]');
  await type("对比源文件，保留后文");
  await key("s", { metaKey: true });
  assert.equal(await evaluate("document.getElementById('composer-references').children.length"), 0);
  await key("s", { metaKey: true });
  assert.equal(await evaluate("document.querySelector('#composer-references .composer-reference > span').textContent"), "app.js");
  await key("Enter");
  const sent = await until(() => store.readSessionCommands(pi).turns.find(turn => turn.userMessage?.includes("对比源文件") && turn.status === "completed"), "reference prompt delivered");
  assert.equal(sent.userMessage, `对比源文件，保留后文\n引用文件：${join(cwd, "monitor", "app.js")}`);
  assert.equal(sent.permissionMode, "auto-review");
  assert.equal(sent.effort, "medium");
  assert.deepEqual(sent.attachments || [], []);
  console.log("PASS file reference chips replace only the active word, persist with drafts and send absolute paths");

  await pressCommand("fork");
  const branch = await until(() => Object.values(store.readSessionsIndex().sessions).find(session => session.forkedFromSessionId === pi), "branch created");
  assert.equal(branch.forkedFromTurnId, sent.turnId);
  await waitFor(`new URL(location.href).searchParams.get("sessionId")===${JSON.stringify(branch.sessionId)}`);

  await type("保留当前草稿");
  await key("k", { metaKey: true });
  await waitFor("document.getElementById('command-palette').open&&document.activeElement.id==='command-palette-input'");
  await type("在当前项目中新建会话", "command-palette-input");
  await key("Enter");
  await waitFor("!document.getElementById('detail-new-chat').classList.contains('hidden')");
  await waitFor(`document.getElementById('new-provider').value==="pi"&&document.getElementById('new-cwd').value===${JSON.stringify(cwd)}`);
  await type("@apjs", "new-prompt");
  await waitFor("document.querySelector('#delegation-mention-menu [title=\"monitor/app.js\"]')");
  await key("Enter");
  assert.equal(await evaluate("document.querySelector('#new-references .composer-reference > span').textContent"), "app.js");
  await click("#btn-close-new-session");
  assert.equal(await evaluate("document.getElementById('composer-input').value"), "保留当前草稿");
  console.log("PASS fork targets the last completed turn, and palette clear carries project and provider into the new chat");

  await key("k", { metaKey: true });
  await type(claude, "command-palette-input");
  await waitFor("[...document.querySelectorAll('#command-palette-results [role=option]')].some(row=>row.textContent.includes('Claude 原生命令'))");
  await key("Enter");
  await waitFor(`new URL(location.href).searchParams.get("sessionId")===${JSON.stringify(claude)}`);
  await type("/");
  await waitFor(`document.querySelector(${JSON.stringify(command("context"))})`);
  assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(command("model"))}).length`), 1);
  assert(await evaluate("document.querySelector('#composer-command-list [aria-label=\"Claude Code · 原生命令\"]')"));
  await click(command("context"));
  await key("ArrowDown");
  await key("Enter");
  const wire = join(process.env.CLEF_FIXTURE_DIR, "resident-wire.jsonl");
  const latestNative = await until(() => readFileSync(wire, "utf8").trim().split("\n").map(JSON.parse).findLast(entry =>
    entry.sessionId === claude && entry.direction === "in" && entry.frame.type === "user" && entry.frame.message.content[0].text.startsWith("/context")
  ), "native slash reaches Claude");
  assert.equal(latestNative.frame.message.content[0].text, "/context all");
  console.log("PASS backend handshake populates native menu and sends the selected command verbatim");

  await type("");
  await key("k", { metaKey: true });
  await type("切换权限模式", "command-palette-input");
  await key("Enter");
  await waitFor("document.querySelector('#command-palette-results [aria-label=\"返回命令列表\"]')");
  await key("Escape");
  assert(await evaluate("document.getElementById('command-palette').open"));
  await key("Escape");
  assert.equal(await evaluate("document.activeElement.id"), "composer-input");
  await key("/", { metaKey: true });
  assert(await evaluate("document.getElementById('keyboard-shortcuts').open&&document.getElementById('keyboard-shortcuts-list').textContent.includes('⌘K')"));
  await click("#keyboard-shortcuts [data-close-shortcuts]");
  assert.equal(await evaluate("document.activeElement.id"), "composer-input");
  await key("k", { metaKey: true });
  await type("同工作区并发冲突默认策略", "command-palette-input");
  await findPalette("同工作区并发冲突默认策略");
  await waitFor("document.activeElement.id==='settings-conflict-policy'&&!document.getElementById('settings-pane-general').classList.contains('hidden')");
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS palette jumps to settings and finds sessions by ID; Esc and shortcuts return focus");
} finally {
  browser?.close();
  for (const host of Object.values(runtime.hosts())) runtime.hostControl(host.sessionId, { type: "shutdown" });
  await until(() => Object.values(runtime.hosts()).every(host => !runtime.isHostPid(host.pid, host.sessionId)), "hosts closed");
  const supervisor = store.readJsonSafe(join(runtime.HOSTS_DIR, "supervisor.json"), {});
  if (store.isPidAlive(supervisor.pid)) process.kill(supervisor.pid, "SIGTERM");
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
