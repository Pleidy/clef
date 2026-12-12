(() => {
  const M = window.ClefMobile;
  const { esc, icon, fmtClock, fmtDuration } = M;
  const content = window.createClefTurnContent(esc);
  const attachments = window.ClefAttachments;
  const permissions = [
    ["ask", "请求批准", "编辑外部文件或使用互联网时始终询问"],
    ["auto-review", "帮我批准", "自动审查，仅对检测到的风险操作请求批准"],
    ["full-access", "完全访问权限", "可不受限地访问互联网和电脑上的文件"],
  ];
  const permission = mode => permissions.find(([id]) => id === (mode === "turbo" ? "full-access" : mode)) || permissions[0];
  const effortName = value => value ? value[0].toUpperCase() + value.slice(1) : "跟随模型";
  const decisions = { once: "允许一次", session: "本会话允许", deny: "拒绝", turbo: "以完全访问运行" };
  const labels = { warning: "警告", config_warning: "配置警告", deprecation: "弃用提醒", guardian_warning: "安全警告" };
  const active = s => ["running", "starting", "queued", "interrupting"].includes(s.status) || s.status === "waiting_input" && s.questionInfo?.nativeInteraction;
  const title = s => s.manualTitle || s.title?.replace(/^cc\d{4}\s*[｜|]\s*[^｜|]*[｜|]\s*/i, "").replace(/\s*（\d+）\s*$/, "") || "会话";
  const provider = s => s.providerLabel || M.providerLabel(s.provider);
  const project = s => s.projectLabel || s.project || "无项目";
  const route = s => [s.masterCallerLabel, provider(s)].filter(Boolean).join(" → ");
  const short = id => id.slice(0, 8);
  const clock = (ts, seconds = false) => ts ? `<time>${fmtClock(ts)}${seconds ? ":" + String(new Date(ts).getSeconds()).padStart(2, "0") : ""}</time>` : "";
  const elapsed = start => start ? `<time data-ms-start="${esc(start)}">${fmtDuration(Date.now() - start)}</time>` : "";
  const duration = ms => ms == null ? "" : `${Math.round(ms / 1000)} 秒`;
  const feedback = text => M.banner({ tone: "danger", text });
  const button = (action, label, cls = "", attrs = "") => `<button type="button" data-ms="${action}" class="${cls}" ${attrs}>${label}</button>`;
  const tile = name => `<span class="ms-tile">${icon(name)}</span>`;
  const note = (tone, name, heading, message, extra = "") =>
    `<aside class="ms-note ms-${tone}">${icon(name)}<div><strong>${esc(heading)}</strong>${message ? `<p>${esc(message)}</p>` : ""}</div>${extra}</aside>`;
  const disabled = condition => condition ? "disabled" : "";
  function put(node, html) {
    if (node.markup === html) return;
    node.innerHTML = html;
    node.markup = html;
  }

  // The phone entry uses HTTP, where crypto.randomUUID and navigator.clipboard may be unavailable.
  const messageId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
  async function copy(text) {
    if (navigator.clipboard) await navigator.clipboard.writeText(text);
    else {
      const area = document.createElement("textarea");
      area.className = "ms-copy";
      area.value = text;
      document.body.append(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      if (!copied) throw Error("复制失败");
    }
    M.banner({ tone: "ok", text: "已复制" });
  }

  const post = (path, body) => M.api(path, { method: "POST", body });
  const command = (sessionId, type, fields = {}) => post("/sessions/command", { sessionId, type, clientMessageId: messageId(), ...fields });
  const offline = () => M.connection !== "connected";
  const storageKey = () => `clef.mobile.outbox.${M.me.device.id}`;
  const pending = () => JSON.parse(localStorage.getItem(storageKey()) || "[]");
  function savePending(rows) {
    if (rows.length) localStorage.setItem(storageKey(), JSON.stringify(rows));
    else localStorage.removeItem(storageKey());
  }
  function readPhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }
  async function deliver(body) {
    const uploaded = [];
    for (const file of body.attachments) {
      const query = new URLSearchParams({ name: file.name, mimeType: file.mimeType, sessionId: body.sessionId });
      const data = await (await fetch(file.preview)).blob();
      uploaded.push(await post("/attachments?" + query, data));
    }
    await post("/sessions/command", { ...body, attachments: uploaded });
  }

  // The outbox belongs to the paired device and drains even if the user has left the thread.
  let page, draining = false;
  async function flush() {
    if (draining || offline() || !M.me || M.me.device.readOnly) return;
    const key = storageKey();
    draining = true;
    const counts = new Map();
    try {
      while (!offline() && M.me && !M.me.device.readOnly && storageKey() === key) {
        const first = pending()[0];
        if (!first) break;
        const { sessionId, clientMessageId } = first.body;
        await deliver(first.body);
        if (!M.me || storageKey() !== key) break;
        savePending(pending().filter(row => row.body.clientMessageId !== clientMessageId));
        counts.set(sessionId, (counts.get(sessionId) || 0) + 1);
        if (page?.id === sessionId) page.received(counts.get(sessionId));
      }
    } catch (error) {
      if (!offline()) feedback(error.message);
    } finally { draining = false; }
  }
  M.onConnection(() => {
    page?.connectionChanged();
    if (!offline()) void flush();
  });

  function renderAttachments(items, id) {
    if (!items?.length) return "";
    const { images, files } = attachments.bubbleMarkup(items, id, false);
    return (images + files).replaceAll('="/api/attachments?', '="/m/api/image?');
  }
  function imageSource(item, sessionId) {
    if (item.kind === "nativeClaudeImage") return "/m/api/native-image?" + new URLSearchParams({ sessionId, uuid: item.uuid, idx: item.idx });
    if (item.dataUrl) return item.dataUrl;
    return "/m/api/image?" + new URLSearchParams({ sessionId, path: item.path });
  }
  function gallery(images, sessionId) {
    return (images || []).map(item => {
      const src = esc(imageSource(item, sessionId));
      return button("zoom", `<img loading="lazy" src="${src}" alt="${esc(item.path || "图片")}">`, "ms-image", `data-full-src="${src}"`);
    }).join("");
  }
  function bubble(text, time, files, id, caption = "") {
    return `<div class="ms-user"><div>${esc(caption)} ${clock(time)}</div><div class="ms-bubble">${fold(text, esc(text || ""))}${renderAttachments(files, id)}</div></div>`;
  }
  function fold(text, html, key = "") {
    if (!text || text.length < 460 && text.split("\n").length <= 10) return html;
    return `<details class="ms-long" data-fold="${esc(key)}"><summary>${esc(text.slice(0, 110))}… <b>展开全文</b></summary>${html}</details>`;
  }
  function markdown(text, key, live = false) {
    const source = text.replace(/<agent_bridge_question\b[^>]*>[\s\S]*?(?:<\/agent_bridge_question>|$)/gi, "").trim();
    if (!source) return "";
    const html = content.renderFenced(source, key, part => esc(part)
      .replace(/^(?:#{1,6}) +(.+)$/gm, "<strong>$1</strong>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`\n]+)`/g, "<code>$1</code>"));
    return live ? html + '<i class="ms-cursor"></i>' : `<div class="ms-reply">${fold(source, html, key)}</div>`;
  }
  function fileRows(files) {
    return files.map(file => `<div class="ms-file">${icon("file")}<code>${esc(file.path)}</code>${file.added != null ? `<b>+${esc(file.added)}</b><b>−${esc(file.removed)}</b>` : ""}</div>`).join("");
  }
  function changes(value, restored) {
    if (value?.disabled) return note("neutral", "info", value.message || "未启用改动追踪");
    if (!value?.fileCount) return "";
    return `<section class="ms-card"><div class="ms-row">${icon("file")}<strong>改动文件${restored ? " · 已撤销" : ""}</strong><small>${esc(value.fileCount)} 个文件</small></div>${fileRows(value.files || [])}</section>`;
  }
  const commandText = step => step.toolInput?.command || step.toolInput?.cmd || step.detail || step.label;
  const filePath = step => step.toolInput?.file_path || step.toolInput?.filePath || step.toolInput?.path;
  function stepName(step) {
    if (!step) return "进行中";
    if (step.kind === "commandExecution") return "正在执行命令";
    if (step.kind === "fileChange") return "正在修改文件";
    if (["reasoning", "thinking"].includes(step.kind)) return "正在思考";
    if (step.kind === "agentMessage") return "正在生成回复";
    return step.label || step.kind;
  }
  function currentCard(step, key) {
    const thinking = ["reasoning", "thinking"].includes(step.kind), shell = step.kind === "commandExecution";
    const progress = step.progressMessage ? `<p class="ms-progress">${esc(step.progressMessage)}</p>` : "";
    let body;
    if (shell) {
      const lines = String(step.liveOutput || step.outputPreview || "").trimEnd().split("\n");
      const tail = lines.slice(-4).map((line, i) => `<div><span>${String(Math.max(lines.length - 4, 0) + i + 1).padStart(2, "0")}</span>${esc(line)}</div>`).join("");
      const preview = `<div class="ms-tail">${tail}</div><div class="ms-follow">↓ 跟随最新输出<span>最后 ${Math.min(4, lines.length)} 行</span></div>`;
      body = `<div class="ms-command"><code>$ ${esc(commandText(step))}</code>${lines.length > 4 ? `<details data-fold="${esc(key)}"><summary>${preview}</summary><pre>${esc(lines.join("\n"))}</pre></details>` : preview}</div>`;
    } else if (step.changes?.length) body = fileRows(step.changes);
    else if (filePath(step)) body = fileRows([{ path: filePath(step) }]);
    else {
      const text = step.detail || "";
      body = `<div class="ms-thought">${fold(text, esc(text), key)}${thinking ? '<i class="ms-cursor"></i>' : ""}</div>`;
    }
    return `<section class="ms-card ms-activity ${shell ? "ms-terminal" : ""}"><div class="ms-row">${icon(thinking ? "spark" : shell ? "terminal" : "file")}<strong>${esc(stepName(step))}</strong>${elapsed(step.startedAtMs)}</div>${progress}${body}</section>`;
  }
  function pastSteps(steps, key, running) {
    if (!steps.length) return "";
    const thoughts = steps.filter(s => s.kind === "reasoning");
    const seconds = duration(thoughts.reduce((ms, s) => ms + (s.durationMs || 0), 0));
    if (running && thoughts.length === steps.length) {
      const text = thoughts.map(s => s.detail).filter(Boolean).join("\n");
      return `<div class="ms-summary">${icon("spark")}<div><strong>思考摘要 · ${seconds}</strong>${fold(text, `<p>${esc(text)}</p>`, key)}</div></div>`;
    }
    const commands = steps.filter(s => s.kind === "commandExecution").length;
    const other = steps.length - commands - thoughts.length;
    const heading = [commands && `执行 ${commands} 条命令`, thoughts.length && `思考 ${seconds}`, other && `${other} 个步骤`].filter(Boolean).join(" · ");
    return `<details class="ms-card ms-past" data-fold="${esc(key)}"><summary class="ms-row">${icon("terminal")}<strong>${heading}</strong>${icon("down")}</summary>${steps.map((step, index) => {
      const thinking = step.kind === "reasoning", shell = step.kind === "commandExecution";
      const label = thinking ? "思考摘要" : shell ? commandText(step) : step.label || step.kind;
      const output = [step.progressMessage, !shell && step.detail !== label && step.detail, step.outputPreview].filter(Boolean).join("\n");
      return `<div class="ms-history"><div>${icon(thinking ? "spark" : shell ? "terminal" : "file")}<span>${esc(label)}</span><small>${duration(step.durationMs)}</small></div>${output ? fold(output, `<pre>${esc(output)}</pre>`, key + index) : ""}${fileRows(step.changes || [])}</div>`;
    }).join("")}</details>`;
  }
  function receipt(heading, text, ts) {
    return `<div class="ms-card ms-row ms-receipt">${icon("check")}<strong>${esc(heading)}</strong><span>${esc(text)}</span>${clock(ts)}</div>`;
  }
  function notices(turn) {
    return (turn.notices || []).map(n => n.kind === "model_rerouted"
      ? note("brand", "info", `模型已由 ${n.fromModel} 改为 ${n.toModel}`, n.message)
      : note("warn", "warning", labels[n.kind], n.message)).join("") +
      (turn.interactionNotices || []).map(n => note("neutral", "info", n.method, [n.reason, n.url].filter(Boolean).join(" "))).join("");
  }

  function questionInfo(info) {
    if (typeof info.question === "object") return { ...info, ...info.question };
    const text = (info.question || "").replace(/^[\s\S]*?<agent_bridge_question[^>]*>([\s\S]*?)<\/agent_bridge_question>[\s\S]*$/i, "$1")
      .replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
    if (text.startsWith("{")) {
      try { return { ...info, ...JSON.parse(text) }; } catch {}
    }
    return { ...info, question: text };
  }
  function approvalLabel(item) {
    if (item.source === "delegation") return "确认子会话权限";
    return item.tool || "操作";
  }
  function nativeFields(interaction) {
    const question = interaction.kind === "question";
    return (question ? interaction.questions : interaction.fields).map(f => {
      const select = f.options?.length ? `<select><option value="">请选择…</option>${f.options.map(o =>
        `<option value="${esc(question ? o.label : o.value)}" ${!question && o.value === f.default ? "selected" : ""}>${esc(o.label)}${o.description ? " · " + esc(o.description) : ""}</option>`).join("")}</select>` : "";
      const input = question ? `<input type="${f.isSecret ? "password" : "text"}" autocomplete="off" placeholder="输入回答">` :
        select ? "" : f.type === "boolean" ? `<input type="checkbox" ${f.default ? "checked" : ""}>` : `<input value="${esc(f.default ?? "")}">`;
      return `<label data-field="${esc(f.id)}" data-question="${question}"><b>${esc(f.header || f.title)}${f.required ? " *" : ""}</b>${esc(f.question || f.description)}${select}${input}</label>`;
    }).join("");
  }
  function nativeAnswers(card) {
    const answers = Object.create(null);
    for (const field of card.querySelectorAll("[data-field]")) {
      const input = field.querySelector("input"), select = field.querySelector("select");
      if (field.dataset.question === "true") {
        const value = input.value || select?.value;
        answers[field.dataset.field] = { answers: value ? [value] : [] };
      } else answers[field.dataset.field] = input?.type === "checkbox" ? input.checked : (select || input).value;
    }
    return answers;
  }
  function requests(s, locked) {
    const card = (item, heading, body, actions) => `<fieldset class="ms-request" data-approval="${esc(item.approvalId)}" ${disabled(locked || offline())}>
      <div class="ms-request-head">${tile(heading === "询问" ? "question" : "shield")}<strong>${heading}</strong>${clock(item.ts || s.completedAtMs)}</div>
      ${body}<div class="ms-options">${actions}</div>
      ${locked ? `<div class="ms-lock">${icon("lock")}请在电脑上处理此${heading === "询问" ? "询问" : "批准请求"}</div>` : ""}
    </fieldset>`;
    const approvals = s.pendingApprovals || s.turns.flatMap(turn => (turn.approvals || []).filter(a => a.status === "pending" && !a.automatic));
    if (s.status === "waiting_input" && s.questionInfo && !s.questionInfo.nativeInteraction) {
      const q = questionInfo(s.questionInfo);
      return card(q, "询问", `<h3>${esc(q.question)}</h3>${q.impact ? `<p>${esc(q.impact)}</p>` : ""}`,
        (q.options || []).map((v, i) => button("answer", esc(v), i ? "" : "ms-primary")).join("") + button("other", "其它") +
        `<div hidden class="ms-other"><textarea placeholder="输入你的选择或具体需求…"></textarea>${button("submit-other", "按此需求继续", "ms-primary")}</div>`);
    }
    return approvals.map(a => {
      if (a.interaction) return card(a, "询问", `<h3>${esc(a.interaction.message)}</h3>${nativeFields(a.interaction)}`,
        button("submit", "提交回答", "ms-primary") + button("cancel", "取消"));
      const delegation = a.source === "delegation";
      const command = delegation ? [a.input?.title, a.input?.provider, a.permissionLabel].filter(Boolean).join(" · ")
        : a.displayCommand || a.input?.command || filePath({ toolInput: a.input }) || JSON.stringify(a.input || {});
      const full = a.displayCommand && a.input?.command && a.displayCommand !== a.input.command;
      const actions = delegation ? [["once", "允许"], ["deny", "拒绝"]] : Object.entries(decisions);
      return card(a, "需要批准", `<h3>${esc(approvalLabel(a))}</h3><code>${icon("file")}${esc(command)}</code>
        ${full ? `<details><summary>完整命令</summary><pre>${esc(a.input.command)}</pre></details>` : ""}
        ${a.reason ? `<p>${esc(a.reason)}</p>` : ""}`, actions.filter(([v]) => v !== "turbo" || !locked).map(([value, label]) =>
        button("approve", (value === "turbo" ? icon("bolt") : "") + label, ({ once: "ms-primary", deny: "ms-red", turbo: "ms-turbo" })[value] || "", `data-value="${value}"`)).join(""));
    }).join("");
  }
  function queue(s, locked) {
    const items = (s.queuedMessages || []).filter(item => item.queued !== false);
    if (!items.length) return "";
    return `<section class="ms-card ms-queue"><div class="ms-row">${icon("queue")}<strong>排队消息 · ${items.length} 条</strong><small>${s.queuePaused ? "排队已暂停" : "本轮结束后发送"}</small></div>${items.map((item, i) =>
      `<div class="ms-queued" data-target="${esc(item.id)}"><div><b>${i + 1}</b><span>${esc(item.prompt)}</span>${clock(item.createdAtMs, true)}</div>
      <div><span>${icon("check")} 已排队${item.attachments?.length ? " · " + item.attachments.length + " 个附件" : ""}</span>
      ${locked ? "" : button("queue-send-now", "立即发送") + button("queue-edit", "编辑") + button("queue-remove", "移除")}</div></div>`
    ).join("")}</section>`;
  }
  function ring(percentage) {
    return `<i class="ms-ring" style="--used:${percentage}%"></i>${percentage}%`;
  }
  function sessionPage(el, id) {
    const $ = selector => el.querySelector(selector);
    const computer = M.me.computerName;
    let s, runs = [], models = [], providers = [], options, stopping, lastSync, joined, delivered = 0;
    let openMenu = false, sending = false, closeSheet, catalogTimer, receivedTimer;
    const draft = { attachments: [] };
    const locked = () => M.me.device.readOnly || s.readonlyNative || s.legacy || s.external;
    const canFast = () => !s.customProviderId && ["codex", "claude"].includes(s.provider) && s.capabilities?.fast !== false;
    const usage = () => s.contextUsage?.limit > 0 && Number.isFinite(s.contextUsage.used) && s.capabilities?.contextUsage !== false ?
      Math.round(s.contextUsage.used / s.contextUsage.limit * 100) : null;
    const run = () => runs.find(r => s.runId ? r.runId === s.runId : r.masterSessionId === id);
    const runId = () => run()?.runId || s.runId;
    const done = () => run()?.status === "done" || !runId() && s.status === "completed";
    const approval = () => s.pendingApprovals?.[0] || turn()?.approvals?.find(a => a.status === "pending" && !a.automatic);
    const waiting = () => approval() || s.status === "waiting_input";
    const currentModel = model => models.find(m => m.id === model)?.label || model || "跟随 CLI 默认";
    const master = () => s.sessionRole === "master" && s.masterSessionId === id;
    const turn = () => s.turns.find(t => t.turnId === s.activeTurnId) || s.turns.at(-1);
    const step = () => {
      const steps = turn()?.steps || [];
      const running = steps.findLast(t => t.status === "running");
      const current = s.currentStep;
      if (current?.kind === "agentMessage" || s.liveStream?.text) return { ...current, kind: "agentMessage" };
      if (current?.kind === "thinking" || current?.kind === "reasoning") {
        return steps.findLast(t => t.kind === "reasoning" && t.status === "running") ||
          { ...current, detail: current.detail || s.liveStream?.thinking };
      }
      if (current && current.status !== "completed" && current.kind !== "running") return steps.find(t => t.id === current.id) || current;
      return running;
    };
    const statusLabel = () => {
      if (stopping) return "正在停止";
      if (waiting()) return approval() && !approval().interaction ? "等待批准" : "等待你的回答";
      if (s.compacting) return "正在压缩上下文";
      if (s.liveStream?.text) return "正在生成回复";
      if (s.status === "running") return stepName(step());
      return ({ queued: "排队等待工作区", pending: "正在启动", starting: "正在启动", interrupted: "已停止", failed: "执行失败" })[s.status] || (s.archived ? "本轮已完成" : "本轮执行结束");
    };
    function taskStatus() {
      if (s.archived || run()?.status === "archived") return ["neutral", "已归档", "archive"];
      if (done()) return ["ok", "已完成", "check"];
      if (s.status === "failed") return ["danger", "失败"];
      if (waiting() || run()?.status === "attention") return ["warn", "需要你处理"];
      if (["pending", "starting"].includes(s.status)) return ["brand", "正在启动"];
      return ["ok", "进行中"];
    }
    function header() {
      const [tone, text, symbol] = taskStatus(), mode = permission(s.permissionMode);
      const name = title(s);
      return `<div class="ms-nav">${button("back", icon("back"), "", 'aria-label="返回"')}
        <h1 class="${name.length > 8 ? "ms-small" : ""}">${esc(name)}</h1>
        <span class="ms-badge ms-${tone}">${symbol ? icon(symbol) : '<i class="ms-dot"></i>'}${text}</span>
        ${button("menu", icon("more"), "", `aria-label="会话菜单" aria-expanded="${openMenu}"`)}</div>
        ${button("details", `<div><div>${icon("folder")}<strong>${esc(project(s))}</strong> · <span>${esc(route(s))}</span><code>${esc(short(id))}</code></div>
        <div><b>${esc(currentModel(s.model))} · ${esc(effortName(s.effort))}</b><em class="${mode[0] === "full-access" ? "ms-brand" : "ms-neutral"}">${mode[1]}</em></div></div>${icon("down")}`, "ms-meta")}
        ${master() ? `<nav class="ms-tabs">${button("main", "主会话")}${button("task", "中控版面")}${button("live", "实时会话")}</nav>` : ""}`;
    }
    function menu() {
      const item = (action, name, label, cls = "") => button(action, icon(name) + label, cls);
      const write = !locked() && !offline();
      return `<div class="ms-menu">${write && runId() && !s.archived ? (done() ? item("reopen", "reopen", "重新打开", "ms-blue") : item("complete", "checkCircle", "标记完成", "ms-blue")) : ""}
        ${item("link", "link", "复制会话链接")}${item("copy", "copy", `复制 ID <code>(${esc(short(id))})</code>`)}
        ${write ? item("rename", "rename", "重命名", "ms-divider") + item("pin", "pin", s.pinned ? "取消置顶" : "置顶") + item("archive", "archive", s.archived ? "取消归档" : "归档") : ""}
        ${write && active(s) && !stopping && s.capabilities?.interrupt !== false ? item("stop", "stop", "停止", "ms-divider ms-red") : ""}</div>`;
    }
    function summary(rows) {
      return `<div class="ms-card">${rows.map(([name, value]) => `<div class="ms-pair"><span>${name}</span><strong>${value}</strong></div>`).join("")}</div>`;
    }
    function sheet(heading, html, back = false) {
      const body = document.createElement("div");
      body.className = "ms-panel";
      body.innerHTML = html;
      body.onclick = onClick;
      closeSheet = M.sheet({ title: heading, body, onClose() {
        $(".ms-meta")?.classList.remove("ms-open");
        closeSheet = null;
      } });
      if (back) {
        const header = body.closest("dialog").querySelector("header");
        header.insertAdjacentHTML("afterbegin", button("settings", icon("back"), "ms-blue", 'aria-label="返回会话设置"'));
        header.firstElementChild.onclick = onClick;
      }
      return body;
    }
    const hint = (symbol, text) => `<div class="ms-hint">${icon(symbol)}${esc(text)}</div>`;
    function details() {
      const rows = [["调用来源", esc(route(s))], ["项目", esc(project(s))], ["执行端", esc(provider(s))],
        ["会话 ID", `<code>${esc(id)}</code>${button("copy", icon("copy"), "", 'aria-label="复制 ID"')}`],
        ["工作目录", `<code>${esc(s.cwd)}</code>`]];
      if (usage() !== null) rows.push(["上下文用量", button("usage", ring(usage()))]);
      rows.push(["运行时长", fmtDuration((s.turns || []).reduce((ms, t) => ms + (t.durationMs || 0), 0) +
        (active(s) && s.turnStartedAtMs ? Date.now() - s.turnStartedAtMs : 0))]);
      sheet("会话详情", hint("computer", computer) + summary(rows));
      $(".ms-meta").classList.add("ms-open");
    }
    function context(back) {
      const { used, limit } = s.contextUsage, percent = usage();
      const u = turn()?.usage || s.usage || {}, total = u.total ?? u.totalTokens ?? u.total_tokens;
      const tokens = n => n == null ? "—" : n.toLocaleString("en-US") + " tokens";
      sheet("上下文用量", hint("model", `${currentModel(s.model)} · ${effortName(s.effort)}`) +
        `<div class="ms-card ms-context"><i class="ms-ring" style="--used:${percent}%"></i><div><b>${percent}%</b>已用 ${used.toLocaleString("en-US")} / ${tokens(limit)}</div></div>` +
        summary([["本轮用量", tokens(total)], ["上下文窗口", tokens(limit)]]), back);
    }
    function settings() {
      const row = (key, symbol, name, value) => button(key, `${tile(symbol)}<strong>${name}</strong><span>${value}</span>${icon("right")}`, "ms-choice");
      const rows = [row("provider", "terminal", "执行端", esc(provider(s)) + icon("lock")), row("model", "model", "模型", esc(currentModel(options.model)))];
      if (s.capabilities?.effort !== false) rows.push(row("effort", "effort", "思考强度", esc(effortName(options.effort))));
      if (s.runMode !== "direct") rows.push(row("permissionMode", "shield", "权限模式", permission(options.permissionMode)[1]));
      if (canFast()) rows.push(row("fast", "fast", "快速模式", options.fast ? "开启" : "关闭"));
      if (usage() !== null) rows.push(row("usage", "plan", "上下文用量", ring(usage())));
      sheet("会话设置", hint("folder", project(s) + " · " + title(s)) + `<div class="ms-card">${rows.join("")}</div>` +
        note("brand", "info", "下一轮生效", "本轮继续使用当前设置。"));
    }
    function picker(key) {
      let choices, heading, intro;
      if (key === "provider") {
        heading = "选择执行端";
        intro = note("neutral", "lock", "会话执行端已锁定", "已开始的会话继续使用原执行端及其上下文。更换执行端请新建会话。");
        choices = [[s.provider, provider(s)], ...providers.filter(p => p.id !== s.provider).map(p => [p.id, p.label])];
      } else if (key === "model") {
        heading = "选择模型";
        intro = hint("model", provider(s) + " · 改动将在下一轮生效。");
        choices = models.map(m => [m.id, m.label || m.id]);
      } else if (key === "effort") {
        heading = "选择思考强度";
        intro = hint("effort", currentModel(options.model) + " · 改动将在下一轮生效。");
        const available = s.capabilities?.efforts || models.find(m => m.id === options.model)?.efforts || [];
        choices = [...new Set(["", ...available, options.effort])].map(e => [e, effortName(e)]);
      } else if (key === "permissionMode") {
        heading = "选择权限模式";
        intro = hint("shield", "改动将在下一轮生效。");
        choices = permissions;
      } else {
        const state = options.fast ? "开启" : "关闭";
        sheet("快速模式", hint("terminal", provider(s) + " · " + currentModel(options.model)) +
          `<div class="ms-card">${button("toggle-fast", `${tile("fast")}<strong>快速模式</strong><span>已${state}</span><i></i>`, "ms-choice ms-switch", `role="switch" aria-checked="${options.fast}"`)}</div>` +
          note("brand", "checkCircle", `已为下一轮${state}快速模式`, `当前轮仍按${s.fast ? "开启" : "关闭"}状态执行。`), true);
        return;
      }
      sheet(heading, intro + `<div class="ms-card">${choices.map(([id, name, desc]) => {
        const fixed = key === "provider", selected = id === (fixed ? s.provider : options[key]);
        const symbol = fixed ? M.providerIcon(id) : desc ? tile(id === "full-access" ? "fast" : "shield") : "";
        const check = fixed ? selected ? "已锁定" : icon("lock") : selected ? icon("check") : "";
        return button("pick", `${symbol}<div><strong>${esc(name)}</strong>${desc ? `<small>${esc(desc)}</small>` : ""}</div><span>${check}</span>`,
          "ms-choice" + (selected ? " ms-selected" : ""), `data-key="${key}" data-value="${esc(id)}" ${disabled(fixed)}`);
      }).join("")}</div>`, true);
    }
    async function catalog() {
      const query = new URLSearchParams(s.customProviderId ? { customProviderId: s.customProviderId } : { provider: s.provider });
      if (s.cwd) query.set("cwd", s.cwd);
      const data = await M.api("/models?" + query);
      if (!el.isConnected) return;
      const entry = data.catalog[s.customProviderId || s.provider];
      models = entry?.models || [];
      if (!models.some(m => !m.id)) models.unshift({ id: "", label: "跟随 CLI 默认" });
      if (options.model && !models.some(m => m.id === options.model)) models.push({ id: options.model });
      if (entry?.refreshing) catalogTimer = setTimeout(() => catalog().catch(e => feedback(e.message)), 1500);
      put($(".ms-head"), header());
    }
    function selectOption(key, value) {
      options[key] = value;
      if (key === "model") {
        const efforts = models.find(m => m.id === value)?.efforts;
        if (options.effort && efforts && !efforts.includes(options.effort)) options.effort = efforts[0] || "";
      }
      draft.edited = true;
    }
    function recordSheet(action, targetId) {
      const rename = action === "rename", text = rename ? title(s) : s.queuedMessages.find(q => q.id === targetId).prompt;
      const body = sheet(rename ? "重命名" : "编辑排队消息",
        `<textarea rows="3" ${rename ? 'maxlength="200"' : ""}>${esc(text)}</textarea>` + button("save", "保存", "ms-primary"));
      body.dataset.target = targetId || "";
      body.querySelector("textarea").focus();
    }

    function turnDuration() {
      const start = s.turnStartedAtMs || turn()?.startedAtMs;
      if ((active(s) || waiting()) && start) return offline() ? fmtDuration(lastSync - start) : elapsed(start);
      return fmtDuration(s.lastDurationMs ?? turn()?.durationMs ?? 0);
    }
    function bar() {
      const start = stopping || approval()?.ts || (waiting() ? s.completedAtMs : step()?.startedAtMs || s.currentStep?.startedAtMs || s.turnStartedAtMs);
      const red = stopping || s.status === "failed";
      const ended = !active(s) && !waiting() && !red;
      const tone = offline() ? "neutral" : red ? "danger" : waiting() ? "warn" : s.status === "starting" ? "brand" : "ok";
      const symbol = offline() ? "clock" : stopping ? "refresh" : ended ? "checkCircle" : "";
      return `<div class="ms-now ms-${tone}">${symbol ? icon(symbol) : '<i class="ms-dot"></i>'}<strong>${esc(offline() ? "最后同步" : statusLabel())}</strong>
        ${offline() ? clock(lastSync, true) : ended || s.status === "failed" ? "" : elapsed(start)}
        <span>本轮 ${turnDuration()}</span></div>${!locked() && !offline() && s.status === "completed" && runId() && !done() && !s.archived ? button("complete", icon("checkCircle") + "标记完成", "ms-primary ms-complete") : ""}`;
    }

    // Keep the active reply, form controls, and unchanged turns in place across projection deltas.
    const expandedPlans = new Set();
    function drawTurn(node, t, latest) {
      const key = id + ":" + t.turnId, live = latest && active(s);
      const stream = live && s.liveStream?.text || "";
      const steps = (t.steps || []).filter(st => st.kind !== "agentMessage");
      const running = live ? steps.filter(st => st.status === "running") : [];
      const cs = live && step();
      if (cs && cs.kind !== "agentMessage" && !running.some(st => st.id === cs.id)) running.push(cs);
      const past = steps.filter(st => !running.includes(st));
      const final = t.finalMessage || t.latestMessage || "";
      const messages = (t.steps || []).filter(st => st.kind === "agentMessage" && st.detail && st.detail.trim() !== final.trim() && st.detail.trim() !== stream.trim());
      const planDone = t.plan?.every(item => item.status === "completed");
      const decision = s.userDecision?.questionTurnId === t.turnId ? s.userDecision : null;
      const replies = messages.map((st, i) => markdown(st.detail, key + ":" + i)).join("");
      const resolved = (t.approvals || []).filter(a => a.status === "resolved" && !a.automatic).map(a => {
        const action = s.commands?.find(c => c.content?.approvalId === a.approvalId);
        const label = a.decision === "deny" ? "已拒绝" : a.decision === "cancel" ? "已取消" : a.interaction ? "已回答" : "已批准";
        return receipt(label, [decisions[a.decision], a.interaction?.message || approvalLabel(a)].filter(Boolean).join(" · "), action?.ts || a.ts);
      }).join("");
      const injected = (t.injections || []).filter(i => !i.supersededBy).map(i =>
        bubble(i.text, i.ts, i.attachments, id, "插话") + (i.error ? note("danger", "warning", i.error) : "")).join("");
      const head = node.children[0], process = node.children[1], reply = node.children[2];
      const questionOnly = !live && t.status === "waiting_input" && !decision;
      const preface = live && !t.finalMessage && !stream && final && (approval() || resolved);
      const assistant = !["pending", "starting"].includes(t.status) || steps.length || final;
      put(head, notices(t) + (t.userMessage || t.attachments?.length ? bubble(t.userMessage, t.startedAtMs, t.attachments, id) : "") +
        (assistant ? `<div class="ms-author">${M.providerIcon(s.provider)}<strong>${esc(provider(s))}</strong>${clock(t.completedAtMs || t.startedAtMs)}</div>` : "") +
        content.renderPlan(t.plan, key, (live || questionOnly) && !planDone) +
        (decision ? receipt("已回答", decision.text || decision.choice, decision.atMs) : "") + replies +
        (preface ? `<div class="ms-preface">${markdown(final, key)}</div>` : "") + resolved);
      const plan = head.querySelector(".plan-card");
      if (plan && !expandedPlans.has(plan.dataset.preserve)) plan.open = !!(live && (stopping || planDone || running.some(st => st.kind === "reasoning")));
      const before = [...process.querySelectorAll("details[open]")].map(n => n.dataset.fold);
      put(process, pastSteps(past, key, live) +
        (stopping ? "" : running.map(st => currentCard(st, key + ":" + st.id)).join("")) +
        (t.reconnecting ? note("brand", "refresh", `上游重连中 ${t.reconnecting.attempt}/${t.reconnecting.total}`) : "") + injected);
      for (const detail of process.querySelectorAll("details")) if (before.includes(detail.dataset.fold)) detail.open = true;
      const body = final && !preface && final.trim() !== stream.trim() ? markdown(final, key) : "";
      const streaming = stream ? markdown(stream, key + ":live", true) : "";
      const tail = gallery(t.images, id) + changes(t.changes, t.changesRestored) +
        (t.error ? note("danger", "warning", t.error) : "") +
        (s.compactions?.some(c => c.afterTurnId === t.turnId) ? note("neutral", "info", "已压缩上下文") : "");
      put(reply, body + (streaming ? '<div class="ms-reply ms-stream"></div>' : "") + tail);
      if (streaming) put(reply.querySelector(".ms-stream"), streaming);
    }
    function drawHistory() {
      const history = $(".ms-history-list");
      const turns = s.turns.filter(t => !t.hidden && !t.queued && !t.supersededBy && t.status !== "removed");
      const nodes = new Map(Array.from(history.children, node => [node.dataset.turn, node]));
      turns.forEach((t, i) => {
        let node = nodes.get(t.turnId);
        if (!node) {
          node = document.createElement("article");
          node.dataset.turn = t.turnId;
          node.innerHTML = "<div></div><div></div><div></div>";
        }
        if (node !== history.children[i]) history.insertBefore(node, history.children[i] || null);
        const latest = t === turn();
        if (latest || node.active || node.turn !== t || node.decision !== s.userDecision) drawTurn(node, t, latest);
        node.turn = t;
        node.active = latest;
        node.decision = s.userDecision;
        nodes.delete(t.turnId);
      });
      for (const node of nodes.values()) node.remove();
    }
    function notice(rows) {
      if (offline()) return M.connection === "offline" ?
        note("warn", "wifiOff", "与电脑连接已断开", rows.length ? `${rows.length} 条消息暂存于此手机。` : "显示最后一次同步的记录。", clock(lastSync)) :
        note("brand", "refresh", "正在重新连接电脑", rows.length ? `连接恢复后将按顺序发送 ${rows.length} 条消息。` : "连接恢复后将继续同步。", clock(lastSync));
      if (s.archived) return note("neutral", "archive", "会话已归档", `记录保存在${computer}。`, locked() ? "" : button("archive", icon("reopen") + "取消归档"));
      if (delivered && active(s)) return note("ok", "checkCircle", `已连接 · 按顺序发送 ${delivered} 条消息`, `${computer} 已接收${s.queuedMessages?.length ? "并排队" : ""}。`);
      if (s.status === "starting" || s.status === "pending") return note("brand", "refresh", "正在启动", `正在连接电脑上的 ${provider(s)}。`, clock(s.turnStartedAtMs));
      if (joined) return note("ok", "check", "已进入会话", provider(s) + " 正在执行任务。", clock(s.updatedAtMs));
      if (s.status === "failed" && !turn()?.error) return note("danger", "alert", "执行失败", s.error);
      return "";
    }
    function pendingBubbles(rows) {
      return rows.map(({ body, time }) => `<div class="ms-user ms-pending"><div class="ms-bubble">${esc(body.prompt)}${body.attachments.length ? `<small>${icon("photo")} ${body.attachments.length} 张图片</small>` : ""}</div><div>${icon("clock")} 待发送 · 仅存于本机 ${clock(time, true)}</div></div>`).join("");
    }
    function composer() {
      if (locked()) {
        put($(".ms-compose"), note("brand", "lock", M.me.device.readOnly ? "只读设备 · 实时查看" : "只读会话", "请在电脑上发送消息、调整设置或处理询问和批准。") +
          `<div class="ms-locked">${button("settings", icon("settings") + "会话设置", "", "disabled")}<span>${icon("lock")}只读，无法输入</span>${button("send", icon("send") + "发送", "", "disabled")}</div>`);
        return;
      }
      if (!$(".ms-editor")) {
        $(".ms-compose").markup = null;
        $(".ms-compose").innerHTML = `<div class="ms-quick">快捷回复${["继续", "是", "否"].map(v => button("quick", `<span>${v}</span>`)).join("")}<div class="ms-usage"></div></div>
          <div class="ms-editor"><textarea rows="1" aria-label="消息" placeholder="向此会话发送消息"></textarea><div class="ms-photos"></div>
          <div class="ms-tools">${button("settings", icon("settings") + "会话设置")}${button("camera", icon("camera") + "拍照")}${button("album", icon("photo") + "相册")}
            <input type="file" accept="image/*" capture="environment" data-source="相机" hidden><input type="file" accept="image/*" multiple data-source="相册" hidden>
            <div class="ms-action"></div></div></div>`;
      }
      put($(".ms-usage"), usage() == null ? "" : button("usage", ring(usage()), "", 'aria-label="上下文用量"'));
      updateAction();
    }
    function updateAction() {
      const text = $(".ms-editor textarea").value.trim();
      const empty = !text && !draft.attachments.length;
      const resume = !offline() && empty && s.capabilities?.resume !== false && (s.status === "interrupted" || s.queuePaused && s.queuedMessages?.length);
      const stop = !offline() && active(s) && s.status !== "starting" && !waiting() && empty;
      const blocked = sending || stopping || attachments.busy(draft) || s.compacting || s.status === "starting" || (stop ? s.capabilities?.interrupt === false : !resume && empty);
      const action = stopping || stop ? "stop" : resume ? "resume" : "send";
      $(".ms-editor").classList.toggle("ms-draft", !empty);
      put($(".ms-action"), button(action, stopping ? icon("refresh") + "停止中…" : stop ? icon("stop") + "停止" : icon("send") + (resume ? "继续" : "发送"),
        stop ? "ms-stop" : "ms-primary", disabled(blocked)));
    }
    function drawPhotos() {
      const strip = $(".ms-photos");
      const log = $(".ms-log"), follow = log.scrollHeight - log.scrollTop - log.clientHeight < 36;
      strip.innerHTML = attachments.draftMarkup(draft, id) + attachments.statusMarkup(draft, s.capabilities?.imagePrompts);
      strip.querySelectorAll(".attachment-card small").forEach((node, i) => { node.textContent = "来自" + draft.attachments[i].source; });
      updateAction();
      if (follow) log.scrollTop = log.scrollHeight;
    }
    async function photos(input) {
      const files = [...input.files];
      input.value = "";
      const left = 20 - draft.attachments.length;
      draft.attachmentCountError = files.length > left;
      draft.collectingAttachments = true;
      updateAction();
      try {
        for (const file of files.slice(0, left)) {
          const preview = await readPhoto(file);
          draft.attachments.push({ id: messageId(), name: file.name, mimeType: file.type, kind: "image", source: input.dataset.source, preview });
        }
      } finally { draft.collectingAttachments = false; drawPhotos(); }
    }
    function render(follow = false) {
      if (!s || !el.isConnected || !M.me) return;
      const log = $(".ms-log");
      follow ||= log.scrollHeight - log.scrollTop - log.clientHeight < 36;
      const rows = pending().filter(row => row.body.sessionId === id);
      put($(".ms-head"), header());
      put($(".ms-pop"), openMenu ? menu() : "");
      put($(".ms-notice"), notice(rows));
      drawHistory();
      put($(".ms-requests"), requests(s, locked()));
      put($(".ms-tailcards"), (stopping ? note("neutral", "refresh", "正在停止", "已发送停止请求，等待电脑确认。") : "") + pendingBubbles(rows) + queue(s, locked() || offline()));
      put($(".ms-status"), bar());
      composer();
      if (follow) log.scrollTop = log.scrollHeight;
    }
    async function send(mode, quick = "") {
      if (sending || locked() || stopping) return;
      const input = $(".ms-editor textarea");
      const resume = mode === "resume", prompt = resume ? "" : quick || input.value.trim();
      const files = quick || resume ? [] : draft.attachments;
      if (!resume && !prompt && !files.length) return;
      if (mode === "send" && !offline() && active(s) && !s.questionInfo?.nativeInteraction) {
        const inject = s.capabilities?.steering === "inject";
        const choice = (action, symbol, name, detail, shortcut) => button(action, `${tile(symbol)}<div><strong>${name}</strong><small>${detail}</small></div><kbd>${shortcut}</kbd>`, "ms-choice", `data-quick="${esc(quick)}"`);
        sheet("发送方式", hint("clock", provider(s) + " " + statusLabel()) + `<div class="ms-card">${inject ?
          choice("inject", "steer", "插话", "立即将这条消息送入当前轮", "↵ 发送") :
          choice("immediate", "steer", "打断并立即发送", "停止当前轮后立即发送", "⌘↵ 发送")}
          ${choice("queue", "queue", "排队", "本轮结束后按顺序发送", inject ? "⌘↵ 排队" : "↵ 排队")}</div>`);
        return;
      }
      const body = { sessionId: id, clientMessageId: messageId(), type: resume ? "resume" : "send", prompt, attachments: files,
        immediate: mode === "immediate", ...(mode === "queue" || offline() ? { queue: true } : {}), ...options };
      sending = true;
      updateAction();
      try {
        const store = () => savePending([...pending(), { time: Date.now(), body }]);
        if (offline() || pending().length) {
          store();
          void flush();
        } else {
          try { await deliver(body); }
          catch (error) {
            if (error.status || !M.me || resume) throw error;
            store();
          }
        }
        if (!quick && !resume) {
          if (input.value.trim() === prompt) { input.value = ""; input.style.height = ""; }
          draft.attachments = [];
          draft.attachmentCountError = false;
          drawPhotos();
        }
        draft.edited = false;
        render(true);
      } finally { sending = false; updateAction(); }
    }
    async function respond(btn, action) {
      const card = btn.closest("fieldset");
      const approvalId = card.dataset.approval;
      const other = action === "submit-other";
      const text = (other ? card.querySelector("textarea").value : btn.textContent).trim();
      if (other && !text) { card.querySelector("textarea").focus(); return; }
      card.disabled = true;
      try {
        if (action === "approve") await command(id, "approve", { approvalId, decision: btn.dataset.value });
        else if (action === "submit" || action === "cancel") await command(id, "respond", { approvalId, decision: action, answers: action === "submit" ? nativeAnswers(card) : {} });
        else await post("/reply", { id, questionTurnId: s.activeTurnId || turn()?.turnId, prompt: text, choice: other ? "其它" : text, clientMessageId: messageId() });
      } catch (error) { card.disabled = false; throw error; }
    }
    async function handle(btn) {
      const action = btn.dataset.ms;
      if (action === "menu" || action === "dismiss" || openMenu) {
        openMenu = action === "menu" && !openMenu;
        put($(".ms-head"), header());
        put($(".ms-pop"), openMenu ? menu() : "");
        if (["menu", "dismiss"].includes(action)) return;
      }
      if (action === "back") return M.back();
      if (action === "live") return M.go("#/task/" + encodeURIComponent(runId() || id) + "?view=live");
      if (action === "task") return M.go("#/task/" + encodeURIComponent(runId() || id));
      if (action === "details") return details();
      if (action === "link" || action === "copy") return copy(action === "link" ? location.href : id);
      if (action === "zoom") return sheet("图片", `<img class="ms-zoom" src="${esc(btn.dataset.fullSrc)}" alt="">`);
      if (action === "usage") return context(!!btn.closest(".ms-choice"));
      if (locked()) return;
      if (action === "settings") return settings();
      if (["provider", "model", "effort", "permissionMode", "fast"].includes(action)) return picker(action);
      if (action === "toggle-fast") { selectOption("fast", !options.fast); return picker("fast"); }
      if (action === "pick") { selectOption(btn.dataset.key, btn.dataset.value); return settings(); }
      if (action === "camera" || action === "album") return $(action === "camera" ? "[capture]" : "[multiple]").click();
      if (action === "quick") return send(btn.textContent === "继续" && s.status === "interrupted" ? "resume" : "send", btn.textContent);
      if (["send", "resume", "inject", "queue", "immediate"].includes(action)) {
        closeSheet?.();
        return send(action, btn.dataset.quick);
      }
      if (offline()) return;
      if (action === "other") {
        const field = btn.closest("fieldset").querySelector(".ms-other");
        field.hidden = !field.hidden;
        if (!field.hidden) field.querySelector("textarea").focus();
        return;
      }
      if (["answer", "submit-other", "approve", "submit", "cancel"].includes(action)) return respond(btn, action);
      if (action === "complete" || action === "reopen") {
        const data = await post("/run/" + action, { runId: runId() });
        runs = [data.run, ...runs.filter(r => r.runId !== data.run.runId)];
        render();
        return;
      }
      if (action === "rename") return recordSheet(action);
      if (action === "save") {
        const panel = btn.closest(".ms-panel"), targetId = panel.dataset.target, text = panel.querySelector("textarea").value.trim();
        closeSheet();
        return targetId ? command(id, "queue-edit", { targetId, prompt: text }) : command(id, "session-rename", { title: text });
      }
      if (action === "pin" || action === "archive") return command(id, "session-" + action, { value: !(action === "pin" ? s.pinned : s.archived) });
      if (action.startsWith("queue-")) {
        const targetId = btn.closest("[data-target]").dataset.target;
        if (action === "queue-edit") return recordSheet(action, targetId);
        return command(id, action, { targetId });
      }
      if (action === "stop" && !stopping) {
        stopping = Date.now();
        render(true);
        try { await command(id, "stop"); }
        catch (error) { stopping = null; render(); throw error; }
      }
    }
    function onClick(event) {
      const remove = event.target.closest("[data-remove-attachment]");
      if (remove) {
        draft.attachments = draft.attachments.filter(a => a.id !== remove.dataset.removeAttachment);
        draft.attachmentCountError = false;
        return drawPhotos();
      }
      const plan = event.target.closest(".plan-card > summary");
      if (plan) expandedPlans.add(plan.parentElement.dataset.preserve);
      const btn = event.target.closest("[data-ms], [data-attachment-image]");
      if (!btn || btn.matches(":disabled")) return;
      if (btn.hasAttribute("data-attachment-image")) btn.dataset.ms = "zoom";
      handle(btn).catch(error => feedback(error.message));
    }
    const errors = new Set();
    function update(next) {
      const first = !s;
      joined = next.status === "running" && (s?.status === "starting" || joined && next.activeTurnId === s.activeTurnId && !next.turns.at(-1)?.steps?.length);
      s = next;
      lastSync = Date.now();
      if (!active(s)) { stopping = null; delivered = 0; }
      if (s.status === "interrupting") stopping ||= Date.now();
      if (!draft.edited) {
        options = { model: s.requestedModel ?? s.model ?? "", effort: s.requestedEffort ?? s.effort ?? "" };
        if (s.runMode !== "direct") options.permissionMode = permission(s.sessionPermissionMode || s.permissionMode)[0];
        if (canFast()) options.fast = !!s.fast;
      }
      for (const c of s.commands || []) {
        if (!["rejected", "unknown"].includes(c.status) || errors.has(c.clientMessageId)) continue;
        errors.add(c.clientMessageId);
        if (first) continue;
        if (c.commandType === "stop") stopping = null;
        if (c.content?.approvalId) {
          const field = $(`[data-approval="${CSS.escape(c.content.approvalId)}"]`);
          if (field) field.disabled = locked() || offline();
        }
        feedback(c.error || "操作未确认");
      }
      if (first && !locked()) {
        catalog().catch(e => feedback(e.message));
        M.api("/providers").then(data => { providers = data.providers; }).catch(e => feedback(e.message));
      }
      render(first);
    }
    function onEvent(type, data) {
      if (type === "list") {
        runs = data.snapshot.runs || [];
        if (s) render();
      } else if (type === "projection" && data.sessionId === id) {
        const old = data.reset ? {} : s;
        const turns = new Map((old?.turns || []).map(t => [t.turnId, t]));
        for (const t of data.turns) turns.set(t.turnId, t);
        update({ ...old, ...data.patch, turns: data.turnOrder.map(key => turns.get(key)).filter(Boolean) });
      }
    }
    el.classList.add("ms-session");
    el.innerHTML = `<header class="ms-head">${button("back", icon("back"), "", 'aria-label="返回"')}正在载入会话…</header>
      <div class="ms-body"><div class="ms-notice" role="status"></div><main class="ms-log"><div class="ms-history-list"></div><div class="ms-requests"></div><div class="ms-tailcards"></div></main>
      <footer><div class="ms-status"></div><div class="ms-compose"></div></footer><div class="ms-pop" data-ms="dismiss"></div></div>`;
    el.onclick = onClick;
    el.addEventListener("toggle", event => {
      const group = event.target;
      if (group.matches(".ms-past[open]") && group.closest("article") === $(".ms-history-list").lastElementChild) {
        const log = $(".ms-log");
        log.scrollTop = Math.min(log.scrollHeight - log.clientHeight, log.scrollTop + group.getBoundingClientRect().top - log.getBoundingClientRect().top - 12);
      }
    }, true);
    el.onchange = event => { if (event.target.matches("[data-source]")) photos(event.target).catch(e => feedback(e.message)); };
    el.oninput = event => {
      if (event.target.matches(".ms-editor textarea")) {
        event.target.style.height = "auto";
        event.target.style.height = event.target.scrollHeight + "px";
        updateAction();
      }
    };
    const close = M.stream({ sessionIds: id, source: "bridge", workspace: "1" }, onEvent);
    M.api("/session?" + new URLSearchParams({ id })).then(data => {
      if (!s && el.isConnected) update(data.session);
    }).catch(error => {
      if (!s && el.isConnected) put($(".ms-head"), button("back", icon("back")) + esc(error.message));
    });
    const ticker = setInterval(() => {
      if (offline()) return;
      for (const time of el.querySelectorAll("[data-ms-start]")) time.textContent = fmtDuration(Date.now() - Number(time.dataset.msStart));
    }, 1000);
    void flush();
    return {
      id,
      connectionChanged() { if (M.me) { delivered = 0; render(); } },
      received(count) {
        delivered = count;
        render(true);
        clearTimeout(receivedTimer);
        receivedTimer = setTimeout(() => { delivered = 0; render(); }, 5000);
      },
      unmount() { close(); clearInterval(ticker); clearTimeout(receivedTimer); clearTimeout(catalogTimer); closeSheet?.(); },
    };
  }
  M.registerPage("session", {
    mount(el, { sessionId }) { page = sessionPage(el, sessionId); },
    unmount() { page.unmount(); page = null; },
  });
})();
