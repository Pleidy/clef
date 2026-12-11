#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { installFakeClis } from './fixtures/environment.mjs';
const root = mkdtempSync(join(os.tmpdir(), 'clef-content-'));
os.homedir = () => root; syncBuiltinESMExports();
Object.assign(process.env, { HOME: root, CLEF_HOME: join(root, '.clef'), CLEF_SESSION_ID: '', CLEF_SESSION_HOST: '', CLEF_HOST_GENERATION: '' });
installFakeClis(root);
const store = await import('../core/store.mjs');
const { collectTurnImages, localImagePaths, projectThinking, finishThinking } = await import('../core/session-content.mjs');
const { geometryPng } = await import('./fixtures/geometry-image.mjs');
const cwd = join(root, 'project'); mkdirSync(cwd); writeFileSync(join(cwd, 'geometry.png'), geometryPng());
assert.deepEqual(localImagePaths('`a b.png` ![图](./geometry.png) [图](/tmp/test.webp)\n./second.jpg， /tmp/third.png\nhttps://example.com/a.png'), ['a b.png', './geometry.png', '/tmp/test.webp', './second.jpg', '/tmp/third.png']);
assert.equal(collectTurnImages({ steps: [{imagePath: './geometry.png'}], finalMessage: '`geometry.png`', changes: { files: [{path: 'geometry.png'}, {path:'removed.png',deleted:true}] } }, cwd).length, 1);
console.log('PASS local image paths: Markdown, absolute/relative/quoted, dedup and deleted images');
const t = { steps: [] };
projectThinking(t, { id:'r',text:'最终摘要',status:'completed' }, 13900);
projectThinking(t, { id:'r',text:'过时的开始',status:'running' }, 1000);
projectThinking(t, { id:'r',text:'最终摘要',status:'completed' }, 13900);
assert.equal(t.steps.length,1);assert.equal(t.steps[0].detail,'最终摘要');assert.equal(t.steps[0].status,'completed');assert.equal(t.steps[0].durationMs,12900);
const a={steps:[]};projectThinking(a,{delta:'先',sequence:1},100);projectThinking(a,{delta:'先',sequence:1},100);projectThinking(a,{delta:'看'},200);projectThinking(a,{text:'先看',status:'completed'},300);assert.equal(a.steps.length,1);assert.equal(a.steps[0].detail,'先看');a.steps.push({kind:'toolCall'});projectThinking(a,{delta:'再想'},400);finishThinking(a,500);assert.equal(a.steps.filter(s=>s.kind==='reasoning').length,2);
console.log('PASS thinking: id dedup, late start, duplicate/out-of-order snapshots and continuous anonymous chunks');
const codex=await import('../adapters/codex.mjs'),claude=await import('../adapters/claude.mjs'),pi=await import('../adapters/pi.mjs');
const {NativeTransport}=await import('../core/session-protocols.mjs'),{AcpTransport}=await import('../core/session-protocols-extra.mjs');
const sid='aabbccdd-1111-4222-8333-aabbccddeeff',tid='one';store.upsertSessionMeta(sid,{provider:'codex',cwd,status:'completed',title:'原创几何图形'});
const emit=event=>store.appendEvent(sid,{...event,turnId:tid});emit({type:'turn_start',prompt:'生成原创几何图形',ts:1000});
const native=Object.assign(new EventEmitter(),{provider:'codex',pending:new Map()});Object.setPrototypeOf(native,NativeTransport.prototype);native.on('output',frame=>codex.parseStreamLine(frame,{}).forEach(emit));native.on('event',event=>{ if(event.thinkingDelta)emit({type:'thinking',id:event.thinkingId,delta:event.thinkingDelta,status:'running',ts:1200}); });
native.onFrame({method:'item/started',params:{item:{id:'gen',type:'imageGeneration',status:'in_progress'}}});native.onFrame({method:'item/completed',params:{item:{id:'gen',type:'imageGeneration',status:'completed',savedPath:join(cwd,'geometry.png'),revisedPrompt:'原创圆和方形'}}});
native.onFrame({method:'item/started',params:{item:{id:'reason',type:'reasoning',summary:[],content:[]}}});native.onFrame({method:'item/reasoning/summaryTextDelta',params:{itemId:'reason',delta:'先检查几何图形。'}});native.onFrame({method:'item/completed',params:{item:{id:'reason',type:'reasoning',summary:[{type:'summary_text',text:'先检查几何图形。'}],content:[]}}});emit({type:'turn_complete',status:'completed',ts:15000});
const projected=store.parseBridgeEventsIncremental(store.eventsPath(sid)).turns[0];assert.equal(projected.steps.filter(s=>s.kind==='imageGeneration').length,1);assert.equal(projected.images.length,1);assert.equal(projected.images[0].revisedPrompt,'原创圆和方形');assert.equal(projected.steps.filter(s=>s.kind==='reasoning').length,1);assert(!projected.steps.find(s=>s.kind==='reasoning').detail.includes('[object Object]'));
console.log('PASS Codex 0.173 imageGeneration savedPath/revisedPrompt and reasoning item/delta normalization');
const image={type:'image',source:{type:'base64',media_type:'image/png',data:geometryPng(8,8).toString('base64')}};
const c=claude.parseStreamLine({type:'user',message:{content:[{type:'tool_result',tool_use_id:'read',content:[image]}]}},{});assert(c[0].images[0].dataUrl.startsWith('data:image/png;'));
const p=pi.parseStreamLine({type:'tool_execution_end',toolCallId:'p',result:{content:[{type:'image',mimeType:'image/png',data:image.source.data}]}},{});assert(p[0].images.length);
const acp=Object.assign(new EventEmitter(),{provider:'opencode',tools:new Map(),promptActive:true});Object.setPrototypeOf(acp,AcpTransport.prototype);let acpEvent;acp.on('event',event=>acpEvent=event);acp.onFrame({method:'session/update',params:{update:{sessionUpdate:'tool_call_update',toolCallId:'a',status:'completed',content:[{type:'content',content:{type:'image',mimeType:'image/png',data:image.source.data}}]}}});assert(acpEvent.images.length);
console.log('PASS Claude/ACP/pi image tool-result normalization');
const {waitForTargets}=await import('../core/wait.mjs');store.writeLiveState(sid,{status:'completed',turnId:tid,finalMessage:'图形已完成',completedAtMs:Date.now()});
const result=await waitForTargets({ids:[`${sid}:${tid}`],sinceMs:0,timeoutSec:1,checkParent:false});assert(result.text.includes(join(cwd,'geometry.png')) || result.text.includes('geometry.png'));
console.log('PASS child result / agent_wait includes this turn’s image paths');

