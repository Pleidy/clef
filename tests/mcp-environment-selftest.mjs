#!/usr/bin/env node
/** Minimal CLI-to-MCP environments; isolated state, real MCP process, no model. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { installFakeClis } from './fixtures/environment.mjs';
import { mcpClient, toolText } from './fixtures/mcp-client.mjs';
import { sanitizeNativeRecording } from './fixtures/native-protocol/sanitize.mjs';
const root=mkdtempSync(join(os.tmpdir(),'clef-mcp-env-'));os.homedir=()=>root;syncBuiltinESMExports();
Object.assign(process.env,{HOME:root,ZDOTDIR:root,CLEF_HOME:join(root,'custom-clef'),CODEX_HOME:join(root,'codex'),CLEF_CODEX_HOME:join(root,'codex-home'),BRIDGE_CODEX_HOME:join(root,'codex-home'),CLAUDE_CONFIG_DIR:join(root,'claude'),CLEF_SESSION_ID:'',CLEF_ROOT_ID:'',CLEF_TURN_ID:'',CLEF_SESSION_HOST:'',CLEF_HOST_GENERATION:'',AGENT_BRIDGE_ROLE:'',CLEF_UPDATER_DISABLED:'1',AGENT_BRIDGE_PORT:'49881'});
installFakeClis(root);
const store=await import('../core/store.mjs'), runtime=await import('../core/session-runtime.mjs');
const {clefMcpEnv,atomicWriteJson}=await import('../core/store-base.mjs');
const {getAdapter}=await import('../adapters/index.mjs');
const {persistentCommand}=await import('../core/session-protocols.mjs'),{AcpTransport}=await import('../core/session-protocols-extra.mjs');
const {default:piMcp}=await import('../adapters/pi/clef-mcp.js');
const providers=['codex','claude','opencode','antigravity','pi','dsh'];store.writeSettings({providers:Object.fromEntries(providers.map(id=>[id,{enabled:true}]))});
const work=join(root,'work');mkdirSync(work);const clients=[],report={passed:false,providers:{}};
const picked=(env)=>Object.fromEntries(Object.entries(env).filter(([,value])=>typeof value==='string'&&value!==''));
async function check(env,id,label){
 assert.equal(env.CLEF_HOME,process.env.CLEF_HOME,label);assert.equal(env.AGENT_BRIDGE_PORT,process.env.AGENT_BRIDGE_PORT,label);assert(Object.values(env).every(value=>value!==''));assert(!('AGENT_BRIDGE_CUSTOM_API_KEY'in env));assert(!('OPENAI_API_KEY'in env));
 const client=mcpClient({HOME:root,PATH:process.env.PATH,...env},{inheritEnv:false});clients.push(client);
 await client.request('initialize');const listed=await client.request('tools/list');assert(listed.tools.some(t=>t.name==='agent_start'),label);assert(JSON.stringify(listed).length<12000);
 const result=await client.call('agent_list_sessions',{});assert(!result.isError,toolText(result));assert(toolText(result).includes(id),label);
 client.close();return listed.tools.length;
}
try{
 const scrubbed=sanitizeNativeRecording({text:'writer-3.local <USER>-3.local writer.local /Users/writer/project fixture-key',hostname:'writer-3.local',installationId:'installation',inputTokens:7},{username:'writer',hostname:'writer.local',home:'/Users/writer',secrets:['fixture-key']});
 assert.deepEqual(scrubbed,{text:'host.local host.local host.local <HOME>/project [REDACTED]',hostname:'host.local',installationId:'[REDACTED]',inputTokens:7});
 console.log('PASS live recording sanitizer: macOS numbered hostname aliases and legacy USER placeholders normalize before username/home/credential redaction');
 assert.deepEqual(clefMcpEnv({CLEF_HOME:'/isolated',AGENT_BRIDGE_PORT:'',AGENT_BRIDGE_SESSION:undefined,OPENAI_API_KEY:'not-forwarded',AGENT_BRIDGE_CUSTOM_API_KEY:'not-forwarded'}),{CLEF_HOME:'/isolated'});
 for(const provider of providers){report.providers[provider]={};for(const role of['master','worker']){
  const id=`env-${provider}-${role}`,job={sessionId:id,turnId:`t-${id}`,rootSessionId:id,masterSessionId:id,mode:'new',provider,role,cwd:work,prompt:'原创 MCP 环境验证',model:'fixture-model',effort:'',permissionMode:'auto',allowMcp:['clef'],headless:false,selfContainedMcp:true};
  Object.assign(process.env,{AGENT_BRIDGE_ROLE:role,AGENT_BRIDGE_CALLER:provider,AGENT_BRIDGE_MASTER_SESSION:id,AGENT_BRIDGE_SESSION:id,CLEF_SESSION_ID:id,CLEF_ROOT_ID:id,CLEF_TURN_ID:job.turnId,CLEF_SESSION_HOST:'1',CLEF_HOST_GENERATION:'7'});
  store.upsertSessionMeta(id,{...job,status:'running',dispatchAllowed:true,activeTurnId:job.turnId,permissionMode:'auto'});atomicWriteJson(runtime.hostPaths(id).lease,{pid:process.pid,generation:7,owner:'chat',acquiredAtMs:Date.now()});
  const command=getAdapter(provider).buildCommand({...job,mcpEnvironment:process.env});let env;
  if(provider==='codex'){
   const whitelist=JSON.parse(command.args.find(arg=>arg.startsWith('mcp_servers.clef.env_vars=')).split('=',2)[1]);
   for(const key of['CLEF_HOME','AGENT_BRIDGE_PORT','AGENT_BRIDGE_SESSION','CLEF_SESSION_HOST','CLEF_HOST_GENERATION'])assert(whitelist.includes(key),`${role}: ${key}`);
   env=Object.fromEntries(whitelist.filter(key=>process.env[key]).map(key=>[key,process.env[key]]));env.AGENT_BRIDGE_CALLER='codex';
   report.providers[provider][role]=await check(env,id,`${provider}/${role}/whitelist`);
   const native=persistentCommand(provider,command,runtime.hostPaths(id).dir,job);assert.equal(native.args.find(arg=>arg.startsWith('mcp_servers.clef.env_vars=')),command.args.find(arg=>arg.startsWith('mcp_servers.clef.env_vars=')));
  }else if(provider==='claude'){
   const execConfig=JSON.parse(readFileSync(command.args[command.args.indexOf('--mcp-config')+1],'utf8')).mcpServers.clef;
   assert.equal(execConfig.env.CLEF_HOME,process.env.CLEF_HOME);await check({...clefMcpEnv(),...execConfig.env},id,`${provider}/${role}/exec inherited`);
   const native=persistentCommand(provider,command,runtime.hostPaths(id).dir,job);env=JSON.parse(readFileSync(native.args[native.args.indexOf('--mcp-config')+1],'utf8')).mcpServers.clef.env;report.providers[provider][role]=await check(env,id,`${provider}/${role}/native`);
  }else if(provider==='pi'){
   piMcp({registerMcpServer(name,config){assert.equal(name,'clef');env=config.env}});report.providers[provider][role]=await check(env,id,`${provider}/${role}/rpc and exec`);
  }else{
   if(provider==='opencode'){const config=JSON.parse(command.env.OPENCODE_CONFIG_CONTENT);await check(config.mcp.clef.environment,id,`${provider}/${role}/exec`)}
   if(provider==='dsh'){const fromParent=getAdapter(provider).buildCommand({...job,mcpEnvironment:{...process.env,AGENT_BRIDGE_CALLER:'codex'}});const patch=JSON.parse(readFileSync(fromParent.args[fromParent.args.indexOf('--patch')+1],'utf8'));const entry=patch.flatMap(row=>row.insert||[row]).find(row=>row.id==='clef-mcp');assert.equal(entry.config.env.AGENT_BRIDGE_CALLER,'dsh');await check(entry.config.env,id,`${provider}/${role}/exec`)}
   if(provider==='antigravity')await check(clefMcpEnv(),id,`${provider}/${role}/exec inherited`);
   const stub={provider,emit(){},async request(method,params){if(method==='initialize')return{protocolVersion:1,agentInfo:{name:provider,version:'1.19.6'},agentCapabilities:{}};env=Object.fromEntries(params.mcpServers[0].env.map(v=>[v.name,v.value]));return{sessionId:id}}};
   await AcpTransport.prototype.initialize.call(stub,job);report.providers[provider][role]=await check(env,id,`${provider}/${role}/acp`);
  }
 }}
 console.log('PASS minimal MCP env: six drivers × master/worker, exact Codex whitelist plus HOME/PATH, native and inherited exec configs, nonempty tools and callable agent_list_sessions');
 const id='env-dsh-worker',env=clefMcpEnv();unlinkSync(runtime.hostPaths(id).lease);
 const broken=mcpClient({HOME:root,PATH:process.env.PATH,...env},{inheritEnv:false});clients.push(broken);await broken.request('initialize');assert.equal((await broken.request('tools/list')).tools.length,0);await broken.request('tools/list');assert(broken.stderr().includes('CLEF_HOME'));assert(broken.stderr().includes('lease'));
 const notices=readFileSync(store.eventsPath(id),'utf8').trim().split('\n').map(JSON.parse).filter(e=>e.type==='interaction.notice');assert.equal(notices.length,1);assert.equal(notices[0].method,'clef/mcp/lease');broken.close();
 const missing={...env};delete missing.CLEF_HOME;const wrongHome=mcpClient({HOME:root,PATH:process.env.PATH,...missing},{inheritEnv:false});clients.push(wrongHome);await wrongHome.request('initialize');assert.equal((await wrongHome.request('tools/list')).tools.length,0);assert(wrongHome.stderr().includes('CLEF_HOME'));assert(!existsSync(join(root,'.clef/state/events')),'missing namespace must not write to unrelated HOME');wrongHome.close();
 console.log('PASS MCP diagnostics: missing lease logs stderr and one session event; omitted CLEF_HOME explains empty tools without orphan state writes');
 const fake=join(root,'identity-ps');const count=join(root,'identity-count');writeFileSync(fake,`#!/bin/sh\nprintf x >> '${count}'\nprintf '%s\\n' '/fixture/core/session-host.mjs cache-session'\n`,{mode:0o700});process.env.CLEF_PS_BIN=fake;
 const leaseFile=runtime.hostPaths('cache-session').lease;const lease={pid:process.pid,generation:1,owner:'chat',acquiredAtMs:Date.now()};atomicWriteJson(leaseFile,lease);
 const resident={pid:process.pid,generation:1,status:'resident',requestedClose:false};assert(runtime.hasResidentLease(lease,resident));assert(!runtime.hasResidentLease({...lease,generation:2},resident));assert(!runtime.hasResidentLease({...lease,owner:'terminal'},resident));assert(!runtime.hasResidentLease(lease,{...resident,requestedClose:true}));assert(!runtime.hasResidentLease(lease,{...resident,pid:99999999}));
 assert(runtime.isHostPid(process.pid,'cache-session'));assert(runtime.isHostPid(process.pid,'cache-session'));assert.equal(readFileSync(count,'utf8'),'x');atomicWriteJson(leaseFile,{...lease,generation:2});assert(runtime.isHostPid(process.pid,'cache-session'));assert.equal(readFileSync(count,'utf8'),'xx');atomicWriteJson(leaseFile,{...lease,generation:2,owner:'terminal'});assert(runtime.isHostPid(process.pid,'cache-session'));assert.equal(readFileSync(count,'utf8'),'xxx');assert(!runtime.isHostPid(99999999,'cache-session'));
 console.log('PASS host identity cache: live PID check each time, unchanged lease reuses ps, generation/owner changes recheck immediately');
 report.passed=true;mkdirSync(join(store.APP_ROOT,'docs/design/delegation-p1/acceptance'),{recursive:true});writeFileSync(join(store.APP_ROOT,'docs/design/delegation-p1/acceptance/environment-checks.json'),JSON.stringify(report,null,2)+'\n');
}finally{for(const client of clients)client.close()}
