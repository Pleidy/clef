#!/usr/bin/env node
/** Phase C finishing: real timing boundaries, auto workspace policy and modal shade. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { installResidentClis } from "./fixtures/resident-environment.mjs";
import { startTestChrome } from "./fixtures/chrome.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-c-finishing-"));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"), CLEF_CODEX_HOME: join(root, "codex"), BRIDGE_CODEX_HOME: join(root, "codex"), CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", CLEF_SESSION_HOST: "", AGENT_BRIDGE_ROLE: "", CLEF_UPDATER_DISABLED: "1" });
installResidentClis(root, { all: true });
const reservation = createServer(); await new Promise((r) => reservation.listen(0, "127.0.0.1", r)); process.env.AGENT_BRIDGE_PORT = String(reservation.address().port); await new Promise((r) => reservation.close(r));
const store = await import("../core/store.mjs"), runner = await import("../core/runner.mjs"), runtime = await import("../core/session-runtime.mjs");
const { submitSessionCommand } = await import("../core/session-commands.mjs"), { cliAuth } = await import("../core/cli-auth.mjs");
const { approvalCommandText, classifyToolOperation, evaluateApproval } = await import("../core/policy.mjs");
const work = join(root, "project"), outside = join(root, "outside"); mkdirSync(work); mkdirSync(outside); mkdirSync(join(work, "sub")); symlinkSync(outside, join(work, "external"));
writeFileSync(join(work, "changed.txt"), "before\n"); writeFileSync(join(work, "notes.txt"), "notes\n");
store.writeSettings({ providers: Object.fromEntries(["opencode", "pi", "codex"].map((id) => [id, { enabled: true, modelProfiles: [{ id: "default", alias: "默认", model: "fixture-model", effort: "high", permissionMode: "auto", guardrails: { enabled: false, text: "" } }] }])) });
const { server } = await import("../monitor/server.mjs"); await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, label, timeout = 30000) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await sleep(10); } throw Error(label); };
const journal = store.readSessionCommands, events = (id) => readFileSync(store.eventsPath(id), "utf8").trim().split("\n").map(JSON.parse);
const complete = async (id, cid) => { await until(() => journal(id).turns.some((turn) => turn.clientMessageId === cid && turn.status === "completed") && store.readLiveState(id)?.status === "completed", "turn completed"); };
const start = async (provider, prompt = "initial") => { const result = await runner.startWorkerSession({ provider, cwd: work, prompt, role: "master", taskIntent: "analysis" }); assert(result.ok, result.error); await until(() => store.readLiveState(result.sessionId)?.status === "completed", "initial completed"); return result.sessionId; };
const send = async (id, prompt, extra = {}) => { const clientMessageId = crypto.randomUUID(); const result = await submitSessionCommand({ sessionId: id, type: "send", prompt, clientMessageId, ...extra }); assert(result.ok, result.error); return clientMessageId; };
const reply = async (id, prompt, extra = {}) => { const cid = await send(id, prompt, extra); await complete(id, cid); return cid; };
const decide = async (id, decision = "deny") => { const approval = journal(id).turns.at(-1).approvals.find((a) => a.status === "pending"); assert(approval); const r = await submitSessionCommand({ sessionId: id, type: "approve", approvalId: approval.approvalId, decision }, { waitForDispatch: true }); assert(r.ok, r.error); };
const out = join(store.APP_ROOT, "docs/design/chat-coverage/third-acceptance"); mkdirSync(out, { recursive: true });
let browser, storm;
const report = { passed: false, startIntervals: {}, screenshots: [] };
try {
  for (const transport of ["acp", "rpc"]) {
    const allowed = (tool, input, params) => evaluateApproval("auto", tool, input, { cwd: work, transport, params }).allowed;
    assert(allowed("Bash", { command: "ls -la; cat notes.txt" }));
    assert(allowed("Read", { path: join(outside, "read.txt") }));
    assert(allowed("Edit", { path: join(work, "notes.txt") }));
    assert(allowed("Bash", { command: "cd sub && printf ok > ../notes.txt" }));
    assert(allowed("Bash", { command: "git status 2>/dev/null" }));
    assert(allowed("Bash", { command: "printf 'https://example.com' > notes.txt" }));
    assert(allowed("Bash", { command: `cp ${join(outside, "read.txt")} notes.txt` }));
    assert(!allowed("Edit", { path: join(outside, "write.txt") }));
    assert(!allowed("Edit", { path: join(work, "external/write.txt") }));
    assert(!allowed("Bash", { command: "printf no > ../outside/write.txt" }));
    assert(!allowed("Bash", { command: "curl https://fixture.invalid" }));
    assert(!allowed("Bash", { command: "ls" }, { toolCall: { _meta: { riskLevel: "high" } } }));
  }
  const prefix = "export CI=true DEBIAN_FRONTEND=noninteractive GIT_TERMINAL_PROMPT=0 GIT_EDITOR=:; ";
  assert.equal(approvalCommandText(prefix + "ls -la; cat notes.txt"), "ls -la; cat notes.txt");
  assert.equal(approvalCommandText("export LD_PRELOAD=unknown; ls"), "export LD_PRELOAD=unknown; ls");
  assert(classifyToolOperation("Bash", { command: prefix + "git reset --hard" }).risk);
  console.log("PASS workspace policy: local commands/edits and reads allowed; external writes, network, native high-risk ask; prefixed risk detection preserved");

  for (const provider of ["opencode", "pi"]) {
    const id = await start(provider);
    for (const kind of ["READ", "EDIT", "COMMAND"]) {
      await reply(id, `AUTO_${kind}`);
      const approval = journal(id).turns.at(-1).approvals[0]; assert(approval.automatic); assert.equal(approval.decision, "once");
    }
    for (const kind of ["NETWORK", "OUTSIDE", "RISK"]) {
      const cid = await send(id, `AUTO_${kind}`); await until(() => journal(id).turns.at(-1)?.approvals?.some((a) => a.status === "pending" && !a.automatic), "elevated approval"); await decide(id); await complete(id, cid);
    }
    for (const [permissionMode, kind] of [["ask", "NETWORK"], ["auto-review", "RISK"]]) {
      const cid = await send(id, `AUTO_${kind}`, { permissionMode }); await until(() => journal(id).turns.at(-1)?.approvals?.some((a) => a.status === "pending" && !a.automatic), "non-auto confirmation"); await decide(id); await complete(id, cid);
    }
    await reply(id, "AUTO_NETWORK", { permissionMode: "turbo" }); assert(journal(id).turns.at(-1).approvals[0].automatic);
    await reply(id, "DENY hard command"); assert.equal(journal(id).turns.at(-1).approvals[0].decision, "once");
  }
  console.log("PASS ACP/pi host approvals: auto local operations resolve without cards; network/outside/high-risk and non-auto modes retain interactive cards; full access skips risk interception");

  for (const provider of ["opencode", "pi", "codex"]) {
    if (provider === "pi") process.env.CLEF_C_SLOW_IDLE = "1";
    const id = await start(provider), pid = runtime.hosts()[id].cliPid;
    process.env.CLEF_FIXTURE_PROBE_DELAY_MS = "2000";
    const intervals = [];
    for (let i = 0; i < 4; i++) {
      const previousTurn = store.readLiveState(id).turnId;
      await until(() => events(id).some(e => e.type === "host.finish_timing" && e.turnId === previousTurn), "resident host ready for a warm reply");
      cliAuth.clearCache(provider);
      const cid = await reply(id, `warm reply ${i}`), log = events(id), accepted = log.find((event) => event.type === "command.accepted" && event.clientMessageId === cid), started = log.find((event) => event.type === "turn_start" && event.clientMessageId === cid);
      intervals.push(started.ts - accepted.ts);
      assert(intervals.at(-1) < 200, JSON.stringify({ provider, intervals }));
      assert.equal(runtime.hosts()[id].cliPid, pid);
      assert(log.find((event) => event.type === "host.dispatch_timing" && event.clientMessageId === cid).reusedHost);
    }
    report.startIntervals[provider] = intervals;
    delete process.env.CLEF_FIXTURE_PROBE_DELAY_MS; delete process.env.CLEF_C_SLOW_IDLE;
  }
  console.log(`PASS resident dispatch timing: expired 2s version probes skipped, slow idle RPC off delivery path, accepted→turn_start <200ms ${JSON.stringify(report.startIntervals)}`);

  const id = await start("opencode"), held = await send(id, "HOLD stop UI");
  await until(() => journal(id).turns.at(-1)?.clientMessageId === held && store.readLiveState(id)?.status === "running", "held turn");
  browser = await startTestChrome(); const { cdp, evaluate, waitFor } = browser;
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `window.__streams=[];const Native=window.EventSource;window.EventSource=class extends Native{constructor(url){super(url);window.__streams.push(this)}};new MutationObserver(()=>{if(window.__stopAt&&document.getElementById('btn-composer-send')?.dataset.command==='resume'&&!window.__resumeAt)window.__resumeAt=Date.now()}).observe(document,{subtree:true,attributes:true,childList:true});window.confirm=()=>{throw Error('native confirm forbidden')}` });
  await cdp("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/?sessionId=${id}` });
  await waitFor("window.__streams.at(-1)?.readyState===1&&document.getElementById('btn-composer-send').dataset.command==='stop'");
  // Continuous unrelated notifications reproduced the old trailing-debounce delay.
  storm = setInterval(() => store.sessionChanges.emit("change", "other-session"), 5);
  await evaluate("window.__stopAt=Date.now();document.getElementById('btn-composer-send').click()");
  await until(() => journal(id).turns.at(-1)?.status === "interrupted", "server stopped");
  await waitFor("window.__resumeAt");
  const completedAt = events(id).findLast((event) => event.type === "turn_complete").ts;
  report.stopUiAfterCompletionMs = await evaluate(`window.__resumeAt-${completedAt}`);
  // Allow for hosted runner scheduling while keeping the UI faster than the 500 ms click cooldown.
  assert(report.stopUiAfterCompletionMs < (process.env.CI ? 500 : 200), JSON.stringify(report));
  assert(await evaluate("document.getElementById('btn-composer-send').dataset.command==='resume'"));
  clearInterval(storm); storm = null;
  await waitFor("!document.getElementById('btn-composer-send').disabled");
  console.log(`PASS stop/SSE latency: resume visible ${report.stopUiAfterCompletionMs}ms after durable interruption during continuous notification traffic; 500ms click cooldown remains separate`);

  const prefixCid = await send(id, "AUTO_PREFIX");
  await waitFor("document.querySelector('#composer-approvals .approval-command-details')");
  assert.equal(await evaluate("document.querySelector('#composer-approvals .approval-command').textContent"), "curl https://fixture.invalid");
  assert(await evaluate("document.querySelector('#composer-approvals .approval-command-details pre').textContent.startsWith('export CI=true')"));
  await evaluate("document.querySelector('#composer-approvals [data-decision=deny]').click()"); await complete(id, prefixCid);
  await reply(id, "WRITE files"); await waitFor("document.querySelector('.turn-diff')");
  await evaluate("document.querySelector('.turn-diff>summary').click()"); await waitFor("document.querySelector('.file-diff .diff-code')");
  const capture = async (theme) => { await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }); await sleep(80); const shot = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); const name = `shade-${theme}.png`; writeFileSync(join(out, name), Buffer.from(shot.data, "base64")); report.screenshots.push(name); };
  await evaluate("document.querySelector('.diff-undo').click()"); await waitFor("document.getElementById('restore-confirm-dialog').open");
  assert(await evaluate("(()=>{const s=document.getElementById('restore-confirm-shade'),b=s.getBoundingClientRect();return !s.classList.contains('hidden')&&b.width===innerWidth&&b.height===innerHeight&&getComputedStyle(s).backgroundColor!=='rgba(0, 0, 0, 0)'})()"));
  await capture("light"); await capture("dark");
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: 12, y: 12, button: "left", clickCount: 1 }); await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: 12, y: 12, button: "left", clickCount: 1 });
  await waitFor("!document.getElementById('restore-confirm-dialog').open&&document.getElementById('restore-confirm-shade').classList.contains('hidden')");
  assert.equal(readFileSync(join(work, "changed.txt"), "utf8"), "after\nadded\n");
  await evaluate("document.querySelector('.diff-undo').click()"); await waitFor("document.getElementById('restore-confirm-dialog').open");
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }); await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await until(() => { try { return readFileSync(join(work, "changed.txt"), "utf8") === "before\n"; } catch (e) { if (e.code === "ENOENT") return false; throw e; } }, "undo file restored"); // git restore replaces files (unlink + write)
  await waitFor("document.querySelector('.turn-diff').open&&document.querySelector('.turn-diff').textContent.includes('已撤销')");
  assert.deepEqual(browser.exceptions, []); report.passed = true; writeFileSync(join(out, "selftest-checks.json"), JSON.stringify(report, null, 2) + "\n");
  console.log("PASS approval display and modal shade: actual command plus expandable raw prefix, visible light/dark overlay, backdrop cancels, Enter restores files and preserves expanded card");
} finally {
  clearInterval(storm); delete process.env.CLEF_FIXTURE_PROBE_DELAY_MS; delete process.env.CLEF_C_SLOW_IDLE;
  browser?.close(); for (const host of Object.values(runtime.hosts())) runtime.hostControl(host.sessionId, { type: "shutdown" });
  await until(() => Object.values(runtime.hosts()).every((host) => !runtime.isHostPid(host.pid, host.sessionId)), "hosts closed");
  const supervisor = store.readJsonSafe(join(runtime.HOSTS_DIR, "supervisor.json"), {}); if (store.isPidAlive(supervisor.pid)) process.kill(supervisor.pid, "SIGTERM");
  server.closeAllConnections(); await new Promise((r) => server.close(r));
}