const cctx={}, ce=[];
for(const frame of [
 {type:'stream_event',event:{type:'message_start',message:{id:'cm'}}},
 {type:'stream_event',event:{type:'content_block_start',index:0,content_block:{type:'thinking'}}},
 {type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'先看。'}}},
 {type:'assistant',message:{id:'cm',content:[{type:'thinking',thinking:'先看。'}]}},
]) ce.push(...claude.parseStreamLine(frame,cctx));
assert.equal(ce.find(e=>e.thinkingDelta).thinkingId,'cm:0');assert.equal(ce.find(e=>e.type==='thinking').id,'cm:0');
const pctx={}, pe=[];
for(const frame of [
 {type:'message_start',message:{role:'assistant'}},
 {type:'message_update',assistantMessageEvent:{type:'thinking_delta',contentIndex:0,delta:'想法。'}},
 {type:'message_end',message:{role:'assistant',content:[{type:'thinking',thinking:'想法。'}]}},
]) pe.push(...pi.parseStreamLine(frame,pctx));
assert.equal(pe.find(e=>e.thinkingDelta).thinkingId,pe.find(e=>e.type==='thinking').id);
const anonymous={steps:[]};for(const text of ['思考','继续']){acp.onFrame({method:'session/update',params:{update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text}}}});projectThinking(anonymous,{delta:acpEvent.thinkingDelta},Date.now());}assert.equal(anonymous.steps.length,1);assert.equal(anonymous.steps[0].detail,'思考继续');finishThinking(anonymous,Date.now());projectThinking(anonymous,{delta:'下一块'},Date.now());assert.equal(anonymous.steps.length,2);
console.log('PASS Claude/pi block identities and ACP anonymous continuity; a text/tool boundary starts a new block');

