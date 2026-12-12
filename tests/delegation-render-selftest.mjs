#!/usr/bin/env node
/** P2 local-file UI replay. Full command/SSE integration is delegation-ui-selftest. */
import assert from "node:assert/strict";
import os from "node:os";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import { installFakeClis } from "./fixtures/environment.mjs";
import { startPipeChrome } from "./fixtures/chrome-pipe.mjs";

const root = mkdtempSync(join(os.tmpdir(), "clef-p2-render-"));
os.homedir = () => root;
syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, "codex"), CLEF_CODEX_HOME: join(root, "codex"), BRIDGE_CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"), AGENT_BRIDGE_PORT: "49091", CLEF_SESSION_ID: "", CLEF_ROOT_ID: "", CLEF_TURN_ID: "", CLEF_SESSION_HOST: "", CLEF_HOST_GENERATION: "", AGENT_BRIDGE_ROLE: "", CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root);
const store = await import("../core/store.mjs");
store.writeSettings({ providers: Object.fromEntries(["codex", "claude", "opencode", "antigravity", "pi", "dsh"].map(id => [id, { enabled: true, permissionMode: id === "opencode" ? "full-access" : "ask" }])), customProviders: [{ id: "replay-proxy", name: "ocgo", defaultDriver: "codex", protocol: "openai-responses", baseUrl: "https://fixture.invalid", apiKey: "fixture-only", models: [{ id: "deepseek-v4.1-flash" }] }] });
const { server, buildSessionsList, buildSingleDetail } = await import("../monitor/server.mjs");
// Invoke read-only HTTP handlers in memory. No socket or alternate product API.
const get = url => new Promise((resolve, reject) => {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.writeHead = (status, headers) => { res.statusCode = status; res.headers = headers; return res; };
  res.end = body => { res.emit("finish"); try { assert.equal(res.statusCode, 200); resolve(JSON.parse(String(body))); } catch (error) { reject(error); } };
  const req = new EventEmitter();
  Object.assign(req, { method: "GET", url, headers: { host: "127.0.0.1:49091" }, socket: { remoteAddress: "127.0.0.1" } });
  Promise.resolve(server.listeners("request")[0](req, res)).catch(reject);
});
const parentId = "replay-parent", childId = "replay-child", prompt = "写一个 hello2.txt", work = join(root, "原创便签");
mkdirSync(work);
store.upsertSessionMeta(parentId, { provider: "codex", cwd: work, title: "原创委派主会话", sessionRole: "master", masterSessionId: parentId, rootSessionId: parentId, masterCaller: "desktop", status: "completed", permissionMode: "ask" });
const empty = (await buildSingleDetail(parentId)).session;
store.upsertSessionMeta(childId, { provider: "opencode", cwd: work, title: "原创便签", sessionRole: "worker", masterSessionId: parentId, rootSessionId: parentId, masterCaller: "codex", status: "completed", permissionMode: "full-access", permissionSource: "settings-default", lastFinalMessage: "已写入 hello2.txt，内容为 Clef 你好。" });
store.appendEvent(childId, { type: "turn_start", turnId: "child-turn", prompt, permissionMode: "full-access" });
store.appendEvent(childId, { type: "turn_complete", turnId: "child-turn", status: "completed", finalMessage: "已写入 hello2.txt，内容为 Clef 你好。" });
store.appendEvent(parentId, { type: "command.accepted", clientMessageId: "replay-command", commandType: "delegate", content: { prompt, delegation: { provider: "opencode", customProviderId: "", name: "OpenCode", token: "opencode" } } });
store.appendEvent(parentId, { type: "command.delivered", clientMessageId: "replay-command", result: { ok: true, childSessionId: childId } });
const result = (await buildSingleDetail(parentId)).session;
assert.equal(result.turns.length, 0);
assert.equal(result.delegations[0].summary, "已写入 hello2.txt，内容为 Clef 你好。");
store.appendEvent(parentId, { type: "turn_start", turnId: "parent-turn", prompt: "让 OpenCode 完成原创便签", permissionMode: "ask" });
store.appendEvent(parentId, { type: "turn_complete", turnId: "parent-turn", status: "completed", finalMessage: "正在等待你的权限确认。" });
store.appendEvent(parentId, { type: "approval.requested", turnId: "parent-turn", approvalId: "elevation-replay", source: "delegation", permissionMode: "full-access", tool: "clef.delegate", input: { title: "原创便签", provider: "opencode", permissionMode: "full-access" }, reason: "主会话为请求批准，子会话请求完全访问权限" });
const elevation = (await buildSingleDetail(parentId)).session;
const responses = Object.fromEntries(await Promise.all(["/api/providers", "/api/settings", "/api/models", "/api/bridge-info", "/api/integrations", "/api/health"].map(async p => [p, await get(p)])));
responses["/api/sessions"] = buildSessionsList({ source: "bridge" });
responses["/api/project-info"] = { name: "原创项目", cwd: root, root };
responses["/api/project-files"] = { files: [] };
const design = process.env.CLEF_SMOKE_ISOLATED_HOME === "1" ? root : join(store.APP_ROOT, "docs/design");
const out = join(design, "delegation-p2"), src = join(out, "src");
mkdirSync(src, { recursive: true });
const bootstrap = `
  window.__replay={responses:${JSON.stringify(responses)},empty:${JSON.stringify(empty)},result:${JSON.stringify(result)},elevation:${JSON.stringify(elevation)},commands:[]};
  window.__detail=window.__replay.empty;
  window.__publish=detail=>{window.__detail=detail;const turns=detail.turns||[];const{turns:_,...patch}=detail;window.__source?.dispatchEvent(new MessageEvent('projection',{data:JSON.stringify({sessionId:detail.sessionId,reset:true,patch,turns,turnOrder:turns.map(t=>t.turnId),etag:crypto.randomUUID()})}));};
  window.EventSource=class extends EventTarget{constructor(){super();window.__source=this;this.readyState=0;setTimeout(()=>{this.readyState=1;this.onopen?.(new Event('open'));},0)}close(){this.readyState=2}};
  window.fetch=async(path,options={})=>{
    const url=new URL(path,location.href),p=url.pathname;
    if(p==='/api/session')return new Response(JSON.stringify({session:window.__detail,etag:'replay-detail'}));
    if(p==='/api/sessions/command'){
      const body=JSON.parse(options.body);window.__replay.commands.push(body);
      if(body.type==='delegate'){
        const detail=structuredClone(window.__replay.result);detail.commands[0].clientMessageId=body.clientMessageId;detail.delegations[0].clientMessageId=body.clientMessageId;detail.delegations[0].prompt=body.prompt;
        setTimeout(()=>window.__publish(detail),30);
      }else if(body.type==='approve'){const detail=structuredClone(window.__detail);detail.pendingApprovals=[];for(const t of detail.turns)for(const a of t.approvals||[])a.status='resolved';setTimeout(()=>window.__publish(detail),0);}
      return new Response(JSON.stringify({ok:true,accepted:true,clientMessageId:body.clientMessageId}));
    }
    if(p==='/api/cli-auth')return new Response(JSON.stringify({ok:true,auth:{available:true,authenticated:true}}));
    return new Response(JSON.stringify(window.__replay.responses[p]||{ok:true,catalog:{}}));
  };`;
