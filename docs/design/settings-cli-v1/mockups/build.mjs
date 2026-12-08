// Writes only this design directory. No dependency installation or product changes.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLI_INSTALL } from '../../../../core/cli-install.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(here, '..');
const esc = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const paths = {
  terminal: '<rect x="2" y="3" width="16" height="14" rx="3"/><path d="m6 7 3 3-3 3m5 0h3"/>',
  grid: '<rect x="2.5" y="2.5" width="6" height="6" rx="1.5"/><rect x="11.5" y="2.5" width="6" height="6" rx="1.5"/><rect x="2.5" y="11.5" width="6" height="6" rx="1.5"/><rect x="11.5" y="11.5" width="6" height="6" rx="1.5"/>',
  sliders: '<path d="M3 5h14M3 10h14M3 15h14"/><circle cx="7" cy="5" r="2" fill="var(--sidebar)"/><circle cx="13" cy="10" r="2" fill="var(--sidebar)"/><circle cx="8" cy="15" r="2" fill="var(--sidebar)"/>',
  link: '<path d="m8 6 2-2a4 4 0 0 1 6 6l-2 2M12 14l-2 2a4 4 0 0 1-6-6l2-2m1 7 6-6"/>',
  download: '<path d="M10 2v10m-4-4 4 4 4-4M3 13v4h14v-4"/>',
  refresh: '<path d="M16 7a6.5 6.5 0 1 0 .5 5M16 3v4h-4"/>',
  chevron: '<path d="m6 8 4 4 4-4"/>',
  right: '<path d="m8 5 5 5-5 5"/>',
  arrow: '<path d="M3 10h13m-5-5 5 5-5 5"/>',
  close: '<path d="m5 5 10 10M15 5 5 15"/>',
  check: '<path d="m4 10 4 4 8-8"/>',
  shield: '<path d="m10 2 7 3v5c0 4-7 8-7 8S3 14 3 10V5z"/><path d="m6.5 9.5 2.5 2.5 4.5-5"/>',
  info: '<circle cx="10" cy="10" r="7.5"/><path d="M10 9v5m0-8v.1"/>',
  warn: '<path d="m9 3-7 12a1.4 1.4 0 0 0 1 2h14a1.4 1.4 0 0 0 1-2L11 3a1.2 1.2 0 0 0-2 0Z"/><path d="M10 7v4m0 3v.1"/>',
  globe: '<circle cx="10" cy="10" r="7.5"/><ellipse cx="10" cy="10" rx="3.3" ry="7.5"/><path d="M3 7h14M3 13h14"/>',
  lock: '<rect x="4" y="9" width="12" height="9" rx="2"/><path d="M6.5 9V5.5a3.5 3.5 0 0 1 7 0V9"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  folder: '<path d="M2.5 6V4a1 1 0 0 1 1-1H8l2 3h6.5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1V6z"/>',
  spark: '<path d="m10 2 2.2 5.8L18 10l-5.8 2.2L10 18l-2.2-5.8L2 10l5.8-2.2z"/>',
  claude: '<path d="M10 2v16M2 10h16M4.4 4.4l11.2 11.2M4.4 15.6 15.6 4.4M6 2.6l8 14.8M2.6 6l14.8 8M2.6 14l14.8-8M6 17.4l8-14.8"/>',
  agy: '<path d="m3 16 7-13 7 13-7-4z"/><path d="M6 15h8"/>',
  open: '<path d="M5 3h10v14H5z"/><path d="M8 7h4v6H8z"/>',
  dsh: '<path d="M3 7c3 0 5 2 7 5s5 3 7 1M3 7v6c3 4 9 5 14 0V7M3 7c3-3 9-3 14 0M7 7l3 3 3-3"/>',
};
const icon = name => `<svg class="cli-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.terminal}</svg>`;
const btn = (label, href = '', style = '', disabled = false) => href
  ? `<a class="copy-btn cli-btn ${style}" href="${href}.html">${label}</a>`
  : `<button type="button" class="copy-btn cli-btn ${style}"${disabled ? ' disabled' : ''}>${label}</button>`;
