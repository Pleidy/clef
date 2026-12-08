import { mkdir, writeFile } from 'node:fs/promises';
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
function sidebar(settings = false, scene = '') {
  const items = sessions.map(item => [...item]);
  const completed = scene.endsWith('complete');
  if (completed) {
    items[0][2] = '14:55'; items[0][4] = 'done'; items[0][5] = '';
    if (scene === 'single-complete') {
      items[0] = ['多模型接入方案分析', 'Claude Code', '30 分钟前', '179.15M', 'done', '', 'selected'];
      items[3] = ['Clef 架构升级与中控分屏', 'Agy', '1 小时前', '40.74M', '', '', ''];
    }
  }
  const currentItems = completed ? items.slice(1, 3) : items.slice(0, 3);
  const historyItems = completed ? [items[0], ...items.slice(3)] : items.slice(3);
  return `<aside class="v5-sidebar" aria-label="${settings ? '设置导航' : '会话列表'}"><div class="v5-brand">${logo}<b>Clef</b><span class="v5-online"></span><div class="v5-brand-actions">${iconBtn('plus', '新建会话', 'new')}${iconBtn('settings', '设置')}${iconBtn('refresh', '刷新')}</div></div>
    ${settings ? `<nav class="v5-settings-nav"><p>设置</p><a class="selected" href="01-cli-table.html">▦ <span>执行端</span><small>3 / 6</small></a><a href="#general">☷ <span>常规</span></a><a href="#mcp">↗ <span>多端 MCP 接入</span><small>3 / 3</small></a><a href="#version">↓ <span>版本更新</span><small>v1.1.0</small></a></nav><p class="v5-settings-note">本机 CLI 与 API Key 服务商<br>在「执行端」中统一管理。</p>` : `<div class="v5-search">${icon('search')}<span>搜索标题、项目或 ID…</span><kbd>⌘ K</kbd></div><div class="v5-source"><span>桥接会话 · 38</span><span>全部执行端 ⌄</span></div><div class="v5-group"><span>当前 · ${currentItems.length}</span><span>⌄</span></div><div class="v5-session-list">${currentItems.map(sessionRow).join('')}</div><div class="v5-group"><span>历史 · ${historyItems.length}</span><button type="button">清理已完成</button></div><div class="v5-session-list">${historyItems.map(sessionRow).join('')}</div>`}
    <footer class="v5-sidebar-footer"><span>Clef v1.1.0</span><a href="01-cli-table.html">${icon('settings')} 设置</a></footer></aside>`;
}
function shell(content, { narrow = false, settings = false, newSession = false, scene = '' } = {}) {
  return `<div class="v5-chrome"><i></i><i></i><i></i><strong>Clef</strong></div><div class="v5-layout ${narrow ? 'is-narrow' : ''}">${sidebar(settings, scene)}<main class="v5-main"><div class="v5-toolbar"><span>☰</span><strong>${settings ? '设置 / 执行端' : newSession ? '新建主会话' : 'Clef / 协作工作区'}</strong>${settings || newSession ? '<a class="v5-return" href="03-hub-flow-running.html">返回当前会话 ↗</a>' : '<nav class="v5-tabs" aria-label="工作区视图"><a class="selected" href="03-hub-flow-running.html">中控版面</a><button type="button">分屏</button><button type="button">单会话</button></nav>'}</div>${content}</main></div>`;
}

