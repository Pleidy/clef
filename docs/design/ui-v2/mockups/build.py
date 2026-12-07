"""Generate static Clef review pages, using only the Python standard library."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOGO = "../../../../monitor/favicon.png"

ICONS = {
    "plus": '<path d="M8 3v10M3 8h10"/>',
    "settings": '<path d="M2 4h12M2 8h12M2 12h12"/><circle cx="5" cy="4" r="1.5" fill="white"/><circle cx="11" cy="8" r="1.5" fill="white"/><circle cx="6" cy="12" r="1.5" fill="white"/>',
    "refresh": '<path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7M13.5 2.5v2.8h-2.8"/>',
    "sidebar": '<rect x="2" y="2.7" width="12" height="10.6" rx="2"/><path d="M6 3v10"/>',
    "search": '<circle cx="6.7" cy="6.7" r="4.1"/><path d="m10 10 3.5 3.5"/>',
    "folder": '<path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.8H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>',
    "board": '<rect x="2" y="2" width="12" height="12" rx="2"/><path d="M2 6h12M6 6v8"/>',
    "split": '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M8 3v10"/>',
    "single": '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M5 6h6M5 9h4"/>',
    "diff": '<path d="M6 2H3v12h3M10 2h3v12h-3M5 5h4M7 3v4M7 11h4"/>',
    "warning": '<path d="m7 2.6-5.3 9.2A1.4 1.4 0 0 0 3 14h10a1.4 1.4 0 0 0 1.3-2.2L9 2.6a1.2 1.2 0 0 0-2 0Z"/><path d="M8 6v3M8 11.5h.01"/>',
    "chevron": '<path d="m6 4 4 4-4 4"/>',
    "down": '<path d="m4 6 4 4 4-4"/>',
    "branch": '<circle cx="4" cy="3" r="1.5"/><circle cx="12" cy="4" r="1.5"/><circle cx="4" cy="13" r="1.5"/><path d="M4 4.5v7M12 5.5c0 3-8 1-8 4"/>',
    "clock": '<circle cx="8" cy="8" r="5.5"/><path d="M8 4.5V8l2.5 1.5"/>',
    "check": '<path d="m3.5 8 3 3 6-6"/>',
    "lock": '<rect x="3.5" y="7" width="9" height="7" rx="1.5"/><path d="M5.5 7V4.5a2.5 2.5 0 0 1 5 0V7"/>',
    "terminal": '<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="m4.5 6 2 2-2 2M8.5 10h3"/>',
    "link": '<path d="m6.5 5.5 2-2a2.8 2.8 0 0 1 4 4l-2 2M9.5 10.5l-2 2a2.8 2.8 0 0 1-4-4l2-2M6 10l4-4"/>',
    "download": '<path d="M8 2v8m-3-3 3 3 3-3M3 11v3h10v-3"/>',
}


def icon(name, cls=""):
    return f'<svg class="icon {cls}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{ICONS[name]}</svg>'


def btn(text, style="", symbol=None):
    return f'<button class="v2-btn {style}" type="button">{icon(symbol) if symbol else ""}{text}</button>'


def provider(text, key, plain=False):
    return f'<span class="{"flow-tag" if plain else "pane-provider"} provider-{key}">{text}</span>'


def sidebar(running=False, legacy=False, live_counts=None, attention_count=1):
    running_count, queued_count = live_counts or (1, 1)
    state = f'<span class="running-badge">运行 {running_count}</span>' if running else f'<span class="alert-badge">待确认 {attention_count}</span>'
    actions = "".join(f'<button class="icon-btn {"icon-btn-plus" if name == "plus" else ""}" aria-label="{label}">{icon(name)}</button>' for name, label in [("plus", "新建主会话"), ("settings", "设置"), ("refresh", "刷新"), ("sidebar", "折叠侧栏")])
    filters = f'''<div class="filter-panel v2-filter">
      <div class="search-box">{icon("search", "search-icon")}<input placeholder="搜索标题、项目…" aria-label="搜索会话"/><div class="compact-source seg-tabs"><button class="seg-tab active">桥接</button><button class="seg-tab">原生</button><button class="seg-tab">全部</button></div></div>
      <div class="filter-bar-row"><div class="chip-row">{''.join(f'<button class="filter-chip {"active" if x == "全部" else ""}">{x}</button>' for x in ["全部", "Codex", "Agy", "Claude"])}</div><div class="compact-status seg-tabs"><button class="seg-tab active">全 <span class="tab-count">28</span></button><button class="seg-tab">●<span class="tab-count">4</span></button><button class="seg-tab">历 <span class="tab-count">24</span></button></div></div>
    </div>'''
    if legacy:
        current = f'''<article class="legacy-master selected"><div class="compact-top"><span class="status-dot waiting_high"></span><span class="compact-title">Clef 架构升级与中控分屏</span><span class="compact-state red">待用户确认：{{"qu…</span></div><div class="chain-meta">{provider("Antigravity", "antigravity", True)}<span class="group-activity">0 运行 · 0 排队 · 4 步</span><span class="legacy-usage">新入 311.5K · 缓存 97%</span></div></article>'''
        historic = f'''<article class="legacy-master historic"><div class="compact-top"><span class="status-dot"></span><span class="compact-title">Clef 全量借鉴优化构建（P0+P…）</span><span class="compact-state muted">4小时前</span></div><div class="chain-meta">{provider("Antigravity", "antigravity", True)}<span class="group-activity">0 运行 · 0 排队 · 19 步</span><span class="legacy-usage">新入 1.11M · 缓存 96%</span></div></article>'''
    else:
        activity = f"<span class='green'>{running_count} 运行</span> · <span class='amber'>{queued_count} 排队</span> · " if running else ""
        if running and live_counts and not queued_count:
            activity = f"<span class='green'>{running_count} 运行</span> · "
        cache = "" if running and live_counts else " · 缓存 97%"
        current = f'''<article class="compact-session selected" title="模块 1 的排队策略选哪种实现：A) 方案原设计（自动排队 + 写锁 FIFO） B) 简化版（仅提示冲突，由用户手动选择）"><div class="compact-top"><span class="status-dot {"running" if running else "waiting_high"}"></span><span class="compact-title">Clef 架构升级与中控分屏</span><span class="compact-state {"green" if running else "red"}">{"进行中" if running else "待你确认"}</span></div><div class="compact-meta">{provider("Agy", "antigravity", True)} · 4 步 · {activity}311.5K{cache}</div></article>'''
        historic = f'''<article class="compact-session"><div class="compact-top"><span class="status-dot"></span><span class="compact-title">Clef 全量借鉴优化构建（P0+P…）</span><span class="compact-state muted">4小时前</span></div><div class="compact-meta">{provider("Agy", "antigravity", True)} · 19 步 · 1.11M · 缓存 96%</div></article>'''
    history_rows = ""
    for title, time, meta in [
        ("cx1206｜claude-manager｜…", "16小时前", f'{provider("Codex", "codex", True)} → {provider("Antigravity", "antigravity", True)} · 6秒'),
        ("cc1205｜rhino3d｜鸿蒙对标修…", "12/6 13:15", f'{provider("Claude", "claude", True)} → {provider("Codex", "codex", True)} · 旧桥 · 总计 292.94M'),
        ("cc1204｜goRun｜Laravel Go …", "12/4 15:16", f'{provider("Claude", "claude", True)} → {provider("Codex", "codex", True)} · 总计 2.97M'),
    ]:
        history_rows += f'<article class="compact-session history-session"><div class="compact-top"><span class="status-dot"></span><span class="compact-title">{title}</span><span class="compact-state muted">{time}</span></div><div class="compact-meta">{meta}</div></article>'
    return f'''<aside class="v2-sidebar"><header class="top-bar v2-list-bar"><div class="list-bar-left"><img class="brand-logo" src="{LOGO}" alt="Clef"/><span class="bar-heading">Clef</span>{state}</div><div class="bar-actions">{actions}</div></header>{filters}<div class="v2-list"><div class="v2-section-head"><span>{"进行中 / 排队中（4）" if running else "进行中 / 待确认（4）"}</span>{icon("down")}</div>{current}<div class="v2-section-head history"><span>历史会话（24）</span><button>清理</button></div>{historic}{history_rows}</div><footer class="v2-sidebar-footer"><span>Clef v1.0.1</span><span>检查更新</span></footer></aside>'''


def toolbar(active="hub"):
    views = "".join(f'<a class="seg-tab {"active" if key == active else ""}" href="{file}">{icon(symbol)}{label}</a>' for key, label, symbol, file in [
        ("hub", "中控版面", "board", "01-hub-attention.html"),
        ("split", "分屏", "split", "03-split-empty.html"),
        ("single", "单会话", "single", "#"),
    ])
    return f'<header class="v2-toolbar"><div class="toolbar-context">{icon("folder")}<strong>Clef</strong><span class="slash">/</span><span>协作工作区</span></div><nav class="workspace-views" aria-label="工作区视图">{views}</nav></header>'


def summary(running=False):
    pills = '<span class="status-pill running"><i class="status-dot running"></i>运行 1</span><span class="status-pill queue">排队 1</span><span class="status-pill dispatch">派发 3/16</span>' if running else '<span class="status-pill wait"><i class="status-dot waiting_high"></i>待你确认 1</span><span class="status-pill done">完成 2</span>'
    return f'''<section class="hub-summary"><div class="summary-heading"><span class="status-dot {"running" if running else "waiting_high"}"></span><h1>Clef 架构升级与中控分屏</h1></div><div class="summary-meta"><span class="provider-text">Antigravity 主控</span><span>·</span><span>默认队列</span><span>·</span><code>master: d27be695</code></div><div class="summary-bottom"><div class="summary-stats">{pills}<span class="stat-separator"></span><span>{"1.42M" if running else "5.0M"} tokens</span><span>缓存 {"97" if running else "96"}%</span></div><div class="summary-actions">{btn("查看 diff", "", "diff")}{btn("分屏查看当前轮 (2)", "primary", "split")}<button class="v2-more" aria-label="更多操作">⋯</button></div></div></section>'''


def attention():
    return f'''<section class="attention-section"><div class="attention-title">{icon("warning")}<h2 class="section-title">需要你处理</h2></div><article class="attention-card"><div class="attention-meta"><div class="attention-source"><span>主会话</span>{provider("Antigravity", "antigravity")}<span class="risk">高风险</span></div><time class="muted small">12 分钟前</time></div><h3>模块 1 的排队策略选哪种实现？</h3><div class="question-options"><div class="question-option"><span class="option-letter">A</span><span>方案原设计（自动排队 + 写锁 FIFO）</span></div><div class="question-option"><span class="option-letter">B</span><span>简化版（仅提示冲突，由用户手动选择）</span></div></div><div class="attention-actions">{btn("标为已处理", "quiet")}{btn("进入会话回答", "primary")}</div></article></section>'''


def stages():
    return '<div class="stage-track">' + '<i class="stage-line"></i>'.join(f'<span class="stage {state}"><span class="stage-mark">{mark}</span>{label}</span>' for label, state, mark in [("方案", "done", "✓"), ("审核", "done", "✓"), ("执行", "current", "●"), ("验收", "", "○")]) + '</div>'


def session_row(key, running=False, queued=False):
    claude = key == "claude"
    title = "高密度分屏与待确认结案方案审查" if claude else "高密度横向分屏与待确认结案构建"
    model = "claude-opus-5-5 high" if claude else "gpt-6.1-sol max"
    if queued:
        subline = '等待 Claude 释放工作区 · <span class="mono">Clef</span> · 劳工 · 自动权限'
    elif running:
        subline = f'<span class="mono">{model}</span><span>·</span><span>16 命令</span><span>·</span><span class="running-step">执行命令: <span class="mono">npm test</span></span><span>· 自动权限</span><span>· ag1207</span>'
    else:
        subline = f'<span class="mono">{model}</span><span>·</span><span>{"16" if claude else "31"} 命令</span><span>·</span><span>已完成</span><span>· 自动权限</span><span>· ag1207</span>'
    tail = btn("切 worktree 并行", "worktree", "branch") if queued else f'<time class="session-duration {"live-time" if running else ""}">{"02:26 · 实时" if running else "2分26秒" if claude else "14分56秒"}</time><span class="session-usage">{"1.05M" if claude else "3.86M"}</span>'
    return f'''<article class="session-line {"queued" if queued else ""}"><span class="status-dot {"queued" if queued else "running" if running else "completed"}"></span>{provider("Claude" if claude else "Codex", key)}<span class="session-mode">{"排队中" if queued else "烧脑" if claude else "劳工"}</span><div class="session-body"><div class="session-title">{title}</div><div class="session-subline">{subline}</div></div>{tail}<div class="session-open"><span class="enter-link">进入</span><button class="v2-more" aria-label="更多会话操作">⋯</button></div></article>'''


def current_round(running=False):
    totals = '2 个会话 · 已进行 2分26秒 · 1.05M tokens' if running else '2 个会话 · 17分22秒 · 4.91M tokens'
    rows = session_row("claude", running=running) + session_row("codex", queued=running)
    return f'<section class="round-section"><div class="round-topline"><h2 class="section-title">第 2 轮<span>· 执行阶段</span></h2><span class="round-total">{totals}</span></div>{stages()}<div class="session-table">{rows}</div></section>'


def history_round(running=False):
    status = '<span class="history-done">已完成</span>' if running else '<span class="history-alert">1 个待确认</span>'
    return f'<section class="history-round">{icon("chevron")}<strong>第 1 轮 · 架构升级方案审查与构建</strong><span class="history-stats">2 个会话 · 34分57秒</span>{status}</section>'


def hub(running=False):
    footer = f'<footer class="board-footer"><span>{icon("refresh")}刚刚更新</span><span>当前轮 · 默认队列</span></footer>'
    return f'<div class="v2-app {"running-view" if running else ""}">{sidebar(running)}<main class="v2-detail">{toolbar()}<div class="hub-scroll">{summary(running)}{"" if running else attention()}{current_round(running)}{history_round(running)}{footer}</div></main></div>'


def flow_chip(text, state="neutral"):
    return f'<span class="flow-chip {state}">{text}</span>'


def flow_card(number, executor, task, state="done", tags=(), duration="", action="", node_id="", question="", nested=False):
    executor_key = {"Antigravity": "agy", "Claude": "claude", "Codex": "codex"}[executor]
    mark = "✓" if state == "done" else "○" if state == "future" else ""
    classes = f'flow-card executor-{executor_key} state-{state}'
    chips = ''.join(flow_chip(text, kind) for text, kind in tags)
    time = f'<span class="flow-time {"green" if state == "running" else ""}">{duration}</span>' if duration else ""
    if state == "future":
        bottom = f'<p class="node-action">{action}</p>'
    elif state == "queued":
        bottom = f'<div class="queue-actions">{btn("切 worktree 并行", "worktree", "branch")}<button class="queue-cancel">取消</button></div>'
    else:
        bottom = f'<div class="flow-card-bottom"><p class="node-action">{action}</p><div class="flow-card-actions"><button>查看</button><button>+ 分屏</button></div></div>'
    nested_html = '<button class="nested-toggle" aria-expanded="true" aria-controls="b2-children">↳ 派发 2 · 1 运行 <span>⌄</span></button>' if nested else ""
    attrs = f' id="{node_id}"' if node_id else ""
    attrs += f' data-question="{question}" tabindex="0"' if question else ""
    return f'''<article class="{classes}"{attrs}><div class="flow-card-title"><span class="node-status">{mark}</span><span class="node-number">{number}</span><span class="node-provider">{executor}</span><span class="node-title">{task}</span><button class="flow-more" aria-label="更多操作">⋯</button></div><div class="flow-card-meta">{chips}{time}</div>{bottom}{nested_html}</article>'''


def stage_card(stage, executor, task, **kwargs):
    return f'<div class="flow-stage">{flow_card(stage, executor, task, **kwargs)}</div>'


def nested_children():
    return '''<div class="nested-children" id="b2-children"><div class="mini-session"><span class="mini-provider pi">pi</span><span>样式回归检查</span><span class="mini-state green">● 运行中</span></div><div class="mini-session"><span class="mini-provider opencode">OpenCode</span><span>快照对比</span><span class="mini-state muted">✓ 已完成</span></div></div>'''


def execution_group(running=False, historical=False):
    if historical:
        cards = [
            flow_card("B1", "Codex", "架构升级与中控分屏", tags=[("worktree", "neutral"), ("自动权限", "neutral"), ("已完成", "done")], duration="25分45秒", action="构建完成 · 测试报告已整理", node_id="history-b1"),
            flow_card("B2", "Claude", "验收记录整理", tags=[("分析", "neutral"), ("待主会话确认", "master")], action="执行已结束 · 等待主控代答", node_id="history-b2"),
        ]
        counts = '<span>执行已结束</span>'
    elif running:
        cards = [
            flow_card("B1", "Codex", "工作区锁内核", state="running", tags=[("worktree", "neutral"), ("自动权限", "neutral")], duration="2分18秒 · 进行中", action='已修改 <code>runner.mjs</code>、<code>store.mjs</code>', node_id="current-b1"),
            flow_card("B2", "Codex", "中控与分屏 UI", state="running", tags=[("worktree", "neutral"), ("自动权限", "neutral")], duration="1分52秒 · 进行中", action='正在编辑 <code>monitor/app.js</code>', node_id="current-b2", nested=True) + nested_children(),
            flow_card("B3", "Claude", "权限回归审查", state="running", tags=[("分析", "neutral")], duration="45秒 · 进行中", action='正在检索 <code>agent_review</code> 调用点', node_id="current-b3"),
            flow_card("B4", "Codex", "单测与文档", state="queued", tags=[('排队中 · <a class="wait-dependency" href="#current-b1">等 B1</a>', "queued"), ("自动权限", "neutral")], node_id="current-b4"),
        ]
        counts = '<span class="green">3 运行</span><span>·</span><span class="amber">1 排队</span>'
    else:
        cards = [
            flow_card("B1", "Codex", "工作区锁内核", tags=[("worktree", "neutral"), ("自动权限", "neutral"), ("已完成", "done")], duration="9分02秒", action='已修改 <code>runner.mjs</code>、<code>store.mjs</code>', node_id="current-b1"),
            flow_card("B2", "Codex", "中控与分屏 UI", state="waiting", tags=[("worktree", "neutral"), ("自动权限", "neutral"), ("待你确认", "waiting"), ("高风险", "waiting")], action="等待你确认后继续", node_id="current-b2", question="attention-b2"),
            flow_card("B3", "Claude", "权限回归审查", tags=[("分析", "neutral"), ("已完成", "done")], duration="3分40秒", action="权限回归审查已完成", node_id="current-b3"),
        ]
        counts = '<span class="red">1 待你确认</span>'
    tasks = ''.join(f'<div class="execution-task">{card}</div>' for card in cards)
    return f'<section class="flow-group"><header class="flow-group-heading"><h3><span>③</span> 并行执行与队列</h3><div class="flow-group-counts">{counts}</div></header><div class="flow-tasks">{tasks}</div></section>'


def current_flow(running=False):
    plan = stage_card("①", "Antigravity", "方案设计", tags=[("主控", "neutral"), ("已完成", "done")], action="输出 v2.2 架构方案与接口清单")
    review = stage_card("②", "Claude", "方案审核", tags=[("烧脑", "neutral"), ("自动权限", "neutral"), ("已完成", "done")], duration="2分14秒", action="校对 6 处核心文件，提出锁顺序修正")
    accept = stage_card("④", "Antigravity", "验收与整合审查", state="future", tags=[("待开始", "neutral")], action="等待执行完成 · 主控")
    counts = "4 个任务" if running else "3 个任务"
    subtitle = '已进行 2分18秒 · 2.1M tokens' if running else '执行组 · 2 已完成 · 1 待确认'
    return f'<section class="flow-round"><div class="round-topline"><h2 class="section-title">第 2 轮<span>· 执行阶段</span></h2><span class="round-total">{counts} · {subtitle}</span></div><div class="flow-diagram" data-flow="current">{plan}{review}{execution_group(running)}{accept}<svg class="flow-lines" aria-hidden="true"></svg></div></section>'


def flow_summary(mode="attention"):
    if mode == "attention":
        stats = '<span class="status-pill wait"><i class="status-dot waiting_high"></i>待你确认 3</span><span class="status-pill done">完成 4</span>'
    elif mode == "history":
        stats = '<span class="status-pill running"><i class="status-dot running"></i>运行 1</span><span class="status-pill dispatch">派发 2/16</span>'
    else:
        stats = '<span class="status-pill running"><i class="status-dot running"></i>运行 3</span><span class="status-pill queue">排队 1</span><span class="status-pill dispatch">派发 5/16</span>'
    return f'''<section class="hub-summary"><div class="summary-heading"><span class="status-dot {"waiting_high" if mode == "attention" else "running"}"></span><h1>Clef 架构升级与中控分屏</h1></div><div class="summary-meta"><span class="provider-text">Antigravity 主控</span><span>·</span><span>默认队列</span><span>·</span><code>master: d27be695</code></div><div class="summary-bottom"><div class="summary-stats">{stats}<span class="stat-separator"></span><span>{"5.0M" if mode == "attention" else "2.1M"} tokens</span><span>缓存 96%</span></div><div class="summary-actions">{btn("查看 diff", "", "diff")}{btn("分屏查看当前轮 (1)" if mode == "history" else "分屏查看当前轮 (4)" if mode == "running" else "分屏查看当前轮 (3)", "primary", "split")}<button class="v2-more" aria-label="更多操作">⋯</button></div></div></section>'''


def flow_attention():
    main = attention().split('<article class="attention-card">', 1)[1].rsplit('</article>', 1)[0]
    main = f'<article class="attention-card" id="attention-master">{main}</article>'
    def additional(node_id, source, executor, title, question, high=False):
        risk = '<span class="risk">高风险</span>' if high else ""
        return f'<article class="attention-card attention-compact {"" if high else "normal-risk"}" id="{node_id}"><div class="attention-compact-copy"><div class="attention-source"><span>{source}</span>{provider(executor, executor.lower())}<strong>{title}</strong>{risk}</div><p>{question}</p></div><div class="attention-actions">{btn("标为已处理", "quiet")}{btn("进入会话回答", "primary")}</div></article>'
    current = additional("attention-b2", "第 2 轮 · B2", "Codex", "中控与分屏 UI", "是否继续应用中控与分屏 UI 的本轮变更？", True)
    historical = additional("attention-history", "第 1 轮 · 审核", "Claude", "v2.4 架构升级方案审查", "是否采纳本轮架构升级方案审查结论？")
    return f'<section class="attention-section"><div class="attention-title">{icon("warning")}<h2 class="section-title">需要你处理</h2><span class="attention-count">3</span><span class="attention-scope">汇总所有轮次</span></div><div class="attention-items">{main}{current}{historical}</div></section>'


def flow_history(expanded=False, attention_state=False):
    if not expanded:
        status = '<span class="history-alert">1 个待你确认</span>' if attention_state else '<span class="history-done">已完成</span>'
        return f'<section class="history-round">{icon("chevron")}<strong>第 1 轮 · 架构升级方案审查与构建</strong><span class="history-stats">2 个会话 · 34分57秒</span>{status}</section>'
    review = stage_card("②", "Claude", "方案审核", tags=[("烧脑", "neutral"), ("已完成", "done")], duration="9分12秒", action="v2.4 架构升级方案审查完成")
    complete = '<div class="flow-stage flow-complete"><span class="completion-check">✓</span><strong>完成</strong><span>本轮执行已结束</span></div>'
    return f'<section class="expanded-history"><header class="expanded-history-title">{icon("down")}<h2>第 1 轮 · 架构升级方案审查与构建</h2><span>3 个会话 · 执行已结束</span><span class="history-zoom">缩放 85%</span></header><div class="history-graph-scale"><div class="flow-diagram history-flow" data-flow="history">{review}{execution_group(historical=True)}{complete}<svg class="flow-lines" aria-hidden="true"></svg></div></div></section>'


def single_session_flow():
    work = stage_card("B1", "Codex", "工作区锁内核", state="running", tags=[("worktree", "neutral"), ("自动权限", "neutral")], duration="2分18秒 · 进行中", action='已修改 <code>runner.mjs</code>、<code>store.mjs</code>')
    accept = stage_card("④", "Antigravity", "验收与整合审查", state="future", tags=[("待开始", "neutral")], action="等待执行完成 · 主控")
    return f'<section class="flow-round single-session-round"><div class="round-topline"><h2 class="section-title">第 2 轮<span>· 执行阶段</span></h2><span class="round-total">1 个会话 · 已进行 2分18秒</span></div><div class="flow-diagram single-flow" data-flow="single">{work}{accept}<svg class="flow-lines" aria-hidden="true"></svg></div></section>'


def flow_hub(mode="attention"):
    running = mode != "attention"
    counts = (1, 0) if mode == "history" else (3, 1) if running else None
    side = sidebar(running=running, live_counts=counts, attention_count=3)
    body = single_session_flow() + flow_history(expanded=True) if mode == "history" else ("" if running else flow_attention()) + current_flow(running) + flow_history(attention_state=not running)
    footer = f'<footer class="board-footer"><span>{icon("refresh")}刚刚更新</span><span>工作区 · Clef</span></footer>'
    return f'<div class="v2-app v3-hub mode-{mode}">{side}<main class="v2-detail v3-main">{toolbar()}<div class="hub-scroll">{flow_summary(mode)}{body}{footer}</div></main></div><script src="flow.js"></script>'


def split_empty():
    visual = '<svg class="empty-visual" viewBox="0 0 98 77" fill="none" aria-hidden="true"><rect x="4" y="8" width="90" height="62" rx="8" fill="#f6f8fc" stroke="#dce4f0"/><path d="M4 22h90M49 22v48" stroke="#dce4f0"/><circle cx="13" cy="15" r="2" fill="#ccd6e6"/><circle cx="20" cy="15" r="2" fill="#ccd6e6"/><path d="m16 38 5 5-5 5M27 49h9m26-11 5 5-5 5M73 49h9" stroke="#95aad0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    return f'''<div class="v2-app">{sidebar()}<main class="v2-detail">{toolbar("split")}<section class="split-context"><h1>Clef 架构升级与中控分屏</h1><p>第 2 轮 · 执行阶段 · Antigravity 主控</p></section><section class="split-empty">{visual}<h2>当前轮有 2 个会话可以分屏查看</h2><p>并排查看会话进展与输出，按需打开窗格。</p><div class="empty-actions">{btn("一键分屏 (2)", "primary", "split")}{btn("手动选择会话")}</div></section><footer class="split-bottom"><span>分屏工作区</span><span>当前轮会话 · Claude / Codex</span></footer></main></div>'''


def comparison():
    return f'''<main class="comparison-page"><header class="comparison-header"><div class="comparison-brand"><img src="{LOGO}" alt="Clef"/><span>Clef · 界面设计评审</span></div><h1>侧栏主会话，收紧为两行</h1><p>相同宽度、相同会话数据 · 侧栏宽度 260 px · 2× 导出</p></header><section class="comparison-stage"><div class="comparison-column"><div class="comparison-label"><h2>现状</h2><span>三行 · 信息分散</span></div><div class="sidebar-frame">{sidebar(legacy=True)}</div><p class="comparison-note"><strong>状态和问题混在一起</strong><br/>零值统计占据一行，用量被挤到第三行。<br/>主会话卡片约 100 px 高。</p></div><div class="comparison-column"><div class="comparison-label"><h2>新版</h2><span class="new-tag">两行紧凑版</span></div><div class="sidebar-frame">{sidebar()}</div><p class="comparison-note"><strong>标题、状态与用量，分成两行</strong><br/>零值隐藏，执行端改为无底色短标签。<br/>主会话卡片约 59 px 高。</p></div></section><p class="comparison-caption">待确认问题在悬停时展示完整文本；右侧中控版面提供直接处理入口。</p></main>'''


def select_control(label, values):
    return f'<div class="select-wrap"><select aria-label="{label}">{"".join(f"<option>{v}</option>" for v in values)}</select>{icon("down")}</div>'


def switch(on=False):
    return f'<div class="switch-control {"on" if on else ""}"><span>{"已开启" if on else "已关闭"}</span><span class="switch-track" role="switch" aria-checked="{str(on).lower()}"></span></div>'


def setting_row(label, description, control):
    return f'<div class="setting-row"><div class="setting-copy"><div class="setting-label">{label}</div><p>{description}</p></div>{control}</div>'


def settings():
    nav = f'''<nav class="v2-settings-nav"><div class="snav-group"><div class="snav-title">内置 CLI</div><button class="snav-item"><span class="snav-left">{icon("terminal")}Codex</span><span class="snav-badge is-default">默认</span></button><button class="snav-item"><span class="snav-left">{icon("terminal")}Claude Code</span></button><button class="snav-item"><span class="snav-left">{icon("terminal")}Antigravity</span></button></div><div class="snav-group"><div class="snav-title">自定义 API 服务商</div><button class="snav-add-btn">+ 新增 API Key 服务商</button></div><div class="snav-divider"></div><div class="snav-group"><div class="snav-title">平台与治理</div><button class="snav-item active"><span class="snav-left">{icon("settings")}常规</span></button><button class="snav-item"><span class="snav-left">{icon("link")}多端 MCP 接入</span><span class="snav-meta">3/3</span></button><button class="snav-item"><span class="snav-left">{icon("download")}版本更新</span><span class="muted small">v1.0.1</span></button></div></nav>'''
    defaults = setting_row("默认主服务商", "新建主会话时默认使用的服务商。", select_control("默认主服务商", ["Codex", "Claude Code", "Antigravity"])) + setting_row("同工作区并发冲突默认策略", "多个会话使用同一工作区时的默认处理方式。", select_control("同工作区并发冲突默认策略", ["默认排队", "独立 worktree"]))
    experiments = "".join(setting_row(label, "启用后可在执行端列表中选择。", switch()) for label in ["OpenCode", "pi", 'dsh <span class="setting-tag">开发者预览</span>'])
    nested = setting_row("允许子会话继续派发", "子会话可以继续拆分任务，共享本次协作的会话额度。", switch(True)) + setting_row("每次协作最多会话数", "同一派发树内共享的会话额度。", '<div class="number-control"><input aria-label="每次协作最多会话数" value="16" readonly/><span>个会话</span></div>') + setting_row("最大派发深度", "从主会话开始，允许向下派发的层级。", '<div class="number-control"><input aria-label="最大派发深度" value="3" readonly/><span>层</span></div>')
    return f'''<div class="settings-page"><header class="v2-settings-top"><div class="v2-settings-brand"><img src="{LOGO}" alt="Clef"/><strong>Clef · 设置管理</strong></div>{btn("返回会话")}</header><div class="v2-settings-shell">{nav}<main class="v2-settings-main"><div class="general-content"><header class="general-heading"><h1>常规</h1><p>设置默认服务商、工作区协作方式与派发额度。</p></header><section class="settings-group"><h2>默认行为</h2>{defaults}</section><section class="settings-group"><h2>实验性执行端</h2>{experiments}</section><section class="settings-group"><h2>嵌套派发</h2>{nested}</section></div><footer class="settings-footer-v2"><div class="persistence-note">{icon("lock")}<span>配置以 <code>0600</code> 权限本地持久化至 <code>~/.clef/state/settings.json</code></span></div><div class="summary-actions">{btn("重置更改")}{btn("保存配置", "primary")}</div></footer></main></div></div>'''


PAGES = [
    ("01-hub-attention", "中控流程 · 需要你处理", flow_hub()),
    ("02-hub-running", "中控流程 · 运行与队列", flow_hub("running")),
    ("03b-hub-history-expanded", "中控流程 · 历史轮展开", flow_hub("history")),
    ("03c-hub-narrow", "中控流程 · 窄屏", flow_hub("running")),
    ("03-split-empty", "分屏 · 空状态", split_empty()),
    ("04-sidebar-compact", "侧栏 · 前后对比", comparison()),
    ("05-settings-general", "设置 · 常规", settings()),
]

for name, title, body in PAGES:
    html = f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="color-scheme" content="light"/><title>Clef · {title}</title><link rel="icon" href="{LOGO}"/><link rel="stylesheet" href="design.css"/></head><body>{body}</body></html>
'''
    target = ROOT / f"{name}.html"
    if not target.exists() or target.read_text(encoding="utf-8") != html:
        target.write_text(html, encoding="utf-8")
        print(f"generated {name}.html")
