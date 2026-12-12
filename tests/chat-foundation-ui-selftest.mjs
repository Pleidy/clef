#!/usr/bin/env node
/** Phase A interaction contracts in real Chrome; all state/CLIs are temporary fixtures. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import vm from "node:vm";
import { installFakeClis } from "./fixtures/environment.mjs";
import { startTestChrome } from "./fixtures/chrome.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-chat-ui-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, ZDOTDIR: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_UPDATER_DISABLED: "1", AGENT_BRIDGE_ROLE: "", CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", CLEF_READ_ONLY: "0" });
installFakeClis(root);
const reserve = createServer(); await new Promise((r) => reserve.listen(0, "127.0.0.1", r)); process.env.AGENT_BRIDGE_PORT = String(reserve.address().port); await new Promise((r) => reserve.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs");
store.writeSettings({ providers: { codex: { enabled: true, modelProfiles: [{ id: "default", alias: "默认", model: "fixture-model", effort: "low", permissionMode: "auto", fast: false, guardrails: { enabled: false, text: "" } }] } } });
const { server } = await import("../monitor/server.mjs"); await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, name) => { const end = Date.now() + 45000; while (Date.now() < end) { if (await fn()) return; await sleep(35); } throw Error(name); };
const calls = () => existsSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl")) ? readFileSync(join(process.env.CLEF_FIXTURE_DIR, "invocations.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
const journal = (id) => store.readSessionCommands(id);
const main = await runner.startWorkerSession({ provider: "codex", cwd: root, prompt: "chat foundation UI", taskIntent: "analysis", masterSessionId: "external-ui" });
assert(main.ok, main.error); await until(() => store.readLiveState(main.sessionId)?.status === "completed", "initial complete");
const id = main.sessionId, base = `http://127.0.0.1:${server.address().port}`;
const out = join(store.APP_ROOT, "docs/design/chat-foundation"); mkdirSync(out, { recursive: true });
let browser, childId;
try {
  browser = await startTestChrome(); const { evaluate, cdp, waitFor, pause } = browser;
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    localStorage.setItem("clef.childTakeovers", JSON.stringify([${JSON.stringify(id)}]));
    window.__commands=[]; window.__holdSend=false; window.__holdStop=false;
    const fetchOriginal=window.fetch.bind(window);
    window.fetch=async(path,options={})=>{
      if(new URL(path,location.href).pathname==='/api/sessions/command'){
        const body=JSON.parse(options.body);window.__commands.push(body);
        if(window.__rejectSend&&body.type==='send'){window.__rejectSend=false;return new Response(JSON.stringify({ok:false,error:'fixture send rejected'}),{status:400,headers:{'Content-Type':'application/json'}});}
        if(window.__holdSend&&body.type==='send')return new Promise(resolve=>window.__releaseSend=()=>resolve(fetchOriginal(path,options)));
        if(window.__holdStop&&body.type==='stop')return new Response(JSON.stringify({ok:true,accepted:true,clientMessageId:body.clientMessageId}),{status:202,headers:{'Content-Type':'application/json'}});
      }
      return fetchOriginal(path,options);
    };` });
  await cdp("Page.navigate", { url: `${base}/?sessionId=${id}` });
  await waitFor("document.querySelector('#composer-hint [data-composer-menu]') && document.querySelector('#detail-stream .turn-group')");
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const input = (text) => evaluate(`(()=>{const n=document.getElementById('composer-input');n.focus();n.value=${JSON.stringify(text)};n.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const key = (key, extra = {}) => evaluate(`document.getElementById('composer-input').dispatchEvent(new KeyboardEvent('keydown',${JSON.stringify({ key, bubbles: true, cancelable: true, ...extra })}))`);
  const completed = (clientId) => until(() => journal(id).turns.some((t) => t.clientMessageId === clientId && t.status === "completed"), `completed ${clientId}`);
  const lastCommandId = () => evaluate("window.__commands.filter(c=>['send','resume'].includes(c.type)).at(-1).clientMessageId");
  const snapshot = async (name) => { await evaluate("document.fonts.ready.then(()=>true)"); await evaluate("document.getElementById('detail-scroll').scrollTop=document.getElementById('detail-scroll').scrollHeight"); await pause(50); const png = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); writeFileSync(join(out, name + ".png"), Buffer.from(png.data, "base64")); };
  const assertNotes = async () => assert(await evaluate("[...document.querySelectorAll('#detail-stream .turn-note')].every(n=>{const s=getComputedStyle(n);return !n.closest('button,a,[role=button]')&&s.cursor!=='pointer'&&s.backgroundColor==='rgba(0, 0, 0, 0)'&&s.borderTopWidth==='0px'})"), "turn notes are plain noninteractive text");
  const assertQueue = async () => assert(await evaluate("(()=>{const row=document.querySelector('#queue-list .queue-item'),bubble=row.querySelector('.queue-bubble'),r=row.getBoundingClientRect(),b=bubble.getBoundingClientRect(),s=getComputedStyle(bubble);return Math.abs(r.right-document.getElementById('detail-stream').getBoundingClientRect().right)<2&&Math.abs(b.right-r.right)<2&&b.left>r.left&&b.width<=r.width*.85+2&&s.borderTopStyle==='dashed'&&s.color!==s.backgroundColor&&row.querySelector('.queue-actions').textContent.replace(/\\s/g,'').includes('已排队·立即发送/编辑/移除')&&document.documentElement.scrollWidth<=innerWidth})()"), "queue uses a right-aligned subdued user bubble and inline actions without overflow");

  assert(await evaluate("document.getElementById('btn-composer-send').disabled && document.getElementById('btn-composer-send').getAttribute('aria-label')==='发送'"));
  assert(await evaluate("document.getElementById('composer-key-hint').textContent.includes('结果不会同步到主会话') && !document.getElementById('composer-input').disabled"));
  await input("即时显示的用户消息"); await evaluate("window.__holdSend=true");
  const immediate = await evaluate("(()=>{const start=performance.now();document.getElementById('composer-form').requestSubmit();return {elapsed:performance.now()-start,visible:[...document.querySelectorAll('#detail-stream .msg-user')].some(n=>n.textContent.includes('即时显示的用户消息')),input:document.getElementById('composer-input').value}})()");
  assert(immediate.visible && immediate.elapsed < 100, JSON.stringify(immediate)); assert.equal(immediate.input, "");
  await evaluate("window.__holdSend=false;window.__releaseSend()"); const first = await lastCommandId(); await completed(first);
  await waitFor("[...document.querySelectorAll('#detail-stream .msg-user')].filter(n=>n.textContent.includes('即时显示的用户消息')).length===1");
  assert(await evaluate("!document.querySelector('.composer-pending') && !document.getElementById('composer-input').placeholder.includes('二次确认')"));
  console.log("PASS chat optimism: first click/Enter, sub-session openness, <100ms bubble, immediate clearing and clientMessageId reconciliation");

  await input("失败后原文保留"); await evaluate("window.__rejectSend=true"); await click("#btn-composer-send");
  await waitFor("document.querySelector('#detail-stream .is-rejected [data-action=restore-command]')");
  assert(await evaluate("document.querySelector('#detail-stream .is-rejected').textContent.includes('fixture send rejected')"));
  await click('#detail-stream [data-action="restore-command"]'); assert.equal(await evaluate("document.getElementById('composer-input').value"), "失败后原文保留");
  await input("再次失败后显式重试"); await evaluate("window.__rejectSend=true"); await click("#btn-composer-send");
  // The first rejected bubble is still present, and D can log a read/attention
  // command after send. Await this specific send's rejection, not either bubble.
  await evaluate("window.__commands.push({type:'session-read',clientMessageId:'background-read-after-send'})");
  const rejectedId = await lastCommandId();
  const retrySelector = `#detail-stream [data-client-message-id="${rejectedId}"].is-rejected [data-action="retry-command"]`;
  await waitFor(`document.querySelector(${JSON.stringify(retrySelector)})`); await click(retrySelector);
  const retryId = await lastCommandId(); assert.notEqual(retryId, rejectedId); await completed(retryId);
  await waitFor(`!document.querySelector('#detail-stream [data-block-key="command:${rejectedId}"]')`);

  store.appendEvent(id, { type: "command.accepted", clientMessageId: "ui-before-launch", commandType: "send", content: { prompt: "已接受、进程尚未拉起", queued: false } });
  await waitFor("document.getElementById('btn-composer-send').dataset.command==='stop' && document.getElementById('detail-stream').textContent.includes('已接受、进程尚未拉起')");
  await input(""); await click("#btn-composer-send");
  await waitFor("document.getElementById('btn-composer-send').dataset.command==='resume' && !document.getElementById('btn-composer-send').disabled");
  assert.equal(journal(id).commands.find((c) => c.clientMessageId === "ui-before-launch").status, "rejected");

  await input("FIXTURE_GATE foundation queue and stop"); await key("Enter");
  await until(() => store.readLiveState(id)?.status === "running", "running fixture");
  await waitFor("document.getElementById('btn-composer-send').dataset.command==='stop'");
  assert(await evaluate("document.querySelectorAll('#detail-stream .live-status-row').length===1 && !document.querySelector('#detail-stream .turn-active-head .turn-duration-btn')"));
  await input("队列中需要编辑的消息"); assert.equal(await evaluate("document.getElementById('btn-composer-send').dataset.command"), "queue"); await key("Enter");
  await waitFor("document.querySelector('#detail-scroll #queue-list .queue-item') && !document.querySelector('#detail-composer #queue-list')");
  await click('#queue-list [data-action="queue-edit"]');
  await evaluate("(()=>{const n=document.querySelector('[data-queue-editor]');n.value='编辑后的排队内容';n.dispatchEvent(new Event('input',{bubbles:true}))})()"); await click('#queue-list [data-action="queue-save"]');
  await waitFor("document.getElementById('queue-list').textContent.includes('编辑后的排队内容') && !document.querySelector('[data-queue-editor]')");
  await assertQueue(); await snapshot("queue-light");
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await assertQueue(); await snapshot("queue-dark");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 600, height: 900, deviceScaleFactor: 2, mobile: false });
  await assertQueue(); await snapshot("queue-narrow");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await input("第二条稍后移除"); await key("Enter"); await waitFor("document.querySelectorAll('#queue-list .queue-item').length===2");
  await click('#queue-list .queue-item:last-child [data-action="queue-remove"]'); await waitFor("document.querySelectorAll('#queue-list .queue-item').length===1");
  // A live descendant proves that the one-click stop really cascades.
  const live = store.readLiveState(id);
  const child = await runner.startWorkerSession({ provider: "codex", cwd: root, prompt: "FIXTURE_GATE foundation child", taskIntent: "analysis", dispatchFrom: { sessionId: id, rootSessionId: store.getSessionMeta(id).rootSessionId, turnId: live.turnId } });
  assert(child.ok, child.error); childId = child.sessionId;
  await until(() => store.readLiveState(childId)?.status === "running", "child running");
  await input(""); const stopBefore = await evaluate("window.__commands.filter(c=>c.type==='stop').length");
  await key("Escape"); assert(await evaluate("document.getElementById('btn-composer-send').disabled && document.getElementById('btn-composer-send').dataset.command==='stopping'"));
  await key("Escape"); assert.equal(await evaluate("window.__commands.filter(c=>c.type==='stop').length"), stopBefore + 1);
  await until(() => store.readLiveState(id)?.status === "interrupted" && store.readLiveState(childId)?.status === "interrupted", "cascade interrupted");
  await waitFor("document.getElementById('detail-stream').textContent.includes('已停止（含 1 个子会话）')");
  await assertNotes();
  assert((await (await fetch(`${base}/api/session?id=${id}`)).json()).session.collaborationTurns.some((t) => t.stoppedDescendants === 1));
  assert(journal(id).queuePaused); assert.equal(store.readQueuedMessages(id).length, 1);
  await waitFor("document.getElementById('btn-composer-send').dataset.command==='resume' && !document.getElementById('btn-composer-send').disabled");
  await click("#btn-composer-send"); assert.equal(await evaluate("document.querySelectorAll('#detail-stream .resume-label').length"), 0, "queue-only resume has no optimistic turn");
  await until(() => calls().some((c) => c.session === id && c.prompt.includes("编辑后的排队内容")), "resume queued prompt");
  await until(() => store.readLiveState(id)?.status === "completed", "queue resumed");
  assert.equal(store.readLiveState(childId).status, "interrupted"); assert.equal(calls().filter((c) => c.session === childId).length, 1);
  const queueResume = journal(id).commands.find((c) => c.content.resumeQueue);
  assert(queueResume && !journal(id).turns.some((t) => t.clientMessageId === queueResume.clientMessageId));
  await waitFor("!document.querySelector('#detail-stream .resume-label') && !document.querySelector('#queue-list .queue-item')");
  console.log("PASS composer/queue: idle/send/queue/stop/stopping/resume, Esc, edit/remove in stream, pause/resume, cascaded stop receipt and children remain stopped");

  await input("FIXTURE_GATE bounded stopping"); await key("Enter"); await until(() => store.readLiveState(id)?.status === "running", "timeout fixture");
  await input(""); await evaluate("window.__holdStop=true"); await click("#btn-composer-send");
  assert(await evaluate("document.getElementById('btn-composer-send').disabled"));
  await evaluate("window.__realNow=Date.now;Date.now=()=>window.__realNow()+10001;document.getElementById('composer-input').dispatchEvent(new Event('input',{bubbles:true}))");
  assert(await evaluate("!document.getElementById('btn-composer-send').disabled && document.getElementById('btn-composer-send').dataset.command==='stop'"));
  await evaluate("window.__holdStop=false"); await click("#btn-composer-send"); await evaluate("Date.now=window.__realNow");
  await until(() => store.readLiveState(id)?.status === "interrupted", "timeout retry stopped");

  await waitFor("document.getElementById('btn-composer-send').dataset.command==='resume' && !document.getElementById('btn-composer-send').disabled");
  await input("停止后输入新内容即可发送"); assert.equal(await evaluate("document.getElementById('btn-composer-send').dataset.command"), "send");
  await click("#btn-composer-send"); await completed(await lastCommandId());

  const early = "ui-early-resume";
  store.upsertSessionMeta(early, { provider: "codex", cwd: root, status: "interrupted", sessionRole: "worker", rootSessionId: early, permissionMode: "auto" });
  store.writeLiveState(early, { sessionId: early, provider: "codex", turnId: "old", status: "interrupted" });
  store.appendEvent(early, { type: "turn_start", turnId: "old", prompt: "没有原生会话时重放原始提问" }); store.appendEvent(early, { type: "turn_complete", turnId: "old", status: "interrupted" });
  await cdp("Page.navigate", { url: `${base}/?sessionId=${early}` });
  await waitFor("document.readyState==='complete' && document.getElementById('btn-composer-send')?.dataset.command==='resume'");
  await click("#btn-composer-send");
  await until(() => store.readLiveState(early)?.status === "completed", "early resume");
  assert(!calls().find((c) => c.session === early).args.includes("resume"));
  assert(calls().find((c) => c.session === early).prompt.includes("没有原生会话时重放原始提问"));
  await waitFor("document.querySelector('#detail-stream .resume-label')");
  assert.equal(await evaluate("document.querySelector('#detail-stream .resume-label').textContent"), "↻ 继续"); await assertNotes();
  const turn = journal(early).turns.at(-1);
  store.appendEvent(early, { type: "turn_complete", turnId: turn.turnId, status: "completed", finalMessage: "Sandbox denied: this path is not writable.", durationMs: 1500 });
  await waitFor("document.querySelector('#detail-stream [data-action=sandbox-retry]')");
  const bubblesBeforeRetry = await evaluate("document.querySelectorAll('#detail-stream .msg-user').length");
  await evaluate("window.__holdSend=true"); await click('#detail-stream [data-action="sandbox-retry"]');
  assert.equal(await evaluate("document.querySelectorAll('#detail-stream .msg-user').length"), bubblesBeforeRetry, "pending escalation does not repeat the user bubble");
  const retryState = await evaluate("({retry:document.querySelector('#detail-stream .retry-label')?.textContent,access:document.querySelector('#detail-stream .turn-access-label')?.textContent,command:window.__commands.at(-1)?.type})");
  assert(retryState.retry?.includes('以完全访问重试') && retryState.access === '本轮完全访问' && retryState.command === 'send', JSON.stringify(retryState)); await assertNotes();
  await evaluate("window.__holdSend=false;window.__releaseSend()");
  await until(() => journal(early).turns.at(-1).permissionMode === "full-access" && journal(early).turns.at(-1).status === "completed", "one-turn escalation");
  assert.equal(store.getSessionMeta(early).sessionPermissionMode, "ask");
  await waitFor("document.querySelector('[data-composer-menu=permission]').textContent.includes('请求批准')");
  await waitFor("document.querySelector('#detail-meta .meta-perm-chip').textContent==='请求批准' && document.querySelector('#detail-stream .turn-access-label')");
  assert.equal(await evaluate("document.querySelectorAll('#detail-stream .msg-user').length"), bubblesBeforeRetry, "completed escalation keeps one original user bubble");
  assert.equal(await evaluate("document.querySelectorAll('#detail-stream .retry-label').length"), 1);
  assert.equal(await evaluate("document.querySelectorAll('#detail-stream .turn-access-label').length"), 1); await assertNotes();
  await snapshot("chat-light");
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }); await snapshot("chat-dark");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 600, height: 900, deviceScaleFactor: 2, mobile: false });
  assert(await evaluate("document.documentElement.scrollWidth<=innerWidth && document.body.scrollWidth<=innerWidth")); await snapshot("chat-narrow");
  const app = readFileSync(new URL("../monitor/app.js", import.meta.url), "utf8"), source = app.match(/function formatChatDuration\(ms\) \{[\s\S]*?\n  \}/)[0];
  const format = vm.runInNewContext(`(${source})`);
  assert.deepEqual([format(12000), format(185000), format(3720000)], ["12 秒", "3 分 05 秒", "1 小时 02 分"]);
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS stopped/permissions/status: bounded 10s stopping, original-prompt replay, resume tag, one-turn turbo, automatic default, real signal status, duration format, light/dark/narrow");
} finally {
  browser?.close(); for (const sid of [id, childId].filter(Boolean)) if (store.isTurnActive(store.readLiveState(sid), store.getSessionMeta(sid)).active) runner.interruptSession(sid);
  server.closeAllConnections(); await new Promise((r) => server.close(r));
}
