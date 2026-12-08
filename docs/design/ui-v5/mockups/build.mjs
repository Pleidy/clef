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
  ['Clef 架构升级与中控分屏', 'Agy → Codex', '14:32', '40.74M', 'waiting', '待确认', 'selected'],
  ['goRun 登录接口排查', 'Codex', '运行 08:42', '1.32M', 'running', '', ''],
  ['aiall 模型路由审查', 'Claude Code', '排队 01:20', '—', 'queued', '排队', ''],
  ['多模型接入方案分析', 'Claude Code', '13:58', '168.65M', '', '', ''],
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
      items[0] = ['多模型接入方案分析', 'Claude Code', '30 分钟前', '168.65M', 'done', '', 'selected'];
      items[3] = ['Clef 架构升级与中控分屏', 'Agy', '1 小时前', '40.74M', '', '', ''];
    }
  }
  const currentItems = completed ? items.slice(1, 3) : items.slice(0, 3);
  const historyItems = completed ? [items[0], ...items.slice(3)] : items.slice(3);
  return `<aside class="v5-sidebar" aria-label="${settings ? '设置导航' : '会话列表'}"><div class="v5-brand">${logo}<b>Clef</b><span class="v5-online"></span><div class="v5-brand-actions">${iconBtn('plus', '新建会话', 'new')}${iconBtn('settings', '设置')}${iconBtn('refresh', '刷新')}</div></div>
    ${settings ? `<nav class="v5-settings-nav"><p>设置</p><a class="selected" href="02-settings-cli.html">▦ <span>执行端</span><small>3 / 6</small></a><a href="#general">☷ <span>常规</span></a><a href="#mcp">↗ <span>多端 MCP 接入</span><small>3 / 3</small></a><a href="#version">↓ <span>版本更新</span><small>v1.1.0</small></a></nav><p class="v5-settings-note">本机 CLI 与 API Key 服务商<br>在「执行端」中统一管理。</p>` : `<div class="v5-search">${icon('search')}<span>搜索标题、项目或 ID…</span><kbd>⌘ K</kbd></div><div class="v5-source"><span>桥接会话 · 38</span><span>全部执行端 ⌄</span></div><div class="v5-group"><span>当前 · ${currentItems.length}</span><span>⌄</span></div><div class="v5-session-list">${currentItems.map(sessionRow).join('')}</div><div class="v5-group"><span>历史 · ${historyItems.length}</span><button type="button">清理已完成</button></div><div class="v5-session-list">${historyItems.map(sessionRow).join('')}</div>`}
    <footer class="v5-sidebar-footer"><span>Clef v1.1.0</span><a href="02-settings-cli.html">${icon('settings')} 设置</a></footer></aside>`;
}
function shell(content, { narrow = false, settings = false, newSession = false, scene = '' } = {}) {
  return `<div class="v5-chrome"><i></i><i></i><i></i><strong>Clef</strong></div><div class="v5-layout ${narrow ? 'is-narrow' : ''}">${sidebar(settings, scene)}<main class="v5-main"><div class="v5-toolbar"><span>☰</span><strong>${settings ? '设置 / 执行端' : newSession ? '新建主会话' : 'Clef / 协作工作区'}</strong>${settings || newSession ? '<a class="v5-return" href="03-hub-running.html">返回当前会话 ↗</a>' : '<nav class="v5-tabs" aria-label="工作区视图"><a class="selected" href="03-hub-running.html">中控版面</a><button type="button">分屏</button><button type="button">单会话</button></nav>'}</div>${content}</main></div>`;
}
function newSession(narrow) {
  return shell(`<div class="v5-new-content">${logo}<h1>我们应该在 Clef 中做些什么？</h1><p class="v5-new-intro">把想法交给合适的执行端，协作从这里开始。</p><div class="v5-new-editor-wrap"><button type="button" class="v5-directory">${icon('folder')} 此计算机 <span>·</span> <b>Clef</b> ⌄</button><div class="v5-editor"><input class="v5-optional-title" aria-label="会话标题（可选）" placeholder="＋ 添加标题（可选）"><textarea aria-label="描述任务" placeholder="描述你的需求、想法，或要解决的问题…"></textarea><div class="v5-editor-tools">${iconBtn('plus', '添加附件')}<button type="button" class="v5-plain">${icon('shield')} 自动 ⌄</button><div class="v5-grow"></div><button type="button" class="v5-plain">${mark('Codex')} Codex ⌄</button><button type="button" class="v5-plain">GPT-6.2-Sol ⌄</button><button type="button" class="v5-plain">Low ⌄</button><button type="button" class="v5-send" aria-label="发送">${icon('arrow')}</button></div></div><div class="v5-new-caption"><span>CLI 驱动 · 可读写文件、执行命令</span><span>⇧ ↵ 换行　⌘ ↵ 发送</span></div></div></div>`, { narrow, newSession: true });
}