// v6 scenes are static local samples. Buttons only navigate review states.
const link = (text, href, cls = '', extra = '') => `<a class="v5-button ${cls}" href="${href}.html" ${extra}>${text}</a>`;
const cli = [
  { name:'Codex', caption:'OpenAI · codex', version:'0.173.0', latest:'0.174.0', enabled:true },
  { name:'Claude Code', caption:'Anthropic · claude', version:'2.1.330', latest:'2.1.337', enabled:true },
  { name:'Antigravity', caption:'Google · agy', version:'1.5.25', enabled:true },
  { name:'OpenCode', caption:'opencode · V1 系列', version:'1.2.9', latest:'1.19.6', experimental:true },
  { name:'pi', caption:'pi coding agent', latest:'1.8.0', experimental:true },
  { name:'dsh', caption:'DeepSeek Harness', latest:'0.2.2-rc.5', experimental:true },
];
function menu(label, body) {
  return `<details class="v5-more"><summary aria-label="${esc(label)}" title="${esc(label)}">${icon('more')}</summary><div class="v5-menu">${body}</div></details>`;
}
function cliTable({ install = false, success = false } = {}) {
  const rows = cli.map(item => {
    const { name, caption, latest, enabled = false, experimental } = item;
    const version = name === 'OpenCode' ? success ? '1.19.6' : install ? '' : item.version : item.version;
    const update = version && latest && latest !== version;
    const action = !version ? '安装' : update ? `更新到 v${latest}` : '';
    return `<section class="v5-cli-row v5-cli-grid" data-provider="${name}"><div class="v5-cli-identity">${mark(name,true)}<div><div class="v5-cli-name">${name}${experimental?'<span class="v5-experimental">实验性</span>':''}</div><small>${caption}</small></div></div><div class="v5-cli-status"><span class="v5-status-label ${version?'good':''}">${version?'<i></i>正常 · 已授权':'未安装'}</span><small>${version?`v${version} <span class="${update?'update':''}">· ${update?`可更新 v${latest}`:name==='Antigravity'?'最新版暂未确认':'已是最新'}</span>`:`本机 — <span>· 最新 v${latest}</span>`}</small></div><div class="v5-cli-primary"><span class="v6-primary-slot">${action?link(action,!version?'02b-install-confirm':'02-update-confirm','action'):''}</span><button type="button" class="v6-detail">详情</button></div>${menu(`${name} 次要操作`,'<button type="button">重新检测</button><button type="button">查看文档 ↗</button>')}<div class="v5-cli-enable"><button type="button" class="v5-switch ${enabled?'on':''}" role="switch" aria-checked="${enabled}" aria-label="${name} 启用状态"></button></div></section>`;
  }).join('');
  return `<div class="v5-content v5-settings-content"><header class="v5-settings-heading"><div><h1>执行端</h1><p>管理本机 CLI 的安装、启用与运行配置。</p></div><span class="v5-small-badge">已启用 3 / 6</span></header><div class="v5-section-heading"><h2>本机 CLI <small>6 个执行端</small></h2><button type="button" class="v5-plain">${icon('refresh')} 检测全部</button></div><div class="v5-cli-table"><div class="v5-cli-columns v5-cli-grid"><span>执行端</span><span>状态 / 版本</span><span>操作</span><span aria-label="次要操作"></span><span class="v5-enable-heading">启用</span></div>${rows}</div><div class="v5-table-caption"><span>安装或更新前，会显示来源、命令与安装流程。</span><span>启用状态自动保存</span></div><section class="v5-api-section"><div class="v5-section-heading"><h2>API Key 服务商 <small>2 个服务商</small></h2>${btn('+ 新增服务商')}</div><div class="v5-cli-table"><div class="v5-cli-columns v5-cli-grid"><span>服务商</span><span>连接 / 运行方式</span><span>操作</span><span></span><span></span></div>${[['团队模型服务','api.team.example/v1','OpenAI Responses','Codex 驱动 · 可使用工具'],['对话模型服务','api.chat.example/v1','OpenAI Chat 兼容','直接 API · 仅对话']].map(([name,address,protocol,mode])=>`<div class="v5-api-row v5-cli-grid"><div class="v5-cli-identity"><span class="v5-mark large neutral">↗</span><div><div class="v5-cli-name">${name}</div><small>${address}</small></div></div><div class="v5-cli-status"><span class="v5-status-label">API Key 已配置 · ${protocol}</span><small>${mode}</small></div><div class="v5-cli-primary"><span class="v6-primary-slot"></span><button type="button" class="v6-detail">详情</button></div>${menu(`${name} 次要操作`,'<button type="button">查看文档 ↗</button>')}<div></div></div>`).join('')}</div></section><footer class="v5-settings-footer">配置仅保存在本机 <code>~/.clef/state/settings.json</code></footer></div>`;
}
function settings(options={}) { return shell(cliTable(options),{settings:true}); }
function modalHead(title, subtitle) { return `<header class="v6-dialog-head">${mark('OpenCode',true)}<div><h1 id="dialog-title">${title}</h1><p>${subtitle}</p></div><a class="v5-icon" href="01-cli-table.html" aria-label="关闭对话框">×</a></header>`; }
function dialog(content, { install=false,success=false,wide=false }={}) {
  return `${settings({install,success})}<div class="v6-modal-shade"></div><dialog open class="v6-dialog ${wide?'wide':''}" aria-modal="true" aria-labelledby="dialog-title">${content}</dialog>`;
}
function confirm(update=false) {
  const command=update?'brew upgrade anomalyco/tap/opencode':'curl -fsSL https://opencode.ai/install | bash';
  return dialog(`${modalHead(update?'更新 OpenCode':'安装 OpenCode',update?'v1.2.9 → v1.19.6 · 沿用当前安装来源':'选择安装方式，确认后将自动执行安装。')}<div class="v6-dialog-body">${!update?`<h2>安装方式</h2><div class="v6-methods" role="group" aria-label="选择已登记的安装方式"><button type="button" class="v6-method selected" data-method="script" aria-pressed="true"><b>官方 V1 脚本 <span>✓</span></b><small>推荐 · 无需 Node</small></button><button type="button" class="v6-method" data-method="homebrew" aria-pressed="false"><b>Homebrew</b><small>V1 tap</small></button><button type="button" class="v6-method" data-method="npm" aria-pressed="false"><b>npm</b><small>V1 包 · 当前 Node 环境</small></button></div>`:''}<div class="v6-facts ${!update?'v6-install-facts':''}"><div class="v6-fact"><small>${update?'检测到的安装来源':'将使用的安装来源'}</small><p data-source>${update?'Homebrew（V1 tap）<span class="v6-detected">已识别</span>':'官方 V1 脚本'}</p></div><div class="v6-fact"><small>预计耗时</small><p>约 1–3 分钟 <span class="v6-small-note">· 取决于网络</span></p></div><div class="v6-fact"><small>写入位置</small><p data-location>${update?'当前 Homebrew 目录 · /opt/homebrew':'用户安装目录 · ~/.opencode/bin'}</p></div><div class="v6-fact"><small>网络与前置环境</small><p data-prerequisite>${update?'需要网络 · brew 检测通过':'需要网络 · curl / bash 检测通过'}</p></div></div><h2>将执行的命令</h2><div class="v6-command has-label"><span>只读</span><code data-command>${esc(command)}</code></div>${!update?'<div class="v6-callout warn" data-script-warning><b>将下载并执行官方远程脚本。</b><br>脚本可写入当前用户的安装目录。你也可以复制命令自行安装。</div>':''}<div class="v6-callout">${update?'准备更新 → 自动执行 → 重新检测版本':'检查安装环境 → 自动安装 → 重新检测'}<br>完成后会刷新执行端版本与安装状态。</div><p class="v6-dialog-caption">点击「继续${update?'更新':'安装'}」前不会开始执行；取消可返回执行端列表。</p></div><footer class="v6-dialog-footer">${link('取消','01-cli-table','v6-cancel')}${btn(`复制命令自行${update?'更新':'安装'}`)}${link(`继续${update?'更新':'安装'}`,'02c-install-progress','primary')}</footer>`,{install:!update});
}
function progress() {
  return dialog(`${modalHead('正在安装 OpenCode','官方 V1 脚本 · 正在安装，请稍候')}<div class="v6-dialog-body"><div class="v6-progress-stages"><span class="done"><i>✓</i>环境检查</span><b></b><span class="current"><i>2</i>自动安装</span><b></b><span><i>3</i>重新检测</span></div><div class="v6-progress-line" aria-label="正在安装，尚无精确百分比"></div><div class="v6-log-head"><span>实时日志</span><span>已运行 00:47</span></div><pre class="v6-log"><span class="faint">09:16:03</span>  Checking system and architecture…
<span class="faint">09:16:03</span>  <span class="ok">✓ macOS arm64 · curl · bash</span>
<span class="faint">09:16:04</span>  Downloading OpenCode package…
<span class="faint">09:16:27</span>  <span class="ok">✓ Download complete</span>
<span class="faint">09:16:28</span>  Extracting into ~/.opencode/bin
<span class="faint">09:16:49</span>  <span class="current">Installing executable…</span></pre><div class="v6-progress-foot"><span>日志已隐藏敏感信息</span><span>完成后自动重新检测</span></div><div class="v6-callout">你可以关闭此窗口，在执行端列表继续查看进度；也可取消本次安装。</div></div><footer class="v6-dialog-footer">${btn('取消安装','v6-cancel-task')}${link('收起窗口','01-cli-table')}</footer>`,{install:true,wide:true});
}
function result(failed=false) {
  return dialog(`${modalHead(failed?'OpenCode 安装未完成':'OpenCode 安装完成','官方 V1 脚本')}<div class="v6-dialog-body"><div class="v6-result-icon ${failed?'failed':''}">${failed?'!':'✓'}</div><h2 class="v6-result-title">${failed?'下载阶段连接失败':'已完成安装并通过重新检测'}</h2><p class="v6-result-copy">${failed?'无法连接下载服务，命令以退出码 6 结束。尚未检测到可用的 OpenCode 版本。':'执行端版本与安装位置已刷新，可以返回列表查看详情。'}</p>${failed?`<div class="v6-callout warn" style="margin:0 0 18px">curl: (6) Could not resolve host: opencode.ai<br>请检查网络后重新确认，或复制命令自行安装。</div><h2>手动安装命令</h2><div class="v6-command"><code>curl -fsSL https://opencode.ai/install | bash</code></div><p class="v6-dialog-caption">重新尝试前会再次展示安装方式与将执行的命令。</p>`:`<div class="v6-result-facts"><p><span>版本</span><b>v1.19.6</b></p><p><span>安装位置</span><b>~/.opencode/bin/opencode</b></p><p><span>重新检测</span><b class="ok">✓ 可运行 · 已检测到本机服务商配置</b></p><p><span>耗时</span><b>01:12</b></p></div><p class="v6-dialog-caption">启用状态保持原设置；若由启用操作发起，按原启用意图继续。</p><details class="v6-result-log"><summary>查看安装日志</summary><pre class="v6-log">✓ Installation complete · exit 0
✓ opencode --version: 1.19.6
✓ CLI installation and configuration detected</pre></details>`}</div><footer class="v6-dialog-footer">${link('返回执行端','01-cli-table','v6-cancel')}${failed?btn('复制命令自行安装')+link('重新确认','02b-install-confirm','primary'):link('完成','01-cli-table','primary')}</footer>`,{install:failed,success:!failed});
}

