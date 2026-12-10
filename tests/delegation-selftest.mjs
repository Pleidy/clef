#!/usr/bin/env node
/** P2 native stdio/command contracts; monitor health is stubbed, HTTP/SSE is tested in delegation-ui-selftest. */
import assert from "node:assert/strict";
import os from "node:os";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { installResidentClis } from "./fixtures/resident-environment.mjs";
const root=mkdtempSync(join(os.tmpdir(),"clef-p2-data-")); os.homedir=()=>root; syncBuiltinESMExports();
Object.assign(process.env,{HOME:root,CLEF_HOME:join(root,".clef"),CODEX_HOME:join(root,"codex"),CLEF_CODEX_HOME:join(root,"codex"),BRIDGE_CODEX_HOME:join(root,"codex"),CLAUDE_CONFIG_DIR:join(root,"claude"),CLEF_SESSION_HOST:"",CLEF_HOST_GENERATION:"",CLEF_SESSION_ID:"",CLEF_ROOT_ID:"",CLEF_TURN_ID:"",AGENT_BRIDGE_ROLE:"",CLEF_UPDATER_DISABLED:"1"});installResidentClis(root,{all:true});
process.env.AGENT_BRIDGE_PORT ||= "49092";
const store=await import("../core/store.mjs"),runner=await import("../core/runner.mjs"),runtime=await import("../core/session-runtime.mjs");
const{submitSessionCommand,submitNewSessionCommand}=await import("../core/session-commands.mjs");
const{buildSingleDetail}=await import("../monitor/server.mjs");
const{monitorIdentity}=await import("../core/monitor-runtime.mjs");
const originalFetch=globalThis.fetch;
globalThis.fetch=async url=>{assert.equal(String(url),`${store.MONITOR_URL}/api/health`);return new Response(JSON.stringify({ok:true,...monitorIdentity()}))};
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),until=async(fn,label)=>{const end=Date.now()+30000;while(Date.now()<end){if(await fn())return;await sleep(15)}throw Error(label)};
const providers=["codex","claude","opencode","antigravity","pi","dsh"],work=join(root,"project");mkdirSync(work);
store.writeSettings({providers:Object.fromEntries(providers.map(id=>[id,{enabled:true,permissionMode:id==="opencode"?"full-access":"ask"}])),customProviders:[{id:"proxy",name:"ocgo",protocol:"openai-responses",baseUrl:"https://fixture.invalid",apiKey:"fixture-secret-p2",defaultDriver:"codex",models:[{id:"deepseek-v4.1-flash",efforts:["high"]}],modelProfiles:[{id:"default",alias:"默认",model:"deepseek-v4.1-flash",effort:"high",permissionMode:"ask"}]}]});
const out=join(store.APP_ROOT,"docs/design/delegation-p2");mkdirSync(out,{recursive:true});
const wire=()=>{try{return readFileSync(join(process.env.CLEF_FIXTURE_DIR,"resident-wire.jsonl"),"utf8").trim().split("\n").filter(Boolean).map(JSON.parse)}catch{return[]}};
const complete=id=>until(()=>store.readLiveState(id)?.status==="completed","session completed");
const stopHost=async id=>{runtime.hostControl(id,{type:"shutdown"});await until(()=>!runtime.isHostPid(runtime.hosts()[id]?.pid,id),"host closed")};
try{
 const proxy=store.readSettings().customProviders[0];
 for(const config of [
  {standard:{model:"deepseek-v4.1-flash",effort:"high"},deep:{model:"deepseek-deep",effort:"max"}},
  {modelProfiles:proxy.modelProfiles},
  {},
 ]){
  const settings=store.normalizeSettings({providers:{codex:{enabled:true}},customProviders:[{...proxy,modelProfiles:undefined,...config}]});
  const resolved=runner.resolveSessionOptions({customProviderId:proxy.id},{settings});
  assert.equal(resolved.model,"deepseek-v4.1-flash");assert.equal(resolved.permissionMode,"ask");
  if(config.standard||config.modelProfiles)assert.equal(resolved.effort,"high");
  assert.throws(()=>runner.resolveSessionOptions({customProviderId:proxy.id,model:""},{settings}),/必须明确指定模型/);
 }
 console.log("PASS P2 proxy defaults: legacy tiers, named default and catalog-only choose the proxy model; explicit empty stays explicit");
 for(const provider of providers)for(const role of ["master","worker"]){const marker=role==="master"?"[Clef 主会话规则]":"[Clef 子会话规则]";const r=await runner.startWorkerSession({provider,role,cwd:work,prompt:"P2 original"});assert(r.ok,r.error);await complete(r.sessionId);const pid=runtime.hosts()[r.sessionId].cliPid;const c=await submitSessionCommand({sessionId:r.sessionId,prompt:"P2 followup",clientMessageId:crypto.randomUUID()},{waitForDispatch:true});assert(c.ok,c.error);await until(()=>store.readSessionCommands(r.sessionId).turns.length===2&&store.readLiveState(r.sessionId)?.status==="completed","warm completed");assert.equal(runtime.hosts()[r.sessionId].cliPid,pid);
  const frames=wire().filter(x=>x.sessionId===r.sessionId&&x.direction==="in").map(x=>x.frame),messages=provider==="codex"?frames.filter(f=>f.method==="turn/start").map(f=>f.params.input[0].text):provider==="claude"?frames.filter(f=>f.type==="user").map(f=>f.message.content[0].text):provider==="pi"?frames.filter(f=>f.type==="prompt").map(f=>f.message):frames.filter(f=>f.method==="session/prompt").map(f=>f.params.prompt[0].text);
  assert.equal(messages.length,2);assert.equal(messages.filter(m=>m.includes(marker)).length,["codex","claude"].includes(provider)?0:1);if(provider==="codex")assert.equal(frames.filter(f=>f.method==="thread/start"&&f.params.developerInstructions?.includes(marker)).length,1);if(provider==="claude"){const launches=wire().filter(row=>row.sessionId===r.sessionId&&row.started);assert.equal(launches.length,1);assert(launches[0].args[launches[0].args.indexOf("--append-system-prompt")+1].includes(marker))}await stopHost(r.sessionId);
 }
 console.log("PASS P2 six resident transports × master/child: first/warm protocol frames, same PID, one prefix/developer/system injection only");
 const parentId="mention-parent";store.upsertSessionMeta(parentId,{provider:"codex",cwd:work,title:"原创建议",sessionRole:"master",masterSessionId:parentId,rootSessionId:parentId,status:"completed",permissionMode:"ask"});
 const cid=crypto.randomUUID(),result=await submitSessionCommand({sessionId:parentId,type:"send",prompt:"@opencode 写一个 hello2.txt",attachments:[{name:"原创便签.txt",text:"附件原文"}],clientMessageId:cid,permissionMode:"ask",model:"should-not-inherit"},{waitForDispatch:true});assert(result.ok,result.error);const child=store.getSessionMeta(result.childSessionId);assert.equal(child.permissionMode,"full-access");assert.equal(child.permissionSource,"settings-default");assert.notEqual(child.model,"should-not-inherit");assert.equal(child.masterSessionId,parentId);await complete(child.sessionId);
 assert.equal(store.readSessionCommands(parentId).turns.length,0);assert.equal(store.readLiveState(parentId),null);assert(!runtime.hosts()[parentId]);assert.equal(store.readSessionCommands(child.sessionId).turns[0].userMessage,"写一个 hello2.txt");assert.equal(store.readSessionCommands(child.sessionId).turns[0].attachments[0].text,"附件原文");assert(!store.readSessionCommands(parentId).commands.some(c=>c.commandType==="approve"));
 const detail=await buildSingleDetail(parentId);assert.equal(detail.session.delegations[0].status,"completed");assert(detail.session.delegations[0].summary);assert.equal(detail.session.delegations[0].permissionMode,"full-access");const repeated=await submitSessionCommand({sessionId:parentId,prompt:"@opencode 写一个 hello2.txt",clientMessageId:cid},{waitForDispatch:true});assert(repeated.duplicate);assert.equal((await buildSingleDetail(parentId)).session.delegations.length,1);await stopHost(child.sessionId);
 console.log("PASS P2 direct command: no parent turn/host/reasoning; raw body and attachments route to default child tier; summary projection and idempotency");
 const n=await submitNewSessionCommand({provider:"codex",asMaster:true,cwd:work,prompt:"@ocgo 写一行原创文字",clientMessageId:crypto.randomUUID()},{waitForDispatch:true});assert(n.ok,n.error);await complete(n.childSessionId);assert.equal(store.getSessionMeta(n.childSessionId).customProviderId,"proxy");assert.equal(store.readSessionCommands(n.sessionId).turns.length,0);assert.equal(store.getSessionMeta(n.sessionId).status,"completed");assert(!runtime.hosts()[n.sessionId]);await stopHost(n.childSessionId);
 console.log("PASS P2 new-chat @ proxy: metadata-only master, proxy default driver/model, no master exec or native round");
 const proxyReply=await submitSessionCommand({sessionId:parentId,prompt:"@ocgo 写一条原创便签",model:"must-not-inherit",permissionMode:"full-access",clientMessageId:crypto.randomUUID()},{waitForDispatch:true});assert(proxyReply.ok,proxyReply.error);await complete(proxyReply.childSessionId);const proxyChild=store.getSessionMeta(proxyReply.childSessionId);assert.equal(proxyChild.customProviderId,"proxy");assert.equal(proxyChild.model,"deepseek-v4.1-flash");assert.equal(proxyChild.effort,"high");assert.equal(proxyChild.permissionMode,"ask");assert.equal(store.readSessionCommands(parentId).turns.length,0);await stopHost(proxyChild.sessionId);
 console.log("PASS P2 existing-chat @ proxy: default model/effort/permission, no parent selector inheritance or parent turn");
 const ordinary=await submitSessionCommand({sessionId:n.sessionId,prompt:"普通追问",clientMessageId:crypto.randomUUID()},{waitForDispatch:true});assert(ordinary.ok,ordinary.error);await complete(n.sessionId);const firstFrames=wire().filter(row=>row.sessionId===n.sessionId&&row.direction==="in").map(row=>row.frame);assert.equal(firstFrames.filter(f=>f.method==="thread/start"&&f.params.developerInstructions?.includes("[Clef 主会话规则]")).length,1);assert.equal(firstFrames.filter(f=>f.method==="turn/start").length,1);await stopHost(n.sessionId);
 console.log("PASS P2 metadata-only parent: first later normal message starts exactly one instructed master round");
 writeFileSync(join(out,"data-checks.json"),JSON.stringify({passed:true,providers,childDefaults:true,noParentTurns:true},null,2)+"\n");
}finally{for(const h of Object.values(runtime.hosts()))if(h.pid)runtime.hostControl(h.sessionId,{type:"shutdown"});await until(()=>Object.values(runtime.hosts()).every(h=>!runtime.isHostPid(h.pid,h.sessionId)),"hosts closed");const s=store.readJsonSafe(join(runtime.HOSTS_DIR,"supervisor.json"),{});if(store.isPidAlive(s.pid))process.kill(s.pid,"SIGTERM");globalThis.fetch=originalFetch}