const cli = [
  { name: 'Codex', caption: 'OpenAI · codex', version: '0.173.0', latest: '0.174.0', enabled: true },
  { name: 'Claude Code', caption: 'Anthropic · claude', version: '2.1.330', latest: '2.1.337', enabled: true },
  { name: 'Antigravity', caption: 'Google · agy', version: '1.5.25', enabled: true },
  { name: 'OpenCode', caption: 'opencode · V1 系列', version: '1.2.9', latest: '1.19.6', experimental: true },
  { name: 'pi', caption: 'pi coding agent', latest: '1.8.0', experimental: true },
  { name: 'dsh', caption: 'DeepSeek Harness', latest: '0.2.2-rc.5', experimental: true },
];
function moreMenu(label, items, cls = '') {
  return `<details class="v5-more ${cls}"><summary aria-label="${esc(label)}" title="${esc(label)}">${icon('more')}</summary><div class="v5-menu">${items}</div></details>`;
}
function cliRow(item) {
  const { name, caption, version, latest, enabled = false, experimental } = item;
  const action = !version ? '安装' : latest ? `更新到 v${latest}` : '';
  return `<section class="v5-cli-row v5-cli-grid" data-provider="${name}"><div class="v5-cli-identity">${mark(name, true)}<div><div class="v5-cli-name">${name}${experimental ? '<span class="v5-experimental">实验性</span>' : ''}</div><small>${caption}</small></div></div><div class="v5-cli-status"><span class="v5-status-label ${version ? 'good' : ''}">${version ? '<i></i>正常 · 已授权' : '未安装'}</span><small>${version ? `v${version} <span class="${latest ? 'update' : ''}">· ${latest ? `可更新 v${latest}` : '最新版暂未确认'}</span>` : `本机 — <span>· npm 最新 v${latest}</span>`}</small></div><div class="v5-cli-primary">${action ? btn(action, 'action') : ''}</div>${moreMenu(`${name} 更多操作`, '<button type="button">重新检测</button><button type="button">详情</button><button type="button">查看文档</button>')}<div class="v5-cli-enable"><button type="button" class="v5-switch ${enabled ? 'on' : ''}" role="switch" aria-label="${name} 启用状态" aria-checked="${enabled}"></button></div></section>`;
}
function settings() {
  return shell(`<div class="v5-content v5-settings-content"><header class="v5-settings-heading"><div><h1>执行端</h1><p>管理本机 CLI 的安装、启用与运行配置。</p></div><span class="v5-small-badge">已启用 3 / 6</span></header><div class="v5-section-heading"><h2>本机 CLI <small>6 个执行端</small></h2><button type="button" class="v5-plain">${icon('refresh')} 检测全部</button></div><div class="v5-cli-table"><div class="v5-cli-columns v5-cli-grid"><span>执行端</span><span>状态 / 版本</span><span>操作</span><span aria-label="更多操作"></span><span class="v5-enable-heading">启用</span></div>${cli.map(cliRow).join('')}</div><div class="v5-table-caption"><span>未安装或版本不满足时，开关保持关闭。</span><span>启用状态自动保存</span></div><section class="v5-api-section"><div class="v5-section-heading"><h2>API Key 服务商 <small>2 个服务商</small></h2>${btn('+ 新增服务商')}</div><div class="v5-cli-table"><div class="v5-cli-columns v5-cli-grid"><span>服务商</span><span>连接 / 运行方式</span><span>操作</span><span></span><span></span></div>${[['团队模型服务', 'api.team.example/v1', 'OpenAI Responses', 'Codex 驱动 · 可使用工具'], ['对话模型服务', 'api.chat.example/v1', 'OpenAI Chat 兼容', '直接 API · 仅对话']].map(([name, address, protocol, mode]) => `<div class="v5-api-row v5-cli-grid"><div class="v5-cli-identity"><span class="v5-mark large neutral">↗</span><div><div class="v5-cli-name">${name}</div><small>${address}</small></div></div><div class="v5-cli-status"><span class="v5-status-label">API Key 已配置 · ${protocol}</span><small>${mode}</small></div><div class="v5-cli-primary">${btn('配置')}</div><div></div><div></div></div>`).join('')}</div></section><footer class="v5-settings-footer">配置仅保存在本机 <code>~/.clef/state/settings.json</code></footer></div>`, { settings: true });
}