const script = text => `<script>${text.replaceAll("</script", "<\\/script")}</script>`;
const logo = `data:image/png;base64,${readFileSync(join(store.APP_ROOT, "monitor/favicon.png")).toString("base64")}`;
const html = readFileSync(join(store.APP_ROOT, "monitor/index.html"), "utf8")
  .replace('<link rel="stylesheet" href="/styles.css" />', `<style>${readFileSync(join(store.APP_ROOT, "monitor/styles.css"), "utf8")}</style>`)
  .replace('<link rel="stylesheet" href="/composer-menus.css" />', `<style>${readFileSync(join(store.APP_ROOT, "monitor/composer-menus.css"), "utf8")}</style>`)
  .replace('<link rel="stylesheet" href="/turn-content.css" />', `<style>${readFileSync(join(store.APP_ROOT, "monitor/turn-content.css"), "utf8")}</style>`)
  .replace('<script src="/vendor/prism.min.js" data-manual></script>', () => script(readFileSync(join(store.APP_ROOT, "monitor/vendor/prism.min.js"), "utf8")).replace("<script>", "<script data-manual>"))
  .replace('<script src="/turn-content.js"></script>', () => script(readFileSync(join(store.APP_ROOT, "monitor/turn-content.js"), "utf8")))
  .replace('<script src="/composer-menus.js"></script>', () => script(readFileSync(join(store.APP_ROOT, "monitor/composer-menus.js"), "utf8")))
  .replace('<script src="/attachments.js"></script>', () => script(readFileSync(join(store.APP_ROOT, "monitor/attachments.js"), "utf8")))
  .replaceAll('"/favicon.png"', JSON.stringify(logo))
  .replace('<script src="/app.js"></script>', script(bootstrap) + script(readFileSync(join(store.APP_ROOT, "monitor/app.js"), "utf8")));
