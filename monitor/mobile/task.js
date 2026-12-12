(() => {
  const M = window.ClefMobile, T = ClefTasks;
  const { esc, icon, providerIcon, fmtClock } = M;
  const date = ms => `${new Date(ms).getMonth() + 1} 月 ${new Date(ms).getDate()} 日`;
  const plain = text => String(text || "").replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1").replace(/[*`#]/g, "").replace(/\s+/g, " ").trim();
  const returned = t => ["completed", "answered", "failed", "interrupted"].includes(t.status) ||
    t.status === "waiting_input" && t.completedAtMs && !t.questionInfo?.nativeInteraction;

  function stepsFor(task, details) {
    const steps = [];
    const members = [...task.members].sort((a, b) => a.createdAtMs - b.createdAtMs);
    for (const s of task.all) {
      if (s.external) continue;
      const detail = details.get(s.sessionId);
      const turns = (detail?.collaborationTurns || detail?.turns || []).filter(t => !t.queued && !t.supersededBy && t.status !== "removed");
      const owner = s === task.master ? "主会话" : "子会话 " + String.fromCharCode(65 + members.indexOf(s));
      const selected = turns.filter(t => {
        if (!task.run) return true;
        if (t.runId) return t.runId === task.id;
        if (s !== task.master) return !turns.some(item => item.runId) && s.runId === task.id;
        return (t.completedAtMs || Date.now()) >= task.start && (!task.run.completedAtMs || t.startedAtMs <= task.run.completedAtMs);
      });
      if (task.current.includes(s) && (!turns.length || s.activeTurnId && (T.live(s) || s.status === "queued") && !turns.some(t => t.turnId === s.activeTurnId))) {
        selected.push({ turnId: s.activeTurnId, status: s.status, startedAtMs: s.turnStartedAtMs || s.createdAtMs,
          completedAtMs: T.live(s) ? null : s.completedAtMs, summary: s.lastPreview });
      }
      for (const t of selected) {
        const active = Boolean(t.turnId && t.turnId === s.activeTurnId && !t.completedAtMs);
        const status = t.resolvedAtMs ? "answered" : active ? s.status : t.status;
        const prompt = (t.prompt || t.userMessage || "").replace(/\[(?:执行规范|行为约束)\][\s\S]*?(?:\n\s*\n|$)/g, "").trim().split(/[。\n]/)[0];
        const title = plain(t.taskTitle || t.label || t.roleLabel || s.roleLabel || prompt || t.currentStep?.label || s.title);
        const result = plain(t.finalMessage || t.summary || (active && (s.error || s.lastPreview)) || "");
        steps.push({ ...t, s, status, owner, title, result, provider: t.provider || s.provider,
          questionInfo: active ? s.questionInfo || t.questionInfo : t.questionInfo, pendingApprovals: active ? s.pendingApprovals : [] });
      }
    }
    return steps.sort((a, b) => a.startedAtMs - b.startedAtMs);
  }

  const stateOf = t => t.status === "waiting_input" || t.pendingApprovals.length ? "attention" : t.status === "pending" ? "running" : T.status(t);
  const stepLabel = t => ({ failed: "失败", answered: "已处理", interrupted: "已停止", starting: "正在启动", interrupting: "正在停止",
    queued: "排队中", pending: "等待投递", waiting_input: t.questionInfo?.riskLevel === "normal" ? "待主会话确认" : "等待回答" })[t.status] ||
    (T.kind(t) === "批准" ? "等待批准" : T.labels[stateOf(t)]);
  const node = t => `<span class="mh-node ${stateOf(t)}">${T.mark(stateOf(t))}</span>`;
  function timeline(task, steps) {
    return `<section>${T.section("步骤时间线", `<span>${task.members.length} 个子会话</span>`)}
      <ol class="mh-steps">${steps.map(t => `<li>${node(t)}
        <button class="mh-card" data-go="${T.sessionLink(t.s.sessionId)}">
          <span><strong>${esc(t.title)}</strong><small>${providerIcon(t.provider)}${esc(M.providerLabel(t.provider))} · ${t.owner}</small></span>
          <span><b class="${stateOf(t)}">${stepLabel(t)}</b><small>${t.startedAtMs ? fmtClock(t.startedAtMs) : "—"} · ${T.timer(t.startedAtMs, t.completedAtMs, t.durationMs)}</small></span>
          ${icon("chevron")}</button></li>`).join("")}</ol></section>`;
  }

  function trees(task, steps) {
    const unique = new Map();
    for (const s of task.current) {
      if (s.isolation?.worktree && !T.busy(s)) unique.set(s.isolation.worktree, s);
    }
    return [false, true].map(cleaned => {
      const group = [...unique.values()].filter(s => Boolean(s.isolation.cleanedAtMs) === cleaned);
      if (!group.length) return "";
      return `<section><h3>${cleaned ? "已处理工作树" : "待合并工作树 · " + group.length}</h3>${group.map(s => {
        const tree = s.isolation, base = tree.baseBranch || "原分支";
        const title = steps.findLast(t => t.s === s)?.title || s.roleLabel || s.title;
        const info = cleaned ? tree.mergedAtMs ? "已合并到 " + base : "已放弃" : title + " · 目标分支 " + base;
        return `<div class="mh-tree"><span>${icon("branch")}</span><div><code>${esc(tree.branch || tree.worktree)}</code><p>${esc(info)}</p></div></div>
          ${cleaned || M.me.device.readOnly ? "" : `<div class="mh-tree-actions"><button class="mh-btn mh-outline" data-op="discard" data-id="${esc(s.sessionId)}">放弃</button>
            <button class="mh-btn mh-soft" data-op="merge" data-id="${esc(s.sessionId)}">合并</button></div>`}`;
      }).join("")}</section>`;
    }).join("");
  }
  function wrap(task, steps, results, summary) {
    const done = task.status === "done", run = task.run;
    const resolved = steps.filter(t => t.resolvedAtMs);
    const method = { master: "主会话标记完成", delivered: "结果已送达主会话", user: "手动标记完成" }[run?.completedBy];
    const action = run && !M.me.device.readOnly ? done ? '<button class="mh-btn mh-outline" data-op="reopen">重新打开</button>' :
      `<button class="mh-btn mh-primary" data-op="complete">${icon("check")}标记完成</button>` : "";
    return `<section class="mh-card mh-wrap">
      <header><h2>任务收尾</h2><small>${results.filter(returned).length} 步已返回</small>${T.badge(task.status)}</header>
      ${done ? `<section><h3>任务摘要</h3><p>${esc(summary)}</p></section>` : ""}
      ${results.length ? `<section><h3>步骤结果</h3>${results.map(t => `<button class="mh-result" data-go="${T.sessionLink(t.s.sessionId)}">${node(t)}<span>
        <strong>${esc(t.title)}</strong><span>${esc(t.result.match(/^.*?(?:[。！？]|[.!?](?=\s|$)|$)/)[0] || stepLabel(t))}</span></span></button>`).join("")}</section>` : ""}
      ${trees(task, steps)}
      ${resolved.length ? `<section><h3>已结案问题</h3>${resolved.map(t => `<p>${esc(T.question(t) || t.title)}</p>`).join("")}</section>` : ""}
      ${action || done ? `<footer>${done ? `<small>${task.end ? fmtClock(task.end) + " 完成" : ""}${method ? "<br>" + method : ""}</small>` : ""}${action}</footer>` : ""}
    </section>`;
  }

  function board(task, details, tab) {
    const archived = task.status === "archived", done = task.status === "done";
    const s = task.master && !task.master.external ? task.master : task.primary;
    const archiveTime = task.all.find(item => item.archived)?.recordUpdatedAtMs;
    const info = archived ? [T.provider(s), archiveTime && date(archiveTime) + "归档"] : [T.provider(s), s.model, s.effort && T.effortName(s.effort)];
    const head = `<header class="mh-card mh-detail">
      <div>${icon("folder")}<span>${esc(task.project)}</span>${T.badge(task.status)}</div><h2>${esc(task.title)}</h2>
      <p>${providerIcon(s.provider)}${esc(info.filter(Boolean).join(" · "))}</p>
      <div>${!archived && T.permissions[s.permissionMode] ? `<span>${icon("shield")}${T.permissions[s.permissionMode]}</span>` : ""}
        <span>${icon("clock")}${done || archived ? "耗时" : "已运行"} ${T.timer(task.start, task.end)}</span></div></header>`;
    if (tab === "live") return head + (task.current.filter(T.live).map(T.liveCard).join("") || '<p class="mh-empty">暂无实时会话</p>');
    const steps = stepsFor(task, details);
    const results = task.members.length ? steps.filter(t => t.s !== task.master) : steps;
    const summary = plain(task.run?.summary) || results.map(t => t.result).filter(Boolean).join(" ") || task.primary.lastPreview || "暂无结果摘要";
    if (archived) return head + `<section class="mh-card mh-archive"><h2>任务摘要</h2><p>${esc(summary)}</p>
      ${task.end ? `<div>完成于<time>${date(task.end)} ${fmtClock(task.end)}</time></div>` : ""}</section>` + timeline(task, steps);
    const waiting = task.current.filter(row => row.status === "waiting_input" || row.pendingApprovals?.length).map(row =>
      `<aside class="mh-wait"><div><b>${icon("question")}${T.kind(row) === "批准" ? "等待批准" : row.questionInfo?.riskLevel === "normal" ? "待主会话确认" : "等待回答"}</b>
        <p>${esc(T.question(row) || T.step(row))}</p></div><button class="mh-btn" data-go="${T.sessionLink(row.sessionId)}">查看会话</button></aside>`).join("");
    const ready = done || (results.length && results.every(returned));
    return head + waiting + (ready ? wrap(task, steps, results, summary) : "") + timeline(task, steps) +
      (!ready && task.members.length ? `<p class="mh-hint">${icon("layers")}子会话返回后可查看收尾结果</p>` : "");
  }

  async function worktree(sessionId, operation) {
    const merge = operation === "merge";
    const path = "/session/" + operation + "-worktree";
    const check = await M.api(path, { method: "POST", body: { sessionId } });
    if (!check.needsConfirm) return check;
    const s = check.summary;
    const prompt = [merge ? `确认合并 ${s.branch} 回 ${s.baseBranch}？` : `确认放弃 ${s.branch || "此工作树"}？`,
      `${s.commitCount ?? s.unmergedCommits?.length ?? 0} 个未合并提交，${s.changedFiles?.length || 0} 项未提交改动。`,
      s.shortstat, ...[s.files, s.unmergedCommits, s.changedFiles].flatMap(items => items?.slice(0, 12) || []),
      merge ? "工作树改动将先自动提交，合并成功后删除工作树和分支。" : "未提交变更将丢失，以上未合并提交及分支将被删除。"].filter(Boolean).join("\n");
    if (!window.confirm(prompt)) return;
    return M.api(path, { method: "POST", body: { sessionId, [merge ? "confirm" : "force"]: true } });
  }

  let dispose;
  M.registerPage("task", {
    mount(el, params) {
      el.innerHTML = `<div class="mh-page">${T.nav("任务详情")}<div class="mh-views"><div class="mh-tabs">
        <button data-tab="master" disabled>主会话</button><button data-tab="hub">中控版面</button><button data-tab="live">实时会话</button></div></div>
        <main class="mh-main mh-board">正在同步…</main></div>`;
      const root = el.firstElementChild, main = root.querySelector("main"), details = new Map();
      let tab = params.view === "live" ? "live" : "hub", task, stream, ids, closed = false, submitting = false;
      function render() {
        if (!task) { root.querySelector('[data-tab="master"]').disabled = true; main.textContent = "未找到任务"; return; }
        root.querySelector("h1").textContent = task.status === "archived" ? "任务历史" : "任务详情";
        for (const button of root.querySelectorAll("[data-tab]")) button.setAttribute("aria-pressed", String(button.dataset.tab === tab));
        root.querySelector('[data-tab="master"]').disabled = !task.master || task.master.external;
        main.innerHTML = board(task, details, tab);
        if (submitting) for (const b of main.querySelectorAll("[data-op]")) b.disabled = true;
      }
      function update(snapshot) {
        if (closed) return;
        const groups = T.tasks(snapshot);
        task = groups.find(g => g.id === params.id) || groups.find(g => g.all.some(s => s.sessionId === params.id));
        render();
        const next = task?.all.filter(s => !s.external).map(s => s.sessionId).sort().join(",") || "";
        if (ids === next) return;
        ids = next;
        stream?.();
        stream = M.stream({ ...T.query, sessionIds: ids }, (type, event) => {
          if (type === "list") update(event.snapshot);
          if (type === "projection") {
            details.set(event.sessionId, { ...details.get(event.sessionId), ...event.patch });
            render();
          }
        });
        for (const s of task?.all || []) {
          if (s.external || details.has(s.sessionId)) continue;
          M.api("/session?id=" + encodeURIComponent(s.sessionId)).then(({ session }) => {
            if (closed || details.has(s.sessionId)) return;
            details.set(s.sessionId, session);
            render();
          }).catch(report);
        }
      }
      function report(error) { if (!closed) M.banner({ tone: "danger", text: error.message }); }
      root.addEventListener("click", async event => {
        const button = event.target.closest("button");
        if (!button) return;
        const { go, tab: next, op, id } = button.dataset;
        if (button.hasAttribute("data-back")) return M.back();
        if (go) return M.go(go);
        if (next === "master") return M.go(T.sessionLink(task.master.sessionId));
        if (next) { tab = next; render(); main.scrollTop = 0; return; }
        if (!op || M.me.device.readOnly || submitting) return;
        submitting = true;
        button.disabled = true;
        try {
          const result = id ? await worktree(id, op) : await M.api("/run/" + op, { method: "POST", body: { runId: task.id } });
          if (result && !closed) {
            if (result.cleanupWarning) M.banner({ tone: "warn", text: result.cleanupWarning });
            update(await T.sessions());
          }
        } catch (error) { report(error); }
        finally { submitting = false; if (!closed) render(); }
      });
      const stopClock = T.tick(root);
      dispose = () => { closed = true; stream?.(); stopClock(); };
      T.sessions().then(update).catch(report);
    },
    unmount() { dispose(); }
  });
})();