const tasks = [
  { id: 'B1', title: '问题生命周期修复', provider: 'Codex', state: 'done', step: '完成修复 · 结果已回收', time: '06:28', usage: '840K', records: 'worktree · clef/b1-lifecycle' },
  { id: 'B2', title: '中控流程与验收整合', provider: 'Claude Code', state: 'running', step: '正在调整流程连线与汇聚节点', time: '08:42', usage: '1.32M', records: 'worktree · clef/b2-hub' },
  { id: 'B3', title: '执行端设置排版', provider: 'Codex', state: 'running', step: '正在对齐操作列与启用开关', time: '05:16', usage: '760K', records: '嵌套记录 · 1 个子任务已完成' },
  { id: 'B4', title: '侧栏层级与间距', provider: 'Codex', state: 'waiting', step: '待确认后继续 · 见右侧问题', time: '04:12', usage: '620K', records: 'worktree · clef/b4-sidebar' },
  { id: 'B5', title: '回归检查与结果整理', provider: 'pi', state: 'queued', step: '等待 B2、B3 · 依赖完成后执行', time: '排队 01:20', usage: '—', records: '队列原因 · 等待依赖 B2、B3' },
];
function taskCard(task, done, single = false) {
  const state = done ? 'done' : task.state;
  const label = { done: '✓ 已完成', running: '运行中', waiting: '待确认', queued: '排队中' }[state];
  const usage = single ? '30.69M' : done ? { B1: '840K', B2: '1.52M', B3: '960K', B4: '620K', B5: '510K' }[task.id] : task.usage;
  const more = `<p>${task.records}</p>${task.id === 'B3' ? '<details class="v5-nested"><summary>嵌套记录 · 1</summary><p>✓ 列栅格检查 · Codex</p><button type="button">查看子会话</button></details>' : ''}${task.id === 'B5' ? '<p>依赖：B2、B3</p><button type="button">查看依赖</button>' : ''}<button type="button">完整执行记录</button>`;
  return `<article class="v5-task ${state} ${single ? 'single' : ''}" data-task="${task.id}" data-state="${state}" title="${esc(task.title + ' · ' + task.records)}"><header><span class="v5-task-id">${task.id}</span><h3>${task.title}</h3><span class="v5-task-status ${state}">${state === 'running' ? '<i class="v5-live-ring"></i>' : ''}${label}</span></header><p class="v5-task-step">${done ? single ? 'UI v4 + 直接 API 实施完成，结果已回收' : '执行完成 · 结果已回收' : task.step}</p><footer><span class="v5-task-provider">${mark(task.provider)}${task.provider === 'Claude Code' ? 'Claude' : task.provider}</span><span class="v5-task-time">${single ? '1:19:42' : done && state === 'done' && task.id !== 'B1' ? { B2: '09:15', B3: '07:38', B4: '06:12', B5: '03:41' }[task.id] : task.time}</span><span class="v5-task-usage">${usage}</span><div class="v5-task-actions">${btn('查看', 'tiny')}${btn('+ 分屏', 'tiny')}${moreMenu(`${task.id} 更多：依赖、worktree 与嵌套记录`, more)}</div></footer></article>`;
}
function flow(done, single) {
  const singleTask = { ...tasks[0], title: 'UI v4 + 直接 API 实施', records: '原工作区 · Clef · 完整执行记录' };
  return `<section class="v5-flow ${done ? 'complete' : 'active'} ${single ? 'single-task' : ''}" aria-label="当前轮完整任务流程"><div class="v5-flow-label"><span>本轮流程</span><span class="v5-flow-legend"><i></i>分发 <i class="return"></i>结果回收</span></div><svg class="v5-routes" aria-label="主会话经方案设计、方案审核分发任务，所有结果汇聚后进入验收与整合"></svg><div class="v5-master"><header>${logo}<strong>主会话</strong></header><div class="v5-light-stage"><span class="v5-stage-check">✓</span><div><b>方案设计</b><small>主会话完成</small></div></div><div class="v5-stage-link"></div><div class="v5-light-stage"><span class="v5-stage-check">✓</span><div><b>方案审核</b><small>主会话完成</small></div></div></div><span class="v5-junction dispatch" aria-label="任务分发"></span><div class="v5-task-stack">${(single ? [singleTask] : tasks).map(task => taskCard(task, done, single)).join('')}</div><span class="v5-junction merge" aria-label="结果汇聚"></span><div class="v5-acceptance ${done ? 'done' : 'future'}"><span class="v5-acceptance-symbol">${done ? '✓' : '04'}</span><h3>验收与整合</h3><p>${done ? '主会话完成' : '等待全部结果'}</p><span class="v5-acceptance-state">${done ? `✓ ${single ? '1 / 1' : '5 / 5'} 已验收` : '未开始'}</span>${btn('查看记录 ↗', 'tiny')}</div><div class="v5-flow-caption">${done ? '全部结果已回收 · 本轮已整合' : '执行中的任务优先关注；验收在全部结果回收后开始。'}</div></section>`;
}
function attention() {
  return `<aside class="v5-attention" aria-label="需要你处理"><header><h3>需要你处理</h3><span>1 项</span></header><div class="v5-question-meta"><span class="v5-dot waiting"></span>B4 · Codex <span>普通风险</span></div><h4>侧栏采用哪种行间距？</h4><p>标题与元信息层级已调整，将同步用于当前与历史列表。</p><div class="v5-options" role="group" aria-label="可选方案"><button type="button" class="v5-option" aria-pressed="false">40px · 更紧凑</button><button type="button" class="v5-option" aria-pressed="false">42px · 稍宽松</button><button type="button" class="v5-option selected" aria-pressed="true">其它 ✓</button></div><label for="v5-choice">你的选择或需求</label><textarea id="v5-choice">使用 42px，标题更突出，时间和用量再淡一点。</textarea><small>提交后按此需求续接子会话</small>${btn('按此需求继续 ↗', 'primary')}<button type="button" class="v5-question-link">进入 B4 会话 ↗</button></aside>`;
}
function history(single) {
  return `<section class="v5-history"><header><h2>历史轮次 <span>${single ? '6' : '2'}</span></h2><span>默认收起</span></header>${(single ? [['6', '接入方案审查', '2 个会话', '48:35', '16.32M'], ['5', '模型调用与用量梳理', '3 个会话', '26:08', '11.85M'], ['4', '工具协议分析', '1 个会话', '18:17', '4.91M']] : [['2', '多模型接入方案', '2 个会话', '18:17', '4.91M'], ['1', '架构与依赖梳理', '3 个会话', '26:08', '11.85M']]).map(([n, title, count, time, usage]) => `<details><summary><span>›</span><strong>第 ${n} 轮 · ${title}</strong><small>${count}</small><span>已验收</span><span class="v5-history-usage">${time} · ${usage} tokens</span></summary><p>本轮已完成。展开后按任务查看会话与执行记录。</p></details>`).join('')}</section>`;
}
function hub({ done = false, single = false } = {}) {
  return shell(`<div class="v5-content v5-hub-content"><header class="v5-project-heading"><div><h1>${single ? '多模型接入方案分析' : 'Clef 架构升级与中控分屏'}</h1><p>${mark(single ? 'Claude Code' : 'Agy')} ${single ? 'Claude Code' : 'Antigravity'} 主控 <span>· 默认队列</span><code>master: ${single ? 'local_9a' : 'd27be695'}</code><span>· 累计 ${single ? '168.65M' : '40.74M'} tokens</span><span>· 缓存 ${single ? '98' : '97'}%</span><span>· 累计 ${single ? '3:06:25' : '1:28:53'}</span></p></div><div class="v5-project-actions">${btn(`${icon('split')} 一键分屏（${single ? '1' : '4'}）`, 'primary')}${btn('查看 diff')}${moreMenu('更多工作区操作', '<button type="button">手动选择会话</button><button type="button">工作区执行记录</button>')}</div></header><section class="v5-current"><div class="v5-round-heading"><div><div class="v5-current-label"><span class="v5-dot ${done ? 'done' : 'running'}"></span>当前轮次</div><h2>第 ${single ? '7' : '3'} 轮 · ${single ? '协作任务' : '界面与问题处理'}</h2></div><span class="v5-round-state ${done ? 'done' : ''}">${done ? '✓ 全部完成' : '正在执行'}</span></div><div class="v5-round-readings">${done ? `<strong>${single ? '1 / 1' : '5 / 5'} 任务完成</strong><span>验收已完成</span>` : '<strong>2 运行中</strong><span class="attention">1 待确认</span><span>1 已完成</span><span>1 排队</span>'}<span class="v5-reading-divider"></span><span>本轮 ${single ? '1:19:42' : done ? '23:36' : '18:42'}</span><span>${single ? '30.69M' : done ? '4.45M' : '3.54M'} tokens</span></div><div class="v5-command-grid ${done ? 'full-width' : ''}">${flow(done, single)}${done ? '' : attention()}</div></section>${history(single)}</div>`, { scene: done ? single ? 'single-complete' : 'complete' : '' });
}

