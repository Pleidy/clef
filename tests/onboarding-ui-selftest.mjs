#!/usr/bin/env node
/** Real monitor in an isolated HOME; client detection/toggles are fixed UI fixtures. */
import assert from 'node:assert/strict';
import os from 'node:os';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:net';
import { installFakeClis } from './fixtures/environment.mjs';
import { startTestChrome } from './fixtures/chrome.mjs';
const root = mkdtempSync(join(os.tmpdir(),'clef-onboarding-ui-'));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env,{HOME:root,CLEF_HOME:join(root,'.clef'),CLAUDE_CONFIG_DIR:join(root,'.claude'),CODEX_HOME:join(root,'.codex'),CLEF_UPDATER_DISABLED:'1',CLEF_SESSION_ID:'',CLEF_SESSION_HOST:'',CLEF_HOST_GENERATION:''});
installFakeClis(root);
const reserve=createServer(); await new Promise(r=>reserve.listen(0,'127.0.0.1',r)); process.env.AGENT_BRIDGE_PORT=String(reserve.address().port); await new Promise(r=>reserve.close(r));
const store=await import('../core/store.mjs');
store.writeSettings({onboarding:{completedAt:null,integrationSkippedAt:null,promptedTargets:[]},customProviders:[{id:'cc-ocgo',name:'cc-ocgo',protocol:'anthropic',defaultDriver:'claude',baseUrl:'https://relay.example',apiKey:'fixture-only-key',models:['main','flash'],modelProfiles:[{id:'default',alias:'默认',model:'main'}]}]});
const {server}=await import('../monitor/server.mjs'); await new Promise(r=>server.listen(Number(process.env.AGENT_BRIDGE_PORT),'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser=await startTestChrome(); const {cdp,evaluate,waitFor}=browser;
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.__onboardingReads=0; window.__onboardingFailed=false;
    const actual=window.fetch.bind(window), json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
    const labels={claude:'Claude Code',codex:'Codex',opencode:'OpenCode',antigravity:'Antigravity',pi:'pi',dsh:'dsh'};
    const hint=location.search.includes('hint');
    const targets=Object.fromEntries(Object.entries(labels).map(([id,label])=>[id,{label,cli:{name:id,installed:!['opencode','dsh'].includes(id),version:'1.0.0'},enabled:hint?id!=='codex':['antigravity','pi'].includes(id),mcp:hint?id!=='codex':['antigravity','pi'].includes(id),skill:id==='claude'?false:null,targetsSynced:id==='antigravity',needsRepair:!hint&&id==='pi'}]));
    const integrations=(all=true)=>({ok:true,targets:all?targets:Object.fromEntries(Object.entries(targets).filter(([id])=>['claude','codex','antigravity'].includes(id))),desktopClients:{claude:{label:'Claude Desktop',installed:true}}});
    window.fetch=async(path,options={})=>{
      const url=new URL(path,location.href), body=options.body?JSON.parse(options.body):{};
      if(url.pathname==='/api/integrations'){window.__onboardingReads++;return json(integrations(url.searchParams.get('all')==='1'));}
      if(url.pathname==='/api/integrations/toggle'){
        if(body.target==='codex'&&!window.__onboardingFailed){window.__onboardingFailed=true;return json({ok:false,error:'无法写入配置文件'},400);}
        Object.assign(targets[body.target],{enabled:true,mcp:true,skill:body.target==='claude'?true:null,targetsSynced:true,needsRepair:false});return json(integrations());
      }
      if(url.pathname==='/api/cli-auth'){const id=url.searchParams.get('provider'),loggedIn=id==='claude';return json({ok:true,auth:{[id]:{provider:id,installed:!['opencode','dsh'].includes(id),loggedIn,status:loggedIn?'ok':'unauthenticated',version:'1.0.0',canAuthorize:true,loginCommand:'fixture-login',modes:{oauth:{status:loggedIn?'ok':'unauthenticated',method:'oauth'}}}}});}
      if(url.pathname==='/api/models')return json({ok:true,catalog:{}});
      if(url.pathname==='/api/providers/latest')return json({ok:true,latest:{version:'1.0.0'}});
      if(url.pathname==='/api/providers/tasks')return json({ok:true,tasks:[]});
      return actual(path,options);
    };`});
  const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const change=(selector,value)=>evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.value=${JSON.stringify(value)};el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await cdp('Page.navigate',{url:base});
  await waitFor('document.querySelector("[data-scan]")');
  assert(!await evaluate('document.getElementById("onboarding").textContent.includes("本机中转配置")'));
  await waitFor('document.querySelector("[data-onboarding-select=codex]")');
  assert.deepEqual(await evaluate('[document.querySelector("[data-onboarding-select=claude]").checked,document.querySelector("[data-onboarding-select=codex]").checked,document.querySelector("[data-onboarding-select=opencode]").disabled,document.querySelector("[data-onboarding-select=pi]").checked]'),[true,true,true,true]);
  await click('[data-onboarding=connect]:not([data-target])');
  await waitFor('document.querySelector("[data-onboarding=connect][data-target=codex]")?.textContent==="重试"');
  await click('[data-onboarding=connect][data-target=codex]');
  await waitFor('document.getElementById("onboarding").textContent.includes("已打开的 Claude / Codex 会话需新开才会加载 Clef")');
  await click('[data-onboarding=models]');
  assert(await evaluate('document.querySelector("[data-onboarding=add]") && !document.querySelector("#onboarding .preset-grid") && document.querySelectorAll(".onboard-auth").length===4'));
  await click('[data-onboarding=finish]');
  await waitFor('document.getElementById("onboarding").classList.contains("hidden")');
  assert(store.readSettings().onboarding.completedAt>0);
  console.log('PASS M0 first-run scan, default selection, disabled client, per-row failure/retry, new-session notice and phase-one-only model page');

  await click('#btn-bridge-info');
  await waitFor('document.querySelector("#settings-custom-list [data-cli-action=detail][data-provider=cc-ocgo]")');
  await click('#settings-custom-list [data-cli-action=detail][data-provider=cc-ocgo]');
  await change('.custom-provider-card [data-model-map=haiku]','flash');
  await change('.custom-provider-card [data-network-mode]','proxy');
  assert(await evaluate('!document.querySelector(".custom-provider-card [data-network-address]").classList.contains("hidden")'));
  await click('#btn-save-settings');
  await waitFor('document.getElementById("cli-detail-save-status").textContent.includes("已保存")');
  assert.deepEqual([store.readSettings().customProviders[0].modelMap,store.readSettings().customProviders[0].network], [{haiku:'flash',sonnet:'',opus:''},{mode:'proxy',proxyUrl:'http://127.0.0.1:7897'}]);
  await click('[data-settings-tab=integrations]');
  await waitFor('document.querySelector(".integration-states")');
  assert(await evaluate('document.querySelector(".integration-states").textContent.includes("MCP 已注册")&&document.querySelector(".integration-states").textContent.includes("目标列表已同步")'));
  console.log('PASS F2/F3 form persistence and M5 individual integration states');

  store.writeSettings({onboarding:{completedAt:null,integrationSkippedAt:null,promptedTargets:[]}});
  await cdp('Page.navigate',{url:base}); await waitFor('document.querySelector("[data-onboarding-select=codex]")');
  await click('[data-onboarding=skip]'); await waitFor('document.querySelector(".onboard-auth")');
  assert(store.readSettings().onboarding.integrationSkippedAt>0);
  await click('[data-onboarding=finish]'); await waitFor('document.getElementById("onboarding").classList.contains("hidden")');
  store.writeSettings({onboarding:{completedAt:Date.now(),promptedTargets:[]}});
  await cdp('Page.navigate',{url:base+'/?hint'}); await waitFor('document.getElementById("onboarding-toast")?.classList.contains("hidden")===false');
  assert(await evaluate('document.getElementById("onboarding-toast").textContent.includes("检测到 Codex，接入 Clef？")&&!document.getElementById("onboarding-settings-dot").classList.contains("hidden")'));
  await click('[data-onboarding=dismiss]');
  const reads=await evaluate('window.__onboardingReads'); await evaluate('window.dispatchEvent(new Event("focus"))'); await waitFor(`window.__onboardingReads>${reads}`);
  assert.deepEqual([await evaluate('document.getElementById("onboarding-toast").classList.contains("hidden")'),store.readSettings().onboarding.promptedTargets],[true,['codex']]);
  assert.deepEqual(browser.exceptions,[]);
  const png=await cdp('Page.captureScreenshot',{format:'png'}); writeFileSync(join(root,'onboarding-preview.png'),Buffer.from(png.data,'base64'));
  console.log('PASS M0 skip persistence, settings dot and one-time prompt; no browser exceptions');
} finally {
  browser?.close(); server.closeAllConnections(); await new Promise(r=>server.close(r));
}