const stepData = [
  ['A','Agy','方案审核','审核接口与权限边界','04:12',620],
  ['B','Claude Code','方案修改','根据审核意见修订方案','03:28',540],
  ['C','Codex','构建实现','实现模型接入与调用链','08:42',1320],
  ['A','Agy','实现审核','检查协议与兼容性','03:16',480],
  ['C','Codex','问题修复','修复流式输出与错误处理','05:04',860],
  ['B','Claude Code','方案复核','复核修复范围与测试结果','03:57',710],
  ['C','Codex','继续修复','调整协议映射与错误处理','04:21',640],
  ['A','Agy','验收复核','确认旧版兼容性检查范围','02:18',390],
  ['B','Claude Code','补充修改','调整兼容性验收方案','02:52',450],
  ['C','Codex','补充构建','补齐兼容适配与测试','06:11',930],
  ['A','Agy','回归审核','检查新增兼容覆盖','03:38',520],
  ['C','Codex','最终修复','处理回归检查中的遗漏','04:06',610],
  ['B','Claude Code','最终审核','核对完整修改与测试结论','03:19',460],
  ['A','Agy','验收','确认结果可整合','02:47',380],
];
const formatTokens = value => value>=1000?`${(value/1000).toFixed(2)}M`:`${value}K`;
function getSteps(count=8,running=false,short=false) {
  const turns={A:0,B:0,C:0};
  const raw=short?[stepData[2],stepData[4]]:count===9?[...stepData.slice(0,8),['A','Agy','续接验收','按用户决定完成兼容性复核','03:17',480]]:stepData.slice(0,count);
  return raw.map(([session,provider,phase,preview,time,tokens],i)=>({number:i+1,session,provider,phase,preview,time,tokens,turn:++turns[session],state:running&&i===6?'running':running&&i===7?'waiting':count===9&&i===7?'answered':'done'}));
}
function stepCard(step) {
  const {number,session,provider,phase,preview,time,tokens,turn,state}=step;
  const source=provider==='Agy'?'Agy':provider;
  return `<article class="v6-step session-${session.toLowerCase()} ${state}" data-step="${number}" data-session="${session}" data-turn="${turn}" data-state="${state}" data-source-status="${state==='waiting'||state==='answered'?'waiting_input':state==='done'?'completed':'running'}" title="步骤 ${number} · 会话 ${session} · turn ${turn} · ${provider} · ${phase}"><header><span class="v6-step-number">${number}</span><h3>${phase}</h3><span class="v6-step-status">${state==='running'?'● 运行':state==='waiting'?'待确认':state==='answered'?'已答复':'✓'}</span></header><div class="v6-step-provider">${mark(source)}<span>${source}</span><small>${session} · T${turn}</small></div><p class="v6-step-preview">${state==='running'?'正在'+preview:state==='waiting'?'等待确认检查范围':state==='answered'?'用户已选择：包含旧版兼容性':preview}</p><div class="v6-step-metrics"><span class="v6-step-duration">${time}</span><span>${formatTokens(tokens)}</span><a href="#step-${number}" aria-label="查看步骤 ${number} 对应 turn">查看</a>${menu(`步骤 ${number} 更多`, `<p>会话 ${session} · T${turn} · ${provider}</p><button type="button">查看此轮执行记录</button><button type="button">+ 分屏</button><button type="button">依赖与排队记录</button><button type="button">worktree 与嵌套记录</button>`)}</div><div class="v6-step-return"><span>${state==='done'?'↩ 已回主控':state==='waiting'||state==='answered'?'↩ 问题已回主控':'○ 等待回执'}</span><a href="#split-${session}" aria-label="分屏查看会话 ${session}">+ 分屏</a></div></article>`;
}
function historyPicker(selected=3,open=false,complete=false) {
  const options=[
    {n:3,title:'多模型接入与协作流转',steps:complete?9:8,duration:complete?'38:42':'36:21',usage:complete?'6.04M':'5.56M',state:complete?'已完结':'进行中',href:complete?'03c-hub-flow-complete':'03-hub-flow-running'},
    {n:2,title:'执行端管理与兼容修复',steps:14,duration:'1:02:14',usage:'8.91M',state:'已完结',href:'03d-hub-flow-long'},
    {n:1,title:'小范围样式修正',steps:2,duration:'13:46',usage:'2.18M',state:'已完结',href:'03f-hub-flow-short'},
  ];
  return `<details class="v6-history-control" ${open?'open':''}><summary class="v5-button" aria-label="选择历史轮次">◷ 历史轮次 ⌄</summary><div class="v6-history-popover"><header><b>选择轮次</b><span>3 轮 · 一次展示一轮</span></header>${options.map(item=>`<a class="v6-history-option ${selected===item.n?'selected':''}" href="${item.href}.html"><div>第 ${item.n} 轮 · ${item.title}${item.n===3?'<small>当前</small>':''}<span>${selected===item.n?'✓ 已选':item.state}</span></div><p><span>${item.steps} 步</span><span>${item.duration}</span><span>${item.usage} tokens · ${item.state}</span></p></a>`).join('')}<p class="v6-history-caption">选择后替换主区域的流转图；当前进行中的轮次仍持续执行。</p></div></details>`;
}
function question() {
  return `<aside class="v5-attention" aria-label="需要你处理"><header><h3>需要你处理</h3><span>1 项</span></header><div class="v5-question-meta"><span class="v5-dot waiting"></span>⑧ · Agy · A / T3<span>普通风险</span></div><h4>本轮复核是否包含旧版兼容性？</h4><p>这会决定验收检查的范围。⑦ 的已知问题修复可并行继续。</p><div class="v5-options" role="group" aria-label="选择验收范围"><button type="button" class="v5-option" aria-pressed="false">包含旧版兼容性</button><button type="button" class="v5-option" aria-pressed="false">只验收本次改动</button><button type="button" class="v5-option selected" aria-pressed="true">其它 ✓</button></div><label for="v6-answer">你的选择或需求</label><textarea id="v6-answer">包含旧版兼容性；现有修复可并行继续。</textarea><small>提交后续接 A 会话，形成下一次 turn</small>${btn('按此需求继续 ↗','primary')}<button type="button" class="v5-question-link">查看 ⑧ 对应会话 ↗</button></aside>`;
}
function flow(steps,{running=false,long=false,short=false}={}) {
  return `<section class="v6-flow ${long?'long':''} ${short?'short':''} ${steps.length===9?'complete-resume':''}" aria-label="所选轮次按开始时间排列的逐 turn 流转"><header class="v6-flow-heading"><b>主会话 → 执行步骤 → 回到主会话</b><span class="legend"><i></i>派发<i class="return"></i>回收</span></header><svg class="v6-routes" aria-label="固定主控通过交叉分发与回收路径连接每一个编号步骤，箭头标记方向"></svg><div class="v6-begin"><i></i>开始<span>09:08</span></div><article class="v6-master"><header>${logo}主会话</header><p class="v6-master-cli">${mark('Claude Code')} Claude Code 主控</p><div class="v6-master-body">方案构建<small>主会话步骤 · 无独立子会话</small><span class="v6-master-phase">✓ 方案已完成</span></div></article><div class="v6-steps">${steps.map(stepCard).join('')}<section class="v6-end ${running?'future':''}" data-end-state="${running?'waiting':'complete'}"><i>${running?'○':'✓'}</i><div><h3>验收与${running?'完结':'整合完成'}</h3><p>${running?'主会话步骤 · 等待 ⑦ / ⑧ 的结果':'主会话步骤 · 全部执行结果已整合'}</p></div><span>${running?'尚未完结':long?'✓ 完结 · 10:10':short?'✓ 完结 · 09:22':'✓ 完结 · 09:47'}</span></section></div><footer class="v6-flow-caption"><span>${running?'编号按开始时间；⑦ / ⑧ 并行，虚线表示尚未完成。':'编号按开始时间；同一字母 + T 序号代表同一会话的不同 turn。'}</span><span>箭头表示方向</span></footer></section>`;
}
function hub({running=false,long=false,picker=false,short=false}={}) {
  const steps=getSteps(long?14:short?2:running?8:9,running,short), n=long?2:short?1:3;
  const usage=formatTokens(steps.reduce((sum,step)=>sum+step.tokens,0));
  return shell(`<div class="v5-content v6-hub-content"><header class="v5-project-heading"><div><h1>多模型接入方案分析</h1><p>${mark('Claude Code')} Claude Code 主控 <span>· 默认队列</span><code>master: local_9a</code><span>· 累计 179.15M tokens</span><span>· 缓存 98%</span></p></div><div class="v5-project-actions">${btn(`${icon('split')} 一键分屏（${short?1:3}）`,'primary')}${historyPicker(n,picker,!running&&!long&&!short)}${menu('更多工作区操作','<button type="button">手动选择会话</button><button type="button">查看主会话记录</button>')}</div></header><section class="v6-selected-round" data-round="${n}"><div class="v5-round-heading"><div><div class="v5-current-label"><span class="v5-dot ${running?'running':'done'}"></span>${long||short?'所选历史轮次':'当前轮次'}</div><h2>第 ${n} 轮 · ${long?'执行端管理与兼容修复':short?'小范围样式修正':'多模型接入与协作流转'}</h2></div><span class="v5-round-state ${running?'':'done'}">${running?'正在执行':'✓ 已完结'}</span>${long||short?'<a class="v6-round-back" href="03-hub-flow-running.html">回到当前轮 ↗</a>':''}</div><div class="v5-round-readings"><strong>${steps.length} 步 · ${short?1:3} 个子会话</strong><span>${running?'6 完成 · 1 运行 · 1 待确认':'全部结果已回收'}</span><span class="v5-reading-divider"></span><span>本轮 ${long?'1:02:14':short?'13:46':running?'36:21':'38:42'}</span><span>${usage} tokens</span></div><div class="v6-grid ${running?'has-question':''}">${flow(steps,{running,long,short})}${running?question():''}</div></section></div>`,{scene:running?'':'single-complete'});
}

