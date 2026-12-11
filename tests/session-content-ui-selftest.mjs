#!/usr/bin/env node
/** P4/P5, real monitor + SSE + original PNG; no real CLI or installation. */
import assert from 'node:assert/strict';
import os from 'node:os';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:net';
import { installFakeClis } from './fixtures/environment.mjs';
import { startTestChrome } from './fixtures/chrome.mjs';
import { geometryPng } from './fixtures/geometry-image.mjs';
const root = mkdtempSync(join(os.tmpdir(), 'clef-content-ui-'));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env,{ HOME:root,CLEF_HOME:join(root,'.clef'),CLEF_SESSION_ID:'',CLEF_SESSION_HOST:'',CLEF_HOST_GENERATION:'',CLEF_UPDATER_DISABLED:'1' });
installFakeClis(root);
const reserved=createServer();await new Promise(r=>reserved.listen(0,'127.0.0.1',r));process.env.AGENT_BRIDGE_PORT=String(reserved.address().port);await new Promise(r=>reserved.close(r));
const store=await import('../core/store.mjs'),cp=await import('../core/checkpoints.mjs');
const {server}=await import('../monitor/server.mjs');await new Promise(r=>server.listen(Number(process.env.AGENT_BRIDGE_PORT),'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}`,cwd=join(root,'project');mkdirSync(cwd);
const parent='11111111-aaaa-4111-8111-111111111111',child='22222222-aaaa-4222-8222-222222222222',running='33333333-aaaa-4333-8333-333333333333';
const now=Date.now(),emit=(id,event)=>store.appendEvent(id,event);
function meta(id,title,status='completed',extra={}){store.upsertSessionMeta(id,{sessionId:id,provider:'codex',cwd,title,status,sessionRole:'master',permissionMode:'ask',createdAtMs:now-15000,updatedAtMs:Date.now(),...extra})}
meta(parent,'原创几何图形 · 主会话');meta(child,'绘制原创几何图形','completed',{parentSessionId:parent,masterSessionId:parent,sessionRole:'worker',createdAtMs:now-12000});
for(const id of [parent,child])emit(id,{type:'turn_start',turnId:'one',prompt:id===parent?'让子会话用代码绘制圆和方形':'用代码绘制原创几何图形',ts:now-14000});
const checkpoint=await cp.beginCheckpoint(child,'one',cwd);writeFileSync(join(cwd,'geometry.png'),geometryPng());const changes=await cp.finishCheckpoint(checkpoint);
emit(child,{type:'action',turnId:'one',id:'img',kind:'imageGeneration',imagePath:join(cwd,'geometry.png'),revisedPrompt:'米色背景，青色圆形与赭色方块。原创几何构图。',status:'completed'});
emit(child,{type:'turn.changes',turnId:'one',changes});
for(const id of [parent,child]){emit(id,{type:'turn_complete',turnId:'one',status:'completed',durationMs:12900,finalMessage:id===child?'已完成：`geometry.png`。':'子会话已完成原创图形。',ts:now-1000});store.writeLiveState(id,{status:'completed',turnId:'one',finalMessage:id===child?'几何图形已完成':'子会话已完成原创图形',completedAtMs:now-1000})}
const nativeId='55555555-aaaa-4555-8555-555555555555',nativeDir=join(process.env.CODEX_HOME,'sessions');mkdirSync(nativeDir,{recursive:true});writeFileSync(join(nativeDir,`rollout-${nativeId}.jsonl`),[JSON.stringify({timestamp:new Date(now-12000).toISOString(),type:'session_meta',payload:{id:nativeId,cwd}}),JSON.stringify({timestamp:new Date(now-12000).toISOString(),type:'event_msg',payload:{type:'task_started',turn_id:'native-live'}})].join('\n')+'\n');
meta(running,'推理块与生成状态','running',{nativeSessionId:nativeId});emit(running,{type:'turn_start',turnId:'live',prompt:'先整理原创几何图形的构图，再生成图片。',ts:now-12000});emit(running,{type:'turn.native',turnId:'live',nativeTurnId:'native-live'});emit(running,{type:'process.started',turnId:'live',ts:now-12000});emit(running,{type:'thinking',id:'reason-one',turnId:'live',text:'先确认画面结构。\n'+('使用圆形与方块建立平衡，不引入其他元素。\n'.repeat(35))+'最后检查留白与配色。',status:'running',ts:now-12000});store.writeLiveState(running,{status:'running',turnId:'live',turnStartedAtMs:now-12000,currentStep:{kind:'thinking',label:'思考中',startedAtMs:now-12000}});
const mention='44444444-aaaa-4444-8444-444444444444';meta(mention,'@ 代理端图片结果','completed',{masterSessionId:mention});emit(mention,{type:'command.accepted',clientMessageId:'mention-png',commandType:'delegate',content:{prompt:'生成原创图形',delegation:{name:'ocgo',provider:'codex',customProviderId:'proxy'}}});emit(mention,{type:'command.delivered',clientMessageId:'mention-png',result:{childSessionId:child}});
const screenshots=[],pause=ms=>new Promise(r=>setTimeout(r,ms));let browser;
try{
 browser=await startTestChrome();const {evaluate,waitFor,cdp}=browser;
 const nav=async id=>{await evaluate('window.__oldContent=true');await cdp('Page.navigate',{url:`${base}/?sessionId=${id}`});await waitFor('!window.__oldContent&&typeof window.__agentBridgeSelect==="function"');};
 const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
 const shots=async(folder,name)=>{const out=join(store.APP_ROOT,`docs/design/${folder}`);mkdirSync(out,{recursive:true});for(const[theme,width]of[['light',1440],['dark',1440],['light',390]]){await cdp('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:2,mobile:false});await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});await evaluate('document.fonts.ready.then(()=>true)');await pause(60);assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'),name+' viewport');const png=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false}),path=join(out,`${name}-${width===390?'narrow':theme}.png`);writeFileSync(path,Buffer.from(png.data,'base64'));screenshots.push(path)}};
 await nav(parent);await waitFor('document.querySelector("[data-block-key=\\"turn:one\\"] > .turn-images img")?.naturalWidth>0 && document.querySelector(".delegation-card .turn-images img")?.naturalWidth>0');
 assert.equal(await evaluate('document.querySelectorAll("[data-block-key=\\"turn:one\\"] > .turn-images img").length'),1);
 await shots('delegation-p4','parent-and-child');await click('[data-block-key="turn:one"] > .turn-images [data-action="zoom-image"]');await waitFor('!document.getElementById("image-lightbox").classList.contains("hidden")');await shots('delegation-p4','image-preview');await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');await waitFor('document.getElementById("image-lightbox").classList.contains("hidden")');
 await nav(mention);await waitFor('document.querySelector(".delegation-card .turn-images img")?.naturalWidth>0');assert.equal(await evaluate('document.querySelectorAll("#detail-stream .turn-group").length'),0);await shots('delegation-p4','mention-child-images');
 await nav(child);await waitFor('document.querySelector(".image-preview-link") && document.querySelector(".turn-images img")?.naturalWidth>0');await click('[data-action="load-turn-diff"]');await waitFor('document.querySelector(".file-image-diff img")?.naturalWidth>0');assert(!await evaluate('document.querySelector(".turn-diff").innerText.includes("+0")'));await shots('delegation-p4','image-diff');
 const get=path=>fetch(`${base}/api/image?sessionId=${child}&path=${encodeURIComponent(path)}`);
 assert.equal((await get('geometry.png')).status,200);const outside=join(root,'private.png');writeFileSync(outside,geometryPng(8,8));symlinkSync(outside,join(cwd,'escape.png'));assert.equal((await get(outside)).status,403);assert.equal((await get('escape.png')).status,403);assert.equal((await get('../private.png')).status,403);assert.equal((await get('x.svg')).status,403);
 console.log('PASS P4 images outside duration, parent + child cards, path preview, lightbox/Esc, image diff and unchanged scoped image security');
 await nav(running);await waitFor('document.querySelectorAll(".thinking-block").length===1');assert(await evaluate('document.querySelector(".thinking-detail").classList.contains("hidden")'));assert(await evaluate('document.querySelector(".thinking-toggle").innerText.includes("正在思考")'));assert(!await evaluate('document.querySelector(".live-status-row").innerText.includes("正在思考")'));await evaluate('window.__thinkingNode=document.querySelector(".thinking-block");window.__thinkingDetail=document.querySelector(".thinking-detail");window.__thinkingToggle=document.querySelector(".thinking-toggle")');await shots('delegation-p5','thinking-collapsed');await click('.thinking-toggle');await waitFor('!document.querySelector(".thinking-detail").classList.contains("hidden")');await evaluate('document.querySelector(".thinking-detail").scrollTop=50');
 emit(running,{type:'thinking',turnId:'live',id:'reason-one',delta:' 色彩方案已经确定。',status:'running'});store.writeLiveState(running,{status:'running',turnId:'live',turnStartedAtMs:now-12000,currentStep:{kind:'thinking',label:'思考中',startedAtMs:now-12000}});
 await waitFor('document.querySelector(".thinking-detail").textContent.includes("色彩方案已经确定")');assert(await evaluate('document.querySelector(".thinking-block")===window.__thinkingNode&&document.querySelector(".thinking-detail")===window.__thinkingDetail&&document.querySelector(".thinking-toggle")===window.__thinkingToggle'));assert(await evaluate('document.querySelector(".thinking-detail").scrollTop===50'));assert(await evaluate('document.querySelector(".thinking-detail").clientHeight<=240'));await shots('delegation-p5','thinking-expanded');
 emit(running,{type:'thinking',turnId:'live',id:'reason-one',status:'completed',durationMs:12900});emit(running,{type:'thinking',turnId:'live',id:'reason-two',text:'继续核对留白。',status:'completed',durationMs:2100});emit(running,{type:'action',turnId:'live',id:'gen-live',kind:'imageGeneration',status:'running'});store.writeLiveState(running,{status:'running',turnId:'live',currentStep:{kind:'imageGeneration',label:'正在生成图片'}});await waitFor('document.querySelector(".image-generation-step")?.textContent.includes("正在生成图片")');await shots('delegation-p4','generation-running');
 emit(running,{type:'turn_complete',turnId:'live',status:'completed',durationMs:15000,finalMessage:'构图已确认。'});store.writeLiveState(running,{status:'completed',turnId:'live',finalMessage:'构图已确认。'});await waitFor('document.querySelector(".thinking-total")?.textContent.includes("思考 2 段 · 合计 15 秒")');await click('[data-block-key="turn:live"] .turn-duration-btn');await waitFor('document.querySelector(".thinking-time")?.textContent.includes("15.0 秒")');await shots('delegation-p5','thinking-completed');
 console.log('PASS P5 one collapsed row/id, elapsed time, stable DOM + expansion + scroll across SSE and completed thinking duration');

 // Encrypted Codex reasoning has an id and duration but no visible summary.
 const feedback=Date.now(),turn='empty-feedback',feedbackId='66666666-aaaa-4666-8666-666666666666';
 meta(feedbackId,'Codex · 空摘要与执行状态','running');
 emit(feedbackId,{type:'turn_start',turnId:turn,prompt:'核对原创便签，保留三个推理块和两次命令的顺序。',ts:feedback-15*60000});
 emit(feedbackId,{type:'turn.native',turnId:turn,nativeTurnId:'native-feedback'});
 for(let n=0;n<3;n++){
   emit(feedbackId,{type:'thinking',turnId:turn,id:`empty-${n}`,status:'running',ts:feedback-60000+n*16000});
   emit(feedbackId,{type:'thinking',turnId:turn,id:`empty-${n}`,status:'completed',ts:feedback-45300+n*16000});
   if(n<2)emit(feedbackId,{type:'action',turnId:turn,id:`cmd-${n}`,kind:'commandExecution',label:n?'cat notes.txt':'ls -la',detail:n?'cat notes.txt':'ls -la',status:'completed',ts:feedback-45000+n*16000});
 }
 const setLive=stream=>store.writeLiveState(feedbackId,{status:'running',turnId:turn,turnStartedAtMs:feedback-15*60000,currentStep:{kind:'thinking',startedAtMs:feedback-15*60000},stream},{allowNewTurn:true});
 setLive({thinkingTokens:2400});
 await nav(feedbackId);await waitFor('document.querySelector(".flow-group-toggle")?.textContent.includes("执行 2 条命令 · 思考 44 秒")&&document.querySelector(".live-status-main")?.textContent==="进行中"');
 assert.equal(await evaluate('document.querySelectorAll(".thinking-block button,.thinking-block .thinking-detail,.thinking-block .thinking-chevron").length'),0);
 assert.equal(await evaluate('document.querySelectorAll(".thinking-label").length'),0);
 const detail=await (await fetch(`${base}/api/session?id=${feedbackId}`)).json();
 assert.equal((detail.session||detail).currentStep.kind,'running','stale token totals never synthesize a running thought');
 await shots('delegation-final/feedback','empty-blocks-between-commands');
 emit(feedbackId,{type:'turn.first_output',turnId:turn,durationMs:12400});emit(feedbackId,{type:'turn.reconnecting',turnId:turn,attempt:2,total:5});
 await waitFor('document.querySelector(".turn-reconnecting")?.textContent.includes("上游重连中 2/5")');assert(await evaluate('document.querySelector(".turn-first-output").textContent.includes("12.4 秒")'));
 emit(feedbackId,{type:'turn.reconnecting',turnId:turn,attempt:null});
 emit(feedbackId,{type:'action',turnId:turn,id:'live-command',kind:'commandExecution',label:'cat notes.txt',detail:'cat notes.txt',status:'running'});setLive({});
 await waitFor('document.querySelector(".live-status-main")?.textContent.startsWith("正在执行")');
 await shots('delegation-final/feedback','command-status');
 emit(feedbackId,{type:'action.updated',turnId:turn,id:'live-command',kind:'commandExecution',status:'completed'});
 emit(feedbackId,{type:'thinking',turnId:turn,id:'empty-running',status:'running',ts:Date.now()-3000});setLive({});
 await waitFor('document.querySelector("[data-thinking-id=empty-running] .thinking-title")?.textContent==="正在思考"');
 assert.equal(await evaluate('document.querySelectorAll("[data-thinking-id=empty-running] button,[data-thinking-id=empty-running] .thinking-detail,[data-thinking-id=empty-running] .thinking-summary").length'),0);
 const current=await (await fetch(`${base}/api/session?id=${feedbackId}`)).json(),step=(current.session||current).currentStep;
 assert.equal(step.kind,'thinking');assert.equal(step.id,'empty-running');assert(Date.now()-step.startedAtMs<10000,'reasoning uses block clock, not the 15-minute turn');
 assert(!await evaluate('document.querySelector(".live-status-row").textContent.includes("正在思考")'),'flow and bottom do not duplicate thinking');
 await shots('delegation-final/feedback','empty-running');
 emit(feedbackId,{type:'thinking',turnId:turn,id:'empty-running',delta:'先核对便签的原创措辞。',status:'running'});
 await waitFor('document.querySelector("[data-thinking-id=empty-running] .thinking-toggle")');
 assert(await evaluate('document.querySelector("[data-thinking-id=empty-running] .thinking-detail").classList.contains("hidden")'));
 await click('[data-thinking-id=empty-running] .thinking-toggle');
 emit(feedbackId,{type:'thinking',turnId:turn,id:'empty-running',delta:' 再检查行间距。',status:'running'});
 await waitFor('document.querySelector("[data-thinking-id=empty-running] .thinking-detail")?.textContent.includes("行间距")');
 assert(!await evaluate('document.querySelector("[data-thinking-id=empty-running] .thinking-detail").classList.contains("hidden")'));
 assert.equal(await evaluate('document.querySelectorAll("[data-thinking-id=empty-running]").length'),1);
 console.log('PASS encrypted/empty reasoning: no expand affordance, mixed-step density, true block clock, command/gap statuses and text arriving without duplicate ids');
 writeFileSync(join(store.APP_ROOT,'docs/design/delegation-final/feedback/ui-checks.json'),JSON.stringify({passed:true,screenshots:screenshots.filter(p=>p.includes('/feedback/')),themes:['light','dark'],widths:[1440,390],emptyBlocks:3,exceptions:browser.exceptions.length},null,2));
 assert.deepEqual(browser.exceptions,[]);
 for(const folder of ['delegation-p4','delegation-p5'])writeFileSync(join(store.APP_ROOT,`docs/design/${folder}/ui-checks.json`),JSON.stringify({passed:true,screenshots:screenshots.filter(p=>p.includes(folder)),themes:['light','dark'],widths:[1440,390],exceptions:0},null,2));
}finally{browser?.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