const pages = [
  ['01-sidebar', '侧栏 280px / 新建会话', 'light', () => newSession(false), 'sidebar'],
  ['01b-sidebar-narrow', '侧栏 240px / 新建会话', 'light', () => newSession(true), 'sidebar'],
  ['02-settings-cli', '执行端设置 / 固定列栅格', 'light', settings, 'settings'],
  ['02b-settings-cli-dark', '执行端设置 / 深色', 'dark', settings, 'settings'],
  ['03-hub-running', '中控 / 当前轮执行中', 'light', () => hub(), 'hub-running'],
  ['03b-hub-running-dark', '中控 / 当前轮执行中 / 深色', 'dark', () => hub(), 'hub-running'],
  ['03c-hub-complete', '中控 / 五任务全部完成', 'light', () => hub({ done: true }), 'hub-complete'],
  ['03d-hub-single-task', '中控 / 单任务完成', 'light', () => hub({ done: true, single: true }), 'hub-single'],
];
await mkdir(here, { recursive: true });
for (const [name, title, scheme, render, kind] of pages) {
  const html = `<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Clef UI v5 · ${title}</title><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="default-src 'self' file: data:; connect-src 'none'; style-src 'self' file: 'unsafe-inline'; script-src 'self' file:; img-src 'self' file: data:; font-src 'self' file: data:"><link rel="stylesheet" href="design.css"><script src="prototype.js" defer></script><script src="audit.js" defer></script></head><body class="v5" data-kind="${kind}" data-theme="${scheme}" data-name="${name}">${render()}</body></html>\n`;
  await writeFile(resolve(here, `${name}.html`), html);
}
await writeFile(resolve(out, 'exports.json'), JSON.stringify(pages.map(([name, title, colorScheme]) => ({ file: `${name}.png`, html: `mockups/${name}.html`, title, viewport: [1440, 1000], scale: 1, expectedPixels: [1440, 1000], colorScheme, status: 'pending' })), null, 2) + '\n');
console.log(`Built ${pages.length} local static mockups in docs/design/ui-v5/.`);