const link = (label, href, quiet = false) => `<a class="cli-link${quiet ? ' quiet' : ''}" href="${href}.html">${label}</a>`;
const pill = (label, tone = '') => `<span class="cli-pill ${tone}">${label}</span>`;
const select = (label, values, disabled = false) => `<span class="cli-select"><select aria-label="${label}"${disabled ? ' disabled' : ''}>${values.map(v => `<option>${esc(v)}</option>`).join('')}</select>${icon('chevron')}</span>`;
const providers = [
  { id: 'codex', name: 'Codex', by: 'OpenAI · codex', icon: 'terminal', on: true, status: 'ok', version: '0.173.0', latest: '0.173.0' },
  { id: 'claude', name: 'Claude Code', by: 'Anthropic · claude', icon: 'claude', on: true, status: 'unauthenticated', version: '2.1.69', latest: '2.1.72' },
  { id: 'antigravity', name: 'Antigravity', by: 'Google · agy', icon: 'agy', on: true, status: 'ok', version: '1.5.25', latest: '1.5.25' },
  { id: 'opencode', name: 'OpenCode', by: 'opencode · V1 系列', icon: 'open', on: false, status: 'missing', latest: '1.2.9', preview: true },
  { id: 'pi', name: 'pi', by: 'pi coding agent', icon: 'pi', on: false, status: 'version-unmet', version: '1.8.0', latest: '1.8.0', preview: true },
  { id: 'dsh', name: 'dsh', by: 'DeepSeek Harness', icon: 'dsh', on: false, status: 'missing', latest: '0.2.2-rc.5', preview: true },
];
const mark = p => `<span class="cli-mark cli-${p.id}">${p.icon === 'pi' ? 'π' : icon(p.icon)}</span>`;
const notice = (title, body, tone = '', glyph = 'info') => `<div class="cli-notice ${tone}" role="status">${icon(glyph)}<div><strong>${title}</strong>${body ? `<p>${body}</p>` : ''}</div></div>`;
const activation = () => `<p class="cli-activation">安装后自动重新检测，通过后开启。手动安装可点「重新检测」；更改 PATH、nvm / Node 或 <code>CLEF_*_BIN</code> 后，需重启 Clef 与监听服务。</p>`;