const page = join(src, "render-replay.html");
writeFileSync(page, html);
let browser;
const screenshots = [];
try {
  browser = await startPipeChrome();
  const { cdp, evaluate, waitFor } = browser;
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await cdp("Page.navigate", { url: pathToFileURL(page).href + "?sessionId=" + parentId });
  await waitFor("document.querySelector('[data-composer-menu=permission]')&&window.__source?.readyState===1");
  const input = (id, value) => evaluate(`(()=>{const n=document.getElementById(${JSON.stringify(id)});n.focus();n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const key = (id, value) => evaluate(`document.getElementById(${JSON.stringify(id)}).dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(value)},bubbles:true,cancelable:true}))`);
  const capture = async name => {
    for (const [theme, width] of [["light", 1440], ["dark", 1440], ["light", 390]]) {
      await cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 2, mobile: false });
      await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await evaluate("document.fonts.ready.then(()=>true)");
      // CDP acknowledges the viewport before dispatching resize to the page.
      await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      assert(await evaluate("document.documentElement.scrollWidth<=innerWidth"), name + " overflow");
      if (name.includes("mention")) assert(await evaluate("(()=>{const r=document.getElementById('delegation-mention-menu').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth})()"), name + " menu bounds");
      const png = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      const file = `${name}-${width === 390 ? "narrow" : theme}.png`;
      writeFileSync(join(out, file), Buffer.from(png.data, "base64")); screenshots.push(file);
      if (name === "delegation-elevation") {
        const previous = join(design, "delegation-p3");
        mkdirSync(previous, { recursive: true });
        writeFileSync(join(previous, file), Buffer.from(png.data, "base64"));
      }
    }
  };
  await input("composer-input", "@");
  await waitFor("document.querySelectorAll('#delegation-mention-menu [role=option]').length===7");
  await capture("composer-mention");
  await key("composer-input", "ArrowDown"); await key("composer-input", "Tab");
  assert.equal(await evaluate("document.querySelector('#composer-references .is-route .composer-reference-label').textContent"), "@Claude Code");
  await evaluate("document.querySelector('#composer-references [data-remove-reference]').click()");
  await input("composer-input", "@opencode 写一个 hello2.txt");
  assert.equal(await evaluate("document.getElementById('btn-composer-send').dataset.command"), "delegate");
  await evaluate("document.getElementById('composer-form').requestSubmit()");
  await waitFor("document.querySelector('.delegation-summary')");
  assert.equal(await evaluate("document.querySelectorAll('#detail-stream .turn-group').length"), 0);
  assert.equal(await evaluate("window.__replay.commands.find(c=>c.type==='delegate').prompt"), prompt);
  assert((await evaluate("document.querySelector('.delegation-card').textContent")).includes("完全访问权限 · 设置默认"));
  await capture("delegation-result");
  console.log("PASS P2 local-page replay: keyboard @ selection, instant direct card, exact prompt, no model bubble, default tier and completed summary");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await evaluate("document.getElementById('btn-new-session').click()");
  await waitFor("!document.getElementById('detail-new-chat').classList.contains('hidden')");
  await input("new-prompt", "@ocg");
  await waitFor("document.querySelectorAll('#delegation-mention-menu [role=option]').length===1");
  await capture("new-chat-mention");
  await key("new-prompt", "Enter");
  assert.equal(await evaluate("document.querySelector('#new-references .is-route .composer-reference-label').textContent"), "@ocgo");
  assert.equal(await evaluate("document.getElementById('new-prompt').value"), "");
  console.log("PASS P2 local-page new-chat picker: enabled proxy, Enter selects instead of submitting, light/dark/narrow screenshots");
  await evaluate("document.getElementById('btn-close-new-session').click();window.__publish(window.__replay.elevation)");
  await waitFor("document.querySelector('#composer-approvals .approval-card')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#composer-approvals .approval-actions button')].map(n=>n.textContent)"), ["允许", "拒绝"]);
  await capture("delegation-elevation");
  await evaluate("document.querySelector('#composer-approvals [data-decision=once]').click()");
  await waitFor("!document.querySelector('#composer-approvals .approval-card')");
  assert.deepEqual(browser.exceptions, []);
  writeFileSync(join(out, "render-checks.json"), JSON.stringify({ passed: true, mode: "local-file UI replay; not live API/SSE integration", screenshots, exceptions: 0 }, null, 2) + "\n");
  console.log("PASS P3 local-page binary elevation: exactly allow/deny, resolution collapses card; twelve PNGs and no script exceptions");
} finally { browser?.close(); }
