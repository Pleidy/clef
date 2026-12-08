import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '..');
const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const icons = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-1l2 6M4 12l2 6a7 7 0 0 0 12-1"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M15 8V4H4v11h4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  split: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  arrow: '<path d="M12 20V4m-6 6 6-6 6 6"/>',
  folder: '<path d="M3 7V5h7l2 3h9v12H3z"/>',
  shield: '<path d="m12 3 8 3v6c0 4-5 8-8 9-3-1-8-5-8-9V6z"/><path d="m8 12 3 3 5-6"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.more}</svg>`;
const logo = '<img class="v5-logo" src="../../../../monitor/favicon.png" width="26" height="26" alt="Clef">';
const btn = (text, cls = '', extra = '') => `<button type="button" class="v5-button ${cls}" ${extra}>${text}</button>`;
const iconBtn = (name, label, cls = '') => `<button type="button" class="v5-icon ${cls}" aria-label="${label}" title="${label}">${icon(name)}</button>`;
const marks = { Codex: ['‹›', 'blue'], 'Claude Code': ['✳', 'orange'], Antigravity: ['△', 'green'], Agy: ['△', 'green'], OpenCode: ['▣', 'purple'], pi: ['π', 'pink'], dsh: ['◫', 'cyan'] };
function mark(name, large = false) {
  const [symbol, tone] = marks[name] || marks.Codex;
  return `<span class="v5-mark ${tone} ${large ? 'large' : ''}" aria-hidden="true">${symbol}</span>`;
}