const pages=[
  ['01-cli-table','执行端 / 详情常显与紧凑按钮','light',()=>settings(),'cli'],
  ['01b-cli-table-dark','执行端 / 深色','dark',()=>settings(),'cli'],
  ['02-update-confirm','Homebrew 更新确认','light',()=>confirm(true),'update-confirm'],
  ['02b-install-confirm','官方脚本安装确认与方式选择','light',()=>confirm(false),'install-confirm'],
  ['02c-install-progress','自动安装 / 实时日志','light',progress,'progress'],
  ['02d-install-result','安装成功并重新检测','light',()=>result(false),'success'],
  ['02e-install-failed','安装失败与手动命令','light',()=>result(true),'failure'],
  ['03-hub-flow-running','逐 turn 流转 / 执行中与待确认','light',()=>hub({running:true}),'hub-running'],
  ['03b-hub-flow-running-dark','逐 turn 流转 / 深色','dark',()=>hub({running:true}),'hub-running'],
  ['03c-hub-flow-complete','完整流转 / 完结','light',()=>hub(),'hub-complete'],
  ['03d-hub-flow-long','14 步 / 所选历史轮次','light',()=>hub({long:true}),'hub-long'],
  ['03e-hub-history-picker','历史轮次选择器 / 已展开','light',()=>hub({long:true,picker:true}),'hub-picker'],
  ['03f-hub-flow-short','2 步 / 同一会话续接','light',()=>hub({short:true}),'hub-short'],
];
await mkdir(here,{recursive:true});
for(const [name,title,scheme,render,kind] of pages) {
  const html=`<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="default-src 'self' file: data:; connect-src 'none'; style-src 'self' file: 'unsafe-inline'; script-src 'self' file:; img-src 'self' file: data:; font-src 'self' file: data:"><title>Clef UI v6 · ${title}</title><link rel="stylesheet" href="design.css"><script src="prototype.js" defer></script><script src="audit.js" defer></script></head><body class="v5 v6" data-name="${name}" data-kind="${kind}" data-theme="${scheme}">${render()}</body></html>\n`;
  await writeFile(resolve(here,`${name}.html`),html);
}
await writeFile(resolve(out,'exports.json'),JSON.stringify(pages.map(([name,title,colorScheme])=>({file:`${name}.png`,html:`mockups/${name}.html`,title,viewport:[1440,1000],scale:1,expectedPixels:[1440,1000],colorScheme,status:'pending'})),null,2)+'\n');
console.log(`Built ${pages.length} UI v6 static mockups.`);