function status(p) {
  if (p.status === 'checking') return `<div class="cli-status">${pill('<span class="cli-spinner"></span>检测中', 'blue')}<span class="cli-version">读取 CLI 版本与运行环境…</span></div>`;
  const main = p.status === 'ok' ? pill('<span class="cli-dot"></span>正常 · 已授权', 'good')
    : p.status === 'unauthenticated' ? pill('<span class="cli-dot"></span>未登录', 'warn')
    : p.status === 'version-unmet' ? pill('<span class="cli-dot"></span>版本过低 · ' + (p.id === 'antigravity' ? 'CLI' : 'Node'), 'warn')
    : p.status === 'installing' ? pill('<span class="cli-spinner"></span>安装中', 'blue')
    : p.status === 'updating' ? pill('<span class="cli-spinner"></span>更新中', 'blue')
    : pill('未安装');
  const latest = p.latest !== p.version && p.version ? `<span class="cli-amber">可更新 v${p.latest}</span>` : `最新 v${p.latest}`;
  const sub = p.status === 'version-unmet' ? p.id === 'antigravity' ? `v${p.version} &lt; 最低 v1.1.1 · 最新 v${p.latest}` : `v${p.version} · 最新 v${p.latest} · Node 20.19 &lt; 22.19`
    : p.status === 'installing' ? '完成后检测并自动开启'
    : p.status === 'updating' ? `v${p.version} → v${p.latest}`
    : `${p.version ? `v${p.version}` : '本机 —'}<span class="version-gap">·</span>${latest}`;
  return `<div class="cli-status">${main}<span class="cli-version">${sub}</span></div>`;
}
function actions(p, cfg) {
  if (p.status === 'checking') return `<span class="cli-caption">请稍候</span>`;
  if (p.status === 'installing' || p.status === 'updating') return `<span class="cli-caption">下方查看实时日志</span>`;
  if (p.status === 'missing') return `${btn('安装', p.id === 'dsh' ? '09-dependency-unmet' : '03-enable-missing-install', 'cli-outline')}${link('重新检测', '02-enable-checking', true)}`;
  if (p.status === 'version-unmet') return `${link(p.id === 'antigravity' ? '一键更新' : '解决依赖', p.id === 'antigravity' ? '05c-version-too-low' : '09-dependency-unmet')}${link('重新检测', '02-enable-checking', true)}`;
  if (p.status === 'unauthenticated') return `${link('登录说明', p.id === 'claude' ? '02c-enable-unauthenticated' : '04c-install-complete')}${p.version !== p.latest ? link('更新', '05-update-available', true) : ''}<button class="cli-link quiet" type="button">详情 ${icon('right')}</button>`;
  return `${link('重新检测', '02-enable-checking', true)}${p.id === 'codex' ? link('详情 ' + icon('right'), '06-expanded-detail', true) : '<button class="cli-link quiet" type="button">详情 ' + icon('right') + '</button>'}`;
}
function row(p, cfg) {
  const pending = ['checking', 'installing', 'updating'].includes(p.status);
  const isDefault = !cfg.empty && p.id === 'codex';
  const toggle = pending ? `<button type="button" class="cli-switch pending" role="switch" aria-label="${p.name} 检测或安装中" aria-checked="${p.on}" disabled></button>`
    : `<button type="button" class="cli-switch${p.on ? ' on' : ''}" role="switch" aria-label="${p.on ? '关闭' : '启用'} ${p.name}" aria-checked="${p.on}"></button>`;
  return `<section class="cli-provider${cfg.focus === p.id ? ' focused' : ''}" data-provider="${p.id}" aria-label="${p.name}"><div class="cli-row cli-grid">
    <div class="cli-identity">${mark(p)}<div class="cli-stack"><div class="cli-name">${p.name}${isDefault ? pill('默认', 'blue') : ''}${p.preview ? pill('实验性', 'preview') : ''}</div><span class="cli-caption">${p.by}</span></div></div>
    ${status(p)}<div class="cli-actions">${actions(p,cfg)}</div><div class="cli-enable${p.on ? ' on' : ''}"><span>${p.status === 'checking' ? '检测中' : p.status === 'installing' ? '待开启' : p.on ? '已开启' : '已关闭'}</span>${toggle}</div>
    </div>${cfg.focus === p.id && cfg.inline ? `<div class="cli-inline">${cfg.inline}</div>` : ''}</section>`;
}
function nav(count) {
  return `<nav class="cli-nav" aria-label="设置分类"><div class="snav-title">设置</div>
    <a class="snav-item active" href="01-cli-overview.html"><span class="snav-left">${icon('grid')}执行端</span><span class="snav-badge is-default">${count}/6</span></a>
    <button class="snav-item"><span class="snav-left">${icon('sliders')}常规</span></button>
    <button class="snav-item"><span class="snav-left">${icon('link')}多端 MCP 接入</span></button>
    <button class="snav-item"><span class="snav-left">${icon('download')}版本更新</span></button>
    <div class="snav-divider"></div><p class="nav-note">本机 CLI 与 API Key 服务商<br>在「执行端」中统一管理。</p>
    <div class="nav-bottom">${icon('terminal')}本机 · macOS / Apple Silicon</div></nav>`;
}
function custom(empty) {
  return `<section class="cli-custom"><div class="cli-section-head"><div><h2>自定义 API Key 服务商 <span class="count">${empty ? '0' : '1'}</span></h2><p>使用自己的 API Key，仍需选择一个已启用且兼容的执行端。</p></div>${btn(icon('plus') + ' 新增服务商')}</div>
    ${empty ? `<div class="cli-custom-empty"><span>还没有 API Key 服务商</span><span class="cli-caption">可在启用 CLI 后添加，也可先配置服务商。</span></div>`
    : `<div class="cli-custom-card"><div class="cli-identity"><span class="cli-mark cli-custom-mark">${icon('globe')}</span><div class="cli-stack"><div class="cli-name">团队 API <span class="cli-pill">OpenAI 兼容</span></div><span class="cli-caption">api.example.com · API Key 已配置</span></div></div><div class="cli-custom-meta"><span>默认执行端：Codex</span><button class="cli-link" type="button">配置 ${icon('right')}</button></div></div>`}</section>`;
}
function shell(cfg) {
  const ps = providers.map(p => ({...p, ...(cfg.empty ? {on:false} : {}), ...(cfg.overrides?.[p.id] || {})}));
  const enabled = ps.filter(p=>p.on).length;
  const emptyBanner = cfg.empty ? `<div class="cli-first-run"><div class="cli-flex">${mark({id:'codex',icon:'terminal'})}<div><h3>启用你的第一个执行端</h3><p>六个执行端默认全部关闭。安装好 CLI 后，再打开对应开关。<br>检测通过即可开始；未安装时会在当前行给出安装方式。</p></div></div>${btn('检测并启用 Codex ' + icon('arrow'), '02-enable-checking','cli-primary')}</div>` : '';
  return `<div class="cli-page"><header class="cli-topbar"><div class="cli-brand"><img src="../../../../monitor/favicon.png" alt="Clef"/>Clef<span>/</span>设置管理</div>${btn('返回会话')}</header><div class="cli-shell">${nav(enabled)}<main class="cli-main"><div class="cli-scroll"><div class="cli-content">
    <header class="cli-heading"><div><h1>执行端</h1><p>在一个版面管理本机 CLI、启用状态与运行配置。</p></div><div class="headline-meta">${pill(`已启用 ${enabled} / 6`, enabled ? 'blue' : '')}<div style="margin-top:5px">本机检测于 10:42</div></div></header>
    ${emptyBanner}<section class="cli-default"><div><strong>默认执行端</strong><p>${cfg.empty ? '启用至少一个执行端后，再选择新建会话的默认项。' : '新建会话时优先使用；只能选择已开启的执行端。'}</p></div>${select('默认执行端', cfg.empty ? ['启用后选择'] : ps.filter(p=>p.on).map(p=>p.name), cfg.empty)}</section>
    <div class="cli-section-head"><h2>本机 CLI <span class="count">6 个执行端</span></h2>${link(icon('refresh') + ' 检测全部', '02-enable-checking',true)}</div>
    <div class="cli-table"><div class="cli-columns cli-grid"><span>执行端</span><span>安装与授权状态 / 版本</span><span style="text-align:right">操作</span><span>启用</span></div>${ps.map(p=>row(p,cfg)).join('')}</div>
    <div class="cli-footnote"><span>未登录不影响开启；未安装或版本不满足时，开关保持关闭。</span><span>最新版检查于 10:40</span></div>${custom(cfg.empty)}</div></div>
    <footer class="cli-footer"><span class="cli-flex">${icon('lock')}配置仅保存于本机 <code>~/.clef/state/settings.json</code></span><span class="cli-flex">${icon('check')}启用状态自动保存</span></footer></main></div></div>${cfg.drawer ? drawer() : ''}`;
}
function method(id, entry, selected = false) {
  return `<div class="cli-method${selected ? ' selected' : ''}"><div class="method-label">${entry.label}${selected ? pill('已选择','blue') : ''}</div><code>${esc(entry.command)}</code><div class="method-actions"><button class="cli-link quiet" type="button">复制命令</button>${link('一键安装', '03-enable-missing-install')}</div></div>`;
}
function confirm({title, id, command, update = false}) {
  const script = command.includes('curl ') && /\|\s*(?:ba)?sh/.test(command);
  return `<section class="cli-confirm" aria-label="${title}"><h4>${title}</h4><p>${update ? id === 'antigravity' ? '将通过官方脚本更新 Antigravity。' : '将更新当前 npm 安装的 Claude Code。' : '将在你的本机安装 OpenCode V1。'}确认后才会执行下方命令。</p><pre>${esc(command)}</pre>
    <div class="cli-command-facts"><span>${icon('globe')}需要网络 · ${script ? '下载官方安装脚本与程序' : '从 npm 下载并安装软件包'}</span><span>${icon('terminal')}使用当前用户的登录 shell 环境</span><span>${icon('folder')}${script ? '写入用户安装目录与可执行文件' : '写入当前 npm 全局安装目录'}</span></div>
    ${script ? `<div class="cli-risk">${icon('warn')}<span>这条命令会将网络下载的脚本直接交给 bash 执行，可修改本机文件。仅在信任来源时继续。</span></div>` : `<div class="cli-notice" style="padding:9px;font-size:11px">${icon('info')}<div>更新完成后重新检测，保留当前启用状态。<p>命令跟随 latest，实际版本以检测结果为准。</p></div></div>`}
    <div class="confirm-actions">${btn('取消', '01-cli-overview')}${btn(update ? '确认并更新' : '确认并安装', update ? id === 'antigravity' ? '' : '05b-updating-log' : '04-installing-log','cli-primary')}</div></section>`;
}
function missingInstall() {
  return `<div class="cli-inline-head"><h3>${icon('info')}未找到 OpenCode，开关已保持关闭</h3><p>选择一种安装方式。已在终端安装？点击本行「重新检测」即可。</p></div>
    <div class="cli-install-grid"><div class="cli-methods">${CLI_INSTALL.opencode.commands.map((entry,i)=>method('opencode',entry,i===0)).join('')}</div>${confirm({title:'确认安装 OpenCode？',id:'opencode',command:CLI_INSTALL.opencode.commands[0].command})}</div>
    <p class="cli-activation">以上为 V1 安装方式 · Clef 已测试 v${CLI_INSTALL.opencode.testedVersion}；不自动切换至 V2。<a href="${CLI_INSTALL.opencode.docsUrl}">官方文档 ${icon('right')}</a></p>${activation()}`;
}
function steps(update = false, complete = false) {
  return `<div class="cli-steps"><span class="cli-step done"><span class="step-number">✓</span>已确认</span><span class="cli-step-line"></span><span class="cli-step ${complete ? 'done' : 'active'}"><span class="step-number">${complete ? '✓' : '2'}</span>${update ? '下载并更新' : '下载并安装'}</span><span class="cli-step-line"></span><span class="cli-step${complete ? ' done' : ''}"><span class="step-number">${complete ? '✓' : '3'}</span>${update ? '重新检测' : '检测并开启'}</span></div>`;
}
function running(update = false, failed = false) {
  const command = update ? CLI_INSTALL.claude.commands[2].command : CLI_INSTALL.opencode.commands[0].command;
  const title = failed ? '安装失败，OpenCode 仍未开启' : update ? '正在更新 Claude Code' : '正在安装 OpenCode';
  const logs = failed
    ? `<span class="log-time">[10:43:02]</span> 已确认 · 启动用户登录 shell\n<span class="log-time">[10:43:02]</span> $ ${esc(command)}\n<span class="log-time">[10:43:03]</span> 正在连接 opencode.ai…\n<span class="log-time">[10:43:08]</span> <span class="log-error">curl: (6) Could not resolve host: opencode.ai</span>\n<span class="log-time">[10:43:08]</span> <span class="log-error">下载失败 · 尚未运行安装脚本</span>\n<span class="log-time">[10:43:08]</span> 安装任务结束，退出码 6`
    : update
    ? `<span class="log-time">[10:43:02]</span> 已确认 · 启动用户登录 shell\n<span class="log-time">[10:43:02]</span> $ ${esc(command)}\n<span class="log-time">[10:43:03]</span> npm info using node@22.19.0\n<span class="log-time">[10:43:04]</span> 正在解析 @anthropic-ai/claude-code@latest…\n<span class="log-time">[10:43:07]</span> <span class="log-ok">目标版本 2.1.72 · 下载中</span>\n<span class="log-time">[10:43:13]</span> <span class="log-current">正在替换全局软件包…</span>`
    : `<span class="log-time">[10:43:02]</span> 已确认 · 启动用户登录 shell\n<span class="log-time">[10:43:02]</span> $ ${esc(command)}\n<span class="log-time">[10:43:03]</span> 正在下载官方 V1 安装脚本…\n<span class="log-time">[10:43:04]</span> <span class="log-ok">平台 darwin-arm64 · 版本 1.2.9</span>\n<span class="log-time">[10:43:06]</span> 正在下载 OpenCode CLI…\n<span class="log-time">[10:43:20]</span> <span class="log-current">正在写入用户安装目录…</span>`;
  return `<div class="cli-inline-head"><div class="cli-spread"><h3>${icon(failed ? 'warn' : 'terminal')}${title}</h3><span class="cli-caption">${failed ? '已结束 · 6 秒' : '已运行 ' + (update ? '00:11' : '00:18')}</span></div><p>${failed ? '请检查网络后重试，或复制同一命令在终端手动安装。' : update ? '更新结束后自动重新检测。当前启用设置保留。' : '安装完成后自动重新检测，通过后开启；未登录只提示。'}</p></div>
    ${failed ? notice('无法解析 opencode.ai', '本次未下载到安装脚本。可以复制命令手动安装，或重新确认后再次尝试。','error','warn') : steps(update)}
    <div class="cli-task-command">执行命令 <code>${esc(command)}</code></div><div class="cli-terminal"><div class="cli-terminal-bar"><span>实时日志 · ${update ? 'Claude Code / 更新' : 'OpenCode / 安装'}</span><span>${failed ? '退出码 6' : '● 运行中'}</span></div><pre>${logs}</pre></div>
    <div class="cli-run-footer"><span>${failed ? '失败不会自动开启执行端。' : '进度按实际阶段显示；取消会停止安装进程，已写入文件可能保留。'}</span><div class="cli-flex">${failed ? btn('复制手动命令') + btn('再次安装','03-enable-missing-install','cli-outline') : btn('复制日志') + btn(update ? '取消更新' : '取消安装','','cli-danger')}</div></div>${failed ? activation() : ''}`;
}
function updateAvailable() {
  return `<div class="cli-inline-head"><h3>${icon('download')}有新版本可用</h3><p>当前 v2.1.69 → 最新 v2.1.72 · 安装来源 npm · 检测到 Node v22.19.0</p></div><div class="cli-install-grid"><div class="cli-stack" style="gap:14px"><div class="cli-method"><div class="method-label">npm · 当前安装方式</div><code>${esc(CLI_INSTALL.claude.commands[2].command)}</code><div class="method-actions"><button class="cli-link quiet">复制命令</button>${link('一键更新到 v2.1.72','05-update-available')}</div></div>${notice('当前版本可用，更新为可选操作', '新版可用与最低版本不满足分开显示。当前版本没有低于 Clef 已登记的兼容要求。')}
    <p class="cli-activation">版本信息来自 npm 的 latest 标签；不跨安装来源切换。<br><a href="${CLI_INSTALL.claude.docsUrl}">查看官方安装说明 ${icon('right')}</a></p></div>${confirm({title:'确认更新到 v2.1.72？',id:'claude',command:CLI_INSTALL.claude.commands[2].command,update:true})}</div>${activation()}`;
}
function dependency() {
  return `<div class="cli-inline-head"><h3>${icon('warn')}先升级 Node，再启用执行端</h3><p>检测到 CLI 使用的 Node 为 v20.19.0。前置依赖不满足时，保持关闭并暂不提供一键安装。</p></div><div class="cli-blocked-grid">
    <div class="cli-dependency"><h4>pi · Node ≥${CLI_INSTALL.pi.nodeMinVersion}</h4><p>已安装 pi v1.8.0，Node 版本过低。<br>升级它实际使用的 Node 后，再重新检测。</p>${notice('当前 Node 20.19.0 → 至少 22.19.0', '', 'warn','warn')}<p>可在桌面端 Node 选择器切换到合适版本，或按 Node.js 官方说明安装。</p><div class="cli-flex">${btn('复制要求')}${btn('重新检测','02-enable-checking')}</div></div>
    <div class="cli-dependency"><h4>dsh · Node ≥${CLI_INSTALL.dsh.nodeMinVersion}</h4><p>dsh 尚未安装，当前 Node 也不满足要求。<br>先准备 Node ≥24.9.0，再选择 npm 安装。</p><div class="cli-method"><div class="method-label">手动安装命令 · 解决依赖后使用</div><code>${esc(CLI_INSTALL.dsh.commands[0].command)}</code><div class="method-actions"><button class="cli-link quiet">复制命令</button></div></div><p>依赖满足后才显示「一键安装」。</p></div></div>
    <p class="cli-activation">pi 官方脚本可按需安装 Node；本稿按本轮要求，在已知 Node 不满足时统一先引导解决依赖，不直接运行脚本。改变 nvm / PATH 或桌面端 Node 选择后，重启 Clef 与监听服务再检测。</p><a class="cli-link" href="https://nodejs.org/en/download">Node.js 官方安装说明 ${icon('right')}</a>`;
}
function versionTooLow() {
  return `<div class="cli-inline-head"><h3>${icon('warn')}Antigravity 版本过低，未开启</h3><p>当前 agy v1.0.8，低于 Clef 已登记的最低兼容版本 v${CLI_INSTALL.antigravity.minVersion}。请更新后重新检测。</p></div><div class="cli-install-grid"><div class="cli-stack" style="gap:14px"><div class="cli-method"><div class="method-label">官方脚本 · 当前安装方式</div><code>${esc(CLI_INSTALL.antigravity.commands[0].command)}</code><div class="method-actions"><button class="cli-link quiet">复制命令</button>${link('一键更新到 v1.5.25','05c-version-too-low')}</div></div>${notice('更新后自动重新检测并开启','仅在版本要求满足后开启；若未登录，仍允许开启并显示 agy 登录提示。','warn','warn')}<p class="cli-activation">这是最低兼容版本不满足，区别于可选更新。<br>官方脚本跟随其当前发布，最终版本以本机检测为准。</p></div>${confirm({title:'确认更新到 v1.5.25？',id:'antigravity',command:CLI_INSTALL.antigravity.commands[0].command,update:true})}</div>${activation()}`;
}
function drawer() {
  const p = providers[0];
  return `<div class="cli-drawer-shade"></div><aside class="cli-drawer" aria-label="Codex 详细配置"><header class="cli-drawer-head"><div class="cli-identity">${mark(p)}<div><h2>Codex ${pill('默认','blue')}</h2><p>v0.173.0 · 已开启 · 最新 v0.173.0</p></div></div>${link(icon('close'),'01-cli-overview',true)}</header><div class="cli-drawer-body">
    <section class="cli-detail-section"><div class="cli-spread"><h3>授权状态</h3>${link(icon('refresh')+' 重新检测','02-enable-checking',true)}</div><div class="cli-auth-card"><div><strong>● 已授权 · ChatGPT Plus</strong><p>本机 CLI 授权 · 最近同步 10:42</p></div>${btn('重新授权')}</div><div class="cli-detail-row"><span class="cli-faint">登录命令 <code>${esc(CLI_INSTALL.codex.authCommand)}</code></span>${btn('复制命令')}</div></section>
    <section class="cli-detail-section"><h3>用量窗口</h3><div class="cli-quota-grid"><div class="cli-quota"><div class="quota-title"><span>5 小时窗口</span><span>已用 24%</span></div><progress value="24" max="100" aria-label="5 小时窗口已用24%"></progress><p>13:20 重置 · 2 分钟前同步</p></div><div class="cli-quota"><div class="quota-title"><span>周窗口</span><span>已用 38%</span></div><progress value="38" max="100" aria-label="周窗口已用38%"></progress><p>12 月 12 日重置 · 2 分钟前同步</p></div></div></section>
    <section class="cli-detail-section"><div class="cli-spread"><h3>模型与思考强度预设</h3>${btn(icon('refresh')+' 刷新模型')}</div><p>两组独立预设，均可编码或做方案；读写权限由下方权限模式控制。</p><div class="cli-presets"><div class="cli-preset"><h4><span class="cli-dot" style="color:var(--cli-violet)"></span>烧脑模式</h4><p>深度思考 / 方案审查 / 复杂攻坚</p><label class="cli-field">模型${select('烧脑模式模型',['gpt-5.4','跟随 CLI 默认'])}</label><label class="cli-field">思考强度${select('烧脑模式思考强度',['超高 · xhigh','高 · high'])}</label></div><div class="cli-preset"><h4><span class="cli-dot" style="color:var(--cli-blue)"></span>劳工模式</h4><p>日常编码 / 构建 / 高效执行</p><label class="cli-field">模型${select('劳工模式模型',['gpt-5.4','跟随 CLI 默认'])}</label><label class="cli-field">思考强度${select('劳工模式思考强度',['中 · medium','高 · high'])}</label></div></div></section>
    <section class="cli-detail-section"><h3>权限模式与工作目录</h3><div class="cli-permissions"><span>只读</span><span>允许编辑</span><span class="active">自动 Auto</span><span>Turbo</span></div><p>自动模式按 CLI 规则处理权限请求；两组模型预设共用此设置。</p><label class="cli-field" style="margin-top:12px">默认工作目录（可选）<span class="cli-flex"><input aria-label="默认工作目录" placeholder="留空使用会话工作目录" readonly/>${btn('选择目录')}</span></label><div class="cli-detail-row"><div>允许作为主会话调度其他 CLI<p>子会话派发继续遵循常规设置中的额度与深度。</p></div><span class="cli-switch on" role="switch" aria-label="允许作为主会话调度" aria-checked="true"></span></div></section>
    <section class="cli-detail-section"><div class="cli-spread"><h3>行为纠偏规则</h3><span class="cli-switch on" role="switch" aria-label="行为纠偏规则" aria-checked="true"></span></div><div class="cli-guardrails">按用户授权范围完成任务。<br>遇到需要用户决定的业务分歧时，先呈现具体选项与影响。</div></section>
    <section class="cli-detail-section"><h3>安装与环境</h3><p>可执行文件 <code>/opt/homebrew/bin/codex</code><br>原生安装无需 Node；npm 安装要求 Node ≥16。</p><details style="font-size:11px;margin-top:8px"><summary>查看 Codex 安装方式</summary><div class="cli-methods" style="margin-top:10px">${CLI_INSTALL.codex.commands.map(entry=>`<div class="cli-method"><div class="method-label">${entry.label}</div><code>${esc(entry.command)}</code><button class="cli-link quiet">复制命令</button></div>`).join('')}</div></details></section>
    </div><footer class="cli-drawer-footer"><span>详细配置修改后保存；启用状态已单独保存。</span><div class="cli-flex">${btn('取消','01-cli-overview')}${btn('保存配置','01-cli-overview','cli-primary')}</div></footer></aside>`;
}
function newSession() {
  return `<section class="cli-new-dialog" role="dialog" aria-labelledby="new-title"><header><div><h1 id="new-title">新建会话</h1><p>选择执行端，开始处理工作区中的任务。</p></div>${btn(icon('close'),'07-first-run-empty')}</header><div class="cli-new-body"><label>工作区</label><div class="cli-new-workspace"><span class="cli-flex">${icon('folder')}~/Projects/my-app</span>${btn('选择目录')}</div><label>执行端</label><div class="cli-new-empty"><span class="cli-mark">${icon('terminal')}</span><h2>还没有已启用的执行端</h2><p>先到设置中开启至少一个本机 CLI，再创建会话。<br>已配置的 API Key 服务商也需要已启用且兼容的执行端。</p>${btn('前往执行端设置 '+icon('arrow'),'07-first-run-empty','cli-primary')}</div><p class="cli-new-hint">启用时会检测本机安装状态，并提供安装或登录说明。</p></div><footer><span>可用执行端 0 / 6</span><div class="cli-flex">${btn('取消','07-first-run-empty')}${btn('发起主会话','','cli-primary',true)}</div></footer></section>`;
}