const sessions = [
  ['多模型接入方案分析', 'Claude Code', '09:44', '179.15M', 'waiting', '待确认', 'selected'],
  ['goRun 登录接口排查', 'Codex', '运行 08:42', '1.32M', 'running', '', ''],
  ['aiall 模型路由审查', 'Claude Code', '排队 01:20', '—', 'queued', '排队', ''],
  ['Clef 架构升级与中控分屏', 'Agy', '昨天', '40.74M', '', '', ''],
  ['Clef 全量借鉴优化构建（P0+P1）', 'Agy', '12/7', '58.26M', '', '', ''],
  ['claude-manager 用量界面优化', 'Codex → Agy', '12/6', '3.46M', 'error', '', ''],
  ['rhino3d 鸿蒙对标修复（1）', 'Claude → Codex', '12/6 13:15', '292.94M', '', '', 'hovered'],
  ['工作区隔离与依赖队列', 'OpenCode', '12/6', '940K', '', '', ''],
  ['字体与侧栏密度调整', 'pi', '12/5', '620K', '', '', ''],
  ['原生会话 · 查看执行记录', 'Codex · 原生', '12/4', '2.84M', '', '', ''],
  ['旧桥历史 · 项目工作目录', 'Agy · 旧桥', '12/3', '6.70M', '', '', ''],
];
function sessionRow([title, provider, time, usage, status, flag, state]) {
  const providerName = provider.startsWith('Claude') ? 'Claude Code' : provider.startsWith('Agy') ? 'Agy' : provider.split(' ')[0];
  return `<div class="v5-row ${state ? `is-${state}` : ''}" tabindex="0" title="${esc(`${title} · ${provider} · ${time} · ${usage} tokens`)}" ${state === 'selected' ? 'aria-current="true"' : ''}>
    <span class="v5-dot ${status}"></span><div class="v5-row-top"><span class="v5-row-title">${title}</span>${flag ? `<span class="v5-row-state ${status}">${flag}</span>` : ''}</div>
    <div class="v5-row-meta"><span class="v5-row-provider">${mark(providerName)}<span>${provider}</span></span><span class="v5-row-tail"><span class="v5-row-reading">${time} · ${usage}</span><span class="v5-row-actions">${iconBtn('copy', '复制终端接管命令')}${iconBtn('trash', '删除会话')}</span></span></div>
  </div>`;
}
function sidebar(settings = false, scene = '', masterProvider = 'Claude Code') {
  const items = sessions.map(item => [...item]);
  const completed = scene.endsWith('complete');
  if (completed) {
    items[0][2] = '14:55'; items[0][4] = 'done'; items[0][5] = '';
    if (scene === 'single-complete') {
      items[0] = ['多模型接入方案分析', 'Claude Code', '30 分钟前', '179.15M', 'done', '', 'selected'];
      items[3] = ['Clef 架构升级与中控分屏', 'Agy', '1 小时前', '40.74M', '', '', ''];
    }
  }
  items[0][1] = masterProvider;
  const currentItems = completed ? items.slice(1, 3) : items.slice(0, 3);
  const historyItems = completed ? [items[0], ...items.slice(3)] : items.slice(3);
  return `<aside class="v5-sidebar" aria-label="${settings ? '设置导航' : '会话列表'}"><div class="v5-brand">${logo}<b>Clef</b><span class="v5-online"></span><div class="v5-brand-actions">${iconBtn('plus', '新建会话', 'new')}${iconBtn('settings', '设置')}${iconBtn('refresh', '刷新')}</div></div>
    ${settings ? `<nav class="v5-settings-nav"><p>设置</p><a class="selected" href="01-cli-table.html">▦ <span>执行端</span><small>3 / 6</small></a><a href="#general">☷ <span>常规</span></a><a href="#mcp">↗ <span>多端 MCP 接入</span><small>3 / 3</small></a><a href="#version">↓ <span>版本更新</span><small>v1.1.0</small></a></nav><p class="v5-settings-note">本机 CLI 与 API Key 服务商<br>在「执行端」中统一管理。</p>` : `<div class="v5-search">${icon('search')}<span>搜索标题、项目或 ID…</span><kbd>⌘ K</kbd></div><div class="v5-source"><span>桥接会话 · 38</span><span>全部执行端 ⌄</span></div><div class="v5-group"><span>当前 · ${currentItems.length}</span><span>⌄</span></div><div class="v5-session-list">${currentItems.map(sessionRow).join('')}</div><div class="v5-group"><span>历史 · ${historyItems.length}</span><button type="button">清理已完成</button></div><div class="v5-session-list">${historyItems.map(sessionRow).join('')}</div>`}
    <footer class="v5-sidebar-footer"><span>Clef v1.1.0</span><a href="01-cli-table.html">${icon('settings')} 设置</a></footer></aside>`;
}
function shell(content, { narrow = false, settings = false, newSession = false, scene = '', masterProvider = 'Claude Code' } = {}) {
  return `<div class="v5-chrome"><i></i><i></i><i></i><strong>Clef</strong></div><div class="v5-layout ${narrow ? 'is-narrow' : ''}">${sidebar(settings, scene, masterProvider)}<main class="v5-main"><div class="v5-toolbar"><span>☰</span><strong>${settings ? '设置 / 执行端' : newSession ? '新建主会话' : 'Clef / 协作工作区'}</strong>${settings || newSession ? '<a class="v5-return" href="03a-hub-A-running.html">返回当前会话 ↗</a>' : '<nav class="v5-tabs" aria-label="工作区视图"><a class="selected" href="03a-hub-A-running.html">中控版面</a><button type="button">分屏</button><button type="button">单会话</button></nav>'}</div>${content}</main></div>`;
}

