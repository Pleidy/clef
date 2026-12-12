// Shared by the task list, workspace and new task pages (loaded in that order).
const ClefTasks = (() => {
  const M = window.ClefMobile;
  const { esc, icon, providerLabel, providerIcon, fmtDuration } = M;
  const query = { scope: "all", provider: "all", source: "bridge", status: "any", workspace: "1" };
  const sessions = () => M.api("/sessions?" + new URLSearchParams(query));
  const labels = { running: "进行中", attention: "需要你处理", done: "已完成", archived: "已归档" };
  const permissions = { ask: "请求批准", "auto-review": "帮我批准", "full-access": "完全访问权限" };
  const effortName = value => value ? value[0].toUpperCase() + value.slice(1) : "跟随模型";
  const sessionLink = id => "#/session/" + encodeURIComponent(id);
  const nav = (title, extra = "") => `<header class="mh-nav"><button data-back aria-label="返回任务">${icon("back")}</button><h1>${title}</h1>${extra}</header>`;
  const mark = status => `<span class="mh-mark ${status}">${status === "done" ? icon("check") : status === "archived" ? icon("archive") : "<i></i>"}</span>`;
  const badge = status => `<span class="mh-badge ${status}">${mark(status)}${labels[status]}</span>`;
  const section = (title, extra = "") => `<header class="mh-title"><h2>${title}</h2>${extra}</header>`;
  const provider = s => s.customProviderName || s.providerLabel || providerLabel(s.provider);
  const project = s => s.projectLabel || s.project || "无项目";
  const clean = title => String(title || "").replace(/^cc\d{4}\s*[｜|]\s*[^｜|]*[｜|]\s*/i, "").replace(/\s*（\d+）\s*$/, "");
  const child = s => s.sessionRole !== "master" && s.masterSessionId && s.masterSessionId !== s.sessionId;
  const busy = s => ["queued", "running", "starting", "interrupting"].includes(s.status) || s.status === "waiting_input" && s.questionInfo?.nativeInteraction;
  const liveOrder = { waiting_input: 1, running: 2, starting: 3, interrupting: 3 };
  const live = s => !s.archived && !s.external && Object.hasOwn(liveOrder, s.status);
  const since = s => s.turnStartedAtMs || s.createdAtMs;
  const approval = s => s.pendingApprovals?.[0];
  function kind(s) {
    if (approval(s)) return approval(s).interaction ? "询问" : "批准";
    if (s.status === "waiting_input" && s.questionInfo?.riskLevel !== "normal") return "询问";
    if (s.status === "failed") return "失败";
    if (!busy(s) && s.isolation?.worktree && !s.isolation.cleanedAtMs) return "待合并";
    return "";
  }
  const status = s => s.archived ? "archived" : kind(s) ? "attention" : live(s) || s.status === "queued" ? "running" : "done";
  const priority = s => status(s) === "attention" ? 0 : liveOrder[s.status] || 4;
  const compareLive = (a, b) => priority(a) - priority(b) || since(a) - since(b);
  function question(s) {
    const a = approval(s);
    if (a) return a.interaction?.questions?.[0]?.question || a.interaction?.message || a.displayCommand || a.input?.command || a.reason || a.tool;
    const q = s.questionInfo?.question;
    if (typeof q === "object") return q?.question;
    const raw = String(q || "").replace(/^[\s\S]*?<agent_bridge_question[^>]*>([\s\S]*?)<\/agent_bridge_question>[\s\S]*$/i, "$1").replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
    if (raw.startsWith("{")) {
      try { return JSON.parse(raw).question; } catch {}
    }
    return raw;
  }
  function step(s) {
    const current = s.currentStep;
    return s.error || current?.label || current?.text || current?.title || current?.lastActionLabel ||
      question(s) || s.lastPreview || ({ starting: "正在启动", queued: "排队中", waiting_input: "等待回答", interrupting: "正在停止" })[s.status] || labels[status(s)];
  }
  function timer(start, end, duration) {
    const ticking = start && !end && duration == null;
    const ms = duration ?? (start ? (end || Date.now()) - start : null);
    return `<time class="mh-time"${ticking ? ` data-since="${Number(start)}"` : ""}>${ms == null ? "—" : fmtDuration(Math.max(ms, 0))}</time>`;
  }
  function tick(el) {
    const id = setInterval(() => {
      for (const node of el.querySelectorAll("[data-since]")) node.textContent = fmtDuration(Math.max(0, Date.now() - node.dataset.since));
    }, 1000);
    return () => clearInterval(id);
  }
  // A reused worker may appear in several run records. Only its current run owns live state.
  function tasks(snapshot) {
    const rows = snapshot.sessions.filter(s => !s.readonlyNative && s.source !== "native");
    const byId = new Map(rows.map(s => [s.sessionId, s]));
    const groups = [], grouped = new Set(), legacy = new Map();
    for (const run of snapshot.runs || []) {
      const master = byId.get(run.masterSessionId);
      const members = run.sessionIds.map(id => byId.get(id)).filter(s => s && child(s) && s.masterSessionId === run.masterSessionId);
      if (!members.length && !(master && run.status === "archived")) continue;
      for (const s of members) grouped.add(s.sessionId);
      // Older masters without a run ID join the newest open run, just once.
      const ownsMaster = master && (master.runId ? master.runId === run.runId :
        !grouped.has(master.sessionId) && ["attention", "running"].includes(run.status));
      if (master?.external || ownsMaster) grouped.add(master.sessionId);
      groups.push({ id: run.runId, run, master, members, ownsMaster });
    }
    for (const s of rows) {
      if (!child(s) || grouped.has(s.sessionId)) continue;
      const id = s.masterSessionId;
      if (!legacy.has(id)) legacy.set(id, { id: byId.has(id) ? id : s.sessionId, master: byId.get(id), members: [] });
      legacy.get(id).members.push(s);
      grouped.add(id);
    }
    groups.push(...legacy.values());
    for (const s of rows) {
      if (!child(s) && !grouped.has(s.sessionId)) groups.push({ id: s.sessionId, master: s, members: [] });
    }
    for (const g of groups) {
      const { run, master, members } = g;
      g.all = master ? [master, ...members] : members;
      g.current = g.all.filter(s => !s.external && (!run || (s === master ? g.ownsMaster : !s.runId || s.runId === run.runId))).sort(compareLive);
      const first = g.current[0] || members[0] || master;
      const states = g.current.map(status);
      g.status = run?.status || (master?.archived || states.every(v => v === "archived") ? "archived"
        : states.includes("attention") ? "attention" : states.includes("running") ? "running" : "done");
      if (g.status === "running" && g.current.some(s => s.pendingApprovals?.length || s === master && status(s) === "attention")) g.status = "attention";
      g.primary = first;
      g.title = clean(run?.title || master?.title || first.runTitle || first.masterTitle || first.title);
      g.project = project(master || first);
      g.projectKey = (master || first).projectKey || g.project;
      g.updated = Math.max(run?.updatedAtMs || 0, ...g.current.map(s => s.updatedAtMs || 0));
      g.start = run?.createdAtMs || since(master || first);
      g.end = run ? run.completedAtMs : !g.current.some(live) && g.status !== "running" && (first.completedAtMs || g.updated);
      g.kind = g.status === "attention" ? kind(first) : "";
      g.description = ["done", "archived"].includes(g.status) ? run?.summary || first.lastPreview || step(first) : step(first);
    }
    return groups.sort((a, b) => b.updated - a.updated);
  }

  function globalLiveGroups(snapshot) {
    const rows = [...snapshot.sessions, ...(snapshot.otherBridgeSessions || [])].filter(s => !s.readonlyNative && s.source !== "native" && live(s)).sort(compareLive);
    const records = new Map((snapshot.runs || []).map(run => [run.runId, run]));
    const groups = new Map(), firstTask = new Map();
    function add(s, key, masterId) {
      const record = records.get(s.runId);
      if (!groups.has(key)) {
        const master = snapshot.sessions.find(row => row.sessionId === masterId);
        groups.set(key, { title: clean(record?.title || s.runTitle || master?.title || s.masterTitle || s.title),
          project: project(master || s), attention: record?.status === "attention", sessions: [] });
      }
      const group = groups.get(key);
      group.sessions.push(s);
      group.attention ||= status(s) === "attention";
    }
    for (const s of rows.filter(child)) {
      const key = JSON.stringify([s.masterSessionId, s.runId || ""]);
      add(s, key, s.masterSessionId);
      if (!firstTask.has(s.masterSessionId)) firstTask.set(s.masterSessionId, key);
    }
    for (const s of rows.filter(s => !child(s))) {
      const master = s.sessionRole === "master" && s.masterSessionId === s.sessionId;
      const key = master ? (!s.runId && firstTask.get(s.sessionId)) || JSON.stringify([s.sessionId, s.runId || ""]) : s.runId || s.sessionId;
      add(s, key, s.sessionId);
    }
    for (const group of groups.values()) group.sessions.sort(compareLive);
    return [...groups.values()].sort((a, b) => b.attention - a.attention || compareLive(a.sessions[0], b.sessions[0]));
  }
  function liveCard(s) {
    const state = status(s);
    const waiting = kind(s);
    const output = question(s) || s.lastPreview || s.currentStep?.detail || "暂无输出";
    return `<button class="mh-live mh-card ${state}" data-go="${sessionLink(s.sessionId)}">
      <span>${providerIcon(s.provider)}<strong>${esc(provider(s))} · ${esc(child(s) ? s.roleLabel || clean(s.title) : "主会话")}</strong>${badge(state)}</span>
      <span><b>${esc(waiting === "询问" ? "等待回答" : waiting === "批准" ? approval(s).reason || "等待批准" : step(s))}</b>${timer(since(s))}</span>
      <span><span>${esc(String(output).trim().split("\n").at(-1))}</span>${icon("chevron")}</span></button>`;
  }
  function taskRow(g) {
    const { primary: s } = g;
    return `<button class="mh-row mh-${g.status}" data-go="#/task/${encodeURIComponent(g.id)}">
      ${mark(g.status)}<span class="mh-copy"><strong>${esc(g.title)}</strong><span><b>${esc(g.project)}</b> · ${esc(provider(s))}</span><span>${esc(g.description)}</span></span>
      <span class="mh-tail">${timer(g.start, g.end, !g.run && g.end ? s.lastDurationMs : null)}
      ${g.kind ? `<small class="${g.kind === "失败" ? "failed" : ""}">${g.kind}</small>` : ""}</span>${icon("chevron")}</button>`;
  }
  const group = (name, items, extra) => `<section>${section(name, extra)}<div class="mh-card">${items.map(taskRow).join("")}</div></section>`;
  function filterRow(key, name, entries, selected) {
    return `<fieldset><legend>${name}</legend><div class="${key !== "project" && entries.length === 4 ? "mh-grid" : ""}">
      ${[["", "全部"], ...entries].map(([value, text]) => `<button data-filter="${key}" data-value="${esc(value)}" aria-pressed="${value === selected}">${value && key === "status" ? mark(value) : ""}<span>${esc(text)}</span></button>`).join("")}</div></fieldset>`;
  }
  function page(name) {
    const history = name === "history", realtime = name === "live";
    let dispose;
    return {
      mount(el) {
        el.innerHTML = `<div class="mh-page">${realtime ? nav("实时会话", '<span class="mh-total"></span>') : history ? nav("任务历史") :
          `<header class="mh-head"><img src="/m/icons/icon-180.png" alt="Clef"><div><h1>任务</h1><p><i class="mh-online"></i><span>${esc(M.me.computerName)}</span></p></div>
          <button class="mh-btn mh-count" data-go="#/live"></button><button class="mh-btn mh-outline" data-go="#/device" aria-label="我的设备">${icon("gear")}</button></header>`}
          ${realtime ? "" : '<div class="mh-controls"></div>'}
          <main class="mh-main"><div class="mh-refresh" hidden></div><div class="mh-list">正在同步…</div></main>
          ${history || realtime ? "" : `<footer class="mh-dock"><button class="mh-btn" data-go="#/history">${icon("archive")}任务历史</button>
            ${M.me.device.readOnly ? "" : `<button class="mh-btn mh-primary" data-go="#/new">${icon("plus")}新任务</button>`}</footer>`}</div>`;
        const root = el.firstElementChild, controls = root.querySelector(".mh-controls"), main = root.querySelector("main");
        const list = root.querySelector(".mh-list"), refresh = root.querySelector(".mh-refresh");
        const collapsed = new Set();
        let data, providers = [], mode = "time", search = false, text = "", filters = false, lastSync = 0;
        const selection = { status: "", project: "", provider: "" };
        const filterCount = () => Object.values(selection).filter(Boolean).length;
        function toolbar() {
          if (!controls) return;
          controls.innerHTML = `${search ? `<div class="mh-search"><button aria-label="关闭搜索" data-action="close">${icon("search")}</button><input type="search" aria-label="搜索标题、项目、ID 或正文" placeholder="搜索任务" value="${esc(text)}"></div>` :
            `<div class="mh-tabs"><button data-mode="time" aria-pressed="${mode === "time"}">时间</button><button data-mode="project" aria-pressed="${mode === "project"}">项目</button></div>
            <button class="mh-btn mh-outline" data-action="search" aria-label="搜索会话">${icon("search")}</button>`}
            <button class="mh-btn mh-outline" data-action="filter" aria-expanded="${filters}" aria-label="筛选会话">${icon("filter")}${filterCount() ? `<b>${filterCount()}</b>` : ""}</button>`;
        }
        function connection() {
          for (const dot of root.querySelectorAll(".mh-online")) {
            dot.dataset.state = M.connection;
            dot.setAttribute("aria-label", M.connection === "connected" ? "已连接" : "未连接");
          }
        }
        function render() {
          if (!data) return;
          const groups = globalLiveGroups(data);
          const count = groups.reduce((n, g) => n + g.sessions.length, 0);
          if (realtime) {
            root.querySelector(".mh-total").textContent = count + " 个会话";
            list.innerHTML = `<div class="mh-scope"><span><i class="mh-online"></i>全部 Clef 会话</span>最近一行输出</div>` +
              (groups.map(g => `<section class="mh-cluster"><header>${icon("folder")}<span>${esc(g.project)}</span><h2>${esc(g.title)}</h2></header>${g.sessions.map(liveCard).join("")}</section>`).join("") || '<p class="mh-empty">暂无实时会话</p>');
            connection();
            return;
          }
          if (!history) {
            const entry = root.querySelector(".mh-count");
            entry.innerHTML = icon("activity") + "实时 · " + count;
            entry.classList.toggle("attention", groups.some(g => g.attention));
          }
          const items = tasks(data), projects = new Map(items.map(g => [g.projectKey, g.project]));
          let panel = "";
          if (filters) {
            const options = new Map(providers.map(p => [p.id, p.label]));
            for (const s of data.sessions) if (!options.has(s.provider)) options.set(s.provider, provider(s));
            panel = `<section class="mh-card mh-filters"><header><h2>筛选会话</h2><button data-action="reset">重置</button></header>
              ${filterRow("status", "状态", Object.entries(labels), selection.status)}
              ${filterRow("project", "项目", [...projects], selection.project)}
              ${filterRow("provider", "执行端", [...options], selection.provider)}</section>`;
          }
          const q = text.trim().toLowerCase();
          const result = items.filter(g => (selection.status ? g.status === selection.status : history ? ["done", "archived"].includes(g.status) : g.status !== "archived") &&
            (!selection.project || selection.project === g.projectKey) &&
            (!selection.provider || g.all.some(s => s.provider === selection.provider)) &&
            (!q || [g.id, g.title, g.description, g.project, ...g.all.flatMap(s => [s.title, s.masterTitle, s.sessionId, s.masterSessionId, s.lastPreview, s.model, provider(s), s.currentStep?.label, s.currentStep?.detail, question(s)])].join(" ").toLowerCase().includes(q)));
          const matching = search || filters || filterCount();
          const by = status => result.filter(g => g.status === status);
          const attention = by("attention"), running = by("running"), done = by("done"), archived = by("archived");
          let body = "";
          if (matching) body = result.length ? group("搜索结果", result, `<span>${result.length} 项任务</span>`) : "";
          else if (mode === "project") {
            const sets = new Map();
            for (const g of result) {
              if (!sets.has(g.projectKey)) sets.set(g.projectKey, []);
              sets.get(g.projectKey).push(g);
            }
            body = [...sets].map(([key, rows]) => `<section class="mh-card"><button class="mh-project" data-project="${esc(key)}" aria-expanded="${!collapsed.has(key)}">${icon("folder")}<strong>${esc(rows[0].project)}</strong>${rows.length} 项${icon("down")}</button>
              ${collapsed.has(key) ? "" : rows.map(taskRow).join("")}</section>`).join("");
          } else {
            if (!history && !attention.length && !running.length) body += `<section class="mh-card mh-clear"><span>${icon("check")}</span><h2>都处理好了</h2><p>待处理和进行中均为 0 项。</p></section>`;
            if (attention.length) body += group("需要你", attention, `<b>${attention.length}</b>`);
            if (running.length) body += group("进行中", running, '<span class="mh-duration">耗时</span>');
            const recent = history ? done : done.slice(0, 3);
            if (recent.length) body += group(history ? "已完成" : "最近完成", recent,
              recent.every(g => new Date(g.end || g.updated).toDateString() === new Date().toDateString()) ? "<span>今天</span>" : "");
            if (archived.length) body += group("已归档", archived, "");
          }
          list.innerHTML = panel + (body || '<p class="mh-empty">暂无匹配任务</p>');
        }
        root.addEventListener("click", event => {
          const b = event.target.closest("button");
          if (!b) return;
          const d = b.dataset;
          if ("back" in d) return M.back();
          if (b.closest(".banner")) return;
          if (d.go) return M.go(d.go);
          if (d.mode) mode = d.mode;
          if (d.project) collapsed.has(d.project) ? collapsed.delete(d.project) : collapsed.add(d.project);
          if (d.action === "search") search = true;
          if (d.action === "close") { search = false; text = ""; }
          if (d.action === "filter") filters = !filters;
          if (d.action === "reset") Object.assign(selection, { status: "", project: "", provider: "" });
          if (d.filter) selection[d.filter] = d.value;
          toolbar();
          render();
          if (d.action === "search") controls.querySelector("input").focus();
          if (!d.project) main.scrollTop = 0;
        });
        controls?.addEventListener("input", e => { text = e.target.value; render(); });
        let closed = false, loading = false, startY;
        function update(snapshot) {
          if (closed) return;
          lastSync = Date.now();
          if (snapshot.etag && data?.etag === snapshot.etag) return;
          data = snapshot;
          render();
        }
        async function sync() {
          loading = true;
          const previous = data;
          try {
            const snapshot = await sessions();
            if (data === previous) update(snapshot);
          } catch (error) {
            if (!closed) M.banner({ tone: "danger", text: error.message });
          } finally { loading = false; refresh.hidden = true; }
        }
        main.addEventListener("touchstart", e => {
          startY = !main.scrollTop && !loading ? e.touches[0].clientY : null;
        }, { passive: true });
        main.addEventListener("touchmove", e => {
          if (startY == null || main.scrollTop > 0) return;
          refresh.hidden = e.touches[0].clientY - startY < 60;
          refresh.textContent = "松开刷新";
        }, { passive: true });
        main.addEventListener("touchcancel", () => { startY = null; if (!loading) refresh.hidden = true; });
        main.addEventListener("touchend", () => {
          if (startY == null || refresh.hidden) return;
          startY = null;
          refresh.innerHTML = `<i></i>正在刷新<span>上次同步 ${new Date(lastSync).toLocaleTimeString("zh-CN", { hour12: false })}</span>`;
          void sync();
        });
        toolbar();
        connection();
        const stopClock = tick(root), off = M.onConnection(connection);
        void sync();
        if (!realtime) M.api("/providers").then(result => { providers = result.allProviders || result.providers; if (filters) render(); }).catch(() => {});
        const close = M.stream(query, (type, event) => { if (type === "list") update(event.snapshot); });
        dispose = () => { closed = true; close(); off(); stopClock(); };
      },
      unmount() { dispose(); }
    };
  }
  for (const name of ["home", "live", "history"]) M.registerPage(name, page(name));
  return { query, sessions, tasks, status, live, busy, child, kind, question, step, labels, provider, permissions, effortName,
    nav, sessionLink, mark, badge, section, timer, tick, liveCard };
})();