const pages = [
  {name:'01-cli-overview', title:'执行端 · 统一总览', width:1440, height:1000, content:()=>shell({})},
  {name:'02-enable-checking', title:'启用 · 检测中', width:1440, height:1240, content:()=>shell({focus:'antigravity',overrides:{antigravity:{on:false,status:'checking'}},inline:`<div class="cli-inline-head">${notice('正在检测 Antigravity…','检查可执行文件、版本要求与授权状态。检测完成前，开关保持待定。')}</div>`})},
  {name:'02b-enable-ready', title:'启用 · 安装可用', width:1440, height:1240, content:()=>shell({focus:'antigravity',inline:`<div class="cli-inline-head">${notice('Antigravity 已开启','已找到 agy v1.5.25，满足 Clef ≥1.1.1 的兼容要求；授权正常。现在可以新建会话。','good','check')}</div>`})},
  {name:'02c-enable-unauthenticated', title:'启用 · 未登录但允许开启', width:1440, height:1280, content:()=>shell({focus:'claude',inline:`<div class="cli-inline-head">${notice('Claude Code 已开启，可稍后完成登录','CLI 已安装且版本可用。未检测到登录只作提示；也可使用本机 API Key / 中转配置或 Clef API Key 服务商。','warn','info')}<div class="cli-auth-line"><span class="cli-caption">在终端登录</span><code>${esc(CLI_INSTALL.claude.authCommand)}</code>${btn('复制命令')}${btn('在终端登录')}${link('已登录，重新检测','02-enable-checking')}</div></div>`})},
  {name:'03-enable-missing-install', title:'启用 · 未安装与二次确认', width:1440, height:1660, content:()=>shell({focus:'opencode',inline:missingInstall()})},
  {name:'04-installing-log', title:'一键安装 · 日志与取消', width:1440, height:1660, content:()=>shell({focus:'opencode',overrides:{opencode:{status:'installing'}},inline:running()})},
  {name:'04b-install-failed', title:'一键安装 · 失败与手动命令', width:1440, height:1680, content:()=>shell({focus:'opencode',inline:running(false,true)})},
  {name:'04c-install-complete', title:'安装完成 · 自动检测并开启', width:1440, height:1280, content:()=>shell({focus:'opencode',overrides:{opencode:{version:'1.2.9',status:'unauthenticated',on:true}},inline:`<div class="cli-inline-head">${steps(false,true)}${notice('OpenCode v1.2.9 已安装并开启','自动重新检测通过。尚未配置服务商，可稍后登录；启用不受阻塞。','good','check')}<div class="cli-auth-line"><code>${esc(CLI_INSTALL.opencode.authCommand)}</code>${btn('复制登录命令')}${btn('配置 API Key 服务商')}</div></div>`})},
  {name:'05-update-available', title:'更新 · 版本提示与二次确认', width:1440, height:1620, content:()=>shell({focus:'claude',inline:updateAvailable()})},
  {name:'05b-updating-log', title:'更新 · 实时日志', width:1440, height:1660, content:()=>shell({focus:'claude',overrides:{claude:{status:'updating'}},inline:running(true)})},
  {name:'05c-version-too-low', title:'最低 CLI 版本不满足 · 必须更新', width:1440, height:1620, content:()=>shell({focus:'antigravity',overrides:{antigravity:{on:false,status:'version-unmet',version:'1.0.8'}},inline:versionTooLow()})},
  {name:'06-expanded-detail', title:'详细配置 · 右侧抽屉', width:1440, height:1360, content:()=>shell({focus:'codex',drawer:true})},
  {name:'07-first-run-empty', title:'首次使用 · 全部关闭', width:1440, height:1160, content:()=>shell({empty:true})},
  {name:'07b-new-session-empty', title:'新建会话 · 无已启用端', width:860, height:660, dialog:true, content:newSession},
  {name:'08-cli-overview-dark', title:'执行端 · 深色总览', width:1440, height:1000, theme:'dark', content:()=>shell({})},
  {name:'09-dependency-unmet', title:'前置依赖 · Node 版本不足', width:1440, height:1660, content:()=>shell({focus:'pi',inline:dependency()})},
];
await mkdir(here,{recursive:true});
for (const p of pages) {
  await writeFile(resolve(here,`${p.name}.html`),`<!doctype html>\n<html lang="zh-CN"${p.dialog ? ' class="cli-dialog-page"' : ''}><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="color-scheme" content="light dark"/><title>Clef · ${p.title}</title><link rel="icon" href="../../../../monitor/favicon.png"/><link rel="stylesheet" href="design.css"/></head><body>${p.content()}<script src="audit.js"></script></body></html>\n`);
}
await writeFile(resolve(output,'exports.json'),JSON.stringify(pages.map(p=>({file:`${p.name}.png`,html:`mockups/${p.name}.html`,title:p.title,viewport:[p.width,p.height],scale:2,expectedPixels:[p.width*2,p.height*2],colorScheme:p.theme||'light',status:'pending'})),null,2)+'\n');
console.log(`Generated ${pages.length} static HTML mockups and exports.json.`);