const tape = JSON.parse(readFileSync(new URL('./fixtures/native-protocol/codex-0.173-p45-ocgo.json',import.meta.url),'utf8'));
const replayed = new Map();
for (const row of tape.frames.filter(row=>row.direction==='out')) {
 let replay=replayed.get(row.sessionId);
 if(!replay){
  const transport=Object.assign(new EventEmitter(),{provider:'codex',pending:new Map()});Object.setPrototypeOf(transport,NativeTransport.prototype);
  replay={transport,context:{},sid:row.sessionId,turnId:'',atMs:row.atMs};replayed.set(row.sessionId,replay);
  const append=event=>{if(replay.turnId)store.appendEvent(replay.sid,{...event,turnId:replay.turnId,ts:replay.atMs})};
  transport.on('turn',turn=>{replay.turnId=turn.nativeTurnId;append({type:'turn_start',prompt:'真实协议回放'})});
  transport.on('output',frame=>codex.parseStreamLine(frame,replay.context).forEach(append));
  transport.on('event',event=>{if(event.thinkingDelta)append({type:'thinking',id:event.thinkingId,delta:event.thinkingDelta,status:'running'});if(event.textDelta)append({type:'thinking.end'})});
  transport.on('complete',()=>append({type:'turn_complete',status:'completed',finalMessage:replay.context.lastMessage}));
 }
 replay.atMs=row.atMs;
 const frame=JSON.parse(JSON.stringify(row.frame).replaceAll('<ISOLATED>/original-geometry',cwd));replay.transport.onFrame(frame);
}
let thoughts=0,images=0;
for(const {sid} of replayed.values())for(const turn of store.parseBridgeEventsIncremental(store.eventsPath(sid)).turns){const blocks=turn.steps.filter(step=>step.kind==='reasoning');thoughts+=blocks.length;images+=turn.images.length;assert.equal(new Set(blocks.map(step=>step.id)).size,blocks.length);assert(blocks.every(step=>step.status==='completed'&&step.durationMs>=0));}
assert(thoughts>0);assert(images>0);
console.log('PASS real ocgo/Codex main + child protocol replay: stable reasoning blocks, completion durations and generated local image paths');

const stable={steps:[]};projectThinking(stable,{delta:'想法'},1);const key=stable.steps[0].viewId;projectThinking(stable,{id:'late-id',text:'想法',status:'completed'},10);assert.equal(stable.steps.length,1);assert.equal(stable.steps[0].viewId,key);assert.equal(stable.steps[0].id,'late-id');
console.log('PASS an anonymous stream block keeps its view identity when the completion supplies a native id');

const interruptedThought={steps:[]};projectThinking(interruptedThought,{id:'identified',delta:'推理片段'},1000);finishThinking(interruptedThought,1500);assert.equal(interruptedThought.steps[0].status,'running');projectThinking(interruptedThought,{id:'identified',text:'推理片段',status:'completed'},13900);assert.equal(interruptedThought.steps[0].durationMs,12900);
console.log('PASS identified thinking waits for its protocol completion; overlapping commentary/tool events do not shorten its duration');
const { trackTurnOutput } = await import('../core/turn-output.mjs');
const timing = { startedAtMs:1000 }, outputEvents = [], outputId = 'output-timing';
const recordOutput = event => { outputEvents.push(event); store.appendEvent(outputId,{...event,turnId:'output',ts:1500}); };
trackTurnOutput(timing,{type:'error',message:'Reconnecting... 2/5'},recordOutput,1200);
trackTurnOutput(timing,{type:'stream_delta',thinkingDelta:'开始'},recordOutput,1500);
trackTurnOutput(timing,{type:'message',text:'完成'},recordOutput,1700);
const outputTurn = store.parseBridgeEventsIncremental(store.eventsPath(outputId)).turns[0];
const retryContext = {};
codex.parseStreamLine({type:'error',message:'Reconnecting... 2/5'},retryContext);
assert.deepEqual([outputEvents.filter(event=>event.type==='turn.first_output').length,outputTurn.firstOutputMs,outputTurn.reconnecting,Boolean(retryContext.isError)], [1,500,null,false]);
console.log('PASS first output is journaled once per turn; reconnect n/m is projected and clears after output without marking a fatal error');
