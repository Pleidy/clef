// Generates review-only static HTML. No packages, product writes or network requests.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
await mkdir(here, { recursive: true });
const iconPaths = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.5 15.5 4.2 4.2"/>',
  filter: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="var(--bg)"/><circle cx="16" cy="12" r="2" fill="var(--bg)"/><circle cx="8" cy="18" r="2" fill="var(--bg)"/>',
  settings: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2" fill="var(--sidebar)"/><circle cx="16" cy="12" r="2" fill="var(--sidebar)"/><circle cx="8" cy="18" r="2" fill="var(--sidebar)"/>',
  sidebar: '<rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M9 4v16"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10H3Z"/>',
  computer: '<rect x="4" y="4" width="16" height="12" rx="2"/><path d="M2 20h20M9 16v4m6-4v4"/>',
  chevron: '<path d="m8 10 4 4 4-4"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  split: '<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M12 4v16"/>',
  panel: '<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M3.5 9h17M10 9v11"/>',
  message: '<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M8 9h8M8 13h5"/>',
  diff: '<path d="M14 3H5v18h14V8Z"/><path d="M14 3v5h5M8 11h5m-2.5-2.5v5M8 17h5"/>',
  more: '<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/>',
  warning: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/>',
  shield: '<path d="m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6Z"/><path d="m8.5 11.5 2.5 2.5 4.5-5"/>',
  arrow: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  external: '<path d="M13 4h7v7M20 4l-9 9M10 4H4v16h16v-6"/>',
  refresh: '<path d="M20 10a8 8 0 1 0-2 8M20 4v6h-6"/>',
  link: '<path d="m10 14 4-4m-6 6-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m0 12a4 4 0 0 0 6 0l5-5a4 4 0 0 0-6-6l-1 1" transform="translate(1 0) scale(.9)"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  bolt: '<path d="m13 2-9 12h7l-1 8 10-13h-7Z"/>',
  edit: '<path d="m4 16-1 5 5-1L20 8l-4-4Z"/><path d="m13 7 4 4"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  api: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/>',
};
const markPaths = {
  codex: '<path d="m8 6-5 6 5 6m8-12 5 6-5 6M14 4l-4 16"/>',
  claude: '<path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M5.6 18.4 18.4 5.6"/>',
  antigravity: '<path d="m4 19 8-15 8 15-8-5Z"/><path d="M8 19h8"/>',
  opencode: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6v8H9Z"/>',
  pi: '<path d="M4 6h16M8 6v12m8-12v10c0 2 1 3 3 3M5 18h5"/>',
  dsh: '<path d="M6 4v15h5a7 7 0 0 0 0-14H6m0 9 4 3 4-4"/>',
  api: iconPaths.api,
};
const labels = { codex:'Codex', claude:'Claude Code', antigravity:'Antigravity', opencode:'OpenCode', pi:'pi', dsh:'dsh' };
function svg(path, size=16, cls='') { return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`; }
function ic(name, size=16, cls='') { return svg(iconPaths[name],size,cls); }
function mark(id, size='') { return `<span class="v3-provider ${id} v3-mark ${size}" aria-label="${labels[id] || 'API Key 服务商'}">${svg(markPaths[id])}</span>`; }
function logo() { return '<img class="v3-logo" src="../../../../monitor/favicon.png" width="24" height="24" alt="Clef" />'; }
function iconButton(name, label, extra='') { return `<button class="v3-icon-button ${extra}" type="button" aria-label="${label}">${ic(name)}</button>`; }
function button(label, icon='', extra='') { return `<button class="v3-button ${extra}" type="button">${icon ? ic(icon,14) : ''}${label}</button>`; }
function link(label, extra='') { return `<button class="v3-link ${extra}" type="button">${label}</button>`; }
function dot(tone='') { return `<span class="v3-dot ${tone}"></span>`; }
const pages = [];
function page(name, title, content, viewport=[1440,1000], theme='light', kind='') {
  const html = `<!doctype html>\n<html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>Clef UI v3 · ${title}</title><link rel="icon" href="../../../../monitor/favicon.png"/><link rel="stylesheet" href="design.css"/></head><body class="v3" data-design="${kind}" data-expected-theme="${theme}">${content}<script src="audit.js"></script></body></html>\n`;
  pages.push({ name, html, title, viewport, colorScheme:theme });
}

const rows = [
  { title:'Clef 架构升级与中控分屏', provider:'antigravity', short:'Agy', status:'待确认', tone:'amber', selected:true, meta:'6 步 · 40.74M · 缓存 97%' },
  { title:'执行端安装流程优化', provider:'codex', short:'Codex', status:'进行中', tone:'green', running:true, meta:'3 步 · 862K · 2分18秒' },
  { title:'多模型接入方案分析', provider:'claude', short:'Claude Code', time:'30分钟前', meta:'5 步 · 121.63M · 缓存 98%' },
  { title:'Clef 全量借鉴优化构建', provider:'antigravity', short:'Agy', time:'12/7 11:39', meta:'19 步 · 58.26M · 缓存 96%' },
  { title:'cx1206｜claude-manager 优化', provider:'codex', short:'Codex → Agy', time:'12/6 23:50', tone:'red', meta:'claude-manager · 6秒' },
  { title:'cx1206｜claude-manager 修复', provider:'codex', short:'Codex → Agy', time:'12/6 22:10', meta:'gemini-4-neon-medium · 56秒' },
  { title:'cc1205｜rhino3d 鸿蒙对标修复', provider:'claude', short:'Claude → Codex', time:'12/6 13:15', meta:'旧桥 · 总计 292.94M' },
  { title:'按既定方案实施 goRun', provider:'claude', short:'Claude → Codex', time:'12/5 16:25', meta:'旧桥 · 总计 194.29M' },
  { title:'cc1204｜goRun Laravel Go', provider:'claude', short:'Claude → Codex', time:'12/4 15:16', meta:'旧桥 · 总计 2.97M' },
];
function sessionRow(r, selectable=true) {
  return `<div class="v3-session-row ${r.selected && selectable ? 'selected' : ''} ${r.running ? 'running' : ''}" data-audit="session-row" role="listitem"><div class="v3-row-line">${dot(r.tone)}<span class="v3-row-title" title="${r.title}">${r.title}</span>${r.status ? `<span class="v3-tag ${r.tone==='amber'?'warn':'neutral'}">${r.status}</span>` : `<time class="v3-row-time">${r.time}</time>`}</div><div class="v3-row-line v3-row-meta"><span class="v3-provider ${r.provider}">${r.short}</span><span>·</span><span class="v3-meta-ellipsis">${r.meta}</span></div></div>`;
}
function filterMenu() {
  return `<div class="v3-menu v3-filter-menu" data-audit="menu"><div class="v3-filter-menu-head">筛选会话 ${link('重置')}</div><div class="v3-filter-group source"><div class="v3-filter-group-label">来源</div><div class="v3-filter-choices">${['桥接','原生','全部'].map((x,i)=>`<button type="button" class="v3-filter-choice ${i===0?'selected':''}">${x}${i===0?ic('check',11):''}</button>`).join('')}</div></div><div class="v3-filter-group"><div class="v3-filter-group-label">执行端</div><div class="v3-filter-choices">${['全部',...Object.values(labels)].map((x,i)=>`<button type="button" class="v3-filter-choice ${i===0?'selected':''}">${x}${i===0?ic('check',11):''}</button>`).join('')}</div></div><div class="v3-filter-group state"><div class="v3-filter-group-label">状态</div><div class="v3-filter-choices">${['全部','当前','历史'].map((x,i)=>`<button type="button" class="v3-filter-choice ${i===0?'selected':''}">${x}${i===0?ic('check',11):''}</button>`).join('')}</div></div><div class="v3-filter-menu-footer"><span>更改即生效</span><span>Esc 关闭</span></div></div>`;
}
function sidebar({ fresh=false, filter='default', short=false }={}) {
  const filtered = filter === 'filtered';
  const history = filtered ? [
    {title:'中控与分屏布局探索',provider:'codex',short:'Codex',time:'12/7 18:20',meta:'原生 · Clef · 2.41M'},
    {title:'会话列表紧凑布局',provider:'codex',short:'Codex',time:'12/7 16:08',meta:'原生 · Clef · 834K'},
    {title:'CLI 状态对齐',provider:'codex',short:'Codex',time:'12/6 22:15',meta:'原生 · Clef · 1.12M'},
  ] : rows.slice(2,short ? 5 : 9);
  return `<aside class="v3-sidebar"><header class="v3-sidebar-head">${logo()}<span class="v3-wordmark">Clef</span>${dot()}<div class="v3-head-actions">${iconButton('plus','新建主会话',fresh?'is-primary':'')}${iconButton('settings','设置')}${iconButton('sidebar','收起侧栏')}</div></header><div class="v3-search-area"><div class="v3-search-row"><label class="v3-search">${ic('search',13)}<input aria-label="搜索会话" placeholder="搜索标题、项目或 ID…"/></label><button class="v3-filter-button ${filter==='open'?'open':''} ${filtered?'filtered':''}" type="button" aria-label="筛选会话${filtered?'，3 项已筛选':''}" aria-expanded="${filter==='open'}">${ic('filter',15)}${filtered?'<span class="v3-filter-count">3</span>':''}</button></div><div class="v3-filter-summary ${filtered?'active':''}">${filtered?`${ic('filter',11)}<span>原生 · Codex · 历史</span>${link('重置')}`:`<span>桥接会话</span><span>·</span><span>35</span>`}</div>${filter==='open'?filterMenu():''}</div><div class="v3-session-list" role="list">${!filtered?`<div class="v3-group-label">当前 · 2</div>${rows.slice(0,2).map(r=>sessionRow(r,!fresh)).join('')}`:''}<div class="v3-group-label history">${filtered?'历史会话 · 3':'历史会话 · 7'}${!filtered?link('清理'):''}</div>${history.map(r=>sessionRow(r,!fresh)).join('')}</div><footer class="v3-sidebar-foot"><span class="v3-flex">${dot('green')}Clef v1.1.0</span><span>检查更新</span></footer></aside>`;
}
function topbar(kind) {
  if(kind==='hub') return `<header class="v3-topbar"><div class="v3-breadcrumb">${ic('folder',15)}<strong>Clef</strong><span class="v3-faint">/</span><span>协作工作区</span></div><nav class="v3-views" aria-label="工作区视图"><a class="current">${ic('panel',13)}中控</a><a>${ic('split',13)}分屏</a><a>${ic('message',13)}单会话</a></nav></header>`;
  return `<header class="v3-topbar"><strong>新建主会话</strong><span class="v3-spacer"></span><a class="v3-button quiet small" href="01-hub.html">返回当前会话 ${ic('right',12)}</a></header>`;
}
function task({id,provider,title,status,time,preview,commands,tokens}) {
  return `<article class="v3-task v3-provider ${provider}" data-audit="task"><div class="v3-task-title"><span class="v3-task-index">${id}</span><strong>${title}</strong>${iconButton('more','更多任务操作')}</div><div class="v3-task-meta"><span class="v3-task-provider">${labels[provider]}</span><span>·</span><span>自动权限</span><span class="v3-num">${time}</span></div><p class="v3-task-preview">${preview}</p><div class="v3-task-foot"><span class="v3-num">${commands} 命令 · ${tokens} tokens</span>${status==='done'?`<span class="v3-flex" style="color:var(--running);margin-right:8px;font-size:10px">${ic('check',12)}已完成</span>`:`<span class="v3-tag warn" style="margin-right:4px">待你确认</span>`}${button('查看','','small')}${button('+ 分屏','','small')}</div></article>`;
}
function hub() {
  return `<div class="v3-app">${sidebar()}<main class="v3-main">${topbar('hub')}<div class="v3-hub"><header><div class="v3-hub-title-row"><h1>Clef 架构升级与中控分屏</h1><div class="v3-hub-actions">${button('一键分屏 (2)','split','primary')}${button('查看 diff','diff')}${iconButton('more','更多工作区操作')}</div></div><div class="v3-context"><span class="v3-provider antigravity">${mark('antigravity','tiny')}Antigravity 主控</span><span>·</span><span>默认队列</span><span>·</span><code class="v3-mono">master: d27be695</code><span>·</span><span>外部主会话</span></div><div class="v3-hub-usage"><span>总用量 <strong class="v3-num">40.74M</strong> tokens</span><span>缓存 <strong>97%</strong></span><span class="v3-vline"></span><span>累计耗时 <strong>1小时04分</strong></span></div></header><section class="v3-attention" data-audit="attention"><div class="v3-attention-heading">${ic('warning',15)}需要你处理 <span>· 1</span><span class="v3-muted">汇总所有轮次</span></div><div class="v3-attention-line"><div class="v3-attention-question"><strong>是否继续应用中控与分屏 UI 的本轮变更？</strong><p><span class="v3-provider codex">Codex</span> · 第 3 轮 / B2 · 确认后继续构建，再进入验收</p></div><div class="v3-attention-actions">${button('标为已处理','','quiet small')}${button('进入会话回答','right','primary')}</div></div></section><section class="v3-round"><div class="v3-section-kicker">当前轮</div><header class="v3-round-head"><h2>第 3 轮 · 修复与构建</h2><div class="v3-round-metrics"><span>2 个任务</span><span class="v3-num">43分39秒</span><span class="v3-num">23.98M tokens</span></div></header><div class="v3-stepper"><div class="v3-step done"><span class="v3-step-no">${ic('check',12)}</span><div class="v3-step-title">方案设计</div><div class="v3-step-sub">Antigravity · 已完成</div></div><div class="v3-step done"><span class="v3-step-no">${ic('check',12)}</span><div class="v3-step-title">方案审核</div><div class="v3-step-sub">Claude Code · 已完成</div></div><div class="v3-step current"><span class="v3-step-no">3</span><div class="v3-step-title">并行执行</div><div class="v3-step-sub">1 / 2 完成 · 等待确认</div></div><div class="v3-step future"><span class="v3-step-no">4</span><div class="v3-step-title">验收与整合</div><div class="v3-step-sub">等待执行完成</div></div></div><div class="v3-task-summary"><strong>并行任务</strong><span>·</span><span>1 已完成</span><span>·</span><span style="color:var(--warn)">1 待确认</span><span class="v3-faint">派发 2 / 16</span></div><div class="v3-task-grid">${task({id:'B1',provider:'claude',title:'v1.1.x 修复方案核验审查',status:'done',time:'10分25秒',preview:'已完成方案核验与回归建议。发现的 1 项边界问题已交由 B2 一并修复。',commands:'68',tokens:'10.61M'})}${task({id:'B2',provider:'codex',title:'v1.1.x 全量问题修复构建',status:'waiting',time:'26分09秒',preview:'已完成核心修复与回归用例。中控与分屏 UI 变更等待你的确认，随后继续。',commands:'70',tokens:'13.37M'})}</div><div class="v3-acceptance"><div class="v3-acceptance-icon">${ic('check',14)}</div><div><strong>验收与整合</strong><p>待 B2 确认并完成后，由 Antigravity 开始。</p></div><span>未开始</span></div></section><section class="v3-history"><h2 class="v3-history-heading">历史轮次 <span class="v3-faint">2</span></h2><div class="v3-history-row">${ic('right',12)}<strong>第 2 轮 · 协作任务</strong><span>2 个会话 · 18分17秒</span><span class="v3-history-token v3-num">4.91M tokens</span><span>已完成</span></div><div class="v3-history-row">${ic('right',12)}<strong>第 1 轮 · 协作任务</strong><span>2 个会话 · 8小时51分</span><span class="v3-tag warn">1 待主会话确认</span><span class="v3-history-token v3-num">11.86M tokens</span></div></section><footer class="v3-hub-bottom"><span class="v3-flex">${ic('refresh',11)}刚刚更新</span><span>工作区 · Clef</span></footer></div></main></div>`;
}

function control(type, {disabled=false, active='', small=false}={}) {
  const values = { permission:`${ic('shield',13)}自动`, provider:`${mark('codex','tiny')}Codex`, model:'GPT-6.1-Sol', effort:'Low' };
  const placeholders = {permission:values.permission, provider:'执行端',model:'模型',effort:'思考强度'};
  return `<button type="button" class="v3-control ${type} ${active===type?'is-open':''}" ${disabled&&type!=='permission'?'disabled':''} aria-label="${{permission:'权限',provider:'执行端',model:'模型',effort:'思考强度'}[type]}">${disabled?placeholders[type]:values[type]}${ic('chevron',11,'v3-chevron')}</button>`;
}
function toolbar(options={}) {
  return `<div class="v3-composer-foot">${iconButton('plus','附件与更多（占位）','v3-plus')}${control('permission',options)}<span class="v3-spacer"></span>${control('provider',options)}${control('model',options)}${control('effort',options)}<button class="v3-send" type="button" aria-label="发送，⌘ Enter" ${options.disabled?'disabled':''}>${ic('arrow',19)}</button></div>`;
}
function folderMenu() {
  const folders = [ ['Clef','/Users/pleidy/www/onem/Clef',true], ['Clef-impl','/Users/pleidy/www/onem/Clef-impl'], ['claude-manager','/Users/pleidy/work/claude-manager'], ['goRun','/Users/pleidy/www/onem/goRun'] ];
  return `<div class="v3-menu v3-folder-menu" data-audit="menu"><div class="v3-menu-label">最近目录</div>${folders.map(([name,path,current])=>`<div class="v3-menu-item ${current?'selected':''}"><span class="v3-item-icon">${ic('folder',16)}</span><div class="v3-menu-text"><strong>${name}</strong><p>${path}</p></div>${current?ic('check',13,'v3-check'):''}</div>`).join('')}<div class="v3-menu-rule"></div><div class="v3-menu-item action"><span class="v3-item-icon">${ic('folder',15)}</span><strong>选择文件夹…</strong></div><div class="v3-menu-item action"><span class="v3-item-icon">${ic('terminal',15)}</span><strong>手动输入路径…</strong><span class="v3-spacer"></span>${ic('right',12,'v3-item-icon')}</div></div>`;
}
function newSession({folder=false,empty=false}={}) {
  return `<div class="v3-app">${sidebar({fresh:true})}<main class="v3-main">${topbar('new')}<div class="v3-new-stage"><div class="v3-new-content"><header class="v3-new-hero">${logo()}<h1>我们应该在 <button class="v3-project-name" type="button" aria-label="切换工作目录">Clef</button> 中做些什么？</h1><p>把想法交给合适的执行端，协作从这里开始。</p></header><div class="v3-folder-row"><button class="v3-folder-chip" type="button" aria-expanded="${folder}" aria-label="工作目录，此计算机 Clef"><span class="v3-computer">${ic('computer',13)}此计算机</span><span class="v3-faint">·</span><span class="v3-folder-label">${ic('folder',14)}Clef</span>${ic('chevron',11,'v3-faint')}</button>${folder?folderMenu():''}</div>${empty?`<div class="v3-empty-provider" data-audit="provider-empty"><span class="v3-empty-icon">${ic('terminal',18)}</span><div><strong>还没有已启用的执行端</strong><p>先开启一个本机 CLI；API Key 服务商也需要兼容的已启用端。</p></div><a class="v3-link" href="03-settings-cli.html">前往执行端设置 ${ic('right',12)}</a></div>`:''}<section class="v3-composer" data-audit="composer"><button type="button" class="v3-add-title">${ic('plus',11)}添加标题 <span>（可选）</span></button><textarea class="v3-prompt" aria-label="任务需求" placeholder="描述你的需求、想法，或要解决的问题…"></textarea>${toolbar({disabled:empty})}</section><div class="v3-send-hint"><span><kbd>⇧↵</kbd> 换行</span><span><kbd>⌘↵</kbd> 发送</span></div></div></div></main></div>`;
}
function menuItem(label, {description='',provider='',selected=false,icon='',extra=''}={}) {
  return `<div class="v3-menu-item ${selected?'selected':''} ${description?'has-desc':''} ${extra}">${provider?mark(provider,'mini'):icon?`<span class="v3-item-icon">${ic(icon,16)}</span>`:''}<div class="v3-menu-text"><strong>${label}</strong>${description?`<p>${description}</p>`:''}</div>${selected?ic('check',13,'v3-check'):''}</div>`;
}
function pickerMenu(kind) {
  if(kind==='provider') return `<div class="v3-menu" data-audit="menu"><div class="v3-menu-label">已启用的执行端 <span>3</span></div>${menuItem('Codex',{provider:'codex',selected:true})}${menuItem('Claude Code',{provider:'claude'})}${menuItem('Antigravity',{provider:'antigravity'})}<div class="v3-menu-rule"></div><div class="v3-menu-label">自定义 API Key 服务商</div>${menuItem('团队 API',{provider:'api',description:'OpenAI Responses · 由 Codex 驱动'})}${menuItem('设计 API',{provider:'api',description:'Anthropic 兼容 · 由 Claude Code 驱动'})}</div>`;
  if(kind==='model') return `<div class="v3-menu" data-audit="menu"><div class="v3-menu-label">Codex 模型 ${mark('codex','tiny')}</div><div class="v3-menu-search">${ic('search',12)}搜索模型…</div>${['GPT-6.1-Sol','GPT-6.2-Sol','GPT-6.2-Astra','GPT-6-Astra'].map((x,i)=>menuItem(x,{selected:i===0})).join('')}<div class="v3-menu-rule"></div>${menuItem('输入自定义模型…',{icon:'plus'})}</div>`;
  if(kind==='effort') return `<div class="v3-menu" data-audit="menu"><div class="v3-menu-label">GPT-6.1-Sol · 思考强度</div>${['Low','Medium','High','XHigh','Ultra','Max'].map((x,i)=>menuItem(x,{selected:i===0})).join('')}</div>`;
  return `<div class="v3-menu" data-audit="menu"><div class="v3-menu-label">执行权限</div>${menuItem('只读',{icon:'eye',description:'查看与分析，不修改文件'})}${menuItem('允许编辑',{icon:'edit',description:'允许修改文件，命令按需确认'})}${menuItem('自动',{icon:'shield',description:'由执行端按任务决定是否询问',selected:true})}<div class="v3-menu-rule"></div>${menuItem('Turbo',{icon:'bolt',description:'绕过审批与沙箱',extra:'turbo'})}</div>`;
}
function pickers() {
  const tiles = [ ['provider','01','执行端','只列已启用端；API Key 服务商标明驱动的 CLI'], ['model','02','模型','模型列表随执行端变化'], ['effort','03','思考强度','每次切换模型，选中该模型列表的第一项'], ['permission','04','权限','默认自动；Turbo 使用警示色'] ];
  return `<main class="v3-sheet"><header class="v3-sheet-head">${logo()}<div><h1>新建会话 · 选择器</h1><p>执行端 → 模型 → 思考强度；权限独立选择。</p></div><span class="v3-sheet-version">Clef UI v3 / 02b</span></header><div class="v3-picker-grid">${tiles.map(([kind,num,title,caption])=>`<section class="v3-picker-tile ${kind}"><h2 class="v3-tile-label"><span>${num}</span>${title}</h2><p class="v3-tile-caption">${caption}</p><div class="v3-tile-composer"><div class="v3-tile-prompt">描述你的需求、想法，或要解决的问题…</div>${toolbar({active:kind,small:true})}</div>${pickerMenu(kind)}</section>`).join('')}</div><footer class="v3-sheet-foot">${ic('link',12)}四张局部均采用底栏实序；关闭执行端不出现在新建菜单中。菜单上翻，避免遮挡底栏。</footer></main>`;
}

function cliRow(p) {
  const {id,caption,version,latest,enabled,missing=false,uncertain=false,experimental=false} = p;
  return `<div class="v3-cli-grid v3-cli-row" data-audit="cli-row"><div class="v3-cli-identity" data-audit="cli-identity">${mark(id)}<div><div class="v3-cli-name">${labels[id]}${experimental?'<span class="v3-experimental">实验性</span>':''}</div><div class="v3-cli-caption">${caption}</div></div></div><div class="v3-cli-state"><span class="v3-state-label ${missing?'missing':''}">${dot(missing?'':'green')}${missing?'未安装':'正常 · 已授权'}</span><div class="v3-cli-version">${missing?'本机 —':`v${version}`} · ${uncertain?'最新版暂未确认':latest?`<span class="${missing?'':'v3-update'}">${missing?'npm 最新':'可更新'} v${latest}</span>`:'已是最新'}</div></div><div class="v3-cli-actions">${missing?link('安装'):link('重新检测','quiet')}${latest&&!missing?link('更新'):''}${missing?link('重新检测','quiet'):''}${link(`详情 ${ic('right',11)}`,'quiet')}</div><div class="v3-cli-enable ${enabled?'on':''}"><span>${enabled?'已开启':'已关闭'}</span><button type="button" class="v3-switch ${enabled?'on':''}" role="switch" aria-checked="${enabled}" aria-label="启用 ${labels[id]}"></button></div></div>`;
}
function settings() {
  const providers = [
    {id:'codex',caption:'OpenAI · codex',version:'0.173.0',latest:'0.174.0',enabled:true},
    {id:'claude',caption:'Anthropic · claude',version:'2.1.330',latest:'2.1.337',enabled:true},
    {id:'antigravity',caption:'Google · agy',version:'1.5.25',uncertain:true,enabled:true},
    {id:'opencode',caption:'opencode · V1 系列',version:'1.2.9',latest:'1.19.6',experimental:true,enabled:false},
    {id:'pi',caption:'pi coding agent',latest:'1.8.0',missing:true,experimental:true,enabled:false},
    {id:'dsh',caption:'DeepSeek Harness',latest:'0.2.2-rc.5',missing:true,experimental:true,enabled:false},
  ];
  return `<div class="v3-settings-page"><header class="v3-topbar v3-settings-bar">${logo()}<strong>Clef</strong><span class="v3-faint">/</span><span>设置管理</span><span class="v3-spacer"></span><a href="02-new-session.html" class="v3-button small">返回会话 ${ic('right',12)}</a></header><div class="v3-settings-layout"><nav class="v3-settings-nav" aria-label="设置分类"><div class="v3-settings-nav-label">设置</div><a class="active">${ic('panel',16)}执行端 <span class="v3-tag blue">3 / 6</span></a><a>${ic('settings',16)}常规</a><a>${ic('link',16)}多端 MCP 接入</a><a>${ic('download',16)}版本更新</a><p class="v3-nav-note">本机 CLI 与 API Key 服务商<br/>在「执行端」中统一管理。</p><footer class="v3-nav-system">${ic('terminal',16)}本机 · macOS / Apple Silicon</footer></nav><main class="v3-settings-main"><div class="v3-settings-content"><header class="v3-settings-heading"><div><h1>执行端</h1><p>管理本机 CLI 的安装、启用与运行配置。</p></div><div class="v3-settings-count"><strong>已启用 3 / 6</strong><p>本机检测于 10:42</p></div></header><div class="v3-settings-section"><h2>本机 CLI</h2><span>6 个执行端</span>${link(`${ic('refresh',13)}检测全部`,'quiet')}</div><section class="v3-cli-table" aria-label="本机执行端"><div class="v3-cli-grid v3-cli-head"><span>执行端</span><span>安装与授权状态 / 版本</span><span>操作</span><span>启用</span></div>${providers.map(cliRow).join('')}</section><div class="v3-cli-footnote"><span>未登录不影响开启；未安装或版本不满足时，开关保持关闭。</span><span>启用状态自动保存</span></div><section class="v3-api-section"><div class="v3-settings-section"><h2>自定义 API Key 服务商</h2><span>1</span>${button('新增服务商','plus','small')}</div><p class="v3-api-note">使用自己的 API Key，选择已启用且兼容的 CLI 驱动。</p><div class="v3-api-row" data-audit="api-row">${mark('api')}<div><strong>团队 API</strong><p>OpenAI Responses 兼容 · API Key 已配置</p></div><div class="v3-api-driver">由 ${mark('codex','tiny')}<span class="v3-provider codex">Codex</span> 驱动</div>${link(`配置 ${ic('right',12)}`)}</div></section></div><footer class="v3-settings-footer">${ic('lock',12)}配置仅保存于本机 <span class="v3-mono">~/.clef/state/settings.json</span><span class="v3-spacer"></span>新建会话时选择执行端</footer></main></div></div>`;
}
function filters() {
  return `<main class="v3-sheet v3-filters-sheet"><header class="v3-sheet-head">${logo()}<div><h1>侧栏 · 筛选收纳</h1><p>搜索旁一个入口，三组筛选；所有会话共用两行紧凑列表。</p></div><span class="v3-sheet-version">Clef UI v3 / 04</span></header><div class="v3-filter-grid">${[['default','01','默认 · 收起'],['open','02','默认 · 展开'],['filtered','03','已筛选 · 收起']].map(([filter,num,title])=>`<section><h2 class="v3-filter-frame-label"><span>${num}</span>${title}</h2><div class="v3-filter-frame">${sidebar({filter,short:true})}</div></section>`).join('')}</div><p class="v3-filter-note">默认：来源 = 桥接 · 执行端 = 全部 · 状态 = 全部。右侧示例：三组均已更改，按钮显示 3，摘要可一键重置。</p></main>`;
}

page('01-hub','中控 · 当前轮与待处理',hub(),[1440,1000],'light','hub');
page('01b-hub-dark','中控 · 深色',hub(),[1440,1000],'dark','hub');
page('02-new-session','新建主会话 · 默认空状态',newSession(),[1440,1000],'light','new');
page('02b-new-session-pickers','新建主会话 · 四种选择器',pickers(),[1440,1120],'light','pickers');
page('02c-new-session-folder-menu','新建主会话 · 目录菜单',newSession({folder:true}),[1440,1000],'light','folder');
page('02d-new-session-no-provider','新建主会话 · 无已启用端',newSession({empty:true}),[1440,1000],'light','empty');
page('02e-new-session-dark','新建主会话 · 深色',newSession(),[1440,1000],'dark','new');
page('03-settings-cli','执行端设置 · 统一标识',settings(),[1440,1000],'light','settings');
page('03b-settings-cli-dark','执行端设置 · 深色',settings(),[1440,1000],'dark','settings');
page('04-sidebar-filters','侧栏 · 三种筛选状态',filters(),[1200,900],'light','filters');

for (const p of pages) await writeFile(resolve(here,`${p.name}.html`),p.html);
await writeFile(resolve(here,'../exports.json'),JSON.stringify(pages.map(p=>({
  file:`${p.name}.png`,html:`mockups/${p.name}.html`,title:p.title,viewport:p.viewport,scale:2,
  expectedPixels:p.viewport.map(n=>n*2),colorScheme:p.colorScheme,status:'pending',
})),null,2)+'\n');
console.log(`Built ${pages.length} static HTML mockups and exports.json`);
