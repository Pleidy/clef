#!/usr/bin/env node
/** Real browser v9 UI flows/screenshots; temporary server, fake CLIs and fictional data only. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { installFakeClis } from "./fixtures/environment.mjs";
import { startTestChrome } from "./fixtures/chrome.mjs";
import { v9Profiles, v9Models, seedV9Sessions, v9MasterId as masterId, v9ExternalId as externalId, v9ProxyId as proxyId } from "./fixtures/ui-v9-demo.mjs";
const root = mkdtempSync(join(os.tmpdir(), "clef-v9-ui-")), project = join(root, "Clef");
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, ".clef"), CODEX_HOME: join(root, ".codex"), CLEF_CODEX_HOME: join(root, "codex-home"), BRIDGE_CODEX_HOME: join(root, "codex-home"), CLAUDE_CONFIG_DIR: join(root, ".claude"), CLEF_UPDATER_DISABLED: "1" });
installFakeClis(root); mkdirSync(project); execFileSync("git", ["init", "-q", project]);
const reservation = createServer(); await new Promise((r) => reservation.listen(0, "127.0.0.1", r));
process.env.AGENT_BRIDGE_PORT = String(reservation.address().port); await new Promise((r) => reservation.close(r));
const store = await import("../core/store.mjs"), { PROVIDER_IDS, getAdapter } = await import("../adapters/index.mjs");
const claudeProfiles = [
  { ...v9Profiles[0], model: "sonnet", effort: "medium", permissionMode: "accept-edits" },
  { ...v9Profiles[2], model: "opus", effort: "max" },
  { ...v9Profiles[1], model: "opus", effort: "high" },
];
store.writeSettings({ providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { enabled: !["pi", "dsh"].includes(id), modelProfiles: id === "claude" ? claudeProfiles : v9Profiles }])), customProviders: [{ id: proxyId, name: "opencodego", protocol: "openai-responses", defaultDriver: "codex", baseUrl: "https://api.opencodego.example/v1", apiKey: "fixture-only-key", modelProfiles: [v9Profiles[0], v9Profiles[1]], models: v9Models }] });
seedV9Sessions(store, project);
const { prepareWorkerCommand } = await import("../core/launch-context.mjs");
for (const mode of ["new", "resume", "fork"]) {
  const proxyCommand = await prepareWorkerCommand(getAdapter("codex"), { provider: "codex", customProviderId: proxyId,
    mode, nativeSessionId: "fixture-native", model: v9Models[0].id, fast: true, prompt: "fixture", cwd: project },
  { parentEnv: {}, checkSettingsMode() {}, run: async () => ({ stdout: "fixture" }) });
  assert(!proxyCommand.cmdSpec.args.some((arg) => arg.startsWith("service_tier=")), `${mode}: Codex proxy omits service_tier`);
}
const { server } = await import("../monitor/server.mjs");
await new Promise((r) => server.listen(Number(process.env.AGENT_BRIDGE_PORT), "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const out = process.env.CLEF_SMOKE_ISOLATED_HOME === "1" ? join(root, "screenshots") : fileURLToPath(new URL("../docs/design/ui-v9/implementation/", import.meta.url)); mkdirSync(out, { recursive: true });
let browser;
try {
  browser = await startTestChrome(); const { cdp, evaluate, waitFor, pause } = browser;
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.webkit={messageHandlers:{agentBridge:{postMessage:async action=>action.action==='getLaunchAtLogin'?{enabled:false}:null}}};
    window.EventSource=undefined; window.__v9Turns={}; window.__v9Requests=[];window.__v9Held=[];window.__v9Tasks=[];window.__v9HoldDetection=false;window.__v9ReplyHold=false;window.__v9ForceRunning='';
    const realFetch=window.fetch.bind(window), response=data=>new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});
    window.fetch=async (path,options={})=>{
      const u=new URL(path,location.href);let body=options.body?JSON.parse(options.body):null;
      if(options.method==='POST')window.__v9Requests.push({path:u.pathname,body});
      if(u.pathname==='/api/cli-auth'){
        const id=u.searchParams.get('provider');const versions={codex:'0.173.0',claude:'2.1.330',antigravity:'1.5.25',opencode:'1.19.6',pi:'1.8.0',dsh:'0.2.2-rc.5'};
        const data={ok:true,auth:{[id]:{provider:id,installed:id!=='dsh',loggedIn:id!=='dsh',status:id==='dsh'?'missing':'ok',version:versions[id],summary:id==='dsh'?'未安装':'已授权',requirements:[],installSource:'npm',canAuthorize:true}}};
        if(window.__v9HoldDetection&&['antigravity','pi'].includes(id))return new Promise(resolve=>window.__v9Held.push(()=>resolve(response(data))));
        return response(data);
      }
      if(u.pathname==='/api/providers/latest'){
        const id=u.searchParams.get('provider');const versions={codex:'0.173.0',claude:'2.1.330',antigravity:'1.5.25',opencode:'1.19.7',pi:'1.8.0',dsh:'0.2.2-rc.5'};
        const data={ok:true,latest:{provider:id,version:versions[id],canUpdate:id==='opencode',source:'npm'}};
        if(window.__v9HoldDetection&&id==='claude')return new Promise(resolve=>window.__v9Held.push(()=>resolve(response(data))));
        return response(data);
      }
      if(u.pathname==='/api/provider/models')return response({ok:true,models:[{id:'gpt-6.2-sol',label:'远程名称',efforts:['low']},{id:'gpt-6.2-astra',label:'远程名称'},{id:'fixture-extra',label:'新增模型',efforts:['high']}]});
      if(u.pathname==='/api/provider/test'){
        const model=body.provider.modelProfiles.find(p=>p.id==='default')?.model;
        return response({ok:true,model,durationMs:268,testedAtMs:Date.now(),message:'fixture'});
      }
      if(u.pathname==='/api/providers/install-plan')return response({ok:true,plan:{provider:body.provider,methodId:'fixture',action:body.action,command:'fixture-only-update',sourceLabel:'测试来源',estimatedDuration:'1 分钟',prerequisites:{tools:[]},network:false}});
      if(u.pathname==='/api/providers/install'){
        const task={id:'fixture-ui-update',provider:body.provider,action:body.action,state:'running',phase:'running',source:'npm',sourceLabel:'测试来源',command:'fixture-only-update',startedAtMs:Date.now(),logs:['隔离的界面任务；未执行安装命令']};window.__v9Tasks=[task];return response({ok:true,task});
      }
      if(u.pathname==='/api/providers/tasks')return response({ok:true,tasks:window.__v9Tasks});
      if(u.pathname==='/api/models'||u.pathname==='/api/models/refresh')return response({ok:true,catalog:{codex:{models:${JSON.stringify(v9Models)},updatedAtMs:Date.now()},claude:{models:[{id:'sonnet',label:'sonnet',efforts:['low','medium','high','max']},{id:'opus',label:'opus',efforts:['low','medium','high','max']}],updatedAtMs:Date.now()}}});
      if(u.pathname==='/api/sessions/command'){
        if(body.type==='session-delete'&&window.__v9DeleteFail)return new Response('{}',{status:500,headers:{'Content-Type':'application/json'}});
        if(body.type?.startsWith('session-')||body.type==='notification-claim')return realFetch(path,options);
        const complete=()=>{if(!body.start){(window.__v9Turns[body.sessionId] ||= []).push({turnId:body.clientMessageId,clientMessageId:body.clientMessageId,commandType:body.type,userMessage:body.prompt,status:'completed',steps:[],finalMessage:'fixture'});}return response({ok:true,accepted:true,sessionId:body.sessionId,clientMessageId:body.clientMessageId});};
        if(window.__v9ReplyHold&&body.type==='send'&&!body.start)return new Promise(resolve=>window.__v9ResolveReply=()=>resolve(complete()));
        return complete();
      }
      if(u.pathname==='/api/delete'&&window.__v9DeleteFail)return new Response('{}',{status:500,headers:{'Content-Type':'application/json'}});
      if(u.pathname==='/api/session'){
        const r=await realFetch(path,options),data=await r.json();
        if(data.session){data.session.turns.push(...(window.__v9Turns[u.searchParams.get('id')]||[]));if(window.__v9ForceRunning===u.searchParams.get('id')){data.session.status='running';data.session.turnStartedAtMs=Date.now();data.session.activeTurnId='ui-running';}data.etag=Date.now().toString();}return response(data);
      }
      return realFetch(path,options);
    };` });
  await cdp("Page.navigate", { url: `${base}/?sessionId=${masterId}&review=v9` });
  await waitFor(`document.getElementById('switcher-title')?.textContent.includes('任务编排体验调整') && document.getElementById('composer-hint').querySelector('[data-composer-menu]')`);
  await waitFor("document.querySelector('#detail-stream .turn-group') && document.getElementById('list-items').children.length>0");
  const setInput = (selector, value) => evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const snapshot = async (name) => {
    await evaluate("document.fonts.ready.then(()=>true)"); await pause(100);
    await waitFor("document.getElementById('desktop-feedback').classList.contains('hidden')");
    const duplicateIds = await evaluate("(()=>{const seen=new Set();return [...document.querySelectorAll('[id]')].map(n=>n.id).filter(id=>seen.has(id)||!seen.add(id))})()");
    assert.deepEqual(duplicateIds, [], `${name}: SVG and control ids must be unique`);
    const layout = await evaluate(`(()=>{const visible=n=>n.getClientRects().length && getComputedStyle(n).visibility!=='hidden';const boxes=[...document.querySelectorAll('#detail-content:not(.hidden)>header,.vr-round-heading,.vr-content>.vr-canvas-head,#cli-detail-drawer:not(.hidden),#cli-detail-drawer:not(.hidden) .cli-drawer-head button,.composer-menu:not(.hidden),#new-model-menu:not(.hidden),#new-provider-menu:not(.hidden)')].filter(visible).map(n=>{const r=n.getBoundingClientRect();return {selector:n.id||n.className,x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}});return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,boxes,outside:boxes.filter(r=>r.x<-.5||r.y<-.5||r.right>1440.5||r.bottom>900.5)}})()`);
    assert.deepEqual([layout.width, layout.height, layout.dpr], [1440, 900, 2]); assert.deepEqual(layout.outside, [], name);
    const png = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); const bytes = Buffer.from(png.data, "base64");
    assert.equal(bytes.readUInt32BE(16), 2880); assert.equal(bytes.readUInt32BE(20), 1800);
    writeFileSync(join(out, name + ".png"), bytes); writeFileSync(join(out, name + ".json"), JSON.stringify(layout, null, 2));
  };
  const select = async (id) => { await evaluate(`window.__agentBridgeSelect(${JSON.stringify(id)})`); await waitFor(`document.getElementById('composer-input') && new URLSearchParams(location.search).get('sessionId')===${JSON.stringify(id)} && !document.getElementById('detail-stream').classList.contains('is-loading')`); await pause(50); };
  const draftText = "接下来检查模型切换与下一轮参数。\n请保留当前主会话的执行端。";
  await setInput("#composer-input", draftText);
  assert.equal(await evaluate("document.querySelector('#detail-content').classList.contains('platform-master')"), true);
  assert.equal(await evaluate("document.querySelectorAll('#detail-workspace-tabs [data-workspace-view]').length"), 3);
  assert.equal(await evaluate("document.querySelectorAll('#detail-content .meta-id-chip').length"), 0);
  assert.equal(await evaluate("new URLSearchParams(location.search).get('review')"), "v9");
  await snapshot("01-master-chat");
  // A changed list signature must preserve the actual title node and selected text.
  await evaluate(`(()=>{const title=document.querySelector('#list-items .session-row[data-id="${masterId}"] .row-title');window.__v9Title=title;const range=document.createRange();range.selectNodeContents(title);getSelection().removeAllRanges();getSelection().addRange(range);window.__v9Selection=getSelection().toString();})()`);
  store.upsertSessionMeta(masterId, { usage: { input: 20010, output: 4600, total: 24610, cacheRead: 16400 }, updatedAtMs: Date.now() });
  await click("#btn-list-refresh"); await pause(250);
  assert(await evaluate("window.__v9Title.isConnected && document.querySelector('#list-items .is-selected .row-title')===window.__v9Title && getSelection().toString()===window.__v9Selection"));
  await evaluate("getSelection().removeAllRanges()");
  await click('[data-composer-menu="model"]');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.composer-menu [data-composer-option]')].map(n=>[n.dataset.composerOption,n.dataset.value])"), v9Models.map(m => ["model", m.id]));
  assert(await evaluate("!document.querySelector('.composer-menu input,.composer-menu [data-composer-option=profile],.composer-menu-label') && !document.querySelector('.composer-menu').textContent.includes('模型配置')"));
  await click('[data-composer-option="model"][data-value="gpt-6.2-astra"]');
  assert.equal(await evaluate("document.querySelector('[data-composer-menu=model]').textContent.trim()"), `${v9Models[1].label} ⌄`);
  await click('[data-composer-menu="effort"]'); await click('[data-composer-option="effort"][data-value="high"]'); await click('[data-composer-fast]');
  assert.equal(await evaluate("document.querySelector('[data-composer-menu=permission]').textContent.trim()"), "请求批准 ⌄");
  await click('[data-composer-menu="model"]');
  assert(await evaluate("!document.querySelector('.composer-pending') && document.querySelector('[data-composer-fast]').getAttribute('aria-pressed')==='true'"));
  await snapshot("02-composer-pickers"); await click('[data-composer-menu="model"]');
  await click('#detail-workspace-tabs [data-workspace-view="hub"]');
  await waitFor("document.querySelectorAll('.vr-node').length===10 && document.querySelector('.vr-stage')?.style.transform");
  assert(await evaluate("document.querySelector('.vr-content>.vr-canvas-head .vr-history') && document.querySelector('.vr-round-heading').getBoundingClientRect().height===48"));
  await snapshot("03-master-hub");
  await evaluate("window.__v9HubNode=document.querySelector('.vr-node');window.__v9HubNode.focus({preventScroll:true})");
  store.upsertSessionMeta("b9091000-0000-4000-8000-000000000001", { usage: { input: 7610, output: 500, total: 8110 }, updatedAtMs: Date.now() });
  await click("#btn-list-refresh"); await pause(250);
  assert(await evaluate("window.__v9HubNode.isConnected && document.activeElement===window.__v9HubNode"));
  await click("#btn-toggle-sidebar");
  assert(await evaluate("document.querySelector('.vr-round-heading [data-action=toggle-sidebar]').getClientRects().length>0 && document.querySelector('.vr-round-heading [data-action=open-new-session]').getClientRects().length>0 && document.querySelector('.vr-round-heading [data-action=open-settings]').getClientRects().length>0"));
  await click('.vr-round-heading [data-action="toggle-sidebar"]');
  await click('.vr-round-heading [data-workspace-view="single"]');
  assert.equal(await evaluate("document.getElementById('composer-input').value"), draftText);
  assert(await evaluate("document.querySelector('.composer-pending')===null"));
  await select(externalId); await click('#btn-back-hub'); await waitFor("document.querySelectorAll('.vr-node').length===10 && document.querySelector('.vr-stage')?.style.transform");
  assert.equal(await evaluate("document.querySelectorAll('.vr-round-heading [data-workspace-view]').length"), 2);
  await snapshot("04-external-hub");
  await evaluate("window.__v9HoldDetection=true"); await click("#btn-bridge-info");
  await waitFor("document.getElementById('btn-cli-detect-all').textContent.includes('3/6')");
  assert.equal(await evaluate("document.querySelector('#pane-list').getClientRects().length"), 0);
  const columns = await evaluate("[...document.querySelectorAll('#settings-cli-table .cli-row,#settings-custom-list .cli-row')].map(row=>[...row.children].map(c=>c.getBoundingClientRect().x))");
  assert.equal(columns.length, 7); for (let i = 0; i < 5; i++) assert(Math.max(...columns.map((c) => c[i])) - Math.min(...columns.map((c) => c[i])) <= 1);
  assert.equal(await evaluate("document.querySelectorAll('#settings-cli-table .cli-state .cli-spinner').length"), 2);
  await snapshot("05-settings-executors");
  await evaluate("window.__v9HoldDetection=false;window.__v9Held.splice(0).forEach(resolve=>resolve())");
  await waitFor("!document.getElementById('btn-cli-detect-all').textContent.includes('检测中')");
  // The update confirmation, running task and close preserve background scrolling.
  await evaluate("(()=>{const spacer=document.createElement('div');spacer.id='v9-scroll-spacer';spacer.style.height='700px';document.querySelector('#detail-settings .settings-scroll').append(spacer);document.querySelector('#detail-settings .settings-scroll').scrollTop=160})()");
  await click('#settings-cli-table [data-cli-action="update"][data-provider="opencode"]');
  await waitFor("document.getElementById('cli-install-dialog').open && !document.querySelector('#cli-install-dialog [data-cli-action=start-task]').disabled");
  assert.equal(await evaluate("document.querySelector('#detail-settings .settings-scroll').scrollTop"), 160);
  await click('#cli-install-dialog [data-cli-action="start-task"]'); await waitFor("document.getElementById('cli-install-dialog').classList.contains('is-progress')");
  assert.equal(await evaluate("document.querySelector('#detail-settings .settings-scroll').scrollTop"), 160);
  await evaluate("window.__v9Tasks[0].logs.push('更新界面状态');window.__v9Tasks[0].completedAtMs=Date.now();window.__v9Tasks[0].state='completed'");
  await waitFor("document.querySelector('#cli-install-dialog [data-cli-action=close-install]') && !document.querySelector('#cli-install-dialog [data-cli-action=cancel-task]')");
  assert.equal(await evaluate("document.querySelector('#detail-settings .settings-scroll').scrollTop"), 160);
  await click('#cli-install-dialog [data-cli-action="close-install"]');
  assert.equal(await evaluate("document.querySelector('#detail-settings .settings-scroll').scrollTop"), 160);
  await evaluate("document.getElementById('v9-scroll-spacer').remove();document.querySelector('#detail-settings .settings-scroll').scrollTop=0");
  await click('#settings-cli-table [data-cli-action="detail"][data-provider="claude"]');
  await waitFor("document.getElementById('cli-detail-title').textContent==='Claude Code'");
  assert.equal(await evaluate("document.querySelector('[data-zone=claude] [data-zone-field=binPath]')"), null);
  assert(await evaluate("(()=>{const f=document.querySelector('#cli-detail-drawer .named-profile[open] .profile-fast-setting'),t=[...document.querySelectorAll('#cli-detail-drawer [data-guardrails-text]')].find((x)=>x.offsetParent),row=t.parentElement.querySelector('.toggle-switch-row'),hint=t.nextElementSibling;return (!f||getComputedStyle(f).borderTopStyle==='solid')&&t.getBoundingClientRect().height>=76&&getComputedStyle(row).borderTopStyle==='none'&&hint.getBoundingClientRect().top>=t.getBoundingClientRect().bottom})()"), "profile editor fields are laid out");
  await snapshot("06-executor-detail");

  // A bad proxy draft cannot block saving a CLI configuration.
  await click("#btn-add-custom-provider");
  const badDraft = await evaluate("document.querySelector('.custom-provider-card[data-draft=true]').dataset.zone"); assert.match(badDraft, /^[a-f0-9-]{36}$/);
  await click('#settings-cli-table [data-cli-action="detail"][data-provider="codex"]');
  await click("#btn-save-settings"); await waitFor("document.getElementById('settings-save-msg').textContent.includes('已保存')");
  assert.equal(store.readSettings().customProviders.length, 1);
  await click(`#settings-custom-list [data-cli-action="detail"][data-provider="${badDraft}"]`); await click("#btn-reset-settings");
  assert(await evaluate("document.getElementById('cli-detail-drawer').classList.contains('hidden')"));

  // Stable UUID, saved-key semantics and staying on the saved detail.
  await click("#btn-add-custom-provider"); const newId = await evaluate("document.querySelector('.custom-provider-card[data-draft=true]').dataset.zone");
  const card = `.custom-provider-card[data-zone="${newId}"]`;
  for (const [field, value] of [["name", "代理端保存验证"], ["baseUrl", "https://fixture.invalid/v1"], ["apiKey", "fixture-new-key"]]) await setInput(`${card} [data-custom-field="${field}"]`, value);
  assert(await evaluate(`!document.querySelector('${card} [data-action="toggle-provider-key"]').classList.contains('hidden')`));
  await click(`${card} [data-action="add-provider-model"]`); await setInput(`${card} [data-model-field="id"]`, "fixture-model");
  await evaluate(`(()=>{const select=document.querySelector('${card} [data-model-select]');select.value='fixture-model';select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await click("#btn-save-settings"); await waitFor("document.getElementById('cli-detail-save-status').textContent.includes('已保存')");
  assert(store.readSettings().customProviders.some((p) => p.id === newId)); assert(await evaluate(`document.querySelector('${card}').classList.contains('is-active-panel')`));
  assert.equal(await evaluate(`document.querySelector('${card} [data-custom-field="apiKey"]').value`), "");
  assert(await evaluate(`document.querySelector('${card} [data-action="toggle-provider-key"]').classList.contains('hidden')`));
  await click("#cli-proxy-remove"); await waitFor(`!document.querySelector('${card}')`);

  await click(`#settings-custom-list [data-cli-action="detail"][data-provider="${proxyId}"]`);
  const proxy = `.custom-provider-card[data-zone="${proxyId}"]`;
  await setInput(`${proxy} [data-model-field="label"]`, "保留自定义名称");
  await click(`${proxy} [data-action="refresh-zone-models"]`); await waitFor(`document.querySelectorAll('${proxy} .provider-model-row').length===3`);
  await click(`${proxy} [data-action="refresh-zone-models"]`); await pause(100);
  assert.equal(await evaluate(`document.querySelectorAll('${proxy} .provider-model-row').length`), 3);
  assert.equal(await evaluate(`document.querySelector('${proxy} [data-model-field="label"]').value`), "保留自定义名称");
  const extra = proxy + ' tr[data-model-key="fixture-extra"]';
  assert.equal(await evaluate(`document.querySelector('${extra} [data-model-proof]').textContent`), "目录可见");
  const previousSelection = await evaluate(`document.querySelector('${proxy} [data-model-select]').value`);
  await click(extra + ' [data-action="test-provider-model"]');
  await waitFor(`document.querySelector('${extra} [data-model-proof]').textContent === '对话已验证'`);
  assert.equal(await evaluate(`window.__v9Requests.filter(r=>r.path==='/api/provider/test').at(-1).body.provider.modelProfiles.find(p=>p.id==='default').model`), "fixture-extra");
  assert.equal(await evaluate(`document.querySelector('${proxy} [data-model-select]').value`), previousSelection);
  await evaluate(`(()=>{const body=document.querySelector('${proxy} [data-provider-models]'),row=body.children[2],target=body.children[0],data=new DataTransfer();data.setData('text/plain',row.dataset.modelKey);target.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:data}));})()`);
  assert.equal(await evaluate(`document.querySelector('${proxy} [data-model-field="id"]').value`), "fixture-extra");
  await click("#btn-reset-settings");
  await click(`${proxy} [data-action="test-custom-provider"]`); await waitFor(`document.querySelector('${proxy} [data-custom-test-result]').textContent.includes('268ms')`);
  await click("#btn-save-settings"); await waitFor("document.getElementById('cli-detail-save-status').textContent.includes('已保存')");
  // Testing is a view result; repeat after saving replaces only that card.
  await click(`${proxy} [data-action="test-custom-provider"]`); await waitFor(`document.querySelector('${proxy} [data-custom-test-result]').textContent.includes('268ms')`);
  assert(await evaluate("getComputedStyle(document.getElementById('cli-proxy-remove')).color!==getComputedStyle(document.querySelector('.cli-proxy-actions label')).color"));
  assert(await evaluate(`document.querySelector('${proxy} [data-action="toggle-provider-key"]').getClientRects().length===0`));
  assert.equal(await evaluate(`document.querySelector('${proxy} [data-profile-fast-field],${proxy} [data-profile-fast],${proxy} .profile-fast-setting')`), null);
  await snapshot("07-proxy-detail");
  assert(await evaluate("(()=>{const d=document.getElementById('cli-detail-drawer').getBoundingClientRect();return d.width<=760&&Math.round(d.right)===innerWidth&&d.left>300})()"), "proxy config opens as a right drawer");
  assert(await evaluate("[...document.querySelectorAll('.is-custom-provider .model-effort-checks')].every((c)=>c.getBoundingClientRect().height<24)"), "effort checks stay on one row");
  await evaluate("history.back()"); await waitFor("document.getElementById('cli-detail-drawer').classList.contains('hidden')&&!document.getElementById('detail-settings').classList.contains('hidden')");
  console.log("PASS v9 settings browser: full-width/column alignment, first-frame detection/progress, stable UUID/save/reset, key visibility, model merge/order and isolated draft validation");

  // Proxy sessions never expose fast, even when historical metadata says true.
  await click("#btn-close-settings");
  const proxySessionId = "b9090000-0000-4000-8000-000000000101";
  store.upsertSessionMeta(proxySessionId, { fast: true });
  await select(proxySessionId);
  assert.equal(await evaluate("document.querySelector('[data-composer-fast]')"), null);
  await click('[data-composer-menu="model"]');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.composer-menu [data-composer-option]')].map(n=>n.dataset.value)"), v9Models.map(m => m.id));
  await click('[data-composer-menu="model"]');

  // New chat reads default settings, with only configured models in the menu.
  await select(masterId); await evaluate("window.__agentBridgeNewSession()");
  await waitFor("document.getElementById('new-provider').value==='codex' && document.querySelector('#new-model-options [data-new-option=model]')");
  assert.equal(await evaluate("document.getElementById('new-model').value"), v9Profiles[0].model);
  assert.equal(await evaluate("document.getElementById('new-effort').value"), v9Profiles[0].effort);
  await click("#new-provider-button"); await click('[data-new-option="provider"][data-value="claude"]');
  assert.equal(await evaluate("document.getElementById('new-permission').value"), "ask"); assert.equal(await evaluate("document.getElementById('new-effort').value"), "medium");
  assert(await evaluate("document.getElementById('new-fast').getClientRects().length>0"));
  await click("#new-provider-button");
  const proxyOption = `#new-provider-menu [data-new-option="provider"][data-value="custom:${proxyId}:codex"]`;
  assert.equal(await evaluate(`document.querySelector('${proxyOption} strong').textContent`), "opencodego");
  assert.equal(await evaluate(`document.querySelector('${proxyOption} .new-menu-text>span').textContent`), "Codex 驱动");
  await click(proxyOption);
  assert.equal(await evaluate("document.querySelector('#new-provider-button>span:not(.provider-mark):not(.new-chevron)').textContent"), "opencodego");
  assert.equal(await evaluate("document.getElementById('new-fast').getClientRects().length"), 0);
  await click("#new-model-button");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#new-model-menu [data-new-option]')].map(n=>[n.dataset.newOption,n.dataset.value])"), v9Models.map(m => ["model", m.id]));
  assert.equal(await evaluate("document.querySelector('#new-model-button>span:not(.new-chevron)').textContent"), v9Models[0].label);
  await click("#new-provider-button"); await click('[data-new-option="provider"][data-value="codex"]'); await click("#new-fast"); await click("#new-provider-button");
  assert(await evaluate("!document.querySelector('#new-provider-menu [data-value=pi]') && !document.querySelector('#new-provider-menu [data-value=dsh]') && document.getElementById('new-provider-menu').textContent.includes('代理端')"));
  assert(await evaluate("document.getElementById('new-provider-menu').getBoundingClientRect().top>document.querySelector('.new-chat-heading').getBoundingClientRect().bottom"));
  await snapshot("08-new-chat"); await click("#new-model-button");
  const menu = await evaluate("(()=>{const menu=document.getElementById('new-model-menu').getBoundingClientRect(),title=document.querySelector('.new-chat-heading').getBoundingClientRect();return {top:menu.top,bottom:menu.bottom,titleBottom:title.bottom}})()");
  assert(menu.top > menu.titleBottom && menu.bottom <= 900);
  assert(await evaluate("(()=>{const m=document.getElementById('new-model-menu'),l=document.getElementById('new-model-options');return m.children.length===1 && getComputedStyle(l).overflowY==='auto' && getComputedStyle(m).overflowY==='hidden' && m.scrollHeight<=m.clientHeight+1})()"), "model menu scrolls only its list");
  assert(await evaluate("!document.querySelector('#new-model-menu input,#new-model-menu .new-menu-label,#new-model-menu [data-new-option=profile],#new-profile-options,#new-model-search,#btn-new-custom-model,#new-model-custom-row,#btn-new-model-refresh') && !document.getElementById('new-model-menu').textContent.includes('模型配置')"));
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#new-model-menu [data-new-option]')].map(n=>n.dataset.value)"), v9Models.map(m => m.id));
  assert(await evaluate("Boolean(document.querySelector('.sidebar-footer #btn-new-session'))&&!document.querySelector('.list-bar #btn-new-session')"), "新聊天 sits in the sidebar footer");
  assert(await evaluate("[...document.querySelectorAll('.compact-session-row .row-provider .provider-mark')].every((m)=>Math.round(m.getBoundingClientRect().width)===13)"), "sidebar CLI marks are 13px");
  await snapshot("08b-new-chat-profiles");
  await click('[data-new-option="model"][data-value="gpt-6.2-astra"]');
  assert.equal(await evaluate("document.querySelector('#new-model-button>span:not(.new-chevron)').textContent"), v9Models[1].label);
  assert.equal(await evaluate("document.getElementById('new-effort').value"), "low");
  assert.equal(await evaluate("document.getElementById('new-fast').getAttribute('aria-pressed')"), "true");
  const beforeNew = await evaluate("window.__v9Requests.filter(r=>r.path==='/api/sessions/command'&&r.body.start).length");
  await setInput("#new-prompt", "新聊天回车发送验证");
  await evaluate("document.getElementById('new-prompt').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing:true}))"); await pause(80);
  assert.equal(await evaluate("window.__v9Requests.filter(r=>r.path==='/api/sessions/command'&&r.body.start).length"), beforeNew);
  await evaluate("document.getElementById('new-prompt').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
  await waitFor(`window.__v9Requests.filter(r=>r.path==='/api/sessions/command'&&r.body.start).length===${beforeNew+1}`);
  const newRequest = await evaluate("window.__v9Requests.filter(r=>r.path==='/api/sessions/command'&&r.body.start).at(-1).body.start"); assert.equal(newRequest.model, "gpt-6.2-astra"); assert(!Object.hasOwn(newRequest, "modelProfile")); assert.equal(newRequest.fast, true);
  await select(masterId);

  // Ordinary/queue/immediate sends collect the same options; stale requests preserve the other draft.
  await click('[data-composer-menu="model"]'); await click('[data-composer-option="model"][data-value="gpt-6.2-astra"]');
  await click('[data-composer-menu="effort"]'); await click('[data-composer-option="effort"][data-value="high"]');
  if (await evaluate("document.querySelector('[data-composer-fast]').getAttribute('aria-pressed')!=='true'")) await click('[data-composer-fast]');
  await evaluate("window.__v9ReplyHold=true"); await setInput("#composer-input", "旧会话待返回消息"); await evaluate("document.getElementById('composer-form').requestSubmit()");
  await waitFor("Boolean(window.__v9ResolveReply)");
  const other = "b9090000-0000-4000-8000-000000000100"; await select(other); await setInput("#composer-input", "另一个会话的草稿必须保留");
  await evaluate("window.__v9ReplyHold=false;window.__v9ResolveReply()"); await pause(150);
  assert.equal(await evaluate("document.getElementById('composer-input').value"), "另一个会话的草稿必须保留");
  await select(masterId); await evaluate(`window.__v9ForceRunning=${JSON.stringify(masterId)}`); await select(masterId);
  await waitFor("document.getElementById('detail-status-pill').textContent.includes('运行中')");
  // The reply mock does not persist the server metadata; select the next-turn model/effort again.
  await click('[data-composer-menu="model"]'); await click('[data-composer-option="model"][data-value="gpt-6.2-astra"]');
  await click('[data-composer-menu="effort"]'); await click('[data-composer-option="effort"][data-value="high"]');
  if (await evaluate("document.querySelector('[data-composer-fast]').getAttribute('aria-pressed')!=='true'")) await click('[data-composer-fast]');
  await setInput("#composer-input", "参数队列消息"); await evaluate("document.getElementById('composer-form').requestSubmit()");
  await waitFor("window.__v9Requests.some(r=>r.path==='/api/sessions/command' && r.body.type==='send' && r.body.prompt==='参数队列消息' && !r.body.immediate)");
  await setInput("#composer-input", "立即重发消息"); await evaluate("document.getElementById('composer-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true}))");
  await waitFor("window.__v9Requests.some(r=>r.path==='/api/sessions/command' && r.body.type==='send' && r.body.immediate)");
  const payloads = await evaluate("window.__v9Requests.filter(r=>r.path==='/api/sessions/command'&&r.body.type==='send'&&!r.body.start).slice(-3).map(r=>r.body)");
  assert(payloads.every((p) => p.model === "gpt-6.2-astra" && p.effort === "high" && p.fast === true && p.permissionMode === "ask" && !Object.hasOwn(p, "modelProfile")));
  await evaluate("window.__v9ForceRunning=''"); await select(masterId);
  await click('[data-composer-menu="model"]'); await click('[data-composer-option="model"][data-value="gpt-6.2-astra"]');
  await click('[data-composer-menu="effort"]'); await click('[data-composer-option="effort"][data-value="max"]');
  await click('[data-composer-menu="model"]'); await click('[data-composer-option="model"][data-value="gpt-6.2-sol"]');
  assert.equal(await evaluate("document.querySelector('[data-composer-menu=effort]').textContent.trim()"), "Low ⌄", "changing model corrects unsupported effort without selecting a profile");
  if (await evaluate("document.querySelector('[data-composer-fast]').getAttribute('aria-pressed')==='true'")) await click('[data-composer-fast]');
  await setInput("#composer-input", "恢复默认配置"); await evaluate("document.getElementById('composer-form').requestSubmit()"); await pause(150);
  await setInput("#composer-input", draftText);
  await evaluate("document.getElementById('detail-scroll').style.maxHeight='200px';document.getElementById('detail-scroll').scrollTop=100;document.getElementById('detail-scroll').dispatchEvent(new Event('scroll'))");
  const scrollTop = await evaluate("document.getElementById('detail-scroll').scrollTop"); assert(scrollTop > 0);
  await click('#detail-workspace-tabs [data-workspace-view="hub"]'); await click('.vr-round-heading [data-workspace-view="single"]');
  await waitFor(`Math.abs(document.getElementById('detail-scroll').scrollTop-${scrollTop})<1`);
  assert.equal(await evaluate("document.getElementById('composer-input').value"), draftText);
  await evaluate("document.getElementById('detail-scroll').style.maxHeight=''");
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await cdp("Page.navigate", { url: `${base}/?sessionId=${masterId}&review=v9` });
  await waitFor("document.querySelector('#detail-stream .turn-group') && document.querySelector('[data-composer-menu=model]')");
  await setInput("#composer-input", draftText);
  await snapshot("09-master-chat-dark");
  assert(await evaluate("getComputedStyle(document.querySelector('.provider-mark-pi')).color!==getComputedStyle(document.body).backgroundColor"));

  // Calendar groups use last activity rather than creation time.
  const dates = await evaluate("(()=>{const d=new Date();return [0,1,3,15,45,0,60].map((days,i)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()-days,12,i===5?0:30).getTime())})()");
  const sidebarCases = [["今天较新", "codex", "completed"], ["昨天", "codex", "completed"], ["一周", "claude", "completed"], ["一月", "codex", "completed"], ["更早", "claude", "completed"], ["今天较早", "claude", "failed"], ["当前", "codex", "waiting_input"]];
  const sidebarIds = sidebarCases.map((_, i) => `b9090000-0000-4000-8000-${String(900 + i).padStart(12, "0")}`);
  const index = store.readSessionsIndex();
  for (const [i, [title, provider, status]] of sidebarCases.entries()) {
    const id = sidebarIds[i], questionInfo = status === "waiting_input" ? { waitingInput: true, riskLevel: "normal", question: "等待主会话确认" } : null;
    index.sessions[id] = { sessionId: id, provider, title: `侧栏分组 ${title}`, cwd: project, sessionRole: "worker", rootSessionId: id, masterCaller: "cli", status, createdAtMs: Date.now(), updatedAtMs: dates[i], totalTurns: 1, questionInfo, usage: { input: 900, output: 100, total: 1000 } };
    store.atomicWriteJson(store.livePath(id), { sessionId: id, status, updatedAtMs: dates[i], questionInfo });
  }
  store.atomicWriteJson(store.SESSIONS_FILE, index);
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await click("#btn-list-refresh"); await waitFor(`document.querySelector('#list-items .session-row[data-id="${sidebarIds[0]}"]')`);
  await setInput("#input-search", "侧栏分组");
  const headings = () => evaluate("[...document.querySelectorAll('#list-items .history-time-head')].map(n=>n.textContent)");
  assert.deepEqual(await headings(), ["今天", "昨天", "7 天内", "30 天内", "更早"]);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('#list-items .row-title')].map(n=>n.textContent)"), ["侧栏分组 当前", "侧栏分组 今天较新", "侧栏分组 今天较早", "侧栏分组 昨天", "侧栏分组 一周", "侧栏分组 一月", "侧栏分组 更早"]);
  assert(await evaluate("document.querySelector('[data-action=toggle-history-view]').getAttribute('aria-pressed')==='false' && !document.querySelector('.history-compact-row') && document.querySelector('[data-action=clear-history]')"));
  await setInput("#input-search", "侧栏分组 昨天"); assert.deepEqual(await headings(), ["昨天"]);
  await setInput("#input-search", "侧栏分组 不存在"); assert.deepEqual(await headings(), []);
  await setInput("#input-search", "侧栏分组");
  await click("#btn-sidebar-filters"); await click('.filter-chip[data-provider="claude"]');
  await waitFor("!document.querySelector('#list-items .row-title')?.textContent.includes('当前') && document.querySelectorAll('#list-items .history-time-head').length===3");
  assert.deepEqual(await headings(), ["今天", "7 天内", "更早"]);
  await click("#btn-sidebar-filters-reset");
  await waitFor("document.getElementById('sidebar-filter-menu').classList.contains('hidden')");
  await waitFor("document.querySelectorAll('#list-items .history-time-head').length===5");
  const currentRow = `#list-items .session-row[data-id="${sidebarIds[6]}"]`;
  const historyRow = `#list-items .session-row[data-id="${sidebarIds[0]}"]`;
  const deleteButton = `${historyRow} [data-action="delete-session"]`;
  const hover = async (selector) => {
    const point = await evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.scrollIntoView({block:'nearest'});const r=n.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await waitFor(`document.querySelector(${JSON.stringify(selector)}).matches(':hover')`);
  };
  const checkDelete = async () => {
    await hover(historyRow);
    const original = await evaluate(`(()=>{const b=document.querySelector(${JSON.stringify(deleteButton)});window.__v9DeleteOriginal={html:b.innerHTML,label:b.getAttribute('aria-label'),width:b.getBoundingClientRect().width};return window.__v9DeleteOriginal})()`);
    assert(original.html.includes("<svg")); await click(deleteButton); await hover(deleteButton);
    const confirmed = await evaluate(`(()=>{const b=document.querySelector(${JSON.stringify(deleteButton)}),s=getComputedStyle(b);return {text:b.textContent,color:s.color,background:s.backgroundColor,width:b.getBoundingClientRect().width,label:b.getAttribute('aria-label')}})()`);
    assert.equal(confirmed.text, "确认?"); assert.equal(confirmed.color, "rgb(255, 255, 255)"); assert.notEqual(confirmed.color, confirmed.background);
    assert(original.width > 0 && Math.abs(confirmed.width - original.width) < 1, JSON.stringify({ original, confirmed })); assert(confirmed.label.includes("确认"));
    await evaluate(`document.querySelector(${JSON.stringify(deleteButton)}).focus()`);
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 800, y: 200 });
    assert(await evaluate(`(()=>{const s=getComputedStyle(document.querySelector(${JSON.stringify(deleteButton)}));return s.color==='rgb(255, 255, 255)'&&s.color!==s.backgroundColor})()`));
    await waitFor(`(()=>{const b=document.querySelector(${JSON.stringify(deleteButton)});return !b.classList.contains('confirming')&&b.innerHTML===window.__v9DeleteOriginal.html&&b.getAttribute('aria-label')===window.__v9DeleteOriginal.label})()`);
  };
  await checkDelete();
  await hover(historyRow); await click(deleteButton); await evaluate("window.__v9DeleteFail=true"); await click(deleteButton);
  await waitFor(`document.querySelector(${JSON.stringify(deleteButton)}).innerHTML===window.__v9DeleteOriginal.html && !document.querySelector(${JSON.stringify(deleteButton)}).disabled`);
  await evaluate("window.__v9DeleteFail=false;document.activeElement.blur()");
  await snapshot("10-sidebar-history-light");
  await click('[data-action="toggle-history-view"]');
  assert(await evaluate("localStorage.getItem('clef.historyView')==='compact' && document.querySelectorAll('#list-items .history-compact-row').length===6"));
  assert(await evaluate(`!document.querySelector(${JSON.stringify(historyRow)}).querySelector('.row-bottom') && document.querySelector(${JSON.stringify(historyRow)}).querySelector('.task-status[aria-label="已完成"]') && document.querySelector(${JSON.stringify(currentRow)}).querySelector('.row-bottom') && document.querySelector(${JSON.stringify(historyRow)}).getBoundingClientRect().height<document.querySelector(${JSON.stringify(currentRow)}).getBoundingClientRect().height`));
  await hover(historyRow);
  assert(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(deleteButton)}).closest('.row-hover-actions')).display!=='none'`));
  await click(`${historyRow} .row-title`);
  assert(await evaluate(`document.querySelector(${JSON.stringify(historyRow)}).classList.contains('is-selected')`));
  await select(masterId);
  await cdp("Page.navigate", { url: `${base}/?sessionId=${masterId}&review=v9` });
  await waitFor("document.querySelector('#detail-stream .turn-group') && document.querySelector('[data-action=toggle-history-view]')?.getAttribute('aria-pressed')==='true'");
  await setInput("#input-search", "侧栏分组"); assert.deepEqual(await headings(), ["今天", "昨天", "7 天内", "30 天内", "更早"]);
  assert(await evaluate(`document.querySelector(${JSON.stringify(historyRow)}).classList.contains('history-compact-row') && !document.querySelector(${JSON.stringify(currentRow)}).classList.contains('history-compact-row')`));
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await checkDelete(); await evaluate("document.activeElement.blur()");
  await snapshot("11-sidebar-history-compact-dark");
  await evaluate("(()=>{const box=document.createElement('div');box.id='v9-confirm-samples';box.style='position:fixed;right:0;bottom:0;z-index:9999';box.innerHTML='<button class=\"copy-btn danger-btn confirming\">确认?</button><button class=\"meta-menu-item danger confirming\">确认删除?</button>';document.body.append(box)})()");
  for (const theme of ["light", "dark"]) {
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    for (const selector of ["#v9-confirm-samples .copy-btn", "#v9-confirm-samples .meta-menu-item"]) {
      await hover(selector);
      assert(await evaluate(`(()=>{const b=document.querySelector(${JSON.stringify(selector)});b.focus();const s=getComputedStyle(b);return s.color==='rgb(255, 255, 255)'&&s.color!==s.backgroundColor})()`));
    }
  }
  await evaluate("document.getElementById('v9-confirm-samples').remove()");
  await click('[data-action="toggle-history-view"]'); assert(await evaluate("localStorage.getItem('clef.historyView')==='detailed' && !document.querySelector('.history-compact-row')"));
  console.log("PASS v9 sidebar browser: calendar group order/last activity/empty groups, search/filter, compact selection/hover/persistence, stable confirmation width/contrast/focus and restored SVG/aria in both themes");
  assert.deepEqual(browser.exceptions, []);
  console.log("PASS v9 chat browser: three/two tabs, URL preservation, IME/Enter, pending model/official fast, three send paths, per-session draft/scroll and dark icons");
  console.log(`Screenshots: ${out}`);
  writeFileSync(join(out, "README.md"), "# UI v9 implementation screenshots\n\n1440×900 @2x; actual monitor HTML/CSS/JS, isolated fake CLI/API fixtures.\n\n" + ["01-master-chat", "02-composer-pickers", "03-master-hub", "04-external-hub", "05-settings-executors", "06-executor-detail", "07-proxy-detail", "08-new-chat", "08b-new-chat-profiles", "09-master-chat-dark", "10-sidebar-history-light", "11-sidebar-history-compact-dark"].map((name) => `- [${name}.png](${name}.png)`).join("\n") + "\n");
} finally { browser?.close(); await new Promise((r) => server.close(r)); }