const stepData = [
  ['A','Antigravity','方案审核','审核接口与权限边界','04:12',620],
  ['B','Claude Code','方案修改','根据审核意见修订方案','03:28',540],
  ['C','Codex','构建实现','实现模型接入与调用链','08:42',1320],
  ['A','Antigravity','实现审核','检查协议与兼容性','03:16',480],
  ['C','Codex','问题修复','修复流式输出与错误处理','05:04',860],
  ['B','Claude Code','方案复核','复核修复范围与测试结果','03:57',710],
  ['C','Codex','继续修复','调整协议映射与错误处理','04:21',640],
  ['A','Antigravity','验收复核','确认旧版兼容性检查范围','02:18',390],
  ['B','Claude Code','补充修改','调整兼容性验收方案','02:52',450],
  ['C','Codex','补充构建','补齐兼容适配与测试','06:11',930],
  ['A','Antigravity','回归审核','检查新增兼容覆盖','03:38',520],
  ['C','Codex','最终修复','处理回归检查中的遗漏','04:06',610],
  ['B','Claude Code','最终审核','核对完整修改与测试结论','03:19',460],
  ['A','Antigravity','验收','确认结果可整合','02:47',380],
];
const formatTokens = value => value>=1000?`${(value/1000).toFixed(2)}M`:`${value}K`;
function getSteps(count=8,running=false,short=false) {
  const turns={A:0,B:0,C:0};
  const raw=short?[stepData[2],stepData[4]]:count===9?[...stepData.slice(0,8),['A','Agy','续接验收','按用户决定完成兼容性复核','03:17',480]]:stepData.slice(0,count);
  return raw.map(([session,provider,phase,preview,time,tokens],i)=>({number:i+1,session,provider,phase,preview,time,tokens,turn:++turns[session],state:running&&i===6?'running':running&&i===7?'waiting':count===9&&i===7?'answered':'done'}));
}

const roleLabel = phase => phase.includes('修复')?'修复':phase.includes('修改')?'修改':phase.includes('构建')?'构建':phase.includes('验收')?'验收':phase.includes('复核')?'复核':'审核';
const sessionLabel = step => `${step.session}·T${step.turn}`;
function enrich(steps,short) {
  const minutes=[8,12,16,25,28,34,40,42,45,48,54,58,63,67];
  return steps.map(step=>({...step,title:step.preview,role:roleLabel(step.phase),started:short?(step.number===1?'09:08:00':'09:16:42'):`${String(9+Math.floor(minutes[step.number-1]/60)).padStart(2,'0')}:${String(minutes[step.number-1]%60).padStart(2,'0')}:00`}));
}
function node(step,selected,terminal=false) {
  const running=step.state==='running',waiting=step.state==='waiting';
  const state=running?'运行中':waiting?'待确认':step.state==='queued'?'排队':'✓';
  const badge=running?`<span class="vr-node-badge current" data-floating data-line-safe><i class="vr-pulse" aria-hidden="true"></i>当前 · 第 ${String(step.number).padStart(2,'0')} 步</span>`:waiting?'<span class="vr-node-badge attention" data-floating data-line-safe>需要你处理</span>':terminal?`<span class="vr-node-badge finished" data-floating data-line-safe>最后 · 第 ${String(step.number).padStart(2,'0')} 步</span>`:'';
  return `<button type="button" class="vr-node session-${step.session.toLowerCase()} ${step.state} ${selected?'is-selected':''} ${terminal?'is-terminal':''}" data-step="${step.number}" data-session="${step.session}" data-turn="${step.turn}" data-state="${step.state}" data-model="${esc(JSON.stringify(step))}" aria-label="步骤 ${step.number}，${step.provider}，${step.title}，${sessionLabel(step)}，${state==='✓'?'已完成':state}，耗时 ${step.time}，${formatTokens(step.tokens)} tokens" aria-pressed="${selected}">${badge}<span class="vr-node-top"><span class="vr-number" data-line-safe>${String(step.number).padStart(2,'0')}</span>${mark(step.provider)}<span class="vr-provider-name" data-line-safe>${step.provider}</span><span class="vr-session" data-line-safe>${sessionLabel(step)}</span><span class="vr-node-status" data-line-safe>${running?'<i class="vr-ring" aria-hidden="true"></i>':''}${state}</span></span><span class="vr-node-title" data-line-safe data-title-source="label" title="${esc(step.title)}">${step.title}</span>${running?'<span class="vr-live" data-line-safe>实时 · 对齐协议映射字段</span>':''}<span class="vr-node-meta"><span class="vr-clock" data-line-safe>${step.time}</span><span aria-hidden="true" data-line-safe>·</span><span class="vr-tokens" data-line-safe>${formatTokens(step.tokens)} tokens</span></span></button>`;
}
function inspector(step,compact) {
  return `<section class="vr-inspector ${step.state==='running'?'is-running':''} ${compact?'is-compact':''}" aria-label="步骤详情检查器" data-selected="${step.number}"><div><div class="vr-inspector-kicker"><b data-inspector="number">步骤 ${String(step.number).padStart(2,'0')}</b><span>·</span><span data-inspector="identity">${step.provider} · ${sessionLabel(step)}</span><span>· 步骤详情</span></div><h3 data-inspector="title">${step.title}</h3><p class="vr-inspector-copy" data-inspector="summary">${step.state==='running'?'正在调整协议映射与错误处理，已完成前一轮审核反馈的定位。':step.preview+'，执行结果已回收至主会话。'}</p></div><dl class="vr-inspector-metrics"><div><dt>耗时</dt><dd data-inspector="duration">${step.time}</dd></div><div><dt>用量</dt><dd data-inspector="usage">${formatTokens(step.tokens)} tokens</dd></div><div><dt>开始时间</dt><dd data-inspector="started">${step.started}</dd></div><div><dt>状态</dt><dd data-inspector="state">${step.state==='running'?'运行中':step.state==='waiting'?'待确认':'已完成'}</dd></div></dl><footer class="vr-inspector-footer"><span class="vr-inspector-context" data-inspector="context">${step.state==='running'?'实时步骤 · 自动权限 · 等待回执':'已回主会话 · 当前 turn 的执行记录'}</span><div class="vr-inspector-actions">${btn('查看会话 ↗')}${btn('+ 分屏')}<details class="v5-more"><summary aria-label="所选步骤的更多操作">${icon('more')}</summary><div class="v5-menu"><p data-inspector="record">会话 ${step.session} · turn ${step.turn} · ${step.provider}</p><button type="button">查看该 turn 的完整记录</button><button type="button">依赖与排队记录</button><button type="button">worktree / 嵌套记录</button></div></details></div></footer></section>`;
}
function history(dir,selected,open) {
  const stem=dir==='A'?'03a-hub-A':'03b-hub-B';
  return `<details class="vr-history" ${open?'open':''}><summary class="v5-button" aria-label="选择历史轮次">◷ 历史轮次 ⌄</summary><div class="v6-history-popover"><header><b>选择轮次</b><span>3 轮 · 一次展示一轮</span></header>${[
    [3,'多模型接入与协作流转',8,'36:21','5.56M','进行中',`${stem}-running`],
    [2,'执行端管理与兼容修复',14,'1:02:14','8.91M','已完结',`${stem}-long`],
    [1,'小范围样式修正',2,'13:46','2.18M','已完结',`${stem}-short`],
  ].map(([n,title,count,time,usage,state,href])=>`<a class="v6-history-option ${selected===n?'selected':''}" href="${href}.html"><div>第 ${n} 轮 · ${title}${n===3?'<small>当前</small>':''}<span>${selected===n?'✓ 已选':state}</span></div><p><span>${count} 步</span><span>${time}</span><span>${usage} tokens · ${state}</span></p></a>`).join('')}<p class="v6-history-caption">选择后替换主区域；当前任务继续运行。</p></div></details>`;
}
function question() {
  return `<aside class="v5-attention vr-question" aria-label="需要你处理"><header><h3>需要你处理</h3><span>1 项</span></header><p class="vr-question-target">步骤 08 · Antigravity · A·T3 · 普通风险</p><h4>本轮复核是否包含旧版兼容性？</h4><p>这会决定验收检查的范围。步骤 07 的已知问题修复可并行继续。</p><div class="v5-options" role="group" aria-label="选择验收范围"><button type="button" class="v5-option" aria-pressed="false">包含旧版兼容性</button><button type="button" class="v5-option" aria-pressed="false">只验收本次改动</button><button type="button" class="v5-option selected" aria-pressed="true">其它 ✓</button></div><label for="vr-answer">你的选择或需求</label><textarea id="vr-answer">包含旧版兼容性；现有修复可并行继续。</textarea><small>提交后续接 A 会话，形成下一次 turn</small>${btn('按此需求继续 ↗','primary')}<button type="button" class="v5-question-link" data-select-step="8">选中步骤 08 ↗</button></aside>`;
}
function canvas(steps,{running,long,short,masterProvider}) {
  const selected=running?7:steps.length;
  const end=running?'<div class="vr-boundary vr-end-a future" data-boundary="end" data-end-state="waiting"><h3 data-line-safe>完结 ·</h3><p class="vr-end-phase" data-line-safe>验收与整合</p><p class="vr-end-copy" data-line-safe>等待 07 / 08</p></div>':`<div class="vr-boundary vr-end-a complete" data-boundary="end" data-end-state="complete"><header><strong><i aria-hidden="true">✓</i><span data-line-safe>完结</span></strong><time data-line-safe>${long?'10:10':'09:22'}</time></header><p class="vr-end-copy"><span data-line-safe>验收与整合</span><span class="vr-end-divider" aria-hidden="true" data-line-safe>·</span><span data-line-safe>全部结果已回收</span></p></div>`;
  return `<div class="vr-main-area"><section class="vr-canvas direction-A ${long?'is-long':''} ${short?'is-short':''}" data-direction="A" data-mode="${long?'long':short?'short':'running'}" data-running="${running}" aria-label="主干流转 · 当前所选轮次"><header class="vr-canvas-head"><span>${long?'01–04 →　05–09 ←　10–14 → · 蛇形流转':short?'同一会话的两次续接':'01–04 →　05–08 ← · 07 / 08 并行'}</span><span class="vr-legend"><i></i>主会话主线<i class="back"></i>子会话</span></header><svg class="vr-svg" aria-label="粗主线按左右往返蛇形推进；细支线为执行端配色，行末短 U 形转弯"></svg><article class="vr-main vr-main-a" data-main="true"><div class="vr-main-head">${logo}<h3 data-line-safe>主会话</h3></div><p class="vr-main-cli">${mark(masterProvider)}<span data-line-safe>${masterProvider} 主控</span></p><p class="vr-main-task" data-line-safe>构建协作执行方案</p><div class="vr-main-start" data-boundary="start"><strong data-line-safe><i></i>开始</strong><time data-line-safe>09:08</time></div></article>${steps.map(step=>node(step,step.number===selected,!running&&step.number===selected)).join('')}${end}${short?'<footer class="vr-canvas-note"><span data-line-safe>C·T1 / C·T2 · 同一 Codex 会话</span><span data-line-safe>点选步骤查看详情</span></footer>':''}</section>${inspector(steps.find(step=>step.number===selected),long)}</div>`;
}
function hub({dir='A',running=false,long=false,short=false,picker=false}={}) {
  const steps=enrich(getSteps(long?14:short?2:8,running,short),short), round=long?2:short?1:3;
  const stem=dir==='A'?'03a-hub-A':'03b-hub-B';
  const masterProvider=long?'Codex':short?'Antigravity':'Claude Code';
  const masterColor={'Claude Code':'var(--v5-orange)',Codex:'var(--primary)',Antigravity:'var(--v5-green)'}[masterProvider];
  const masterId=long?'local_cx':short?'local_ag':'local_9a';
  const result=shell(`<div class="vr-content" data-master-provider="${masterProvider}" style="--vr-master:${masterColor}"><header class="vr-project"><div><h1>多模型接入方案分析</h1><p class="vr-project-context">${mark(masterProvider)} ${masterProvider} 主控 <span>· 默认队列</span><code>master: ${masterId}</code><span>· 累计 179.15M tokens</span></p></div><div class="vr-project-actions">${btn(`${icon('split')} 一键分屏（${short?1:3}）`,'primary')}${history(dir,round,picker)}<details class="v5-more"><summary aria-label="更多工作区操作">${icon('more')}</summary><div class="v5-menu"><button type="button">手动选择会话</button><button type="button">查看主会话记录</button></div></details></div></header><section class="vr-round" data-round="${round}"><div class="vr-round-heading"><div><p class="vr-round-kicker">${long||short?'所选历史轮次':'当前轮次'}</p><h2>第 ${round} 轮 · ${long?'执行端管理与兼容修复':short?'小范围样式修正':'多模型接入与协作流转'}</h2></div><span class="vr-round-state ${running?'':'done'}">${running?'正在执行':'✓ 已完结'}</span>${long||short?`<a class="vr-back" href="${stem}-running.html">回到当前轮 ↗</a>`:''}</div><div class="vr-readings"><b class="vr-progress-readout ${running?'':'complete'}" data-current-progress>${running?'进行到 07 / 08':steps.length+' / '+steps.length+' · 全程完成'}</b><strong>${steps.length} 步 · ${short?1:3} 个子会话</strong>${running?'<span>6 完成</span><span>1 运行</span><span class="warning">1 待确认</span>':'<span>全部结果已回收</span>'}<span>本轮 ${long?'1:02:14':short?'13:46':'36:21'}</span><span>${formatTokens(steps.reduce((sum,step)=>sum+step.tokens,0))} tokens</span></div><div class="vr-workspace ${running?'has-question':''}">${canvas(steps,{dir,running,long,short,masterProvider})}${running?question():''}</div></section></div>`,{scene:running?'':'single-complete',masterProvider});
  return result;
}
const pages=[
  ['03a-hub-A-running','A · 主干流转 / 执行中','light',()=>hub({dir:'A',running:true}),'A','running'],
  ['03a-hub-A-running-dark','A · 主干流转 / 深色','dark',()=>hub({dir:'A',running:true}),'A','running'],
  ['03a-hub-A-long','A · 主干流转 / 14 步完结','light',()=>hub({dir:'A',long:true}),'A','long'],
  ['03a-hub-A-short','A · 主干流转 / 2 步','light',()=>hub({dir:'A',short:true}),'A','short'],
  ['03e-hub-history-picker','A · 历史轮次选择器','light',()=>hub({dir:'A',long:true,picker:true}),'A','long'],
];
await mkdir(here,{recursive:true});
for(const [name,title,scheme,render,dir,mode] of pages) {
  await writeFile(resolve(here,`${name}.html`),`<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="default-src 'self' file: data:; connect-src 'none'; style-src 'self' file: 'unsafe-inline'; script-src 'self' file:; img-src 'self' file: data:; font-src 'self' file: data:"><title>Clef UI v6 · ${title}</title><link rel="stylesheet" href="hub.css"><script src="hub.js" defer></script><script src="hub-audit.js" defer></script></head><body class="v5 v6 vr-view vr-direction-${dir.toLowerCase()}" data-name="${name}" data-kind="hub-redesign" data-direction="${dir}" data-mode="${mode}" data-theme="${scheme}">${render()}</body></html>\n`);
}
const previous=JSON.parse(await readFile(resolve(out,'exports.json'),'utf8'));
const approved=previous.filter(page=>/^(01|02)/.test(page.file));
const next=pages.map(([name,title,colorScheme])=>({file:`${name}.png`,html:`mockups/${name}.html`,title,viewport:[1440,1000],scale:1,expectedPixels:[1440,1000],colorScheme,status:'pending'}));
await writeFile(resolve(out,'exports.json'),JSON.stringify([...approved,...next],null,2)+'\n');
console.log(`Built ${pages.length} selected-A mockups; preserved all ${approved.length} approved 01/02 entries.`);
