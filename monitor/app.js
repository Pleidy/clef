(() => {
  const PERMISSIONS = [["ask", "请求批准", "编辑外部文件或使用互联网时始终询问", "shield"], ["auto-review", "帮我批准", "仅对检测到的风险操作请求批准", "shield"], ["full-access", "完全访问权限", "可不受限地访问互联网和电脑上的文件", "bolt"]];
  const permissionId = (value) => ({ auto: "ask", "read-only": "ask", "accept-edits": "ask", turbo: "full-access" })[value] || value || "ask";
  const permissionLabel = (value) => PERMISSIONS.find(([id]) => id === permissionId(value))?.[1] || "请求批准";
  const permissionDescription = (value) => PERMISSIONS.find(([id]) => id === permissionId(value))?.[2] || "";
  const permissionStamp = (session) => `${permissionLabel(session.sessionPermissionMode || session.permissionMode)} · ${session.permissionSource === "explicit" ? "本次指定" : "设置默认"}`;
  const FAST_POLL_MS = 5000;
  const IDLE_POLL_MS = 15000;
  const HIDDEN_POLL_MS = 15000;
  const BG_LIST_SYNC_MS = 5000;
  const WIDE_BREAKPOINT = 900;

  const $ = (id) => document.getElementById(id);
  const Attachments = window.ClefAttachments ?? {
    busy: () => false,
    bubbleMarkup: () => ({ images: "", files: "" }),
    draftMarkup: () => "",
    statusMarkup: () => "",
  };
  const BRIDGE_TOKEN = document.querySelector('meta[name="bridge-token"]')?.getAttribute("content") || "";
  const isSidecarHost = Boolean(window.sidecar);
  const rawSearch = (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === "string" && window.__ANTIGRAVITY_SIDECAR_SEARCH__)
    ? (window.__ANTIGRAVITY_SIDECAR_SEARCH__.startsWith("?") ? window.__ANTIGRAVITY_SIDECAR_SEARCH__ : `?${window.__ANTIGRAVITY_SIDECAR_SEARCH__}`)
    : location.search;
  const urlParams = new URLSearchParams(rawSearch);

  function apiPost(url, jsonBody, { signal } = {}) {
    const headers = {};
    if (BRIDGE_TOKEN) headers["X-Bridge-Token"] = BRIDGE_TOKEN;
    const opts = { method: "POST", headers, ...(signal && { signal }) };
    if (jsonBody !== undefined) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(jsonBody);
    }
    if (isSidecarHost && typeof window.sidecar?.fetch === "function") {
      return window.sidecar.fetch(url, opts);
    }
    return fetch(url, opts);
  }
  const terminalPanel = window.ClefTerminalPanel?.({ apiPost, root: $("terminal-panel"), esc, onLayout: () => { if (state.autoFollow) scrollToBottom(false); } });
  const turnGit = window.ClefTurnGit?.({ apiPost, esc, providerMark, render, openExternal: terminalPanel?.openExternal,
    findTurn(sessionId, turnId) {
      const session = getSessionById(sessionId);
      const turn = session?.focusedTurn?.turnId === turnId ? session.focusedTurn : session?.turns?.find((item) => item.turnId === turnId);
      if (turn) return { session, turn };
    } });
  const nativeHandler = window.webkit?.messageHandlers?.agentBridge;
  const isDesktop = Boolean(nativeHandler);
  let infoVersionTimer = null;
  function desktopFeedback(text) {
    const el = $("desktop-feedback");
    el.textContent = text;
    el.classList.remove("hidden");
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.add("hidden"), 4000);
  }
  const unsupportedDesktopActions = new Set(), automaticDesktopCalls = new Map();
  const automaticDesktopActions = new Set(["getWindowState", "updateBadge", "notify", "getLaunchAtLogin"]);
  async function desktopCall(action, args = {}) {
    if (!nativeHandler) return null;
    const automatic = automaticDesktopActions.has(action);
    const unsupportedMessage = "桌面应用版本较旧，请更新 Clef 应用";
    if (unsupportedDesktopActions.has(action)) { if (!automatic) desktopFeedback(unsupportedMessage); return null; }
    if (automaticDesktopCalls.has(action)) {
      const result = await automaticDesktopCalls.get(action);
      if (unsupportedDesktopActions.has(action) || ["getWindowState", "getLaunchAtLogin"].includes(action)) return result;
      // Distinct notifications and badge updates still need their own payload.
    }
    const call = (async () => {
      try { return await nativeHandler.postMessage({ action, ...args }); }
      catch (error) {
        const message = String(error.message || error);
        const unsupported = /未知操作|不允许的字段|unknown action|unsupported|not supported|unrecognized/i.test(message);
        if (unsupported) unsupportedDesktopActions.add(action);
        if (!automatic) desktopFeedback(unsupported ? unsupportedMessage : `操作未完成：${message}`);
        return null;
      }
    })();
    if (automatic) automaticDesktopCalls.set(action, call);
    try { return await call; } finally { automaticDesktopCalls.delete(action); }
  }
  function syncDesktop(data) {
    if (!data.desktop) return;
    const info = data.desktop;
    if (isDesktop) desktopCall("updateBadge", { running: info.running, waitingHigh: info.waitingHigh });
    void notifyAttention(info);
  }
  const sidecarConvId = (typeof window.sidecar?.conversationId === "string" && window.sidecar.conversationId.trim()) || "";
  const explicitMasterId = urlParams.get("masterSessionId") || "";
  const initialMasterId = explicitMasterId || sidecarConvId;
  const initialSessionId = urlParams.get("sessionId") || "";

  const DEFAULT_CATALOG = {};
  const DEFAULT_SETTINGS = { workspaceConflictPolicy: "queue", customProviders: [], providers: {} };
  let standaloneFiles, conversationSearch;
  function loadHistoryView() {
    try { return globalThis.localStorage?.getItem("clef.historyView") === "compact" ? "compact" : "detailed"; } catch { return "detailed"; }
  }

  function loadSidebarCollapsed() {
    try { return globalThis.localStorage?.getItem("clef.sidebarCollapsed") === "1"; } catch { return false; }
  }
  function saveSidebarCollapsed(val) {
    try { globalThis.localStorage?.setItem("clef.sidebarCollapsed", val ? "1" : "0"); } catch {}
  }

  function loadSidebarLayout() {
    try {
      const saved = JSON.parse(globalThis.localStorage?.getItem("clef.sidebarLayout") || "{}");
      return { mode: saved.mode === "project" ? "project" : "time", collapsedProjects: new Set(saved.collapsedProjects) };
    } catch { return { mode: "time", collapsedProjects: new Set() }; }
  }
  function saveSidebarLayout() {
    const { mode, collapsedProjects } = state.sidebarLayout;
    try { globalThis.localStorage?.setItem("clef.sidebarLayout", JSON.stringify({ mode, collapsedProjects: [...collapsedProjects] })); } catch {}
  }
  function loadChildTakeovers() {
    try { return new Set(JSON.parse(globalThis.localStorage?.getItem("clef.childTakeovers") || "[]")); } catch { return new Set(); }
  }

  const TASK_STATUS_LABELS = { running: "进行中", attention: "需要你处理", done: "已完成", archived: "已归档" };
  const SIDEBAR_FILTER_DEFAULTS = { source: "bridge", provider: "all", status: "all" };
  const SIDEBAR_LIST_STATUS = "any";
  function loadSidebarFilters() {
    let stored = {};
    try { stored = JSON.parse(globalThis.localStorage?.getItem("clef.sidebarFilters") || "{}") || {}; } catch {}
    const values = { ...SIDEBAR_FILTER_DEFAULTS };
    for (const key of Object.keys(values)) values[key] = urlParams.get(key) ?? stored[key] ?? values[key];
    if (!["bridge", "native", "all"].includes(values.source)) values.source = "bridge";
    if (values.status === "active") values.status = "running";
    if (values.status === "history") values.status = "done";
    if (!Object.hasOwn(TASK_STATUS_LABELS, values.status)) values.status = "all";
    if (typeof values.provider !== "string" || !values.provider) values.provider = "all";
    return values;
  }
  function saveSidebarFilters() {
    try { globalThis.localStorage?.setItem("clef.sidebarFilters", JSON.stringify({ source: state.source, provider: state.provider, status: state.statusFilter })); } catch {}
  }
  function loadNewSessionLastUsed() {
    try {
      const last = JSON.parse(globalThis.localStorage?.getItem("clef.newSession.lastUsed") || "{}") || {};
      if (/(?:^|\/)\.clef\/worktrees(?:\/|$)/.test(last.cwd || "")) last.cwd = "";
      return last;
    } catch { return {}; }
  }
  const initialFilters = loadSidebarFilters();
  const newSessionLastUsed = loadNewSessionLastUsed();

  const state = {
    masterSessionId: initialMasterId,
    scope: initialMasterId ? "current" : "all",
    statusFilter: initialFilters.status,
    provider: initialFilters.provider,
    source: initialFilters.source,
    filtersOpen: false,
    search: "",
    listEtag: "",
    snapshot: null,
    selectedId: initialSessionId || null,
    detailEtag: "",
    detailSession: null,
    detailTurnId: "",
    hubDetails: {}, hubDetailRequests: new Set(), hubRuns: {}, hubSteps: {},
    worktreeFeedback: {},
    lastListPollAtMs: 0,
    menuOpen: false,
    userBackedOut: false,
    sidecarFallbackChecked: false,
    followChainLatest: true,
    initialSelectionResolved: false,
    lastFilterKey: "",
    viewMode: "single", livePanes: [], hubZoom: loadHubZoom(),
    canvas: "detail", // "detail" | "new" | "settings"
    settings: DEFAULT_SETTINGS,
    catalog: DEFAULT_CATALOG,
    modelCatalog: {},
    cliAuth: {},
    cliAuthEpoch: {},
    cliVersions: {},
    updater: null,
    updaterChecking: false,
    updaterApplying: false,
    updaterError: "",
    settingsTab: "providers", settingsDirty: false, settingsSaved: "", settingsDetail: "", cliPanel: null, cliDialogOpen: false, cliTasks: [], cliLatest: {}, cliChecking: new Set(), cliLatestChecking: new Set(), cliDetectAll: null,
    providers: [], installProviders: [], installActivation: "", protocols: [], providerTemplates: [], newChoice: "", newSessionStarting: false,
    newNoProject: newSessionLastUsed.noProject === true, newAttachmentDraft: { attachments: [] }, renaming: "", renameValue: "",
    newDirectoryInfo: null, newSessionInitialized: false, newMenu: "", settingsReturnCanvas: "detail",
    newLastUsed: newSessionLastUsed, newModelsByChoice: { ...newSessionLastUsed.modelsByChoice },
    settingsLoaded: false,
    metaMoreOpen: false,
    sidebarCollapsed: loadSidebarCollapsed(),
    sidebarLayout: loadSidebarLayout(),
    expandedProjects: new Set(),
    childTakeovers: loadChildTakeovers(),
    historyView: loadHistoryView(),
    logDrawerOpen: false,
    logText: "",
    autoFollow: true,
    expandedActions: new Set(),
    expandedGroups: new Set(),
    expandedTurns: new Set(),
    expandedPrompts: new Set(),
    timer: null,
    tickTimer: null,
    listInFlight: false,
    listPendingForce: false,
    stopping: {}, stopAfterAccept: {}, seenControlErrors: new Set(), stopCooldown: {}, seenStatuses: {}, pendingCommands: {}, diffCache: {}, expandedDiffs: new Set(), openDiffCards: new Set(), openDiffFiles: new Set(), pendingFork: "", streamConnected: false, sessionStream: null, streamKey: "", streamSessions: {},
    detailInFlight: false,
    detailInFlightId: null,
    detailReqSeq: 0,
    queuedEdits: {}, composerDrafts: {}, composerMenu: "", restoreDetailScroll: "", newFast: false,
    newReferenceDraft: {},
    integrationChanging: false,
  };

  function isWideScreen() {
    return window.innerWidth >= WIDE_BREAKPOINT;
  }

  function esc(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function formatDuration(ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
    if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
    const sec = Math.round(ms / 1000);
    if (sec < 60) return `${sec}秒`;
    if (sec < 3600) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return `${m}分 ${s}秒`;
    }
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${h}小时 ${m}分 ${s}秒`;
  }

  function formatRelativeTime(tsMs) {
    if (!tsMs) return "";
    const diff = Math.max(0, Date.now() - tsMs);
    if (diff < 10000) return "刚刚";
    if (diff < 60000) return `${Math.floor(diff / 1000)}秒前`;
    if (diff < 3600000) return `${Math.floor(diff / 60000)}分钟前`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}小时前`;
    const d = new Date(tsMs);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function formatCompactActionLabel(label, maxLen = 72) {
    let text = String(label || "").trim();
    if (!text) return "";
    text = text.replace(/^(执行命令|正在执行命令):\s*\/bin\/(?:ba|z)?sh\s+-lc\s+(['"]?)/, "$1: ");
    text = text.replace(/['"]$/, "").replace(/\s+/g, " ").trim();
    return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
  }

  function questionDetails(s) {
    const info = s.questionInfo || {};
    let body = info.question || "";
    if (typeof body === "object") return { ...info, ...body };
    body = String(body).replace(/^[\s\S]*?<agent_bridge_question[^>]*>([\s\S]*?)<\/agent_bridge_question>[\s\S]*$/i, "$1").replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
    if (/^[{\[]/.test(body)) {
      try { return { ...info, ...JSON.parse(body) }; }
      catch {
        const question = body.match(/"question"\s*:\s*"([\s\S]*?)"\s*(?:,\s*"(?:options|impact|risk)"|\s*})/)?.[1];
        const options = body.match(/"options"\s*:\s*\[([\s\S]*?)\]/)?.[1];
        return { ...info, question: question || body.replace(/"(?:question|options|impact|risk)"\s*:/g, "").replace(/[{}\[\]"]/g, "").trim(), options: options ? [...options.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((m) => m[1]) : info.options || [] };
      }
    }
    return { ...info, question: body };
  }

  const questionDrafts = new Map();
  function renderQuestionChoices(session, buttons = null) {
    if (session.legacy || session.readonlyNative || session.status !== "waiting_input") return "";
    const q = questionDetails(session), turnId = session.activeTurnId || session.turns?.at(-1)?.turnId || "";
    const key = `${session.sessionId}:${turnId}`, draft = questionDrafts.get(key);
    const choices = buttons || (q.options || []).map((option, i) => ({ label: option, reply: option, primary: i === 0 }));
    return `<div class="question-choices" data-id="${esc(session.sessionId)}" data-question-turn="${esc(turnId)}"><div class="alert-quick-row">${choices.map((btn) => `<button type="button" class="quick-reply-btn ${btn.primary ? "primary" : ""}" data-action="quick-reply" data-question-choice="1" data-reply="${esc(btn.reply)}"${btn.permissionMode ? ` data-permission-mode="${esc(btn.permissionMode)}"` : ""}${btn.title ? ` title="${esc(btn.title)}"` : ""}>${esc(btn.label)}</button>`).join("")}<button type="button" class="quick-reply-btn" data-action="question-other" aria-expanded="${Boolean(draft)}">其它</button></div><div class="question-other-form ${draft ? "" : "hidden"}"><label>你的选择或需求<textarea rows="2" data-question-text placeholder="输入你的选择或具体需求…">${esc(draft?.text || "")}</textarea></label><button type="button" class="quick-reply-btn primary" data-action="question-submit-other">按此需求继续</button></div><p class="question-choice-feedback" role="status"></p></div>`;
  }

  async function sendQuestionChoice(button) {
    const controls = button.closest(".question-choices");
    if (!controls || controls.dataset.sending === "1") return;
    const other = button.dataset.action === "question-submit-other";
    const text = (other ? controls.querySelector("textarea")?.value : button.dataset.reply || "").trim();
    if (!text) { controls.querySelector("textarea")?.focus(); return; }
    const feedback = controls.querySelector(".question-choice-feedback");
    controls.dataset.sending = "1";
    for (const item of controls.querySelectorAll("button")) item.disabled = true;
    try {
      const response = await apiPost("/api/reply", { id: controls.dataset.id, prompt: text, choice: other ? "其它" : text,
        ...(controls.dataset.questionTurn ? { questionTurnId: controls.dataset.questionTurn } : {}),
        ...(button.dataset.permissionMode ? { permissionMode: button.dataset.permissionMode } : {}) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "续接发送失败");
      feedback.textContent = `用户已选择：${text}，已告知主会话`;
      questionDrafts.delete(`${controls.dataset.id}:${controls.dataset.questionTurn}`);
      state.detailEtag = ""; state.listEtag = ""; invalidatePanes();
      void poll(true);
    } catch (error) {
      feedback.textContent = error.message;
      controls.dataset.sending = "";
      for (const item of controls.querySelectorAll("button")) item.disabled = false;
    }
  }

  function formatSummaryStatus(s) {
    if (s.status === "queued") return s.queueInfo?.reason === "dispatch" ? "排队等待树内并发名额" : "排队等待工作区释放";
    if (s.status === "waiting_input") {
      return needsUserInput(s)
        ? `待用户确认：${formatCompactActionLabel(questionDetails(s).question, 44)}`
        : `待主会话确认：${formatCompactActionLabel(questionDetails(s).question, 44)}`;
    }
    const cs = s.currentStep;
    if (isBusySession(s)) {
      return runStatusLabel(cs, s);
    }
    const bits = [];
    if (s.project && s.project !== "无") bits.push(s.project);
    if (s.model) bits.push(s.effort ? `${s.model} ${s.effort}` : s.model);
    if (s.totalTurns > 0) bits.push(`${s.totalTurns} 轮`);
    if (s.deniedCount > 0) bits.push(`被拒 ${s.deniedCount}`);
    return bits.join(" · ") || (cs?.label || "已完成");
  }

  function formatCommandActionLabel(step, isRunning) {
    const raw = String(step.detail || step.label || "")
      .replace(/^执行命令:\s*|^正在执行命令:\s*/, "")
      .trim();
    const unwrapped = raw
      .replace(/^\/bin\/(?:ba|z)?sh\s+-lc\s+/, "")
      .replace(/^(['"])([\s\S]*)\1$/, "$2")
      .trim();
    const isComplex = unwrapped.includes("\n") || /<<['"]?[A-Za-z0-9_]+/.test(unwrapped) || unwrapped.length > 74;
    if (isRunning) return isComplex ? "正在运行命令…" : `正在运行 ${unwrapped}`;
    return isComplex ? "运行了命令" : `已运行 ${unwrapped}`;
  }

  function renderTurnTime(startMs) {
    return startMs ? `<small class="live-turn-time" data-turn-start="${startMs}">本轮已用 ${formatChatDuration(Date.now() - startMs)}</small>` : "";
  }

  function renderLiveStatusRow(cs, session = {}, turnStartedAtMs = session.turnStartedAtMs) {
    const label = runStatusLabel(cs, session);
    const startedAtMs = (label === "正在思考" ? runningReasoning(cs, session) : cs)?.startedAtMs;
    const time = startedAtMs && label !== "正在启动" ? `<span class="live-status-sep">·</span><span class="live-status-time live-elapsed" data-clock="chat" data-start="${startedAtMs}">${formatChatDuration(Date.now() - startedAtMs)}</span>` : "";
    return `<span class="live-pulse-dot"></span><span class="live-status-main">${esc(label)}</span>${time}${renderTurnTime(turnStartedAtMs)}`;
  }

  // ==================== MARKDOWN & IMAGES ====================

  const turnContent = window.createClefTurnContent?.(esc) ?? {
    renderFenced: (text, _key, renderProse) => renderProse(text),
    renderPlan: () => "",
    revealCodeHit() {},
    searchHits: () => [],
  };

  function resolveImageSrc(rawSrc, sessionId) {
    const s = String(rawSrc || "").trim();
    if (!s) return "";
    if (/^data:image\/(?:png|jpeg|jpg|webp|gif|bmp|avif);base64,/i.test(s)) return s;
    if (/^https?:\/\//i.test(s)) return s;
    if (!sessionId) return "";
    const cleanPath = s.replace(/^file:\/\//i, "");
    return `/api/image?sessionId=${encodeURIComponent(sessionId)}&path=${encodeURIComponent(cleanPath)}`;
  }

  function imageSrc(image, sessionId) {
    return image?.kind === "nativeClaudeImage"
      ? `/api/native-image?${new URLSearchParams({ sessionId, uuid: image.uuid, idx: String(image.idx) })}`
      : resolveImageSrc(image?.dataUrl || image?.path || "", sessionId);
  }

  function renderMarkdown(raw, sessionId, key) {
    return turnContent.renderFenced(String(raw || "").trim(), key, (part) => renderProseBlocks(part, sessionId));
  }

  function renderAssistantMarkdown(raw, sessionId, key, live = false) {
    const text = String(raw || "");
    const plain = live && !/<agent_bridge_question\b/i.test(text);
    return turnContent.renderFenced(live ? text : text.trim(), key, (prose) => {
      if (plain) return esc(prose);
      return prose.split(/(<agent_bridge_question\b[^>]*>[\s\S]*?<\/agent_bridge_question>)/gi).map((part) => {
        const match = part.match(/^<agent_bridge_question\b[^>]*>([\s\S]*?)<\/agent_bridge_question>$/i);
        if (!match) return renderProseBlocks(part.trim(), sessionId);
        let info;
        try { info = JSON.parse(match[1]); }
        catch { info = { question: match[1] }; }
        const question = questionDetails({ questionInfo: info });
        return `<div class="bridge-question-summary"><strong>${esc(question.question)}</strong>${question.options?.length ? `<ol>${question.options.map((option) => `<li>${esc(option)}</li>`).join("")}</ol>` : ""}</div>`;
      }).join("");
    });
  }

  function renderAssistantReply(raw, sessionId, key) {
    return `<div class="flow-prose" data-preserve="${esc(key)}">${renderAssistantMarkdown(raw, sessionId, key)}</div>`;
  }

  function renderInline(line, sessionId = state.selectedId || "") {
    const segments = String(line || "").split(/(`[^`]+`)/g);
    return segments
      .map((seg) => {
        if (seg.startsWith("`") && seg.endsWith("`") && seg.length >= 2) {
          const path = seg.slice(1, -1);
          return isLocalImage(path) ? imagePreviewLink(path, path, sessionId) : `<code>${esc(path)}</code>`;
        }
        // Replace Markdown images ![alt](src) before links [label](href)
        const imgTokens = [];
        const withImgs = esc(seg).replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, rawHref) => {
          const href = rawHref.replaceAll("&amp;", "&");
          const src = resolveImageSrc(href, sessionId);
          if (!src) return `![${alt}](${rawHref})`;
          const cleanPath = href.replace(/^file:\/\//i, "");
          const cap = alt || cleanPath.split("/").pop() || "图片";
          const idx = imgTokens.length;
          imgTokens.push(
            `<figure class="md-img-wrap"><img class="md-img" src="${esc(src)}" alt="${esc(cap)}" loading="lazy" data-action="zoom-image" data-full-src="${esc(src)}" data-caption="${esc(cleanPath)}" data-path="${esc(/^https?:|^data:/i.test(href) ? "" : cleanPath)}" /><div class="md-img-fallback">图片已清理或无法加载：${esc(cap)}</div><figcaption class="md-img-caption">${esc(cap)}</figcaption></figure>`
          );
          return `\u0000IMG${idx}\u0000`;
        });
        const linkTokens = [];
        const keepLink = (html) => { const idx = linkTokens.push(html) - 1; return `\u0000LINK${idx}\u0000`; };
        const linked = withImgs
          .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, rawHref) => {
            const href = rawHref.replaceAll("&amp;", "&");
            const deepLink = href.match(/^(?:clef|agentbridge):\/\/session\/([0-9a-fA-F-]{8,64})$/);
            if (deepLink) return keepLink(`<button type="button" class="md-file-link" data-action="select" data-id="${esc(deepLink[1])}">${label}</button>`);
            if (/^https?:\/\//i.test(href)) {
              return keepLink(`<a class="md-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
            }
            const cleanPath = href.replace(/^file:\/\//i, "");
            if (isLocalImage(cleanPath)) return keepLink(imagePreviewLink(cleanPath, label.replaceAll("&amp;", "&"), sessionId));
            return keepLink(`<button type="button" class="md-file-link" data-action="copy" data-text="${esc(cleanPath)}" title="点击复制路径: ${esc(cleanPath)}">${label}</button>`);
          })
          .replace(/(?:clef|agentbridge):\/\/session\/([0-9a-fA-F-]{8,64})(?![A-Za-z0-9/_?#%.-])/g,
            (_, id) => keepLink(`<button type="button" class="md-file-link" data-action="select" data-id="${esc(id)}">桌面端打开</button>`))
          .replace(/(^|[\s(（])((?:file:\/\/|\/|\.\.?\/)?[^\s`<>"'，。；：！？()（）]+\.(?:png|jpe?g|webp|gif|bmp|avif))(?=$|[\s,，。；：！？)）])/gim, (_, space, path) => space + keepLink(imagePreviewLink(path.replaceAll("&amp;", "&"), path.replaceAll("&amp;", "&"), sessionId)))
          .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
          .replace(/\u0000LINK(\d+)\u0000/g, (_, idx) => linkTokens[Number(idx)] || "");
        return linked.replace(/\u0000IMG(\d+)\u0000/g, (_, idx) => imgTokens[Number(idx)] || "");
      })
      .join("");
  }

  function splitTableRow(line) {
    const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
    return trimmed.split("|").map((c) => c.trim());
  }

  function isTableSepLine(line) {
    const t = line.trim();
    if (!t.includes("|") || !t.includes("-")) return false;
    return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(t);
  }

  function parseTableAlignments(sepLine) {
    return splitTableRow(sepLine).map((cell) => {
      if (cell.startsWith(":") && cell.endsWith(":")) return "center";
      if (cell.endsWith(":")) return "right";
      return "left";
    });
  }

  function renderProseBlocks(prose, sessionId = state.selectedId || "") {
    const lines = prose.split("\n");
    let out = "";
    let listType = null;
    let para = [];
    const flush = () => {
      if (!para.length) return;
      out += `<p>${para.map((l) => renderInline(l, sessionId)).join("<br>")}</p>`;
      para = [];
    };
    const closeList = () => {
      if (!listType) return;
      out += `</${listType}>`;
      listType = null;
    };
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t) { flush(); closeList(); continue; }

      if (t.includes("|") && i + 1 < lines.length && isTableSepLine(lines[i + 1])) {
        flush();
        closeList();
        const headers = splitTableRow(t);
        const aligns = parseTableAlignments(lines[i + 1]);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim().includes("|") && !/^#{1,4}\s/.test(lines[i].trim())) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        i -= 1;
        const thHtml = headers
          .map((h, idx) => `<th style="text-align:${aligns[idx] || "left"}">${renderInline(h, sessionId)}</th>`)
          .join("");
        const trHtml = rows
          .map(
            (r) =>
              `<tr>${headers
                .map((_, idx) => `<td style="text-align:${aligns[idx] || "left"}">${renderInline(r[idx] ?? "", sessionId)}</td>`)
                .join("")}</tr>`
          )
          .join("");
        out += `<div class="md-table-wrap"><table class="md-table"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`;
        continue;
      }

      const hm = t.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        flush();
        closeList();
        const lvl = hm[1].length;
        out += `<h${lvl} class="md-h${lvl}">${renderInline(hm[2], sessionId)}</h${lvl}>`;
        continue;
      }
      const ul = t.match(/^[-*•]\s+(.+)$/);
      const ol = t.match(/^\d+[.)、]\s*(.+)$/);
      if (ul) {
        flush();
        if (listType !== "ul") { closeList(); out += "<ul>"; listType = "ul"; }
        out += `<li>${renderInline(ul[1], sessionId)}</li>`;
      } else if (ol) {
        flush();
        if (listType !== "ol") { closeList(); out += "<ol>"; listType = "ol"; }
        out += `<li>${renderInline(ol[1], sessionId)}</li>`;
      } else {
        closeList();
        para.push(t);
      }
    }
    flush();
    closeList();
    return out;
  }

  function actionIconSvg(kind) {
    if (kind === "commandExecution") {
      return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2.4"/><path d="M5 6.2L7.2 8 5 9.8M8.6 9.8H11"/></svg>';
    }
    if (kind === "fileChange") {
      return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5H4.2A1.2 1.2 0 0 0 3 3.7v8.6a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2V6L9.5 2.5z"/><path d="M9.5 2.5V6H13"/></svg>';
    }
    if (kind === "imageView") {
      return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><circle cx="5.7" cy="6" r="1.1"/><path d="M2.5 11.5l3.2-3 2.4 2.2 2.1-2 3.3 2.8"/></svg>';
    }
    if (kind === "deniedAction") {
      return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="5.5"/><path d="M4.2 4.2l7.6 7.6"/></svg>';
    }
    return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><rect x="2.5" y="2.5" width="11" height="11" rx="2.4"/><circle cx="8" cy="8" r="1.4"/></svg>';
  }

  function groupIconSvg() {
    return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M5.5 5.5H4a1.5 1.5 0 1 1 1.5-1.5v8A1.5 1.5 0 1 1 4 10.5h8a1.5 1.5 0 1 1-1.5 1.5V4A1.5 1.5 0 1 1 12 5.5H5.5z"/></svg>';
  }

  function dotStatusClass(s) {
    if (needsUserInput(s)) return "waiting_high";
    return s.status;
  }

  const isBusySession = (s) => ["queued", "running", "starting", "interrupting"].includes(s?.status) || s?.status === "waiting_input" && s.questionInfo?.nativeInteraction;
  const isActiveSession = (s) => ["queued", "running", "starting", "interrupting", "waiting_input"].includes(s.status);
  const isBridgeSession = (s) => !s.readonlyNative && s.source !== "native";
  const isLinkedChild = (s) => Boolean(s && isBridgeSession(s) && s.sessionRole !== "master" && s.masterSessionId && s.masterSessionId !== s.sessionId);
  const needsUserInput = (s) => s?.status === "waiting_input" && s.questionInfo?.riskLevel !== "normal";
  const sessionPriority = (s) => needsUserInput(s) ? 3
    : ["queued", "running", "starting", "interrupting"].includes(s.status) ? 2 : s.status === "waiting_input" ? 1 : 0;
  const compareSessions = (a, b) => sessionPriority(b) - sessionPriority(a) || (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
  const chronological = (a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0) || (a.updatedAtMs || 0) - (b.updatedAtMs || 0) || a.sessionId.localeCompare(b.sessionId);
  const isPlatformMaster = (s) => Boolean(s && s.sessionRole === "master" && s.masterSessionId === s.sessionId);
  const sessionRouteLabel = (s) => isPlatformMaster(s) ? s.providerLabel : `${s.masterCallerLabel} → ${s.providerLabel}`;
  const chronologicalChain = (a, b) => {
    const am = isPlatformMaster(a) ? 1 : 0;
    const bm = isPlatformMaster(b) ? 1 : 0;
    if (am !== bm) return bm - am;
    return chronological(a, b);
  };

  function workspaceRows() {
    const { sessions = [], otherBridgeSessions = [] } = state.snapshot || {};
    return otherBridgeSessions.length ? [...sessions, ...otherBridgeSessions] : sessions;
  }

  function chainSiblings(session, sessions = workspaceRows()) {
    if (!isBridgeSession(session)) return [];
    const groupId = session.masterSessionId || session.rootSessionId || session.sessionId;
    return sessions.filter((s) => isBridgeSession(s) && (s.masterSessionId || s.rootSessionId || s.sessionId) === groupId).sort(chronologicalChain);
  }

  function isReadOnlySession(session) {
    if (!session) return false;
    return Boolean(
      session.readOnly ||
      session.permissionMode === "read-only" ||
      session.sandbox === "read-only" ||
      session.sandbox === "plan"
    );
  }

  function formatPermissionBadge(session) {
    if (!session || session.readonlyNative || session.source === "native" || session.legacy) return null;
    if (session.runMode === "direct") return { label: "直接 API · 仅对话", cls: "is-direct", title: "无工具、无文件访问或修改、无命令" };
    const mode = permissionId(session.sessionPermissionMode || session.permissionMode);
    return { label: permissionLabel(mode), cls: mode === "full-access" ? "is-turbo" : "is-writable", title: permissionDescription(mode) + (session.readOnly ? " · 单次只读任务" : "") };
  }

  function isLatestInChain(session, sessions = state.snapshot?.sessions || []) {
    if (!session || session.archived || !isBridgeSession(session) || !session.masterSessionId) return false;
    const siblings = chainSiblings(session, sessions).filter((item) => !item.archived);
    return !siblings.length || siblings.at(-1)?.sessionId === session.sessionId;
  }

  function currentFilterKey() {
    return `${state.scope}|${state.source}|${state.provider}`;
  }

  function maybeAutoFollowChain(nextSnapshot, filterChanged) {
    if (filterChanged || state.viewMode !== "single" || state.canvas !== "detail" || state.userBackedOut || !state.selectedId || !state.followChainLatest) {
      return false;
    }
    const input = $("composer-input");
    if (input && (input.value?.trim() || document.activeElement === input)) return false;

    const sessions = nextSnapshot?.sessions || [];
    const cur = sessions.find((s) => s.sessionId === state.selectedId)
      || (state.detailSession?.sessionId === state.selectedId ? state.detailSession : null);
    if (!cur || isPlatformMaster(cur) || !isBridgeSession(cur) || !cur.masterSessionId || isActiveSession(cur)) return false;

    const siblings = chainSiblings(cur, sessions).filter((item) => !item.archived);
    const latest = siblings.at(-1);
    if (!latest || latest.sessionId === cur.sessionId) return false;
    if ((latest.createdAtMs || 0) <= (cur.createdAtMs || 0)) return false;

    selectSession(latest.sessionId);
    return true;
  }

  function sumUsage(sessions) {
    return sessions.reduce((sum, s) => {
      const usage = s.usage;
      if (!usage) return sum;
      if (sum?.estimatedOnly || usage.estimatedOnly) return { total: sum?.total === null || usage.total === null ? null : (sum?.total || 0) + usage.total, estimatedOnly: true };
      return Object.fromEntries(["input", "cacheRead", "cacheWrite", "output", "reasoning", "total"].map((key) => [key, sum?.[key] === null || usage[key] === null ? null : (sum?.[key] || 0) + (usage[key] || 0)]));
    }, null);
  }

  function cleanSessionTitle(title) {
    return String(title || "").replace(/^cc\d{4}\s*[｜|]\s*[^｜|]*[｜|]\s*/i, "").replace(/\s*（\d+）\s*$/, "");
  }

  function displaySessionTitle(session) {
    const title = session.manualTitle ? session.title : cleanSessionTitle(session.title);
    return session.manualTitle && session.project && session.project !== "无" ? `${session.project}｜${title}` : title;
  }

  function sidebarSessionStatus(session) {
    if (session.archived) return "archived";
    if (needsUserInput(session) || session.status === "failed" || (!isBusySession(session) && session.isolation?.worktree && !session.isolation.cleanedAtMs)) return "attention";
    return isActiveSession(session) ? "running" : "done";
  }

  function getSidebarGroups() {
    const { sessions = [], runs = [] } = state.snapshot || {};
    const byId = new Map(sessions.map((session) => [session.sessionId, session]));
    const groups = [], recordedChildren = new Set(), legacyChains = new Map();
    for (const run of runs) {
      const master = byId.get(run.masterSessionId);
      const members = run.sessionIds.map((id) => byId.get(id)).filter((session) => isLinkedChild(session) && session.masterSessionId === run.masterSessionId);
      if (!members.length && !(master && run.status === "archived")) continue;
      for (const member of members) recordedChildren.add(member.sessionId);
      groups.push({ sessions: members, master, masterSessionId: run.masterSessionId, run });
    }
    for (const session of sessions) {
      if (!isLinkedChild(session) || recordedChildren.has(session.sessionId)) continue;
      const id = session.masterSessionId;
      if (!legacyChains.has(id)) legacyChains.set(id, { sessions: [], master: byId.get(id), masterSessionId: id });
      legacyChains.get(id).sessions.push(session);
    }
    for (const group of legacyChains.values()) {
      if (group.master && !group.master.pinned) group.sessions.push(group.master);
      groups.push(group);
    }
    for (const session of sessions) {
      // An external master is only a placeholder for another app's conversation; its task cards already represent it.
      if (session.external && !session.pinned && groups.some((group) => group.run && group.masterSessionId === session.sessionId)) continue;
      if (!isLinkedChild(session) && (session.pinned || !legacyChains.has(session.sessionId))) groups.push({ sessions: [session] });
    }

    for (const group of groups) {
      const { sessions: members, master, run } = group;
      members.sort(chronologicalChain);
      group.latest = members.at(-1) || master;
      group.priority = hubPrimarySession(members) || master;
      group.isChain = Boolean(group.masterSessionId);
      group.pinned = members.some((session) => session.pinned && (!run || session.runId === run.runId));
      const statuses = members.map(sidebarSessionStatus);
      group.status = run?.status || (master?.archived || statuses.every((status) => status === "archived") ? "archived"
        : statuses.includes("attention") ? "attention" : statuses.includes("running") ? "running" : "done");
      const current = run ? members.filter((session) => session.runId === run.runId) : members;
      group.active = group.status === "running" || group.status === "attention" && current.some((session) => !session.archived && isActiveSession(session));
      group.updatedAtMs = Math.max(run?.updatedAtMs || 0, ...current.map((session) => session.updatedAtMs || 0));
      group.usage = sumUsage(members);
      const project = [master, group.latest, ...members].find((session) => session?.projectKey) || {};
      group.projectKey = project.projectKey || "";
      group.projectLabel = project.projectLabel || "";
    }
    return groups.filter((group) => state.statusFilter === "all" || group.status === state.statusFilter)
      .sort((a, b) => Number(b.status === "attention") - Number(a.status === "attention") || sessionPriority(b.priority) - sessionPriority(a.priority) || b.updatedAtMs - a.updatedAtMs);
  }

  function searchSidebarGroups(groups) {
    const q = state.search.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter((group) => group.run?.title?.toLowerCase().includes(q) || (group.master ? [group.master, ...group.sessions] : group.sessions).some((s) => [
        s.title,
        cleanSessionTitle(s.title),
        s.masterTitle,
        s.masterSessionId,
        s.project,
        s.projectLabel,
        s.lastPreview,
        s.sessionId,
        s.masterCallerLabel,
        s.providerLabel,
        s.readonlyNative ? "本机 CLI 记录 原生" : "Clef 会话 桥接",
        s.model,
        s.currentStep?.label,
        s.currentStep?.detail,
        s.questionInfo?.question,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase().includes(q)));
  }

  function formatTokens(value) {
    if (value === null || value === undefined) return "未知";
    for (const [scale, suffix, digits] of [[1e9, "B", 2], [1e6, "M", 2], [1e3, "K", 1]]) {
      if (value >= scale) return `${Number((value / scale).toFixed(digits))}${suffix}`;
    }
    return String(value);
  }

  const exactTokens = (value) => value === null ? "未知" : (value || 0).toLocaleString("en-US");
  const usagePercent = (value, total) => total > 0 ? value / total * 100 : 0;
  const newInput = (usage) => usage?.input === null ? null : Math.max(0, (Number(usage?.input) || 0) - (Number(usage?.cacheRead) || 0) - (Number(usage?.cacheWrite) || 0));

  function usageTitle(usage) {
    if (usage.estimatedOnly) return `总计约 ${exactTokens(usage.total)} Token`;
    return `总计 ${exactTokens(usage.total)} · 输入 ${exactTokens(usage.input)} · 新输入 ${exactTokens(newInput(usage))} · 缓存命中 ${exactTokens(usage.cacheRead)} · 缓存写 ${exactTokens(usage.cacheWrite)} · 输出 ${exactTokens(usage.output)} · 思考 ${exactTokens(usage.reasoning)} Token`;
  }

  function getSelectedSession() {
    if (!state.selectedId) return null;
    if (state.detailSession && state.detailSession.sessionId === state.selectedId) return state.detailSession;
    return getSessionSummary(state.selectedId) || null;
  }

  function getSessionSummary(id) {
    return state.snapshot?.sessions?.find((s) => s.sessionId === id) || state.snapshot?.otherBridgeSessions?.find((s) => s.sessionId === id);
  }

  function getSessionById(id) {
    return state.detailSession?.sessionId === id ? state.detailSession : state.livePanes.find((p) => p.sessionId === id)?.session || state.hubDetails[id]?.session || getSessionSummary(id);
  }
  function withPendingMessages(session) {
    if (!session) return session;
    const retries = new Map(Object.values(state.pendingCommands).filter((c) => c.sessionId === session.sessionId && c.retryOf).map((c) => [c.retryOf, c.clientMessageId]));
    const turns = (session.turns || []).map((t) => ({ ...t, ...(retries.has(t.clientMessageId) ? { supersededBy: retries.get(t.clientMessageId) } : {}), injections: (t.injections || []).map((item) => retries.has(item.clientMessageId) ? { ...item, supersededBy: retries.get(item.clientMessageId) } : item) })), queuedMessages = [...(session.queuedMessages || [])], delegations = [...(session.delegations || [])];
    for (const command of Object.values(state.pendingCommands).filter((c) => c.sessionId === session.sessionId)) {
      if (command.commandType === "delegate") {
        if (!session.commands?.some(c => c.clientMessageId === command.clientMessageId)) delegations.push({ clientMessageId: command.clientMessageId, prompt: command.userMessage, attachments: command.attachments, target: command.delegation, ts: command.startedAtMs, status: command.status === "pending" ? command.deliveryStatus : command.status, error: command.error });
        continue;
      }
      if (turns.some((t) => t.clientMessageId === command.clientMessageId || t.injections?.some((injection) => injection.clientMessageId === command.clientMessageId)) || session.commands?.some((c) => c.clientMessageId === command.clientMessageId && c.content?.resumeQueue)) {
        continue;
      }
      if (command.resumeQueue) continue;
      if (command.inject) {
        const active = turns.find((turn) => turn.turnId === command.injectTurnId);
        if (active) { turns[turns.indexOf(active)] = { ...active, injections: [...active.injections || [], { clientMessageId: command.clientMessageId, text: command.userMessage, attachments: command.attachments || [], status: command.deliveryStatus, error: command.error }] }; continue; }
      }
      turns.push({ ...command, turnId: `command-${command.clientMessageId}`, steps: [] });
      if (command.queued) queuedMessages.push({ id: command.clientMessageId, prompt: command.userMessage, attachments: command.attachments, queued: true });
    }
    const pending = turns.findLast((t) => !t.queued && ["local", "accepted"].includes(t.deliveryStatus) && t.status === "pending");
    return { ...session, ...(pending && !isBusySession(session) ? { status: "starting", turnStartedAtMs: pending.startedAtMs } : {}), turns: Array.isArray(session.turns) || turns.length ? turns : session.turns, queuedMessages, delegations };
  }
  function observeSessionStatus(session) {
    const id = session.sessionId, now = Date.now();
    if (state.seenStatuses[id] && state.seenStatuses[id] !== "interrupted" && session.status === "interrupted") { state.stopCooldown[id] = now + 500; delete state.stopping[id]; setTimeout(() => render(), 500); }
    state.seenStatuses[id] = session.status;
  }
  function composerAction(session) {
    if (session?.compacting) return { type: "compacting", label: "正在压缩上下文", disabled: true };
    if (!session) return { type: "send", label: "发送", disabled: true };
    const id = session.sessionId, now = Date.now(), draft = composerDraft(session);
    const prompt = $("composer-input").value.trim(), hasFiles = Boolean(draft.attachments.length || draft.references?.length);
    const text = prompt || hasFiles;
    const capabilities = session.capabilities || providerInfo(session.provider)?.capabilities || {};
    if (session.status === "interrupting" && !state.stopping[id]) state.stopping[id] = now;
    if (state.stopping[id] && now - state.stopping[id] < 10000) return { type: "stopping", label: "停止中…", disabled: true };
    if (now < (state.stopCooldown[id] || 0)) return { type: "resume", label: "继续", disabled: true };
    if (Attachments.busy(draft)) return { type: "send", label: "发送", disabled: true };
    const mention = mentionedPrompt(prompt, draft.route);
    if (mention) return { type: "delegate", label: "派发", disabled: !mention.prompt.trim() && !hasFiles };
    const pending = Object.values(state.pendingCommands).some((c) => c.sessionId === id && c.commandType !== "delegate" && c.status === "pending" && !c.queued) || session.turns?.some((t) => t.clientMessageId && !t.queued && !t.supersededBy && ["pending", "starting"].includes(t.status));
    if (isBusySession(session) || pending) { const inject = capabilities.steering === "inject" && !session.questionInfo?.nativeInteraction; return { type: text ? inject ? "inject" : "queue" : "stop", label: text ? inject ? "插话" : "排队" : "停止", disabled: !text && capabilities.interrupt === false }; }
    if (!text && capabilities.resume !== false && (session.status === "interrupted" || session.queuePaused && session.queuedMessages?.length)) return { type: "resume", label: "继续", disabled: false };
    return { type: "send", label: "发送", disabled: !text };
  }
  function formatChatDuration(ms) {
    const seconds = Math.max(0, Math.floor(ms / 1000)), minutes = Math.floor(seconds / 60);
    return seconds < 60 ? `${seconds} 秒` : minutes < 60 ? `${minutes} 分 ${String(seconds % 60).padStart(2, "0")} 秒` : `${Math.floor(minutes / 60)} 小时 ${String(minutes % 60).padStart(2, "0")} 分`;
  }
  function runningReasoning(cs, session) {
    const turn = session.turns?.at(-1);
    const reasoning = turn?.steps?.findLast(step => step.kind === "reasoning" && step.status === "running");
    return reasoning || (["thinking", "reasoning"].includes(cs?.kind) && cs.status === "running" ? cs : null);
  }
  function runStatusLabel(cs, session = {}) {
    if (session.status === "interrupting" || state.stopping[session.sessionId] && Date.now() - state.stopping[session.sessionId] < 10000) return "正在停止";
    if (session.status === "waiting_input" && session.questionInfo?.nativeInteraction) return "等待你的回答";
    if (session.status === "queued") return "排队等待工作区";
    if (session.status === "starting" || session.status === "pending") return "正在启动";
    if (cs?.status !== "completed" && cs && !["thinking", "reasoning", "agentMessage", "running"].includes(cs.kind)) return cs.kind === "commandExecution" ? formatCommandActionLabel(cs, true).replace(/^正在运行/, "正在执行") : `正在执行 ${formatCompactActionLabel(cs.label || cs.detail || "操作", 68)}`;
    if (runningReasoning(cs, session)) return "正在思考";
    if (cs?.kind === "agentMessage") return "正在生成回复";
    return "进行中";
  }
  function pendingTurnDescriptor(session, turn) {
    const id = turn.clientMessageId, failed = ["rejected", "unknown"].includes(turn.status) || ["rejected", "unknown"].includes(turn.deliveryStatus);
    const sig = JSON.stringify([turn.status, turn.deliveryStatus, turn.userMessage, turn.error, turn.permissionOverrideOnce, turn.commandType]);
    return { key: `command:${id}`, type: "static", sig, renderHtml: () => `<div class="turn-group command-message ${failed ? "is-rejected" : "is-pending"}" data-block-key="command:${esc(id)}" data-client-message-id="${esc(id)}" data-sig="${esc(sig)}">${renderTurnPrompt(session, turn, `command:${id}`)}<div class="command-status">${failed ? esc(turn.error || (turn.deliveryStatus === "unknown" ? "投递结果未知，不会自动重发" : "发送失败")) : "正在启动"}</div>${failed ? `<div class="command-actions"><button type="button" class="copy-btn" data-action="retry-command" data-client-message-id="${esc(id)}" data-session-id="${esc(session.sessionId)}">重试</button><button type="button" class="copy-btn" data-action="restore-command" data-client-message-id="${esc(id)}" data-session-id="${esc(session.sessionId)}">放回输入框</button></div>` : ""}</div>` };
  }
  function sandboxRetryButton(session, turn) {
    if (session.readonlyNative || session.legacy || session.runMode === "direct") return "";
    const text = [turn.finalMessage, turn.latestMessage, ...(turn.steps || []).map((step) => `${step.detail || ""} ${step.outputPreview || ""}`)].join("\n");
    if (session.capabilities?.approvals === "interactive" || permissionId(turn.permissionMode) === "full-access" || !/(?:not writable|sandbox.{0,100}(?:denied|reject|restrict|cannot|not allow)|approval[_ ]policy.{0,80}(?:never|denied|reject)|CLEF_DENIED|permission.{0,30}(?:denied|rejected)|沙箱.{0,50}(?:拒绝|不可写))/i.test(text)) return "";
    return `<button type="button" class="copy-btn sandbox-retry" data-action="sandbox-retry" data-session-id="${esc(session.sessionId)}" data-turn-id="${esc(turn.turnId)}">以完全访问重试本轮</button>`;
  }

  function showComposerMsg(text, kind = "") {
    const el = $("composer-msg");
    if (!el) return;
    if (!text) {
      el.className = "composer-msg hidden";
      el.textContent = "";
      return;
    }
    el.textContent = text;
    el.className = `composer-msg ${kind}`;
  }


  function selectionTarget(id, direct = false) {
    const target = getSessionSummary(id) || (state.detailSession?.sessionId === id ? state.detailSession : null);
    const rootId = target?.masterSessionId || target?.rootSessionId;
    const master = getSessionSummary(rootId);
    const platform = !master?.external && !target?.external && (isPlatformMaster(master) || isPlatformMaster(target) || Boolean(target?.masterCaller === "desktop" && rootId));
    return !direct && platform && rootId ? { id: rootId, session: master || null, platform } : { id, session: target, platform };
  }
  function rememberSessionView() {
    const session = getSelectedSession();
    if (!session || state.canvas !== "detail" || state.viewMode !== "single") return;
    const draft = composerDraft(session);
    draft.prompt = $("composer-input").value;
    draft.scrollTop = $("detail-scroll").scrollTop;
    draft.autoFollow = state.autoFollow;
  }
  function syncSessionUrl(id) {
    const params = new URLSearchParams(location.search);
    if (id) params.set("sessionId", id); else params.delete("sessionId");
    window.history.replaceState(window.history.state, "", `${location.pathname || "/"}${params.size ? `?${params}` : ""}${location.hash || ""}`);
  }
  // Back navigation: settings and its detail drawer each own a history entry, so browser back,
  // ⌘[ and the mouse back button step out of the drawer first, then out of settings.
  let navSuppressed = false;
  const navUrl = () => `${location.pathname || "/"}${location.search || ""}${location.hash || ""}`;
  if (window.history.state?.clefNav) window.history.replaceState({ ...window.history.state, clefNav: 0 }, "", navUrl());
  function navLevel() { return state.canvas === "settings" ? (state.settingsDetail ? 2 : 1) : 0; }
  function syncNavHistory() {
    if (navSuppressed) return;
    const level = navLevel(), current = window.history.state?.clefNav || 0;
    if (level > current) for (let i = current + 1; i <= level; i++) window.history.pushState({ ...(window.history.state || {}), clefNav: i }, "", navUrl());
    else if (level < current) { navSuppressed = true; window.history.go(level - current); }
  }
  function stepOut() {
    if (state.canvas !== "settings") return false;
    if (state.settingsDetail) { state.settingsDetail = ""; applySettingsTab("providers"); renderCliOverview(); }
    else $("btn-close-settings").click();
    return true;
  }
  function navigateBack() { if (window.history.state?.clefNav) window.history.back(); else stepOut(); }
  window.addEventListener("popstate", (e) => {
    if (navSuppressed) { navSuppressed = false; return; }
    const target = e.state?.clefNav || 0;
    navSuppressed = true;
    try { while (navLevel() > target && stepOut()) {} } finally { navSuppressed = false; }
  });
  document.addEventListener("mouseup", (e) => { if (e.button === 3 && state.canvas === "settings") { e.preventDefault(); navigateBack(); } });
  function selectSession(id, { turnId = "", direct = false, searchHit = false, viewMode = "single" } = {}) {
    composerMenus.hideCompletion();
    if (!searchHit) conversationSearch?.clearLocation();
    rememberSessionView();
    const selection = selectionTarget(id, direct || Boolean(turnId));
    id = selection.id;
    const changed = state.selectedId !== id || state.detailTurnId !== turnId;
    state.detailTurnId = turnId;
    const target = selection.session;
    const previous = getSelectedSession();
    if ((previous?.masterSessionId || previous?.rootSessionId || previous?.sessionId) !== (target?.masterSessionId || target?.rootSessionId || target?.sessionId || id)) setPanes([]);
    state.selectedId = id;
    if (target?.external && state.logDrawerOpen) {
      state.logDrawerOpen = false;
      $("log-drawer").classList.add("hidden");
    }
    void markSessionRead(target);
    state.followChainLatest = viewMode === "single" && !searchHit && !selection.platform && (target ? isLatestInChain(target) : true);
    state.canvas = "detail";
    ensureContextCatalog();
    state.viewMode = viewMode;
    state.menuOpen = false;
    const draft = state.composerDrafts[id];
    state.autoFollow = !searchHit && (draft?.autoFollow ?? !turnId);
    state.restoreDetailScroll = searchHit ? "" : id;
    state.composerMenu = "";
    $("composer-input").value = draft?.prompt || "";
    resizeComposer();
    syncSessionUrl(id);
    if (changed) {
      state.detailEtag = "";
      state.detailInFlight = false;
      state.detailInFlightId = null;
      state.detailReqSeq += 1;
      showComposerMsg("");
      if (state.logDrawerOpen) fetchLogs(id);
    }
    render();
    pollDetail(true);
  }

  function backToList() {
    rememberSessionView();
    state.canvas = "detail";
    state.viewMode = "single";
    setPanes([]);
    state.selectedId = null;
    syncSessionUrl("");
    state.userBackedOut = true;
    state.menuOpen = false;
    state.logDrawerOpen = false;
    $("log-drawer").classList.add("hidden");
    render();
    pollList(false);
  }

  function toggleSidebarFilters(open = !state.filtersOpen) {
    state.filtersOpen = open;
    $("sidebar-filter-menu").classList.toggle("hidden", !open);
    $("btn-sidebar-filters").setAttribute("aria-expanded", String(open));
    updateFilterUI();
  }
  function resetSidebarFilters() {
    state.source = SIDEBAR_FILTER_DEFAULTS.source;
    state.provider = SIDEBAR_FILTER_DEFAULTS.provider;
    state.statusFilter = SIDEBAR_FILTER_DEFAULTS.status;
    saveSidebarFilters();
    state.listEtag = "";
    renderListView();
    void pollList(true);
  }
  function updateFilterUI(searchSummary) {
    $("scope-row").classList.toggle("hidden", !state.masterSessionId);
    for (const btn of document.querySelectorAll(".scope-tab[data-scope]")) btn.classList.toggle("active", btn.dataset.scope === state.scope);
    for (const [selector, key, value] of [[".source-tab[data-source]", "source", state.source], [".status-tab[data-status]", "status", state.statusFilter], [".filter-chip", "provider", state.provider], ["[data-sidebar-mode]", "sidebarMode", state.sidebarLayout.mode]]) {
      for (const btn of document.querySelectorAll(selector)) {
        const active = btn.dataset[key] === value;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", String(active));
      }
    }
    const count = Number(state.source !== "bridge") + Number(state.provider !== "all") + Number(state.statusFilter !== "all");
    const button = $("btn-sidebar-filters"), badge = $("sidebar-filter-count");
    badge.textContent = String(count); badge.classList.toggle("hidden", count === 0);
    button.classList.toggle("filtered", count > 0); button.classList.toggle("open", state.filtersOpen);
    button.setAttribute("aria-label", count ? `筛选会话，${count} 项已筛选` : "筛选会话");
    const source = { bridge: "Clef 会话", native: "本机 CLI 记录", all: "全部来源" }[state.source];
    $("sidebar-filter-summary-text").textContent = searchSummary || (count
      ? [source, state.provider === "all" ? "" : providerInfo(state.provider)?.label || state.provider, TASK_STATUS_LABELS[state.statusFilter]].filter(Boolean).join(" · ")
      : "");
    $("sidebar-filter-summary").classList.toggle("hidden", !searchSummary && !count);
    $("sidebar-filter-summary").classList.toggle("active", count > 0);
    $("btn-sidebar-filters-reset").classList.toggle("hidden", count === 0);
  }

  // ==================== LIST PANE ====================

  /** Reuse keyed nodes so polling does not replace focused controls or selected text. */
  function syncMarkup(container, html) {
    if (container._lastMarkup === html) return;
    container._lastMarkup = html;
    const focused = container.contains(document.activeElement) ? document.activeElement : null;
    const selection = globalThis.getSelection?.();
    const selected = selection?.anchorNode && container.contains(selection.anchorNode) && container.contains(selection.focusNode)
      ? { anchor: selection.anchorNode, anchorOffset: selection.anchorOffset, focus: selection.focusNode, focusOffset: selection.focusOffset } : null;
    const fragment = document.createElement("template");
    fragment.innerHTML = html;
    const key = (node) => node.nodeType === 1 ? node.id || node.getAttribute("data-step-key") || node.getAttribute("data-preserve") ||
      node.getAttribute("data-master-id") || node.getAttribute("data-provider-key") || node.getAttribute("data-block-key") || node.getAttribute("data-zone") || node.getAttribute("data-id") || "" : "";
    const same = (a, b) => a && a.nodeType === b.nodeType && a.nodeName === b.nodeName;
    const children = (parent, incoming) => {
      const old = [...parent.childNodes], keyed = new Map(old.filter(key).map((node) => [key(node), node])), used = new Set();
      [...incoming.childNodes].forEach((next, index) => {
        let node = key(next) ? keyed.get(key(next)) : old[index];
        if (!same(node, next) || used.has(node) || key(node) !== key(next)) node = next.cloneNode(true);
        if (parent.childNodes[index] !== node) parent.insertBefore(node, parent.childNodes[index] || null);
        used.add(node);
        if (node.nodeType !== 1) { if (node.nodeValue !== next.nodeValue) node.nodeValue = next.nodeValue; return; }
        for (const attr of [...node.attributes]) if (!next.hasAttribute(attr.name) && !["style", "open"].includes(attr.name)) node.removeAttribute(attr.name);
        for (const attr of [...next.attributes]) {
          if (attr.name === "style") { for (const name of next.style) if (node.style.getPropertyValue(name) !== next.style.getPropertyValue(name)) node.style.setProperty(name, next.style.getPropertyValue(name)); }
          else if (node.getAttribute(attr.name) !== attr.value) node.setAttribute(attr.name, attr.value);
        }
        if (!node.matches(".vr-svg, input, textarea")) children(node, next);
      });
      for (const node of old) if (!used.has(node)) node.remove();
    };
    children(container, fragment.content);
    if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
    if (selected?.anchor.isConnected && selected.focus.isConnected) selection.setBaseAndExtent(selected.anchor, Math.min(selected.anchorOffset, selected.anchor.length ?? selected.anchor.childNodes.length), selected.focus, Math.min(selected.focusOffset, selected.focus.length ?? selected.focus.childNodes.length));
  }

  function taskStatusMarkup(status, markOnly = false) {
    const label = TASK_STATUS_LABELS[status];
    const mark = status === "done" || status === "archived" ? newUiIcon(status === "done" ? "check" : "archive") : '<i class="task-status-dot" aria-hidden="true"></i>';
    return `<span class="task-status is-${status}" data-task-status="${status}"${markOnly ? ` role="img" aria-label="${label}" title="${label}"` : ""}>${mark}${markOnly ? "" : label}</span>`;
  }
  function taskStatusLegend() {
    return Object.keys(TASK_STATUS_LABELS).map((status) => taskStatusMarkup(status)).join("");
  }

  function compactSessionRow({ session, title, provider, providerLabel, projectLabel, meta, usage, status = sidebarSessionStatus(session), attributes, extraClass = "", actions = "", simple = false }) {
    const compactMeta = [projectLabel, formatRelativeTime(session.updatedAtMs), usage && formatTokens(usage.total)].filter(Boolean).join(" · ");
    return `<div class="session-row compact-session-row ${simple ? "history-compact-row " : ""}${extraClass} ${status === "running" ? "is-running-card" : ""}" role="listitem" tabindex="0" ${attributes}>
      <div class="row-top"><div class="row-title-wrap"><span class="row-title ${extraClass ? "chain-title" : ""}" title="${esc(title)}">${session.forkedFromSessionId ? `<span class="row-fork-mark" title="分叉自 ${esc(cleanSessionTitle(session.forkedFromTitle) || session.forkedFromSessionId)}">↳ </span>` : ""}${state.renaming === session.sessionId ? `<input class="session-rename-input" data-id="${esc(session.sessionId)}" value="${esc(state.renameValue)}" maxlength="200" placeholder="留空恢复自动标题" aria-label="重命名会话" />` : esc(title)}</span>${session.attention?.atMs > (session.readAtMs || 0) ? '<i class="session-unread" aria-label="未读"></i>' : ""}</div>${taskStatusMarkup(status, simple)}${simple && actions ? `<span class="row-hover-actions">${actions}</span>` : ""}</div>
      ${simple ? "" : `<div class="row-bottom"><div class="row-meta-line"><span class="chain-provider row-provider" style="${esc(providerStyle(provider))}" title="${esc(providerLabel)}">${providerMark(provider, "tiny", Boolean(session.customProviderId), `list-${session.sessionId}`)}<span>${esc(providerLabel)}</span></span><span class="row-meta-tail"><span class="row-meta-text" title="${esc([usage ? usageTitle(usage) : "", meta].filter(Boolean).join(" · "))}">${esc(compactMeta)}</span>${actions ? `<span class="row-hover-actions">${actions}</span>` : ""}</span></div></div>`}
    </div>`;
  }
  function sessionRowActions(s, running = isBusySession(s)) {
    const actions = `${!s.readonlyNative && !s.legacy ? `<button type="button" class="row-mini-btn" data-action="record-menu" data-id="${esc(s.sessionId)}" title="会话管理" aria-label="会话管理">···</button>` : ""}${s.takeoverCommand ? `<button type="button" class="row-mini-btn" data-action="copy" data-text="${esc(s.takeoverCommand)}" title="复制终端接管命令" aria-label="复制终端接管命令"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M15 8V4H4v11h4"/></svg></button>` : ""}${!running ? `<button type="button" class="row-mini-btn danger" data-action="delete-session" data-id="${esc(s.sessionId)}" data-compact="1" aria-label="${s.readonlyNative ? "隐藏原生会话" : "删除会话记录"}" title="${s.readonlyNative ? "隐藏原生会话（保留原文件）" : s.legacy ? "移除旧桥历史记录" : "删除此会话记录"}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/></svg></button>` : ""}`;
    return actions;
  }
  function renderSessionRow(s, simple = false) {
    const running = isBusySession(s), isMaster = isPlatformMaster(s);
    const providerLabel = s.readonlyNative || s.runMode === "direct" || isMaster ? s.providerLabel : `${s.masterCallerLabel} → ${s.providerLabel}`;
    const meta = [s.readonlyNative ? "本机 CLI 记录" : s.legacy ? "旧桥" : isMaster ? "主会话" : "", s.project && s.project !== "无" ? s.project : "", s.totalTurns ? `${s.totalTurns} 轮` : "",
      s.usage ? `${s.usage.estimatedOnly ? "约 " : ""}${formatTokens(s.usage.total)}` : "", s.usage?.input > 0 && !s.usage.estimatedOnly ? `缓存 ${usagePercent(s.usage.cacheRead, s.usage.input).toFixed(0)}%` : "", s.lastDurationMs ? formatDuration(s.lastDurationMs) : ""].filter(Boolean).join(" · ");
    const actions = sessionRowActions(s, running);
    return compactSessionRow({ session: { ...s, attention: isLinkedChild(s) ? null : s.attention }, title: displaySessionTitle(s), provider: s.provider, providerLabel, projectLabel: s.projectLabel, meta, usage: s.usage,
      attributes: `data-action="select" data-id="${esc(s.sessionId)}"`, actions, simple });
  }
  function renderSessionGroup(group, simple = false) {
    if (!group.isChain) return renderSessionRow(group.latest, simple);
    const { master: root, latest, run } = group, master = root || latest;
    const provider = root?.provider || (providerInfo(master.masterCaller) ? master.masterCaller : master.provider);
    const title = run ? cleanSessionTitle(run.title) : cleanHubTitle(root?.title || latest.masterTitle || latest.title);
    const stepCount = run ? run.sessionIds.length : group.sessions.length - Number(Boolean(root?.external && group.sessions.includes(root)));
    const meta = [`${stepCount} 步`, group.usage?.input > 0 && !group.usage.estimatedOnly ? `缓存 ${usagePercent(group.usage.cacheRead, group.usage.input).toFixed(0)}%` : ""].filter(Boolean).join(" · ");
    const record = root && !root.pinned && !run ? root : null;
    const actions = record ? sessionRowActions(record, group.sessions.some(isBusySession) || record.external) : "";
    return compactSessionRow({
      session: { ...master, sessionId: run ? `run-${run.runId}` : record?.sessionId || latest.sessionId, attention: record?.attention, updatedAtMs: group.updatedAtMs },
      title, provider, providerLabel: root?.external ? root.masterCallerLabel : providerInfo(provider)?.shortLabel || providerInfo(provider)?.label || provider,
      projectLabel: group.projectLabel, meta, usage: group.usage, status: group.status, extraClass: "chain-card master-row",
      attributes: `data-action="select-chain" data-master-id="${esc(group.masterSessionId)}" data-latest-id="${esc(root?.sessionId || latest.sessionId)}"${run ? ` data-run-id="${esc(run.runId)}" data-preserve="run:${esc(run.runId)}"` : record ? ` data-record-id="${esc(record.sessionId)}"` : ""}`, actions, simple,
    });
  }

  function renderProjectGroups(groups) {
    const projects = new Map([["", { label: "最近", groups: [] }]]);
    for (const group of [...groups].sort((a, b) => b.updatedAtMs - a.updatedAtMs)) {
      if (!projects.has(group.projectKey)) projects.set(group.projectKey, { label: group.projectLabel || "最近", groups: [] });
      projects.get(group.projectKey).groups.push(group);
    }
    return [...projects].filter(([, project]) => project.groups.length).map(([key, project]) => renderProjectGroup(key, project));
  }

  function renderProjectGroup(key, project) {
    const collapsed = state.sidebarLayout.collapsedProjects.has(key), expanded = state.expandedProjects.has(key);
    const rows = expanded ? project.groups : project.groups.slice(0, 5);
    return `<section class="sidebar-project-group" aria-label="${esc(project.label)}" data-preserve="sidebar-project:${esc(key)}">
      <button type="button" class="sidebar-project-toggle" data-action="toggle-sidebar-project" data-project-key="${esc(key)}" aria-expanded="${!collapsed}">${newUiIcon(key ? "folder" : "clock")}<span>${esc(project.label)}</span>${newUiIcon("chevron")}</button>
      ${collapsed ? "" : rows.map((group) => renderSessionGroup(group, true)).join("")}
      ${!collapsed && project.groups.length > 5 ? `<button type="button" class="sidebar-project-more" data-preserve="project-more" data-action="expand-sidebar-project" data-project-key="${esc(key)}" aria-expanded="${expanded}">${expanded ? "收起" : "显示更多"} ${newUiIcon("chevron")}</button>` : ""}
    </section>`;
  }

  function renderListView() {
    const snap = state.snapshot;
    if (!snap) { updateFilterUI(); return; }

    const groups = getSidebarGroups();
    const matches = searchSidebarGroups(groups);
    const searchSessions = state.statusFilter === "all" ? snap.sessions || [] : [...new Set(groups.flatMap((group) => group.sessions))];
    const search = conversationSearch?.list(searchSessions, matches.length > 0);
    const filtered = search?.matched ? matches.filter((group) => group.isChain || !search.matched.has(group.latest.sessionId)) : matches;
    updateFilterUI(search?.summary);
    const listEl = $("list-items");
    const emptyEl = $("list-empty");

    if (!filtered.length && !search) {
      if (listEl.dataset.sig !== "empty") {
        syncMarkup(listEl, "");
        listEl.dataset.sig = "empty";
      }
      $("list-empty-title").textContent = state.search.trim() ? `未找到匹配「${state.search.trim()}」的会话` : "暂无匹配会话";
      emptyEl.classList.remove("hidden");
      return;
    }

    emptyEl.classList.add("hidden");
    const today = new Date();
    const dayStart = (daysAgo) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo).getTime();
    const rowSig = (s) => [s.pinned, s.archived, s.attention?.atMs, s.readAtMs, s.sessionId, s.masterSessionId, s.masterTitle, s.sessionRole,
      s.createdAtMs, s.status, s.title, s.manualTitle, s.provider, s.updatedAtMs, s.totalTurns, s.currentStep?.kind, s.currentStep?.label, s.deniedCount, s.questionInfo?.riskLevel, s.usage];
    const { mode, collapsedProjects } = state.sidebarLayout;
    const listSig = JSON.stringify([
      search?.html, state.search.trim(), state.providers.map(({ id, label, shortLabel, color }) => [id, label, shortLabel, color]),
      state.renaming, state.historyView, dayStart(0), mode, [...collapsedProjects], [...state.expandedProjects],
      filtered.map((group) => [group.run?.runId, group.run?.title, group.run?.sessionIds.length, group.status, group.active, group.pinned, group.updatedAtMs,
        group.projectKey, group.projectLabel, group.master && rowSig(group.master), group.sessions.map(rowSig)]),
    ]);

    if (listEl.dataset.sig !== listSig) {
      listEl.dataset.sig = listSig;
      const pinned = filtered.filter((group) => group.pinned);
      const rest = filtered.filter((group) => !group.pinned);
      const simple = mode === "project" || state.historyView === "compact";
      const parts = [];
      if (pinned.length) {
        parts.push('<div class="list-section-head" data-preserve="sidebar-pinned"><span>置顶</span></div>',
          ...pinned.map((group) => renderSessionGroup(group, simple)));
      }
      if (search) parts.push(search.html);
      if (mode === "project") parts.push(...renderProjectGroups(rest));
      else parts.push(...renderTimeGroups(rest, dayStart));
      syncMarkup(listEl, parts.join(""));
    }

    // Keep selection highlight synchronized without destroying hover/confirm DOM states
    const selected = state.viewMode === "global-live" ? null : getSelectedSession();
    const selMaster = selected?.masterSessionId || selected?.rootSessionId || selected?.sessionId || "";
    const hubRunKey = ["hub", "live"].includes(state.viewMode) ? state.hubRuns[selMaster] || ($("hub-board").dataset.master === selMaster ? $("hub-board").dataset.runKey : "") : "";
    const childTurn = isLinkedChild(selected) ? selectedChildTurn(selected) : null;
    const childRunId = childTurn ? childTurn.runId : isLinkedChild(selected) ? selected.runId : "";
    const selectedRunKey = hubRunKey || (childRunId ? `${selMaster}:${childRunId}` : "");
    const recorded = snap.runs?.some((run) => `${run.masterSessionId}:${run.runId}` === selectedRunKey);
    for (const row of listEl.querySelectorAll(".session-row[data-id]")) {
      row.classList.toggle("is-selected", row.dataset.id === selected?.sessionId && !recorded);
    }
    for (const card of listEl.querySelectorAll(".chain-card[data-master-id]")) {
      card.classList.toggle("is-selected", card.dataset.masterId === selMaster && (card.dataset.runId ? `${selMaster}:${card.dataset.runId}` === selectedRunKey : !recorded));
    }
  }

  function renderTimeGroups(groups, dayStart) {
    const active = groups.filter((group) => group.active);
    const history = groups.filter((group) => !group.active).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    const parts = [];
    if (active.length) parts.push('<div class="list-section-head" data-preserve="sidebar-active"><span>进行中</span></div>', ...active.map((group) => renderSessionGroup(group)));
    if (!history.length) return parts;

    const compact = state.historyView === "compact";
    const clearableCount = new Set(history.flatMap((group) => group.sessions).filter((session) => isBridgeSession(session) && !isActiveSession(session)).map((session) => session.sessionId)).size;
    const actions = `<span class="history-list-actions"><button type="button" class="history-view-btn" data-action="toggle-history-view" aria-label="历史会话视图：${compact ? "精简，切换为详细" : "详细，切换为精简"}" aria-pressed="${compact}" title="${compact ? "切换为详细视图" : "切换为精简视图"}"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="${compact ? "M4 5h12M4 10h12M4 15h12" : "M4 4h12M4 7h8M4 12h12M4 15h8"}"/></svg></button>${clearableCount ? `<button type="button" class="clear-hist-btn" data-action="clear-history" data-count="${clearableCount}" title="清理已结束的 Clef 会话">清理已完成</button>` : ""}</span>`;
    const buckets = [["今天", dayStart(0)], ["昨天", dayStart(1)], ["7 天内", dayStart(7)], ["30 天内", dayStart(30)], ["更早", -Infinity]];
    let showActions = true;
    for (let i = 0; i < buckets.length; i++) {
      const [label, start] = buckets[i], end = i ? buckets[i - 1][1] : Infinity;
      const rows = history.filter((group) => group.updatedAtMs >= start && group.updatedAtMs < end);
      if (!rows.length) continue;
      parts.push(`<div class="list-section-head" data-preserve="sidebar-time:${label}"><span class="history-time-head">${label}</span>${showActions ? actions : ""}</div>`,
        ...rows.map((group) => renderSessionGroup(group, compact)));
      showActions = false;
    }
    return parts;
  }

  // ==================== DETAIL PANE (INCREMENTAL DOM) ====================

  const isLocalImage = (path) => /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(path || "") && !/^(?:https?:|data:)/i.test(path);
  function imagePreviewLink(path, label = path, sessionId = state.selectedId || "") {
    const src = resolveImageSrc(path, sessionId);
    return `<button type="button" class="md-file-link image-preview-link" data-action="zoom-image" data-full-src="${esc(src)}" data-caption="${esc(path)}" data-path="${esc(path)}">${esc(label)}</button>`;
  }
  function renderImageGallery(images, sessionId, key = "images") {
    if (!images?.length) return "";
    return `<div class="turn-images" data-preserve="${esc(key)}">${images.map((image, index) => {
      const source = imageSrc(image, image.sessionId || sessionId), src = source.startsWith("/api/image?") ? `${source}&v=${encodeURIComponent(key)}` : source, caption = image.path || "生成图片";
      return `<figure class="turn-image" data-preserve="${esc(key)}-${index}"><button type="button" class="turn-image-preview" data-action="zoom-image" data-full-src="${esc(src)}" data-caption="${esc(caption)}" data-path="${esc(image.path || "")}" aria-label="预览 ${esc(caption.split("/").pop())}"><img src="${esc(src)}" alt="${esc(caption.split("/").pop())}" loading="lazy"/><span class="md-img-fallback">图片已清理或无法加载</span></button><figcaption>${esc(caption.split("/").pop())}</figcaption>${image.revisedPrompt ? `<details class="image-prompt" data-preserve="${esc(key)}-prompt-${index}"><summary>修订后的提示词</summary><p>${esc(image.revisedPrompt)}</p></details>` : ""}</figure>`;
    }).join("")}</div>`;
  }
  function turnImages(session, turn) {
    const images = new Map();
    const add = (image, sessionId) => {
      const key = image.dataUrl || image.path;
      images.set(key, { ...images.get(key), ...image, sessionId });
    };
    for (const image of turn.images || []) add(image, session.sessionId);
    for (const child of session.childResults || []) if (child.parentTurnId === turn.turnId) for (const image of child.images || []) add(image, child.sessionId);
    return [...images.values()];
  }
  function reasoningDuration(step) {
    return step.status === "running" ? formatChatDuration(Date.now() - step.startedAtMs) : `${((step.durationMs || 0) / 1000).toFixed(1)} 秒`;
  }
  function reasoningSummary(text) {
    const lines = String(text || "").trim().split(/(?<=[。！？.!?])\s*|\n/).filter(Boolean);
    return (lines.at(-1) || "").replace(/^[#*\s]+/, "");
  }
  function mergeReasoningSteps(steps) {
    const merged = [];
    for (const step of steps) {
      const previous = merged.at(-1);
      if (step.kind === "reasoning" && previous?.kind === "reasoning" && step.status !== "running" && previous.status !== "running") {
        merged[merged.length - 1] = { ...previous, status: step.status, detail: [previous.detail, step.detail].filter(Boolean).join("\n\n"),
          durationMs: (previous.durationMs || 0) + (step.durationMs || 0) };
      } else merged.push({ ...step });
    }
    return merged;
  }
  function collapsedThinking(steps) {
    const reasoning = steps.filter((step) => step.kind === "reasoning");
    return reasoning.length ? `<div class="flow-action-row thinking-label thinking-total"><span class="flow-action-icon">${actionIconSvg("reasoning")}</span><span>思考 ${reasoning.length} 段 · 合计 ${formatChatDuration(reasoning.reduce((sum, step) => sum + (step.durationMs || 0), 0))}</span></div>` : "";
  }
  const firstOutputLabel = (turn) => turn?.firstOutputMs == null ? "" : `<span class="turn-first-output">首字耗时 ${(turn.firstOutputMs / 1000).toFixed(1)} 秒</span>`;
  const isReplyStep = (step) => step?.kind === "agentMessage" && Boolean(String(step.detail || "").trim());
  const hasLiveOutput = (step) => step.kind === "commandExecution" && step.status === "running" && Boolean(step.liveOutput);
  function renderFlowItem(step, keyPrefix, sessionId = state.selectedId || "", replyIndex = 0) {
    if (!step) return "";
    if (step.kind === "agentMessage") {
      return isReplyStep(step) ? renderAssistantReply(step.detail, sessionId, `${keyPrefix}:reply:${replyIndex}`) : "";
    }
    if (step.kind === "imageView") {
      const imgPath = step.imagePath || step.detail || "";
      const src = step.image ? imageSrc(step.image, sessionId) : resolveImageSrc(imgPath, sessionId);
      const name = imgPath ? imgPath.split("/").pop() : "图片";
      const key = `${keyPrefix}:${step.id}:hide`;
      // Default to showing the compact lazy thumbnail directly (groups keep older steps folded until expanded)
      const collapsed = state.expandedActions.has(key);
      return `
        <div class="flow-action">
          <button type="button" class="flow-action-row" data-action="toggle-action" data-key="${esc(key)}">
            <span class="flow-action-icon">${actionIconSvg("imageView")}</span>
            <span class="flow-action-text">${esc(step.label || `查看图片: ${name}`)}</span>
          </button>
          ${
            !collapsed && src
              ? `<div class="step-img-card">
                  <img class="step-img-thumb" src="${esc(src)}" alt="${esc(name)}" loading="lazy" data-action="zoom-image" data-full-src="${esc(src)}" data-caption="${esc(imgPath)}" data-path="${esc(imgPath)}" />
                  <div class="md-img-fallback">图片文件已清理或不存在：${esc(name)}</div>
                  <div class="step-img-foot">
                    <span class="step-img-path" title="${esc(imgPath)}">${esc(name)}</span>
                    <button type="button" class="copy-btn" data-action="copy" data-text="${esc(imgPath)}">复制路径</button>
                  </div>
                </div>`
              : ""
          }
        </div>
      `;
    }
    if (step.kind === "imageGeneration") {
      return `<div class="image-generation-step" data-step-key="${esc(step.id)}"><span class="flow-action-icon">${actionIconSvg("imageView")}</span><span>${step.status === "running" ? "正在生成图片…" : step.status === "error" ? "图片生成失败" : "图片已生成"}</span>${step.detail && !step.imagePath ? `<small>${esc(step.detail)}</small>` : ""}</div>`;
    }
    if (step.kind === "reasoning") {
      const key = `${keyPrefix}:${step.viewId || step.id}`, open = state.expandedActions.has(key), running = step.status === "running";
      const hasDetail = Boolean(String(step.detail || "").trim());
      const row = `<span class="flow-action-icon">${actionIconSvg("reasoning")}</span><span class="thinking-title">${running ? "正在思考" : "思考"}</span><span class="thinking-time${running ? " live-thinking-time" : ""}"${running ? ` data-start="${step.startedAtMs}"` : ""}>${running ? "· " : ""}${reasoningDuration(step)}</span>`;
      return `<div class="flow-action thinking-block" data-step-key="${esc(step.viewId || step.id)}" data-thinking-id="${esc(step.id)}">${hasDetail ? `<button type="button" class="flow-action-row thinking-toggle" data-action="toggle-action" data-key="${esc(key)}" aria-expanded="${open}">${row}<span class="thinking-summary">${esc(reasoningSummary(step.detail))}</span><span class="thinking-chevron" aria-hidden="true">${open ? "⌄" : "›"}</span></button><div class="flow-action-detail thinking-detail${open ? "" : " hidden"}" data-detail-key="${esc(key)}">${esc(step.detail)}</div>` : `<div class="flow-action-row thinking-label">${row}</div>`}</div>`;
    }

    const key = `${keyPrefix}:${step.id}`;
    const isRunning = step.status === "running";
    const isDenied = Boolean(step.denied || step.kind === "deniedAction");
    const live = hasLiveOutput(step), expanded = state.expandedActions.has(key);
    const changes = step.kind === "fileChange" && step.changes?.length ? step.changes : null;
    let toolInput = step.toolInput;
    try { const parsed = !toolInput && JSON.parse(step.detail); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) toolInput = parsed; } catch {}
    const command = toolInput?.command || toolInput?.cmd;
    const filePath = toolInput?.filePath || toolInput?.file_path || toolInput?.path;
    const toolCwd = toolInput?.cwd || toolInput?.workdir;
    const sessionCwd = getSessionById(sessionId)?.cwd;
    const chunks = [];
    if (toolInput) {
      if (command) chunks.push(`$ ${command}`);
      if (filePath) chunks.push(String(filePath));
      if (step.outputPreview) chunks.push(step.outputPreview);
    } else if (step.kind === "commandExecution") {
      if (step.detail) chunks.push(`$ ${step.detail}`);
      if (step.outputPreview) chunks.push(step.outputPreview);
    } else {
      if (step.detail && step.detail !== step.label && step.detail !== changes?.map(file => file.path).join("\n")) chunks.push(step.detail);
      if (step.outputPreview) chunks.push(step.outputPreview);
    }
    const hasBody = live || chunks.length > 0;
    const isOpen = (isRunning && !live) || isDenied || expanded;

    let displayLabel = formatCompactActionLabel(step.label || step.kind, 90);
    if (step.kind === "commandExecution" && !isDenied) {
      displayLabel = formatCommandActionLabel(step, isRunning);
    } else if (step.kind === "fileChange" && !isDenied) {
      displayLabel = String(step.label || "修改了文件").replace(/^修改文件/, "已修改").replace(/^正在修改文件/, "正在修改");
    }

    if (command) displayLabel = formatCompactActionLabel(String(command), 120);
    else if (filePath) displayLabel = `${step.kind === "fileChange" ? "编辑" : "文件"} ${filePath}`;
    if (changes && !isDenied) displayLabel = `${isRunning ? "正在修改" : "已修改"} ${changes.length} 个文件`;
    return `
      <div class="flow-action" data-step-key="${esc(step.id)}">
        <button type="button" class="flow-action-row ${isRunning ? "is-running" : ""} ${isDenied ? "is-denied" : ""} ${hasBody ? "" : "no-expand"}" ${hasBody ? `data-action="toggle-action" data-key="${esc(key)}"` : ""} ${live ? `aria-expanded="${expanded}"` : ""}>
          <span class="flow-action-icon">${actionIconSvg(isDenied ? "deniedAction" : step.kind)}</span>
          <span class="flow-action-text">${esc(displayLabel)}</span>
          ${live ? `<span aria-hidden="true">${expanded ? "⌄" : "›"}</span>` : ""}
        </button>
        ${step.progressMessage ? `<div class="flow-tool-progress">${esc(step.progressMessage)}</div>` : ""}
        ${changes ? `<ul class="flow-changes">${changes.map(file => `<li data-preserve="change-${esc(file.path)}"><span>${esc(file.path)}</span><span class="diff-added">+${esc(file.added)}</span><span class="diff-removed">−${esc(file.removed)}</span></li>`).join("")}</ul>` : ""}
        ${toolCwd && toolCwd.replace(/\/$/, "") !== sessionCwd?.replace(/\/$/, "") ? `<small class="flow-tool-cwd">${esc(toolCwd)}</small>` : ""}
        ${chunks.length && isOpen ? `<div class="flow-action-detail" data-detail-key="${esc(key)}">${esc(chunks.join("\n\n"))}</div>` : ""}
        ${live ? `<div class="flow-action-detail flow-live-output${expanded ? " is-expanded" : ""}" tabindex="0" data-preserve="output-${esc(key)}" data-detail-key="output-${esc(key)}">${esc(step.liveOutput)}</div>` : ""}
        ${toolInput ? `<details class="flow-input-details" data-preserve="tool-input-${esc(key)}"><summary>完整工具输入</summary><pre>${esc(JSON.stringify(toolInput, null, 2))}</pre></details>` : ""}
      </div>
    `;
  }

  function summarizeGroup(items) {
    let cmds = 0, files = 0, imgs = 0, denied = 0, tools = 0, thinking = 0;
    for (const s of items) {
      if (s.denied || s.kind === "deniedAction") denied++;
      else if (s.kind === "commandExecution") cmds++;
      else if (s.kind === "fileChange") files++;
      else if (s.kind === "imageView") imgs++;
      else if (s.kind === "reasoning") thinking += s.durationMs || 0;
      else tools++;
    }
    const parts = [];
    if (cmds) parts.push(`执行 ${cmds} 条命令`);
    if (thinking) parts.push(`思考 ${formatChatDuration(thinking)}`);
    if (files) parts.push(`编辑了 ${files} 处文件`);
    if (imgs) parts.push(`查看了 ${imgs} 张图片`);
    if (tools) parts.push(`调用了 ${tools} 项工具`);
    if (denied) parts.push(`被拒绝 ${denied} 项`);
    return parts.join(" · ") || `完成了 ${items.length} 个步骤`;
  }

  function renderStepSequence(rawSteps, keyPrefix, isLiveTurn, sessionId = state.selectedId || "") {
    const visible = (rawSteps || []).filter((st) => {
      if (!st) return false;
      if (st.kind === "agentMessage" && !isReplyStep(st)) return false;
      return true;
    });

    const segments = [];
    for (const st of mergeReasoningSteps(visible)) {
      if (["agentMessage", "imageGeneration"].includes(st.kind) || st.kind === "reasoning" && (st.status === "running" || String(st.detail || "").trim()) || st.denied || st.kind === "deniedAction") {
        segments.push({ type: "single", step: st });
      } else {
        const prev = segments[segments.length - 1];
        if (prev && prev.type === "actions") prev.items.push(st);
        else segments.push({ type: "actions", items: [st] });
      }
    }

    const out = [];
    const renderGroup = (items, gKey) => {
      const open = state.expandedGroups.has(gKey) || items.some((s) => s.status === "running");
      const inner = open
        ? `<div class="flow-group-body">${items.filter((st) => st.kind !== "reasoning" || String(st.detail || "").trim()).map((st) => renderFlowItem(st, keyPrefix, sessionId)).filter(Boolean).join("")}</div>`
        : "";
      return `
        <div class="flow-group ${open ? "expanded" : ""}">
          <button type="button" class="flow-group-toggle" data-action="toggle-group" data-group-key="${esc(gKey)}">
            <span class="flow-action-icon">${groupIconSvg()}</span>
            <span class="flow-action-text">${esc(summarizeGroup(items))}</span>
            <svg class="group-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6 4.5L9.5 8 6 11.5"/></svg>
          </button>
          ${inner}
        </div>
      `;
    };

    let replyIndex = 0;
    segments.forEach((seg, idx) => {
      if (seg.type === "single") {
        const h = renderFlowItem(seg.step, keyPrefix, sessionId, seg.step.kind === "agentMessage" ? replyIndex++ : undefined);
        if (h) out.push(h);
        return;
      }
      const items = seg.items;
      if (items.some((s) => s.kind === "reasoning") && items.some((s) => s.kind !== "reasoning")) {
        out.push(renderGroup(items, `${keyPrefix}:grp:${idx}:${items[0]?.id || ""}`));
        return;
      }
      const isTail = isLiveTurn && (items.some((s) => s.status === "running") || idx === segments.length - 1);
      if (isTail && items.length > 6) {
        out.push(renderGroup(items.slice(0, -3), `${keyPrefix}:grp:${idx}:head:${items[0]?.id || ""}`));
        for (const st of items.slice(-3)) {
          const h = renderFlowItem(st, keyPrefix, sessionId);
          if (h) out.push(h);
        }
        return;
      }
      if (isTail || items.length === 1) {
        for (const st of items) {
          const h = renderFlowItem(st, keyPrefix, sessionId);
          if (h) out.push(h);
        }
        return;
      }
      out.push(renderGroup(items, `${keyPrefix}:grp:${idx}:${items[0]?.id || ""}`));
    });
    return out;
  }

  function expandedSigForPrefix(prefix) {
    const parts = [];
    for (const k of state.expandedGroups) if (k.startsWith(prefix)) parts.push(`g:${k.slice(prefix.length)}`);
    for (const k of state.expandedActions) if (k.startsWith(prefix)) parts.push(`a:${k.slice(prefix.length)}`);
    parts.sort();
    return parts.join(",");
  }

  function createElFromHtml(html) {
    const tpl = document.createElement("template");
    tpl.innerHTML = html.trim();
    return tpl.content.firstElementChild;
  }

  const followingOutput = (el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 2;

  function captureScroll(root) {
    const map = new Map();
    if (!root) return map;
    for (const el of root.querySelectorAll(".flow-action-detail[data-detail-key]")) {
      if (el.classList.contains("flow-live-output") && followingOutput(el)) continue;
      map.set(el.dataset.detailKey, el.scrollTop);
    }
    return map;
  }

  function restoreScroll(root, map) {
    for (const el of root.querySelectorAll(".flow-action-detail[data-detail-key]")) {
      const top = map?.get(el.dataset.detailKey);
      if (top !== undefined) el.scrollTop = top;
      else if (el.classList.contains("flow-live-output")) el.scrollTop = el.scrollHeight;
    }
  }

  function renderUserBubble(text, promptKey, images = [], sessionId = state.selectedId || "", attachments = []) {
    const raw = String(text || "").trim();
    const imgList = Array.isArray(images) ? images : [];
    if (!raw && !imgList.length && !attachments.length) return "";
    const sent = Attachments.bubbleMarkup(attachments, sessionId, isDesktop);
    const lineCount = raw.split("\n").length;
    const isLong = lineCount > 10 || raw.length > 460;
    const isOpen = !isLong || state.expandedPrompts.has(promptKey);
    const stripHtml = imgList.length
      ? `<div class="user-img-strip">${imgList
          .map((im) => {
            const rawSrc = im.dataUrl || im.path || "";
            const src = im.kind === "nativeClaudeImage" ? imageSrc(im, sessionId) : resolveImageSrc(rawSrc, sessionId);
            if (!src) return "";
            const cap = im.path || im.name || "附图";
            return `<div class="user-img-item"><img class="user-img-thumb" src="${esc(src)}" alt="${esc(im.name || "附图")}" loading="lazy" data-action="zoom-image" data-full-src="${esc(src)}" data-caption="${esc(cap)}" data-path="${esc(im.path || "")}" /><div class="md-img-fallback">${esc(im.name || "图片不可用")}</div></div>`;
          })
          .join("")}</div>`
      : "";
    return `
      <div class="msg-user">
        ${sent.images}
        ${stripHtml}
        ${raw ? `<div class="msg-user-body ${isOpen ? "" : "is-clamped"}">${renderMarkdown(raw, sessionId, `${promptKey}:prompt`)}</div>` : ""}
        ${isLong ? `<button type="button" class="msg-user-toggle" data-action="toggle-prompt" data-prompt-key="${esc(promptKey)}">${isOpen ? "收起提示词" : `展开完整提示词（${raw.length} 字）`}</button>` : ""}
        ${sent.files}
      </div>
    `;
  }

  function renderTurnPrompt(session, turn, key) {
    const bubble = () => renderUserBubble(turn?.userMessage, key, turn?.userImages, session.sessionId, turn?.attachments);
    if (turn?.permissionOverrideOnce) return '<div class="turn-labels"><span class="turn-note retry-label">↻ 以完全访问重试</span><span class="turn-note turn-access-label">本轮完全访问</span></div>' + (turn.attachments?.length ? bubble() : "");
    if (turn?.commandType === "resume") return '<span class="turn-note resume-label">↻ 继续</span>' + (turn.attachments?.length ? bubble() : "");
    const injections = (turn?.injections || []).filter((item) => !item.supersededBy).map((item) => {
      const failed = ["unknown", "rejected"].includes(item.status);
      return `<div class="turn-injection ${failed ? "is-rejected" : ""}" data-client-message-id="${esc(item.clientMessageId)}"><span class="turn-note">插话${["accepted", "local", "dispatching"].includes(item.status) ? " · 投递中" : ""}</span>${renderUserBubble(item.text, `${key}:${item.clientMessageId}`, [], session.sessionId, item.attachments)}${failed ? `<small class="approval-error">${esc(item.error || "投递未确认，不会自动重发")}</small><div class="command-actions">${["retry-command", "restore-command"].map((action) => `<button type="button" class="copy-btn" data-action="${action}" data-client-message-id="${esc(item.clientMessageId)}" data-session-id="${esc(session.sessionId)}">${action === "retry-command" ? "重试" : "放回输入框"}</button>`).join("")}</div>` : ""}</div>`;
    }).join("");
    return bubble() + (turn?.permissionEscalated ? '<span class="turn-note turn-access-label">本轮完全访问</span>' : "") + injections;
  }

  function approvalCards(items) {
    return items.map((item) => item.interaction ? interactionCard(item) : `<section class="approval-card ${item.risk ? "is-risk" : ""}" data-approval-id="${esc(item.approvalId)}" data-session-id="${esc(item.sessionId)}"><div class="approval-title"><strong>${item.source === "delegation" ? "确认子会话权限" : `${item.sessionTitle ? `${esc(item.sessionTitle)} 请求：` : "需要批准 · "}${esc(item.tool || "操作")}`}</strong>${item.sessionTitle ? `<small>${esc(item.permissionLabel || item.sessionTitle)}</small>` : ""}</div><pre class="approval-command">${esc(item.source === "delegation" ? `${item.input?.title || "子会话"}${item.input?.provider ? ` · ${providerInfo(item.input.provider)?.label || item.input.provider}` : ""}` : item.displayCommand || item.input?.command || JSON.stringify(item.input || {}))}</pre>${item.displayCommand && item.displayCommand !== item.input?.command ? `<details class="approval-command-details" data-preserve="approval-command-${esc(item.approvalId)}"><summary>完整命令</summary><pre>${esc(item.input.command)}</pre></details>` : ""}${item.reason ? `<p class="approval-reason">${esc(item.reason)}</p>` : ""}<div class="approval-actions">${(item.source === "delegation" ? [["once", "允许"], ["deny", "拒绝"]] : [["once", "允许一次"], ["session", "本会话允许"], ["deny", "拒绝"], ["turbo", "以完全访问运行"]]).map(([decision, label]) => `<button type="button" class="copy-btn ${decision === "deny" ? "danger-btn" : ""}" data-action="resolve-approval" data-decision="${decision}" data-approval-id="${esc(item.approvalId)}" data-session-id="${esc(item.sessionId)}">${label}</button>`).join("")}</div></section>`).join("");
  }
  function interactionCard(item) {
    const interaction = item.interaction, question = interaction.kind === "question";
    const fields = question ? interaction.questions.map((q) => `<label class="interaction-field" data-question-id="${esc(q.id)}"><strong>${esc(q.header)}</strong><span>${esc(q.question)}</span>${q.options?.length ? `<select data-native-question-option><option value="">选择选项…</option>${q.options.map((option) => `<option value="${esc(option.label)}">${esc(option.label)}${option.description ? ` · ${esc(option.description)}` : ""}</option>`).join("")}</select>` : ""}<input data-native-question-text type="${q.isSecret ? "password" : "text"}" autocomplete="off" placeholder="${q.isSecret ? "秘密回答，不会记录到事件日志" : "也可以直接输入回答"}" /></label>`).join("")
      : interaction.fields.map((field) => `<label class="interaction-field" data-form-field="${esc(field.id)}" data-field-type="${esc(field.type)}"><strong>${esc(field.title)}${field.required ? " *" : ""}</strong>${field.description ? `<span>${esc(field.description)}</span>` : ""}${field.options ? `<select ${field.required ? "required" : ""}><option value="">请选择…</option>${field.options.map((option) => `<option value="${esc(option.value)}" ${option.value === field.default ? "selected" : ""}>${esc(option.label)}</option>`).join("")}</select>` : field.type === "boolean" ? `<input type="checkbox" ${field.default === true ? "checked" : ""} />` : `<input type="text" value="${esc(field.default || "")}" ${field.minLength != null ? `minlength="${field.minLength}"` : ""} ${field.maxLength != null ? `maxlength="${field.maxLength}"` : ""} />`}</label>`).join("");
    return `<form class="approval-card interaction-card" data-preserve="interaction-${esc(item.sessionId)}-${esc(item.approvalId)}" data-native-interaction data-interaction-kind="${interaction.kind}" data-session-id="${esc(item.sessionId)}" data-approval-id="${esc(item.approvalId)}"><div class="approval-title"><strong>${question ? "等待输入" : "请填写信息"}</strong>${item.sessionTitle ? `<small>${esc(item.permissionLabel || item.sessionTitle)}</small>` : ""}</div><p class="approval-reason">${esc(interaction.message)}</p>${fields}<div class="approval-actions"><button type="submit" class="copy-btn primary">提交回答</button><button type="button" class="copy-btn" data-action="cancel-interaction">取消</button></div><small class="interaction-error" role="alert"></small></form>`;
  }
  function turnNotices(turn) {
    const labels = { warning: "警告", config_warning: "配置警告", deprecation: "弃用提醒", guardian_warning: "安全警告" };
    return (turn?.notices || []).map(({ kind, message, fromModel, toModel }) => {
      const rerouted = kind === "model_rerouted";
      const label = rerouted ? `模型已由 ${fromModel} 改为 ${toModel}` : labels[kind];
      return `<aside class="turn-notice ${rerouted ? "is-rerouted" : "is-warning"}"><strong>${esc(label)}</strong> ${esc(message)}</aside>`;
    }).join("");
  }
  function interactionNotices(turn) {
    return (turn?.interactionNotices || []).map((notice) => `<aside class="approval-card interaction-notice"><div class="approval-title"><strong>系统说明</strong><code>${esc(notice.method)}</code></div><p>${esc(notice.reason)}</p>${notice.url ? /^https?:\/\//i.test(notice.url) ? `<a href="${esc(notice.url)}" target="_blank" rel="noopener noreferrer">${esc(notice.url)}</a>` : `<code>${esc(notice.url)}</code>` : ""}</aside>`).join("");
  }
  function sessionApprovals(session) {
    return session.pendingApprovals || (session.turns || []).flatMap((turn) => (turn.approvals || []).filter((a) => a.status === "pending" && !a.automatic).map((a) => ({ ...a, sessionId: session.sessionId, sessionTitle: session.title, permissionLabel: a.source === "delegation" ? `${permissionLabel(a.permissionMode)} · 本次指定` : permissionStamp(session) })));
  }

  function contextUsageMarkup(session) {
    const usage = session.contextUsage;
    if (!session.capabilities?.contextUsage || !usage || !Number.isFinite(usage.used) || !(usage.limit > 0)) return "";
    const percent = Math.round(usage.used / usage.limit * 100);
    const turnUsage = session.turns?.at(-1)?.usage || session.usage || {}, total = turnUsage.total ?? turnUsage.totalTokens ?? turnUsage.total_tokens ?? session.usage?.total;
    const title = `上下文已用 ${exactTokens(usage.used)} / ${exactTokens(usage.limit)} tokens${total != null ? `\n本轮 ${exactTokens(total)} tokens` : ""}${session.usage ? `\n${usageTitle(session.usage)}` : ""}`;
    return `<span class="context-usage ${percent > 80 ? "is-high" : ""}" title="${esc(title)}" tabindex="0" role="img" aria-label="上下文占用 ${percent}%"><svg class="context-ring" viewBox="0 0 24 24" aria-hidden="true"><circle class="context-ring-track" cx="12" cy="12" r="9"/><circle class="context-ring-value" cx="12" cy="12" r="9" pathLength="100" stroke-dasharray="${Math.max(0, Math.min(100, percent))} 100" transform="rotate(-90 12 12)"/></svg><span>${percent}%</span></span>`;
  }
  function turnFeatureMenu(session, turn, finalText) {
    const index = (session.turns || []).findIndex((t) => t.turnId === turn.turnId);
    const canRewind = session.capabilities?.rewind && !isBusySession(session) && (session.turns || []).slice(index).every((t) => t.changes?.restorable && !t.changesRestored);
    const item = (type, label) => `<button type="button" data-action="turn-feature" data-feature="${type}" data-session-id="${esc(session.sessionId)}" data-turn-id="${esc(turn.turnId)}">${label}</button>`;
    return `<details class="turn-actions" data-preserve="turn-menu-${esc(turn.turnId)}"><summary aria-label="本轮操作">···</summary><div class="turn-actions-menu"><button type="button" class="turn-copy-reply" data-action="copy" data-text="${esc(finalText || turn.userMessage || "")}">复制</button>${session.capabilities?.fork ? item("fork", "从此处分叉") : ""}${canRewind ? item("rewind", "回退到此处") : ""}</div></details>`;
  }
  function turnDiffCard(session, turn) {
    const changes = turn.changes;
    if (changes?.disabled) return `<div class="tracking-note">${esc(changes.message || "目录过大，未启用改动追踪")}</div>`;
    if (!changes?.fileCount) return "";
    const key = `${session.sessionId}:${turn.turnId}`, cached = state.diffCache[key];
    const imageOnly = changes.files?.length && changes.files.every(file => isLocalImage(file.path));
    const counts = imageOnly ? "" : `<span class="diff-added">+${changes.added}</span> <span class="diff-removed">−${changes.removed}</span>`;
    return `<section class="turn-diff-card" aria-label="本轮改动"><details class="turn-diff" ${state.openDiffCards.has(key) ? "open" : ""} data-preserve="diff-${esc(turn.turnId)}"><summary data-action="load-turn-diff" data-session-id="${esc(session.sessionId)}" data-turn-id="${esc(turn.turnId)}">改动了 ${changes.fileCount} 个文件 ${counts}${turn.changesRestored ? '<small> · 已撤销</small>' : ""}</summary><div class="turn-diff-body">${cached ? cached.files.map((f, index) => renderFileDiff(f, `${key}:${index}`, session.sessionId)).join("") : '<small>正在读取差异…</small>'}</div>${changes.restorable && !turn.changesRestored && !turnGit?.hasReceipt(session, turn) && !isBusySession(session) ? `<button type="button" class="diff-undo" data-action="turn-feature" data-feature="undo" data-session-id="${esc(session.sessionId)}" data-turn-id="${esc(turn.turnId)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m9 4-5 5 5 5M4 9h10a6 6 0 1 1 0 12"/></svg>撤销本轮改动</button>` : ""}</details>${turnGit?.markup(session, turn) || ""}</section>`;
  }
  function renderFileDiff(file, key, sessionId) {
    if (isLocalImage(file.path) && (file.deleted || file.status === "D")) return `<div class="file-image-diff"><div class="file-image-name">${esc(file.path)}</div><small>图片已删除</small></div>`;
    const editor = standaloneFiles?.diffButton(sessionId, file) || "";
    if (isLocalImage(file.path)) return `<div class="editor-diff-file"><div class="file-image-diff"><div class="file-image-name">${esc(file.path)}</div>${renderImageGallery([{ path: file.path }], sessionId, `diff-image-${key}`)}</div>${editor}</div>`;
    const raw = (file.diff || "").trimEnd().split("\n"), first = raw.findIndex((line) => /^@@|^Binary files/.test(line));
    const lines = first >= 0 ? raw.slice(first) : [file.binary ? "二进制文件" : "文件权限变化"];
    const expanded = state.expandedDiffs.has(key), visible = expanded ? lines : lines.slice(0, 80);
    const body = visible.map((line) => `<span class="diff-line ${line.startsWith("@@") ? "diff-hunk" : line.startsWith("+") ? "diff-add" : line.startsWith("-") ? "diff-remove" : ""}">${esc(line) || " "}</span>`).join("\n");
    return `<div class="editor-diff-file"><details class="file-diff" ${state.openDiffFiles.has(key) ? "open" : ""} data-preserve="file-${esc(key)}"><summary data-action="toggle-file-diff" data-diff-key="${esc(key)}">${esc(file.path)} <span class="diff-added">+${file.added}</span> <span class="diff-removed">−${file.removed}</span></summary><pre class="diff-code">${body}</pre>${lines.length > 80 ? `<button type="button" class="diff-show-all" data-action="toggle-full-diff" data-diff-key="${esc(key)}">${expanded ? "收起" : `显示全部（${lines.length} 行）`}</button>` : ""}</details>${editor}</div>`;
  }
  let restoreConfirmation;
  function finishRestoreConfirmation(confirmed) {
    const pending = restoreConfirmation;
    restoreConfirmation = null;
    $("restore-confirm-dialog").close(confirmed ? "confirm" : "cancel");
    $("restore-confirm-shade").classList.add("hidden");
    pending?.returnFocus?.focus({ preventScroll: true });
    pending?.resolve(confirmed);
  }
  function confirmRestore(type, files) {
    const dialog = $("restore-confirm-dialog"), rewind = type === "rewind";
    $("restore-confirm-title").textContent = rewind ? "回退到本轮之前" : "撤销本轮改动";
    $("restore-confirm-description").textContent = `${rewind ? "将移除本轮及其后的聊天记录，并恢复以下文件。" : "将以下文件恢复到本轮开始前。"}这些文件之后的修改也会被覆盖。`;
    $("restore-confirm-files").replaceChildren(...(files.length ? files : ["（没有文件变更）"]).map((file) => { const item = document.createElement("li"); item.textContent = file; return item; }));
    $("restore-confirm-submit").textContent = rewind ? "回退" : "撤销改动";
    return new Promise((resolve) => {
      restoreConfirmation = { resolve, returnFocus: document.activeElement };
      $("restore-confirm-shade").classList.remove("hidden");
      dialog.showModal(); $("restore-confirm-submit").focus();
    });
  }
  $("restore-confirm-form").addEventListener("submit", (event) => { event.preventDefault(); finishRestoreConfirmation(true); });
  $("restore-confirm-cancel").addEventListener("click", () => finishRestoreConfirmation(false));
  $("restore-confirm-dialog").addEventListener("cancel", (event) => { event.preventDefault(); finishRestoreConfirmation(false); });
  $("restore-confirm-dialog").addEventListener("click", (event) => {
    if (event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) finishRestoreConfirmation(false);
  });
  $("restore-confirm-dialog").addEventListener("keydown", (event) => {
    if (!["Escape", "Enter"].includes(event.key) || event.isComposing) return;
    event.preventDefault(); event.stopPropagation(); finishRestoreConfirmation(event.key === "Enter");
  });
  async function runTurnFeature(type, sessionId, targetTurnId) {
    let confirmed = false;
    if (["rewind", "undo"].includes(type)) {
      const response = await fetch(`/api/sessions/restore-preview?sessionId=${encodeURIComponent(sessionId)}&turnId=${encodeURIComponent(targetTurnId)}&type=${type}`);
      const preview = await response.json(); if (!preview.ok) { desktopFeedback(preview.error); return; }
      confirmed = await confirmRestore(type, preview.files);
      if (!confirmed) return;
    }
    const clientMessageId = crypto.randomUUID();
    if (type === "fork") state.pendingFork = clientMessageId;
    const response = await apiPost("/api/sessions/command", { sessionId, type, clientMessageId, targetTurnId, confirmed });
    const result = await response.json();
    if (!result.ok) { if (type === "fork") state.pendingFork = ""; desktopFeedback(result.error || "操作未完成"); return; }
    state.metaMoreOpen = false; state.detailEtag = "";
    if (!state.streamConnected) await poll(true);
  }
  function followCompletedFork(session) {
    if (!state.pendingFork) return;
    const command = (session.commands || []).find((c) => c.clientMessageId === state.pendingFork);
    if (!command || !["delivered", "rejected", "unknown"].includes(command.status)) return;
    state.pendingFork = "";
    if (command.result?.forkSessionId) selectSession(command.result.forkSessionId);
  }

  function buildCompletedTurnDescriptor(session, turn) {
    if (["pending", "starting", "rejected", "unknown"].includes(turn.status) || !turn.stoppedBeforeDelivery && ["rejected", "unknown"].includes(turn.deliveryStatus)) return pendingTurnDescriptor(session, turn);
    const turnKey = `${session.sessionId}:${turn.turnId}`;
    const isExpanded = state.expandedTurns.has(turnKey);
    const promptExpanded = state.expandedPrompts.has(turnKey);
    const steps = turn.steps || [];
    const lastStep = steps[steps.length - 1];
    const images = turnImages(session, turn);
    const finalText = turn.finalMessage || turn.latestMessage || "";
    const sig = [
      turn.status, turn.stoppedDescendants, turn.commandType, turn.permissionOverrideOnce, turn.permissionEscalated, JSON.stringify(turn.injections || []), JSON.stringify(turn.approvals || []), JSON.stringify(turn.interactionNotices || []), JSON.stringify(turn.changes || {}), Boolean(state.diffCache[turnKey]), state.openDiffCards.has(turnKey), [...state.openDiffFiles].filter((key) => key.startsWith(turnKey + ":")).join(","), [...state.expandedDiffs].filter((key) => key.startsWith(turnKey + ":")).join(","), turn.changesRestored, JSON.stringify(session.compactions || []), Boolean(session.capabilities?.fork), Boolean(session.capabilities?.rewind), isBusySession(session),
      JSON.stringify(images), JSON.stringify(turn.plan), JSON.stringify(turn.notices), JSON.stringify(steps.filter(step => step.kind === "reasoning")),
      JSON.stringify(steps.filter(step => step.changes || step.progressMessage).map(step => [step.id, step.changes, step.progressMessage])),
      state.diffCache[turnKey] && standaloneFiles?.editorName(), conversationSearch?.source(turnKey),
      turnGit?.signature(session, turn),
      turn.durationMs ?? "",
      turn.firstOutputMs ?? "",
      steps.length,
      lastStep?.id || "",
      (turn.userMessage || "").length,
      promptExpanded ? 1 : 0,
      finalText.length,
      isExpanded ? 1 : 0,
      expandedSigForPrefix(`${turnKey}:`),
    ].join("|");

    return {
      key: `turn:${turn.turnId}`,
      type: "turn",
      sig,
      renderHtml: () => {
        const duration = formatDuration(turn.durationMs).replace(/(\d+)分 (\d+)秒$/, (_, minutes, seconds) => `${minutes}分${seconds.padStart(2, "0")}秒`);
        const durLabel = turn.durationMs ? `用时 ${turn.status === "interrupted" ? formatChatDuration(turn.durationMs) : duration}` : "过程详情";
        const visible = steps;
        const replies = visible.filter(isReplyStep);
        const finalIndex = replies.findLastIndex((step) => String(step.detail).trim() === finalText.trim());
        const renderFinal = () => renderAssistantReply(finalText, session.sessionId, `${turnKey}:reply:${finalIndex < 0 ? replies.length : finalIndex}`);
        const hasProcess = visible.some((s) => s.kind !== "agentMessage") || conversationSearch?.source(turnKey) === "reply" && replies.length > 1;
        let bodyHtml = "";
        if (hasProcess && isExpanded) {
          bodyHtml = renderStepSequence(visible, turnKey, false, session.sessionId).join("");
          if (finalText && finalIndex < 0) bodyHtml += renderFinal();
        } else if (finalText || hasProcess) {
          const deniedSteps = visible.filter((s) => s.denied || s.kind === "deniedAction");
          const deniedHtml = deniedSteps.map((s) => renderFlowItem(s, turnKey, session.sessionId)).join("");
          bodyHtml = `${collapsedThinking(visible)}${deniedHtml}${finalText ? renderFinal() : ""}`;
        }

        const leftHead = hasProcess
          ? `<button type="button" class="turn-duration-btn ${isExpanded ? "" : "collapsed"}" data-action="toggle-turn" data-turn-key="${esc(turnKey)}">
              <span>${esc(durLabel)}</span>
              <svg class="dur-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg>
            </button>`
          : turn.durationMs
            ? `<div class="turn-duration-btn" style="cursor:default"><span>${esc(durLabel)}</span></div>`
            : `<span></span>`;

        const copyBtn = turnFeatureMenu(session, turn, finalText);

        const headerHtml = leftHead || copyBtn ? `<div class="turn-head-row"><div class="turn-head-left">${leftHead}${firstOutputLabel(turn)}${turn.status === "interrupted" ? `<span class="turn-note turn-interrupted">已停止${turn.stoppedDescendants ? `（含 ${turn.stoppedDescendants} 个子会话）` : ""}</span>` : ""}</div>${copyBtn}</div>` : "";
        return `
          <div class="turn-group" data-block-key="turn:${esc(turn.turnId)}" data-sig="${esc(sig)}">
            ${renderTurnPrompt(session, turn, turnKey)}
            ${turnNotices(turn)}
            ${turnContent.renderPlan(turn.plan, turnKey)}
            ${headerHtml}
            ${bodyHtml ? `<div class="turn-flow">${bodyHtml}</div>` : ""}
            ${renderImageGallery(images, session.sessionId, `turn-images-${turn.turnId}`)}
            ${sandboxRetryButton(session, turn)}
            ${interactionNotices(turn)}
            ${turnDiffCard(session, turn)}
            ${(session.compactions || []).filter((c) => c.afterTurnId === turn.turnId).map(() => '<div class="context-boundary">已压缩上下文</div>').join("")}
          </div>
        `;
      },
    };
  }

  function buildActiveTurnDescriptor(session, runningTurn) {
    const activeTurnId = runningTurn?.turnId || "live";
    const keyPrefix = `${session.sessionId}:${activeTurnId}`;
    const prompt = runningTurn?.userMessage || "";
    const steps = runningTurn?.steps || [];
    const startMs = session.turnStartedAtMs || runningTurn?.startedAtMs;
    const cs = session.currentStep;

    const promptExpanded = state.expandedPrompts.has(keyPrefix);
    const headSig = `${prompt.length}|${promptExpanded ? 1 : 0}|${startMs}|${runningTurn?.firstOutputMs ?? ""}|${runningTurn?.commandType || ""}|${Boolean(runningTurn?.permissionOverrideOnce)}|${Boolean(runningTurn?.permissionEscalated)}|${JSON.stringify(runningTurn?.injections || [])}|${JSON.stringify(session.pendingApprovals || [])}|${JSON.stringify(runningTurn?.interactionNotices || [])}|${JSON.stringify(runningTurn?.notices)}|${JSON.stringify(runningTurn?.plan)}`;
    // Only entering/leaving preview mode changes the card. Output chunks update its text directly.
    const stepsSig = [
      JSON.stringify(steps.map(s => [s.id, s.kind, s.status, s.label, s.detail, s.imagePath, s.image, s.images, s.toolInput,
        s.outputPreview?.length, hasLiveOutput(s), s.changes, s.progressMessage, s.kind === "reasoning" && s.startedAtMs])),
      expandedSigForPrefix(`${keyPrefix}:`),
    ].join("|");
    const ls = session.liveStream;
    const streamText = ls?.text || "";
    const liveReplyKey = `${keyPrefix}:reply:${steps.filter(isReplyStep).length}`;
    const streamSig = `${liveReplyKey}|${streamText.length}|${streamText.slice(-32)}`;
    const statusLabelText = runStatusLabel(cs, session);
    const liveReasoning = steps.findLast(step => step.kind === "reasoning" && step.status === "running");
    const hasThinking = statusLabelText === "正在思考" && Boolean(liveReasoning);
    const statusShapeSig = [JSON.stringify(runningTurn?.reconnecting), hasThinking, liveReasoning?.id, session.status, cs?.kind,
      cs?.id, cs?.status, statusLabelText === "正在思考" ? "" : cs?.startedAtMs, startMs].join("|");
    const statusSig = `${statusShapeSig}|${statusLabelText}`;

    const renderHead = () => `
      ${renderTurnPrompt(session, runningTurn, keyPrefix)}
      ${turnNotices(runningTurn)}
      ${turnContent.renderPlan(runningTurn?.plan, keyPrefix, true)}
      ${firstOutputLabel(runningTurn)}
      ${interactionNotices(runningTurn)}
      ${state.viewMode !== "single" ? approvalCards(sessionApprovals(session)) : ""}
    `;
    const renderSteps = () => renderStepSequence(steps, keyPrefix, true, session.sessionId).join("") + renderImageGallery(turnImages(session, runningTurn || {}), session.sessionId, `turn-images-${activeTurnId}`);
    const renderLiveStream = () => streamText ? `<div class="live-stream-text">${renderAssistantMarkdown(streamText, session.sessionId, liveReplyKey, true)}<span class="live-stream-cursor" aria-hidden="true"></span></div>` : "";
    const renderStatus = () => runningTurn?.reconnecting ? `<div class="turn-reconnecting"><span class="cli-spinner"></span>上游重连中 ${runningTurn.reconnecting.attempt}/${runningTurn.reconnecting.total}</div>` : hasThinking ? renderTurnTime(startMs) : renderLiveStatusRow(cs, session, startMs);

    return {
      key: `active:${activeTurnId}`,
      type: "active",
      headSig,
      stepsSig,
      liveCommands: steps.filter(hasLiveOutput),
      streamSig,
      statusSig,
      statusShapeSig,
      statusLabelText,
      renderHead,
      renderSteps,
      renderLiveStream,
      renderStatus,
      renderFull: () => `
        <div class="turn-group" data-block-key="active:${esc(activeTurnId)}" data-head-sig="${esc(headSig)}" data-steps-sig="${esc(stepsSig)}" data-stream-sig="${esc(streamSig)}" data-status-sig="${esc(statusSig)}" data-status-shape="${esc(statusShapeSig)}">
          <div class="turn-active-head">${renderHead()}</div>
          <div class="turn-flow">
            <div class="turn-active-steps">${renderSteps()}</div>
            <div class="turn-live-stream${streamText ? "" : " hidden"}">${renderLiveStream()}</div>
            <div class="live-status-row">${renderStatus()}</div>
          </div>
        </div>
      `,
    };
  }

  function reconcileBlocks(streamEl, sessionId, descriptors) {
    let mutated = false;
    if (streamEl.dataset.sessionId !== sessionId) {
      streamEl.dataset.sessionId = sessionId;
      streamEl.innerHTML = "";
      mutated = true;
    }

    const existing = new Map();
    for (const c of Array.from(streamEl.children)) {
      if (c.dataset.blockKey) existing.set(c.dataset.blockKey, c);
    }
    const keep = new Set(descriptors.map((d) => d.key));
    for (const [k, node] of existing.entries()) {
      if (!keep.has(k)) { node.remove(); existing.delete(k); mutated = true; }
    }

    descriptors.forEach((d, i) => {
      let node = existing.get(d.key);
      if (!node) {
        node = createElFromHtml(d.type === "active" ? d.renderFull() : d.renderHtml());
        streamEl.insertBefore(node, streamEl.children[i] || null);
        if (d.type === "active" && d.liveCommands.length) restoreScroll(node);
        mutated = true;
        return;
      }
      if (d.type === "active") {
        if (node.dataset.headSig !== d.headSig) {
          const el = node.querySelector(".turn-active-head");
          if (el) syncMarkup(el, d.renderHead());
          node.dataset.headSig = d.headSig;
          mutated = true;
        }
        if (node.dataset.stepsSig !== d.stepsSig) {
          const el = node.querySelector(".turn-active-steps");
          if (el) {
            const sc = captureScroll(el);
            syncMarkup(el, d.renderSteps());
            restoreScroll(el, sc);
          }
          node.dataset.stepsSig = d.stepsSig;
          mutated = true;
        } else {
          for (const step of d.liveCommands) {
            const output = node.querySelector(`[data-step-key="${CSS.escape(step.id)}"] .flow-live-output`);
            if (!output || output.textContent === step.liveOutput) continue;
            const follow = followingOutput(output);
            syncMarkup(output, esc(step.liveOutput));
            if (follow) output.scrollTop = output.scrollHeight;
            mutated = true;
          }
        }
        if (node.dataset.streamSig !== d.streamSig) {
          const el = node.querySelector(".turn-live-stream");
          if (el) {
            const html = d.renderLiveStream();
            syncMarkup(el, html);
            el.classList.toggle("hidden", !html);
          }
          node.dataset.streamSig = d.streamSig;
          mutated = true;
        }
        if (node.dataset.statusSig !== d.statusSig) {
          const el = node.querySelector(".live-status-row");
          if (el) {
            const mainEl = node.dataset.statusShape === d.statusShapeSig ? el.querySelector(".live-status-main") : null;
            if (mainEl) {
              mainEl.textContent = d.statusLabelText;
            } else {
              el.innerHTML = d.renderStatus();
            }
          }
          node.dataset.statusSig = d.statusSig;
          node.dataset.statusShape = d.statusShapeSig;
          mutated = true;
        }
      } else if (node.dataset.sig !== d.sig) {
        const rep = createElFromHtml(d.renderHtml());
        syncMarkup(node, rep.innerHTML);
        node.className = rep.className;
        node.dataset.sig = d.sig;
        mutated = true;
      }
      if (streamEl.children[i] !== node) {
        streamEl.insertBefore(node, streamEl.children[i] || null);
        mutated = true;
      }
    });
    return mutated;
  }

  function renderBatchCard(session) {
    const wrap = $("detail-batch-card");
    const b = session.batchInfo;
    if (!b || !Array.isArray(b.tasks) || !b.tasks.length) {
      wrap.classList.add("hidden");
      wrap.dataset.sig = "";
      return;
    }
    wrap.classList.remove("hidden");
    const sig = [
      b.id,
      b.doneCount,
      b.totalCount,
      session.sessionId,
      ...b.tasks.map((t) => `${t.sessionId}:${t.state}:${t.cleanedAtMs || ""}:${t.diff?.shortstat || ""}:${(t.diff?.files || []).length}`),
    ].join("|");
    if (wrap.dataset.sig === sig) return;
    wrap.dataset.sig = sig;

    const tasksHtml = b.tasks
      .map((t) => {
        const isCurrent = t.sessionId === session.sessionId;
        const stCls = ["running", "starting", "interrupting"].includes(t.state) ? "running" : t.state === "failed" ? "failed" : "completed";
        const filesText = t.diff?.files?.length ? t.diff.files.join("\n") : "（工作区暂无未提交变更）";
        const statText = t.diff?.shortstat || (t.state === "done" || t.state === "completed" ? "已完成" : t.state);
        return `
          <details class="batch-task-item">
            <summary>
              <span style="display:inline-flex;align-items:center;gap:7px;min-width:0">
                <span class="status-dot ${stCls}"></span>
                <strong>${esc(t.label || `任务 #${t.index + 1}`)}</strong>
                <span class="flow-tag provider-${esc(t.provider || "")}" style="${esc(providerStyle(t.provider || ""))}">${esc(t.provider || "")}</span>
              </span>
              <span style="display:inline-flex;align-items:center;gap:8px;flex-shrink:0;font-size:11.5px;color:var(--fg-muted)">
                <span>${esc(statText)}</span>
                ${
                  t.sessionId && !isCurrent
                    ? `<button type="button" class="copy-btn" data-action="select" data-id="${esc(t.sessionId)}">查看</button>`
                    : isCurrent
                      ? '<span class="legacy-tag">当前</span>'
                      : ""
                }
              </span>
            </summary>
            <div class="batch-task-files">${t.branch ? `分支: ${esc(t.branch)} → ${esc(t.baseBranch || "原分支")}\n` : ""}${t.worktree ? `目录: ${esc(t.worktree)}\n\n` : ""}${esc(filesText)}</div>
            ${t.worktree ? t.cleanedAtMs ? `<div class="batch-cleanup-note">${t.mergedAtMs ? "已合并并清理" : "已放弃"}</div>` : `<button type="button" class="copy-btn batch-cleanup-btn" data-action="cleanup-worktree" data-batch-id="${esc(b.id)}" data-task-index="${t.index}" ${["queued", "starting", "running", "interrupting"].includes(t.state) ? "disabled" : ""}>放弃工作树</button>` : ""}
          </details>
        `;
      })
      .join("");

    wrap.innerHTML = `
      <div class="batch-card">
        <div class="batch-card-head">
          <span class="batch-card-title">并行批次 Worktree 汇总（${b.doneCount}/${b.totalCount} 已完成）</span>
          ${b.mergeCommand ? `<button type="button" class="copy-btn" data-action="copy" data-text="${esc(b.mergeCommand)}" title="${esc(b.mergeCommand)}">复制合并命令</button>` : ""}
        </div>
        ${tasksHtml}
      </div>
    `;
  }

  function renderSwitcherDropdown() {
    const menu = $("switcher-menu");
    $("btn-switcher").setAttribute("aria-expanded", state.menuOpen ? "true" : "false");
    menu.classList.toggle("hidden", !state.menuOpen);
    if (!state.menuOpen) return;

    const sessions = state.snapshot?.sessions || [];
    const box = $("switcher-options");
    const sig = sessions.map((s) => `${s.sessionId}:${s.sessionId === state.selectedId ? 1 : 0}:${s.status}:${s.title}`).join("|");
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.innerHTML = sessionMenuItems(getSelectedSession()) + sessions
      .map(
        (s) => `
          <button class="switcher-opt ${s.sessionId === state.selectedId ? "selected" : ""}" type="button" data-action="select" data-id="${esc(s.sessionId)}">
            <span class="status-dot ${esc(dotStatusClass(s))}"></span>
            <span class="switcher-opt-main">
              <div class="switcher-opt-title">${esc(cleanSessionTitle(s.title))}</div>
              <div class="switcher-opt-sub">${esc(sessionRouteLabel(s))} · ${esc(formatSummaryStatus(s))}</div>
            </span>
          </button>
        `
      )
      .join("");
  }

  function renderDetailChain(session) {
    const bar = $("detail-chain-bar");
    const siblings = chainSiblings(session);
    bar.classList.toggle("hidden", siblings.length < 2);
    if (siblings.length < 2 || isPlatformMaster(session)) {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      return;
    }
    const latest = siblings.at(-1);
    bar.innerHTML = `<span class="chain-master" title="${esc(latest.masterTitle)}">主: ${esc(latest.masterCallerLabel || latest.masterCaller)}</span>${siblings.map((s, index) => {
      const running = ["running", "starting", "interrupting"].includes(s.status);
      const duration = running && s.turnStartedAtMs
        ? `<span class="live-elapsed" data-start="${s.turnStartedAtMs}">${esc(formatDuration(Date.now() - s.turnStartedAtMs))}</span>`
        : esc(formatDuration(s.lastDurationMs));
      return `<span class="chain-arrow" aria-hidden="true">→</span><button type="button" class="chain-nav-step ${s.sessionId === session.sessionId ? "active" : ""}" data-action="select" data-id="${esc(s.sessionId)}" ${s.sessionId === session.sessionId ? 'aria-current="step"' : ""} data-direct="true" title="${esc(cleanSessionTitle(s.title))}"><span class="status-dot ${esc(dotStatusClass(s))}"></span><span>${index < 20 ? String.fromCodePoint(0x2460 + index) : `#${index + 1}`} ${esc(s.providerLabel)}${duration ? ` · ${duration}` : ""}</span></button>`;
    }).join("")}`;
  }

  function addDelegationBlocks(session, descriptors) {
    const delegatedIds = new Set((session.delegations || []).map(item => item.childSessionId));
    const children = (session.childResults || []).filter(child => !delegatedIds.has(child.sessionId)).map(child => ({ clientMessageId: `child-${child.sessionId}`, childSessionId: child.sessionId, title: child.title, target: { name: child.title, provider: child.provider }, status: child.status, summary: child.summary, images: child.images, permissionMode: child.permissionMode, permissionSource: child.permissionSource, ts: child.createdAtMs }));
    for (const item of [...session.delegations || [], ...children]) {
      const sig = JSON.stringify(item), key = `delegation:${item.clientMessageId}`;
      const status = ({ local: "正在派发", accepted: "正在派发", dispatching: "正在派发", starting: "正在启动", running: "进行中", queued: "已排队", completed: "已完成", waiting_input: "等待输入", waiting_approval: "等待批准", interrupted: "已停止", failed: "失败", rejected: "派发失败", unknown: "投递未确认" })[item.status] || "正在派发";
      const prompt = item.attachments?.length ? renderUserBubble(item.prompt, key, [], session.sessionId, item.attachments) : `<p class="delegation-prompt">${esc(item.prompt)}</p>`;
      const d = { key, type: "static", atMs: item.ts, sig, renderHtml: () => `<article class="delegation-card ${item.error ? "is-error" : ""}" data-block-key="${esc(key)}" data-sig="${esc(sig)}" data-client-message-id="${esc(item.clientMessageId)}"><div class="delegation-head">${providerMark(item.target?.provider, "tiny", Boolean(item.target?.customProviderId), `delegation-${session.sessionId}-${item.clientMessageId}`)}<strong>${esc(item.target?.name || "子会话")}</strong><span class="delegation-status">${esc(status)}</span>${item.childSessionId ? `<button type="button" class="link-btn" data-action="select" data-direct="true" data-id="${esc(item.childSessionId)}">打开会话 ↗</button>` : ""}</div>${prompt}${item.permissionMode ? `<small class="session-permission-source">${esc(permissionStamp(item))}</small>` : ""}${item.summary ? `<p class="delegation-summary">${esc(item.summary)}</p>` : ""}${renderImageGallery(item.images, item.childSessionId, `delegation-images-${item.clientMessageId}`)}${item.error ? `<p class="delegation-error">${esc(item.error)}</p>` : ""}</article>` };
      const index = descriptors.findIndex(block => block.atMs > item.ts);
      descriptors.splice(index < 0 ? descriptors.length : index, 0, d);
    }
  }

  function renderDetailUsage(session) {
    const bar = $("detail-usage-bar");
    const usage = session.usage;
    const alertVisible = session.status === "waiting_input" && Boolean(session.questionInfo);
    const hasContext = session.capabilities?.contextUsage && Number.isFinite(session.contextUsage?.used) && session.contextUsage.limit > 0;
    const visible = !hasContext && !alertVisible && usage && typeof usage.total === "number" && Number.isFinite(usage.total) && usage.total >= 0;
    bar.classList.toggle("hidden", !visible);
    if (!visible) {
      bar.innerHTML = "";
      bar.dataset.sig = "";
      return;
    }
    if (isPlatformMaster(session)) {
      bar.classList.add("usage-inline");
      bar.title = usageTitle(usage);
      const cache = usage.input > 0 && usage.cacheRead != null ? ` · 缓存命中 ${Math.round(usage.cacheRead / usage.input * 100)}%` : "";
      bar.textContent = `本轮 ${formatTokens(usage.total)} tokens${cache}${session.contextPercent != null ? ` · 上下文 ${session.contextPercent}%` : ""}${session.lastDurationMs ? ` · 用时 ${formatDuration(session.lastDurationMs)}` : ""}`;
      return;
    }
    bar.classList.remove("usage-inline");
    const sig = `${session.sessionId}:${JSON.stringify(usage)}`;
    if (bar.dataset.sig === sig) return;
    bar.dataset.sig = sig;
    const stat = (label, value, title) => `<span class="usage-stat" title="${esc(title)}">${label} <strong>${esc(value)}</strong></span>`;
    const total = stat("总计", `${usage.estimatedOnly ? "约 " : ""}${formatTokens(usage.total)}`, `总计 ${exactTokens(usage.total)} Token`);
    if (usage.estimatedOnly) {
      bar.innerHTML = `<div class="usage-stats">${total}</div>`;
      return;
    }
    const fresh = newInput(usage);
    const inputShare = usagePercent(usage.input, usage.total).toFixed(1);
    const outputShare = usagePercent(usage.output, usage.total).toFixed(1);
    const cacheRate = usage.cacheRead === null || usage.input === null ? "未知" : `${usagePercent(usage.cacheRead, usage.input).toFixed(1)}%`;
    const stats = [
      total,
      stat("输入", `${formatTokens(usage.input)}${usage.input === null || usage.total === null ? "" : ` (${inputShare}%)`}`, `输入 ${exactTokens(usage.input)} Token（含缓存）`),
      stat("新输入", formatTokens(fresh), `新输入 ${exactTokens(fresh)} Token`),
      stat("缓存命中", cacheRate, `缓存命中 ${exactTokens(usage.cacheRead)} / 输入 ${exactTokens(usage.input)} Token`),
    ];
    if (usage.cacheWrite > 0) stats.push(stat("缓存写", formatTokens(usage.cacheWrite), `缓存写 ${exactTokens(usage.cacheWrite)} Token`));
    stats.push(stat("输出", `${formatTokens(usage.output)}${usage.output === null || usage.total === null ? "" : ` (${outputShare}%)`}${usage.reasoning > 0 ? ` · 思考 ${formatTokens(usage.reasoning)}` : ""}`, `输出 ${exactTokens(usage.output)} Token（含思考 ${exactTokens(usage.reasoning)}）`));
    if (usage.mainThreadOnly) stats.push('<span class="usage-scope">仅主线程</span>');
    const segment = (kind, value, title) => `<span class="usage-segment usage-${kind}" style="width:${usagePercent(value, usage.total).toFixed(4)}%" title="${esc(title)}"></span>`;
    bar.innerHTML = `<div class="usage-stats">${stats.join("")}</div><div class="usage-ratio" role="img" aria-label="${esc(usageTitle(usage))}">${segment("cache", usage.cacheRead, `缓存命中 ${exactTokens(usage.cacheRead)} Token`)}${segment("input", fresh + usage.cacheWrite, `新输入 ${exactTokens(fresh)} · 缓存写 ${exactTokens(usage.cacheWrite)} Token`)}${segment("output", usage.output, `输出 ${exactTokens(usage.output)} Token（含思考 ${exactTokens(usage.reasoning)}）`)}</div>`;
  }

  function queueMarkup(session) {
    const items = (session.queuedMessages || []).filter((item) => item.queued !== false);
    if (!items.length) return "";
    return `<div class="queue-caption">排队消息 ${items.length}${session.queuePaused || ["interrupted", "failed"].includes(session.status) ? " · 已暂停，继续或发送消息可恢复" : " · 本轮结束后发送"}</div>${items.map((item) => {
      const { images, files } = Attachments.bubbleMarkup(item.attachments, session.sessionId, isDesktop);
      return `<div class="queue-item" data-id="${esc(item.id)}" data-queue-id="${esc(item.id)}" data-session-id="${esc(session.sessionId)}">${state.queuedEdits[item.id] !== undefined ? `<textarea class="queue-editor" data-queue-editor="${esc(item.id)}">${esc(state.queuedEdits[item.id])}</textarea>${images}${files}<div class="queue-actions"><button type="button" class="link-btn" data-action="queue-save">保存</button><button type="button" class="link-btn" data-action="queue-cancel">取消</button></div>` : `<div class="msg-user queue-bubble">${images}${esc(item.prompt)}${files}</div><div class="queue-actions"><span>已排队 ·</span><button type="button" class="link-btn" data-action="queue-send-now">立即发送</button><span aria-hidden="true">/</span><button type="button" class="link-btn" data-action="queue-edit">编辑</button><span aria-hidden="true">/</span><button type="button" class="link-btn" data-action="queue-remove">移除</button></div>`}</div>`;
    }).join("")}`;
  }
  function renderQueuedMessages(session) {
    const wrap = $("queue-list"), html = queueMarkup(session);
    wrap.classList.toggle("hidden", !html);
    if (wrap.dataset.sig !== html) { syncMarkup(wrap, html); wrap.dataset.sig = html; }
  }

  function updateSilenceBadge(session = getSelectedSession()) {
    const badge = $("detail-silence");
    const minutes = Math.floor((Date.now() - (session?.updatedAtMs || Date.now())) / 60_000);
    const silent = ["running", "starting", "interrupting"].includes(session?.status) && minutes >= 10;
    badge.classList.toggle("hidden", !silent);
    if (silent) badge.textContent = `已 ${minutes} 分钟无输出`;
  }

  const sessionSearch = { query: "", hits: [], index: -1, sessionId: "" };
  function clearSessionSearchMarks() {
    for (const mark of $("detail-stream").querySelectorAll("mark.session-search-hit")) {
      const parent = mark.parentNode;
      mark.replaceWith(document.createTextNode(mark.textContent));
      parent?.normalize();
    }
  }
  function moveSessionSearch(delta) {
    const { hits } = sessionSearch;
    if (!hits.length) { $("session-search-count").textContent = "0/0"; return; }
    sessionSearch.index = (sessionSearch.index + delta + hits.length) % hits.length;
    hits.forEach((marks, i) => marks.forEach((mark) => mark.classList.toggle("is-current", i === sessionSearch.index)));
    const [hit] = hits[sessionSearch.index];
    for (let el = hit.parentElement; el; el = el.parentElement) if (el.tagName === "DETAILS") el.open = true;
    turnContent.revealCodeHit(hit);
    hit.scrollIntoView({ block: "center", behavior: "smooth" });
    state.autoFollow = false;
    $("session-search-count").textContent = `${sessionSearch.index + 1}/${hits.length}`;
  }
  function highlightSessionSearch(scroll = true) {
    clearSessionSearchMarks();
    const oldIndex = sessionSearch.index;
    sessionSearch.hits = sessionSearch.query && document.createTreeWalker ? turnContent.searchHits($("detail-stream"), sessionSearch.query) : [];
    sessionSearch.index = Math.min(Math.max(0, oldIndex), sessionSearch.hits.length - 1);
    $("session-search-count").textContent = sessionSearch.hits.length ? `${sessionSearch.index + 1}/${sessionSearch.hits.length}` : "0/0";
    if (scroll && sessionSearch.hits.length) moveSessionSearch(0);
    else sessionSearch.hits[sessionSearch.index]?.forEach((mark) => mark.classList.add("is-current"));
  }
  function runSessionSearch() {
    sessionSearch.query = $("session-search-input").value.trim(); sessionSearch.index = -1;
    const session = getSelectedSession(), query = sessionSearch.query.toLocaleLowerCase();
    if (session && query) {
      for (const turn of session.turns || []) {
        const text = [turn.userMessage, turn.finalMessage, turn.latestMessage, ...(turn.steps || []).flatMap((step) => [step.label, step.detail, step.outputPreview])].filter(Boolean).join("\n").toLocaleLowerCase();
        if (!text.includes(query)) continue;
        const key = `${session.sessionId}:${turn.turnId}`;
        state.expandedTurns.add(key); state.expandedPrompts.add(key);
        for (const step of turn.steps || []) state.expandedActions.add(`${key}:${step.id}`);
      }
      render();
      // Group bodies are lazy, so expose their contents after expanding the turn.
      for (const button of $("detail-stream").querySelectorAll("[data-group-key]")) state.expandedGroups.add(button.dataset.groupKey);
      render();
    }
    highlightSessionSearch();
  }
  function openSessionSearch() {
    if (!state.selectedId || state.canvas !== "detail") return;
    if (sessionSearch.sessionId !== state.selectedId) { sessionSearch.sessionId = state.selectedId; $("session-search-input").value = ""; sessionSearch.query = ""; }
    $("session-search-bar").classList.remove("hidden"); $("session-search-input").focus();
  }
  function closeSessionSearch() {
    $("session-search-bar").classList.add("hidden"); clearSessionSearchMarks();
    sessionSearch.query = ""; sessionSearch.hits = []; sessionSearch.index = -1;
  }

  function selectedChildTurn(session) {
    const id = state.detailTurnId;
    if (!id) return conversationSearch?.turn(session.sessionId);
    if (session.focusedTurn?.turnId === id) return session.focusedTurn;
    return hubSessionDetail(session).collaborationTurns?.find((turn) => turn.turnId === id);
  }

  function renderChildBreadcrumb(session, child) {
    $("detail-switcher").classList.toggle("hidden", child);
    const crumb = $("child-breadcrumb");
    crumb.classList.toggle("hidden", !child);
    if (!child) return;
    const masterId = session.masterSessionId, master = getSessionById(masterId);
    const focused = selectedChildTurn(session);
    const runId = focused ? focused.runId : session.runId;
    const recorded = state.snapshot?.runs?.find((run) => run.masterSessionId === masterId && run.runId === runId);
    const legacy = !runId && collaborationRuns(workspaceSessions(session)).findLast((run) => focused
      ? run.steps.some((step) => step.sessionId === session.sessionId && step.turnId === focused.turnId)
      : run.sessions.some((member) => member.sessionId === session.sessionId));
    const taskTitle = cleanSessionTitle(recorded?.title || focused?.runTitle || (runId && session.runTitle) || master?.title || session.masterTitle || "协作任务");
    const project = master?.projectLabel || session.projectLabel || "最近";
    const step = cleanSessionTitle(focused?.label || focused?.roleLabel || (!focused && session.roleLabel) || session.title);
    const divider = '<span class="breadcrumb-divider" aria-hidden="true">›</span>';
    syncMarkup(crumb, `<span title="${esc(project)}">${newUiIcon("folder")}${esc(project)}</span>${divider}<button type="button" data-action="select-chain" data-master-id="${esc(masterId)}" data-latest-id="${esc(master?.sessionId || session.sessionId)}" data-run-id="${esc(runId || legacy?.id || "")}" title="${esc(taskTitle)}">${esc(taskTitle)}</button>${divider}<strong aria-current="page" title="${esc(step)}">${esc(step)}</strong>`);
  }

  function renderDetailView(session) {
    session = withPendingMessages(session);
    if (sessionSearch.sessionId && sessionSearch.sessionId !== session.sessionId) {
      closeSessionSearch(); sessionSearch.sessionId = session.sessionId; $("session-search-input").value = "";
    }
    const dotCls = `status-dot ${dotStatusClass(session)}`;
    if ($("switcher-dot").className !== dotCls) $("switcher-dot").className = dotCls;
    const title = displaySessionTitle(session);
    if ($("switcher-title").textContent !== title) $("switcher-title").textContent = title;
    standaloneFiles?.project(session);

    const isRunning = isBusySession(session);
    const platform = isPlatformMaster(session);
    const child = isLinkedChild(session);
    renderChildBreadcrumb(session, child);
    $("detail-content").classList.toggle("platform-master", platform);
    $("detail-provider-mark").classList.toggle("hidden", !platform);
    const headerMark = platform ? providerMark(session.provider, "", Boolean(session.customProviderId), "detail-header") : "";
    if ($("detail-provider-mark").innerHTML !== headerMark) $("detail-provider-mark").innerHTML = headerMark;
    const tabs = platform ? workspaceViewTabs("single") : "";
    if ($("detail-workspace-tabs").innerHTML !== tabs) $("detail-workspace-tabs").innerHTML = tabs;

    const budgetEl = $("detail-dispatch-budget"), budget = session.dispatchBudget;
    budgetEl.classList.toggle("hidden", !budget || budget.used < budget.limit);
    budgetEl.innerHTML = budget && budget.used >= budget.limit ? `顶层会话的派发额度已用完（${budget.used}/${budget.limit}） <button class="copy-btn" data-hub-action="add-budget" data-id="${esc(session.sessionId)}">追加 8 个额度</button>` : "";
    const denied = session.deniedActions || [], deniedEl = $("detail-denied-actions");
    deniedEl.classList.toggle("hidden", !denied.length);
    deniedEl.innerHTML = denied.length ? `<strong>被拒绝的操作 · ${denied.length}</strong><ul>${denied.map((action) => `<li><b>${esc(action.tool_name || action.tool || "工具")}</b> ${esc(action.tool_input?.command || action.tool_input?.path || action.reason || "当前权限模式拒绝了此操作")}</li>`).join("")}</ul>${!session.readonlyNative && !session.legacy ? `<button type="button" class="quick-reply-btn primary" data-action="sandbox-retry" data-session-id="${esc(session.sessionId)}" data-turn-id="${esc(session.activeTurnId || session.turns?.at(-1)?.turnId || "")}" ${isRunning ? 'disabled title="本轮结束后可续接"' : ""}>以完全访问重试本轮</button>` : ""}` : "";
    updateSilenceBadge(session);

    const pill = $("detail-status-pill");
    const pillCls = child ? "status-pill child-status-pill" : `status-pill ${dotStatusClass(session)}`;
    const childStatus = child ? sidebarSessionStatus(session) : "";
    const pillSig = `${pillCls}:${childStatus}:${session.status}:${isRunning ? session.turnStartedAtMs || "" : ""}`;
    if (pill.dataset.sig !== pillSig) {
      pill.dataset.sig = pillSig;
      pill.className = pillCls;
      if (child) {
        pill.innerHTML = taskStatusMarkup(childStatus);
      } else if (session.external) {
        pill.textContent = "外部主会话";
      } else if (session.status === "queued") {
        pill.textContent = "排队中";
      } else if (session.status === "interrupting") {
        pill.textContent = "正在中断…";
      } else if (isRunning && session.turnStartedAtMs) {
        pill.textContent = session.questionInfo?.nativeInteraction ? "等待输入" : "运行中";
      } else if (session.status === "waiting_input") {
        pill.textContent = session.questionInfo?.riskLevel === "high" ? "待用户确认" : "待主会话确认";
      } else if (session.status === "failed") {
        pill.textContent = "失败";
      } else if (session.status === "interrupted") {
        pill.textContent = "已中断";
      } else {
        pill.textContent = "已完成";
      }
    }

    renderSwitcherDropdown();

    const metaParts = [session.readonlyNative ? `原生 ${session.providerLabel} · 只读历史` : sessionRouteLabel(session)];
    if (session.project && session.project !== "无") metaParts.push(session.project);
    if (session.model) metaParts.push(session.effort ? `${session.model} · ${session.effort}` : session.model);
    const permBadge = formatPermissionBadge(session);
    const metaTitleParts = permBadge ? [...metaParts, permBadge.label] : metaParts;

    const metaEl = $("detail-meta");
    const metaSig = `${session.pinned}:${session.archived}:${session.noProject}|${session.sessionId}|${isRunning ? 1 : 0}|${state.logDrawerOpen ? 1 : 0}|${state.metaMoreOpen ? 1 : 0}|${JSON.stringify(session.host || {})}|${metaParts.join("|")}|${permBadge?.label || ""}|${permBadge?.cls || ""}|${session.takeoverCommand || ""}`;
    if (metaEl.dataset.sig !== metaSig) {
      metaEl.dataset.sig = metaSig;
      const metaChips = platform ? "" : metaParts.map((part, i) => `<span class="${i === 0 ? "meta-route-chip" : "meta-info-chip"}">${esc(part)}</span>`).join("");
      const permChipHtml = !platform && permBadge
        ? `<span class="meta-perm-chip ${permBadge.cls}" title="${esc(permBadge.title)}">${esc(permBadge.label)}</span>`
        : "";
      metaEl.innerHTML = `
        ${platform ? "" : `<span class="meta-left" title="${esc(metaTitleParts.join(" · "))}">${metaChips}${permChipHtml}<button type="button" class="meta-id-chip mono" data-action="copy" data-text="${esc(session.sessionId)}" title="复制完整 session_id">${esc(session.sessionId.slice(0, 8))}</button></span>`}
        <span class="meta-actions">
          ${isDesktop && session.nativeSessionId && !session.external ? `<button type="button" class="copy-btn" data-action="desktop-terminal" data-id="${esc(session.sessionId)}">终端接管</button>` : ""}
          ${!session.readonlyNative && !session.external ? `<button type="button" class="copy-btn ${state.logDrawerOpen ? "active" : ""}" data-action="toggle-logs" title="查看原始执行日志">日志</button>` : ""}
          <span class="meta-more-wrap">
            <button type="button" class="copy-btn meta-more-btn" data-action="toggle-meta-more" aria-expanded="${state.metaMoreOpen}" aria-label="更多会话操作" title="更多会话操作">···</button>
            <span class="meta-more-menu ${state.metaMoreOpen ? "" : "hidden"}">
              ${sessionMenuItems(session)}
              <button type="button" class="meta-menu-item" data-action="export-session" data-id="${esc(session.sessionId)}"><span aria-hidden="true">↓</span> 导出会话…</button>
              ${session.capabilities?.compact ? `<button type="button" class="meta-menu-item" data-action="turn-feature" data-feature="compact" data-session-id="${esc(session.sessionId)}">压缩上下文 /compact</button>` : ""}${session.host ? `<span class="meta-host-status" title="${esc(session.host.reason || session.host.transport || "")}">${({ resident: "常驻中", recycled: "已回收", fallback: "回落 exec", terminal: "终端接管中", starting: "正在连接宿主" })[session.host.status] || "宿主恢复中"}</span>` : ""}
              ${isDesktop && session.cwd ? `<button type="button" class="meta-menu-item" data-action="desktop-reveal" data-path="${esc(session.cwd)}">Finder 显示</button>` : ""}
              ${session.takeoverCommand ? `<button type="button" class="meta-menu-item" data-action="copy" data-text="${esc(session.takeoverCommand)}" title="复制终端接管命令">复制接管命令</button>` : ""}
              <button type="button" class="meta-menu-item mono" data-action="copy" data-text="${esc(session.sessionId)}">复制 ID (${esc(session.sessionId.slice(0, 8))})</button>
              ${isRunning ? `<button type="button" class="meta-menu-item danger" data-hub-action="stop" data-id="${esc(session.sessionId)}">停止</button>` : ""}
              ${!isRunning && !session.external ? `<button type="button" class="meta-menu-item danger" data-action="delete-session" data-id="${esc(session.sessionId)}" title="${session.legacy ? "从监听列表中移除此历史记录" : "删除此会话记录"}">删除会话</button>` : ""}
            </span>
          </span>
        </span>
      `;
    }

    metaEl.classList.toggle("hidden", platform);
    if (platform) {
      const actions = metaEl.querySelector(".meta-actions");
      if (actions) { syncMarkup($("detail-head-actions"), `<span class="meta-actions">${actions.innerHTML}</span>`); metaEl.innerHTML = ""; }
    } else $("detail-head-actions").innerHTML = "";
    renderDetailChain(session);
    renderDetailUsage(session);
    const iso = session.isolation;
    $("detail-worktree").classList.toggle("hidden", !iso?.worktree);
    $("detail-worktree").innerHTML = iso?.worktree ? `<div><code>${esc(iso.branch)} → ${esc(iso.baseBranch || "原分支")}</code> ${iso.cleanedAtMs ? iso.mergedAtMs ? "已合并并清理" : "已放弃" : `<button type="button" class="copy-btn" data-action="merge-worktree" data-id="${esc(session.sessionId)}" ${isBusySession(session) ? "disabled" : ""}>合并回 ${esc(iso.baseBranch || "原分支")}</button> <button type="button" class="copy-btn danger-btn" data-action="discard-worktree" data-id="${esc(session.sessionId)}" ${isBusySession(session) ? "disabled" : ""}>放弃工作树</button>`}</div>${[session.workspaceWarning, session.workspaceNotice, worktreeFeedback(session)].filter(Boolean).map((text) => `<div class="worktree-note">${esc(text)}</div>`).join("")}` : "";

    const isRo = isReadOnlySession(session);
    const alertEl = $("detail-alert");
    if (session.questionInfo?.nativeInteraction) {
      alertEl.className = "detail-alert hidden"; alertEl.innerHTML = ""; delete alertEl.dataset.sig;
    } else if (session.status === "waiting_input" && session.questionInfo) {
      const q = questionDetails(session);
      const isNormal = q.riskLevel === "normal";
      const deniedCount = Number(session.deniedCount || 0);
      const needsPermUpgrade = isRo && deniedCount > 0;
      const alertSig = `${session.sessionId}|${session.totalTurns || 0}|${session.permissionMode || ""}|${deniedCount}|${q.riskLevel}|${q.question}|${q.impact || ""}|${(q.options || []).join(",")}`;
      if (alertEl.dataset.sig !== alertSig) {
        alertEl.dataset.sig = alertSig;
        alertEl.className = `detail-alert ${isNormal ? "is-normal" : ""}`;
        const quickButtons = [];
        const upgradeBtn = {
          label: "使用请求批准继续",
          reply: "已批准，使用请求批准继续执行",
          permissionMode: "ask",
          primary: true,
          title: "将此会话持久使用请求批准继续执行（删除类等高危命令仍会被拦截）",
        };
        if (Array.isArray(q.options) && q.options.length) {
          if (needsPermUpgrade) quickButtons.push(upgradeBtn);
          for (let i = 0; i < q.options.length; i++) {
            quickButtons.push({ label: q.options[i], reply: q.options[i], primary: !needsPermUpgrade && i === 0 });
          }
        } else if (needsPermUpgrade) {
          quickButtons.push(
            upgradeBtn,
            { label: "保持只读，改用安全方案", reply: "保持只读权限，改用不修改文件的安全方案继续", primary: false },
            { label: "取消此操作", reply: "取消此操作", primary: false }
          );
        } else {
          quickButtons.push(
            { label: "批准并继续执行", reply: "批准并继续执行", primary: true },
            { label: "取消此操作，改用更安全方案", reply: "取消此操作，改用更安全方案", primary: false }
          );
        }
        const quickHtml = renderQuestionChoices(session, quickButtons) + (needsPermUpgrade ? '<div class="alert-note">风险操作仍会请求批准</div>' : "");
        alertEl.innerHTML = `
          <div class="alert-title">${isNormal ? "待主会话确认（普通风险）" : "⚠ 待用户确认（高风险）"}</div>
          <div class="alert-question" title="${esc(q.question || "")}">${esc(q.question || "")}</div>
          ${q.impact ? `<div class="alert-impact">影响：${esc(q.impact)}</div>` : ""}
          ${quickHtml}
          ${!session.readonlyNative && !session.legacy ? `<button type="button" class="copy-btn resolve-waiting-btn" data-hub-action="resolve-waiting" data-id="${esc(session.sessionId)}">标为已处理</button>` : ""}
        `;
      }
    } else if (session.userDecision && session.status !== "failed") {
      alertEl.className = "detail-alert is-normal question-decision-receipt";
      alertEl.dataset.sig = "";
      alertEl.innerHTML = renderDecisionReceipt(session);
    } else if (session.resolvedReason) {
      alertEl.className = "detail-alert is-normal"; alertEl.dataset.sig = ""; alertEl.innerHTML = renderDecisionReceipt(session);
    } else if (session.status === "failed" && session.stopCause) {
      const cause = session.stopCause;
      const advice = { quota_exceeded: "等待额度重置后再续接", signed_out: "前往设置重新授权后再续接", open_elsewhere: "关闭占用此会话的终端或窗口后再续接", context_full: "新建会话并提供必要摘要", network: "检查网络连接后再续接", refused: "调整请求内容后再续接" }[cause.cause] || "检查日志后再续接";
      alertEl.className = "detail-alert is-normal stop-cause-alert";
      alertEl.dataset.sig = "";
      alertEl.innerHTML = `<div class="alert-title">${esc(cause.summary)}</div><div class="alert-question">${esc(advice)}${cause.resetsAt ? ` · 重置：${esc(new Date(cause.resetsAt).toLocaleString())}` : ""}</div>${cause.cause === "signed_out" ? `<button type="button" class="copy-btn" data-action="open-settings-tab" data-tab="${esc(session.provider)}">重新授权</button>` : ""}`;
    } else {
      alertEl.className = "detail-alert hidden";
      alertEl.dataset.sig = "";
    }

    // P0 Bottom Composer visibility & inherited permission hint
    const canReply = !session.legacy && !session.readonlyNative && !session.external;
    const tookOver = child && state.childTakeovers.has(session.sessionId);
    $("detail-composer").classList.toggle("hidden", !canReply || child && !tookOver);
    $("child-takeover").classList.toggle("hidden", !child || !canReply);
    $("child-takeover-hint").classList.toggle("hidden", tookOver);
    $("btn-child-takeover").textContent = tookOver ? "退出接管" : "接管对话";
    $("btn-child-takeover").setAttribute("aria-expanded", String(tookOver));
    $("composer-input").disabled = false;
    renderQueuedMessages(session);
    const approvals = canReply ? [...sessionApprovals(session), ...(state.snapshot?.sessions || [])
      .filter((item) => item.sessionId !== session.sessionId && (item.masterSessionId === session.sessionId || item.rootSessionId === session.sessionId)).flatMap(sessionApprovals)] : [];
    syncMarkup($("composer-approvals"), approvalCards(approvals));
    $("composer-approvals").classList.toggle("hidden", !approvals.length);
    if (canReply && (!child || tookOver)) {
      renderComposerControls(session);
      $("composer-input").placeholder = isBusySession(session) ? session.capabilities?.steering === "inject" && !session.questionInfo?.nativeInteraction ? "输入消息插话，或按 ⌘↩ 排队…" : "输入消息排队，或按 ⌘↩ 打断并立即发送…" : "向此会话发送追问…";
    }

    renderBatchCard(session);

    const streamEl = $("detail-stream");
    streamEl.classList.toggle("is-loading", !Array.isArray(session.turns));
    streamEl.setAttribute("aria-busy", String(!Array.isArray(session.turns)));
    if (session.external) {
      const facts = [session.masterCallerLabel, session.project !== "无" ? session.project : "", session.cwd, new Date(session.createdAtMs).toLocaleString()].filter(Boolean);
      const sig = JSON.stringify(facts);
      reconcileBlocks(streamEl, session.sessionId, [{ key: "external-source", type: "static", sig,
        renderHtml: () => `<div class="empty-state" data-block-key="external-source" data-sig="${esc(sig)}">${facts.map((fact) => `<div class="empty-sub">${esc(fact)}</div>`).join("")}</div>` }]);
      renderTurnRail(streamEl);
      return;
    }
    if (!Array.isArray(session.turns)) {
      if (streamEl.childNodes.length) return;
      reconcileBlocks(streamEl, session.sessionId, [
        { key: "loading", type: "static", sig: "loading", renderHtml: () => '<div class="empty-state" data-block-key="loading" data-sig="loading"><div class="empty-sub">正在加载会话详情…</div></div>' },
      ]);
      return;
    }

    const focused = state.detailTurnId && session.focusedTurn?.turnId === state.detailTurnId ? session.focusedTurn : null;
    const located = conversationSearch?.turn(session.sessionId);
    let visibleTurns = focused ? [focused] : session.turns;
    if (located) {
      const current = visibleTurns.find(turn => turn.turnId === located.turnId);
      if (!current || !(current.lastActivityAtMs > located.lastActivityAtMs)) {
        visibleTurns = [...visibleTurns.filter(turn => turn.turnId !== located.turnId), located].sort((a, b) => a.startedAtMs - b.startedAtMs);
      }
    }
    const turns = visibleTurns.filter((turn) => !turn.queued && !turn.supersededBy && turn.status !== "removed");
    const lastTurn = turns[turns.length - 1] || null;
    const hasRunningTurn = Boolean(!session.readonlyNative && isBusySession(session) && lastTurn && ["running", "starting"].includes(lastTurn.status));
    const completed = hasRunningTurn ? turns.slice(0, -1) : turns;
    const errText = typeof session.error === "string" ? session.error.trim() : "";
    const descriptors = completed.map((t, idx) => {
      // Avoid duplicate error prose/steps when the final turn echoes session.error verbatim
      if (errText && !isRunning && !hasRunningTurn && idx === completed.length - 1) {
        const finalMsg = String(t.finalMessage || t.latestMessage || "").trim();
        const filteredSteps = Array.isArray(t.steps)
          ? t.steps.filter((s) => {
              const txt = String(s.text || s.detail || s.label || "").trim();
              if (txt === errText) return false;
              if (s.kind === "error" && (!txt || txt === errText || txt === "执行异常")) return false;
              return true;
            })
          : [];
        if (finalMsg === errText || filteredSteps.length !== (t.steps || []).length) {
          return buildCompletedTurnDescriptor(session, {
            ...t,
            finalMessage: finalMsg === errText ? "" : t.finalMessage,
            latestMessage: finalMsg === errText ? "" : t.latestMessage,
            steps: filteredSteps,
          });
        }
      }
      return { ...buildCompletedTurnDescriptor(session, t), atMs: t.startedAtMs || 0 };
    });

    if (hasRunningTurn || isRunning && !focused && !turns.some((t) => t.status === "pending")) {
      descriptors.push({ ...buildActiveTurnDescriptor(session, hasRunningTurn ? lastTurn : null), atMs: lastTurn?.startedAtMs || Date.now() });
    } else if (session.error) {
      const es = `err:${session.error}`;
      descriptors.push({ key: "error", type: "static", sig: es, renderHtml: () => `<div class="error-line" data-block-key="error" data-sig="${esc(es)}">${esc(session.error)}</div>` });
    }

    addDelegationBlocks(session, descriptors);
    if (!descriptors.length) {
      descriptors.push({ key: "empty", type: "static", sig: "empty", renderHtml: () => '<div class="empty-state" data-block-key="empty" data-sig="empty"><div class="empty-sub">暂无对话内容</div></div>' });
    }

    if (focused) descriptors.unshift({ key: "focused-turn", type: "static", sig: focused.turnId,
      renderHtml: () => `<div class="hub-focused-turn">所选步骤的完整记录<button class="copy-btn" data-hub-action="view-session" data-id="${esc(session.sessionId)}">返回完整会话 ↗</button></div>` });
    const mutated = reconcileBlocks(streamEl, session.sessionId, descriptors);
    if (mutated && sessionSearch.query) highlightSessionSearch(false);
    conversationSearch?.paint(session.sessionId, mutated);
    renderTurnRail(streamEl);
    if (state.restoreDetailScroll === session.sessionId) {
      state.restoreDetailScroll = "";
      const draft = composerDraft(session);
      if (draft.scrollTop !== undefined && !draft.autoFollow) requestAnimationFrame(() => { if (state.selectedId === session.sessionId) $("detail-scroll").scrollTop = draft.scrollTop; });
      else if (state.autoFollow) scrollToBottom(false);
    } else if (mutated && state.autoFollow) scrollToBottom(false);
  }

  function renderTurnRail(streamEl) {
    const rail = $("turn-rail");
    if (!rail) return;
    const nodes = Array.from(streamEl.querySelectorAll(".turn-group[data-block-key]"));
    if (nodes.length < 2) {
      rail.classList.add("hidden");
      rail.dataset.sig = "";
      return;
    }
    rail.classList.remove("hidden");
    const sig = nodes.map((n) => n.dataset.blockKey).join("|");
    if (rail.dataset.sig !== sig) {
      rail.dataset.sig = sig;
      rail.innerHTML = nodes
        .map((n, idx) => `<button type="button" class="rail-tick" data-action="jump-turn" data-target="${esc(n.dataset.blockKey)}" title="第 ${idx + 1} 轮"></button>`)
        .join("");
    }
    updateActiveRailTick();
  }

  function updateActiveRailTick() {
    const rail = $("turn-rail");
    const scroller = $("detail-scroll");
    if (!rail || rail.classList.contains("hidden") || !scroller) return;
    const nodes = Array.from($("detail-stream").querySelectorAll(".turn-group[data-block-key]"));
    if (!nodes.length) return;
    const mid = scroller.getBoundingClientRect().top + scroller.clientHeight * 0.35;
    let activeKey = nodes[0].dataset.blockKey;
    for (const n of nodes) {
      if (n.getBoundingClientRect().top <= mid) activeKey = n.dataset.blockKey;
    }
    for (const tick of rail.querySelectorAll(".rail-tick")) {
      tick.classList.toggle("active", tick.dataset.target === activeKey);
    }
  }

  function workspaceSessions(session = getSelectedSession()) {
    if (!session) return [];
    const siblings = chainSiblings(session);
    return siblings.some((item) => item.sessionId === session.sessionId) ? siblings : [...siblings, session].sort(chronologicalChain);
  }

  function selectSessionGroup(id, masterId, runId) {
    if (masterId) {
      if (runId) state.hubRuns[masterId] = `${masterId}:${runId}`;
      else delete state.hubRuns[masterId];
      setPanes([]);
      selectSession(id, { direct: true, viewMode: "hub" });
      return;
    }
    selectSession(id);
    state.viewMode = isPlatformMaster(getSelectedSession()) ? "single" : workspaceSessions().length > 1 ? "hub" : "single";
    state.followChainLatest = false;
    setPanes([]);
    render();
  }

  const liveViewOpen = () => state.canvas === "detail" && ["live", "global-live"].includes(state.viewMode);

  function workspaceViewTabs(active) {
    const master = workspaceSessions().find(isPlatformMaster);
    return `<nav class="seg-tabs workspace-views" aria-label="工作区视图">${master ? `<button type="button" class="seg-tab ${active === "single" ? "active" : ""}" data-workspace-view="single">主会话</button>` : ""}<button type="button" class="seg-tab ${active === "hub" ? "active" : ""}" data-workspace-view="hub">中控版面</button><button type="button" class="seg-tab ${active === "live" ? "active" : ""}" data-workspace-view="live"><span class="live-view-label">实时会话</span></button></nav>`;
  }
  function renderWorkspaceViews(session) {
    const liveTabs = state.viewMode === "global-live" ? "" : workspaceViewTabs("live");
    if ($("live-workspace-tabs").innerHTML !== liveTabs) $("live-workspace-tabs").innerHTML = liveTabs;
    for (const button of document.querySelectorAll("[data-workspace-view]")) {
      button.classList.toggle("active", button.dataset.workspaceView === state.viewMode);
      button.setAttribute("aria-pressed", String(button.dataset.workspaceView === state.viewMode));
    }
    $("btn-back-hub").classList.toggle("hidden", isPlatformMaster(session) || isLinkedChild(session) || state.viewMode !== "single" || workspaceSessions(session).length <= 1);
  }

  function cleanHubTitle(title) {
    return (cleanSessionTitle(title) || "会话").replace(/^(?:(?:ag|cx|cc)\d+\s*[｜|]\s*)?(?:Clef\s*[｜|]\s*)/i, "").replace(/\s*[（(](?:Claude(?: Code)?|Codex|Antigravity|Agy)[）)]\s*$/i, "");
  }
  function hubStatus(s) {
    if (needsUserInput(s)) return '<span class="hub-pill is-danger">待你确认</span>';
    if (s.status === "waiting_input") return '<span class="hub-pill is-amber">待主会话确认</span>';
    if (s.status === "queued") return '<span class="hub-pill is-amber">排队中</span>';
    if (isBusySession(s)) return '<span class="hub-pill is-running">● 运行中</span>';
    return `<span class="hub-pill ${s.status === "failed" ? "is-danger" : "is-done"}">${esc(s.status === "completed" ? "✓ 已完成" : ({ failed: "失败", interrupted: "已中断", idle: "空闲" })[s.status] || s.status)}</span>`;
  }
  function worktreeFeedback(session) {
    const feedback = state.worktreeFeedback[session.sessionId];
    return feedback && feedback.atMs >= (session.isolation?.recreatedAtMs || 0) ? feedback.text : "";
  }

  function summarizeWorktreeList(items = []) {
    return items.slice(0, 12).join("\n") + (items.length > 12 ? `\n…另有 ${items.length - 12} 项` : "");
  }
  function invalidatePanes() {
    for (const pane of state.livePanes) pane.renderedEtag = null;
  }
  const stopButtonText = (id, fallback) => state.stopping[id] && Date.now() - state.stopping[id] < 10000 ? '<span class="cli-spinner"></span>停止中…' : esc(fallback);

  async function handleWorktreeAction(button, action) {
    const id = button.dataset.id || state.selectedId;
    const batch = button.dataset.batchId;
    const url = batch ? "/api/batch/cleanup" : `/api/session/${action === "merge" ? "merge" : "discard"}-worktree`;
    const payload = batch ? { batchId: batch, taskIndex: Number(button.dataset.taskIndex) } : { sessionId: id };
    button.disabled = true;
    try {
      let data = await (await apiPost(url, payload)).json();
      if (!data.ok) throw new Error(data.error || "工作树操作失败");
      if (data.needsConfirm) {
        const summary = data.summary || {};
        const message = [action === "merge" ? `确认合并 ${summary.branch} 回 ${summary.baseBranch}？` : `确认放弃 ${summary.branch || "此工作树"}？`,
          `${summary.commitCount ?? summary.unmergedCommits?.length ?? 0} 个未合并提交，${summary.changedFiles?.length || 0} 项未提交改动。`,
          summary.shortstat || "无已跟踪差异", summarizeWorktreeList(summary.files),
          summarizeWorktreeList(summary.unmergedCommits), summarizeWorktreeList(summary.changedFiles),
          action === "merge" ? "工作树改动将先自动提交，合并成功后删除工作树和分支。" : "未提交变更将丢失，以上未合并提交及分支将被删除。"].filter(Boolean).join("\n");
        if (!window.confirm(message)) return;
        data = await (await apiPost(url, { ...payload, ...(action === "merge" ? { confirm: true } : { force: true }) })).json();
        if (!data.ok) throw new Error(data.error || "工作树操作失败");
      }
      state.worktreeFeedback[id] = { atMs: Date.now(), text: data.merged ? data.cleaned === false ? `已合并，清理未完成：${data.cleanupWarning || "请稍后重试清理"}` : "已合并并删除工作树及分支" : "已放弃并删除工作树及分支" };
      state.listEtag = state.detailEtag = "";
      await pollList(true); await pollDetail(true);
      if (liveViewOpen()) await pollPanes(true);
    } catch (error) {
      state.worktreeFeedback[id] = { atMs: Date.now(), text: String(error.message || error) };
      desktopFeedback(state.worktreeFeedback[id].text);
    } finally { button.disabled = false; render(); }
  }

  function hubSessionActions(s) {
    const id = esc(s.sessionId), queued = s.status === "queued";
    const extra = `${s.status === "interrupted" && s.capabilities?.resume !== false ? `<button type="button" class="copy-btn" data-hub-action="resume" data-id="${id}">▶ 继续</button>` : ""}${s.status === "waiting_input" && !s.readonlyNative ? `<button class="copy-btn" data-hub-action="resolve-waiting" data-id="${id}">标为已处理</button>` : ""}${isBusySession(s) ? `<button class="copy-btn danger-btn" data-hub-action="stop" data-id="${id}" ${state.stopping[s.sessionId] && Date.now() - state.stopping[s.sessionId] < 10000 ? "disabled" : ""}>${stopButtonText(s.sessionId, "终止")}</button>` : !queued ? `<button class="copy-btn danger-btn" data-action="delete-session" data-id="${id}" data-compact="1">删除</button>` : ""}${s.isolation?.worktree && !isBusySession(s) && !s.isolation.cleanedAtMs ? `<button class="copy-btn" data-hub-action="merge" data-id="${id}">合并回 ${esc(s.isolation.baseBranch || "原分支")}</button><button class="copy-btn danger-btn" data-hub-action="cleanup" data-id="${id}">放弃工作树</button>` : ""}`;
    const records = `${s.sessionRole !== "master" ? `<small class="session-permission-source">${esc(permissionStamp(s))}</small>` : ""}${s.isolation?.worktree ? `<div class="hub-branch">↳ ${esc(s.isolation.branch || "worktree")} → ${esc(s.isolation.baseBranch || "原分支")}</div>` : ""}${[s.workspaceWarning, s.workspaceNotice, worktreeFeedback(s)].filter(Boolean).map((text) => `<p class="worktree-note">${esc(text)}</p>`).join("")}${hubNestedSessions(s, workspaceSessions(s))}${s.dispatchBudget ? `<span class="hub-node-budget">派发 ${s.dispatchBudget.used}/${s.dispatchBudget.limit}</span>${s.dispatchBudget.used >= s.dispatchBudget.limit ? `<button class="copy-btn" data-hub-action="add-budget" data-id="${id}">追加 8 个额度</button>` : ""}` : ""}`;
    const queuedActions = `${s.mode === "new" && s.queueInfo?.reason === "workspace" ? `<button class="copy-btn primary" data-hub-action="promote" data-id="${id}">切 worktree 并行</button>` : ""}<button class="copy-btn" data-hub-action="stop" data-id="${id}" ${state.stopping[s.sessionId] && Date.now() - state.stopping[s.sessionId] < 10000 ? "disabled" : ""}>${stopButtonText(s.sessionId, "取消排队")}</button>`;
    return `<div class="hub-actions"><button class="copy-btn" data-action="select" data-id="${id}">查看</button><details class="hub-more"><summary aria-label="更多会话操作">⋯</summary><div>${queued ? queuedActions : extra}${records}</div></details></div>`;
  }
  function hubNestedSessions(s, sessions, level = 0) {
    const children = sessions.filter((child) => child.parentSessionId === s.sessionId && child.rootSessionId === s.rootSessionId && child.depth > 1).sort(chronological);
    if (!children.length) return "";
    const running = children.filter(isBusySession).length;
    return `<details class="hub-descendants" data-preserve="children-${esc(s.sessionId)}"><summary>↳ 派发 ${children.length}${running ? ` · ${running} 运行` : ""}</summary><div>${children.map((child) => `<div class="hub-child"><span class="status-dot ${esc(dotStatusClass(child))}"></span><span style="${esc(providerStyle(child.provider))}">${esc(providerInfo(child.provider)?.label || child.provider)}</span><button class="hub-text-button" data-action="select" data-id="${esc(child.sessionId)}">${esc(cleanHubTitle(child.roleLabel || child.title))}</button><small class="session-permission-source">${esc(permissionStamp(child))}</small>${hubStatus(child)}${hubNestedSessions(child, sessions, level + 1)}</div>`).join("")}</div></details>`;
  }
  function hubSessionDetail(session) {
    const detail = state.hubDetails[session.sessionId]?.session;
    return { ...detail, ...session, collaborationTurns: detail?.collaborationTurns ?? session.collaborationTurns, turns: detail?.turns ?? session.turns };
  }
  const hubProviderName = (provider) => ({ codex: "Codex", claude: "Claude Code", antigravity: "Antigravity", opencode: "OpenCode", pi: "pi", dsh: "dsh" }[provider] || providerInfo(provider)?.label || provider || "未记录");
  const hubProviderColor = (provider) => `var(--provider-${provider}, ${providerInfo(provider)?.color || "#64748b"})`;
  const hubPhase = (stage) => ({ design: "方案设计", review: "审核", execute: "构建", modify: "修改", fix: "修复", verify: "验收", analysis: "分析" }[stage] || stage || "未记录");
  function cleanHubStepText(value) {
    return String(value || "").replace(/^[a-z]{2,4}\d{4}｜[^｜]*｜/i, "").replace(/(?:https?|file):\/\/\S+/gi, " ")
      .replace(/(?:~?\/)?(?:[A-Za-z0-9_.~@-]+\/)+[^\s，。；！？、）)【】「」]+/g, " ")
      .replace(/(^|[\s（("'【\[：:])(?:~?\/|[A-Za-z]:\\)[^\s，。；！？、）)【】「」]*/g, "$1 ")
      .replace(/（[^）]*）|\([^)]*\)/g, " ").replace(/[*`_]/g, "")
      .replace(/^(?:(?:【[^】]*】|\[[^\]\n]*\]|#{1,6}|[-+>]\s|\d+[.、]\s*)\s*|(?:任务|用户已确认|用户补充|用户反馈|用户选定|用户对|请(?:你)?|需要你)\s*[：:，,]?\s*|(?:第\s*\d+\s*轮(?:协作)?|B\d+|步骤\s*\d+)\s*[·｜|.:：、\-]*\s*)+/i, "")
      .replace(/\s+/g, " ").trim().replace(/^[：:，,·\s]+|[：:，,·\s]+$|的反馈$/g, "");
  }
  const isHubSlug = (value) => /^[A-Za-z0-9_-]+$/.test(String(value || "").trim());
  function hubTaskText(value) {
    return String(value || "").replace(/(?:\[|【)(?:执行规范|行为约束)(?:\]|】)[\s\S]*?(?=\n\s*\n|$)/g, "")
      .replace(/(?:\[|【)(?:分析约束|只读约束)(?:\]|】)[^\n]*/g, "");
  }
  function hubStepTitle(turn) {
    const fixed = [turn.label, turn.roleLabel].filter((value) => !isHubSlug(value)).map(cleanHubStepText).find(Boolean);
    if (fixed) return fixed;
    for (const [sourceIndex, source] of [turn.prompt || turn.userMessage, turn.summary || turn.finalMessage].entries()) {
      const sentences = hubTaskText(source).replace(/<agent_bridge_question\b[^>]*>([\s\S]*?)<\/agent_bridge_question>/gi, (_, body) => questionDetails({ questionInfo: { question: body } }).question)
        .split(/[。！？\n；;]+/).map((value) => value.trim()).filter(Boolean);
      for (const raw of sentences) {
        if (/^(?:执行规范|行为约束|用户原话|修改要求|任务要求|交付与约束|\d+[.、]\s|你(?:当前)?(?:是|在)|工作区(?:里)?已有|约束不变|只在|不(?:要)?\s*(?:commit|push|重启|改动仓库外))/.test(raw)) continue;
        if (sourceIndex === 0 && /^(?:【?用户(?:反馈|补充|提出|看|又|原话|对)|(?:引用|转述)用户|用户说)/.test(raw)) continue;
        const sentence = cleanHubStepText(raw);
        if (/[\p{L}\p{N}]/u.test(sentence) && [...sentence.replace(/\s/g, "")].length >= 5 && !isHubSlug(sentence)) return sentence;
      }
    }
    return `${hubProviderName(turn.provider)} ${turn.workflowStage ? hubPhase(turn.workflowStage) : "任务"}`;
  }
  const isCurrentHubStep = (step) => step.session.activeTurnId === step.turnId;
  const hubStepReturned = (step) => ["completed", "answered", "failed", "interrupted"].includes(step.status) ||
    step.status === "waiting_input" && Boolean(step.completedAtMs) && !step.questionInfo?.nativeInteraction;

  function collaborationRuns(sessions) {
    const master = sessions.find(isPlatformMaster) || sessions.find((item) => item.sessionId === (sessions[0]?.masterSessionId || sessions[0]?.rootSessionId));
    const masterId = master?.sessionId || sessions[0]?.masterSessionId || sessions[0]?.rootSessionId || sessions[0]?.sessionId || "";
    const children = sessions.filter((item) => item.sessionId !== masterId).sort(chronological).map(hubSessionDetail);
    const childrenById = new Map(children.map((session) => [session.sessionId, session]));
    const grouped = new Map(); let wave = 0, previous = null;
    function group(id, title) {
      if (!grouped.has(id)) grouped.set(id, { id, key: `${masterId}:${id}`, masterId, title: title || "协作任务", steps: [], sessions: [] });
      return grouped.get(id);
    }
    for (const session of children) {
      if (!session.runId && (!previous || (session.createdAtMs || 0) - (previous.createdAtMs || 0) > 30 * 60_000 || (session.workflowStage === "design" && previous.workflowStage !== "design"))) wave++;
      const turns = (session.collaborationTurns ?? session.turns ?? []).filter((turn) => !turn.queued && !turn.supersededBy && turn.status !== "removed");
      const hasSnapshots = turns.some((turn) => Object.hasOwn(turn, "runId"));
      // The list may know the current turn before its detail arrives.
      if (session.activeTurnId && isActiveSession(session) && !turns.some((turn) => turn.turnId === session.activeTurnId)) {
        turns.push({ turnId: session.activeTurnId, provider: session.provider, runId: session.runId, runTitle: session.runTitle, workflowStage: session.workflowStage, roleLabel: session.roleLabel,
          startedAtMs: session.turnStartedAtMs || session.queueInfo?.enqueuedAtMs || session.createdAtMs, status: session.status, usage: null, reserved: true });
      }
      if (!turns.length) {
        group(session.runId || `legacy-wave-${wave || 1}`, session.runTitle).sessions.push(session);
      }
      turns.forEach((record, index) => {
        if (!record.turnId) return;
        const snapshot = Object.hasOwn(record, "runId"), inferred = !snapshot || !record.runId;
        const id = record.runId || (!hasSnapshots && session.runId) || `legacy-wave-${wave || 1}`;
        const isLive = record.turnId === session.activeTurnId && !record.resolvedAtMs && !record.completedAtMs;
        const status = record.resolvedAtMs ? "answered" : isLive ? session.status : record.status || "未记录";
        const turn = { ...record, provider: record.provider || session.provider, status, index: record.index ?? index + 1,
          workflowStage: record.workflowStage || "", currentStep: isLive ? session.currentStep || record.currentStep : record.currentStep,
          questionInfo: status === "waiting_input" && session.activeTurnId === record.turnId ? session.questionInfo || record.questionInfo : record.questionInfo,
          startedAtMs: record.startedAtMs || 0, completedAtMs: record.completedAtMs || 0 };
        const run = group(id, turn.runTitle || (id === session.runId && session.runTitle));
        if (turn.runTitle) run.title = turn.runTitle;
        if (!run.sessions.some((item) => item.sessionId === session.sessionId)) run.sessions.push(session);
        const title = hubStepTitle(turn);
        run.steps.push({ ...turn, key: `${session.sessionId}:${turn.turnId}`, sessionId: session.sessionId, session, inferred, title, fullTitle: title });
      });
      previous = session;
    }
    for (const record of state.snapshot?.runs || []) {
      if (record.masterSessionId !== masterId) continue;
      const run = group(record.runId, record.title);
      run.record = record;
      run.title = record.title || run.title;
      for (const id of record.sessionIds) {
        const session = childrenById.get(id);
        if (session && !run.sessions.some((item) => item.sessionId === id)) run.sessions.push(session);
      }
    }
    const masterTurns = master ? hubSessionDetail(master).collaborationTurns || [] : [];
    const runs = [...grouped.values()];
    for (const run of runs) {
      run.steps.sort((a, b) => a.startedAtMs - b.startedAtMs || a.key.localeCompare(b.key));
      const actors = [...new Set(run.steps.map((step) => step.sessionId))];
      run.steps.forEach((step, index) => {
        step.number = index + 1;
        const actorIndex = actors.indexOf(step.sessionId);
        step.sessionTag = `${String.fromCharCode(65 + actorIndex % 26)}${actorIndex >= 26 ? Math.floor(actorIndex / 26) : ""}·T${step.index}`;
      });
      run.loading = run.sessions.some((item) => !Array.isArray(item.collaborationTurns) && !Array.isArray(item.turns));
      const firstChild = run.steps.find((step) => step.startedAtMs)?.startedAtMs || 0;
      const childEnd = Math.max(0, ...run.steps.map((step) => step.completedAtMs || 0));
      run.masterTurns = masterTurns.filter((turn) => turn.runId ? turn.runId === run.id : turn.startedAtMs > 0 && turn.startedAtMs <= firstChild && (!turn.completedAtMs || turn.completedAtMs >= Math.max(firstChild, childEnd)));
      const starts = [...run.steps, ...run.masterTurns].map((turn) => turn.startedAtMs).filter(Boolean);
      run.startedAtMs = starts.length ? Math.min(...starts) : run.record?.createdAtMs || Math.min(...run.sessions.map((item) => item.createdAtMs || 0));
      run.allReturned = !run.loading && run.steps.length > 0 && run.steps.every(hubStepReturned);
      if (run.record) run.status = run.record.status;
      else {
        const statuses = run.steps.length && !run.loading ? run.steps.map((step) => sidebarSessionStatus({
          status: step.status === "pending" ? "queued" : step.status, archived: step.session.archived, questionInfo: step.questionInfo,
          isolation: isCurrentHubStep(step) ? step.session.isolation : null,
        })) : run.sessions.map(sidebarSessionStatus);
        run.status = master?.archived || statuses.every((status) => status === "archived") ? "archived"
          : statuses.includes("attention") ? "attention" : statuses.includes("running") ? "running" : "done";
      }
      run.completedAtMs = run.record?.completedAtMs || (run.status === "done" && !run.record ? childEnd : 0);
      run.lastActivityAtMs = Math.max(childEnd, ...run.masterTurns.map((turn) => turn.completedAtMs || 0));
      run.active = run.steps.some((step) => ["pending", "starting", "running", "interrupting", "queued"].includes(step.status)) || run.masterTurns.some((turn) => turn.status === "running" && !turn.completedAtMs);
      run.usage = run.steps.reduce((total, step) => total + (Number(step.usage?.total) || 0), 0);
      run.usageKnown = run.steps.some((step) => step.usage?.total != null);
      run.current = run.steps.find((step) => ["starting", "running", "interrupting"].includes(step.status)) || run.steps.find((step) => step.status === "waiting_input") || run.steps.find((step) => step.status === "queued") || run.steps.at(-1);
    }
    runs.sort((a, b) => a.startedAtMs - b.startedAtMs || a.key.localeCompare(b.key));
    runs.forEach((run, index) => { run.number = index + 1; });
    return runs;
  }
  function currentCollaborationRun(runs) {
    return runs.findLast((run) => run.active) || runs.findLast((run) => run.steps.some((step) =>
      step.status === "waiting_input" && step.session.status === "waiting_input" && step.session.activeTurnId === step.turnId)) || runs.at(-1);
  }
  function selectedCollaborationRun(runs) {
    return runs.find((run) => run.key === state.hubRuns[run.masterId]) || currentCollaborationRun(runs);
  }

  const LIVE_STATUS_PRIORITY = { waiting_input: 1, running: 2, starting: 3, interrupting: 3 };
  const livePriority = (session) => sidebarSessionStatus(session) === "attention" ? 0 : LIVE_STATUS_PRIORITY[session.status];
  const isLiveSession = (session) => !session.archived && Object.hasOwn(LIVE_STATUS_PRIORITY, session.status);
  const isLiveChild = (session) => isLinkedChild(session) && isLiveSession(session);
  const compareLiveSessions = (a, b) => livePriority(a) - livePriority(b) || (a.turnStartedAtMs || a.createdAtMs || 0) - (b.turnStartedAtMs || b.createdAtMs || 0);
  function liveTaskId(session, runs) {
    return session.runId || (runs.findLast((run) => run.steps.some((step) => step.sessionId === session.sessionId && isCurrentHubStep(step))) ||
      runs.findLast((run) => run.sessions.some((member) => member.sessionId === session.sessionId)))?.id;
  }
  function liveSessions(session = getSelectedSession(), sessions = workspaceSessions(session), runs = collaborationRuns(sessions)) {
    const run = selectedCollaborationRun(runs);
    return run ? sessions.filter((item) => isLiveChild(item) && liveTaskId(item, runs) === run.id).sort(compareLiveSessions) : [];
  }
  function globalLiveGroups() {
    const taskKey = (masterId, runId) => JSON.stringify(["master", masterId, runId]);
    const records = new Map((state.snapshot?.runs || []).map((run) => [taskKey(run.masterSessionId, run.runId), run]));
    const groups = new Map(), legacy = new Map(), firstTaskByMaster = new Map(), topLevel = [];
    const live = workspaceRows().filter((session) => isBridgeSession(session) && !session.external && isLiveSession(session));
    for (const session of live.sort(compareLiveSessions)) {
      if (!isLinkedChild(session)) { topLevel.push(session); continue; }
      const masterId = session.masterSessionId;
      if (!session.runId && !legacy.has(masterId)) legacy.set(masterId, collaborationRuns(workspaceSessions(session)));
      const inferredRuns = legacy.get(masterId) || [], id = liveTaskId(session, inferredRuns), key = taskKey(masterId, id);
      if (!groups.has(key)) {
        const record = records.get(key), historical = inferredRuns.find((item) => item.id === id), master = getSessionSummary(masterId);
        const group = {
          id, key, masterId, title: cleanSessionTitle(record?.title || (historical && hubRunTitle(historical)) || session.runTitle || master?.title || session.masterTitle || session.title),
          project: master?.projectLabel || session.projectLabel, attention: (record || historical)?.status === "attention", sessions: [],
        };
        groups.set(key, group);
        if (!firstTaskByMaster.has(masterId)) firstTaskByMaster.set(masterId, group);
      }
      groups.get(key).sessions.push(session);
    }
    for (const session of topLevel) {
      const masterId = isPlatformMaster(session) ? session.sessionId : "", id = session.runId;
      const key = masterId ? taskKey(masterId, id) : JSON.stringify(id ? ["run", id] : ["session", session.sessionId]);
      const record = records.get(key);
      // Older master sessions without a run ID can share an existing live task under that master.
      const existing = masterId && !id ? firstTaskByMaster.get(masterId) : groups.get(key);
      const group = existing || {
        id, key, masterId: record?.masterSessionId, title: cleanSessionTitle(record?.title),
        project: session.projectLabel, attention: record?.status === "attention", sessions: [],
      };
      if (masterId || id) group.title ||= cleanSessionTitle(session.runTitle);
      group.sessions.push(session);
      groups.set(group.key, group);
    }
    for (const group of groups.values()) {
      group.sessions.sort(compareLiveSessions);
      group.title ||= cleanSessionTitle(group.sessions[0].title);
      group.attention ||= group.sessions.some((session) => sidebarSessionStatus(session) === "attention");
    }
    return [...groups.values()].sort((a, b) => Number(b.attention) - Number(a.attention) || compareLiveSessions(a.sessions[0], b.sessions[0]));
  }

  function hubPrimarySession(sessions) {
    return sessions.find(needsUserInput) || sessions.find((s) => isBusySession(s) && s.status !== "queued") || sessions.find((s) => s.status === "queued") || sessions.slice().sort(compareSessions)[0];
  }
  function renderDecisionReceipt(session) {
    const decision = session.userDecision, masterDecision = session.masterDecision;
    const title = decision ? "用户已选择，已告知主会话" : session.resolvedReason === "master" ? "主会话已处理" : "问题已结案";
    const text = decision?.text || masterDecision?.decision || masterDecision?.note || (session.resolvedReason === "superseded" ? "主会话已继续处理后续任务" : "已标为已处理");
    return `<section class="question-decision-receipt"><h3>✓ ${title}</h3><small>${esc(session.roleLabel || session.title)} · ${esc(formatRelativeTime(decision?.atMs || masterDecision?.atMs || session.completedAtMs))}</small><p>${esc(text)}</p><span>${decision ? "已按用户选择续接；决定将随主会话工具结果传回" : "旧问题已关闭，无需再次选择"}</span><button class="copy-btn" data-action="select" data-id="${esc(session.sessionId)}">查看会话 ↗</button>${session.status === "interrupted" ? `<button type="button" class="copy-btn" data-hub-action="resume" data-id="${esc(session.sessionId)}">▶ 继续</button>` : ""}</section>`;
  }
  function renderHubAttention(sessions, heading = "需要你处理") {
    const attention = sessions.filter((item) => item.status === "waiting_input" && item.questionInfo).sort(compareSessions);
    if (attention.length) return `<section class="hub-attention" aria-label="${heading}"><header><h2>${heading} <span>${attention.length}</span></h2></header>${attention.map((item) => {
      const q = questionDetails(item);
      return `<article class="hub-attention-item" id="hub-attention-${esc(item.sessionId)}"><div class="hub-attention-meta"><strong>${esc(item.roleLabel || item.title)}</strong><span>${q.riskLevel === "normal" ? "待主会话确认" : "待用户确认"}</span></div><p class="hub-attention-question">${esc(q.question)}</p>${q.impact ? `<p class="hub-question-impact">${esc(q.impact)}</p>` : ""}${renderQuestionChoices(item)}<div class="hub-actions"><button class="copy-btn" data-action="select" data-id="${esc(item.sessionId)}">进入会话</button>${!item.readonlyNative ? `<button class="copy-btn" data-hub-action="resolve-waiting" data-id="${esc(item.sessionId)}">标为已处理</button>` : ""}</div></article>`;
    }).join("")}</section>`;
    return "";
  }
  const hubStepState = (step) => ({ pending: "queued", completed: "done", answered: "done", waiting_input: "waiting", queued: "queued", running: "running", starting: "running", interrupting: "running" }[step.status] || "failed");
  const hubStepStatus = (step) => ({ pending: "等待投递", rejected: "投递失败", unknown: "投递未确认", completed: "已完成", answered: "已处理", waiting_input: "待确认", queued: "已排队", running: runStatusLabel(step.currentStep, step), starting: "正在启动", interrupting: "正在停止", failed: "失败", interrupted: `已停止${step.stoppedDescendants ? `（含 ${step.stoppedDescendants} 个子会话）` : ""}` }[step.status] || step.status);
  function hubStepDuration(step) {
    const live = hubStepState(step) === "running" && step.startedAtMs;
    const ms = live ? Date.now() - step.startedAtMs : step.durationMs ?? (step.completedAtMs && step.startedAtMs ? step.completedAtMs - step.startedAtMs : null);
    if (ms == null) return "—";
    const seconds = Math.max(0, Math.floor(ms / 1000));
    if (seconds >= 3600) return `${String(Math.floor(seconds / 3600)).padStart(2, "0")}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
    return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  }
  const hubTurnTokens = (step) => `${step.usage?.total != null ? formatTokens(step.usage.total) : "—"} tokens`;
  const hubTime = (ms) => ms ? new Date(ms).toLocaleTimeString("zh-CN", { hour12: false }) : "未记录";
  function renderHubStep(step, selected) {
    const stateName = hubStepState(step), number = String(step.number).padStart(2, "0"), running = stateName === "running";
    const title = step.fullTitle || step.title, shortName = ({ claude: "Claude", antigravity: "Agy" })[step.provider] || hubProviderName(step.provider);
    const symbol = ({ done: "✓", running: "●", waiting: "!", queued: "◷", failed: "×" })[stateName];
    return `<button type="button" class="vr-node ${stateName} ${selected ? "is-selected" : ""}" style="--actor:${esc(hubProviderColor(step.provider))}" data-hub-action="step" data-step-key="${esc(step.key)}" data-step="${step.number}" data-state="${stateName}" data-provider="${esc(step.provider)}" data-flow-session="${esc(step.sessionId)}" aria-pressed="${selected}" aria-label="步骤 ${step.number}，${esc(hubProviderName(step.provider))}，${esc(title)}，${esc(hubStepStatus(step))}"><span class="vr-node-top"><span class="vr-number">${number}</span><span class="vr-separator">·</span>${providerMark(step.provider, "tiny", Boolean(step.session.customProviderId), `hub-step-${step.key}`)}<span class="vr-provider-name" title="${esc(hubProviderName(step.provider))}">${esc(shortName)}</span><span class="vr-session" title="${esc(step.sessionTag)}">${esc(step.sessionTag)}</span><span class="vr-node-status ${stateName}" title="${esc(hubStepStatus(step))}" aria-label="${esc(hubStepStatus(step))}">${symbol}</span><time class="vr-clock ${running && step.startedAtMs ? "live-elapsed" : ""}"${running && step.startedAtMs ? ` data-start="${step.startedAtMs}" data-clock="true"` : ""}>${hubStepDuration(step)}</time></span><span class="vr-node-title" title="${esc(title)}">${esc([...title].length > 28 ? [...title].slice(0, 28).join("") + "…" : title)}</span><span class="vr-node-foot">${hubTurnTokens(step)}${sessionApprovals(step.session).length ? `<span class="hub-approval-notice"> · 待审批 ${sessionApprovals(step.session).length}</span>` : ""}</span></button>`;
  }

  function hubPlainSummary(value) {
    return String(value || "").replace(/<agent_bridge_question\b[^>]*>([\s\S]*?)<\/agent_bridge_question>/gi, (_, body) => questionDetails({ questionInfo: { question: body } }).question)
      .replace(/!\[([^\]]*)\]\([^)]*\)|\[([^\]]*)\]\([^)]*\)/g, "$1$2")
      .replace(/```[^\n]*\n?|```/g, " ").replace(/(^|\n)\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*(?=\n|$)/g, "$1")
      .replace(/[ \t]*\|[ \t]*/g, " ").replace(/(^|\n)\s*(?:#{1,6}|>|[-+*]|\d+[.)、])\s+/g, "$1")
      .replace(/[*`_~]/g, "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  }
  function renderHubWrapUp(run, attentionSessions) {
    const done = run.status === "done";
    const results = run.steps.map((step) => {
      const text = hubPlainSummary(step.finalMessage || step.summary || (isCurrentHubStep(step) && (step.session.error || step.session.lastPreview)));
      return { step, text: text.match(/^.*?(?:[。！？]|[.!?](?=\s|$)|$)/)[0] };
    });
    const rows = results.map(({ step, text }) => `<li><span class="vr-wrap-up-number">${String(step.number).padStart(2, "0")}</span><strong title="${esc(step.title)}">${esc(step.title)}</strong><span class="vr-wrap-up-result" title="${esc(text)}">${esc(text || hubStepStatus(step))}</span><button type="button" class="link-btn" data-hub-action="view-turn" data-id="${esc(step.sessionId)}" data-turn-id="${esc(step.turnId)}">查看会话 ↗</button></li>`).join("");
    const worktrees = new Map(run.sessions.filter((session) => session.isolation?.worktree && !isBusySession(session) &&
      (session.runId === run.id || run.steps.some((step) => step.sessionId === session.sessionId && isCurrentHubStep(step))))
      .map((session) => [session.isolation.worktree, session]));
    const pendingTrees = [], cleanedTrees = [];
    for (const session of worktrees.values()) {
      const { branch, baseBranch, cleanedAtMs, mergedAtMs, worktree } = session.isolation;
      const feedback = worktreeFeedback(session);
      const description = `<div><code>${esc(branch || worktree)}</code><small>${esc(cleanSessionTitle(session.roleLabel || session.title))}${feedback ? ` · ${esc(feedback)}` : ""}</small></div>`;
      if (cleanedAtMs) cleanedTrees.push(`<li>${description}<span>${mergedAtMs ? `已合并到 ${esc(baseBranch || "原分支")}` : "已放弃"}</span></li>`);
      else pendingTrees.push(`<li>${description}<div class="vr-wrap-up-actions"><button type="button" class="copy-btn danger-btn" data-hub-action="cleanup" data-id="${esc(session.sessionId)}">放弃</button><button type="button" class="copy-btn" data-hub-action="merge" data-id="${esc(session.sessionId)}">合并</button></div></li>`);
    }
    const resolvedQuestions = run.steps.filter((step) => step.resolvedAtMs);
    const method = { delivered: "结果已送达主会话", master: "主会话标记完成", user: "手动标记完成" }[run.record?.completedBy] || "完成方式未记录";
    const completed = done && run.completedAtMs ? new Date(run.completedAtMs) : null;
    const summary = done ? hubPlainSummary(run.record?.summary) || results.map((result) => result.text?.replace(/[。；;.\s]+$/, "")).filter(Boolean).join("；").replace(/.$/, (last) => `${last}。`) || "暂无结果摘要" : "";
    const action = run.record && run.status !== "archived" ? `<button type="button" class="copy-btn ${done ? "" : "primary"}" data-hub-action="${done ? "reopen-run" : "complete-run"}" data-run-id="${esc(run.record.runId)}">${done ? "重新打开" : "标记完成"}</button>` : "";
    return `<section class="vr-wrap-up" id="hub-wrap-up" tabindex="-1" aria-label="任务收尾">
      <header><h3>任务收尾</h3><span>${run.steps.filter(hubStepReturned).length} 步已返回</span>${taskStatusMarkup(run.status)}</header>
      ${rows ? `<section class="vr-wrap-up-results"><h4>步骤结果</h4><ol>${rows}</ol></section>` : ""}
      ${summary ? `<section class="vr-wrap-up-summary"><h4>任务摘要</h4><p>${esc(summary)}</p></section>` : ""}
      ${pendingTrees.length ? `<section class="vr-wrap-up-followup"><h4>待合并工作树 · ${pendingTrees.length}</h4><ul>${pendingTrees.join("")}</ul></section>` : ""}
      ${cleanedTrees.length ? `<section class="vr-wrap-up-followup"><h4>已处理工作树</h4><ul>${cleanedTrees.join("")}</ul></section>` : ""}
      ${renderHubAttention(attentionSessions, "待结案问题")}
      ${resolvedQuestions.length ? `<section class="vr-wrap-up-followup"><h4>已结案问题</h4><ul>${resolvedQuestions.map((step) => `<li>${esc(hubPlainSummary(step.questionInfo?.question) || step.title)}</li>`).join("")}</ul></section>` : ""}
      ${done || action ? `<footer>${done ? `<span>${completed ? `<time datetime="${completed.toISOString()}">${esc(completed.toLocaleString("zh-CN", { hour12: false }))}</time> 完成 · ` : ""}${method}</span>` : ""}${action}</footer>` : ""}
    </section>`;
  }
  function renderHubInspector(step, overflow = "") {
    if (!step) return '<section class="vr-inspector" aria-label="步骤详情检查器"></section>';
    const session = withPendingMessages(step.session), blocked = session.queueInfo?.blockedBy || [];
    const actions = hubSessionActions(session).replace('data-action="select"', `data-hub-action="view-turn" data-turn-id="${esc(step.turnId)}"`).replace('>查看</button>', '>查看会话 ↗</button>');
    const slug = [step.label, step.roleLabel].find(isHubSlug);
    const records = `<p class="hub-turn-record">${esc(step.sessionId)} · turn ${esc(step.turnId)}<br>阶段：${esc(hubPhase(step.workflowStage))}${step.inferred ? " · 旧记录" : ""}${slug ? `<br>标签：${esc(slug)}` : ""}</p><p>依赖：${blocked.length ? blocked.map(esc).join("、") : "无"}</p>${session.queueInfo ? `<p>队列：${esc(session.queueInfo.reason || "排队记录")} · ${esc(hubTime(session.queueInfo.enqueuedAtMs))}</p>` : ""}`;
    const detailedActions = actions.replace('<div>', `<div>${records}${overflow}`);
    const live = hubStepState(step) === "running" && (step.currentStep?.label || step.currentStep?.text || step.currentStep?.title);
    const summary = hubPlainSummary(live ? `实时 · 当前动作：${live}` : step.summary || "进入会话查看该 turn 的完整记录");
    return `<section class="vr-inspector ${live ? "is-running" : ""}" aria-label="步骤详情检查器" data-selected="${step.number}"><div class="vr-inspector-head"><span class="vr-inspector-kicker"><b>步骤 ${String(step.number).padStart(2, "0")}</b><span> · ${esc(hubProviderName(step.provider))} · ${esc(step.sessionTag)}</span></span><h3 title="${esc(step.fullTitle || step.title)}">${esc(step.fullTitle || step.title)}</h3><span class="hub-pill ${{ running: "is-running", waiting: "is-amber", queued: "is-amber", failed: "is-danger", done: "is-done" }[hubStepState(step)]}">${esc(hubStepStatus(step))}</span><dl class="vr-inspector-metrics"><div><dt>耗时</dt><dd>${hubStepDuration(step)}</dd></div><div><dt>用量</dt><dd>${hubTurnTokens(step)}</dd></div><div><dt>开始</dt><dd>${esc(hubTime(step.startedAtMs))}</dd></div></dl><div class="vr-inspector-actions">${detailedActions}</div></div><p class="vr-inspector-copy" title="${esc(summary)}">${slug ? `<span class="vr-inspector-label">标签：${esc(slug)} · </span>` : ""}${esc(summary)}</p>${approvalCards(sessionApprovals(session))}${sandboxRetryButton(session, step)}${queueMarkup(session) ? `<div class="pane-queue">${queueMarkup(session)}</div>` : ""}</section>`;
  }
  function workspaceRevealButtons() {
    return `<div class="sidebar-reveal-group"><button type="button" class="icon-btn sidebar-reveal-btn" data-action="toggle-sidebar" aria-label="展开侧边栏">☷</button><button type="button" class="icon-btn sidebar-reveal-btn" data-action="open-new-session" aria-label="新聊天">${newUiIcon("edit")}</button><button type="button" class="icon-btn sidebar-reveal-btn" data-action="open-settings" aria-label="设置">⚙</button></div>`;
  }
  function renderHubToolbar(history) { return `<header class="vr-canvas-head"><span>按开始时间编号 · 不表示串行依赖</span><span class="vr-legend"><i></i>主会话主线<i class="back"></i>子会话流转</span><div class="task-status-legend" aria-label="状态图例">${taskStatusLegend()}</div>${history}<div class="canvas-ratio" role="group" aria-label="画布比例"><button type="button" data-hub-action="zoom-out" aria-label="减小画布比例">−</button><output>100%</output><button type="button" data-hub-action="zoom-in" aria-label="增大画布比例">+</button><button type="button" class="fit" data-hub-action="zoom-fit">适应</button></div></header>`; }
  function renderHubRun(run, sessions, master = null) {
    if (run.loading || !run.steps.length) {
      const notice = `<section class="vr-loading" role="status" aria-busy="${Boolean(run.loading)}">${run.loading ? "正在载入步骤…" : "此任务没有可用的步骤记录"}</section>`;
      return run.status === "done" ? `<div class="vr-workspace" data-run="${esc(run.key)}"><div class="vr-main-area has-wrap-up">${notice}${renderHubWrapUp(run, [])}</div></div>` : notice;
    }
    const selected = run.steps.find((step) => step.key === state.hubSteps[run.key]) || run.current;
    const total = run.steps.length;
    const attentionSessions = run.steps.filter((step) => step.status === "waiting_input" && step.questionInfo && step.session.status === "waiting_input" && isCurrentHubStep(step)).map((step) => ({ ...step.session, questionInfo: step.questionInfo }));
    if (master?.status === "waiting_input" && master.questionInfo && (master.runId === run.id || run.masterTurns.some((turn) => turn.turnId === master.activeTurnId))) attentionSessions.unshift(master);
    const wrapUp = run.allReturned || run.status === "done";
    const attention = wrapUp ? "" : renderHubAttention(attentionSessions);
    let visible = run.steps.slice(0, 40);
    if (total > 40) visible = [...new Map([...run.steps.slice(-39), run.current].filter(Boolean).map((step) => [step.key, step])).values()].sort((a, b) => a.number - b.number);
    const overflow = total > visible.length ? `<details class="hub-overflow-tasks" data-preserve="overflow"><summary>展开全部 ${total} 步记录</summary><div class="hub-overflow-list">${run.steps.filter((step) => !visible.includes(step)).map((step) => `<button class="copy-btn" data-hub-action="step" data-step-key="${esc(step.key)}">${step.number} · ${esc(hubProviderName(step.provider))} · ${esc(step.title)} · ${esc(hubStepStatus(step))}</button>`).join("")}</div></details>` : "";
    const mainProvider = master?.provider || sessions[0]?.masterCaller || sessions[0]?.provider;
    const masterStart = master?.external ? master.createdAtMs : run.masterTurns[0]?.startedAtMs || run.startedAtMs;
    const mainClient = master?.external ? master.masterCallerLabel : hubProviderName(mainProvider);
    const mainTitle = master?.external ? master.title : hubStepTitle({ ...run.masterTurns[0], provider: mainProvider, prompt: run.masterTurns[0]?.prompt || run.title });
    const endTag = wrapUp ? "button" : "div", endState = run.status === "done" ? "complete" : run.allReturned ? "returned" : "future";
    const end = `<${endTag} class="vr-end ${endState}" data-boundary="end"${wrapUp ? ' type="button" data-hub-action="wrap-up" aria-controls="hub-wrap-up"' : ""}><strong>${run.allReturned ? "收尾" : "终点"}</strong>${taskStatusMarkup(run.status)}</${endTag}>`;
    const masterId = master?.sessionId || run.masterId, hasMaster = sessions.some((item) => item.sessionId === masterId);
    return `<div class="vr-workspace ${attention ? "has-question" : ""}" data-run="${esc(run.key)}"><div class="vr-main-area ${wrapUp ? "has-wrap-up" : ""}"><section class="vr-canvas" data-returned="${wrapUp || run.status === "archived"}" data-master-provider="${esc(mainProvider)}"><div class="vr-viewport"><div class="vr-sizer"><div class="vr-stage"><svg class="vr-svg" aria-label="主会话与各步骤间派发、回收的蛇形流转"></svg><${hasMaster ? 'button type="button"' : "article"} class="vr-main" data-master-id="${esc(masterId)}"${hasMaster ? ` data-hub-action="view-session" data-id="${esc(masterId)}" title="查看主会话 ↗"` : ""}><header class="vr-main-head"><img class="vr-logo" src="/favicon.png" alt="Clef"><h3>主会话</h3></header><p class="vr-main-cli">${providerMark(mainProvider, "tiny", Boolean(master?.customProviderId), "hub-master")}${esc(mainClient)} 主控</p><p class="vr-main-task" title="${esc(mainTitle)}">${esc(mainTitle)}</p><span class="vr-main-open"><time>${hubTime(masterStart)}</time>${hasMaster ? '<span class="hint">查看主会话 ↗</span>' : ""}</span></${hasMaster ? "button" : "article"}>${visible.map((step) => renderHubStep(step, selected?.key === step.key)).join("")}${end}</div></div></div></section>${renderHubInspector(selected, overflow)}${wrapUp ? renderHubWrapUp(run, attentionSessions) : ""}</div>${attention}</div>`;
  }

  function hubFlowLayout(steps, width) {
    const NODE_W = 240, NODE_H = 100, PITCH = 268, ROW_GAP = 205, END_W = 124, END_H = 54;
    const rows = [], nodes = []; let index = 0;
    while (index < steps.length) {
      const row = rows.length, left = row === 0 ? 214 : 24, perRow = Math.max(1, Math.floor((width - left - 36) / PITCH));
      const list = steps.slice(index, index + perRow), direction = row % 2 ? -1 : 1;
      const start = direction === 1 ? left : Math.max(left + perRow * PITCH, rows.at(-1).finish), y = 144 + row * ROW_GAP;
      const entry = { row, left, perRow, direction, start, y, list, finish: start + direction * list.length * PITCH, nodes: [] };
      list.forEach((step, i) => {
        const ax = start + direction * i * PITCH, x = direction === 1 ? ax : ax - PITCH;
        const node = { step, x, y: y - 18 - NODE_H, w: NODE_W, h: NODE_H, ax, bx: ax + direction * PITCH, mx: x + NODE_W / 2 };
        entry.nodes.push(node); nodes.push(node);
      });
      rows.push(entry); index += list.length;
    }
    const last = rows.at(-1), lastNode = nodes.at(-1), room = last.direction === 1 ? width - last.finish : last.finish;
    const below = room < END_W + 28;
    const end = { x: below ? Math.max(12, Math.min(width - END_W - 12, lastNode.x + NODE_W / 2 - END_W / 2)) : last.direction === 1 ? last.finish + 16 : last.finish - 16 - END_W,
      y: below ? last.y + 22 : last.y - END_H / 2, w: END_W, h: END_H, below, direction: last.direction };
    const target = below ? [end.x + END_W / 2, end.y] : [last.direction === 1 ? end.x : end.x + END_W, last.y];
    end.route = [[[last.finish, last.y], [last.finish, below ? last.y + 14 : last.y], [target[0], below ? last.y + 14 : last.y], target]];
    const main = { x: 18, y: 96, w: 176, h: 96 }, height = Math.max(rows.length * ROW_GAP + 50, end.y + END_H + 8);
    return { width, height, rows, nodes, main, end, contentWidth: Math.max(main.x + main.w, end.x + end.w, ...nodes.map((n) => n.x + n.w), ...rows.map((r) => Math.max(r.start, r.finish) + 24)) + 12 };
  }
  function loadHubZoom() {
    try { return new Map(Object.entries(JSON.parse(globalThis.localStorage?.getItem("clef.hubZoom") || "{}")).slice(-50)); }
    catch { return new Map(); }
  }
  function hubZoom() { return Number(state.hubZoom.get($("hub-board").dataset.master)) || 1; }
  function hubLogicalWidth(width) { return width; }
  function fitHubZoom(steps, width, height) {
    const layout = hubFlowLayout(steps, width);
    return Math.max(.01, Math.floor(Math.min(1, width / layout.contentWidth, height / layout.height) * 100) / 100);
  }
  function setHubZoom(zoom) {
    const id = $("hub-board").dataset.master;
    if (!id) return;
    zoom = Math.round(Math.max(.01, Math.min(1.5, zoom)) * 100) / 100;
    state.hubZoom.delete(id); state.hubZoom.set(id, zoom);
    while (state.hubZoom.size > 50) state.hubZoom.delete(state.hubZoom.keys().next().value);
    try { globalThis.localStorage?.setItem("clef.hubZoom", JSON.stringify(Object.fromEntries(state.hubZoom))); } catch {}
    scheduleHubDraw();
  }
  let hubDrawQueued = false;
  let hubResizeObserver = null, observedHubViewport = null, hubViewportWidth = 0, hubViewportHeight = 0, hubClientWidth = 0, hubClientHeight = 0;
  let hubNeedsFit = true, pendingHubScroll = null;
  function scheduleHubDraw() {
    if (hubDrawQueued) return;
    hubDrawQueued = true;
    requestAnimationFrame(() => { hubDrawQueued = false; drawHubFlows(); });
  }
  function observeHubViewport() {
    if (!hubResizeObserver) return;
    const viewport = $("hub-board").querySelector(".vr-viewport");
    if (viewport === observedHubViewport) return;
    if (observedHubViewport) hubResizeObserver.unobserve(observedHubViewport);
    observedHubViewport = viewport;
    if (viewport) {
      if (Math.abs(viewport.offsetWidth - hubViewportWidth) >= 1 || Math.abs(viewport.offsetHeight - hubViewportHeight) >= 1) hubNeedsFit = true;
      hubViewportWidth = viewport.offsetWidth; hubViewportHeight = viewport.offsetHeight;
      hubClientWidth = viewport.clientWidth; hubClientHeight = viewport.clientHeight;
      hubResizeObserver.observe(viewport);
    }
  }

  function drawHubFlows() {
    const flow = $("hub-board").querySelector(".vr-canvas");
    if (!flow?.clientWidth) return;
    const viewport = flow.querySelector(".vr-viewport"), stage = flow.querySelector(".vr-stage"), sizer = flow.querySelector(".vr-sizer");
    const nodes = [...flow.querySelectorAll(".vr-node")], width = hubLogicalWidth(viewport.clientWidth);
    if (hubNeedsFit && width && nodes.length && viewport.clientHeight) {
      const id = $("hub-board").dataset.master;
      state.hubZoom.set(id, fitHubZoom(nodes, width, viewport.clientHeight));
      hubNeedsFit = false; pendingHubScroll = null;
      viewport.scrollLeft = viewport.scrollTop = 0;
    }
    const zoom = hubZoom();
    if (!width || !nodes.length) return;
    const layout = hubFlowLayout(nodes.map((node) => ({ number: Number(node.dataset.step), state: node.dataset.state, provider: node.dataset.provider, node })), width);
    const stageWidth = layout.contentWidth;
    stage.style.width = `${stageWidth}px`; stage.style.height = `${layout.height}px`; stage.style.transform = `scale(${zoom})`;
    sizer.style.width = `${Math.max(viewport.clientWidth, stageWidth * zoom)}px`; sizer.style.height = `${Math.max(viewport.clientHeight, layout.height * zoom)}px`;
    stage.style.left = `${Math.max(0, (viewport.clientWidth - stageWidth * zoom) / 2)}px`;
    stage.style.top = `${Math.max(0, (viewport.clientHeight - layout.height * zoom) / 2)}px`;
    if (pendingHubScroll) { viewport.scrollLeft = pendingHubScroll.left; viewport.scrollTop = pendingHubScroll.top; pendingHubScroll = null; }
    $("hub-board").querySelector(".canvas-ratio").querySelector("output").textContent = `${Math.round(zoom * 100)}%`;
    flow.dataset.endDirection = String(layout.end.direction);
    const put = (node, x, y) => { node.style.left = `${x}px`; node.style.top = `${y}px`; };
    const main = flow.querySelector(".vr-main"), end = flow.querySelector('[data-boundary="end"]');
    put(main, layout.main.x, layout.main.y); put(end, layout.end.x, layout.end.y);
    const C = (a, b, c, d) => `M${a[0]} ${a[1]} C${b[0]} ${b[1]} ${c[0]} ${c[1]} ${d[0]} ${d[1]}`;
    const providers = [...new Set(nodes.map((node) => node.dataset.provider))];
    const marker = (id, color, trunk = false) => `<marker id="vr-arrow-${id}" markerWidth="${trunk ? 12 : 5}" markerHeight="${trunk ? 11 : 5}" refX="${trunk ? 10.5 : 4.5}" refY="${trunk ? 5.5 : 2.5}" orient="auto" markerUnits="userSpaceOnUse"><path d="${trunk ? "M0 0 L11 5.5 L0 11 L3.5 5.5 Z" : "M0 0 L5 2.5 L0 5 Z"}" style="fill:${color};stroke:none"/></marker>`;
    const paths = [`<defs>${marker("trunk", "var(--vr-trunk)", true)}${providers.map((provider, index) => marker(index, hubProviderColor(provider))).join("")}</defs>`];
    const branch = (d, kind, step, ax, bx) => {
      const send = kind === "vr-send", progress = step.state === "done" || step.state === "running" && send ? "is-traversed" : step.state === "waiting" && send ? "is-waiting" : "is-future";
      return `<path class="${kind} ${progress} ${step.state === "running" && send ? "is-current" : ""}" data-step-path="${step.number}" data-provider="${esc(step.provider)}" data-window="${Math.min(ax, bx)},${Math.max(ax, bx)}" style="--route-color:${hubProviderColor(step.provider)}" marker-end="url(#vr-arrow-${providers.indexOf(step.provider)})" d="${d}"/>`;
    };
    for (const row of layout.rows) {
      const { direction, start, y } = row;
      if (row.row === 0) paths.push(`<path class="vr-spine is-traversed" d="M${layout.main.x + layout.main.w} ${y} H${start}"/>`);
      else {
        const prev = layout.rows[row.row - 1], right = direction === -1, sign = right ? 1 : -1;
        const bend = right ? Math.max(prev.finish, start) + 22 : Math.min(prev.finish, start) - 12;
        const d = `M${prev.finish} ${prev.y} H${bend - sign * 12} Q${bend} ${prev.y} ${bend} ${prev.y + 12} V${y - 12} Q${bend} ${y} ${bend - sign * 12} ${y} H${start}`;
        paths.push(`<path class="vr-wrap ${prev.list.every((step) => step.state === "done") ? "is-traversed" : "is-future"}" data-turn-side="${right ? "right" : "left"}" d="${d}"/>`);
      }
      for (const [index, pos] of row.nodes.entries()) {
        const { step, ax, bx, mx } = pos, edge = pos.y + pos.h;
        put(step.node, pos.x, pos.y); step.node.dataset.row = row.row; step.node.dataset.direction = direction;
        paths.push(branch(C([ax, y], [ax + direction * 24, y], [mx - direction * 12, edge + 12], [mx - direction * 12, edge]), "vr-send", step, ax, bx),
          branch(C([mx + direction * 12, edge], [mx + direction * 12, edge + 12], [bx - direction * 24, y], [bx, y]), "vr-back-path", step, ax, bx));
        const segment = (a, b, progress) => `<path class="vr-spine ${progress}" data-row="${row.row}" data-direction="${direction}" data-spine-step="${step.number}" d="M${a} ${y} H${b}"/>`;
        if (step.state === "running") paths.push(segment(ax, mx, "is-traversed"), segment(mx, bx, "is-future"), `<circle class="vr-current-anchor" cx="${mx}" cy="${y}" r="6.5"/>`);
        else paths.push(segment(ax, bx, step.state === "done" ? "is-traversed" : "is-future"));
        if (!index) paths.push(`<path class="vr-direction-cue ${step.state === "done" ? "is-traversed" : "is-future"}" marker-end="url(#vr-arrow-trunk)" d="M${mx - direction * 6} ${y} H${mx + direction * 5}"/>`);
        paths.push(`<circle class="vr-anchor ${["done", "running"].includes(step.state) ? "is-traversed" : "is-future"}" cx="${ax}" cy="${y}" r="3.5"/>`);
      }
    }
    paths.push(`<path class="vr-boundary-path ${flow.dataset.returned === "true" ? "" : "future"}" data-end-direction="${layout.end.direction}" marker-end="url(#vr-arrow-trunk)" d="${layout.end.route.map((points) => C(...points)).join(" ")}"/>`);
    const svg = flow.querySelector(".vr-svg"); svg.setAttribute("viewBox", `0 0 ${stageWidth} ${layout.height}`); svg.innerHTML = paths.join("");
  }

  function hubRunDuration(run) {
    const end = run.completedAtMs || (run.active ? Date.now() : run.lastActivityAtMs);
    return run.startedAtMs && end >= run.startedAtMs ? end === run.startedAtMs ? "0秒" : formatDuration(end - run.startedAtMs) : "未记录";
  }
  function hubRunTitle(run) { return run.title === "协作任务" && !run.record ? `协作任务 ${run.number}` : cleanHubTitle(run.title); }
  function renderHubBoard(session) {
    const sessions = workspaceSessions(session), masterId = session.masterSessionId || session.rootSessionId || session.sessionId;
    const master = sessions.find((item) => item.sessionId === masterId), provider = master?.provider || session.masterCaller || session.provider;
    const runs = collaborationRuns(sessions), latest = currentCollaborationRun(runs), current = selectedCollaborationRun(runs);
    const loading = sessions.some((item) => { const detail = hubSessionDetail(item); return !Array.isArray(detail.collaborationTurns) && !Array.isArray(detail.turns); });
    const historical = current && current !== latest, totalUsage = sumUsage(sessions);
    const tasks = `<details class="vr-history" data-preserve="history-picker"><summary class="copy-btn">任务 ${newUiIcon("chevron")}</summary><div class="v6-history-popover"><header><strong>主会话累计</strong><span>${totalUsage ? formatTokens(totalUsage.total) : "未知"} tokens</span></header>${runs.slice().reverse().map((run) => `<button type="button" class="hub-history-choice ${run === current ? "selected" : ""}" data-hub-action="choose-run" data-run-key="${esc(run.key)}" aria-pressed="${run === current}"><strong><span>${esc(hubRunTitle(run))}</span>${run === latest ? '<i class="hub-task-current">当前</i>' : ""}${taskStatusMarkup(run.status)}</strong><span>${run.loading ? "正在载入步骤…" : !run.steps.length ? "未记录步骤" : `${run.steps.length} 步 · ${hubRunDuration(run)} · ${run.usageKnown ? formatTokens(run.usage) : "—"} tokens`}</span></button>`).join("") || '<p>暂无任务</p>'}</div></details>`;
    const facts = current && !current.loading && current.steps.length ? `<span class="vr-round-facts">${current.steps.filter((step) => ["completed", "answered"].includes(step.status)).length} / ${current.steps.length} 步 · ${hubRunDuration(current)} · ${current.usageKnown ? formatTokens(current.usage) : "—"} tokens</span>` : "";
    const title = current ? hubRunTitle(current) : "中控版面";
    const body = current ? renderHubRun(current, sessions, master) : isPlatformMaster(master || session) && !sessions.some((s) => s.sessionId !== masterId) ? '<p class="hub-empty">主会话尚未派发子会话</p>' : loading ? '<section class="vr-loading" role="status" aria-busy="true">正在载入步骤…</section>' : `<p class="hub-empty">${session.runMode === "direct" ? "直接 API · 仅对话，无子任务" : "尚无步骤记录"}</p>`;
    const html = `<div class="vr-content" style="--vr-master:${esc(hubProviderColor(provider))}"><header class="vr-round-heading"><button type="button" class="icon-btn back-btn" data-hub-action="back-to-list" aria-label="返回会话列表">←</button>${workspaceRevealButtons()}${historical ? '<span class="vr-history-tag">历史</span><button type="button" class="copy-btn" data-hub-action="current-run">回到当前</button>' : ""}<h2 title="${esc(title)}">${esc(title)}</h2>${current ? `<span class="vr-round-state">${taskStatusMarkup(current.status)}</span>` : ""}${facts}<div class="vr-project-actions">${workspaceViewTabs("hub")}</div></header>${renderHubToolbar(tasks)}${body}</div>`;
    const board = $("hub-board"), signature = html;
    const runKey = current?.key || "";
    if (board.dataset.runKey !== runKey || board.dataset.master !== masterId) hubNeedsFit = true;
    if (board.dataset.sig !== signature) {
      const viewport = board.querySelector(".vr-viewport");
      if (viewport && !hubNeedsFit) pendingHubScroll = { left: viewport.scrollLeft, top: viewport.scrollTop };
      const opened = new Set(board.dataset.master === masterId ? [...board.querySelectorAll("details[data-preserve]")].filter((node) => node.open).map((node) => node.dataset.preserve) : []);
      const answer = document.activeElement?.closest?.(".question-choices");
      const editing = answer && board.contains(answer) ? { id: answer.dataset.id, turn: answer.dataset.questionTurn, start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : null;
      syncMarkup(board, html);
      if (board.dataset.master === masterId) {
        for (const node of board.querySelectorAll("details[data-preserve]")) node.open = opened.has(node.dataset.preserve);
        if (editing) {
          const input = board.querySelector(`.question-choices[data-id="${CSS.escape(editing.id)}"][data-question-turn="${CSS.escape(editing.turn)}"] textarea`);
          input?.focus({ preventScroll: true }); if (input && editing.start != null) input.setSelectionRange(editing.start, editing.end);
        }
      }
      board.dataset.sig = signature; board.dataset.master = masterId; board.dataset.runKey = runKey;
    }
    observeHubViewport();
    scheduleHubDraw();
    void pollHubDetails();
  }
  async function pollHubDetails(force = false) {
    if (state.viewMode !== "hub" || state.canvas !== "detail") return;
    let changed = false;
    await Promise.all(workspaceSessions().map(async (session) => {
      const id = session.sessionId, cached = state.hubDetails[id], stamp = JSON.stringify([session.updatedAtMs, session.fileSize, session.status, session.totalTurns, session.currentStep, session.activeTurnId]);
      if (state.streamConnected && cached?.session && !force) return;
      if (state.hubDetailRequests.has(id) || !force && cached?.stamp === stamp && Date.now() - cached.atMs < (isActiveSession(session) ? FAST_POLL_MS : BG_LIST_SYNC_MS)) return;
      state.hubDetailRequests.add(id);
      try {
        const params = new URLSearchParams({ id }); if (!force && cached?.etag) params.set("etag", cached.etag);
        const response = await fetch(`/api/session?${params}`, { cache: "no-store" }); if (!response.ok) return;
        const data = await response.json();
        state.hubDetails[id] = { ...state.hubDetails[id], session: data.session || cached?.session, etag: data.etag || cached?.etag, stamp, atMs: Date.now() };
        if (data.session) { if (state.selectedId === id) state.detailSession = data.session; acknowledgeCommands(data.session); changed = true; }
      } catch {} finally { state.hubDetailRequests.delete(id); }
    }));
    if (changed && state.viewMode === "hub" && state.canvas === "detail") render();
  }
  function makePane(sessionId) {
    // SSE stores the projected session and its matching ETag together in hubDetails.
    const cached = state.hubDetails[sessionId];
    const detail = state.detailSession?.sessionId === sessionId ? state.detailSession : null;
    let session = cached?.session || state.streamSessions[sessionId] || null, etag = cached?.etag || "";
    if (detail && (!session || detail.updatedAtMs > session.updatedAtMs)) {
      session = detail;
      etag = state.detailEtag;
    }
    return { key: sessionId, sessionId, etag, inFlight: false, seq: 0, autoFollow: cached?.autoFollow ?? true, session, element: null, renderedEtag: null };
  }
  function setPanes(nextPanes) {
    for (const pane of state.livePanes) if (!nextPanes.includes(pane)) {
      pane.element?.remove();
      if (!pane.session) continue;
      const cached = state.hubDetails[pane.sessionId];
      if (cached?.etag === pane.etag) cached.autoFollow = pane.autoFollow;
      else state.hubDetails[pane.sessionId] = { session: pane.session, etag: pane.etag, autoFollow: pane.autoFollow };
    }
    state.livePanes = nextPanes;
  }
  function syncLivePanes(sessions = liveSessions()) {
    const previous = new Map(state.livePanes.map((pane) => [pane.sessionId, pane]));
    setPanes(sessions.map((session) => previous.get(session.sessionId) || makePane(session.sessionId)));
  }
  const liveRegion = $("live-region");
  let liveManualUntil = 0;
  function liveColumnCount(count, width) {
    return Math.max(1, Math.min(count, Math.round((width + 12) / (450 + 12))));
  }
  function livePosition(direction = 0) {
    const panes = state.livePanes, left = liveRegion.scrollLeft, width = liveRegion.clientWidth;
    if (!direction && left <= 1) return 0;
    if (!direction && left + width >= liveRegion.scrollWidth - 1) return panes.length - 1;
    const first = panes[0].element, pitch = panes[1].element.offsetLeft - first.offsetLeft;
    const center = left + (width - first.offsetWidth) / 2;
    if (direction > 0) return Math.floor((center + 1) / pitch) + 1;
    if (direction < 0) return Math.ceil((center - 1) / pitch) - 1;
    return Math.round(center / pitch);
  }
  function updateLivePosition() {
    const count = state.livePanes.length, overflow = count > 1 && liveRegion.scrollWidth > liveRegion.clientWidth;
    $("live-nav").classList.toggle("hidden", !overflow);
    if (!overflow) return;
    const index = livePosition();
    $("live-position").textContent = `${index + 1} / ${count}`;
    $("live-prev").disabled = index === 0;
    $("live-next").disabled = index === count - 1;
  }
  function updateLiveColumns() {
    liveRegion.style.setProperty("--live-columns", String(liveColumnCount(state.livePanes.length, liveRegion.clientWidth)));
    updateLivePosition();
  }
  function pauseLiveNavigation() { liveManualUntil = Date.now() + 10000; }
  function moveLivePane(direction) {
    pauseLiveNavigation();
    state.livePanes[livePosition(direction)]?.element.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }
  $("live-prev").addEventListener("click", () => moveLivePane(-1));
  $("live-next").addEventListener("click", () => moveLivePane(1));
  liveRegion.addEventListener("scroll", updateLivePosition);
  liveRegion.addEventListener("wheel", (event) => {
    pauseLiveNavigation();
    if (event.shiftKey && !event.deltaX && event.deltaY && liveRegion.scrollWidth > liveRegion.clientWidth) {
      event.preventDefault();
      moveLivePane(Math.sign(event.deltaY));
    }
  }, { passive: false });
  liveRegion.addEventListener("pointerdown", (event) => {
    if (event.target === liveRegion || event.pointerType === "touch") pauseLiveNavigation();
  });
  liveRegion.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") pauseLiveNavigation();
  });
  function renderLiveGroupHeading(header, { project, title }) {
    const html = `<span class="live-group-project">${esc(project || "最近")}</span><h3 title="${esc(title)}">${esc(title)}</h3>`;
    if (header.dataset.sig !== html) { header.innerHTML = html; header.dataset.sig = html; }
  }
  function renderLiveGrid(grid, panes, task) {
    grid.dataset.count = String(panes.length);
    const activeElements = new Set(panes.map((pane) => pane.element));
    for (const node of [...grid.children]) if (node.classList.contains("live-pane") && !activeElements.has(node)) node.remove();
    for (const [index, pane] of panes.entries()) {
      pane.runId = task?.id;
      pane.masterId = task?.masterId;
      if (!pane.element) {
        pane.element = createElFromHtml(`<article class="live-pane" data-pane-key="${esc(pane.key)}"><div class="live-group-heading"></div><header class="live-pane-head"></header><div class="live-pane-scroll"><div class="live-pane-stream"></div></div><div class="live-pane-question"></div></article>`);
        pane.element.querySelector(".live-pane-scroll").addEventListener("scroll", (event) => { const node = event.target; pane.autoFollow = node.scrollHeight - node.scrollTop - node.clientHeight < 64; });
      }
      const moved = grid.children[index] !== pane.element, scroll = pane.element.querySelector(".live-pane-scroll"), top = scroll.scrollTop;
      if (moved) grid.insertBefore(pane.element, grid.children[index] || null);
      renderLiveGroupHeading(pane.element.querySelector(".live-group-heading"), task);
      renderPane(pane);
      if (moved) scroll.scrollTop = pane.autoFollow ? scroll.scrollHeight : top;
    }
  }
  function renderLiveWorkspace(globalGroups = globalLiveGroups()) {
    const global = state.viewMode === "global-live", selected = getSelectedSession();
    const sessions = global ? [] : workspaceSessions(selected);
    const runs = global ? [] : collaborationRuns(sessions), run = selectedCollaborationRun(runs);
    const scoped = global ? [] : liveSessions(selected, sessions, runs);
    const sameView = state.livePanes.length && liveRegion.dataset.view === state.viewMode;
    liveRegion.dataset.view = state.viewMode;
    syncLivePanes(global ? globalGroups.flatMap((group) => group.sessions) : scoped);
    const added = sameView && state.livePanes.findLast((pane) => !pane.element);
    const count = state.livePanes.length, title = run ? hubRunTitle(run) : cleanSessionTitle(selected?.title);
    $("live-workspace").setAttribute("aria-label", global ? "全局实时" : "任务实时会话");
    $("live-heading").textContent = global ? "实时会话" : title || "实时会话";
    $("live-scope-label").textContent = global ? "全部 Clef 会话" : "当前任务";
    $("live-empty").classList.toggle("hidden", Boolean(count));
    $("live-empty-title").textContent = global ? "当前没有实时会话" : "当前任务没有实时会话";
    $("live-empty-hint").textContent = global ? "会话开始后会自动出现在这里。" : "可在中控版面查看步骤结果。";
    $("live-empty-hub").classList.toggle("hidden", global);
    $("live-pane-count").textContent = `${count} 个窗格`;
    liveRegion.classList.toggle("hidden", !count);
    $("live-grid").classList.toggle("hidden", global);
    $("live-groups").classList.toggle("hidden", !global);

    const container = $("live-groups"), existing = new Map([...container.children].map((node) => [node.dataset.runKey, node]));
    if (global) {
      const panes = new Map(state.livePanes.map((pane) => [pane.sessionId, pane]));
      for (const [index, group] of globalGroups.entries()) {
        let node = existing.get(group.key);
        if (!node) {
          node = document.createElement("section"); node.className = "live-group"; node.dataset.runKey = group.key;
        }
        if (container.children[index] !== node) container.insertBefore(node, container.children[index] || null);
        renderLiveGrid(node, group.sessions.map((session) => panes.get(session.sessionId)), group);
        existing.delete(group.key);
      }
    } else {
      const master = getSessionSummary(run?.masterId);
      renderLiveGrid($("live-grid"), state.livePanes, { id: run?.id, masterId: run?.masterId, project: master?.projectLabel || selected?.projectLabel, title });
    }
    for (const node of existing.values()) node.remove();
    updateLiveColumns();
    if (added && Date.now() >= liveManualUntil) {
      const pane = added.element, left = pane.offsetLeft - liveRegion.scrollLeft;
      if (left < 0 || left + pane.offsetWidth > liveRegion.clientWidth) pane.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  }
  function renderPane(pane) {
    if (!pane.element) return;
    const source = pane.session || getSessionSummary(pane.sessionId);
    const session = Object.keys(state.pendingCommands).length ? withPendingMessages(source) : source;
    if (!session) return;
    const article = pane.element, scroll = article.querySelector(".live-pane-scroll"), stream = article.querySelector(".live-pane-stream");
    article.dataset.status = session.status;
    const status = sidebarSessionStatus(session);
    article.classList.toggle("is-attention", status === "attention");
    const actors = workspaceSessions(session).filter(isLinkedChild).sort(chronological);
    const actor = actors.findIndex((item) => item.sessionId === session.sessionId);
    const turn = `T${session.totalTurns || session.turns?.length || 1}`;
    const tag = actor < 0 ? turn : `${String.fromCharCode(65 + actor % 26)}${actor >= 26 ? Math.floor(actor / 26) : ""}·${turn}`;
    const title = cleanSessionTitle(isHubSlug(session.roleLabel) ? session.title : session.roleLabel || session.title) || tag;
    const hubButton = pane.masterId ? `<button class="copy-btn open-session" data-hub-action="open-run" data-id="${esc(session.sessionId)}" data-master-id="${esc(pane.masterId)}" data-run-id="${esc(pane.runId || session.runId)}">中控版面 ↗</button>` : "";
    const head = article.querySelector(".live-pane-head"), headHtml = `<div class="live-pane-identity">${providerMark(session.provider, "tiny", Boolean(session.customProviderId), `live-${session.sessionId}`)}<strong class="pane-title" title="${esc(title)}">${esc(title)}</strong><span class="pane-tag" title="${esc(tag)}">${esc(tag)}</span></div>${taskStatusMarkup(status)}<div class="pane-actions">${isBusySession(session) ? `<button class="copy-btn danger-btn" data-hub-action="stop" data-id="${esc(session.sessionId)}" ${state.stopping[session.sessionId] && Date.now() - state.stopping[session.sessionId] < 10000 ? "disabled" : ""}>${stopButtonText(session.sessionId, "■ 停止")}</button>` : ""}<button class="copy-btn open-session" data-hub-action="view-session" data-id="${esc(session.sessionId)}">查看会话 ↗</button>${hubButton}${session.status === "interrupted" ? `<button type="button" class="copy-btn" data-hub-action="resume" data-id="${esc(session.sessionId)}">▶ 继续</button>` : ""}</div>`;
    if (head.dataset.sig !== headHtml) { head.innerHTML = headHtml; head.dataset.sig = headHtml; }
    const question = article.querySelector(".live-pane-question"), questionHtml = session.status === "waiting_input" ? `<section class="question-panel"><div class="question-meta">${needsUserInput(session) ? "待用户确认" : "待主会话确认"}</div><p>${esc(questionDetails(session).question)}</p>${renderQuestionChoices(session)}${!session.readonlyNative ? `<div class="question-bottom"><button class="link-btn" data-hub-action="resolve-waiting" data-id="${esc(session.sessionId)}">标为已处理</button></div>` : ""}</section>` : "";
    const questionSig = JSON.stringify([session.status, session.activeTurnId || session.turns?.at(-1)?.turnId, session.questionInfo, session.legacy, session.readonlyNative]);
    if (question.dataset.sig !== questionSig) { question.innerHTML = questionHtml; question.dataset.sig = questionSig; }
    if (pane.renderedEtag === pane.etag) return;
    const turns = (session.turns || []).filter((t) => !t.queued && !t.supersededBy && t.status !== "removed"), last = turns.at(-1), hasActive = ["running", "starting"].includes(last?.status);
    const descriptors = (hasActive ? turns.slice(0, -1) : turns).map((turn) => ({ ...buildCompletedTurnDescriptor(session, turn), atMs: turn.startedAtMs || 0 }));
    if (!Array.isArray(session.turns)) {
      const preview = session.lastPreview || "";
      descriptors.push({ key: "loading", type: "static", sig: preview, renderHtml: () => `<div class="live-pane-loading" data-block-key="loading" data-sig="${esc(preview)}">${esc(preview)}<small>正在加载会话详情…</small></div>` });
    }
    if (hasActive || isBusySession(session) && !turns.some((t) => t.status === "pending")) descriptors.push({ ...buildActiveTurnDescriptor(session, hasActive ? last : null), atMs: last?.startedAtMs || Date.now() });
    else if (session.error) descriptors.push({ key: "error", type: "static", sig: session.error, renderHtml: () => `<p class="error-line" data-block-key="error" data-sig="${esc(session.error)}">${esc(session.error)}</p>` });
    addDelegationBlocks(session, descriptors);
    if (queueMarkup(session)) descriptors.push({ key: "queued", type: "static", sig: queueMarkup(session), renderHtml: () => `<div class="pane-queue" data-block-key="queued" data-sig="${esc(queueMarkup(session))}">${queueMarkup(session)}</div>` });
    if (reconcileBlocks(stream, session.sessionId, descriptors) && pane.autoFollow) scroll.scrollTop = scroll.scrollHeight;
    if (pane.session) pane.renderedEtag = pane.etag;
  }
  async function pollPane(pane, force) {
    if (pane.inFlight) return;
    pane.inFlight = true; const seq = ++pane.seq;
    try {
      const params = new URLSearchParams({ id: pane.sessionId }); if (!force) params.set("etag", pane.etag);
      const response = await fetch(`/api/session?${params}`, { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json();
      if (!state.livePanes.includes(pane) || pane.seq !== seq) return;
      if (!data.unchanged && data.session) {
        pane.etag = data.etag || ""; pane.session = data.session;
        if (state.selectedId === pane.sessionId) state.detailSession = data.session;
        acknowledgeCommands(data.session);
        const summary = getSessionSummary(pane.sessionId);
        if (summary) Object.assign(summary, { status: data.session.status, questionInfo: data.session.questionInfo, turnStartedAtMs: data.session.turnStartedAtMs });
        if (liveViewOpen()) render();
      } else if (liveViewOpen()) renderPane(pane);
    } finally { if (pane.seq === seq) pane.inFlight = false; }
  }
  function pollPanes(force = false, panes = state.livePanes) { return Promise.allSettled(panes.map((pane) => pollPane(pane, force))); }

  async function handleHubAction(button) {
    const view = button.dataset.workspaceView, action = button.dataset.hubAction;
    if (view) {
      rememberSessionView();
      if (view === "single") {
        const master = workspaceSessions().find(isPlatformMaster);
        if (master && state.selectedId !== master.sessionId) { selectSession(master.sessionId); return; }
        state.restoreDetailScroll = state.selectedId;
        $("composer-input").value = state.composerDrafts[state.selectedId]?.prompt || "";
      }
      if (view === "live") {
        const run = selectedCollaborationRun(collaborationRuns(workspaceSessions()));
        if (run) state.hubRuns[run.masterId] = run.key;
      }
      state.viewMode = view; state.canvas = "detail";
      render();
      if (liveViewOpen()) await pollPanes(false, state.livePanes.filter((pane) => !pane.session));
      if (view === "single") await pollDetail(true);
      if (view === "hub") await pollHubDetails(true);
      return;
    }
    if (action === "back-to-list") { backToList(); return; }
    if (action === "open-run") {
      const { id, masterId, runId } = button.dataset;
      selectSessionGroup(getSessionSummary(masterId)?.sessionId || id, masterId, runId);
      return;
    }
    if (action === "wrap-up") {
      const card = $("hub-board").querySelector(".vr-wrap-up");
      card?.scrollIntoView({ block: "start", behavior: "smooth" });
      card?.focus({ preventScroll: true });
      return;
    }
    if (action === "complete-run" || action === "reopen-run") {
      button.disabled = true;
      try {
        const operation = action === "complete-run" ? "complete" : "reopen";
        const data = await (await apiPost(`/api/run/${operation}`, { runId: button.dataset.runId })).json();
        if (!data.ok) throw new Error(data.error || "任务操作失败");
        state.listEtag = "";
        await pollList(true);
      } catch (error) { desktopFeedback(String(error.message || error)); }
      finally { button.disabled = false; }
      return;
    }
    if (["zoom-out", "zoom-in", "zoom-fit", "zoom-reset"].includes(action)) {
      const viewport = $("hub-board").querySelector(".vr-viewport");
      if (!viewport) return;
      if (action === "zoom-fit") {
        hubNeedsFit = true;
        scheduleHubDraw();
      }
      else setHubZoom(action === "zoom-reset" ? 1 : hubZoom() + (action === "zoom-in" ? .1 : -.1));
      return;
    }
    if (action === "attention" || action === "highlight") {
      const board = $("hub-board");
      const node = action === "attention" ? document.getElementById(`hub-attention-${button.dataset.id}`) : board.querySelector(`[data-flow-session="${CSS.escape(button.dataset.id)}"]`);
      if (node) { node.scrollIntoView({ behavior: "smooth", block: "center" }); node.classList.add("hub-highlight"); setTimeout(() => node.classList.remove("hub-highlight"), 1800); }
      return;
    }
    if (action === "step") { const runKey = $("hub-board").querySelector(".vr-workspace")?.dataset.run; if (runKey) state.hubSteps[runKey] = button.dataset.stepKey; render(); return; }
    if (action === "choose-run" || action === "current-run") {
      const session = getSelectedSession(), masterId = session.masterSessionId || session.rootSessionId || session.sessionId;
      if (action === "current-run") delete state.hubRuns[masterId]; else state.hubRuns[masterId] = button.dataset.runKey;
      const menu = $("hub-board").querySelector(".vr-history"); if (menu) menu.open = false;
      render(); return;
    }
    if (action === "view-turn") {
      selectSession(button.dataset.id, { turnId: button.dataset.turnId, direct: true });
      return;
    }
    if (action === "view-session") { selectSession(button.dataset.id, { direct: true }); return; }
    if (action === "add-budget") {
      button.disabled = true;
      try {
        const response = await apiPost("/api/dispatch-budget", { sessionId: button.dataset.id });
        const data = await response.json(); if (!data.ok) throw new Error(data.error || "追加失败");
        state.listEtag = ""; state.detailEtag = "";
        await pollList(true); await pollDetail(true);
      } catch (error) { button.textContent = String(error.message || error); }
      finally { button.disabled = false; }
      return;
    }
    if (action === "resolve-waiting") {
      button.disabled = true;
      try {
        const response = await apiPost("/api/session/resolve-waiting", { sessionId: button.dataset.id });
        const data = await response.json(); if (!data.ok) throw new Error(data.error || "结案失败");
        state.listEtag = ""; state.detailEtag = "";
        await pollList(true); await pollDetail(true);
        if (liveViewOpen()) await pollPanes(true);
        else if (state.viewMode === "hub") await pollHubDetails(true);
      } catch (error) { button.textContent = String(error.message || error); }
      finally { button.disabled = false; }
      return;
    }
    if (["merge", "cleanup"].includes(action)) { await handleWorktreeAction(button, action === "merge" ? "merge" : "discard"); return; }
    if (action === "resume") { await sendReply("", { sessionId: button.dataset.id, type: "resume" }); return; }
    if (["stop", "promote"].includes(action)) {
      button.disabled = true;
      try {
        if (action === "stop") { await stopSession(button.dataset.id); return; }
        const url = "/api/session/promote-worktree";
        const response = await apiPost(url, action === "stop" ? undefined : { sessionId: button.dataset.id });
        const data = await response.json(); if (!data.ok) throw new Error(data.error || "操作失败");
        state.listEtag = ""; await pollList(true); if (liveViewOpen()) await pollPanes(true);
      } catch (error) { button.textContent = String(error.message || error); }
      finally { button.disabled = false; }
    }
  }

  function render() {
    // Auto-select first visible session on wide desktop or when opening a scoped master view
    if (state.canvas === "detail" && state.viewMode !== "global-live" && !state.selectedId && !state.userBackedOut && (isWideScreen() || state.masterSessionId)) {
      const group = searchSidebarGroups(getSidebarGroups())[0];
      const first = group && (group.master || group.sessions.filter(isActiveSession).sort(compareSessions)[0] || group.latest);
      if (first) {
        setPanes([]);
        const selection = selectionTarget(first.sessionId, group.isChain && !group.master);
        state.selectedId = selection.id;
        state.followChainLatest = !selection.platform && isLatestInChain(first);
        state.viewMode = group.isChain && (!selection.platform || !group.master) ? "hub" : "single";
        state.restoreDetailScroll = selection.id;
        syncSessionUrl(selection.id);
        if (state.viewMode === "single") pollDetail(true);
      }
    }

    const sel = getSelectedSession();
    const showNew = state.canvas === "new";
    const showSettings = state.canvas === "settings";
    const globalLive = state.canvas === "detail" && state.viewMode === "global-live";
    const showWorkspace = state.canvas === "detail" && (Boolean(sel) || globalLive);
    const showDetail = showWorkspace && state.viewMode === "single";
    const showPlaceholder = state.canvas === "detail" && !showWorkspace;

    if (isSidecarHost && typeof window.sidecar?.ui?.setTabTitle === "function") {
      const nextTabTitle = showDetail && sel?.title
        ? `Clef · ${cleanSessionTitle(sel.title).slice(0, 26)}`
        : showSettings ? "Clef · 设置" : showNew ? "Clef · 新建会话" : "Clef";
      if (state._lastSidecarTabTitle !== nextTabTitle) {
        state._lastSidecarTabTitle = nextTabTitle;
        try { window.sidecar.ui.setTabTitle(nextTabTitle); } catch {}
      }
    }

    $("app").classList.toggle("has-selection", showNew || showSettings || showWorkspace);
    $("app").classList.toggle("settings-open", showSettings);
    $("app").classList.toggle("sidebar-collapsed", Boolean(state.sidebarCollapsed));
    $("btn-new-session").classList.toggle("active", showNew);
    $("btn-bridge-info").classList.toggle("active", showSettings);
    $("detail-new-chat").classList.toggle("hidden", !showNew);
    $("detail-settings").classList.toggle("hidden", !showSettings);
    $("detail-content").classList.toggle("hidden", !showDetail);
    $("detail-placeholder").classList.toggle("hidden", !showPlaceholder);

    const liveGroups = globalLiveGroups(), liveCount = liveGroups.reduce((sum, group) => sum + group.sessions.length, 0);
    const entry = $("btn-global-live"), liveLabel = `实时 · ${liveCount}`, hasAttention = liveGroups.some((group) => group.attention);
    $("global-live-label").textContent = liveLabel;
    entry.classList.toggle("is-attention", hasAttention);
    entry.setAttribute("aria-pressed", String(globalLive));
    entry.setAttribute("aria-label", hasAttention ? `${liveLabel}，需要你处理` : liveLabel);
    $("hub-board").classList.toggle("hidden", !showWorkspace || state.viewMode !== "hub");
    $("live-workspace").classList.toggle("hidden", !showWorkspace || !liveViewOpen());
    if (showWorkspace && state.viewMode === "hub") renderHubBoard(sel);
    if (showWorkspace && liveViewOpen()) renderLiveWorkspace(liveGroups);
    if (showWorkspace) renderWorkspaceViews(sel);
    if (showDetail) renderDetailView(sel);
    renderListView();
    terminalPanel?.show(showDetail ? sel : null);
    composerMenus.refresh();
    syncSessionStream();
    syncNavHistory();
    positionUndoToasts();
  }

  function scrollToBottom(smooth) {
    const el = $("detail-scroll");
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
      $("btn-jump-bottom").classList.add("hidden");
    });
  }

  function updateTimers() {
    if (state.canvas === "detail" && state.stopping[state.selectedId]) renderComposerControls(getSelectedSession());
    updateSilenceBadge();
    const now = Date.now();
    for (const el of document.querySelectorAll(".live-thinking-time[data-start]")) el.textContent = `· ${formatChatDuration(now - Number(el.dataset.start))}`;
    for (const el of document.querySelectorAll(".live-turn-time")) el.textContent = `本轮已用 ${formatChatDuration(now - Number(el.dataset.turnStart))}`;
    for (const el of document.querySelectorAll(".live-elapsed[data-start]")) {
      if (el.dataset.clock === "chat") { el.textContent = formatChatDuration(now - Number(el.dataset.start)); continue; }
      if (el.dataset.clock) { el.textContent = hubStepDuration({ status: "running", startedAtMs: Number(el.dataset.start) }); continue; }
      const st = Number(el.dataset.start);
      if (st > 0) el.textContent = formatDuration(now - st);
    }
  }

  // ==================== P1 LOG DRAWER & P2 BRIDGE INFO ====================

  async function fetchLogs(id) {
    if (!id) return;
    $("log-path-label").textContent = "加载中…";
    try {
      const res = await fetch(`/api/logs?id=${encodeURIComponent(id)}`);
      const data = await res.json();
      if (state.selectedId !== id) return;
      state.logText = data.content || "";
      $("log-path-label").textContent = data.path ? `${data.path}${data.sizeBytes ? ` (${Math.round(data.sizeBytes / 1024)} KB)` : ""}` : "";
      const pre = $("log-content");
      pre.textContent = state.logText;
      pre.scrollTop = pre.scrollHeight;
    } catch {
      $("log-content").textContent = "读取日志失败";
    }
  }

  const providerIds = () => state.providers.filter((provider) => state.settingsLoaded ? state.settings.providers[provider.id]?.enabled : provider.enabled).map((provider) => provider.id);
  const settingsProviderIds = () => (state.installProviders.length ? state.installProviders : state.providers).map((provider) => provider.id);
  const providerInfo = (id) => state.providers.find((provider) => provider.id === id) || state.installProviders.find((provider) => provider.id === id);
  const compatibleDrivers = (protocol) => state.providers.filter((provider) => providerIds().includes(provider.id) && provider.customProtocols.includes(protocol)).map((provider) => provider.id);
  const protocolLabel = (protocol) => state.protocols.find((entry) => entry.id === protocol)?.label || protocol;
  const driverUnavailable = () => "暂无已启用的兼容执行端；请在 Clef 设置 → 执行端中开启";
  const providerOptions = (ids, selected = "") => ids.map((id) => `<option value="${esc(id)}" ${id === selected ? "selected" : ""}>${esc(providerInfo(id)?.label || id)}</option>`).join("");
  const providerStyle = (id) => `--provider-color:var(--provider-${id}, ${providerInfo(id)?.color || "#64748b"})`;
  let registryRequest = null;
  function loadProviderRegistry(force = false) {
    if (force) registryRequest = null;
    registryRequest ||= (async () => {
      const response = await fetch("/api/providers");
      let data;
      try { data = await response.json(); }
      catch { throw new Error("监听服务版本与页面不一致，请重新打开 Clef 或点击重试"); }
      if (!response.ok || !data.ok) throw new Error(data.error || "执行端目录读取失败");
      $("provider-registry-error").classList.add("hidden");
      state.providers = data.providers;
      state.installProviders = data.allProviders || data.providers;
      state.installActivation = data.installActivation || "安装完成后点击「重新检测」即可刷新环境。";
      state.protocols = data.protocols;
      state.providerTemplates = data.templates || [];
      if (state.provider !== "all" && !settingsProviderIds().includes(state.provider)) state.provider = "all";
      Object.assign(DEFAULT_CATALOG, Object.fromEntries(state.installProviders.map((provider) => [provider.id, { label: provider.label, ...provider.catalog }])));
      Object.assign(DEFAULT_SETTINGS, { providers: Object.fromEntries(state.installProviders.map((provider) => [provider.id, {
        enabled: false, modelProfiles: [{ id: "default", alias: "默认", model: provider.catalog.defaultModel, effort: provider.catalog.defaultEffort,
          guardrails: provider.defaults.guardrails, permissionMode: provider.defaults.permissionMode, fast: false }],
        allowMasterOrchestration: true, ...provider.defaults.extraProfileFields,
      }])) });
      $("provider-filters").innerHTML = '<button class="filter-chip active" data-provider="all">全部</button>' + state.installProviders.map((provider) => `<button type="button" class="filter-chip" data-provider="${esc(provider.id)}" title="${esc(provider.label)}">${esc(provider.label)}</button>`).join("");
      updateFilterUI();
      return data;
    })().catch((error) => {
      registryRequest = null;
      $("provider-registry-message").textContent = `执行端目录读取失败：${error.message}。请点击重试。`;
      $("provider-registry-error").classList.remove("hidden");
      throw error;
    });
    return registryRequest;
  }

  $("provider-registry-retry").addEventListener("click", async () => {
    try {
      await loadProviderRegistry(true);
      await loadSettingsData(true);
      renderSettingsProviders();
      populateProviderChoices();
    } catch {}
  });

  async function loadSettingsData(force = false) {
    if (state.settingsLoaded && !force) return state.settings;
    try {
      await loadProviderRegistry();
      const res = await fetch("/api/settings");
      if (!res.ok) return state.settings;
      const data = await res.json();
      if (data.settings) state.settings = data.settings;
      standaloneFiles?.syncPreference();
      if (data.catalog) state.catalog = data.catalog;
      state.settingsLoaded = true;
      composerMenus.refresh();
      await loadModelCatalog();
    } catch {}
    return state.settings;
  }

  function formatEffortLabel(val) { return val ? `思考：${val}` : "思考强度：跟随默认"; }
  function newProviderChoices() {
    return providerIds().map((provider) => ({ value: provider, provider, runMode: "cli", customProviderId: "", label: providerInfo(provider)?.label || provider }))
      .concat((state.settings.customProviders || []).filter((custom) => custom.enabled !== false).flatMap((custom) => custom.runMode === "direct" ? [{
        value: `custom:${custom.id}:direct`, provider: "direct", runMode: "direct", customProviderId: custom.id,
        label: custom.name, description: "直接 API · 仅对话 · 无工具、无文件访问或修改",
      }] : compatibleDrivers(custom.protocol).map((driver) => ({
        value: `custom:${custom.id}:${driver}`, provider: driver, runMode: "cli", customProviderId: custom.id,
        label: custom.name, description: `${providerInfo(driver)?.label || driver} 驱动`,
      }))));
  }
  function providerChoice(value) {
    const choice = newProviderChoices().find((entry) => entry.value === value);
    const provider = choice?.provider || "", id = choice?.customProviderId || "";
    const custom = id ? state.settings.customProviders.find((entry) => entry.id === id) : null;
    return { ...choice, provider, customProviderId: id, key: id || provider,
      profile: custom || state.settings.providers[provider] || {} };
  }

  function mentionTargets() {
    const choices = newProviderChoices().filter(c => c.runMode !== "direct"), proxies = new Set();
    return choices.filter(c => {
      if (!c.customProviderId) return true;
      const proxy = state.settings.customProviders.find(p => p.id === c.customProviderId);
      const driver = choices.find(p => p.customProviderId === c.customProviderId && p.provider === proxy?.defaultDriver) || choices.find(p => p.customProviderId === c.customProviderId);
      if (proxies.has(c.customProviderId) || c !== driver) return false;
      proxies.add(c.customProviderId); return true;
    }).map(c => ({ provider: c.provider, customProviderId: c.customProviderId, name: c.label, token: c.customProviderId ? c.label : c.provider }));
  }
  function mentionedPrompt(text, route) {
    const source = String(text || "").trimStart();
    if (route) return { target: route, prompt: source };
    if (!source.startsWith("@")) return null;
    const matches = mentionTargets().flatMap(target => [...new Set([target.token, target.name, ...(target.provider === "antigravity" && !target.customProviderId ? ["agy"] : [])])].map(alias => ({ target, alias })))
      .filter(({ alias }) => source.slice(1, alias.length + 1).toLowerCase() === alias.toLowerCase() && /\s/.test(source[alias.length + 1] || " "))
      .sort((a,b) => b.alias.length - a.alias.length || Boolean(a.target.customProviderId) - Boolean(b.target.customProviderId));
    const picked = matches[0];
    if (!picked || matches.some(m => m.alias.toLowerCase() === picked.alias.toLowerCase() && m.target.customProviderId && picked.target.customProviderId && m.target.customProviderId !== picked.target.customProviderId)) return null;
    return { target: picked.target, prompt: source.slice(picked.alias.length + 1).trimStart() };
  }

  function referenceDraft(inputId) {
    return inputId === "new-prompt" ? state.newReferenceDraft : composerDraft(getSelectedSession());
  }
  function populateProviderChoices(previous = $("new-provider").value) {
    const select = $("new-provider"), choices = newProviderChoices();
    const last = state.newLastUsed;
    const remembered = last.customProviderId ? `custom:${last.customProviderId}:${last.runMode === "direct" ? "direct" : last.driver || last.provider}` : last.provider;
    select.innerHTML = choices.map((entry) => `<option value="${esc(entry.value)}">${esc(entry.label)}</option>`).join("");
    select.value = choices.some((entry) => entry.value === previous) ? previous : choices.some((entry) => entry.value === remembered) ? remembered : choices[0]?.value || "";
    populateNewChatControlsForProvider(select.value, { preserveModel: state.newChoice === select.value });
  }
  function renderInstallGuideHtml(provider, inline = false) {
    const info = providerInfo(provider), install = info?.install, auth = state.cliAuth?.[provider];
    if (!install) return "";
    const status = ({ missing: "未安装", "version-unmet": "版本不满足", unauthenticated: "未登录/未配置认证", ok: configuredAuthLabel(auth, "可用"), warn: "暂未确认" })[auth?.status] || "正在检测";
    const command = (label, text) => `<div class="install-command"><span>${esc(label)}</span><code>${esc(text)}</code><button type="button" class="copy-btn" data-action="copy" data-text="${esc(text)}">复制</button></div>`;
    const body = `<div class="install-status">${esc(status)}${auth?.version ? ` · CLI ${esc(auth.version)}` : ""} · 已测试 ${esc(install.testedVersion)}</div>
      <ul class="install-requirements">${(auth?.requirements || []).map((entry) => `<li>${entry.ok === true ? "✓" : entry.ok === false ? "✗" : "·"} ${esc(entry.label)}</li>`).join("")}${install.requirements.map((text) => `<li>${esc(text)}</li>`).join("")}</ul>
      ${install.commands.map((entry) => command(entry.label, entry.command)).join("")}
      <p>${esc(install.authText)}</p>${command("登录/认证", provider === "dsh" ? install.authCommand : auth?.loginCommand || install.authCommand)}
      <p><strong>安装后如何生效</strong><br>${esc(install.search)}<br>${esc(state.installActivation)}</p>
      ${command("指定可执行文件", `export ${info.binEnv}='/absolute/path/to/${info.binName}'`)}
      <div class="install-actions"><a href="${esc(install.docsUrl)}" target="_blank" rel="noopener noreferrer">官方文档</a><button type="button" class="copy-btn" data-action="refresh-cli-auth" data-provider="${esc(provider)}">重新检测</button></div>`;
    return inline ? `<section class="cli-install-guide">${body}</section>` : `<details class="cli-install-guide" ${["missing", "version-unmet", "unauthenticated"].includes(auth?.status) ? "open" : ""}><summary>安装、要求与生效说明</summary>${body}</details>`;
  }
  function syncNewSessionAvailability() {
    const choice = providerChoice($("new-provider").value), auth = state.cliAuth[choice.provider];
    const noEnabled = !choice.provider;
    const draft = state.newAttachmentDraft;
    const mention = mentionedPrompt($("new-prompt").value, state.newReferenceDraft.route);
    renderAttachmentDraft("new", draft, imagesForNewSession(mention?.target || choice));
    $("btn-start-session").disabled = state.newSessionStarting || noEnabled || Boolean(Attachments.busy(draft)) || ["missing", "version-unmet"].includes(auth?.status);
    $("btn-start-session").setAttribute("aria-label", state.newSessionStarting ? "启动中…" : "发起主会话");
    const noDrivers = providerIds().length === 0;
    $("new-provider-empty").classList.toggle("hidden", !noDrivers);
    if (noDrivers) {
      const ids = settingsProviderIds(), installed = ids.filter((id) => state.cliAuth[id]?.installed && state.cliAuth[id].status !== "version-unmet");
      const detected = ids.some((id) => state.cliAuth[id]);
      $("new-provider-empty").innerHTML = `<span class="new-empty-icon" aria-hidden="true">⌘</span><div><h2>${installed.length ? "检测到本机已安装" : detected ? "安装一个 CLI 即可开始" : "正在检测本机 CLI…"}</h2>
        ${installed.map((id) => `<p>${esc(providerInfo(id).label)} <button type="button" class="copy-btn" data-action="enable-detected-driver" data-provider="${esc(id)}" ${state.cliChecking.has(id) ? "disabled" : ""}>启用</button></p>`).join("")}
        ${detected && !installed.length ? ids.map((id) => `<p>${esc(providerInfo(id).label)} <button type="button" class="copy-btn" data-action="open-settings-tab" data-tab="${esc(id)}">安装</button></p>`).join("") : ""}</div><button type="button" class="link-btn" data-action="open-settings-tab" data-tab="providers">前往执行端设置 →</button>`;
    }
    $("new-provider").disabled = $("new-provider-button").disabled = noEnabled;
    $("new-model").disabled = $("new-model-button").disabled = noEnabled;
    $("new-effort-button").disabled = noEnabled || newModelEfforts().length === 0;
  }
  async function loadCliAuth({ force = false, provider = "", all = false } = {}) {
    const ids = provider ? [provider] : all ? settingsProviderIds() : providerIds();
    const epoch = Object.fromEntries(ids.map((id) => [id, state.cliAuthEpoch[id] = (state.cliAuthEpoch[id] || 0) + 1]));
    ids.forEach((id) => state.cliChecking.add(id)); renderCliOverview();
    await Promise.all(ids.map(async (id) => {
      try {
        const response = await fetch(`/api/cli-auth?${new URLSearchParams({ provider: id, ...(force ? { force: "1" } : {}) })}`), data = await response.json();
        if (state.cliAuthEpoch[id] === epoch[id]) state.cliAuth[id] = response.ok ? data.auth[id] : { ...state.cliAuth[id], status: "warn", summary: data.error || "检测失败，可重试" };
      } catch { if (state.cliAuthEpoch[id] === epoch[id]) state.cliAuth[id] = { ...state.cliAuth[id], status: "warn", summary: "检测失败，可重新检测" }; }
      finally { if (state.cliAuthEpoch[id] === epoch[id]) state.cliChecking.delete(id); renderSettingsNav(); syncSettingsAuthBanners(); renderCliOverview(); syncNewSessionAvailability(); }
    }));
    return state.cliAuth;
  }
  async function launchCliAuthFlow(provider) {
    if (!settingsProviderIds().includes(provider)) return;
    if (isDesktop) {
      const res = await desktopCall("launchCliAuth", { provider });
      if (res) {
        desktopFeedback("已在终端打开授权流程，完成后请点击刷新图标同步状态");
      }
      return;
    }
    const auth = state.cliAuth?.[provider];
    const cmd = auth?.loginCommand || providerInfo(provider)?.loginCommand || "";
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(cmd);
      desktopFeedback(`已复制授权命令，请在终端粘贴执行后刷新：${cmd.slice(0, 60)}`);
    } catch {
      desktopFeedback(`请在终端执行：${cmd}`);
    }
  }
  function catalogCwd() {
    if (state.canvas === "new") return state.newNoProject ? "" : $("new-cwd").value.trim();
    return state.canvas === "detail" ? getSelectedSession()?.cwd || "" : "";
  }
  function environmentModels(key, provider) {
    if (key !== provider || !["codex","claude","antigravity","opencode","pi","dsh"].includes(provider)) return false;
    return (state.modelCatalog[key]?.mode || state.settings?.providers?.[key]?.authMode || "native_env") === "native_env";
  }
  function modelList(key, provider) {
    if (key !== provider) {
      const profile = state.settings?.customProviders?.find((p) => p.id === key);
      return (profile?.models || []).map((m) => typeof m === "string" ? { id: m, label: m, efforts: [] } : m);
    }
    const entry = state.modelCatalog[key];
    if (entry && (!("directory" in entry) || entry.directory === catalogCwd())) return entry.models;
    if (environmentModels(key, provider)) return [{ id: "", label: "跟随 CLI 默认" }];
    return (state.catalog?.[provider]?.models || [""]).map((id) => typeof id === "string" ? { id, label: id } : id);
  }
  const fastModeSupported = (provider, customProviderId = "") => !customProviderId && ["codex", "claude"].includes(provider);
  function modelProfiles(config = {}) {
    if (config.modelProfiles) return config.modelProfiles;
    const preset = (tier, legacy) => ({ model: config[tier]?.model ?? config[legacy]?.model ?? config.model ?? "", effort: config[tier]?.effort ?? config[legacy]?.effort ?? config.effort ?? "" });
    const standard = preset("standard", "build"), deep = preset("deep", "plan");
    const fields = { permissionMode: permissionId(config.permissionMode), fast: false, guardrails: config.guardrails || { enabled: true, text: "" } };
    return [{ id: "default", alias: "默认", ...fields, ...standard }, ...(standard.model !== deep.model || standard.effort !== deep.effort ? [{ id: "deep", alias: "深度", ...fields, ...deep }] : [])];
  }
  function composerDraft(session) {
    const stamp = JSON.stringify([session.activeTurnId, session.requestedModel ?? session.model, session.requestedEffort ?? session.effort, session.sessionPermissionMode || session.permissionMode, session.fast, session.modelProfileId]);
    const draft = state.composerDrafts[session.sessionId] ||= { prompt: "", attachments: [], pending: false };
    draft.attachments ||= [];
    if (!draft.options || !draft.pending && draft.stamp !== stamp) {
      draft.options = { model: session.requestedModel ?? session.model ?? "", effort: session.requestedEffort ?? session.effort ?? "",
        permissionMode: permissionId(session.sessionPermissionMode || session.permissionMode), fast: fastModeSupported(session.provider, session.customProviderId) && session.fast === true };
      draft.stamp = stamp;
    }
    return draft;
  }
  function collectComposerOptions(session) {
    const draft = composerDraft(session), options = draft.options;
    return { model: options.model, effort: options.effort,
      ...(session.runMode === "direct" ? {} : { permissionMode: options.permissionMode, ...(fastModeSupported(session.provider, session.customProviderId) ? { fast: options.fast } : {}) }) };
  }
  function composerEffortChoices(session, selectedModel, effort) {
    const available = session.capabilities?.efforts || selectedModel?.efforts || (session.customProviderId ? [] : state.catalog[session.provider]?.efforts) || [];
    return [...new Set(session.capabilities?.efforts ? ["", ...available] : ["", effort, ...available])];
  }
  function setComposerOption(session, kind, value) {
    const draft = composerDraft(session);
    draft.options[kind] = value;
    if (kind === "model") {
      const model = modelList(session.customProviderId || session.provider, session.provider).find(item => item.id === value);
      if (draft.options.effort && Array.isArray(model?.efforts) && !model.efforts.includes(draft.options.effort)) draft.options.effort = model.efforts[0] || "";
    }
    draft.pending = true; state.composerMenu = "";
    renderComposerControls(session);
  }
  function resizeComposer() {
    const input = $("composer-input");
    input.style.height = "auto";
    input.style.height = `${Math.max(66, Math.min(input.scrollHeight, 220))}px`;
    positionUndoToasts();
  }
  function renderComposerControls(session) {
    renderDraftAttachments(session);
    const draft = composerDraft(session), options = draft.options, direct = session.runMode === "direct", key = session.customProviderId || session.provider;
    const models = modelList(key, session.provider);
    if (environmentModels(key, session.provider) && !models.some(m => m.id === options.model)) options.model = "";
    const selectedModel = models.find((m) => m.id === options.model);
    const permissions = PERMISSIONS;
    const item = (kind, value, label, selected = false) => `<button type="button" class="composer-choice ${selected ? "selected" : ""}" data-composer-option="${kind}" data-value="${esc(value)}"><span><strong>${esc(label)}</strong></span>${selected ? '<i>✓</i>' : ""}</button>`;
    const menu = (name, label, content, icon = "") => `<div class="composer-picker"><button type="button" class="composer-selector ${state.composerMenu === name ? "is-open" : ""}" data-composer-menu="${name}" aria-expanded="${state.composerMenu === name}">${icon}${esc(label)} ⌄</button>${state.composerMenu === name ? `<div class="composer-menu" role="dialog" aria-label="${name === "model" ? "模型" : name === "effort" ? "思考强度" : "权限"}">${content}</div>` : ""}</div>`;
    const modelItems = models.map((m) => item("model", m.id, m.label || m.id || "跟随 CLI 默认", m.id === options.model)).join("");
    const effortChoices = composerEffortChoices(session, selectedModel, options.effort);
    const effortLabel = effortChoices.includes(options.effort) ? newEffortLabel(options.effort) : "跟随执行端";
    const html = `${direct ? "" : menu("permission", permissions.find(([v]) => v === options.permissionMode)?.[1] || "请求批准", permissions.map(([v, l]) => item("permissionMode", v, l, v === options.permissionMode)).join(""), newUiIcon("shield"))}${menu("model", selectedModel?.label || options.model || "跟随 CLI 默认", modelItems)}${session.capabilities?.effort === false ? "" : menu("effort", effortLabel, effortChoices.map((v) => item("effort", v, newEffortLabel(v), v === options.effort)).join(""))}${!direct && session.capabilities?.fast !== false && fastModeSupported(session.provider, session.customProviderId) ? `<button type="button" class="composer-fast ${options.fast ? "on" : ""}" data-composer-fast aria-pressed="${options.fast}">${newUiIcon("bolt")}快速<span class="fast-toggle"><i></i></span></button>` : ""}<span class="composer-controls-spacer"></span>${contextUsageMarkup(session)}${direct ? "" : `<span class="composer-locked" title="会话执行端已锁定">${providerMark(session.provider, "", Boolean(session.customProviderId), "composer")}${esc(providerInfo(session.provider)?.shortLabel || session.providerLabel)}<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor"><path d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2M4 7h8v7H4Z"/></svg></span>`}`;
    const hint = $("composer-hint");
    if (hint.dataset.controls !== html) { syncMarkup(hint, html); hint.dataset.controls = html; }
    const help = $("composer-key-hint");
    help.textContent = `${session.masterSessionId && session.masterSessionId !== session.sessionId ? "结果不会同步到主会话　" : ""}↵ 发送　⇧↵ 换行${isBusySession(session) ? session.capabilities?.steering === "inject" ? "　⌘↵ 排队" : "　⌘↵ 打断并立即发送" : ""}`;
    const send = $("btn-composer-send"), action = composerAction(session);
    send.title = action.label; send.setAttribute("aria-label", action.label); send.dataset.command = action.type;
    send.disabled = action.disabled;
    send.classList.toggle("is-stopping", ["stopping", "compacting"].includes(action.type));
    send.classList.toggle("is-stop", action.type === "stop");
    const icon = ["stopping", "compacting"].includes(action.type) ? '<span class="cli-spinner"></span>' : action.type === "stop" ? '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/></svg>' : action.type === "resume" ? '<svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 12 7-12 7z" fill="currentColor"/></svg>' : '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>';
    if (send.dataset.icon !== icon) { send.innerHTML = icon; send.dataset.icon = icon; }
  }

  function normalizeModelPreset(key, provider, model = "", effort = "") {
    const cleanModel = String(model || "").trim();
    const cleanEffort = String(effort || "").trim();
    if (!cleanModel) return { model: "", effort: cleanEffort };
    const list = modelList(key, provider);
    if (list.some((m) => m.id === cleanModel)) {
      return { model: cleanModel, effort: cleanEffort };
    }
    for (const m of list) {
      if (!m?.variantIds || typeof m.variantIds !== "object") continue;
      for (const [ef, variantId] of Object.entries(m.variantIds)) {
        if (variantId === cleanModel) {
          return { model: m.id, effort: cleanEffort || ef };
        }
      }
    }
    return { model: environmentModels(key, provider) ? "" : cleanModel, effort: cleanEffort };
  }
  function modelOptions(key, provider, desired, extraModels = []) {
    const list = [...modelList(key, provider)];
    for (const id of environmentModels(key, provider) ? [] : extraModels) if (!list.some((model) => model.id === id)) list.push({ id, label: id });
    const options = [{ id: "", label: list.find(m => !m.id)?.label || (key !== provider ? "请选择或输入模型" : "跟随 CLI 默认") }, ...list.filter((m) => m.id !== "")];
    const known = options.some((m) => m.id === desired);
    return options.map((m) => `<option value="${esc(m.id)}" ${m.id === desired ? "selected" : ""}>${esc(m.label || m.id || "跟随 CLI 默认")}</option>`).join("") +
      (environmentModels(key, provider) ? "" : `<option value="__custom__" ${!known && desired ? "selected" : ""}>自定义模型…</option>`);
  }
  function effortsFor(key, provider, model, desired = "") {
    const entry = state.modelCatalog[key];
    const selected = modelList(key, provider).find((m) => m.id === model);
    const custom = key !== provider;
    const verified = Boolean(entry && entry.updatedAtMs != null);
    let supported;
    if (Array.isArray(selected?.efforts) && (selected.efforts.length > 0 || verified)) {
      supported = selected.efforts;
    } else {
      supported = custom ? [] : state.catalog?.[provider]?.efforts || DEFAULT_CATALOG[provider]?.efforts || [];
      if (!custom && desired && !supported.includes(desired)) supported = [...supported, desired];
    }
    return [...new Set(["", ...supported])];
  }
  function fillEfforts(select, key, provider, model, desired = select.value) {
    const efforts = effortsFor(key, provider, model, desired);
    select.innerHTML = efforts.map((ef) => `<option value="${esc(ef)}">${esc(formatEffortLabel(ef))}</option>`).join("");
    select.value = efforts.includes(desired) ? desired : "";
  }
  let modelRefreshTimer = null;
  let modelRefreshAttempts = 0;
  function syncModelDropdownsFromCatalog() {
    if (state.canvas === "new") {
      populateNewChatControlsForProvider($("new-provider").value, { preserveModel: true });
    } else if (state.canvas === "settings") {
      for (const card of document.querySelectorAll(".provider-zone-card[data-zone]")) {
        const key = card.dataset.zone, provider = card.dataset.driver || key;
        if (!key || key.startsWith("draft-")) continue;
        for (const preset of card.querySelectorAll(".model-preset")) {
          const select = preset.querySelector("[data-model-select]");
          const customInput = preset.querySelector("[data-model-custom]");
          const effortSel = preset.querySelector("[data-effort-select]");
          if (!select || !effortSel) continue;
          const rawModel = select.value === "__custom__" ? (customInput?.value || "").trim() : select.value;
          const norm = normalizeModelPreset(key, provider, rawModel, effortSel.value);
          const curModel = norm.model;
          const curEffort = norm.effort;
          const known = curModel === "" || modelList(key, provider).some((m) => m.id === curModel);
          select.innerHTML = modelOptions(key, provider, curModel);
          select.value = known ? curModel : "__custom__";
          if (customInput) {
            customInput.classList.toggle("hidden", known);
            if (known) customInput.value = "";
          }
          fillEfforts(effortSel, key, provider, curModel, curEffort);
        }
      }
    }
  }
  let catalogRequest = 0;
  let currentCatalogCwd;
  function ensureContextCatalog() {
    if (currentCatalogCwd !== catalogCwd()) void loadModelCatalog().catch(() => {});
  }
  async function loadModelCatalog(options = {}, refresh = false) {
    const request = ++catalogRequest, cwd = catalogCwd();
    currentCatalogCwd = cwd;
    if (cwd) options = { ...options, cwd };
    else { options = { ...options }; delete options.cwd; }
    if (modelRefreshTimer) { clearTimeout(modelRefreshTimer); modelRefreshTimer = null; }
    if (refresh) modelRefreshAttempts = 0;
    const response = refresh ? await apiPost("/api/models/refresh", options) : await fetch(`/api/models?${new URLSearchParams(options)}`);
    const data = await response.json();
    if (!response.ok || data.ok === false) throw new Error(data.error || "模型目录读取失败");
    if (request !== catalogRequest || cwd !== catalogCwd()) return data;
    Object.assign(state.modelCatalog, data.catalog || {});
    if (state.canvas === "detail" && getSelectedSession()) renderComposerControls(getSelectedSession());
    syncModelDropdownsFromCatalog();
    composerMenus.refresh();
    const pending = Object.values(data.catalog || {}).some((entry) => entry?.refreshing);
    if (pending && modelRefreshAttempts < 20) {
      modelRefreshAttempts++;
      modelRefreshTimer = setTimeout(async () => {
        modelRefreshTimer = null;
        try {
          await loadModelCatalog(options, false);
        } catch {}
      }, 500);
    } else if (!pending) {
      modelRefreshAttempts = 0;
    }
    return data;
  }
  function currentNewModel() { return $("new-model").value; }
  function newModelEfforts() {
    const choice = providerChoice($("new-provider").value);
    const selected = modelList(choice.key, choice.provider).find((model) => model.id === currentNewModel());
    return Array.isArray(selected?.efforts) ? selected.efforts : choice.customProviderId ? [] : state.catalog[choice.provider]?.efforts || DEFAULT_CATALOG[choice.provider]?.efforts || [];
  }
  const newEffortLabel = (effort) => effort ? effort[0].toUpperCase() + effort.slice(1) : "跟随模型";
  function syncNewEfforts(preferred = $("new-effort").value, modelChanged = false) {
    const efforts = newModelEfforts(), select = $("new-effort");
    if (modelChanged && preferred && !efforts.includes(preferred)) preferred = efforts[0] || "";
    select.innerHTML = [...new Set(["", preferred, ...efforts])].map((effort) => `<option value="${esc(effort)}">${esc(newEffortLabel(effort))}</option>`).join("");
    select.value = preferred || "";
    select.disabled = !efforts.length;
  }
  function rememberNewModelChoice() {
    if (state.newChoice) state.newModelsByChoice[state.newChoice] = currentNewModel();
  }
  function populateNewChatControlsForProvider(value, { preserveModel = false } = {}) {
    const choice = providerChoice(value), models = modelList(choice.key, choice.provider);
    const oldModel = currentNewModel(), oldEffort = $("new-effort").value;
    const selected = modelProfiles(choice.profile).find((p) => p.id === "default");
    const remembered = state.newModelsByChoice[value];
    const requested = preserveModel ? oldModel : remembered !== undefined && models.some((m) => m.id === remembered) ? remembered : selected.model;
    const desired = environmentModels(choice.key, choice.provider) && !models.some(m => m.id === requested) ? "" : requested;
    $("new-model").innerHTML = models.map((entry) => `<option value="${esc(entry.id)}">${esc(entry.label || entry.id || "跟随 CLI 默认")}</option>`).join("") + (models.some((entry) => entry.id === desired) ? "" : `<option value="${esc(desired)}" hidden>${esc(desired || "跟随 CLI 默认")}</option>`);
    $("new-model").value = desired;
    state.newChoice = value;
    if (!preserveModel) {
      state.newFast = fastModeSupported(choice.provider, choice.customProviderId) && selected.fast === true;
      $("new-permission").value = selected.permissionMode;
      syncNewEfforts(selected.effort); renderNewControls();
    }
    else { syncNewEfforts(oldEffort); renderNewControls(); }
  }
  function newOption(value, label, { selected = false, icon = "", description = "", kind = "", tone = "" } = {}) {
    return `<button type="button" class="new-menu-item ${selected ? "selected" : ""} ${tone}" role="option" aria-selected="${selected}" data-new-option="${kind}" data-value="${esc(value)}">${icon}<span class="new-menu-text"><strong>${esc(label)}</strong>${description ? `<span>${esc(description)}</span>` : ""}</span>${selected ? '<span class="new-menu-check" aria-hidden="true">✓</span>' : ""}</button>`;
  }
  function renderNewModelOptions() {
    const choice = providerChoice($("new-provider").value);
    $("new-model-options").innerHTML = modelList(choice.key, choice.provider).map((model) => newOption(model.id, model.label || model.id || "跟随 CLI 默认", { selected: model.id === currentNewModel(), kind: "model" })).join("");
  }
  function renderNewControls() {
    const choice = providerChoice($("new-provider").value), choices = newProviderChoices();
    const chevron = '<span class="new-chevron" aria-hidden="true">⌄</span>';
    $("new-provider-button").innerHTML = `${choice.provider ? providerMark(choice.provider, "tiny", Boolean(choice.customProviderId), "new-choice") : ""}<span>${esc(choice.label || "执行端")}</span>${chevron}`;
    const native = choices.filter((entry) => !entry.customProviderId), custom = choices.filter((entry) => entry.customProviderId);
    const option = (entry) => newOption(entry.value, entry.label, { selected: entry.value === $("new-provider").value, icon: providerMark(entry.provider, "mini", Boolean(entry.customProviderId), `new-option-${entry.value}`), description: entry.description, kind: "provider" });
    $("new-provider-menu").innerHTML = `<div class="new-menu-label">本机 CLI <span>${native.length}</span></div>${native.map(option).join("")}${custom.length ? `<div class="new-menu-divider"></div><div class="new-menu-label">代理端</div>${custom.map(option).join("")}` : ""}`;
    const model = modelList(choice.key, choice.provider).find((entry) => entry.id === currentNewModel());
    $("new-model-button").innerHTML = `<span>${esc(choice.provider ? model?.label || currentNewModel() || "跟随 CLI 默认" : "模型")}</span>${chevron}`;
    $("new-effort-button").innerHTML = `<span>${esc(choice.provider ? newEffortLabel($("new-effort").value) : "思考强度")}</span>${newModelEfforts().length ? chevron : ""}`;
    $("new-effort-menu").innerHTML = `<div class="new-menu-label">${esc(model?.label || currentNewModel())} · 思考强度</div>${newModelEfforts().map((effort) => newOption(effort, newEffortLabel(effort), { selected: effort === $("new-effort").value, kind: "effort" })).join("")}`;
    const permissions = PERMISSIONS;
    const permission = $("new-permission").value;
    $("new-permission-button").innerHTML = `${newUiIcon(permissions.find((entry) => entry[0] === permission)?.[3] || "shield")}<span>${permissions.find((entry) => entry[0] === permission)?.[1] || "请求批准"}</span>${chevron}`;
    $("new-permission-button").classList.toggle("turbo", permission === "full-access");
    $("new-permission-menu").innerHTML = '<div class="new-menu-label">执行权限</div>' + permissions.map(([value, label, description, icon]) => newOption(value, label, { selected: value === permission, icon: newUiIcon(icon), description, kind: "permission", tone: value === "full-access" ? "turbo" : "" })).join("");
    const direct = choice.runMode === "direct";
    $("new-fast").classList.toggle("hidden", direct || !fastModeSupported(choice.provider, choice.customProviderId));
    $("new-fast").classList.toggle("on", state.newFast);
    $("new-fast").setAttribute("aria-pressed", String(state.newFast));
    $("new-folder-button").closest(".new-folder-row")?.classList.toggle("hidden", direct);
    $("new-permission-button").closest(".permission-picker")?.classList.toggle("hidden", direct);
    $("new-project-name").disabled = direct;
    if (direct) renderNewHeading(true);
    else updateNewDirectory();
    $("new-capability-hint").textContent = direct ? "直接 API · 仅对话 · 无工具、无文件访问或修改" : "CLI 驱动 · 可读写文件、执行命令";
    renderNewModelOptions();
    syncNewSessionAvailability();
  }
  function setNewMenu(name = "") {
    state.newMenu = name;
    if (name === "folder") renderRecentCwds();
    for (const key of ["folder", "permission", "provider", "model", "effort"]) {
      $(key === "folder" ? "new-folder-menu" : `new-${key}-menu`).classList.toggle("hidden", key !== name);
      const button = $(key === "folder" ? "new-folder-button" : `new-${key}-button`);
      button.setAttribute("aria-expanded", String(key === name));
      button.classList.toggle("is-open", key === name);
    }
    $("new-project-name").setAttribute("aria-expanded", String(name === "folder"));
    if (name === "model") { void loadModelCatalog().catch(() => {}); renderNewModelOptions(); placeNewModelMenu(); }
    if (name === "folder") renderRecentCwds();
  }
  /** Open the model menu toward the side with more room, capped to that room, so only its list scrolls. */
  function placeNewModelMenu() {
    const menu = $("new-model-menu"), rect = $("new-model-button").getBoundingClientRect();
    const below = innerHeight - rect.bottom - 20, above = rect.top - 20, up = below < 220 && above > below;
    menu.classList.toggle("opens-up", up);
    menu.style.setProperty("--new-menu-max", `${Math.max(160, Math.min(420, up ? above : below))}px`);
  }
  async function readNewProject(cwd) {
    if (!cwd) return { name: "", root: "", exists: false };
    const known = (state.snapshot?.sessions || []).find((session) => session.projectRoot === cwd && session.projectRootExists);
    if (known) return { name: known.project, root: known.projectRoot, exists: true };
    const response = await fetch(`/api/project-info?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
    return response.json();
  }
  function rememberNewDirectory() {
    const cwd = state.newNoProject ? "" : $("new-cwd").value.trim();
    state.newLastUsed = { ...state.newLastUsed, noProject: state.newNoProject, cwd, lastProjectCwd: cwd && (state.newDirectoryInfo?.root || cwd) || state.newLastUsed.lastProjectCwd || state.newLastUsed.cwd };
    try { localStorage.setItem("clef.newSession.lastUsed", JSON.stringify(state.newLastUsed)); } catch {}
  }
  async function updateNewDirectory() {
    const cwd = $("new-cwd").value.trim();
    if (cwd) state.newNoProject = false;
    ensureContextCatalog();
    renderNewHeading(state.newNoProject && !cwd);
    if (state.newNoProject && !cwd) { state.newDirectoryInfo = null; $("new-folder-name").textContent = "无项目"; $("new-folder-button").title = "在 Clef scratch 目录中开始"; rememberNewDirectory(); return; }
    const info = await readNewProject(cwd);
    if ($("new-cwd").value.trim() !== cwd) return;
    state.newDirectoryInfo = info;
    if (info.exists) rememberNewDirectory();
    const name = info.name && info.name !== "无" ? info.name : cwd.split("/").filter(Boolean).at(-1) || (cwd === "/" ? "/" : "此项目");
    $("new-project-name").textContent = name;
    $("new-project-name").title = cwd || "切换工作目录";
    $("new-folder-name").textContent = cwd ? name : "选择文件夹";
    $("new-folder-button").title = cwd;
  }
  function renderNewHeading(noProject) {
    $("new-heading-prefix").textContent = noProject ? "有什么可以帮你？" : "我们应该在 ";
    $("new-project-name").classList.toggle("hidden", noProject);
    $("new-heading-suffix").classList.toggle("hidden", noProject);
    $("new-heading-suffix").textContent = noProject ? "" : " 中做些什么？";
    if (noProject) $("new-project-name").textContent = "";
  }
  function renderRecentCwds() {
    const current = $("new-cwd").value.trim();
    const sessions = (state.snapshot?.sessions || []).slice().sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
    const selectedRoot = state.newDirectoryInfo?.exists ? state.newDirectoryInfo.root : "";
    const dirs = [...new Set([selectedRoot, state.newLastUsed.cwd, ...sessions.filter((session) => session.projectRootExists && session.project !== "无").map((session) => session.projectRoot)].filter(Boolean))].slice(0, 6);
    $("new-recent-cwds").innerHTML = `<button type="button" class="new-menu-item ${state.newNoProject ? "selected" : ""}" data-action="pick-no-project"><span aria-hidden="true">○</span><span class="new-menu-text"><strong>不使用项目</strong></span>${state.newNoProject ? '<span class="new-menu-check">✓</span>' : ""}</button>` + dirs.map((dir) => `<button type="button" class="new-menu-item ${dir === current ? "selected" : ""}" data-action="pick-recent-cwd" data-cwd="${esc(dir)}" title="${esc(dir)}">${newUiIcon("folder")}<span class="new-menu-text"><strong>${esc(sessions.find((session) => session.projectRoot === dir && session.project !== "无")?.project || dir.split("/").filter(Boolean).at(-1) || dir)}</strong><span class="new-folder-path">${esc(dir)}</span></span>${dir === current ? '<span class="new-menu-check">✓</span>' : ""}</button>`).join("");
  }
  function saveNewSessionLastUsed(choice, cwd, model) {
    state.newModelsByChoice[choice.value] = model;
    state.newLastUsed = { ...state.newLastUsed, noProject: state.newNoProject, provider: choice.provider, customProviderId: choice.customProviderId, driver: choice.provider, runMode: choice.runMode, cwd: choice.runMode === "direct" ? state.newLastUsed.cwd || "" : cwd, lastProjectCwd: !state.newNoProject && (state.newDirectoryInfo?.root || cwd) || state.newLastUsed.lastProjectCwd, modelsByChoice: { ...state.newModelsByChoice } };
    try { globalThis.localStorage?.setItem("clef.newSession.lastUsed", JSON.stringify(state.newLastUsed)); } catch {}
  }
  function newUiIcon(name) {
    const paths = {
      folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10H3Z"/>',
      clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
      chevron: '<path d="m7 10 5 5 5-5"/>',
      check: '<path d="m5 12 4 4L19 6"/>',
      archive: '<rect x="4" y="4" width="16" height="4" rx="1"/><path d="M6 8v11h12V8m-8 4h4"/>',
      eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
      edit: '<path d="m4 16-1 5 5-1L20 8l-4-4Z"/><path d="m13 7 4 4"/>',
      shield: '<path d="m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6Z"/><path d="m8.5 11.5 2.5 2.5 4.5-5"/>',
      bolt: '<path d="m13 2-9 12h7l-1 8 10-13h-7Z"/>',
    };
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ""}</svg>`;
  }
  function permissionOptions(permission, inherit = false) {
    return (inherit ? [["", "继承默认配置"]] : []).concat(PERMISSIONS).map(([value,label]) => `<option value="${value}" ${value === permissionId(permission) ? "selected" : ""}>${label}</option>`).join("");
  }
  function renderAuthBannerHtml(provider) {
    const auth = state.cliAuth?.[provider];
    if (!auth) {
      return `<div class="auth-banner is-loading"><div class="auth-info"><div class="auth-title">正在检测 ${esc(DEFAULT_CATALOG[provider]?.label || provider)} CLI 登录状态…</div><div class="auth-desc">支持不依赖桌面端的独立 CLI 授权检测与一键登录。</div></div><div class="auth-actions"><button type="button" class="icon-mini-btn" data-action="refresh-cli-auth" data-provider="${esc(provider)}" title="重新检测">↻</button></div></div>${renderInstallGuideHtml(provider)}`;
    }
    const cls = auth.status === "ok" ? "is-ok" : auth.status === "warn" ? "is-warn" : "is-off";
    const btnCls = auth.status === "ok" ? "copy-btn" : "auth-cta-btn";
    const quotas = auth.quotas || [];
    const summaryTitle = quotas.length && auth.quotaSummary
      ? String(auth.summary || "").replace(`（${auth.quotaSummary}）`, "").trim() || auth.summary
      : auth.summary;
    return `<div class="auth-banner ${cls}">
      <div class="auth-info">
        <div class="auth-title"><span class="auth-dot"></span>${esc(summaryTitle)}</div>
        <div class="auth-desc">${esc(auth.detail || "")}</div>
      </div>
      <div class="auth-actions">
        ${auth.canAuthorize ? `<button type="button" class="${btnCls}" data-action="launch-cli-auth" data-provider="${esc(provider)}">${esc(auth.loginLabel || "发起授权")}</button>` : ""}
        <button type="button" class="icon-mini-btn" data-action="refresh-cli-auth" data-provider="${esc(provider)}" title="重新检测授权状态">↻</button>
      </div>
    </div>${renderInstallGuideHtml(provider)}${renderQuotaPanelHtml(quotas)}`;
  }
  function renderQuotaPanelHtml(records) {
    if (!records.length) return '<div class="quota-empty">尚无额度读数，使用 CLI 后自动同步</div>';
    return `<div class="quota-panel" aria-label="额度已用百分比">${records.map((r) => {
      const used = Math.max(0, Math.min(100, Number(r.usedPct) || 0));
      return `<div class="quota-window ${r.windowReset ? "is-stale" : ""}"><div class="quota-label"><span>${esc(r.family)} · ${r.window === "weekly" ? "周窗口" : "5h"}</span><span>已用 ${used.toFixed(used % 1 ? 1 : 0)}%</span></div><progress max="100" value="${used}" aria-label="${esc(r.family)} ${esc(r.window)} 已用 ${used}%"></progress><div class="quota-reset">${r.windowReset ? "周期已重置 · 下次对话更新" : `${esc(formatRelativeTime(r.observedAtMs))} 同步`}${r.resetsAt ? ` · 重置：${esc(new Date(r.resetsAt).toLocaleString())}` : ""}</div>${providerInfo(r.provider)?.capabilities.quota === "passive" ? '<div class="quota-reset">随每次 CLI 对话自动更新</div>' : ""}</div>`;
    }).join("")}</div>`;
  }
  function syncSettingsAuthBanners() {
    for (const key of settingsProviderIds()) {
      const slot = document.querySelector(`[data-auth-slot="${key}"]`);
      if (slot) slot.innerHTML = renderAuthBannerHtml(key);
      for (const label of document.querySelectorAll(`[data-zone="${key}"] [data-mode-status]`)) label.textContent = state.cliAuth[key]?.modes?.[label.dataset.modeStatus]?.summary || "待检测";
    }
  }
  function permissionSegButtons(permission) {
    return `<div class="perm-seg-group" role="radiogroup" aria-label="权限模式">${PERMISSIONS.map(([value,label,description]) => `<button type="button" role="radio" aria-checked="${value === permissionId(permission)}" class="perm-seg ${value === permissionId(permission) ? "active" : ""}" data-action="pick-zone-permission" data-permission="${value}"><strong>${label}</strong><small>${description}</small></button>`).join("")}</div>`;
  }
  function presetFields(key, provider, cfg, profile, open = false) {
    profile = { ...profile, ...normalizeModelPreset(key, provider, profile.model, profile.effort) };
    const direct = cfg.runMode === "direct", known = !profile.model || modelList(key, provider).some((m) => m.id === profile.model);
    return `<details class="model-preset named-profile" data-profile-id="${esc(profile.id)}" ${open ? "open" : ""}><summary><span class="profile-chevron">›</span><strong data-profile-label>${esc(profile.alias)}</strong>${profile.id === "default" ? '<small class="default-profile-tag">默认配置</small>' : ""}<span class="profile-model-summary">${esc(profile.model || "跟随 CLI 默认")} · ${esc(profile.effort || "跟随强度")}</span>${profile.id !== "default" ? '<button type="button" class="profile-delete" data-action="delete-model-profile" title="删除此模型配置">×</button>' : ""}</summary><div class="named-profile-fields"><small class="custom-field-error" data-profile-error></small><div class="profile-fields-grid"><label class="zone-field profile-alias-field"><span class="field-lbl">别名</span><input data-profile-field="alias" value="${esc(profile.alias)}" ${profile.id === "default" ? "readonly" : ""}></label><label class="zone-field"><span class="field-lbl">模型</span><select data-model-select>${modelOptions(key, provider, profile.model)}</select><input class="mono ${known ? "hidden" : ""}" data-model-custom value="${esc(known ? "" : profile.model)}" placeholder="自定义模型名"></label><label class="zone-field"><span class="field-lbl">思考强度</span><select data-effort-select>${[...new Set([...effortsFor(key, provider, profile.model, profile.effort), profile.effort])].map((value) => `<option value="${esc(value)}" ${value === profile.effort ? "selected" : ""}>${esc(value || "跟随 CLI 默认")}</option>`).join("")}</select></label>${key === provider ? `<label class="zone-field ${direct || !fastModeSupported(provider) ? "hidden" : ""}" data-profile-fast-field><span class="field-lbl">快速模式</span><span class="profile-fast-setting">${newUiIcon("bolt")}快速<input type="checkbox" class="ios-switch" data-profile-fast ${profile.fast ? "checked" : ""}></span></label>` : ""}</div>${`<div class="profile-permission ${direct ? "hidden" : ""}"><span class="field-lbl">权限模式</span>${permissionSegButtons(profile.permissionMode)}<select class="sr-select" data-zone-field="permissionMode">${permissionOptions(profile.permissionMode)}</select></div><div class="profile-guardrails ${direct ? "hidden" : ""}"><label class="toggle-switch-row"><span class="field-lbl">行为约束</span><input type="checkbox" class="ios-switch" data-guardrails-enabled ${profile.guardrails?.enabled !== false ? "checked" : ""}></label><textarea data-guardrails-text rows="4" placeholder="可留空">${esc(profile.guardrails?.text || "")}</textarea><small>该配置被派发为子会话时，注入首轮。</small></div>`}</div></details>`;
  }
  function modelProfileSection(key, provider, cfg) {
    const profiles = modelProfiles(cfg), openId = cfg.id ? "default" : profiles.at(-1).id;
    return `<section class="named-profiles"><div class="named-profiles-head"><h3>模型配置</h3><button type="button" class="cli-link" data-action="add-model-profile">+ 新建模型配置</button></div><div data-model-profiles>${profiles.map((profile) => presetFields(key, provider, cfg, profile, profile.id === openId)).join("")}</div><small class="custom-field-error" data-custom-error="model"></small></section>`;
  }
  function advancedFields(key, provider, cfg) {
    return `<div class="executor-level-settings"><label>启用 ${esc(providerInfo(provider)?.label || provider)}<button type="button" class="cli-switch ${cfg.enabled ? "on" : ""}" data-cli-action="enable" data-provider="${esc(provider)}" aria-label="启用 ${esc(provider)}" role="switch" aria-checked="${Boolean(cfg.enabled)}"></button></label><span></span><label>允许主会话编排<input type="checkbox" class="ios-switch" data-zone-field="allowMasterOrchestration" ${cfg.allowMasterOrchestration !== false ? "checked" : ""}></label></div>`;
  }
  function executorAuthFields(key, cfg) {
    const supportsOAuth = ["codex", "claude", "antigravity", "opencode"].includes(key);
    const modes = supportsOAuth ? [["oauth", "官方 OAuth 订阅"], ["native_env", "沿用环境配置"]] : [["native_env", "沿用环境配置"]];
    const selected = supportsOAuth && cfg.authMode === "oauth" ? "oauth" : "native_env";
    const guard = cfg.proxyGuard || {};
    const guardFields = key === "claude" ? `<div class="scard"><div class="scard-head"><div class="scard-title">HTTP(S) 代理门禁</div><input type="checkbox" aria-label="启用 HTTP(S) 代理门禁" class="ios-switch" data-proxy-field="enabled" ${guard.enabled ? "checked" : ""}></div>
      <div class="proxy-inline-grid">
        <label class="zone-field"><span class="field-lbl">HTTP(S) 代理地址</span><input class="mono" data-proxy-field="proxyUrl" value="${esc(guard.proxyUrl || "http://127.0.0.1:7897")}" placeholder="http://127.0.0.1:7897" /></label>
        <label class="zone-field"><span class="field-lbl">允许地区</span><input class="mono" data-proxy-field="allowedRegions" value="${esc((guard.allowedRegions || []).join(","))}" placeholder="US, JP" /></label>
        <label class="zone-field"><span class="field-lbl">禁止地区</span><input class="mono" data-proxy-field="blockedRegions" value="${esc((guard.blockedRegions || []).join(","))}" placeholder="CN, HK" /></label>
        <button type="button" class="copy-btn nowrap-btn" data-action="proxy-test">测试连通与地区</button>
      </div>
      <div class="proxy-result-line" data-proxy-result role="status"></div>
    </div>` : "";
    return `<div class="scard"><div class="scard-head"><div class="scard-title">认证方式</div></div>
      <div class="auth-mode-grid">${modes.map(([id, label]) => `<button type="button" class="auth-mode-card ${id === selected ? "selected" : ""}" aria-pressed="${id === selected}" data-action="pick-auth-mode" data-auth-mode="${id}"><strong>${label}</strong><span data-mode-status="${id}">${esc(state.cliAuth[key]?.modes?.[id]?.summary || "待检测")}</span></button>`).join("")}</div>
      <select class="sr-select" data-zone-field="authMode">${modes.map(([id,label]) => `<option value="${id}" ${id === selected ? "selected" : ""}>${label}</option>`).join("")}</select>
      ${key === "claude" ? `<label class="zone-field ${selected === "oauth" ? "hidden" : ""}" data-env-source><span class="field-lbl">环境配置来源</span><select data-zone-field="environmentSource"><option value="auto">自动检测</option><option value="cli" ${cfg.environmentSource === "cli" ? "selected" : ""}>Claude Code 当前配置</option><option value="cc-switch-desktop" ${cfg.environmentSource === "cc-switch-desktop" ? "selected" : ""}>Claude Desktop 当前网关（含 CC Switch）</option></select></label>` : ""}
    </div>${guardFields}`;
  }
  function providerApiKeyLink(cfg) {
    const url = cfg.protocol === "anthropic" && /api\.deepseek\.com/.test(cfg.baseUrl || "") ? "https://platform.deepseek.com/api_keys" : "";
    return url ? `<a class="provider-key-link" href="${url}" target="_blank" rel="noopener noreferrer">获取 API Key ↗</a>` : "";
  }
  function providerModelRow(model = {}) {
    const key = model.id || crypto.randomUUID(), efforts = [...new Set(["low", "medium", "high", "max", ...(model.efforts || [])])];
    return `<tr class="provider-model-row" data-model-key="${esc(key)}"><td><span class="model-drag-handle" draggable="true" title="拖拽排序">⠿</span></td><td><input data-model-field="label" value="${esc(model.label || model.id || "")}" placeholder="显示名"></td><td><input class="mono" data-model-field="id" value="${esc(model.id || "")}" placeholder="模型 ID"><small data-model-proof>${model.id ? "已配置" : ""}</small> <button type="button" class="cli-link" data-action="test-provider-model" aria-label="验证此模型">验证</button></td><td><input type="number" min="1" data-model-field="contextWindow" value="${esc(model.contextWindow ?? "")}" placeholder="可空"></td><td><div class="model-effort-checks">${efforts.map((value) => `<label><input type="checkbox" data-model-effort value="${value}" ${(model.efforts || []).includes(value) ? "checked" : ""}>${value}</label>`).join("")}</div></td><td><button type="button" class="icon-btn" data-action="delete-provider-model" aria-label="删除模型">⌫</button></td></tr>`;
  }
  function proxyConnectionFields(cfg) {
    const modelIds = [...new Set([...(cfg.models || []).map((m) => typeof m === "string" ? m : m.id), ...Object.values(cfg.modelMap || {})].filter(Boolean))];
    return `<section class="proxy-detail-block ${cfg.protocol === "anthropic" ? "" : "hidden"}" data-tier-map><h3>档位映射</h3><p class="proxy-field-help">可选。留空则用主模型。</p><div class="proxy-tier-grid">${["haiku", "sonnet", "opus"].map((tier) => `<label class="zone-field"><span class="field-lbl">${tier[0].toUpperCase() + tier.slice(1)}</span><select data-model-map="${tier}"><option value="">留空 · 使用主模型</option>${modelIds.map((id) => `<option value="${esc(id)}" ${cfg.modelMap?.[tier] === id ? "selected" : ""}>${esc(id)}</option>`).join("")}</select></label>`).join("")}</div></section><section class="proxy-detail-block"><h3>网络出口</h3><div class="custom-fields-grid"><label class="zone-field"><span class="field-lbl">连接方式</span><select data-network-mode>${[["system", "跟随系统代理"], ["proxy", "指定 HTTP 代理"], ["direct", "直连"]].map(([value, label]) => `<option value="${value}" ${(cfg.network?.mode || "system") === value ? "selected" : ""}>${label}</option>`).join("")}</select></label><label class="zone-field ${cfg.network?.mode === "proxy" ? "" : "hidden"}" data-network-address><span class="field-lbl">HTTP 代理地址</span><input class="mono" data-network-url value="${esc(cfg.network?.proxyUrl || "http://127.0.0.1:7897")}"></label></div><p class="proxy-field-help">跟随系统代理时，已有代理环境变量优先使用。</p></section>`;
  }
  function renderCustomProvider(cfg = {}, draft = "") {
    const key = cfg.id || draft || crypto.randomUUID(), protocol = cfg.protocol || "openai-responses", runMode = cfg.runMode || "cli";
    const drivers = compatibleDrivers(protocol), provider = drivers.includes(cfg.defaultDriver) ? cfg.defaultDriver : drivers[0] || "";
    const models = (cfg.models || []).map((m) => typeof m === "string" ? { id: m, label: m, efforts: [] } : m);
    const field = (name, label, value = "", placeholder = "") => `<label class="zone-field"><span class="field-lbl">${label}</span><input data-custom-field="${name}" value="${esc(value)}" placeholder="${esc(placeholder)}"><small class="custom-field-error" data-custom-error="${name}"></small></label>`;
    return `<div class="provider-zone-card custom-provider-card" data-zone="${esc(key)}" data-custom-id="${esc(key)}" data-draft="${!cfg.id}" data-enabled="${cfg.enabled !== false}" data-has-api-key="${Boolean(cfg.hasApiKey)}" data-driver="${esc(provider)}"><h2 class="sr-only">${esc(cfg.name || "新增代理端")}</h2><section class="proxy-detail-block"><h3>连接</h3><div class="custom-fields-grid">${field("name", "名称", cfg.name, "例如：opencodego")}<label class="zone-field"><span class="field-lbl">协议</span><select data-custom-field="protocol">${state.protocols.map((entry) => `<option value="${esc(entry.id)}" ${entry.id === protocol ? "selected" : ""}>${esc(entry.label)}</option>`).join("")}</select></label><label class="zone-field ${protocol === "anthropic" ? "" : "hidden"}" data-credential-field><span class="field-lbl">认证方式</span><select data-custom-field="credentialType"><option value="api-key" ${cfg.credentialType === "api-key" || !cfg.id ? "selected" : ""}>API Key · x-api-key</option><option value="bearer" ${cfg.credentialType === "bearer" ? "selected" : ""}>Bearer Token</option><option value="" ${cfg.id && !cfg.credentialType ? "selected" : ""}>兼容旧配置</option></select></label><label class="zone-field"><span class="field-lbl">API Key ${providerApiKeyLink(cfg)}</span><span class="key-input-row"><input type="password" data-custom-field="apiKey" autocomplete="new-password" value="" placeholder="${cfg.hasApiKey ? "已保存 · 输入新 Key 以替换" : "输入 API Key"}"><button type="button" class="icon-btn hidden" data-action="toggle-provider-key" aria-label="显示本次输入的 API Key">${newUiIcon("eye")}</button></span><small class="custom-field-error" data-custom-error="apiKey"></small></label><label class="zone-field"><span class="field-lbl">请求地址 <span class="provider-connection-status" data-custom-test-result></span></span><span class="provider-url-row"><input data-custom-field="baseUrl" value="${esc(cfg.baseUrl || "")}" placeholder="https://api.example.com/v1"><button type="button" class="cli-link" data-action="test-custom-provider">测试连接</button></span><small class="custom-field-error" data-custom-error="baseUrl"></small></label></div></section><section class="proxy-detail-block"><div class="named-profiles-head"><h3>模型列表</h3><div><button type="button" class="copy-btn" data-action="refresh-zone-models">获取模型列表</button><button type="button" class="copy-btn" data-action="add-provider-model">+ 手动添加</button></div></div><table class="provider-model-table"><colgroup><col style="width:22px"><col style="width:148px"><col style="width:158px"><col style="width:84px"><col><col style="width:30px"></colgroup><thead><tr><th></th><th>显示名</th><th>实际模型 ID</th><th>上下文窗口</th><th>可用思考等级</th><th></th></tr></thead><tbody data-provider-models>${models.map(providerModelRow).join("")}</tbody></table></section><section class="proxy-detail-block"><div class="named-profiles-head"><h3>驱动 CLI</h3><select data-custom-field="runMode" aria-label="运行方式"><option value="cli" ${runMode === "cli" ? "selected" : ""}>CLI 驱动</option><option value="direct" ${runMode === "direct" ? "selected" : ""}>直接 API</option></select></div><div class="proxy-driver-row ${runMode === "direct" ? "hidden" : ""}" data-cli-driver><span data-driver-mark>${providerMark(provider, "", false, `proxy-driver-${key}`)}</span><select data-custom-field="defaultDriver">${drivers.length ? providerOptions(drivers, provider) : `<option value="">${esc(driverUnavailable(protocol))}</option>`}</select><small data-driver-hint>${drivers.length ? `兼容 ${esc(protocolLabel(protocol))} · 支持文件、命令与工具` : esc(driverUnavailable(protocol))}</small><small class="custom-field-error" data-custom-error="defaultDriver"></small></div><label class="general-setting-row ${runMode === "direct" || !["codex", "claude"].includes(provider) ? "hidden" : ""}" data-resident-field><span><strong>常驻会话</strong><small>使用驱动 CLI 的常驻协议；关闭后每轮 exec。</small></span><input type="checkbox" data-resident-session ${cfg.residentSession !== false ? "checked" : ""}></label></section>${proxyConnectionFields({ ...cfg, protocol })}<section class="proxy-detail-block">${modelProfileSection(key, provider, { ...cfg, id: key, runMode })}</section></div>`;
  }
  function collectProviderModels(card) {
    return [...card.querySelectorAll(".provider-model-row")].map((row) => {
      const value = (name) => row.querySelector(`[data-model-field="${name}"]`).value.trim();
      return { id: value("id"), label: value("label") || value("id"), contextWindow: value("contextWindow") ? Number(value("contextWindow")) : null,
        efforts: [...row.querySelectorAll("[data-model-effort]")].filter((input) => input.checked).map((input) => input.value) };
    });
  }
  function savedCustomPayload(p) {
    p = { ...p, modelProfiles: modelProfiles(p), models: (p.models || []).map((m) => typeof m === "string" ? { id: m, label: m, contextWindow: null, efforts: [] } : m) };
    return Object.fromEntries(["id", "name", "enabled", "runMode", "protocol", "defaultDriver", "baseUrl", "credentialType", "models", "modelProfiles", "residentSession", "modelMap", "network"].filter((key) => p[key] !== undefined).map((key) => [key, p[key]]));
  }
  function collectCustomProvider(card, validate = true, forModels = false) {
    const value = (key) => card.querySelector(`[data-custom-field="${key}"]`).value.trim();
    const fields = Object.fromEntries(["name", "protocol", "baseUrl", "apiKey", "defaultDriver", "runMode"].map((key) => [key, value(key)]));
    if (fields.protocol === "anthropic") fields.credentialType = value("credentialType");
    fields.modelMap = Object.fromEntries([...card.querySelectorAll("[data-model-map]")].map((node) => [node.dataset.modelMap, node.value]));
    fields.network = { mode: card.querySelector("[data-network-mode]").value, ...(card.querySelector("[data-network-mode]").value === "proxy" ? { proxyUrl: card.querySelector("[data-network-url]").value.trim() } : {}) };
    if (validate) validateProfileAliases(card);
    const profiles = collectModelProfiles(card), standard = profiles.find((p) => p.id === "default"), models = collectProviderModels(card), errors = {};
    if (!fields.name || fields.name.length > 80) errors.name = "请填写 1–80 字符的名称";
    try { const url = new URL(fields.baseUrl); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw 0; } catch { errors.baseUrl = "请输入不含凭据的完整 HTTP(S) 地址"; }
    if ((!fields.apiKey && card.dataset.hasApiKey !== "true") || /[\x00-\x20\x7f]/.test(fields.apiKey) || fields.apiKey.length > 4096) errors.apiKey = "请填写不含空白的 API Key";
    if (models.some((m) => !/^[A-Za-z0-9._:/-]{1,160}$/.test(m.id))) errors.model = "请填写有效的模型 ID";
    if (!forModels && (fields.runMode === "direct" || fields.protocol === "openai-responses") && !standard.model) errors.model = "请填写默认模型";
    if (fields.runMode === "cli" && !compatibleDrivers(fields.protocol).includes(fields.defaultDriver)) errors.defaultDriver = "请选择已启用且协议兼容的 CLI";
    for (const key of ["name", "baseUrl", "apiKey", "model", "defaultDriver"]) {
      const node = card.querySelector(`[data-custom-error="${key}"]`); if (node) node.textContent = validate ? errors[key] || "" : "";
      card.querySelector(`[data-custom-field="${key}"]`)?.setAttribute("aria-invalid", String(validate && Boolean(errors[key])));
    }
    if (validate && Object.keys(errors).length) { card.querySelector(`[data-custom-error="${Object.keys(errors)[0]}"]`)?.scrollIntoView({ block: "nearest" }); throw new Error(Object.values(errors).join("；")); }
    return { ...fields, residentSession: card.querySelector("[data-resident-session]")?.checked !== false, id: card.dataset.customId, enabled: card.dataset.enabled !== "false", models, modelProfiles: profiles };
  }
  function updateCustomProvider(card) {
    const field = (name) => card.querySelector(`[data-custom-field="${name}"]`), direct = field("runMode").value === "direct";
    for (const node of card.querySelectorAll("[data-cli-driver], .profile-permission, .profile-guardrails")) node.classList.toggle("hidden", direct);
    card.querySelector("[data-credential-field]")?.classList.toggle("hidden", field("protocol").value !== "anthropic");
    card.querySelector("[data-tier-map]")?.classList.toggle("hidden", field("protocol").value !== "anthropic");
    card.querySelector("[data-network-address]")?.classList.toggle("hidden", card.querySelector("[data-network-mode]").value !== "proxy");
    card.querySelector("[data-resident-field]")?.classList.toggle("hidden", direct || !["claude", "codex"].includes(field("defaultDriver").value));
    card.querySelector('[data-action="toggle-provider-key"]').classList.toggle("hidden", !field("apiKey").value);
    if (!field("apiKey").value) field("apiKey").type = "password";
    card.querySelector("[data-driver-mark]").innerHTML = providerMark(field("defaultDriver").value, "", false, `proxy-driver-${card.dataset.zone}`);
    if (card.querySelector("[data-custom-test-result]").dataset.testedAt) { card.querySelector("[data-custom-test-result]").dataset.ok = "false"; card.querySelector("[data-custom-test-result]").textContent = "配置已更改，请重新测试"; }
  }
  const PROVIDER_MARKS = {
  "codex": "<svg class=\"cli-icon official-cli-icon\" aria-hidden=\"true\" height=\"1em\" style=\"flex:none;line-height:1\" viewBox=\"0 0 24 24\" width=\"1em\" xmlns=\"http://www.w3.org/2000/svg\"><title>Codex</title><path d=\"M19.503 0H4.496A4.496 4.496 0 000 4.496v15.007A4.496 4.496 0 004.496 24h15.007A4.496 4.496 0 0024 19.503V4.496A4.496 4.496 0 0019.503 0z\" fill=\"#fff\"></path><path d=\"M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z\" fill=\"url(#lobe-icons-codex-_R_0_)\"></path><defs><linearGradient gradientUnits=\"userSpaceOnUse\" id=\"lobe-icons-codex-_R_0_\" x1=\"12\" x2=\"12\" y1=\"3\" y2=\"21\"><stop stop-color=\"#B1A7FF\"></stop><stop offset=\".5\" stop-color=\"#7A9DFF\"></stop><stop offset=\"1\" stop-color=\"#3941FF\"></stop></linearGradient></defs></svg>",
  "claude": "<svg class=\"cli-icon official-cli-icon\" aria-hidden=\"true\" height=\"1em\" style=\"flex:none;line-height:1\" viewBox=\"0 0 24 24\" width=\"1em\" xmlns=\"http://www.w3.org/2000/svg\"><title>Claude</title><path d=\"M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z\" fill=\"#D97757\" fill-rule=\"nonzero\"></path></svg>",
  "antigravity": "<svg class=\"cli-icon official-cli-icon\" aria-hidden=\"true\" height=\"1em\" style=\"flex:none;line-height:1\" viewBox=\"0 0 24 24\" width=\"1em\" xmlns=\"http://www.w3.org/2000/svg\"><title>Antigravity</title><mask height=\"23\" id=\"lobe-icons-antigravity-0-_R_0_\" maskUnits=\"userSpaceOnUse\" width=\"24\" x=\"0\" y=\"1\"><path d=\"M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z\" fill=\"#fff\"></path></mask><g mask=\"url(#lobe-icons-antigravity-0-_R_0_)\"><g filter=\"url(#lobe-icons-antigravity-1-_R_0_)\"><path d=\"M-1.018-3.992c-.408 3.591 2.686 6.89 6.91 7.37 4.225.48 7.98-2.043 8.387-5.633.408-3.59-2.686-6.89-6.91-7.37-4.225-.479-7.98 2.043-8.387 5.633z\" fill=\"#FFE432\"></path></g><g filter=\"url(#lobe-icons-antigravity-2-_R_0_)\"><path d=\"M15.269 7.747c1.058 4.557 5.691 7.374 10.348 6.293 4.657-1.082 7.575-5.653 6.516-10.21-1.058-4.556-5.691-7.374-10.348-6.292-4.657 1.082-7.575 5.653-6.516 10.21z\" fill=\"#FC413D\"></path></g><g filter=\"url(#lobe-icons-antigravity-3-_R_0_)\"><path d=\"M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z\" fill=\"#00B95C\"></path></g><g filter=\"url(#lobe-icons-antigravity-4-_R_0_)\"><path d=\"M-12.443 10.804c1.338 4.703 7.36 7.11 13.453 5.378 6.092-1.733 9.947-6.95 8.61-11.652C8.282-.173 2.26-2.58-3.833-.848-9.925.884-13.78 6.1-12.443 10.804z\" fill=\"#00B95C\"></path></g><g filter=\"url(#lobe-icons-antigravity-5-_R_0_)\"><path d=\"M-7.608 14.703c3.352 3.424 9.126 3.208 12.896-.483 3.77-3.69 4.108-9.459.756-12.883C2.69-2.087-3.083-1.871-6.853 1.82c-3.77 3.69-4.108 9.458-.755 12.883z\" fill=\"#00B95C\"></path></g><g filter=\"url(#lobe-icons-antigravity-6-_R_0_)\"><path d=\"M9.932 27.617c1.04 4.482 5.384 7.303 9.7 6.3 4.316-1.002 6.971-5.448 5.93-9.93-1.04-4.483-5.384-7.304-9.7-6.301-4.316 1.002-6.971 5.448-5.93 9.93z\" fill=\"#3186FF\"></path></g><g filter=\"url(#lobe-icons-antigravity-7-_R_0_)\"><path d=\"M2.572-8.185C.392-3.329 2.778 2.472 7.9 4.771c5.122 2.3 11.042.227 13.222-4.63 2.18-4.855-.205-10.656-5.327-12.955-5.122-2.3-11.042-.227-13.222 4.63z\" fill=\"#FBBC04\"></path></g><g filter=\"url(#lobe-icons-antigravity-8-_R_0_)\"><path d=\"M-3.267 38.686c-5.277-2.072 3.742-19.117 5.984-24.83 2.243-5.712 8.34-8.664 13.616-6.592 5.278 2.071 11.533 13.482 9.29 19.195-2.242 5.713-23.613 14.298-28.89 12.227z\" fill=\"#3186FF\"></path></g><g filter=\"url(#lobe-icons-antigravity-9-_R_0_)\"><path d=\"M28.71 17.471c-1.413 1.649-5.1.808-8.236-1.878-3.135-2.687-4.531-6.201-3.118-7.85 1.412-1.649 5.1-.808 8.235 1.878s4.532 6.2 3.119 7.85z\" fill=\"#749BFF\"></path></g><g filter=\"url(#lobe-icons-antigravity-10-_R_0_)\"><path d=\"M18.163 9.077c5.81 3.93 12.502 4.19 14.946.577 2.443-3.612-.287-9.727-6.098-13.658-5.81-3.931-12.502-4.19-14.946-.577-2.443 3.612.287 9.727 6.098 13.658z\" fill=\"#FC413D\"></path></g><g filter=\"url(#lobe-icons-antigravity-11-_R_0_)\"><path d=\"M-.915 2.684c-1.44 3.473-.97 6.967 1.05 7.804 2.02.837 4.824-1.3 6.264-4.772 1.44-3.473.97-6.967-1.05-7.804-2.02-.837-4.824 1.3-6.264 4.772z\" fill=\"#FFEE48\"></path></g></g><defs><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"17.587\" id=\"lobe-icons-antigravity-1-_R_0_\" width=\"19.838\" x=\"-3.288\" y=\"-11.917\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"1.117\"></feGaussianBlur></filter><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"38.565\" id=\"lobe-icons-antigravity-2-_R_0_\" width=\"38.9\" x=\"4.251\" y=\"-13.493\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"5.4\"></feGaussianBlur></filter><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"36.517\" id=\"lobe-icons-antigravity-3-_R_0_\" width=\"40.955\" x=\"-21.889\" y=\"-10.592\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"4.591\"></feGaussianBlur></filter><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"36.517\" id=\"lobe-icons-antigravity-4-_R_0_\" width=\"40.955\" x=\"-21.889\" y=\"-10.592\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"4.591\"></feGaussianBlur></filter><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"36.595\" id=\"lobe-icons-antigravity-5-_R_0_\" width=\"36.632\" x=\"-19.099\" y=\"-10.278\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"4.591\"></feGaussianBlur></filter><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"34.087\" id=\"lobe-icons-antigravity-6-_R_0_\" width=\"33.533\" x=\".981\" y=\"8.758\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"4.363\"></feGaussianBlur></filter><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"35.276\" id=\"lobe-icons-antigravity-7-_R_0_\" width=\"35.978\" x=\"-6.143\" y=\"-21.659\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"3.954\"></feGaussianBlur></filter><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"46.523\" id=\"lobe-icons-antigravity-8-_R_0_\" width=\"45.114\" x=\"-11.96\" y=\"-.46\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"3.531\"></feGaussianBlur></filter><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"24.054\" id=\"lobe-icons-antigravity-9-_R_0_\" width=\"25.094\" x=\"10.485\" y=\".58\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"3.159\"></feGaussianBlur></filter><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"30.007\" id=\"lobe-icons-antigravity-10-_R_0_\" width=\"33.508\" x=\"5.833\" y=\"-12.467\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"2.669\"></feGaussianBlur></filter><filter color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\" height=\"26.151\" id=\"lobe-icons-antigravity-11-_R_0_\" width=\"22.194\" x=\"-8.355\" y=\"-8.876\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"></feFlood><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"></feBlend><feGaussianBlur result=\"effect1_foregroundBlur_977_115\" stdDeviation=\"3.303\"></feGaussianBlur></filter></defs></svg>",
  "opencode": "<svg class=\"cli-icon official-cli-icon\" aria-hidden=\"true\" fill=\"currentColor\" fill-rule=\"evenodd\" height=\"1em\" style=\"flex:none;line-height:1\" viewBox=\"0 0 24 24\" width=\"1em\" xmlns=\"http://www.w3.org/2000/svg\"><title>opencode</title><path d=\"M16 6H8v12h8V6zm4 16H4V2h16v20z\"></path></svg>",
  "pi": "<svg class=\"cli-icon official-cli-icon\" aria-hidden=\"true\" fill=\"currentColor\" fill-rule=\"evenodd\" height=\"1em\" style=\"flex:none;line-height:1\" viewBox=\"0 0 24 24\" width=\"1em\" xmlns=\"http://www.w3.org/2000/svg\"><title>Pi</title><path clip-rule=\"evenodd\" d=\"M1 1h16.5v11H12v5.5H6.5V23H1V1zm5.5 5.5V12H12V6.5H6.5z\"></path><path d=\"M17.5 12H23v11h-5.5V12z\"></path></svg>",
  "dsh": "<svg class=\"cli-icon official-cli-icon\" aria-hidden=\"true\" height=\"1em\" style=\"flex:none;line-height:1\" viewBox=\"0 0 24 24\" width=\"1em\" xmlns=\"http://www.w3.org/2000/svg\"><title>DeepSeek</title><path d=\"M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z\" fill=\"#4D6BFE\"></path></svg>"
};
  function providerMark(id, size = "", proxy = false, scope = id) {
    const globe = '<svg class="provider-globe" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c3 3 3 9 0 12-3-3-3-9 0-12Z"/></svg>';
    let svg = (PROVIDER_MARKS[id] || globe).replace(/<title>[^<]*<\/title>/g, "");
    const prefix = `mark-${String(scope).replace(/[^a-zA-Z0-9_-]/g, (c) => `_${c.codePointAt(0).toString(16)}`)}`;
    // Hidden copies must not capture another mark's gradient, mask or filter references.
    for (const [, ref] of [...svg.matchAll(/\bid="([^"]+)"/g)]) svg = svg.replaceAll(ref, `${prefix}-${ref}`);
    return `<span class="provider-mark ${esc(size)} provider-mark-${esc(id)}" aria-hidden="true">${svg}${proxy ? `<span class="provider-globe-badge">${globe}</span>` : ""}</span>`;
  }
  function cliMarkIcon(id) { return providerMark(id, "", false, "install-dialog"); }
  const cliButton = (label, action, provider = "", extra = "", style = "quiet") => `<button type="button" class="cli-link ${style}" data-cli-action="${action}" data-provider="${esc(provider)}" ${extra}>${label}</button>`;
  const cliCopy = (label, command) => `<button type="button" class="cli-link quiet" data-action="copy" data-text="${esc(command)}">${label}</button>`;
  const cliNotice = (title, detail = "", tone = "") => `<div class="cli-notice ${tone}" role="status"><div><strong>${esc(title)}</strong>${detail ? `<p>${esc(detail)}</p>` : ""}</div></div>`;
  const cliDependencyUnmet = (auth) => auth?.status === "version-unmet" && auth.requirements?.some((item) => item.ok === false && item.label.startsWith("Node"));
  function cliAuthLine(provider) {
    const info = providerInfo(provider), command = provider === "dsh" ? info.install.authCommand : state.cliAuth[provider]?.loginCommand || info.install.authCommand;
    return `<div class="cli-auth-line"><code>${esc(command)}</code>${cliCopy("复制命令", command)}${info.loginCommand ? cliButton(isDesktop ? "在终端登录" : "复制授权命令", "login", provider) : ""}${cliButton("已登录，重新检测", "detect", provider, "", "")}</div><p class="cli-activation">${esc(info.install.authText)}</p>`;
  }
  function renderCliPanel(provider) {
    const panel = state.cliPanel, info = providerInfo(provider), auth = state.cliAuth[provider];
    if (!panel || panel.provider !== provider || !info) return "";
    const task = state.cliTasks.filter((item) => item.provider === provider).at(-1);
    const head = (title, subtitle) => `<header class="cli-dialog-head"><div class="cli-identity"><span class="cli-mark cli-${provider}">${cliMarkIcon(provider)}</span><div><h2 id="cli-install-title">${esc(title)}</h2><p>${esc(subtitle)}</p></div></div>${cliButton("✕", "close-install", provider, 'aria-label="关闭安装窗口"')}</header>`;
    if (task && panel.mode === "task") {
      const action = task.action === "update" ? "更新" : "安装", active = !task.completedAtMs;
      const title = ({ running: `正在${action} ${info.label}`, checking: "正在重新检测", succeeded: `${action}完成`, failed: `${action}失败`, cancelled: "任务已取消", "timed-out": "任务已超时" })[task.state];
      const elapsed = formatDuration((task.completedAtMs || Date.now()) - task.startedAtMs);
      const done = task.state === "succeeded", checking = task.state === "checking";
      return `${head(title, `${info.label} · ${task.sourceLabel || task.label || task.source} · ${elapsed}`)}<div class="cli-dialog-body">
        <div class="cli-steps"><span class="cli-step done">① 环境检查</span><span class="cli-step ${done || checking ? "done" : active ? "active" : ""}">② 自动执行</span><span class="cli-step ${checking ? "active" : done ? "done" : ""}">③ 重新检测</span></div>
        ${done ? `<div class="cli-result-mark good">✓</div>${cliNotice(`${info.label} ${task.auth?.version ? "v" + task.auth.version : ""} 已通过检测`, task.authNotice || "版本与安装状态已刷新，启用状态按原设置保留。", "good")}` : task.error ? cliNotice(task.error, task.exitCode !== null ? `退出码 ${task.exitCode}；可复制同一来源命令自行执行，或重新确认。` : "可复制同一来源命令自行执行。", "error") : cliNotice(checking ? "命令已结束，正在重新检测" : "自动执行中", "日志实时更新，敏感字段已脱敏；收起窗口后任务继续。")}
        <div class="cli-readonly-command"><span>已登记命令</span><code data-cli-command>${esc(task.command)}</code></div>
        <div class="cli-terminal"><div class="cli-terminal-bar"><span>实时日志 · ${esc(info.label)}</span><span>${esc(elapsed)} · ${esc(task.state)}</span></div><pre data-cli-log="${esc(task.id)}">${esc(task.log || "等待命令输出…")}</pre></div>
        ${task.auth?.status === "unauthenticated" ? cliAuthLine(provider) : ""}</div><footer class="cli-dialog-footer"><span>${active ? "取消会停止进程；已写入的文件可能保留。" : "完成后已重新检测本机状态。"}</span><div class="cli-flex">${active ? `${cliButton("收起", "close-install", provider)}${task.state === "running" ? cliButton(`取消${action}`, "cancel-task", provider, `data-task-id="${esc(task.id)}"`, "cli-danger") : ""}` : `${cliCopy("复制手动命令", task.command)}${!done ? cliButton("重新确认", task.action, provider, `data-method-id="${esc(task.methodId)}"`) : ""}${cliButton("完成", "close-install", provider, "", "cli-primary")}`}</div></footer>`;
    }
    if (["install", "update"].includes(panel.mode)) {
      const update = panel.mode === "update", action = update ? "更新" : "安装", plan = panel.plan;
      const methods = info.install.commands.filter((entry) => !update || entry.source === auth?.installSource);
      const method = methods.find((entry) => entry.id === panel.methodId) || methods[0];
      const command = plan?.command || (update ? method?.updateCommand : method?.command) || "";
      const target = update && plan?.targetVersion ? `到 v${plan.targetVersion}` : "";
      return `${head(`${action}${target} · ${info.label}`, "核对安装来源与执行内容，继续后自动执行登记命令。")}
        <div class="cli-dialog-body">${!update && methods.length > 1 ? `<label class="cli-method-select">安装方式<select id="cli-install-method" aria-label="选择已登记安装方式">${methods.map((entry, index) => `<option value="${entry.id}" ${entry.id === method?.id ? "selected" : ""}>${esc(entry.label)}${index === 0 ? " · 推荐" : ""}</option>`).join("")}</select></label>` : ""}
        <div class="cli-source-line"><b>${esc(plan?.sourceLabel || method?.label || "安装来源未识别")}</b><span>${update ? "检测到的安装来源" : "已登记安装方式"}</span></div>
        ${panel.loading ? cliNotice("正在检查环境…", "只检查前置环境；尚未启动安装进程。") : ""}${panel.error ? cliNotice(panel.error, "可取消或复制登记命令自行处理。", "error") : ""}
        <div class="cli-readonly-command"><span>将执行的命令 · 只读</span><code data-cli-command>${esc(command || "请先重新检测安装来源")}</code></div>
        <dl class="cli-plan-facts"><div><dt>写入位置</dt><dd>${esc(plan?.writeLocation || "等待环境检查")}</dd></div><div><dt>网络</dt><dd>${plan?.network === false ? "无需网络" : "需要网络连接"}</dd></div><div><dt>预计耗时</dt><dd>${esc(plan?.estimatedDuration || "以实际执行为准")}</dd></div><div><dt>前置环境</dt><dd>${esc(plan ? [...(plan.prerequisites?.tools || []), plan.prerequisites?.nodeVersion ? "Node " + plan.prerequisites.nodeVersion : ""].filter(Boolean).join(" · ") || "已检查" : "检查中")}</dd></div></dl>
        ${(plan?.scriptRisk ?? method?.scriptRisk) ? '<div class="cli-risk"><b>将下载并执行官方远程脚本</b><p>官方脚本会写入本机文件；可复制命令自行安装，或取消。</p></div>' : ""}
        <p class="cli-confirm-note">完成后自动重新检测。实际版本以检测结果为准，原启用状态保留。</p></div>
        <footer class="cli-dialog-footer"><div class="cli-flex">${cliButton("取消", "close-install", provider)}${cliButton(`复制命令自行${action}`, "copy-manual", provider, `data-command="${esc(command)}" ${command ? "" : "disabled"}`)}</div>${cliButton(panel.starting ? "正在启动…" : `继续${action}`, "start-task", provider, !plan || panel.loading || panel.starting ? "disabled" : "", "cli-primary")}</footer>`;
    }
    if (panel.mode === "dependency") return `${head(info.label, "Node 版本要求")}<div class="cli-dialog-body">${cliNotice("Node 版本过低", auth?.summary || "请升级此 CLI 使用的 Node 后重新检测。", "warn")}<ul class="install-requirements">${(auth?.requirements || []).map((item) => `<li>${esc(item.label)}</li>`).join("")}${info.install.requirements.map((text) => `<li>${esc(text)}</li>`).join("")}</ul></div><footer class="cli-dialog-footer">${cliButton("关闭", "close-install", provider)}</footer>`;
    return `${head(info.label, "执行端状态")}<div class="cli-dialog-body">${cliNotice(panel.error || auth?.summary || "请查看详细配置", auth?.detail || "")}${auth?.status === "unauthenticated" ? cliAuthLine(provider) : ""}</div><footer class="cli-dialog-footer">${cliButton("关闭", "close-install", provider)}</footer>`;
  }
  function renderCliDialog() {
    const dialog = $("cli-install-dialog"), panel = state.cliPanel;
    const scroller = $("detail-settings").querySelector(".settings-scroll");
    if (!state.cliDialogOpen || !panel) {
      if (dialog.open) { dialog.close(); dialog._returnFocus?.focus({ preventScroll: true }); scroller.scrollTop = dialog._backgroundTop; }
      return;
    }
    const backgroundTop = scroller.scrollTop;
    if (!dialog.open) { dialog._returnFocus = document.activeElement; dialog._backgroundTop = backgroundTop; }
    const focused = dialog.contains(document.activeElement) ? document.activeElement : null;
    const focusAction = focused?.dataset.cliAction, focusId = focused?.id;
    const log = dialog.querySelector("[data-cli-log]"), position = log ? { top: log.scrollTop, end: log.scrollHeight - log.scrollTop - log.clientHeight < 30 } : null;
    dialog.classList.toggle("is-progress", panel.mode === "task");
    const html = renderCliPanel(panel.provider);
    if (dialog.dataset.sig !== html) { syncMarkup(dialog, html); dialog.dataset.sig = html; }
    if (!dialog.open) dialog.showModal();
    const nextFocus = focusId ? dialog.querySelector(`#${CSS.escape(focusId)}`) : focusAction ? dialog.querySelector(`[data-cli-action="${CSS.escape(focusAction)}"]`) : null;
    nextFocus?.focus({ preventScroll: true });
    scroller.scrollTop = backgroundTop;
    const nextLog = dialog.querySelector("[data-cli-log]");
    if (nextLog) nextLog.scrollTop = !position || position.end ? nextLog.scrollHeight : position.top;
  }
  function compareCliVersions(a, b) {
    const parts = (value) => String(value).split(/[.-]/).slice(0, 3).map(Number), x = parts(a), y = parts(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (a.includes("-") ? b.includes("-") ? 0 : -1 : b.includes("-") ? 1 : 0);
  }
  function configuredAuthLabel(auth, fallback) {
    if (auth?.method === "relay") return "已配置中转";
    if (["pi", "dsh"].includes(auth?.provider) && auth.authMode === "native_env") return "已配置";
    return ["api_key", "native_env"].includes(auth?.method) ? "已配置认证" : fallback;
  }
  function renderCliOverview() {
    const table = $("settings-cli-table"), ids = settingsProviderIds();
    if (!table) return;
    $("cli-enabled-summary").textContent = `已启用 ${providerIds().length} / ${ids.length}`;
    $("cli-first-run").classList.toggle("hidden", providerIds().length > 0); renderSettingsNav();
    const detection = state.cliDetectAll;
    const detectButton = $("btn-cli-detect-all");
    if (detectButton) detectButton.innerHTML = detection ? `<i class="cli-spinner"></i>检测中 ${detection.ids.filter((id) => !state.cliChecking.has(id) && !state.cliLatestChecking.has(id)).length}/${detection.ids.length}` : "检测全部";
    const rows = ids.map((id) => {
      const info = providerInfo(id), auth = state.cliAuth[id], enabled = state.settings.providers[id]?.enabled;
      const task = state.cliTasks.filter((item) => item.provider === id && !item.completedAtMs).at(-1), checking = state.cliChecking.has(id), busy = checking || Boolean(task);
      const status = checking ? "checking" : task ? task.action === "update" ? "updating" : "installing" : auth?.status || "unknown";
      const dependency = cliDependencyUnmet(auth);
      const label = task?.state === "checking" || task?.phase === "checking" ? "重新检测中…" : ({ checking: "检测中…", updating: "更新中…", installing: "安装中…", ok: configuredAuthLabel(auth, "已授权"), unauthenticated: auth?.authMode === "native_env" ? "未检测到认证配置" : "未登录", missing: "未安装", "version-unmet": dependency ? "Node 版本过低" : "CLI 版本过低", warn: "暂未确认", unknown: "尚未检测" })[status];
      const tone = status === "ok" ? "good" : busy ? "busy" : ["unauthenticated", "warn", "version-unmet"].includes(status) ? "warn" : "";
      const latest = state.cliLatest[id], matchingSource = !latest?.source || latest.source === auth?.installSource;
      const newer = matchingSource && latest?.version && auth?.version && compareCliVersions(latest.version, auth.version) > 0;
      const canUpdate = newer || matchingSource && !latest?.version && latest?.canUpdate;
      const action = busy ? task ? cliButton("查看进度", "task", id, "", "cli-main-action") : "" : status === "missing" ? cliButton("安装", "install", id, "", "cli-main-action install") : status === "version-unmet" ? cliButton(dependency ? "查看要求" : "更新", dependency ? "dependency" : "update", id, "", "cli-main-action") : ["ok", "unauthenticated"].includes(status) && canUpdate ? cliButton("更新", "update", id, "", "cli-main-action") : "";
      const caption = ({ codex: "OpenAI · codex", claude: "Anthropic · claude", antigravity: "Google · agy", opencode: "opencode · V1 系列", pi: "pi coding agent", dsh: "DeepSeek Harness" })[id] || info.label;
      let version = auth?.version ? `v${esc(auth.version)}` : "—";
      if (dependency) version = auth?.nodeVersion ? `Node v${esc(auth.nodeVersion)}` : "未检测到 Node";
      if (checking && !auth?.version) version = "正在检查安装与登录状态";
      else if (state.cliLatestChecking.has(id)) version += " · 查询最新版…";
      else if (auth?.status === "missing") version = latest?.version ? `可安装 v${esc(latest.version)}` : "未安装";
      else if (newer) version += ` → v${esc(latest.version)}`;
      else if (canUpdate) version += " · 可更新";
      else if (latest?.version) version += auth?.version && matchingSource ? " · 已是最新" : ` · 最新 v${esc(latest.version)}`;
      else version += " · 最新版未确认";
      return `<section class="cli-provider" data-provider-key="cli-${esc(id)}"><div class="cli-row" data-cli-action="detail" data-provider="${esc(id)}"><span class="cli-row-mark">${providerMark(id, "", false, `settings-cli-${id}`)}</span><div class="cli-identity"><strong class="cli-name">${esc(info.label)}</strong><span class="cli-caption">${esc(caption)}</span></div><div class="cli-status"><span class="cli-state ${tone}"><i class="${busy ? "cli-spinner" : "cli-dot"}"></i>${label}</span><span class="cli-version">${version}</span></div><div class="cli-actions">${action}<details class="cli-more" data-provider="${esc(id)}"><summary aria-label="${esc(info.label)} 更多操作">⋯</summary><div>${cliButton("详细配置", "detail", id)}${cliButton("重新检测", "detect", id, checking ? "disabled" : "")}<a href="${esc(info.install.docsUrl)}" target="_blank" rel="noopener noreferrer">查看文档 ↗</a></div></details></div><button type="button" class="cli-switch ${enabled ? "on" : ""}" role="switch" aria-label="${enabled ? "关闭" : "启用"} ${esc(info.label)}" aria-checked="${Boolean(enabled)}" data-cli-action="enable" data-provider="${esc(id)}" ${task ? "disabled" : ""}></button></div></section>`;
    }).join("");
    syncMarkup(table, rows);
    const cards = [...$("settings-custom-providers-body").querySelectorAll(".custom-provider-card")];
    syncMarkup($("settings-custom-list"), cards.length ? cards.map((card) => {
      const value = (name) => card.querySelector(`[data-custom-field="${name}"]`)?.value || "", id = card.dataset.zone, driver = value("defaultDriver"), name = value("name") || "新增代理端";
      const enabled = card.dataset.enabled !== "false", result = card.querySelector("[data-custom-test-result]"), tested = result?.dataset.ok === "true";
      return `<div class="cli-custom-card cli-row" data-provider-key="proxy-${esc(id)}" data-cli-action="detail" data-provider="${esc(id)}"><span class="cli-row-mark">${providerMark(driver, "", value("runMode") !== "direct", `settings-proxy-${id}`)}</span><div class="cli-identity"><strong class="cli-name">${esc(name)}</strong><span class="cli-caption">${esc(value("baseUrl"))}</span></div><div class="cli-status"><span class="cli-state ${tested ? "good" : ""}"><i class="cli-dot"></i>${tested ? "连接正常" : card.dataset.draft === "true" ? "未保存" : "尚未测试连接"}</span><span class="cli-version">${collectProviderModels(card).length} 个模型 · ${value("runMode") === "direct" ? "直接 API" : esc(providerInfo(driver)?.label || driver) + " 驱动"}</span></div><div class="cli-actions"><details class="cli-more" data-provider="${esc(id)}"><summary aria-label="代理端更多操作">⋯</summary><div>${cliButton("详细配置", "detail", id)}</div></details></div><button type="button" class="cli-switch ${enabled ? "on" : ""}" role="switch" aria-label="启用 ${esc(name)}" aria-checked="${enabled}" data-cli-action="toggle-proxy" data-provider="${esc(id)}"></button></div>`;
    }).join("") : '<div class="cli-custom-empty">还没有服务商代理端</div>');
    for (const card of $("settings-providers-body").querySelectorAll(".executor-detail-card")) {
      const button = card.querySelector('[data-cli-action="enable"]'), enabled = state.settings.providers[card.dataset.zone]?.enabled;
      button.classList.toggle("on", enabled); button.setAttribute("aria-checked", String(Boolean(enabled)));
    }
    renderCliDialog();
  }
  async function cliRequest(path, body) {
    const response = await apiPost(path, body), data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "操作失败");
    return data;
  }
  async function refreshEnabledProviders(settings) {
    if (settings) state.settings = settings;
    else { const data = await (await fetch("/api/settings")).json(); state.settings = data.settings; }
    await loadProviderRegistry(true);
    for (const card of $("settings-custom-providers-body").querySelectorAll(".custom-provider-card")) {
      const protocol = card.querySelector('[data-custom-field="protocol"]').value, drivers = compatibleDrivers(protocol), select = card.querySelector('[data-custom-field="defaultDriver"]'), previous = select.value;
      select.innerHTML = drivers.length ? providerOptions(drivers, previous) : `<option value="">${esc(driverUnavailable())}</option>`;
      select.value = drivers.includes(previous) ? previous : drivers[0] || ""; select.disabled = !drivers.length; card.dataset.driver = select.value;
      card.querySelector("[data-driver-hint]").textContent = drivers.length ? "" : driverUnavailable();
    }
    populateProviderChoices(); syncNewSessionAvailability(); renderCliOverview();
  }
  async function prepareCliMethods(panel) {
    const info = providerInfo(panel.provider), update = panel.mode === "update", source = state.cliAuth[panel.provider]?.installSource;
    panel.methodId ||= (update ? info.install.commands.find((entry) => entry.source === source) : info.install.commands[0])?.id;
    panel.loading = true; panel.plan = null; panel.error = "";
    renderCliOverview();
    try {
      const data = await cliRequest("/api/providers/install-plan", { provider: panel.provider, ...(panel.methodId ? { methodId: panel.methodId } : {}), action: panel.mode });
      if (state.cliPanel !== panel) return;
      panel.plan = data.plan; panel.methodId = data.plan.methodId;
    } catch (error) { if (state.cliPanel === panel) panel.error = error.message; }
    finally { panel.loading = false; if (state.cliPanel === panel) renderCliOverview(); }
  }
  let cliTaskTimer = null;
  async function loadProviderTasks() {
    clearTimeout(cliTaskTimer);
    try {
      const data = await (await fetch("/api/providers/tasks")).json();
      if (!data.ok) return;
      const completed = data.tasks.some((task) => task.completedAtMs && !state.cliTasks.some((old) => old.id === task.id && old.completedAtMs));
      state.cliTasks = data.tasks;
      if (completed) { await refreshEnabledProviders(); await loadCliAuth({ force: true, all: true }); }
      renderCliOverview();
    } catch {}
    if (state.canvas === "settings" && state.cliTasks.some((task) => !task.completedAtMs)) cliTaskTimer = setTimeout(loadProviderTasks, 1000);
  }
  async function loadLatestCliVersions(ids = settingsProviderIds()) {
    ids.forEach((id) => state.cliLatestChecking.add(id)); renderCliOverview();
    await Promise.all(ids.map(async (provider) => {
      try { const data = await (await fetch(`/api/providers/latest?provider=${provider}`)).json(); if (data.ok) state.cliLatest[provider] = data.latest; }
      catch {} finally { state.cliLatestChecking.delete(provider); renderCliOverview(); }
    }));
  }
  async function startCliDetection({ force = false, provider = "" } = {}) {
    const ids = provider ? [provider] : settingsProviderIds();
    if (!provider) state.cliDetectAll = { ids };
    ids.forEach((id) => { state.cliChecking.add(id); state.cliLatestChecking.add(id); }); renderCliOverview();
    await Promise.all([loadCliAuth({ provider, all: !provider, force }), loadLatestCliVersions(ids)]);
    if (!provider) state.cliDetectAll = null;
    renderCliOverview();
  }
  $("detail-settings").addEventListener("click", async (event) => {
    let button = event.target.closest("[data-cli-action]");
    if (button?.classList.contains("cli-row") && event.target.closest("button,a,details,summary,input,select")) return;
    if (!button && !event.target.closest("button,a,details,summary,input,select")) button = event.target.closest(".cli-provider,.cli-custom-card")?.querySelector('[data-cli-action="detail"]');
    if (!button || button.disabled) return;
    const menu = button.closest(".cli-more");
    if (menu) menu.open = false;
    const { cliAction: action, provider } = button.dataset;
    if (action === "close-detail") { state.settingsDetail = ""; applySettingsTab("providers"); renderCliOverview(); return; }
    if (action === "toggle-proxy") { try { await toggleProxyProvider(provider, button); } catch (error) { desktopFeedback(error.message); } return; }
    if (action === "remove-proxy") { try { await removeProxyProvider(provider); } catch (error) { desktopFeedback(error.message); } return; }
    if (action === "detail") {
      if (settingsProviderIds().includes(provider)) void loadModelCatalog({ provider }).catch(() => {});
      applySettingsTab(provider); renderCliOverview(); $("cli-detail-close").focus({ preventScroll: true }); return; }
    if (action === "login") { await launchCliAuthFlow(provider); return; }
    if (action === "close-install") { state.cliDialogOpen = false; renderCliDialog(); return; }
    if (action === "copy-manual") {
      try { await navigator.clipboard.writeText(button.dataset.command); state.cliDialogOpen = false; renderCliDialog(); }
      catch (error) { desktopFeedback(error.message); }
      return;
    }
    try {
      if (action === "detect" || action === "detect-all") {
        await startCliDetection({ provider: action === "detect" ? provider : "", force: true }); return;
      }
      if (action === "enable") {
        const enabled = !state.settings.providers[provider].enabled;
        if (state.cliChecking.has(provider) && state.cliPanel?.mode === "checking") return;
        state.cliAuthEpoch[provider] = (state.cliAuthEpoch[provider] || 0) + 1;
        if (enabled) {
          state.cliChecking.add(provider); state.cliPanel = { provider, mode: "checking", enableAfter: true }; renderCliOverview();
        } else button.disabled = true;
        try {
          const response = await apiPost("/api/providers/enable", { provider, enabled }), data = await response.json();
          if (data.auth) state.cliAuth[provider] = data.auth;
          if (data.settings) await refreshEnabledProviders(data.settings);
          if (!enabled) { if (!data.ok) throw new Error(data.error || "关闭失败"); return; }
          const mode = data.status === "missing" ? "install" : data.status === "version-unmet" ? cliDependencyUnmet(data.auth) ? "dependency" : "update" : "notice";
          state.cliPanel = data.ok ? null : { provider, mode, enableAfter: true, error: data.error || "" };
          state.cliDialogOpen = !data.ok;
          if (!data.settings && !data.ok) throw new Error(data.error || "启用失败");
          if (state.cliPanel && ["install", "update"].includes(mode)) void prepareCliMethods(state.cliPanel);
        } finally { state.cliChecking.delete(provider); button.disabled = false; renderCliOverview(); }
        return;
      }
      if (["install", "update", "dependency", "auth", "task"].includes(action)) {
        state.cliPanel = { provider, mode: action, methodId: button.dataset.methodId, enableAfter: state.cliPanel?.provider === provider && state.cliPanel.enableAfter };
        state.cliDialogOpen = true;
        renderCliOverview(); if (["install", "update"].includes(action)) await prepareCliMethods(state.cliPanel); return;
      }
      if (action === "start-task") {
        const panel = state.cliPanel, plan = panel.plan;
        if (!plan) return;
        panel.starting = true; renderCliDialog();
        const data = await cliRequest("/api/providers/install", { provider, methodId: plan.methodId, action: plan.action, enableAfter: panel.enableAfter === true });
        state.cliTasks.push(data.task); state.cliPanel = { provider, mode: "task", enableAfter: panel.enableAfter }; renderCliOverview(); void loadProviderTasks(); return;
      }
      if (action === "cancel-task") { await cliRequest("/api/providers/install-cancel", { id: button.dataset.taskId }); await loadProviderTasks(); }
    } catch (error) { if (state.cliDialogOpen && state.cliPanel) { state.cliPanel.error = error.message; state.cliPanel.starting = false; } else desktopFeedback(error.message); renderCliOverview(); }
  });
  $("cli-install-dialog").addEventListener("cancel", (event) => { event.preventDefault(); state.cliDialogOpen = false; renderCliDialog(); });
  $("cli-install-dialog").addEventListener("change", async (event) => {
    if (event.target.id !== "cli-install-method") return;
    const panel = { ...state.cliPanel, methodId: event.target.value };
    state.cliPanel = panel; await prepareCliMethods(panel);
  });
  function renderSettingsNav() {
    $("settings-enabled-count").textContent = `${providerIds().length}/${settingsProviderIds().length}`;
    for (const btn of document.querySelectorAll('.settings-nav .snav-item[data-settings-tab]')) btn.classList.toggle("active", btn.dataset.settingsTab === state.settingsTab);
  }
  function applySettingsTab(tab = state.settingsTab) {
    const detail = settingsProviderIds().includes(tab) || [...$("settings-custom-providers-body").querySelectorAll(".custom-provider-card")].some((card) => card.dataset.zone === tab);
    if (detail) { state.settingsDetail = tab; tab = "providers"; }
    else if (tab !== "providers") state.settingsDetail = "";
    if (!["providers", "general", "integrations", "phone", "system"].includes(tab)) tab = "providers";
    const changed = state.settingsTab !== tab;
    state.settingsTab = tab;
    for (const pane of ["general", "providers", "integrations", "phone", "system"]) $("settings-pane-" + pane).classList.toggle("hidden", tab !== pane);
    if (tab === "phone" && changed) void phoneSettings?.refresh();
    $("btn-save-general").classList.toggle("hidden", tab !== "general");
    if (tab === "general") void standaloneFiles?.detect();
    for (const card of document.querySelectorAll(".provider-zone-card[data-zone]")) card.classList.toggle("is-active-panel", card.dataset.zone === state.settingsDetail);
    if (state.settingsDetail && !settingsProviderIds().includes(state.settingsDetail) && ![...$("settings-custom-providers-body").querySelectorAll(".custom-provider-card")].some((card) => card.dataset.zone === state.settingsDetail)) state.settingsDetail = "";
    const open = tab === "providers" && Boolean(state.settingsDetail);
    $("cli-detail-drawer").classList.toggle("hidden", !open);
    $("cli-detail-drawer").classList.toggle("is-custom-provider", open && !settingsProviderIds().includes(state.settingsDetail));
    $("cli-drawer-shade").classList.toggle("hidden", !open);
    if (open) {
      const key = state.settingsDetail, info = providerInfo(key), card = [...document.querySelectorAll(".provider-zone-card[data-zone]")].find((item) => item.dataset.zone === key);
      $("cli-install-record").classList.toggle("hidden", !state.cliTasks.some((task) => task.provider === key));
      $("cli-install-record").dataset.provider = key;
      $("cli-detail-title").textContent = info?.label || card?.querySelector("h2")?.textContent || "服务商代理端";
      $("cli-detail-mark").className = `cli-mark cli-${info ? key : "custom-mark"}`;
      $("cli-detail-mark").innerHTML = providerMark(info ? key : card?.dataset.driver, "", !info, "settings-detail");
      $("cli-proxy-actions").classList.toggle("hidden", Boolean(info));
      for (const id of ["cli-proxy-enabled", "cli-proxy-remove"]) $(id).dataset.provider = key;
      $("cli-proxy-enabled").classList.toggle("on", card?.dataset.enabled !== "false");
      $("cli-proxy-enabled").setAttribute("aria-checked", String(card?.dataset.enabled !== "false"));
      $("cli-proxy-enabled").setAttribute("aria-label", `启用 ${card?.querySelector('[data-custom-field="name"]')?.value || "代理端"}`);
      $("cli-detail-subtitle").textContent = info ? `${state.cliAuth[key]?.version ? "v" + state.cliAuth[key].version + " · " : ""}${state.settings.providers[key]?.enabled ? "已开启" : "已关闭"}` : `服务商代理端 · ${card?.dataset.driver ? (providerInfo(card.dataset.driver)?.label || card.dataset.driver) + " 驱动" : "直接 API"}`;
      if (info && !state.cliAuth[key]) void loadCliAuth({ provider: key });
    }
    if (changed) $("detail-settings").querySelector(".settings-scroll").scrollTop = 0;
    renderSettingsNav(); updateSettingsSaveState(); syncNavHistory();
  }
  function renderExecutorCard(key) {
    const settings = state.settings || DEFAULT_SETTINGS;
      const cfg = settings.providers?.[key] || DEFAULT_SETTINGS.providers[key];
      return `<div class="provider-zone-card executor-detail-card" data-zone="${key}" data-driver="${key}">${advancedFields(key, key, cfg)}${modelProfileSection(key, key, cfg)}${executorAuthFields(key, cfg)}${key === "dsh" ? `<div class="scard"><label class="general-setting-row"><span><strong>允许 dsh 上传会话日志</strong><small>默认关闭</small></span><input type="checkbox" data-zone-field="allowSessionLogUpload" ${cfg.allowSessionLogUpload ? "checked" : ""}></label></div>` : ""}</div>`;
  }
  function renderSettingsProviders() {
    const settings = state.settings || DEFAULT_SETTINGS;
    $("settings-conflict-policy").value = settings.workspaceConflictPolicy || "queue";
    $("settings-dispatch-allow").checked = settings.dispatch?.allowNested !== false;
    $("settings-dispatch-budget").value = settings.dispatch?.budget ?? 16;
    $("settings-dispatch-depth").value = settings.dispatch?.maxDepth ?? 3;
    $("settings-notifications").checked = settings.notificationsEnabled !== false;
    $("settings-resident-enabled").checked = settings.residentSessions?.enabled !== false;
    $("settings-resident-idle").value = settings.residentSessions?.idleMinutes ?? 10;
    $("settings-resident-max").value = settings.residentSessions?.maxSessions ?? 8;
    $("settings-providers-body").innerHTML = settingsProviderIds().map(renderExecutorCard).join("");
    $("settings-custom-providers-body").innerHTML = (settings.customProviders || []).map((p) => renderCustomProvider(p)).join("");
    renderCliOverview();
    applySettingsTab(state.settingsTab);
  }
  function collectPreset(preset) {
    const select = preset.querySelector("[data-model-select]");
    return { model: select.value === "__custom__" ? preset.querySelector("[data-model-custom]").value.trim() : select.value, effort: preset.querySelector("[data-effort-select]").value };
  }
  function collectModelProfiles(card) {
    return [...card.querySelectorAll(".named-profile")].map((node) => ({ id: node.dataset.profileId,
      alias: node.querySelector('[data-profile-field="alias"]').value.trim(), ...collectPreset(node),
      fast: node.querySelector("[data-profile-fast]")?.checked ?? false,
      permissionMode: node.querySelector('[data-zone-field="permissionMode"]')?.value || "ask",
      guardrails: { enabled: node.querySelector("[data-guardrails-enabled]")?.checked ?? true, text: node.querySelector("[data-guardrails-text]")?.value || "" } }));
  }
  function collectProfile(card) {
    return { modelProfiles: collectModelProfiles(card), allowMasterOrchestration: card.querySelector('[data-zone-field="allowMasterOrchestration"]').checked };
  }
  function collectProxyGuard(card) {
    const field = (name) => card.querySelector(`[data-proxy-field="${name}"]`);
    const regions = (value) => value.split(/[,;\s]+/).filter(Boolean).map((s) => s.toUpperCase());
    return { enabled: field("enabled").checked, proxyUrl: field("proxyUrl").value.trim(), allowedRegions: regions(field("allowedRegions").value), blockedRegions: regions(field("blockedRegions").value) };
  }

  function renderUpdaterBadges() {
    const u = state.updater;
    const hasUpdate = Boolean(u?.hasUpdate);
    const curVer = u?.currentVersion || "1.1.5";
    $("update-dot")?.classList.toggle("hidden", !hasUpdate);
    const navBadge = $("snav-update-badge");
    if (navBadge) {
      if (hasUpdate && u?.latestVersion) {
        navBadge.className = "snav-badge is-update";
        navBadge.textContent = `v${u.latestVersion}`;
      } else {
        navBadge.className = "snav-meta";
        navBadge.textContent = `v${curVer}`;
      }
    }
    const sideLabel = $("sidebar-version-label");
    if (sideLabel) sideLabel.textContent = `Clef v${curVer}`;
    $("sidebar-update-dot")?.classList.toggle("hidden", !hasUpdate);
    $("btn-sidebar-update")?.classList.toggle("has-update", hasUpdate);
    const sideTag = $("sidebar-update-tag");
    if (sideTag) {
      sideTag.classList.toggle("is-new", hasUpdate);
      sideTag.textContent = hasUpdate ? "可更新" : "";
    }
  }
  function openUpdatesPanel({ check = false } = {}) {
    rememberSessionView();
    state.settingsTab = "system";
    state.canvas = "settings";
    render();
    applySettingsTab("system");
    const task = loadBridgeInfo({ refreshProviders: !state.settingsLoaded });
    if (check) void task.then(() => triggerCheckUpdate());
  }
  function renderUpdaterCard() {
    const slot = $("settings-updater-card");
    if (!slot) return;
    const u = state.updater;
    if (!u) {
      slot.innerHTML = `<div class="scard updater-card"><div class="scard-head"><div><div class="scard-title">版本与自动更新</div><div class="scard-sub">正在读取版本信息…</div></div><button type="button" class="copy-btn" data-action="check-update" ${state.updaterChecking ? "disabled" : ""}>检查更新</button></div></div>`;
      return;
    }
    const modeLabel = u.installMode === "git" ? "Git 源码模式" : u.installMode === "bundle" ? "独立应用包" : u.installMode === "translocated" ? "只读隔离路径" : "自定义路径";
    const applyMsg = state.updaterError
      ? `<div class="updater-status-msg is-error">${esc(state.updaterError)}</div>`
      : u.error
        ? `<div class="updater-status-msg is-error">检查失败：${esc(u.error)}</div>`
        : u.applyStatus?.error
          ? `<div class="updater-status-msg is-error">更新失败：${esc(u.applyStatus.error)}</div>`
          : u.applyStatus?.message
            ? `<div class="updater-status-msg">${esc(u.applyStatus.message)}</div>`
            : "";
    const disabledNote = u.disabledReason ? `<div class="updater-status-msg is-error">${esc(u.disabledReason)}</div>` : "";
    const notesHtml = u.hasUpdate && u.releaseNotes
      ? `<details class="zone-advanced" style="margin-top:10px"><summary>查看 v${esc(u.latestVersion)} 更新说明</summary><div class="updater-notes">${esc(u.releaseNotes)}</div></details>`
      : "";
    const autoInstallAllowed = u.installMode === "bundle";
    slot.innerHTML = `<div class="scard updater-card ${u.hasUpdate ? "has-update" : ""}">
      <div class="scard-head">
        <div>
          <div class="scard-title">版本与自动更新</div>
          <div class="updater-ver-row">
            <span class="updater-ver-pill">当前 v${esc(u.currentVersion || "1.1.5")}</span>
            ${u.hasUpdate
              ? `<span class="updater-ver-pill is-new">可更新至 v${esc(u.latestVersion)}</span>`
              : `<span>${u.latestVersion ? `已是最新（v${esc(u.latestVersion)}）` : "尚未发布远端 Release"}</span>`}
            <span>· ${esc(modeLabel)}</span>
            ${u.releaseUrl ? `<a href="${esc(u.releaseUrl)}" target="_blank" rel="noopener noreferrer">GitHub Releases</a>` : ""}
          </div>
        </div>
        <div class="updater-actions">
          <button type="button" class="copy-btn" data-action="check-update" ${state.updaterChecking || state.updaterApplying ? "disabled" : ""}>${state.updaterChecking ? "检查中…" : "检查更新"}</button>
          ${u.hasUpdate && u.canSelfUpdate ? `<button type="button" class="send-btn" data-action="apply-update" ${state.updaterApplying || u.updating ? "disabled" : ""}>${state.updaterApplying || u.updating ? "更新中…" : "立即更新并重启"}</button>` : ""}
        </div>
      </div>
      ${disabledNote}${applyMsg}${notesHtml}
      <div class="updater-toggles">
        <label class="updater-toggle-lbl"><input type="checkbox" data-updater-opt="autoCheck" ${u.autoCheck !== false ? "checked" : ""} />启动与定时检查更新</label>
        <label class="updater-toggle-lbl ${autoInstallAllowed ? "" : "is-disabled"}" title="${autoInstallAllowed ? "无运行中或排队子会话时自动完成更新并重启" : "Git 源码模式固定仅提示，避免覆盖本地开发分支"}">
          <input type="checkbox" data-updater-opt="autoInstall" ${autoInstallAllowed && u.autoInstall ? "checked" : ""} ${autoInstallAllowed ? "" : "disabled"} />空闲时自动安装更新（仅独立包）
        </label>
      </div>
    </div>`;
  }
  async function loadUpdaterStatus() {
    try {
      const res = await fetch("/api/updater");
      if (!res.ok) return;
      const data = await res.json();
      if (data?.updater) {
        state.updater = data.updater;
        renderUpdaterBadges();
        if (state.canvas === "settings") renderUpdaterCard();
      }
    } catch {}
  }
  async function triggerCheckUpdate() {
    if (state.updaterChecking) return;
    state.updaterChecking = true;
    state.updaterError = "";
    renderUpdaterCard();
    try {
      const res = await apiPost("/api/updater/check");
      const data = await res.json();
      if (data?.updater) state.updater = data.updater;
      if (!res.ok || data.ok === false) state.updaterError = data.error || "检查更新失败";
    } catch (e) {
      state.updaterError = String(e?.message || e);
    } finally {
      state.updaterChecking = false;
      renderUpdaterBadges();
      renderUpdaterCard();
    }
  }
  async function waitForRestartAndReload() {
    const start = Date.now();
    let sawDown = false;
    while (Date.now() - start < 90_000) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (res.ok) {
          const info = await fetch("/api/updater", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
          if (info?.updater) {
            state.updater = info.updater;
            renderUpdaterCard();
          }
          if (sawDown || info?.updater?.applyStatus?.state === "done") {
            location.reload();
            return;
          }
          if (info?.updater?.applyStatus?.state === "failed") {
            state.updaterApplying = false;
            renderUpdaterCard();
            return;
          }
        } else {
          sawDown = true;
        }
      } catch {
        sawDown = true;
      }
    }
    state.updaterApplying = false;
    renderUpdaterCard();
  }
  async function triggerApplyUpdate() {
    if (state.updaterApplying) return;
    state.updaterApplying = true;
    state.updaterError = "";
    renderUpdaterCard();
    try {
      const res = await apiPost("/api/updater/apply");
      const data = await res.json();
      if (!res.ok || !data.ok) {
        state.updaterError = data.error || "无法启动更新";
        state.updaterApplying = false;
        renderUpdaterCard();
        return;
      }
      desktopFeedback(data.message || "更新已启动，完成后将自动刷新");
      void waitForRestartAndReload();
    } catch (e) {
      state.updaterError = String(e?.message || e);
      state.updaterApplying = false;
      renderUpdaterCard();
    }
  }

  async function loadBridgeInfo({ refreshProviders = true } = {}) {
    if (state.integrationChanging) return;
    const integEl = $("settings-integrations-body");
    const sysEl = $("settings-system-body");
    integEl.innerHTML = '<div class="info-kv"><span>加载中…</span></div>';
    sysEl.innerHTML = '<div class="info-kv"><span>加载中…</span></div>';
    try {
      const tasks = [fetch("/api/bridge-info"), fetch("/api/integrations")];
      if (refreshProviders) tasks.push(loadSettingsData(true));
      const [res, integrationsRes] = await Promise.all(tasks);
      const [d, integrationData] = await Promise.all([res.json(), integrationsRes.json()]);
      if (!res.ok || !integrationsRes.ok) throw new Error("读取失败");
      for (const [t, entry] of Object.entries(integrationData.targets || {})) {
        if (entry?.cli?.version) state.cliVersions[t] = entry.cli.version;
      }
      const enabledCount = Object.values(integrationData.targets || {}).filter((e) => e.enabled && !e.needsRepair).length;
      const totalCount = Object.keys(integrationData.targets || {}).length;
      const mcpBadge = $("snav-mcp-badge");
      if (mcpBadge && totalCount) mcpBadge.textContent = `${enabledCount}/${totalCount}`;
      if (refreshProviders) {
        if (!hasSettingsEdits()) renderSettingsProviders();
        void startCliDetection();
        void loadProviderTasks();
      }
      renderUpdaterCard();
      void loadUpdaterStatus();
      const rows = Object.entries(integrationData.targets || {}).map(([target, entry]) => `
        <div class="integration-row">
          <div class="integration-main"><strong>${esc(entry.label)}</strong><span>${entry.cli.installed ? `${esc(entry.cli.name)} ${esc(entry.cli.version || (entry.cli.versionPending ? "检测版本中…" : "版本未知"))}` : "未找到 CLI"}</span>
          <code title="${esc(entry.cli.path || "")}">${esc(entry.cli.path || "")}</code>
          <span class="integration-states"><span class="${entry.mcp ? "integration-good" : "integration-warn"}">${entry.mcp ? "✓ MCP 已注册" : "· MCP 未注册"}</span><span class="${entry.skill ? "integration-good" : entry.skill === null ? "" : "integration-warn"}">${entry.skill === null ? "技能无需安装" : entry.skill ? "✓ 技能已安装" : "· 技能未安装"}</span><span class="${entry.targetsSynced ? "integration-good" : "integration-warn"}">${entry.targetsSynced ? "✓ 目标列表已同步" : "· 目标列表未同步"}</span></span></div>
          ${entry.needsRepair ? `<button type="button" class="copy-btn" data-action="toggle-integration" data-target="${esc(target)}" data-enabled="false">修复</button>` : ""}
          <button type="button" class="integration-toggle ${entry.enabled ? "enabled" : ""}" role="switch" aria-checked="${entry.enabled}" aria-label="${esc(entry.label)} 接入" data-action="toggle-integration" data-target="${esc(target)}" data-enabled="${entry.enabled}" ${target !== "antigravity" && !(target === "claude" && integrationData.desktopClients?.claude?.installed) && !entry.cli.installed ? "disabled" : ""}>${entry.enabled ? "已开启" : "开启"}</button>
        </div>`).join("");
      const login = isDesktop ? await desktopCall("getLaunchAtLogin") : null;
      integEl.innerHTML = `
        <div class="integration-list">${rows}</div>
        ${Object.keys(integrationData.errors || {}).length ? `<div class="form-error">${esc(Object.values(integrationData.errors).join(" · "))}</div>` : ""}
        <div id="integration-feedback" role="status"></div>
      `;
      void checkOnboardingPrompt();
      sysEl.innerHTML = `
        ${isDesktop ? `<div class="info-kv"><span>开机自启</span><button type="button" class="copy-btn" data-action="toggle-login" data-enabled="${Boolean(login?.enabled)}">${login?.enabled ? "已开启" : "开启"}${login?.requiresApproval ? "（待系统批准）" : ""}</button></div>` : ""}
        <div class="info-kv"><span>监听服务</span><code>127.0.0.1:${esc(d.port)} · PID ${esc(d.pid)}</code></div>
        <div class="info-kv"><span>Node.js</span><code>${esc(d.nodeVersion || "")} · ${esc(d.nodePath || "")}</code></div>
        <div class="info-kv"><span>Git</span><code>${d.gitAvailable ? "可用" : "未检测到 Git，工作树功能不可用"}</code></div>
        <div class="info-kv"><span>项目目录</span><code title="${esc(d.appRoot || "")}">${esc(d.appRoot || "")}</code></div>
        <div class="info-kv"><span>数据目录</span><code title="${esc(d.dataRoot || "")}">${esc(d.dataRoot || "")}</code></div>
        <div class="info-kv"><span>Codex 隔离目录</span><code title="${esc(d.codexHome)}">${esc(d.codexHome)}</code></div>
        <div class="info-kv"><span>写接口防护</span><code>${d.authHardened ? "同源 + 会话 Token 已启用" : "未启用"}</code></div>
        <div class="info-kv"><span>已索引记录</span><code>${esc(d.sessionsCount)} 会话 · ${esc(d.batchesCount)} 批次</code></div>
      `;
      clearTimeout(infoVersionTimer);
      if (Object.values(integrationData.targets || {}).some((entry) => entry.cli.versionPending)) {
        infoVersionTimer = setTimeout(() => { if (state.canvas === "settings") loadBridgeInfo({ refreshProviders: false }); }, 1000);
      }
    } catch {
      integEl.innerHTML = '<div class="info-kv"><span>无法读取桥接状态</span></div>';
      sysEl.innerHTML = "";
    }
  }

  async function saveSettingsFromUI() {
    const btn = $("btn-save-settings"), msg = $("settings-save-msg"), card = settingsDetailCard(), key = card?.dataset.zone;
    btn.disabled = true; btn.textContent = "保存中…"; msg.className = "composer-msg hidden";
    try {
      let payload;
      if (card?.classList.contains("custom-provider-card")) {
        const config = collectCustomProvider(card);
        payload = { customProviders: [...state.settings.customProviders.filter((p) => p.id !== key).map(savedCustomPayload), config] };
      } else if (card && state.settingsTab === "providers") {
        validateProfileAliases(card);
        const profile = collectProfile(card);
        profile.authMode = card.querySelector('[data-zone-field="authMode"]').value;
        if (key === "claude") Object.assign(profile, { environmentSource: card.querySelector('[data-zone-field="environmentSource"]').value, proxyGuard: collectProxyGuard(card) });
        if (key === "dsh") profile.allowSessionLogUpload = card.querySelector('[data-zone-field="allowSessionLogUpload"]').checked;
        payload = { providers: { [key]: profile } };
      } else payload = { ...standaloneFiles?.editorPatch(), workspaceConflictPolicy: $("settings-conflict-policy").value,
        notificationsEnabled: $("settings-notifications").checked,
        residentSessions: { enabled: $("settings-resident-enabled").checked, idleMinutes: Number($("settings-resident-idle").value), maxSessions: Number($("settings-resident-max").value) },
        dispatch: { allowNested: $("settings-dispatch-allow").checked, budget: Number($("settings-dispatch-budget").value), maxDepth: Number($("settings-dispatch-depth").value) } };
      const res = await apiPost("/api/settings", payload), data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "保存失败");
      state.settings = data.settings; if (data.catalog) state.catalog = data.catalog; state.settingsLoaded = true;
      standaloneFiles?.savedEditor();
      if (payload.providers) {
        await loadModelCatalog();
        void loadCliAuth({ provider: key, force: true });
      }
      if (card) {
        const wrapper = document.createElement("div");
        wrapper.innerHTML = card.classList.contains("custom-provider-card") ? renderCustomProvider(state.settings.customProviders.find((p) => p.id === key)) : renderExecutorCard(key);
        const replacement = wrapper.firstElementChild;
        replacement.dataset.saved = "true";
        card.replaceWith(replacement);
      } else state.generalSettingsDirty = false;
      applySettingsTab(state.settingsTab); renderCliOverview(); populateProviderChoices(); updateSettingsSaveState();
      msg.textContent = data.warnings?.length ? `已保存 ✓ · ${data.warnings.map((w) => w.message).join(" · ")}` : "已保存 ✓";
      msg.className = "composer-msg is-ok";
      if (state.settingsTab === "general") desktopFeedback(msg.textContent);
    } catch (error) {
      msg.textContent = error.message || "保存失败"; msg.className = "composer-msg is-error";
      if (state.settingsTab === "general") desktopFeedback(msg.textContent);
    } finally { btn.disabled = false; btn.textContent = "保存配置"; }
  }

  // ==================== POLLING ====================

  function applyListSnapshot(data) {
    if (data.unchanged || data.etag && data.etag === state.listEtag) return;
    if ([["statusFilter", SIDEBAR_LIST_STATUS], ["provider", state.provider], ["source", state.source], ["scope", state.scope]].some(([key, value]) => data[key] !== undefined && data[key] !== value)) return;
        syncDesktop(data);
        // When opened inside Antigravity sidecar from a conversation with no Clef sessions yet,
        // automatically fall back to showing all sessions instead of an empty screen.
        if (
          isSidecarHost &&
          !explicitMasterId &&
          !state.sidecarFallbackChecked &&
          state.scope === "current" &&
          Array.isArray(data.sessions) &&
          data.sessions.length === 0
        ) {
          state.sidecarFallbackChecked = true;
          state.scope = "all";
          state.listEtag = "";
          state.listPendingForce = true;
          return;
        }
        state.sidecarFallbackChecked = true;
        const filterKey = currentFilterKey();
        const filterChanged = Boolean(state.lastFilterKey && state.lastFilterKey !== filterKey);
        state.listEtag = data.etag || "";
        state.snapshot = data;
        state.lastFilterKey = filterKey;
        if (!state.initialSelectionResolved || filterChanged) {
          state.initialSelectionResolved = true;
          if (state.selectedId) {
            const cur = (data.sessions || []).find((s) => s.sessionId === state.selectedId);
            if (cur) {
              const selection = selectionTarget(cur.sessionId);
              state.followChainLatest = !selection.platform && isLatestInChain(cur, data.sessions || []);
              if (selection.platform && !isLinkedChild(cur) && !filterChanged && state.viewMode === "single") { selectSession(selection.id); }
            }
          }
        }
        if (!maybeAutoFollowChain(data, filterChanged)) {
          render();
        }
        const retained = new Set(workspaceRows().map((session) => session.sessionId));
        retained.add(state.selectedId);
        for (const pane of state.livePanes) retained.add(pane.sessionId);
        for (const cache of [state.streamSessions, state.hubDetails]) {
          for (const id of Object.keys(cache)) if (!retained.has(id)) delete cache[id];
        }
  }
  function syncSessionStream() {
    if (typeof EventSource !== "function") return;
    const paneIds = liveViewOpen() ? state.livePanes.map((pane) => pane.sessionId) : [];
    const hubIds = state.viewMode === "hub" ? workspaceSessions().map((s) => s.sessionId) : [];
    const ids = [...new Set([state.selectedId, ...paneIds, ...hubIds].filter(Boolean))].sort();
    const params = new URLSearchParams({ sessionIds: ids.join(","), masterSessionId: state.masterSessionId, scope: state.scope, provider: state.provider, source: state.source, status: SIDEBAR_LIST_STATUS, workspace: "1" });
    const key = params.toString();
    if (state.streamKey === key && state.sessionStream) return;
    state.sessionStream?.close(); state.streamKey = key; state.streamConnected = false;
    const stream = new EventSource(`/api/stream?${key}`); state.sessionStream = stream;
    stream.onopen = () => { if (state.sessionStream === stream) { state.streamConnected = true; clearTimeout(state.timer); } };
    stream.onerror = () => { if (state.sessionStream === stream) { state.streamConnected = false; scheduleNext(); } };
    stream.addEventListener("list", (event) => { if (state.sessionStream === stream) applyListSnapshot(JSON.parse(event.data).snapshot); });
    stream.addEventListener("projection", (event) => {
      if (state.sessionStream !== stream) return;
      const data = JSON.parse(event.data), old = state.streamSessions[data.sessionId] || getSessionById(data.sessionId) || {}, turns = new Map((data.reset ? [] : old.turns || []).map((t) => [t.turnId, t]));
      for (const turn of data.turns) turns.set(turn.turnId, turn);
      const session = { ...(data.reset ? {} : old), ...data.patch, turns: data.turnOrder.map((id) => turns.get(id)).filter(Boolean) };
      state.streamSessions[data.sessionId] = session;
      for (const command of session.commands || []) if ((!["send", "resume"].includes(command.commandType) || command.content?.resumeQueue) && ["rejected", "unknown"].includes(command.status) && !state.seenControlErrors.has(command.clientMessageId)) { state.seenControlErrors.add(command.clientMessageId); if (command.commandType === "stop") delete state.stopping[session.sessionId]; desktopFeedback(command.error || "操作未确认"); }
      if (session.sessionId === state.selectedId) {
        const focused = state.detailSession?.focusedTurn;
        if (state.detailTurnId) {
          state.detailSession = focused?.turnId === state.detailTurnId ? { ...session, focusedTurn: focused } : session;
        } else {
          state.detailSession = session;
          state.detailEtag = data.etag;
          state.detailReqSeq++;
          state.detailInFlight = false;
        }
      }
      const pane = state.livePanes.find((p) => p.sessionId === session.sessionId);
      if (pane) { pane.session = session; pane.etag = data.etag; renderPane(pane); }
      state.hubDetails[session.sessionId] = { ...state.hubDetails[session.sessionId], session, etag: data.etag, atMs: Date.now() };
      acknowledgeCommands(session);
      render();
      followCompletedFork(session);
    });
  }

  function acknowledgeCommands(session) {
    // Only server snapshots advance stop/cooldown state. Optimistic rendering
    // must not turn an old interrupted snapshot into a new stop transition.
    observeSessionStatus(session);
    const ids = new Set((session.turns || []).flatMap((turn) => [turn.clientMessageId, ...(turn.injections || []).map((item) => item.clientMessageId)]));
    for (const command of session.commands || []) if (command.content?.resumeQueue || command.commandType === "delegate") ids.add(command.clientMessageId);
    for (const id of ids) if (state.pendingCommands[id]?.sessionId === session.sessionId) delete state.pendingCommands[id];
  }

  async function pollList(force = false) {
    if (state.listInFlight) { if (force) state.listPendingForce = true; return; }
    state.listInFlight = true;
    try {
      const p = new URLSearchParams();
      if (state.masterSessionId) p.set("masterSessionId", state.masterSessionId);
      p.set("scope", state.scope);
      p.set("provider", state.provider);
      p.set("source", state.source);
      p.set("status", SIDEBAR_LIST_STATUS);
      p.set("workspace", "1");
      if (!force && state.listEtag) p.set("etag", state.listEtag);
      const res = await fetch(`/api/sessions?${p.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      state.lastListPollAtMs = Date.now();
      applyListSnapshot(data);
    } catch {
    } finally {
      state.listInFlight = false;
      if (state.listPendingForce) { state.listPendingForce = false; await pollList(true); }
    }
  }

  async function pollDetail(force = false) {
    const id = state.selectedId;
    if (!id || (state.detailInFlight && state.detailInFlightId === id)) return;
    const reqSeq = ++state.detailReqSeq;
    state.detailInFlight = true;
    state.detailInFlightId = id;
    try {
      const p = new URLSearchParams({ id });
      if (state.detailTurnId) p.set("turnId", state.detailTurnId);
      if (!force && state.detailEtag && state.detailSession?.sessionId === id) p.set("etag", state.detailEtag);
      const res = await fetch(`/api/session?${p.toString()}`, { cache: "no-store" });
      if (state.selectedId !== id || state.detailReqSeq !== reqSeq) return;
      if (res.status === 404) {
        setPanes([]);
        state.selectedId = null;
        state.detailSession = null;
        state.detailEtag = "";
        render();
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      if (state.selectedId !== id || state.detailReqSeq !== reqSeq) return;
      if (!data.unchanged && data.session) {
        state.detailEtag = data.etag || "";
        state.detailSession = data.session;
        acknowledgeCommands(data.session);
        render();
        followCompletedFork(data.session);
      }
    } catch {
    } finally {
      if (state.detailReqSeq === reqSeq) {
        state.detailInFlight = false;
        state.detailInFlightId = null;
      }
    }
  }

  async function poll(force = false) {
    try {
      if (state.canvas !== "detail") {
        if (force || !state.snapshot || Date.now() - state.lastListPollAtMs >= BG_LIST_SYNC_MS) await pollList(force);
      } else if (liveViewOpen()) {
        await pollList(force);
        await pollPanes(force);
      } else if (state.selectedId) {
        const tasks = state.viewMode === "single" ? [pollDetail(force)] : [pollHubDetails(force)];
        if (force || !state.snapshot || Date.now() - state.lastListPollAtMs >= BG_LIST_SYNC_MS) {
          tasks.push(pollList(force));
        }
        await Promise.all(tasks);
      } else {
        await pollList(force);
      }
    } finally {
      scheduleNext();
    }
  }

  function scheduleNext() {
    clearTimeout(state.timer);
    if (state.streamConnected) return;
    const detStatus = state.detailSession?.status;
    const busy = Boolean(state.snapshot?.runningCount > 0 || ["queued", "running", "starting", "interrupting"].includes(detStatus) || state.livePanes.some((pane) => isBusySession(pane.session)));
    const delay = document.hidden ? HIDDEN_POLL_MS : state.canvas !== "detail" ? BG_LIST_SYNC_MS : busy ? FAST_POLL_MS : IDLE_POLL_MS;
    state.timer = setTimeout(() => poll(false), delay);
  }

  // ==================== MUTATION HELPERS ====================

  async function executeClearHistory(btn, defaultText) {
    btn.disabled = true;
    btn.textContent = "清理中…";
    try {
      const res = await apiPost("/api/clear-history");
      if (!res.ok) throw new Error("clear failed");
      const data = await res.json();
      const cur = getSelectedSession();
      if (cur && isBridgeSession(cur) && !isActiveSession(cur) && !chainSiblings(cur).some(isActiveSession)) {
        setPanes([]);
        state.selectedId = null;
        state.detailSession = null;
        state.detailEtag = "";
      }
      state.listEtag = "";
      btn.classList.remove("confirming");
      btn.textContent = `已清理 ${data.clearedCount || 0} 条`;
      setTimeout(() => {
        btn.disabled = false;
        btn.textContent = defaultText;
      }, 1500);
      await pollList(true);
      if (state.canvas === "settings") loadBridgeInfo({ refreshProviders: false });
    } catch {
      btn.disabled = false;
      btn.classList.remove("confirming");
      btn.textContent = defaultText;
    }
  }

  // ==================== FIRST-RUN CLIENT ONBOARDING ====================
  let onboardingView = "", onboardingData = null, onboardingBusy = false, onboardingChecking = false;
  const onboardingSelected = new Set(), onboardingResults = new Map();
  const subscriptionIds = ["claude", "codex", "antigravity", "opencode"];
  const subscriptionLoggedIn = (auth) => auth?.modes?.oauth ? auth.modes.oauth.status === "ok" && ["oauth", "oauth_token", "claude.ai", "chatgpt", "google_oauth"].includes(auth.modes.oauth.method) : auth?.loggedIn;
  const onboardingAvailable = (id, entry) => entry.cli.installed || id === "claude" && onboardingData?.desktopClients?.claude?.installed || id === "antigravity" && entry.enabled;
  async function onboardingFetch(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw Error("检测未确认");
    return response.json();
  }
  async function saveOnboarding(patch) {
    const data = await cliRequest("/api/settings", { onboarding: { ...state.settings.onboarding, ...patch } });
    state.settings = data.settings;
  }
  function onboardingPage(content, stage) {
    $("onboarding").classList.remove("hidden");
    $("onboarding").innerHTML = `<header class="onboard-header"><div class="onboard-brand"><img src="/favicon.png" width="22" height="22" alt="">Clef</div><div class="onboard-stepper">${["检测", "接入客户端", "连接模型"].map((label, i) => `<span class="${i === stage ? "active" : i < stage ? "done" : ""}"><b>${i < stage ? "✓" : i + 1}</b>${label}</span>`).join("")}</div></header><div class="onboard-page"><div class="onboard-content">${content}<p id="onboarding-error" class="custom-field-error" role="status"></p></div></div>`;
  }
  function onboardingFooter(note, actions) { return `<footer class="onboard-footer"><span>${note}</span><div>${actions}</div></footer>`; }
  function onboardingButton(label, action, primary = false, extra = "") { return `<button type="button" class="copy-btn cli-btn ${primary ? "cli-primary" : ""}" data-onboarding="${action}" ${extra}>${label}</button>`; }
  async function scanOnboarding(dataPromise) {
    onboardingView = "scan";
    const ids = settingsProviderIds();
    const rows = [...ids.map((id) => [id, `${providerInfo(id).label} · CLI`]), ["desktop", "桌面客户端"], ["mcp", "各端 MCP 接入"], ["auth", "订阅登录"]];
    onboardingPage(`<div class="onboard-eyebrow">欢迎使用 Clef</div><h1>正在了解这台电脑</h1><p class="onboard-lead">检测已安装的客户端与订阅登录状态。</p><div class="onboard-scan">${rows.map(([id, label], i) => `<div class="onboard-scan-row" data-scan="${id}" style="--row:${i}"><span class="cli-spinner"></span><span>${esc(label)}</span><small>检测中…</small></div>`).join("")}</div><p class="onboard-lead">各项并行检测，单项最多等待 8 秒。</p>`, 0);
    const result = (id, status, text) => {
      const row = document.querySelector(`[data-scan="${id}"]`);
      if (!row) return;
      row.firstElementChild.outerHTML = `<span class="${status === "✓" ? "integration-good" : status === "?" ? "integration-warn" : "muted"}">${status}</span>`;
      row.querySelector("small").textContent = text;
    };
    const detection = dataPromise.then((data) => {
      onboardingData = data;
      ids.forEach((id) => { const cli = data.targets[id]?.cli; result(id, cli?.installed ? "✓" : "—", cli?.installed ? `已安装${cli.version ? ` · ${cli.version}` : ""}` : "未安装"); });
      const apps = Object.values(data.desktopClients || {}).filter((app) => app.installed).map((app) => app.label);
      result("desktop", apps.length ? "✓" : "—", apps.join(" · ") || "未安装桌面客户端");
      const connected = Object.values(data.targets).filter((entry) => entry.enabled && !entry.needsRepair).length;
      result("mcp", "✓", `${connected} 项已接入`);
    }).catch(() => { rows.filter(([id]) => id !== "auth").forEach(([id]) => result(id, "?", "未确认")); });
    const authDetection = Promise.all(subscriptionIds.filter((id) => ids.includes(id)).map(async (id) => {
      try { const data = await onboardingFetch(`/api/cli-auth?provider=${id}`); state.cliAuth[id] = data.auth[id]; return data.auth[id]; }
      catch { return null; }
    })).then((auth) => result("auth", auth.some((entry) => !entry) ? "?" : "✓", `${auth.filter(subscriptionLoggedIn).length} 项已登录${auth.some((entry) => !entry) ? " · 部分未确认" : ""}`));
    await Promise.all([detection, authDetection]);
    document.querySelector("#onboarding h1").textContent = "已了解这台电脑";
    await new Promise((resolve) => setTimeout(resolve, 450));
    if (!onboardingData) {
      onboardingPage(`<h1>检测未确认</h1><p class="onboard-lead">可重新检测，或稍后在设置中接入。</p>${onboardingFooter("", onboardingButton("重新检测", "rescan", true) + onboardingButton("跳过", "skip"))}`, 0);
      return;
    }
    onboardingSelected.clear(); onboardingResults.clear();
    for (const [id, entry] of Object.entries(onboardingData.targets)) if (onboardingAvailable(id, entry) && (!entry.enabled || entry.needsRepair)) onboardingSelected.add(id);
    renderOnboardingClients();
  }
  function renderOnboardingClients() {
    onboardingView = "clients";
    const targets = Object.entries(onboardingData.targets);
    const rows = targets.map(([id, entry]) => {
      const available = onboardingAvailable(id, entry), result = onboardingResults.get(id), ready = entry.enabled && !entry.needsRepair;
      const label = id === "claude" ? "Claude Code / Claude Desktop" : entry.label;
      const selection = ready ? '<span class="integration-good">✓</span>' : `<input type="checkbox" data-onboarding-select="${id}" ${onboardingSelected.has(id) ? "checked" : ""} ${!available || onboardingBusy ? "disabled" : ""} aria-label="选择 ${esc(label)}">`;
      const status = result?.status === "busy" ? '<span class="cli-spinner"></span>接入中…' : result?.status === "failed" ? `接入失败 ${onboardingButton("重试", "connect", false, `data-target="${id}"`)}` : ready ? "✓ 已接入" : !available ? "— 未安装" : entry.needsRepair ? `需要修复 ${onboardingButton("修复", "connect", false, `data-target="${id}"`)}` : "待接入";
      return `<div class="onboard-client ${available ? "" : "is-disabled"}">${selection}${providerMark(id, "", false, `onboarding-${id}`)}<div><strong>${esc(label)}${id === "claude" ? '<small class="onboard-tag">Code 标签页</small>' : ""}</strong><p>${esc(result?.error || (ready ? "接入配置已就绪" : available ? "已安装" : "未安装"))}</p></div><span class="onboard-client-state ${result?.status === "failed" ? "integration-warn" : ready ? "integration-good" : ""}">${status}</span></div>`;
    }).join("");
    const done = [...onboardingResults.values()].filter((result) => result.status === "done").length;
    const finished = !onboardingBusy && (done > 0 || targets.every(([id, entry]) => !onboardingAvailable(id, entry) || entry.enabled && !entry.needsRepair));
    const notice = done && !onboardingBusy ? `<div class="cli-notice good"><div>已完成 ${done} 项接入或修复。<p>已打开的 Claude / Codex 会话需新开才会加载 Clef。</p></div></div>` : "";
    const files = targets.filter(([id]) => onboardingSelected.has(id)).flatMap(([id]) => id === "claude" ? ["~/.claude.json", "~/.claude/settings.json", "~/.claude/skills/agent/SKILL.md"] : id === "codex" ? ["~/.codex/config.toml"] : id === "opencode" ? ["~/.config/opencode/opencode.json"] : id === "pi" ? ["~/.pi/agent/mcp.json"] : id === "antigravity" ? ["~/.gemini/config/mcp_config.json"] : ["~/.dsh/cordis.patch.yml"]);
    onboardingPage(`<div class="onboard-eyebrow">让任务交给 Clef</div><h1>接入你的 AI 客户端</h1><p class="onboard-lead">在这些客户端里说「调用 codex…」「让 cc-ocgo…」，任务会交给 Clef 执行。</p><div class="onboard-clients">${rows}</div>${notice}<details class="onboard-files"><summary>将修改的文件</summary><div>${files.length ? files.map((file) => `<code>${file}</code>`).join("") : "未选择客户端"}</div></details>${onboardingFooter(`已选 ${onboardingSelected.size} 项`, onboardingBusy ? onboardingButton("接入中…", "connect", true, "disabled") : finished ? onboardingButton("连接模型", "models", true) : onboardingButton("一键接入所选", "connect", true, onboardingSelected.size ? "" : "disabled"))}<div class="onboard-skip">${onboardingButton("跳过", "skip", false, onboardingBusy ? "disabled" : "")}</div>`, 1);
  }
  async function connectOnboarding(target) {
    if (onboardingBusy) return;
    onboardingBusy = true;
    for (const id of target ? [target] : [...onboardingSelected]) {
      onboardingResults.set(id, { status: "busy" }); renderOnboardingClients();
      try {
        const data = await cliRequest("/api/integrations/toggle", { target: id, enabled: true });
        onboardingData.targets = { ...onboardingData.targets, ...data.targets };
        onboardingResults.set(id, { status: "done" });
        onboardingSelected.delete(id);
      } catch (error) { onboardingResults.set(id, { status: "failed", error: error.message }); }
    }
    onboardingBusy = false; renderOnboardingClients();
  }
  function renderOnboardingModels() {
    onboardingView = "models";
    const rows = subscriptionIds.filter((id) => settingsProviderIds().includes(id)).map((id) => {
      const auth = state.cliAuth[id], loggedIn = subscriptionLoggedIn(auth), installed = auth?.installed || onboardingData?.targets[id]?.cli.installed;
      return `<div class="onboard-auth">${providerMark(id, "", false, `onboard-auth-${id}`)}<strong>${esc(providerInfo(id).label)}</strong><span class="${loggedIn ? "integration-good" : "muted"}">${loggedIn ? "已登录 ✓" : !installed ? "未安装" : "未登录"}</span>${installed && !loggedIn ? onboardingButton("登录", "login", false, `data-target="${id}"`) : ""}</div>`;
    }).join("");
    onboardingPage(`<div class="onboard-eyebrow">连接你的模型</div><h1>连接模型</h1><p class="onboard-lead">登录已有订阅，或添加服务商代理端。</p><section class="proxy-detail-block onboard-models"><h3>① 订阅登录</h3>${rows}</section><section class="proxy-detail-block"><h3>服务商代理端</h3><p class="onboard-lead">使用其他服务商的地址、Key 和模型。</p>${onboardingButton("新增服务商代理端", "add")}</section>${onboardingFooter("之后也可在设置中继续配置。", onboardingButton("跳过", "finish") + onboardingButton("开始使用 Clef", "finish", true))}`, 2);
  }
  function onboardingDots(data) {
    const pending = Object.entries(data.targets).some(([id, entry]) => onboardingAvailable(id, entry) && (!entry.enabled || entry.needsRepair));
    for (const id of ["onboarding-settings-dot", "onboarding-mcp-dot"]) $(id)?.classList.toggle("hidden", !pending);
  }
  async function updateOnboardingPrompt(data) {
    onboardingData = data; onboardingDots(data);
    if (onboardingView || !state.settings.onboarding?.completedAt) return;
    const prompted = state.settings.onboarding.promptedTargets || [];
    const target = Object.entries(data.targets).find(([id, entry]) => !prompted.includes(id) && onboardingAvailable(id, entry) && (!entry.enabled || entry.needsRepair));
    if (!target) return;
    await saveOnboarding({ promptedTargets: [...prompted, target[0]] });
    $("onboarding-toast").classList.remove("hidden");
    $("onboarding-toast").innerHTML = `<span>检测到 ${esc(target[1].label)}，接入 Clef？</span>${onboardingButton("接入", "prompt-connect", true, `data-target="${target[0]}"`)}<button type="button" class="icon-btn" data-onboarding="dismiss" aria-label="关闭提示">×</button>`;
  }
  async function checkOnboardingPrompt() {
    if (onboardingChecking || onboardingView) return;
    onboardingChecking = true;
    try { await updateOnboardingPrompt(await onboardingFetch("/api/integrations?all=1")); } catch {}
    finally { onboardingChecking = false; }
  }
  async function finishOnboarding() {
    const seen = Object.entries(onboardingData?.targets || {}).filter(([id, entry]) => onboardingAvailable(id, entry)).map(([id]) => id);
    await saveOnboarding({ completedAt: Date.now(), promptedTargets: [...new Set([...(state.settings.onboarding?.promptedTargets || []), ...seen])] });
    onboardingView = ""; $("onboarding").classList.add("hidden");
    if (onboardingData) onboardingDots(onboardingData);
  }
  async function initializeOnboarding() {
    window.addEventListener("focus", () => { if (onboardingView === "models") void loadCliAuth({ force: true, all: true }).then(() => { if (onboardingView === "models") renderOnboardingModels(); }); else void checkOnboardingPrompt(); });
    const stored = state.settings.onboarding;
    if (stored && !stored.completedAt && !stored.integrationSkippedAt) { await scanOnboarding(onboardingFetch("/api/integrations?all=1")); return; }
    try {
      const data = await onboardingFetch("/api/integrations?all=1");
      onboardingData = data;
      if (!stored && !Object.values(data.targets).some((entry) => entry.enabled)) { await scanOnboarding(Promise.resolve(data)); return; }
      if (!stored || !stored.completedAt) { await finishOnboarding(); }
      await updateOnboardingPrompt(data);
    } catch {}
  }
  document.addEventListener("change", (event) => {
    const id = event.target.dataset.onboardingSelect;
    if (id) { event.target.checked ? onboardingSelected.add(id) : onboardingSelected.delete(id); renderOnboardingClients(); }
  });
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-onboarding]");
    if (!button || button.disabled) return;
    const action = button.dataset.onboarding;
    try {
      if (action === "connect") await connectOnboarding(button.dataset.target);
      if (action === "rescan") await scanOnboarding(onboardingFetch("/api/integrations?all=1"));
      if (action === "skip") { await saveOnboarding({ integrationSkippedAt: Date.now() }); if (onboardingData) onboardingDots(onboardingData); renderOnboardingModels(); }
      if (action === "models") renderOnboardingModels();
      if (action === "login") await launchCliAuthFlow(button.dataset.target);
      if (["finish", "add"].includes(action)) { await finishOnboarding(); if (action === "add") { $("btn-bridge-info").click(); applySettingsTab("providers"); $("btn-add-custom-provider").click(); } }
      if (action === "dismiss") $("onboarding-toast").classList.add("hidden");
      if (action === "prompt-connect") {
        button.disabled = true;
        await cliRequest("/api/integrations/toggle", { target: button.dataset.target, enabled: true });
        $("onboarding-toast").classList.add("hidden"); await checkOnboardingPrompt();
      }
    } catch (error) {
      button.disabled = false;
      if (onboardingView) $("onboarding-error").textContent = error.message;
      else desktopFeedback(error.message);
    }
  });

  // ==================== EVENTS ====================

  $("input-search").addEventListener("input", (e) => {
    state.search = e.target.value || "";
    if (conversationSearch) conversationSearch.change(state.search);
    else renderListView();
  });

  $("btn-bridge-info").addEventListener("click", () => {
    rememberSessionView();
    if (!$("settings-providers-body").children.length && state.installProviders.length) {
      settingsProviderIds().forEach((id) => { state.cliChecking.add(id); state.cliLatestChecking.add(id); });
      state.cliDetectAll = { ids: settingsProviderIds() }; renderSettingsProviders();
    }
    if (state.canvas !== "settings") state.settingsReturnCanvas = state.canvas;
    state.canvas = state.canvas === "settings" ? state.settingsReturnCanvas : "settings";
    render();
    if (state.canvas === "settings") loadBridgeInfo();
  });

  $("btn-close-settings").addEventListener("click", () => {
    if (state.settingsReturnCanvas === "new") { void showNewSession(); return; }
    state.canvas = "detail";
    render();
  });

  $("btn-settings-back").addEventListener("click", backToList);
  $("btn-new-back").addEventListener("click", backToList);
  $("btn-add-custom-provider").addEventListener("click", () => {
    const draftKey = crypto.randomUUID(), wrap = document.createElement("div");
    wrap.innerHTML = renderCustomProvider({}, draftKey);
    const card = wrap.firstElementChild;
    if (card) { $("settings-custom-providers-body").appendChild(card); markSettingsDirty(card); applySettingsTab(draftKey); renderCliOverview(); }
  });
  $("settings-nav")?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-settings-tab]");
    if (btn?.dataset.settingsTab) applySettingsTab(btn.dataset.settingsTab);
  });
  $("btn-reset-settings")?.addEventListener("click", () => {
    const card = settingsDetailCard(), key = state.settingsDetail;
    if (card?.classList.contains("custom-provider-card")) {
      const saved = state.settings.customProviders.find((p) => p.id === key);
      if (saved) { const wrapper = document.createElement("div"); wrapper.innerHTML = renderCustomProvider(saved); card.replaceWith(wrapper.firstElementChild); }
      else { card.remove(); state.settingsDetail = ""; }
    } else if (card) {
      const wrapper = document.createElement("div"); wrapper.innerHTML = renderExecutorCard(key); card.replaceWith(wrapper.firstElementChild);
    }
    applySettingsTab("providers"); renderCliOverview(); updateSettingsSaveState();
    desktopFeedback("已重置未保存的修改");
  });
  function updateZoneNotice(card) {
    for (const profile of card.querySelectorAll(".named-profile")) {
      const permission = profile.querySelector('[data-zone-field="permissionMode"]')?.value;
      for (const seg of profile.querySelectorAll(".perm-seg[data-permission]")) { seg.classList.toggle("active", seg.dataset.permission === permission); seg.setAttribute("aria-checked", String(seg.dataset.permission === permission)); }
      profile.querySelector("[data-profile-label]").textContent = profile.querySelector('[data-profile-field="alias"]').value || "未命名配置";
      const current = collectPreset(profile);
      profile.querySelector(".profile-model-summary").textContent = `${current.model || "跟随 CLI 默认"} · ${current.effort || "跟随强度"}`;
    }
    const authSel = card.querySelector('[data-zone-field="authMode"]');
    if (authSel) {
      for (const opt of card.querySelectorAll(".auth-mode-card[data-auth-mode]")) {
        const selected = opt.dataset.authMode === authSel.value;
        opt.classList.toggle("selected", selected); opt.setAttribute("aria-pressed", String(selected));
      }
      card.querySelector("[data-env-source]")?.classList.toggle("hidden", authSel.value === "oauth");
    }
    if (card.classList.contains("custom-provider-card")) updateCustomProvider(card);
  }
  function settingsDetailCard() { return [...document.querySelectorAll(".provider-zone-card[data-zone]")].find((card) => card.dataset.zone === state.settingsDetail); }
  function hasSettingsEdits() { return Boolean(state.generalSettingsDirty || [...document.querySelectorAll(".provider-zone-card[data-zone]")].some((card) => card.dataset.dirty === "true")); }
  function updateSettingsSaveState() {
    const card = settingsDetailCard(), activeDirty = card?.dataset.dirty === "true" || state.generalSettingsDirty;
    state.settingsDirty = hasSettingsEdits();
    $("settings-global-dirty").textContent = state.settingsDirty ? "有未保存更改" : "";
    $("settings-dirty-state").textContent = activeDirty ? "有未保存更改" : "详细配置修改后保存";
    $("cli-detail-save-status").textContent = activeDirty ? "有未保存更改" : card?.dataset.saved === "true" ? "已保存 ✓" : "";
    $("cli-detail-save-status").classList.toggle("is-dirty", Boolean(activeDirty));
  }
  function markSettingsDirty(card) { if (card) { card.dataset.dirty = "true"; card.dataset.saved = ""; } else state.generalSettingsDirty = true; updateSettingsSaveState(); }
  function refreshCardModelChoices(card) {
    const models = collectProviderModels(card), key = card.dataset.zone, provider = card.dataset.driver;
    for (const select of card.querySelectorAll("[data-model-map]")) {
      const value = select.value, ids = [...new Set([...models.map((model) => model.id), value].filter(Boolean))];
      select.innerHTML = '<option value="">留空 · 使用主模型</option>' + ids.map((id) => `<option value="${esc(id)}">${esc(id)}</option>`).join("");
      select.value = value;
    }
    for (const node of card.querySelectorAll(".named-profile")) {
      const current = collectPreset(node), known = !current.model || models.some((m) => m.id === current.model), select = node.querySelector("[data-model-select]");
      select.innerHTML = `<option value="">跟随 CLI 默认</option>${models.map((m) => `<option value="${esc(m.id)}">${esc(m.label || m.id)}</option>`).join("")}<option value="__custom__">自定义模型…</option>`;
      select.value = known ? current.model : "__custom__";
      const input = node.querySelector("[data-model-custom]"); input.classList.toggle("hidden", known); input.value = known ? "" : current.model;
      const effort = node.querySelector("[data-effort-select]"), levels = ["", ...(models.find((m) => m.id === current.model)?.efforts || []), current.effort];
      effort.innerHTML = [...new Set(levels)].map((v) => `<option value="${esc(v)}">${esc(v || "跟随 CLI 默认")}</option>`).join(""); effort.value = current.effort;
    }
  }
  function validateProfileAliases(card) {
    const aliases = new Set();
    for (const node of card.querySelectorAll(".named-profile")) {
      const input = node.querySelector('[data-profile-field="alias"]'), alias = input.value.replace(/\s/gu, "").toLowerCase();
      const error = !alias ? "请输入配置别名" : aliases.has(alias) ? "同一执行端的配置别名不能重复" : "";
      input.setAttribute("aria-invalid", String(Boolean(error)));
      node.querySelector("[data-profile-error]").textContent = error;
      if (error) { node.open = true; input.scrollIntoView({ block: "nearest" }); input.focus({ preventScroll: true }); throw new Error(error); }
      aliases.add(alias);
    }
  }
  async function toggleProxyProvider(id, button) {
    const card = [...$("settings-custom-providers-body").querySelectorAll(".custom-provider-card")].find((p) => p.dataset.zone === id);
    if (!card) return;
    const enabled = card.dataset.enabled === "false";
    if (card.dataset.draft === "true") { card.dataset.enabled = String(enabled); markSettingsDirty(card); }
    else {
      button.disabled = true;
      try {
        const data = await cliRequest("/api/settings", { customProviders: state.settings.customProviders.map((p) => ({ ...savedCustomPayload(p), ...(p.id === id ? { enabled } : {}) })) });
        state.settings = data.settings; card.dataset.enabled = String(enabled); populateProviderChoices(); desktopFeedback("已保存 ✓");
      } finally { button.disabled = false; }
    }
    applySettingsTab(state.settingsTab); renderCliOverview();
  }
  async function removeProxyProvider(id) {
    const card = [...$("settings-custom-providers-body").querySelectorAll(".custom-provider-card")].find((p) => p.dataset.zone === id);
    if (!card) return;
    if (card.dataset.draft !== "true") {
      const data = await cliRequest("/api/settings", { customProviders: state.settings.customProviders.filter((p) => p.id !== id).map(savedCustomPayload) });
      state.settings = data.settings; populateProviderChoices();
    }
    card.remove(); state.settingsDetail = ""; applySettingsTab("providers"); renderCliOverview(); updateSettingsSaveState();
  }
  async function handleZoneClick(event) {
    const card = event.target.closest(".provider-zone-card"), button = event.target.closest("[data-action]");
    if (!card || !button) return;
    const action = button.dataset.action;
    if (action === "add-model-profile") {
      const profiles = collectModelProfiles(card), aliases = new Set(profiles.map((p) => p.alias.replace(/\s/gu, "").toLowerCase()));
      let n = 1; while (aliases.has(`新配置 ${n}`.replace(/\s/g, ""))) n++;
      const source = profiles.find((p) => p.id === "default"), profile = { ...source, id: crypto.randomUUID(), alias: `新配置 ${n}`, guardrails: { ...source.guardrails } };
      const cfg = { id: card.dataset.customId, runMode: card.querySelector('[data-custom-field="runMode"]')?.value || "cli" };
      const wrapper = document.createElement("div"); wrapper.innerHTML = presetFields(card.dataset.zone, card.dataset.driver, cfg, profile, true);
      card.querySelector("[data-model-profiles]").appendChild(wrapper.firstElementChild);
      if (card.classList.contains("custom-provider-card")) refreshCardModelChoices(card);
      markSettingsDirty(card); return;
    }
    if (action === "delete-model-profile") { event.preventDefault(); button.closest(".named-profile").remove(); markSettingsDirty(card); return; }
    if (action === "toggle-provider-key") { const input = card.querySelector('[data-custom-field="apiKey"]'); input.type = input.type === "password" ? "text" : "password"; button.setAttribute("aria-label", `${input.type === "password" ? "显示" : "隐藏"}本次输入的 API Key`); return; }
    if (action === "add-provider-model") {
      const wrapper = document.createElement("tbody"); wrapper.innerHTML = providerModelRow();
      card.querySelector("[data-provider-models]").appendChild(wrapper.firstElementChild); markSettingsDirty(card); return;
    }
    if (action === "delete-provider-model") { button.closest(".provider-model-row").remove(); refreshCardModelChoices(card); markSettingsDirty(card); return; }
    if (action === "remove-custom-provider") { await removeProxyProvider(card.dataset.zone); return; }
    if (action === "pick-zone-permission") {
      button.closest(".named-profile").querySelector('[data-zone-field="permissionMode"]').value = button.dataset.permission;
      updateZoneNotice(card); markSettingsDirty(card); return;
    }
    if (action === "pick-auth-mode") { card.querySelector('[data-zone-field="authMode"]').value = button.dataset.authMode; updateZoneNotice(card); markSettingsDirty(card); return; }
    if (action === "launch-cli-auth") { await launchCliAuthFlow(button.dataset.provider); return; }
    if (action === "test-custom-provider" || action === "test-provider-model") {
      const row = button.closest(".provider-model-row");
      const result = row ? row.querySelector("[data-model-proof]") : card.querySelector("[data-custom-test-result]");
      const revision = card.dataset.configRevision;
      button.disabled = true; result.textContent = "测试中…";
      try {
        const config = collectCustomProvider(card, true, Boolean(row));
        if (row) {
          const model = row.querySelector('[data-model-field="id"]').value.trim();
          if (!model) throw new Error("请先填写实际模型 ID");
          config.modelProfiles = config.modelProfiles.map(p => p.id === "default" ? { ...p, model } : p);
        }
        const response = await apiPost("/api/provider/test", { provider: config }), data = await response.json();
        if (card.dataset.configRevision !== revision) { result.textContent = "配置已更改，请重新测试"; return; }
        result.dataset.testedAt = String(data.testedAtMs || Date.now()); result.dataset.ok = String(data.ok);
        result.classList.toggle("failed", !data.ok);
        result.textContent = data.ok ? (row ? "对话已验证" : `✓ ${data.model || ""} 对话已验证 · ${data.durationMs}ms`) : data.error || "连接失败";
        if (!row) for (const modelRow of card.querySelectorAll(".provider-model-row")) {
          if (modelRow.querySelector('[data-model-field="id"]').value === data.model) modelRow.querySelector("[data-model-proof]").textContent = data.ok ? "对话已验证" : result.textContent;
        }
      } catch (error) { result.textContent = error.message; } finally { button.disabled = false; }
      return;
    }
    if (action === "refresh-zone-models") {
      button.disabled = true;
      try {
        if (card.classList.contains("custom-provider-card")) {
          const revision = card.dataset.configRevision;
          const config = collectCustomProvider(card, true, true), response = await apiPost("/api/provider/models", { provider: config }), data = await response.json();
          if (card.dataset.configRevision !== revision) return;
          if (!response.ok || !data.ok) throw new Error(data.error || "模型拉取失败");
          const ids = new Set(config.models.map((m) => m.id));
          for (const model of data.models) if (!ids.has(model.id)) {
            const wrapper = document.createElement("tbody"); wrapper.innerHTML = providerModelRow(model); card.querySelector("[data-provider-models]").appendChild(wrapper.firstElementChild); ids.add(model.id);
          }
          const visible = new Set(data.models.map(m => m.id));
          for (const row of card.querySelectorAll(".provider-model-row")) {
            const proof = row.querySelector("[data-model-proof]");
            if (proof.textContent !== "对话已验证") proof.textContent = visible.has(row.querySelector('[data-model-field="id"]').value) ? "目录可见" : "已配置";
          }
          refreshCardModelChoices(card); markSettingsDirty(card);
        } else { await loadModelCatalog({ provider: card.dataset.driver }, true); syncModelDropdownsFromCatalog(); }
      } catch (error) { desktopFeedback(error.message); } finally { button.disabled = false; }
      return;
    }
    if (action === "proxy-test") {
      const result = card.querySelector("[data-proxy-result]"); button.disabled = true; result.textContent = "测试中…";
      try { const data = await cliRequest("/api/proxy-test", { proxyGuard: collectProxyGuard(card) }); result.textContent = `代理可达 · 出口 ${data.region || "未知"}`; }
      catch (error) { result.textContent = error.message; } finally { button.disabled = false; }
    }
  }
  function handleZoneChange(event) {
    const card = event.target.closest(".provider-zone-card"); if (!card) return;
    markSettingsDirty(card);
    if (event.target.matches('[data-custom-field="protocol"]')) {
      const drivers = compatibleDrivers(event.target.value), select = card.querySelector('[data-custom-field="defaultDriver"]'), previous = select.value;
      select.innerHTML = drivers.length ? providerOptions(drivers, previous) : `<option value="">${esc(driverUnavailable(event.target.value))}</option>`;
      select.value = drivers.includes(previous) ? previous : drivers[0] || "";
    }
    if (card.classList.contains("custom-provider-card")) {
      card.dataset.configRevision = String(Number(card.dataset.configRevision || 0) + 1);
      card.dataset.driver = card.querySelector('[data-custom-field="defaultDriver"]').value;
      if (event.target.matches('[data-custom-field="baseUrl"], [data-custom-field="protocol"], [data-custom-field="credentialType"], [data-custom-field="apiKey"], [data-custom-field="runMode"], [data-custom-field="defaultDriver"]')) {
        for (const proof of card.querySelectorAll("[data-model-proof]")) proof.textContent = "已配置";
        delete state.modelCatalog[card.dataset.zone];
        card.querySelector("[data-custom-test-result]").textContent = "";
      }
      if (event.target.matches('[data-model-field="id"]')) event.target.closest("tr").querySelector("[data-model-proof]").textContent = "已配置";
      if (event.target.closest(".provider-model-row")) refreshCardModelChoices(card);
    }
    if (event.target.matches("[data-model-select]")) {
      const preset = event.target.closest(".model-preset"), custom = event.target.value === "__custom__", input = preset.querySelector("[data-model-custom]");
      input.classList.toggle("hidden", !custom); if (!custom) input.value = "";
      fillEfforts(preset.querySelector("[data-effort-select]"), card.dataset.zone, card.dataset.driver, custom ? input.value : event.target.value);
    }
    updateZoneNotice(card);
  }
  $("settings-pane-general").addEventListener("input", () => markSettingsDirty());
  $("settings-custom-providers-body").addEventListener("dragstart", (event) => {
    if (!event.target.closest(".model-drag-handle")) return;
    const row = event.target.closest(".provider-model-row"); event.dataTransfer.setData("text/plain", row.dataset.modelKey); event.dataTransfer.effectAllowed = "move";
  });
  $("settings-custom-providers-body").addEventListener("dragover", (event) => { if (event.target.closest("[data-provider-models]")) event.preventDefault(); });
  $("settings-custom-providers-body").addEventListener("drop", (event) => {
    const body = event.target.closest("[data-provider-models]"); if (!body) return;
    const row = [...body.querySelectorAll(".provider-model-row")].find((n) => n.dataset.modelKey === event.dataTransfer.getData("text/plain")); if (!row) return;
    event.preventDefault(); const target = event.target.closest(".provider-model-row");
    if (row !== target) body.insertBefore(row, target || null);
    const card = body.closest(".custom-provider-card"); markSettingsDirty(card); refreshCardModelChoices(card);
  });
  for (const id of ["settings-providers-body", "settings-custom-providers-body"]) {
    $(id).addEventListener("click", handleZoneClick);
    $(id).addEventListener("change", handleZoneChange);
    $(id).addEventListener("input", handleZoneChange);
  }
  $("btn-save-settings").addEventListener("click", saveSettingsFromUI);
  $("btn-save-general").addEventListener("click", saveSettingsFromUI);
  $("btn-clear-history-settings").addEventListener("click", () => {
    const btn = $("btn-clear-history-settings");
    const defaultText = "清理已结束桥接历史";
    if (!btn.classList.contains("confirming")) {
      btn.classList.add("confirming");
      btn.textContent = "确认清理已结束历史?";
      clearTimeout(btn._resetTimer);
      btn._resetTimer = setTimeout(() => {
        btn.classList.remove("confirming");
        btn.textContent = defaultText;
      }, 3500);
      return;
    }
    clearTimeout(btn._resetTimer);
    executeClearHistory(btn, defaultText);
  });

  $("btn-refresh-log").addEventListener("click", () => {
    if (state.selectedId) fetchLogs(state.selectedId);
  });

  $("btn-copy-log").addEventListener("click", () => {
    if (!state.logText || !navigator.clipboard) return;
    navigator.clipboard.writeText(state.logText).then(() => {
      const btn = $("btn-copy-log");
      btn.textContent = "已复制";
      setTimeout(() => { btn.textContent = "复制日志"; }, 1200);
    }).catch(() => {});
  });

  $("btn-close-log").addEventListener("click", () => {
    state.logDrawerOpen = false;
    $("log-drawer").classList.add("hidden");
    render();
  });

  $("composer-input").addEventListener("input", () => {
    const session = getSelectedSession();
    if (session) { const draft = composerDraft(session); draft.prompt = $("composer-input").value; draft.historyIndex = null; }
    resizeComposer(); if (session) renderComposerControls(session);
  });
  async function sendReply(prompt, { permissionMode, sourceBtn = null, clearInput = false, immediate = false, queue = false, type = "send", retryOf, retryTurnId, attachments: suppliedAttachments, sessionId = state.selectedId } = {}) {
    if (Date.now() < (state.stopCooldown[sessionId] || 0)) return;
    const sel = getSessionById(sessionId) || getSelectedSession();
    if (!sel || sel.readonlyNative || sel.legacy) return;
    const draft = composerDraft(sel);
    if (clearInput && Attachments.busy(draft)) return;
    const attachments = [...(suppliedAttachments || (type === "send" || type === "delegate" ? draft.attachments : []))];
    const mention = type === "send" && mentionedPrompt(prompt, clearInput ? draft.route : undefined);
    const text = composerMenus.annotate(mention ? mention.prompt : String(prompt || "").trim(), clearInput ? draft : null);
    if (type === "send" && !text && !attachments.length && !retryTurnId) return;
    if (mention) type = "delegate";
    if (state.selectedId === sessionId) state.detailTurnId = "";
    const options = collectComposerOptions(sel), optionsStamp = JSON.stringify(draft.options), clientMessageId = crypto.randomUUID();
    if (permissionMode) options.permissionMode = permissionMode;
    const inject = type === "send" && isBusySession(sel) && sel.capabilities?.steering === "inject" && !queue && !immediate;
    const pending = { inject, injectTurnId: sel.activeTurnId, clientMessageId, sessionId, commandType: type, userMessage: text, attachments, status: "pending", deliveryStatus: "local", queued: type === "send" && isBusySession(sel) && !inject, startedAtMs: Date.now(), retryOf,
      permissionOverrideOnce: Boolean(retryTurnId), retryTurnId, resumeQueue: type === "resume" && sel.queuedMessages?.some((item) => item.queued !== false) };
    if (mention) pending.delegation = mention.target;
    if (retryOf) delete state.pendingCommands[retryOf];
    state.pendingCommands[clientMessageId] = pending;
    if (clearInput) {
      draft.attachments = []; draft.attachmentCountError = false; draft.references = []; draft.route = null; draft.prompt = "";
      if (state.selectedId === sessionId) { composerMenus.hideCompletion(); $("composer-input").value = ""; resizeComposer(); }
    }
    if (sourceBtn) sourceBtn.disabled = true;
    state.autoFollow = true; showComposerMsg(""); render();
    try {
      const response = await apiPost("/api/sessions/command", { sessionId, clientMessageId, type, prompt: text, attachments, immediate, ...(queue ? { queue: true } : {}), ...(mention ? { delegation: mention.target } : {}), retryOf, retryTurnId, ...options });
      const data = await response.json();
      if (!response.ok || !data.ok) throw Object.assign(Error(data.error || "命令提交失败"), { rejected: true });
      pending.deliveryStatus = "accepted";
      if (!retryTurnId && JSON.stringify(draft.options) === optionsStamp) draft.pending = false;
      if (!state.streamConnected) { state.detailEtag = state.listEtag = ""; void poll(true); }
    } catch (error) { pending.status = error.rejected ? "rejected" : "unknown"; pending.queued = false; pending.error = error.rejected ? error.message : `投递未确认，不会自动重发：${error.message}`; if (pending.resumeQueue) { delete state.pendingCommands[clientMessageId]; showComposerMsg(pending.error, "is-error"); } }
    finally { if (sourceBtn) sourceBtn.disabled = false; if (state.stopAfterAccept[sessionId]) { delete state.stopAfterAccept[sessionId]; void performStop(sessionId); } render(); }
  }
  async function stopSession(id = state.selectedId) {
    if (!id || Date.now() < (state.stopCooldown[id] || 0)) return;
    if (state.stopping[id] && Date.now() - state.stopping[id] < 10000) return;
    state.stopping[id] = Date.now(); setTimeout(() => render(), 10000); render();
    if (Object.values(state.pendingCommands).some((c) => c.sessionId === id && !c.queued && c.status === "pending" && c.deliveryStatus === "local")) { state.stopAfterAccept[id] = true; return; }
    await performStop(id);
  }
  async function performStop(id) {
    try {
      const response = await apiPost("/api/sessions/command", { sessionId: id, clientMessageId: crypto.randomUUID(), type: "stop" });
      const result = await response.json(); if (!response.ok || !result.ok) throw Error(result.error || "停止失败");
      if (!state.streamConnected) { state.detailEtag = state.listEtag = ""; await poll(true); }
    } catch (error) { delete state.stopping[id]; showComposerMsg(error.message, "is-error"); render(); }
  }
  $("composer-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (composerMenus.submit("composer-input")) return;
    const action = composerAction(getSelectedSession());
    if (action.disabled) return;
    if (action.type === "stop") await stopSession();
    else if (action.type === "resume") await sendReply("", { type: "resume" });
    else await sendReply($("composer-input").value, { clearInput: true });
  });
  $("btn-child-takeover").addEventListener("click", () => {
    const { sessionId } = getSelectedSession();
    const taken = state.childTakeovers.delete(sessionId);
    if (!taken) state.childTakeovers.add(sessionId);
    else { composerMenus.hideCompletion(); state.composerMenu = ""; }
    try { globalThis.localStorage?.setItem("clef.childTakeovers", JSON.stringify([...state.childTakeovers])); } catch {}
    render();
    if (!taken) { resizeComposer(); $("composer-input").focus(); }
  });

  $("detail-scroll").addEventListener("scroll", () => {
    const el = $("detail-scroll");
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 44;
    state.autoFollow = atBottom;
    $("btn-jump-bottom").classList.toggle("hidden", atBottom);
    updateActiveRailTick();
    const session = getSelectedSession();
    if (session && state.viewMode === "single") { const draft = composerDraft(session); draft.scrollTop = el.scrollTop; draft.autoFollow = atBottom; }
  });

  $("btn-jump-bottom").addEventListener("click", () => { state.autoFollow = true; scrollToBottom(true); });
  $("btn-session-search").addEventListener("click", openSessionSearch);
  $("btn-search-close").addEventListener("click", closeSessionSearch);
  $("btn-search-prev").addEventListener("click", () => moveSessionSearch(-1));
  $("btn-search-next").addEventListener("click", () => moveSessionSearch(1));
  $("session-search-input").addEventListener("input", runSessionSearch);
  $("session-search-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); moveSessionSearch(e.shiftKey ? -1 : 1); }
  });
  $("composer-input").addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (composerEfficiency(e)) return;
    if (e.key === "Escape" && isBusySession(getSelectedSession())) { e.preventDefault(); e.stopPropagation(); void stopSession(); return; }
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    const draft = getSelectedSession() && composerDraft(getSelectedSession());
    if ((e.metaKey || e.ctrlKey) && isBusySession(getSelectedSession()) && ($("composer-input").value.trim() || draft?.attachments.length || draft?.references?.length)) {
      if (!composerMenus.submit("composer-input")) void sendReply($("composer-input").value, { clearInput: true, ...(getSelectedSession()?.capabilities?.steering === "inject" ? { queue: true } : { immediate: true }) });
    }
    else $("composer-form").requestSubmit();
  });
  $("btn-back").addEventListener("click", backToList);
  $("btn-switcher").addEventListener("click", (e) => {
    e.stopPropagation();
    state.menuOpen = !state.menuOpen;
    renderSwitcherDropdown();
    if (state.menuOpen) pollList(false);
  });
  $("btn-list-refresh").addEventListener("click", () => {
    state.listEtag = "";
    state.detailEtag = "";
    poll(true);
    if (state.canvas === "settings") loadBridgeInfo({ refreshProviders: false });
  });

  let attachmentGallery = [], attachmentIndex = 0, attachmentOpener;
  function showAttachmentImage(index) {
    attachmentIndex = (index + attachmentGallery.length) % attachmentGallery.length;
    const image = attachmentGallery[attachmentIndex];
    openLightbox(image.fullSrc, image.caption, image.path, true);
  }
  $("btn-attachment-previous").onclick = () => showAttachmentImage(attachmentIndex - 1);
  $("btn-attachment-next").onclick = () => showAttachmentImage(attachmentIndex + 1);

  function openLightbox(src, caption, path, attachment = false) {
    const lb = $("image-lightbox");
    if (!lb || !src) return;
    $("lightbox-img").src = src;
    $("lightbox-caption").textContent = caption || "";
    $("attachment-gallery-controls").classList.toggle("hidden", !attachment || attachmentGallery.length < 2);
    $("attachment-gallery-count").textContent = attachment ? `${attachmentIndex + 1} / ${attachmentGallery.length}` : "";
    const cpBtn = $("btn-lightbox-copy");
    if (path && !attachment) {
      cpBtn.dataset.action = "copy";
      cpBtn.dataset.text = path;
      cpBtn.classList.remove("hidden");
    } else {
      cpBtn.classList.add("hidden");
    }
    for (const [id, action] of [["btn-lightbox-finder", "revealInFinder"], ["btn-lightbox-preview", "openWithPreview"]]) {
      const button = $(id);
      const local = path && !/^(https?:|data:)/i.test(path);
      button.textContent = action === "revealInFinder" ? (attachment ? "在 Finder 中显示" : "Finder 显示") : (attachment ? "用「预览」打开" : "系统预览");
      button.classList.toggle("hidden", !isDesktop || !local);
      button.onclick = () => desktopCall(action, { path });
    }
    const terminal = $("btn-lightbox-terminal");
    terminal.classList.toggle("hidden", attachment || !isDesktop || !getSelectedSession()?.nativeSessionId);
    terminal.onclick = () => desktopCall("openTerminal", { sessionId: state.selectedId });
    lb.classList.remove("hidden");
  }

  function closeLightbox() {
    const lb = $("image-lightbox");
    if (!lb) return;
    lb.classList.add("hidden");
    $("lightbox-img").removeAttribute("src");
    attachmentGallery = [];
    attachmentOpener?.focus({ preventScroll: true });
    attachmentOpener = null;
  }

  $("detail-stream").addEventListener(
    "error",
    (e) => {
      if (e.target && e.target.tagName === "IMG") {
        const wrap = e.target.closest(".md-img-wrap, .step-img-card, .user-img-item, .turn-image-preview");
        if (wrap) wrap.classList.add("is-broken");
      }
    },
    true
  );

  document.addEventListener("keydown", (e) => {
    if (!$("image-lightbox").classList.contains("hidden")) {
      if (e.key === "Escape") { e.preventDefault(); closeLightbox(); return; }
      if (attachmentGallery.length > 1 && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault(); showAttachmentImage(attachmentIndex + (e.key === "ArrowRight" ? 1 : -1)); return;
      }
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === "[" && state.canvas === "settings") { e.preventDefault(); navigateBack(); return; }
    if (e.key === "Escape") {
      if ($("session-export-dialog").open || $("export-location-dialog").open) return;
      if ($("cli-install-dialog").open) { e.preventDefault(); state.cliDialogOpen = false; renderCliDialog(); return; }
      const menu = e.target.closest?.(".cli-more[open],.vr-history[open],.hub-more[open]");
      if (menu) { e.preventDefault(); menu.open = false; menu.querySelector("summary").focus(); return; }
      if (state.canvas === "settings" && state.settingsDetail) { e.preventDefault(); state.settingsDetail = ""; applySettingsTab("providers"); renderCliOverview(); return; }
      if (!$("session-search-bar").classList.contains("hidden")) { e.preventDefault(); closeSessionSearch(); return; }
      if (state.canvas !== "detail") {
        state.canvas = "detail";
        render();
        return;
      }
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      const row = e.target.closest?.(".session-row");
      if (row && e.target === row) { e.preventDefault(); row.click(); }
    }
  });

  document.addEventListener("click", async (event) => {
    const button = event.target.closest('[data-action="resolve-approval"]');
    if (!button) return;
    event.preventDefault(); event.stopPropagation(); button.disabled = true;
    try {
      const response = await apiPost("/api/sessions/command", { sessionId: button.dataset.sessionId, clientMessageId: crypto.randomUUID(), type: "approve", approvalId: button.dataset.approvalId, decision: button.dataset.decision });
      const data = await response.json(); if (!response.ok || !data.ok) throw Error(data.error || "审批提交失败");
    } catch (error) { showComposerMsg(error.message, "is-error"); button.disabled = false; }
  });

  async function submitInteraction(form, cancel = false) {
    if (form.dataset.submitting) return;
    const answers = Object.create(null);
    if (!cancel) for (const field of form.querySelectorAll("[data-question-id],[data-form-field]")) {
      if (field.dataset.questionId) {
        const text = field.querySelector("[data-native-question-text]").value || field.querySelector("[data-native-question-option]")?.value || "";
        answers[field.dataset.questionId] = { answers: text ? [text] : [] };
      } else {
        const input = field.querySelector("input,select"); answers[field.dataset.formField] = field.dataset.fieldType === "boolean" ? input.checked : input.value;
      }
    }
    form.dataset.submitting = "true"; form.querySelectorAll("button").forEach((button) => button.disabled = true);
    try {
      const response = await apiPost("/api/sessions/command", { sessionId: form.dataset.sessionId, type: "respond", clientMessageId: crypto.randomUUID(), approvalId: form.dataset.approvalId, decision: cancel ? "cancel" : "submit", answers });
      const result = await response.json(); if (!response.ok || !result.ok) throw Error(result.error || "回答提交失败");
    } catch (error) { delete form.dataset.submitting; form.querySelectorAll("button").forEach((button) => button.disabled = false); form.querySelector(".interaction-error").textContent = error.message; }
  }
  document.addEventListener("submit", (event) => { if (!event.target.matches("[data-native-interaction]")) return; event.preventDefault(); void submitInteraction(event.target); });
  document.addEventListener("click", (event) => { const button = event.target.closest('[data-action="cancel-interaction"]'); if (button) { event.preventDefault(); void submitInteraction(button.closest("form"), true); } });
  document.addEventListener("toggle", (event) => {
    const detail = event.target;
    if (detail.matches?.(".turn-diff")) {
      const data = detail.querySelector(":scope > summary").dataset, key = `${data.sessionId}:${data.turnId}`;
      detail.open ? state.openDiffCards.add(key) : state.openDiffCards.delete(key);
    } else if (detail.matches?.(".file-diff")) {
      const key = detail.querySelector(":scope > summary").dataset.diffKey;
      detail.open ? state.openDiffFiles.add(key) : state.openDiffFiles.delete(key);
    }
  }, true);
  document.addEventListener("click", async (e) => {
    if (e.target.closest(".session-rename-input,[data-action=record-menu]")) return;
    const feature = e.target.closest('[data-action="turn-feature"]');
    if (feature) { e.preventDefault(); await runTurnFeature(feature.dataset.feature, feature.dataset.sessionId || state.selectedId, feature.dataset.turnId); return; }
    const fileDiff = e.target.closest('[data-action="toggle-file-diff"]');
    if (fileDiff) { e.preventDefault(); const key = fileDiff.dataset.diffKey, open = !state.openDiffFiles.has(key); open ? state.openDiffFiles.add(key) : state.openDiffFiles.delete(key); fileDiff.parentElement.open = open; return; }
    const fullDiff = e.target.closest('[data-action="toggle-full-diff"]');
    if (fullDiff) { const key = fullDiff.dataset.diffKey; state.expandedDiffs.has(key) ? state.expandedDiffs.delete(key) : state.expandedDiffs.add(key); render(); return; }
    const diff = e.target.closest('[data-action="load-turn-diff"]');
    if (diff) {
      e.preventDefault();
      const key = `${diff.dataset.sessionId}:${diff.dataset.turnId}`, open = !state.openDiffCards.has(key);
      open ? state.openDiffCards.add(key) : state.openDiffCards.delete(key); diff.parentElement.open = open;

      if (!state.diffCache[key]) { const response = await fetch(`/api/sessions/checkpoint?sessionId=${encodeURIComponent(diff.dataset.sessionId)}&turnId=${encodeURIComponent(diff.dataset.turnId)}`); const result = await response.json(); if (result.changes) { state.diffCache[key] = result.changes; render(); } }
      return;
    }
    const otherChoice = e.target.closest('[data-action="question-other"]');
    if (otherChoice) {
      const controls = otherChoice.closest(".question-choices"), form = controls.querySelector(".question-other-form");
      form.classList.toggle("hidden");
      otherChoice.setAttribute("aria-expanded", String(!form.classList.contains("hidden")));
      const key = `${controls.dataset.id}:${controls.dataset.questionTurn}`;
      if (form.classList.contains("hidden")) questionDrafts.delete(key);
      else { questionDrafts.set(key, { text: controls.querySelector("textarea").value || "" }); controls.querySelector("textarea").focus(); }
      return;
    }
    const questionChoice = e.target.closest('[data-question-choice], [data-action="question-submit-other"]');
    if (questionChoice) { void sendQuestionChoice(questionChoice); return; }
    const authRefresh = e.target.closest('[data-action="refresh-cli-auth"]');
    if (authRefresh?.dataset.provider) {
      authRefresh.disabled = true;
      void loadCliAuth({ force: true, provider: authRefresh.dataset.provider }).finally(() => { authRefresh.disabled = false; });
      return;
    }

    const hubAction = e.target.closest("[data-hub-action], [data-workspace-view]");
    if (hubAction && !(hubAction.dataset.hubAction === "attention" && e.target.closest("button,summary,a"))) { void handleHubAction(hubAction); return; }
    const commandButton = e.target.closest('[data-action="retry-command"],[data-action="restore-command"],[data-action="sandbox-retry"]');
    if (commandButton) {
      const session = withPendingMessages(getSessionById(commandButton.dataset.sessionId)), id = commandButton.dataset.clientMessageId;
      const turn = session?.turns?.find((t) => id ? t.clientMessageId === id : t.turnId === commandButton.dataset.turnId) || session?.turns?.flatMap((t) => t.injections || []).filter((item) => item.clientMessageId === id).map((item) => ({ userMessage: item.text, attachments: item.attachments, clientMessageId: item.clientMessageId }))[0];
      if (!turn) return;
      if (commandButton.dataset.action === "restore-command") {
        const draft = composerDraft(session);
        draft.prompt = turn.userMessage; draft.attachmentCountError = false;
        if (state.selectedId !== session.sessionId) selectSession(session.sessionId);
        draft.attachments = [...(turn.attachments || [])]; $("composer-input").value = turn.userMessage; resizeComposer(); $("composer-input").focus(); renderComposerControls(session);
      } else void sendReply(turn.userMessage, { sessionId: session.sessionId, attachments: turn.attachments, retryOf: id, retryTurnId: commandButton.dataset.action === "sandbox-retry" ? turn.turnId : turn.permissionOverrideOnce ? turn.retryTurnId || turn.turnId : undefined });
      return;
    }
    const queueButton = e.target.closest('[data-action="queue-send-now"],[data-action="queue-edit"],[data-action="queue-remove"],[data-action="queue-save"],[data-action="queue-cancel"]');
    if (queueButton) {
      const item = queueButton.closest(".queue-item"), targetId = item.dataset.queueId, sessionId = item.dataset.sessionId, action = queueButton.dataset.action;
      if (action === "queue-edit") state.queuedEdits[targetId] = withPendingMessages(getSessionById(sessionId)).queuedMessages.find((q) => q.id === targetId)?.prompt || "";
      else if (action === "queue-cancel") delete state.queuedEdits[targetId];
      else {
        const type = action === "queue-save" ? "queue-edit" : action;
        void apiPost("/api/sessions/command", { sessionId, clientMessageId: crypto.randomUUID(), type, targetId, ...(type === "queue-edit" ? { prompt: state.queuedEdits[targetId] } : {}) }).then((r) => r.json()).then((data) => {
          if (!data.ok) showComposerMsg(data.error || "队列操作失败", "is-error");
          else delete state.queuedEdits[targetId];
          if (!state.streamConnected) { state.detailEtag = ""; void poll(true); } render();
        }).catch((error) => showComposerMsg(error.message, "is-error"));
      }
      render(); return;
    }
    const worktreeAction = e.target.closest('[data-action="merge-worktree"], [data-action="discard-worktree"], [data-action="cleanup-worktree"]');
    if (worktreeAction) {
      void handleWorktreeAction(worktreeAction, worktreeAction.dataset.action === "merge-worktree" ? "merge" : "discard");
      return;
    }
    if (state.menuOpen && !e.target.closest(".switcher-wrap")) {
      state.menuOpen = false;
      renderSwitcherDropdown();
    }

    const sourceTab = e.target.closest(".source-tab[data-source]");
    if (sourceTab && sourceTab.dataset.source !== state.source) {
      state.source = sourceTab.dataset.source;
      saveSidebarFilters();
      state.listEtag = "";
      updateFilterUI();
      pollList(true);
      return;
    }
    const nativeButton = e.target.closest('[data-action="desktop-terminal"], [data-action="desktop-reveal"]');
    if (nativeButton) {
      if (nativeButton.dataset.action === "desktop-terminal") desktopCall("openTerminal", { sessionId: nativeButton.dataset.id });
      else desktopCall("revealInFinder", { path: nativeButton.dataset.path });
      return;
    }
    const integrationButton = e.target.closest('[data-action="toggle-integration"]');
    if (integrationButton) { toggleIntegration(integrationButton); return; }
    const loginButton = e.target.closest('[data-action="toggle-login"]');
    if (loginButton) {
      loginButton.disabled = true;
      desktopCall("setLaunchAtLogin", { enabled: loginButton.dataset.enabled !== "true" }).then(() => loadBridgeInfo({ refreshProviders: false }));
      return;
    }
    const checkUpdateBtn = e.target.closest('[data-action="check-update"]');
    if (checkUpdateBtn) { void triggerCheckUpdate(); return; }
    const applyUpdateBtn = e.target.closest('[data-action="apply-update"]');
    if (applyUpdateBtn) { void triggerApplyUpdate(); return; }
    const openUpdatesBtn = e.target.closest('[data-action="open-updates"]');
    if (openUpdatesBtn) { openUpdatesPanel({ check: false }); return; }

    if (e.target.closest('[data-action="pick-no-project"]')) { state.newNoProject = true; $("new-cwd").value = ""; void updateNewDirectory(); renderRecentCwds(); setNewMenu(); syncNewSessionAvailability(); return; }
    const recentCwdBtn = e.target.closest('[data-action="pick-recent-cwd"]');
    if (recentCwdBtn?.dataset.cwd) {
      state.newNoProject = false; $("new-cwd").value = recentCwdBtn.dataset.cwd;
      updateNewDirectory(); setNewMenu();
      return;
    }

    const mode = e.target.closest("[data-sidebar-mode]");
    if (mode && mode.dataset.sidebarMode !== state.sidebarLayout.mode) {
      state.sidebarLayout.mode = mode.dataset.sidebarMode;
      saveSidebarLayout();
      renderListView();
      return;
    }
    const projectToggle = e.target.closest('[data-action="toggle-sidebar-project"], [data-action="expand-sidebar-project"]');
    if (projectToggle) {
      const collapsing = projectToggle.dataset.action === "toggle-sidebar-project";
      const keys = collapsing ? state.sidebarLayout.collapsedProjects : state.expandedProjects;
      const key = projectToggle.dataset.projectKey;
      if (!keys.delete(key)) keys.add(key);
      if (collapsing) saveSidebarLayout();
      renderListView();
      return;
    }

    const historyViewBtn = e.target.closest('[data-action="toggle-history-view"]');
    if (historyViewBtn) {
      state.historyView = state.historyView === "compact" ? "detailed" : "compact";
      try { globalThis.localStorage?.setItem("clef.historyView", state.historyView); } catch {}
      renderListView();
      return;
    }

    const selectChainEl = e.target.closest('[data-action="select-chain"]');
    if (selectChainEl?.dataset.latestId) {
      selectSessionGroup(selectChainEl.dataset.latestId, selectChainEl.dataset.masterId, selectChainEl.dataset.runId);
      return;
    }

    const tab = e.target.closest(".scope-tab[data-scope]");
    if (tab && tab.dataset.scope !== state.scope) {
      state.scope = tab.dataset.scope;
      state.listEtag = "";
      updateFilterUI();
      pollList(true);
      return;
    }

    const stab = e.target.closest(".status-tab[data-status]");
    if (stab && stab.dataset.status !== state.statusFilter) {
      state.statusFilter = stab.dataset.status;
      saveSidebarFilters();
      renderListView();
      return;
    }

    const chip = e.target.closest(".filter-chip");
    if (chip && chip.dataset.provider !== state.provider) {
      state.provider = chip.dataset.provider;
      saveSidebarFilters();
      state.listEtag = "";
      updateFilterUI();
      pollList(true);
      return;
    }

    const clearBtn = e.target.closest('[data-action="clear-history"]');
    if (clearBtn) {
      e.stopPropagation();
      const cnt = Number(clearBtn.dataset.count || 0);
      const defaultText = "清理已完成";
      if (!clearBtn.classList.contains("confirming")) {
        clearBtn.classList.add("confirming");
        clearBtn.textContent = cnt ? `确认清理 ${cnt} 条?` : "确认清理?";
        clearTimeout(clearBtn._resetTimer);
        clearBtn._resetTimer = setTimeout(() => {
          clearBtn.classList.remove("confirming");
          clearBtn.textContent = defaultText;
        }, 3500);
        return;
      }
      clearTimeout(clearBtn._resetTimer);
      executeClearHistory(clearBtn, defaultText);
      return;
    }

    const delBtn = e.target.closest('[data-action="delete-session"]');
    if (delBtn?.dataset.id) {
      e.stopPropagation();
      const id = delBtn.dataset.id;
      const compact = delBtn.dataset.compact === "1";
      const confirmLabel = compact ? "确认?" : "确认删除?";
      const actionsWrap = delBtn.closest(".row-hover-actions");
      const original = delBtn._deleteOriginal ||= { html: delBtn.innerHTML, ariaLabel: delBtn.getAttribute("aria-label") };
      const restoreDelete = () => {
        delBtn.classList.remove("confirming");
        delBtn.innerHTML = original.html;
        if (original.ariaLabel === null) delBtn.removeAttribute("aria-label");
        else delBtn.setAttribute("aria-label", original.ariaLabel);
        delete delBtn._deleteOriginal;
        if (actionsWrap) actionsWrap.classList.remove("force-show");
      };
      if (!delBtn.classList.contains("confirming")) {
        delBtn.setAttribute("aria-label", `确认${original.ariaLabel || delBtn.textContent}`);
        delBtn.classList.add("confirming");
        delBtn.textContent = confirmLabel;
        if (actionsWrap) actionsWrap.classList.add("force-show");
        clearTimeout(delBtn._resetTimer);
        delBtn._resetTimer = setTimeout(restoreDelete, 3500);
        return;
      }
      clearTimeout(delBtn._resetTimer);
      delBtn.disabled = true;
      delBtn.textContent = "…";
      (isBridgeSession(getSessionById(id)) && !getSessionById(id)?.legacy
        ? management("session-delete", id, {}, "已删除会话记录 · 保留工作目录").then(() => ({ ok: true }))
        : apiPost(`/api/delete?id=${encodeURIComponent(id)}`))
        .then((r) => {
          if (!r.ok) throw new Error("delete failed");
          if (state.selectedId === id) {
            setPanes([]);
            state.selectedId = null;
            state.detailSession = null;
            state.detailEtag = "";
            state.logDrawerOpen = false;
            $("log-drawer").classList.add("hidden");
          }
          setPanes(state.livePanes.filter((pane) => pane.sessionId !== id));
          state.listEtag = "";
          render();
          pollList(true);
          if (state.canvas === "settings") loadBridgeInfo({ refreshProviders: false });
        })
        .catch(() => {
          delBtn.disabled = false;
          restoreDelete();
        });
      return;
    }

    const cp = e.target.closest('[data-action="copy"]');
    if (cp?.dataset.text) {
      e.stopPropagation();
      if (navigator.clipboard) {
        navigator.clipboard.writeText(cp.dataset.text).then(() => {
          const orig = cp.textContent;
          cp.textContent = "已复制";
          setTimeout(() => { cp.textContent = orig; }, 1200);
        }).catch(() => {});
      }
      return;
    }

    const logBtn = e.target.closest('[data-action="toggle-logs"]');
    if (logBtn) {
      state.logDrawerOpen = !state.logDrawerOpen;
      $("log-drawer").classList.toggle("hidden", !state.logDrawerOpen);
      if (state.logDrawerOpen && state.selectedId) fetchLogs(state.selectedId);
      render();
      return;
    }

    const qr = e.target.closest('[data-action="quick-reply"]');
    if (qr?.dataset.reply) {
      void sendReply(qr.dataset.reply, {
        permissionMode: qr.dataset.permissionMode || undefined,
        sourceBtn: qr,
      });
      return;
    }

    const zm = e.target.closest('[data-action="zoom-image"]');
    if (zm?.dataset.fullSrc) {
      e.stopPropagation();
      const grid = zm.closest(".attachment-image-grid");
      if (grid) {
        const buttons = [...grid.querySelectorAll("[data-attachment-image]")];
        attachmentGallery = buttons.map((button) => ({ ...button.dataset }));
        attachmentOpener = zm;
        showAttachmentImage(buttons.indexOf(zm));
        $("btn-lightbox-close").focus();
      } else openLightbox(zm.dataset.fullSrc, zm.dataset.caption || "", zm.dataset.path || "");
      return;
    }

    if (e.target.closest('[data-action="close-lightbox"]')) {
      closeLightbox();
      return;
    }

    const jt = e.target.closest('[data-action="jump-turn"]');
    if (jt?.dataset.target) {
      const target = $("detail-stream").querySelector(`.turn-group[data-block-key="${CSS.escape(jt.dataset.target)}"]`);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    const pt = e.target.closest('[data-action="toggle-prompt"]');
    if (pt?.dataset.promptKey) {
      const k = pt.dataset.promptKey;
      state.expandedPrompts.has(k) ? state.expandedPrompts.delete(k) : state.expandedPrompts.add(k);
      invalidatePanes();
      render();
      return;
    }

    const tt = e.target.closest('[data-action="toggle-turn"]');
    if (tt?.dataset.turnKey) {
      const k = tt.dataset.turnKey;
      state.expandedTurns.has(k) ? state.expandedTurns.delete(k) : state.expandedTurns.add(k);
      invalidatePanes();
      render();
      return;
    }

    const gt = e.target.closest('[data-action="toggle-group"]');
    if (gt?.dataset.groupKey) {
      const k = gt.dataset.groupKey;
      state.expandedGroups.has(k) ? state.expandedGroups.delete(k) : state.expandedGroups.add(k);
      invalidatePanes();
      render();
      return;
    }

    const at = e.target.closest('[data-action="toggle-action"]');
    if (at?.dataset.key) {
      const k = at.dataset.key;
      state.expandedActions.has(k) ? state.expandedActions.delete(k) : state.expandedActions.add(k);
      invalidatePanes();
      render();
      return;
    }

    const metaMoreBtn = e.target.closest('[data-action="toggle-meta-more"]');
    if (metaMoreBtn) {
      e.stopPropagation();
      state.metaMoreOpen = !state.metaMoreOpen;
      render();
      return;
    }
    if (state.metaMoreOpen && !e.target.closest(".meta-more-wrap")) {
      state.metaMoreOpen = false;
      render();
    }
    const exportButton = e.target.closest('[data-action="export-session"]');
    if (exportButton) {
      const session = getSessionById(exportButton.dataset.id);
      state.metaMoreOpen = false;
      render();
      if (session) standaloneFiles?.showSessionExport(session);
      return;
    }

    const toggleSidebarBtn = e.target.closest('[data-action="toggle-sidebar"]');
    if (toggleSidebarBtn) {
      toggleSidebar();
      return;
    }

    const openNewBtn = e.target.closest('[data-action="open-new-session"]');
    if (openNewBtn) {
      showNewSession();
      return;
    }

    const openSettingsBtn = e.target.closest('[data-action="open-settings"]');
    if (openSettingsBtn) {
      state.settingsReturnCanvas = state.canvas;
      setNewMenu();
      rememberSessionView(); state.canvas = "settings"; ensureContextCatalog();
      render();
      loadBridgeInfo({ refreshProviders: true });
      return;
    }

    const enableDetected = e.target.closest('[data-action="enable-detected-driver"]');
    if (enableDetected) {
      const provider = enableDetected.dataset.provider;
      if (state.cliChecking.has(provider) && state.cliPanel?.mode === "checking") return;
      state.cliChecking.add(provider); syncNewSessionAvailability();
      try {
        const data = await cliRequest("/api/providers/enable", { provider, enabled: true });
        if (data.auth) state.cliAuth[provider] = data.auth;
        if (data.settings) await refreshEnabledProviders(data.settings);
        if (!data.ok) throw new Error(data.error || "启用失败");
      } catch (error) { $("new-session-error").textContent = error.message; $("new-session-error").classList.remove("hidden"); }
      finally { state.cliChecking.delete(provider); syncNewSessionAvailability(); }
      return;
    }

    const openSettingsTab = e.target.closest('[data-action="open-settings-tab"]');
    if (openSettingsTab?.dataset.tab) {
      state.settingsTab = openSettingsTab.dataset.tab;
      state.settingsReturnCanvas = state.canvas;
      setNewMenu();
      rememberSessionView(); state.canvas = "settings"; ensureContextCatalog();
      render();
      loadBridgeInfo({ refreshProviders: true });
      return;
    }

    const sel = e.target.closest('[data-action="select"]');
    if (sel?.dataset.id) {
      selectSession(sel.dataset.id, { direct: sel.dataset.direct === "true" || isLinkedChild(getSessionById(sel.dataset.id)) });
      return;
    }
  });

  document.addEventListener("input", (event) => {
    if (event.target.matches("[data-queue-editor]")) { state.queuedEdits[event.target.dataset.queueEditor] = event.target.value; return; }
    if (!event.target.matches("[data-question-text]")) return;
    const controls = event.target.closest(".question-choices");
    questionDrafts.set(`${controls.dataset.id}:${controls.dataset.questionTurn}`, { text: event.target.value });
  });

  async function toggleIntegration(button) {
    if (state.integrationChanging) return;
    state.integrationChanging = true;
    clearTimeout(infoVersionTimer);
    button.disabled = true;
    const original = button.textContent;
    button.textContent = "更新中…";
    try {
      const response = await apiPost("/api/integrations/toggle", { target: button.dataset.target, enabled: button.dataset.enabled !== "true" });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "接入更新失败");
      state.integrationChanging = false;
      await loadBridgeInfo({ refreshProviders: false });
      const feedback = $("integration-feedback");
      if (feedback) feedback.textContent = "已更新，请在对应工具中重新加载 MCP。";
    } catch (error) {
      state.integrationChanging = false;
      button.disabled = false;
      button.textContent = original;
      const feedback = $("integration-feedback");
      if (feedback) { feedback.className = "form-error"; feedback.textContent = error.message; }
    }
  }

  const sessionProviderChoice = ({ customProviderId, provider, runMode }) => customProviderId
    ? `custom:${customProviderId}:${runMode === "direct" ? "direct" : provider}` : provider;
  async function showNewSession({ fromSession } = {}) {
    composerMenus.hideCompletion();
    rememberSessionView();
    state.canvas = "new"; render();
    $("new-prompt").focus({ preventScroll: true });
    await loadSettingsData();
    if (state.canvas !== "new") return;
    if (fromSession) {
      $("new-cwd").value = fromSession.noProject || fromSession.runMode === "direct" ? "" : fromSession.isolation?.repoCwd || fromSession.cwd || fromSession.projectRoot || "";
      state.newNoProject = !$("new-cwd").value;
      populateProviderChoices(sessionProviderChoice(fromSession));
      state.newSessionInitialized = true;
    } else populateProviderChoices();
    if (!state.newSessionInitialized) {
      const previousCwd = state.newLastUsed.cwd;
      const saved = await readNewProject(previousCwd);
      state.newLastUsed.cwd = saved.exists ? saved.root : "";
      if (previousCwd && previousCwd !== state.newLastUsed.cwd) {
        try { globalThis.localStorage?.setItem("clef.newSession.lastUsed", JSON.stringify(state.newLastUsed)); } catch {}
      }
      const selected = getSelectedSession();
      $("new-cwd").value = state.newNoProject ? "" : state.newLastUsed.cwd || (selected?.projectRootExists ? selected.projectRoot : "") || "";
      if (!$("new-cwd").value) state.newNoProject = true;
      state.newSessionInitialized = true;
    }
    await updateNewDirectory(); renderRecentCwds(); renderNewControls(); setNewMenu();
    $("new-session-error").classList.add("hidden");
    render();
    void loadCliAuth({ all: providerIds().length === 0 });
    if (state.canvas === "new") $("new-prompt").focus({ preventScroll: true });
  }
  function toggleSidebar() {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    saveSidebarCollapsed(state.sidebarCollapsed);
    render();
  }
  $("settings-updater-card")?.addEventListener("change", async (e) => {
    const input = e.target.closest("input[data-updater-opt]");
    if (!input) return;
    const key = input.dataset.updaterOpt;
    const val = Boolean(input.checked);
    try {
      const res = await apiPost("/api/settings", { updater: { [key]: val } });
      if (res.ok) {
        await loadUpdaterStatus();
        desktopFeedback("更新策略已保存");
      }
    } catch {}
  });
  window.__agentBridgeSelect = (id) => { if (typeof id === "string" && id) selectSession(id); };
  window.__agentBridgeNewSession = showNewSession;
  window.__clefToggleSidebar = toggleSidebar;
  window.__clefOpenUpdates = () => openUpdatesPanel({ check: true });
  $("btn-new-session").addEventListener("click", showNewSession);
  $("btn-placeholder-new")?.addEventListener("click", showNewSession);
  $("btn-close-new-session").addEventListener("click", () => {
    state.canvas = "detail";
    render();
  });
  $("btn-sidebar-filters").addEventListener("click", () => toggleSidebarFilters());
  $("btn-sidebar-filters-reset").addEventListener("click", resetSidebarFilters);
  document.addEventListener("click", (event) => {
    for (const list of [$("settings-cli-table"), $("settings-custom-list")]) for (const menu of list.querySelectorAll(".cli-more")) {
      if (menu !== event.target.closest(".cli-more")) menu.open = false;
    }
    for (const menu of $("hub-board").querySelectorAll(".vr-history,.hub-more")) if (!menu.contains(event.target)) menu.open = false;
    if (event.target.closest('[data-action="reset-sidebar-filters"]')) { resetSidebarFilters(); return; }
    if (state.filtersOpen && !event.target.closest("#sidebar-filter-menu, #btn-sidebar-filters")) toggleSidebarFilters(false);
    const composerMenu = event.target.closest("[data-composer-menu]");
    if (composerMenu) {
      if (composerMenu.dataset.composerMenu === "model") void loadModelCatalog().catch(() => {});
      state.composerMenu = state.composerMenu === composerMenu.dataset.composerMenu ? "" : composerMenu.dataset.composerMenu;
      renderComposerControls(getSelectedSession()); return;
    }
    const composerOption = event.target.closest("[data-composer-option]");
    const composerFast = event.target.closest("[data-composer-fast]");
    if (composerOption || composerFast) {
      const session = getSelectedSession();
      if (composerFast) setComposerOption(session, "fast", !composerDraft(session).options.fast);
      else setComposerOption(session, composerOption.dataset.composerOption, composerOption.dataset.value);
      return;
    }
    if (state.composerMenu && !event.target.closest(".composer-picker")) { state.composerMenu = ""; renderComposerControls(getSelectedSession()); }
    const trigger = event.target.closest("[data-new-menu]");
    if (trigger && !trigger.disabled) { setNewMenu(state.newMenu === trigger.dataset.newMenu ? "" : trigger.dataset.newMenu); return; }
    const option = event.target.closest("[data-new-option]");
    if (option) {
      const kind = option.dataset.newOption;
      setNewComposerOption(kind, option.dataset.value);
      $(`new-${kind}-button`).focus(); return;
    }
    if (state.newMenu && !event.target.closest(".new-menu")) setNewMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (state.composerMenu) { state.composerMenu = ""; renderComposerControls(getSelectedSession()); }
      if (state.filtersOpen) { toggleSidebarFilters(false); $("btn-sidebar-filters").focus(); }
      if (state.newMenu) { const name = state.newMenu; setNewMenu(); $(name === "folder" ? "new-folder-button" : `new-${name}-button`).focus(); }
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && event.target.closest(".new-menu")) {
      const menu = event.target.closest(".new-menu"), buttons = [...menu.querySelectorAll('[role="option"]')];
      if (!buttons.length || event.target.tagName === "INPUT") return;
      event.preventDefault();
      const current = buttons.indexOf(event.target), next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (current + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next].focus();
    }
  });
  $("new-provider").addEventListener("change", (event) => { rememberNewModelChoice(); populateNewChatControlsForProvider(event.target.value); });
  $("new-model").addEventListener("change", () => { syncNewEfforts(undefined, true); rememberNewModelChoice(); renderNewControls(); });
  $("new-fast").addEventListener("click", () => { state.newFast = !state.newFast; renderNewControls(); });
  $("new-effort").addEventListener("change", renderNewControls);
  $("new-permission").addEventListener("change", renderNewControls);
  $("btn-new-title").addEventListener("click", () => { $("btn-new-title").classList.add("hidden"); $("btn-new-title").setAttribute("aria-expanded", "true"); $("new-title").classList.remove("hidden"); $("new-title").focus(); });
  $("btn-new-manual-cwd").addEventListener("click", () => { $("new-manual-cwd").classList.remove("hidden"); $("new-cwd").focus(); });
  $("btn-new-apply-cwd").addEventListener("click", () => { state.newNoProject = !$("new-cwd").value.trim(); updateNewDirectory(); setNewMenu(); });
  $("new-cwd").addEventListener("change", updateNewDirectory);
  $("new-session-form").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target === $("new-prompt") && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); $("new-session-form").requestSubmit(); }
    else if (event.key === "Enter" && event.target === $("new-cwd")) { event.preventDefault(); updateNewDirectory(); setNewMenu(); }
  });
  $("btn-pick-directory").classList.toggle("hidden", !isDesktop);
  $("btn-pick-directory").addEventListener("click", async () => {
    const path = await desktopCall("pickDirectory");
    if (typeof path === "string" && path) { state.newNoProject = false; $("new-cwd").value = path; updateNewDirectory(); setNewMenu(); }
  });
  $("new-session-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (composerMenus.submit("new-prompt")) return;
    const button = $("btn-start-session");
    if (button.disabled) return;
    const error = $("new-session-error");
    let pendingId, pendingSessionId;
    state.newSessionStarting = true;
    button.disabled = true;
    error.classList.add("hidden");
    try {
      const modelVal = currentNewModel();
      const choice = providerChoice($("new-provider").value), cwd = choice.runMode === "direct" ? "" : $("new-cwd").value.trim();
      if (!choice.provider) throw new Error("暂无兼容执行端");
      if (choice.runMode !== "direct") state.newNoProject = !cwd;
      const start = {
        provider: choice.provider,
        customProviderId: choice.customProviderId,
        ...(choice.runMode === "direct" ? {} : { permissionMode: $("new-permission").value }),
        prompt: composerMenus.annotate($("new-prompt").value.trim(), state.newReferenceDraft),
        cwd, noProject: state.newNoProject, attachments: [...state.newAttachmentDraft.attachments],
        title: $("new-title").value.trim(),
        model: modelVal,
        effort: $("new-effort").value,
        ...(choice.runMode !== "direct" && fastModeSupported(choice.provider, choice.customProviderId) ? { fast: state.newFast } : {}),
        asMaster: true,
      };
      const mention = mentionedPrompt(start.prompt, state.newReferenceDraft.route);
      composerMenus.hideCompletion();
      const sessionId = crypto.randomUUID(), clientMessageId = crypto.randomUUID(); pendingId = clientMessageId; pendingSessionId = sessionId;
      const provisional = { ...start, sessionId, providerLabel: providerInfo(choice.provider)?.label || choice.provider, title: start.title || start.prompt.slice(0, 30) || "新会话", sessionRole: "master", masterSessionId: sessionId, rootSessionId: sessionId, masterCaller: "desktop", runMode: choice.runMode, status: "starting", turns: [], createdAtMs: Date.now(), updatedAtMs: Date.now(), capabilities: { ...providerInfo(choice.provider)?.capabilities, imagePrompts: imagesForNewSession(choice) }, permissionMode: permissionId(start.permissionMode) };
      if (mention) provisional.status = "completed";
      state.pendingCommands[clientMessageId] = { sessionId, clientMessageId, commandType: mention ? "delegate" : "send", ...(mention ? { delegation: mention.target } : {}), userMessage: mention ? mention.prompt : start.prompt, attachments: start.attachments, deliveryStatus: "local", status: "pending", queued: false, startedAtMs: Date.now() };
      state.selectedId = sessionId; state.detailSession = provisional; state.canvas = "detail"; state.viewMode = "single"; state.autoFollow = true; syncSessionUrl(sessionId); render();
      const response = await apiPost("/api/sessions/command", { sessionId, clientMessageId, type: "send", ...(mention ? { delegation: mention.target } : {}), start });
      const data = await response.json();
      if (!response.ok || !data.ok) throw Object.assign(new Error(data.error || "启动失败"), { rejected: true });
      if (state.pendingCommands[clientMessageId]) state.pendingCommands[clientMessageId].deliveryStatus = "accepted";
      if (state.stopAfterAccept[sessionId]) { delete state.stopAfterAccept[sessionId]; void performStop(sessionId); }
      saveNewSessionLastUsed(choice, cwd, modelVal);
      state.newAttachmentDraft = { attachments: [] }; state.newReferenceDraft = {}; $("new-prompt").value = "";
      $("new-title").value = "";
      $("new-title").classList.add("hidden"); $("btn-new-title").classList.remove("hidden");
      $("btn-new-title").setAttribute("aria-expanded", "false");
      state.newSessionInitialized = false;
      state.canvas = "detail";
      state.source = "bridge";
      state.scope = state.provider = state.statusFilter = "all";
      saveSidebarFilters();
      state.search = "";
      $("input-search").value = "";
      conversationSearch?.change("");
      state.listEtag = "";
      selectSession(data.sessionId);
      await pollList(true);
    } catch (e) {
      const pending = state.pendingCommands[pendingId];
      if (pending) { pending.status = e.rejected ? "rejected" : "unknown"; pending.error = e.rejected ? e.message : `投递未确认，不会自动重发：${e.message}`; render(); }
      error.textContent = e.message; error.classList.remove("hidden");
    }
    finally { if (state.stopAfterAccept[pendingSessionId]) { delete state.stopAfterAccept[pendingSessionId]; void performStop(pendingSessionId); } state.newSessionStarting = false; syncNewSessionAvailability(); }
  });

  $("hub-board").addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && event.target.matches('[data-hub-action="attention"]')) { event.preventDefault(); void handleHubAction(event.target); }
  });
  $("hub-board").addEventListener("toggle", scheduleHubDraw, true);
  if (typeof ResizeObserver === "function") {
    let boardWidth = 0, boardHeight = 0, liveWidth = 0;
    hubResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = entry.contentRect.width;
        if (entry.target === $("hub-board")) {
          if (Math.abs(width - boardWidth) < 1 && Math.abs(entry.contentRect.height - boardHeight) < 1) continue;
          boardWidth = width; boardHeight = entry.contentRect.height; hubNeedsFit = true; scheduleHubDraw();
        } else if (entry.target === observedHubViewport) {
          const width = observedHubViewport.offsetWidth, height = observedHubViewport.offsetHeight;
          const resized = Math.abs(width - hubViewportWidth) >= 1 || Math.abs(height - hubViewportHeight) >= 1;
          const clientChanged = Math.abs(observedHubViewport.clientWidth - hubClientWidth) >= 1 || Math.abs(observedHubViewport.clientHeight - hubClientHeight) >= 1;
          if (!resized && !clientChanged) continue;
          hubViewportWidth = width; hubViewportHeight = height;
          hubClientWidth = observedHubViewport.clientWidth; hubClientHeight = observedHubViewport.clientHeight;
          // Scrollbars change usable space during zoom, but must not trigger auto-fit.
          if (resized) hubNeedsFit = true;
          scheduleHubDraw();
        } else if (entry.target === $("live-workspace")) {
          if (Math.abs(width - liveWidth) < 1) continue;
          liveWidth = width;
          if (liveViewOpen()) updateLiveColumns();
        }
      }
    });
    hubResizeObserver.observe($("hub-board"));
    hubResizeObserver.observe($("live-workspace"));
  }
  const hubVisible = () => state.canvas === "detail" && state.viewMode === "hub" && !$("hub-board").classList.contains("hidden");
  document.addEventListener("keydown", (event) => {
    if (!hubVisible() || !event.metaKey || event.ctrlKey || event.altKey || event.target?.closest?.('input,textarea,select,[contenteditable]')) return;
    const action = ({ "=": "zoom-in", "+": "zoom-in", "-": "zoom-out", "−": "zoom-out", "0": "zoom-reset" })[event.key];
    if (action) { event.preventDefault(); void handleHubAction({ dataset: { hubAction: action } }); }
  });
  let hubPan = null;
  $("hub-board").addEventListener("pointerdown", (event) => {
    const viewport = event.target.closest?.(".vr-viewport");
    if (event.button !== 0 || !viewport || event.target.closest("button,a,summary,input,textarea")) return;
    hubPan = { viewport, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
    viewport.setPointerCapture(event.pointerId); viewport.classList.add("is-panning"); event.preventDefault();
  });
  $("hub-board").addEventListener("pointermove", (event) => {
    if (!hubPan) return;
    hubPan.viewport.scrollLeft = hubPan.left + hubPan.x - event.clientX;
    hubPan.viewport.scrollTop = hubPan.top + hubPan.y - event.clientY;
  });
  const endHubPan = () => { if (hubPan) hubPan.viewport.classList.remove("is-panning"); hubPan = null; };
  $("hub-board").addEventListener("pointerup", endHubPan);
  $("hub-board").addEventListener("pointercancel", endHubPan);
  let gestureZoom = 1, pendingGestureZoom = null, gestureQueued = false, wheelZoom = null, wheelQueued = false;
  $("hub-board").addEventListener("gesturestart", (event) => {
    if (!hubVisible() || !event.target?.closest?.(".vr-canvas")) return;
    event.preventDefault(); gestureZoom = hubZoom();
  }, { passive: false });
  $("hub-board").addEventListener("gesturechange", (event) => {
    if (!hubVisible() || !event.target?.closest?.(".vr-canvas")) return;
    event.preventDefault(); pendingGestureZoom = gestureZoom * event.scale;
    if (gestureQueued) return;
    gestureQueued = true; requestAnimationFrame(() => { gestureQueued = false; setHubZoom(pendingGestureZoom); pendingGestureZoom = null; });
  }, { passive: false });
  $("hub-board").addEventListener("wheel", (event) => {
    if (!event.ctrlKey || !hubVisible() || !event.target?.closest?.(".vr-canvas")) return;
    event.preventDefault(); wheelZoom = Math.max(.5, Math.min(1.5, (wheelZoom ?? hubZoom()) * Math.exp(-event.deltaY * .01)));
    if (wheelQueued) return;
    wheelQueued = true; requestAnimationFrame(() => { wheelQueued = false; setHubZoom(wheelZoom); wheelZoom = null; });
  }, { passive: false });
  window.addEventListener("resize", () => {
    if (liveViewOpen()) updateLiveColumns();
    if (!state.selectedId && isWideScreen()) render();
    positionUndoToasts();
  });

  document.addEventListener("visibilitychange", () => { if (!document.hidden && !state.streamConnected) poll(true); });
  window.addEventListener("focus", () => { if (!document.hidden && !state.streamConnected) poll(true); });
  // D: record operations, composer helpers and attention all use the existing command/SSE path.
  const notificationInFlight = new Set(), notifiedAttention = new Set(), readInFlight = new Set();
  function foreground() { return !document.hidden && document.hasFocus(); }
  async function management(type, sessionId, fields = {}, label = "") {
    const clientMessageId = crypto.randomUUID();
    const response = await apiPost(type === "session-rename" ? "/api/session/rename" : "/api/sessions/command", type === "session-rename" ? { id: sessionId, title: fields.title, clientMessageId } : { sessionId, type, clientMessageId, ...fields });
    let result = await response.json();
    if (!response.ok || !result.ok) throw Error(result.error || "操作失败");
    if (label && result.undo) showUndoToast(result.undo, label);
    return result;
  }
  function showUndoToast(undo, label) {
    const row = document.createElement("div"); row.className = "session-undo-toast"; row.setAttribute("role", "status");
    row.innerHTML = `<span>${esc(label)}</span><button type="button" class="link-btn">撤销</button>`;
    $("session-undo-toasts").append(row);
    positionUndoToasts();
    const timer = setTimeout(() => row.remove(), Math.max(0, undo.expiresAtMs - Date.now()));
    row.querySelector("button").onclick = async () => { clearTimeout(timer); row.remove(); try { await management("session-undo", undo.sessionId, { targetId: undo.id }); state.listEtag = ""; await pollList(true); } catch (error) { desktopFeedback(error.message); } };
  }
  function positionUndoToasts() {
    const container = $("session-undo-toasts"); if (!container?.childElementCount) return;
    const anchor = [$("detail-composer"), document.querySelector(".new-chat-composer"), $("settings-footer")].find((el) => el?.getBoundingClientRect().height && !el.closest(".hidden"));
    const rect = anchor?.getBoundingClientRect();
    container.style.bottom = `${rect ? innerHeight - rect.top + 12 : 22}px`;
    const width = container.getBoundingClientRect().width;
    container.style.left = `${Math.max(width / 2 + 14, Math.min(innerWidth - width / 2 - 14, rect ? (rect.left + rect.right) / 2 : innerWidth / 2))}px`;
  }
  function managedSession(id) {
    const detail = getSessionById(id), summary = state.snapshot?.sessions?.find((s) => s.sessionId === id);
    return summary && (!detail || summary.recordUpdatedAtMs >= (detail.recordUpdatedAtMs || 0)) ? { ...detail, ...summary } : detail;
  }
  function sessionMenuItems(session) {
    session = session && managedSession(session.sessionId);
    if (!session || session.readonlyNative || session.legacy) return "";
    const id = esc(session.sessionId);
    if (session.external) return `<button type="button" class="meta-menu-item" data-record-action="rename" data-id="${id}">重命名</button>`;
    return `<button type="button" class="meta-menu-item" data-record-action="rename" data-id="${id}">重命名</button><button type="button" class="meta-menu-item" data-record-action="pin" data-id="${id}">${session.pinned ? "取消置顶" : "置顶"}</button><button type="button" class="meta-menu-item" data-record-action="archive" data-id="${id}">${session.archived ? "取消归档" : "归档"}</button>${session.noProject ? `<button type="button" class="meta-menu-item" data-record-action="convert" data-id="${id}">转为项目</button>` : ""}`;
  }
  function openRecordMenu(session, x, y) {
    const menu = $("session-record-menu"); menu.innerHTML = sessionMenuItems(session); if (!menu.innerHTML) return;
    menu.classList.remove("hidden"); menu.style.left = `${Math.max(8, Math.min(x, innerWidth - 180))}px`; menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
  }
  function beginRename(id) {
    const session = getSessionById(id); if (!session || session.readonlyNative || session.legacy) return;
    state.renaming = id; state.renameValue = session.manualTitle || session.title || ""; state.metaMoreOpen = false;
    render();
    const input = document.querySelector(`.session-rename-input[data-id="${CSS.escape(id)}"]`);
    if (input) { input.focus(); input.select(); }
    else { // A filtered or collapsed row still gets an inline editor next to the title.
      const title = $("switcher-title"); const editor = document.createElement("input"); editor.className = "session-rename-input title-rename-input"; editor.dataset.id = id; editor.value = state.renameValue; editor.placeholder = "留空恢复自动标题"; title.after(editor); editor.focus(); editor.select();
    }
  }
  async function saveRename(input) {
    const id = input.dataset.id, title = input.value; state.renaming = ""; input.disabled = true;
    try { await management("session-rename", id, { title }, "已重命名"); } catch (error) { desktopFeedback(error.message); }
    document.querySelectorAll(".title-rename-input").forEach((el) => el.remove()); render();
  }
  async function markSessionRead(session = getSelectedSession(), active = foreground()) {
    if (!active || !session?.attention || session.attention.atMs <= session.readAtMs || readInFlight.has(session.sessionId)) return;
    readInFlight.add(session.sessionId);
    try { await management("session-read", session.sessionId); } finally { readInFlight.delete(session.sessionId); }
  }
  async function notifyAttention(info) {
    let active = foreground();
    if (isDesktop) { const windowState = await desktopCall("getWindowState"); if (typeof windowState?.foreground === "boolean") active = windowState.foreground; }
    for (const session of info.sessions || []) {
      const attention = session.attention; if (!attention?.turnId || attention.atMs <= session.readAtMs) continue;
      if (active) { if (session.sessionId === state.selectedId && state.canvas === "detail") void markSessionRead(session, true); continue; }
      if (info.notificationsEnabled === false) continue;
      const key = `${session.sessionId}:${attention.turnId}`; if (notificationInFlight.has(key) || notifiedAttention.has(key)) continue; notificationInFlight.add(key);
      try {
        if (!isDesktop) { if (!globalThis.Notification) continue; if (Notification.permission === "default") await Notification.requestPermission(); if (Notification.permission !== "granted") continue; }
        const claim = await management("notification-claim", session.sessionId, { targetId: attention.turnId }); notifiedAttention.add(key); if (!claim.claimed) continue;
        const title = attention.reason === "approval" ? "任务需要批准" : attention.reason === "waiting_input" ? "任务等待输入" : "任务已完成";
        if (isDesktop) await desktopCall("notify", { sessionId: session.sessionId, title, body: session.title });
        else { const notification = new Notification(title, { body: session.title, tag: key }); notification.onclick = () => { window.focus(); selectSession(session.sessionId); notification.close(); }; }
      } catch { /* Automatic notifications must not interrupt the conversation. */ }
      finally { notificationInFlight.delete(key); }
    }
  }
  function imagesForNewSession(choice) {
    if (!choice.provider) return undefined;
    if (choice.provider === "direct") return true;
    const custom = state.settings.customProviders?.find((item) => item.id === choice.customProviderId);
    if (state.settings.residentSessions?.enabled === false || custom?.residentSession === false) return false;
    const auth = state.cliAuth[choice.provider];
    if (auth?.imagePrompts === true) return true;
    const resident = state.snapshot?.sessions?.find((item) => item.provider === choice.provider && (item.customProviderId || "") === (choice.customProviderId || "") && item.host?.status === "resident");
    return auth?.transport !== "exec" && resident?.capabilities?.imagePrompts === true;
  }
  function renderAttachmentDraft(owner, draft, imagePrompts) {
    const isNew = owner === "new", strip = $(isNew ? "new-attachments" : "composer-attachments");
    strip.classList.toggle("attachment-limit", draft.attachments.length >= 20);
    syncMarkup(strip, Attachments.draftMarkup(draft, owner));
    syncMarkup($(isNew ? "new-attachment-status" : "composer-attachment-status"), Attachments.statusMarkup(draft, imagePrompts));
  }
  function renderDraftAttachments(session) {
    if (session) {
      const draft = composerDraft(session);
      syncMarkup($("composer-references"), composerMenus.referenceTags(draft));
      const mention = mentionedPrompt($("composer-input").value, draft.route);
      renderAttachmentDraft(session.sessionId, draft, mention ? imagesForNewSession(mention.target) : session.capabilities?.imagePrompts);
    }
    syncMarkup($("new-references"), composerMenus.referenceTags(state.newReferenceDraft));
  }
  function composerEfficiency(event) {
    if (event.isComposing) return false;
    const session = getSelectedSession(); if (!session) return false;
    const input = $("composer-input"), draft = composerDraft(session);
    if (event.altKey && event.key === "ArrowUp") {
      const item = withPendingMessages(session).queuedMessages?.filter((item) => item.queued !== false).at(-1); if (!item) return false;
      event.preventDefault(); state.queuedEdits[item.id] = item.prompt; render();
      const editor = document.querySelector(`[data-queue-editor="${CSS.escape(item.id)}"]`); editor?.focus(); return true;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault(); const key = `clef.draft.${session.sessionId}`; let saved;
      if (draft.collectingAttachments || draft.attachments.some((item) => item.uploading)) return true;
      try { saved = JSON.parse(localStorage.getItem(key) || "null"); } catch {}
      if (saved) {
        input.value = draft.prompt = saved.prompt; draft.attachments = saved.attachments || [];
        draft.references = saved.references || []; draft.route = saved.route || null;
        localStorage.removeItem(key); desktopFeedback("已恢复草稿");
      } else {
        localStorage.setItem(key, JSON.stringify({ prompt: input.value, attachments: draft.attachments, references: draft.references, route: draft.route }));
        input.value = draft.prompt = ""; draft.attachments = []; draft.references = []; draft.route = null;
        desktopFeedback("已暂存草稿 · ⌘S 恢复");
      }
      resizeComposer(); renderComposerControls(session); return true;
    }
    if (!["ArrowUp", "ArrowDown"].includes(event.key) || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || input.value && draft.historyIndex == null) return false;
    const history = session.promptHistory || (session.turns || []).filter((t) => !t.hidden && !t.queued && !t.supersededBy && t.commandType !== "resume" && !t.permissionOverrideOnce).flatMap((t) => [t.originalPrompt || t.userMessage, ...(t.injections || []).filter((i) => !i.supersededBy).map((i) => i.text)]).filter(Boolean);
    if (!history.length) return false;
    event.preventDefault(); draft.historyIndex = Math.max(0, Math.min(history.length, (draft.historyIndex ?? history.length) + (event.key === "ArrowUp" ? -1 : 1)));
    input.value = draft.prompt = history[draft.historyIndex] || ""; resizeComposer(); renderComposerControls(session); return true;
  }
  function installExperienceUI() {
    let conversionParent = "", customLocation = false;
    const parentDirectory = (path) => path.replace(/\/+$/, "").slice(0, path.replace(/\/+$/, "").lastIndexOf("/")) || "/";
    const updateProjectLocation = () => {
      const inPlace = $("project-in-place").checked;
      if (inPlace || !customLocation) $("project-location").value = `${(inPlace ? parentDirectory(managedSession(state.converting).cwd) : conversionParent).replace(/\/$/, "")}/${$("project-name").value.trim()}`;
      $("project-location").readOnly = inPlace;
      $("project-pick-location").disabled = inPlace;
    };
    document.addEventListener("click", (event) => {
      if (!event.target.closest("#session-record-menu,[data-action=record-menu]")) $("session-record-menu").classList.add("hidden");
      const menuButton = event.target.closest("[data-action=record-menu]");
      if (menuButton) { event.preventDefault(); const rect = menuButton.getBoundingClientRect(); openRecordMenu(managedSession(menuButton.dataset.id), rect.right, rect.bottom); }
      const action = event.target.closest("[data-record-action]");
      if (action) {
        event.preventDefault(); $("session-record-menu").classList.add("hidden"); state.metaMoreOpen = false;
        const session = managedSession(action.dataset.id), id = session?.sessionId; if (!id) return; render();
        if (action.dataset.recordAction === "rename") beginRename(id);
        else if (action.dataset.recordAction === "convert") {
          const recent = (state.snapshot?.sessions || []).filter((s) => !s.noProject && s.project !== "无" && s.projectRootExists).sort((a, b) => (b.updatedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.createdAtMs || 0))[0];
          conversionParent = parentDirectory(state.newLastUsed.lastProjectCwd || state.newLastUsed.cwd || recent?.projectRoot || session.cwd);
          state.converting = id; customLocation = false;
          $("project-name").value = (session.manualTitle || session.title.split("｜").at(-1)).replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 36) || "新项目";
          $("project-in-place").checked = false; updateProjectLocation();
          $("project-init-git").checked = false; $("project-convert-error").textContent = ""; $("project-convert-shade").classList.remove("hidden"); $("project-convert-dialog").showModal();
        } else void management(`session-${action.dataset.recordAction}`, id, { value: !session[action.dataset.recordAction === "pin" ? "pinned" : "archived"] }, action.dataset.recordAction === "pin" ? session.pinned ? "已取消置顶" : "已置顶" : session.archived ? "已取消归档" : "已归档").then(() => { state.listEtag = ""; return pollList(true); }).catch((error) => desktopFeedback(error.message));
      }
    });
    $("list-items").addEventListener("dblclick", (event) => { if (event.target.closest("button,input")) return; const row = event.target.closest(".session-row"); const id = row?.dataset.recordId || row?.dataset.id; if (id) { event.preventDefault(); beginRename(id); } });
    $("list-items").addEventListener("contextmenu", (event) => { const row = event.target.closest(".session-row"); const session = managedSession(row?.dataset.recordId || row?.dataset.id); if (!sessionMenuItems(session)) return; event.preventDefault(); openRecordMenu(session, event.clientX, event.clientY); });
    document.addEventListener("keydown", (event) => { const input = event.target.closest?.(".session-rename-input"); if (!input) { if (event.key === "Escape") $("session-record-menu").classList.add("hidden"); return; } if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void saveRename(input); } if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); state.renaming = ""; document.querySelectorAll(".title-rename-input").forEach((el) => el.remove()); render(); } });
    document.addEventListener("input", (event) => { if (event.target.matches(".session-rename-input")) state.renameValue = event.target.value; });
    const dialog = $("project-convert-dialog"), cancel = () => { dialog.close(); $("project-convert-shade").classList.add("hidden"); };
    $("project-convert-cancel").onclick = cancel; $("project-convert-shade").onclick = cancel;
    dialog.addEventListener("cancel", () => $("project-convert-shade").classList.add("hidden"));
    dialog.addEventListener("click", (event) => { if (event.target !== dialog) return; const r = dialog.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) cancel(); });
    $("project-pick-location").classList.toggle("hidden", !isDesktop);
    $("project-name").addEventListener("input", updateProjectLocation);
    $("project-in-place").addEventListener("change", () => { customLocation = false; updateProjectLocation(); });
    $("project-location").addEventListener("input", () => { customLocation = true; });
    $("project-pick-location").onclick = async () => { const location = await desktopCall("pickDirectory"); if (location) { conversionParent = location; customLocation = false; updateProjectLocation(); } };
    $("project-convert-form").onsubmit = async (event) => { event.preventDefault(); const button = $("project-convert-submit"); button.disabled = true; try { const result = await management("project-convert", state.converting, { name: $("project-name").value, location: $("project-location").value, inPlace: $("project-in-place").checked, initGit: $("project-init-git").checked }); state.newLastUsed.lastProjectCwd = result.cwd; localStorage.setItem("clef.newSession.lastUsed", JSON.stringify(state.newLastUsed)); cancel(); state.listEtag = state.detailEtag = ""; await poll(true); } catch (error) { $("project-convert-error").textContent = error.message; } finally { button.disabled = false; } };
    window.addEventListener("focus", () => void markSessionRead());
  }

  function composerMenuContext(inputId) {
    if (state.canvas === "new" && inputId !== "composer-input") {
      const choice = providerChoice($("new-provider").value);
      if (!choice.provider) return null;
      const cwd = choice.runMode === "direct" ? "" : $("new-cwd").value.trim();
      return { key: `new:${choice.value}:${cwd}`, choice, project: cwd ? { cwd } : null };
    }
    const session = state.canvas === "detail" && inputId !== "new-prompt" ? getSelectedSession() : null;
    if (!session || session.readonlyNative || session.legacy || inputId && state.viewMode !== "single") return null;
    return {
      key: `${session.sessionId}:${session.cwd}`, session,
      providerLabel: providerInfo(session.provider)?.label || session.providerLabel,
      busy: Boolean(session.compacting || isBusySession(session)),
      clearAvailable: newProviderChoices().some(choice => choice.value === sessionProviderChoice(session)),
      project: session.cwd ? { sessionId: session.sessionId } : null,
    };
  }

  function composerCommandParameters({ session, choice }, name) {
    const provider = session?.provider || choice.provider;
    const key = session ? session.customProviderId || provider : choice.key;
    const options = session ? composerDraft(session).options : { model: currentNewModel(), effort: $("new-effort").value, permissionMode: $("new-permission").value };
    if (name === "permission") {
      if ((session || choice).runMode === "direct") return null;
      return { title: "选择权限模式", current: options.permissionMode, choices: PERMISSIONS.map(([value, label, detail]) => ({ value, label, detail })) };
    }
    const models = modelList(key, provider);
    if (name === "model") return models.length ? {
      title: "选择模型", current: options.model,
      choices: models.map(model => ({ value: model.id, label: model.label || model.id || "跟随 CLI 默认" })),
    } : null;
    if (session?.capabilities?.effort === false || !session && $("new-effort").disabled) return null;
    const efforts = session ? composerEffortChoices(session, models.find(model => model.id === options.model), options.effort) : [...new Set(["", options.effort, ...newModelEfforts()])];
    return { title: "选择思考强度", current: options.effort, choices: efforts.map(value => ({ value, label: composerMenus.effortLabel(value), ...(value ? { detail: value } : {}) })) };
  }

  function setNewComposerOption(kind, value) {
    if (kind === "provider") rememberNewModelChoice();
    $(`new-${kind}`).value = value;
    if (kind === "provider") populateNewChatControlsForProvider(value);
    else {
      if (kind === "model") { syncNewEfforts(undefined, true); rememberNewModelChoice(); }
      renderNewControls();
    }
    setNewMenu();
  }

  function navigatePaletteSetting(tab, row) {
    if (state.canvas !== "settings") {
      state.settingsReturnCanvas = state.canvas;
      setNewMenu();
      rememberSessionView();
      state.canvas = "settings";
      ensureContextCatalog();
    }
    state.settingsDetail = "";
    applySettingsTab(tab);
    render();
    if (row) {
      const control = row.querySelector("input:not(:disabled), select:not(:disabled), button:not(:disabled):not(.hidden)");
      if (!control) row.tabIndex = -1;
      row.scrollIntoView({ block: "center" });
      (control || row).focus({ preventScroll: true });
    }
    void loadBridgeInfo({ refreshProviders: true });
  }

  function paletteSettings() {
    const tabs = [["providers", "执行端"], ["general", "常规"], ["integrations", "多端 MCP 接入"], ["phone", "手机协同"], ["system", "版本更新"]];
    return [
      ...[...document.querySelectorAll("#settings-pane-general .general-setting-row")].flatMap(row => {
        const label = row.querySelector("strong")?.textContent;
        return label ? [{ label, note: "设置 › 常规", run: () => navigatePaletteSetting("general", row) }] : [];
      }),
      ...tabs.map(([tab, label]) => ({ label, note: "设置", run: () => navigatePaletteSetting(tab) })),
    ];
  }

  const composerMenus = window.installComposerMenus?.({
    esc, context: composerMenuContext, targets: mentionTargets, effortLabel: newEffortLabel,
    mark: target => providerMark(target.provider, "", Boolean(target.customProviderId), "tiny"),
    addReference(inputId, target) {
      const draft = referenceDraft(inputId);
      if (target.absolutePath) {
        draft.references ||= [];
        if (!draft.references.some(ref => ref.absolutePath === target.absolutePath)) draft.references.push(target);
      } else draft.route = target;
      renderDraftAttachments(getSelectedSession());
    },
    removeReference(inputId, index) {
      const draft = referenceDraft(inputId), session = getSelectedSession();
      if (index === -1) draft.route = null;
      else draft.references.splice(index, 1);
      if (inputId === "composer-input") { resizeComposer(); renderComposerControls(session); }
      else renderDraftAttachments(session);
    },
    parameters: composerCommandParameters,
    apply: ({ session }, name, value) => session ? setComposerOption(session, name === "permission" ? "permissionMode" : name, value) : setNewComposerOption(name, value),
    clear: session => showNewSession({ fromSession: session }),
    turnAction: (type, session, turnId) => runTurnFeature(type, session.sessionId, turnId),
    sendNative: (session, prompt) => sendReply(prompt, { sessionId: session.sessionId, attachments: [] }),
    feedback: desktopFeedback,
    shortcuts: { newSession: showNewSession, toggleSidebar, searchSession: () => state.selectedId && state.canvas === "detail" ? openSessionSearch() : false },
    recentSessions: () => state.snapshot?.sessions || [],
    async loadSessions() {
      const lists = await Promise.all(["source=all", "source=bridge&status=archived"].map(async query => {
        const response = await fetch(`/api/sessions?${query}`);
        return response.ok ? (await response.json()).sessions || [] : [];
      }));
      return lists.flat();
    },
    selectSession: id => { selectSession(id, { direct: true }); state.followChainLatest = false; },
    settings: paletteSettings,
    extraCommands() {
      const button = $("btn-open-project");
      return state.canvas === "detail" && button && !button.classList.contains("hidden")
        ? [{ label: "在编辑器中打开当前项目", note: "Clef", run: () => button.click() }] : [];
    },
  }) ?? {
    annotate: (text) => text,
    hideCompletion() {},
    refresh() {},
    referenceTags: () => "",
    submit: () => false,
  };
  window.__clefComposerShortcut = composerMenus.shortcut;

  const phoneSettings = window.installPhoneSettings?.({
    root: $("settings-pane-phone"), esc, syncMarkup, token: BRIDGE_TOKEN, post: cliRequest, desktopCall, foreground, feedback: desktopFeedback,
    open: () => navigatePaletteSetting("phone"),
  });

  Object.assign(Attachments, Attachments.install?.({
    token: BRIDGE_TOKEN, desktop: isDesktop, desktopCall,
    currentOwner: () => state.canvas === "new" ? "new" : state.canvas === "detail" && !$("detail-composer").classList.contains("hidden") ? getSelectedSession()?.sessionId : "",
    draftFor(owner) {
      if (owner === "new") return state.newAttachmentDraft;
      const session = getSessionById(owner);
      return session ? composerDraft(session) : state.composerDrafts[owner];
    },
    changed(owner) {
      if (owner === "new") syncNewSessionAvailability();
      else if (state.selectedId === owner && getSelectedSession()) renderComposerControls(getSelectedSession());
    },
  }));
  standaloneFiles = window.createStandaloneFileTools?.({ $, esc, apiPost, desktopCall, isDesktop, feedback: desktopFeedback,
    settings: () => state.settings, changeEditor: render,
    openEditorSettings: () => navigatePaletteSetting("general", $("settings-workspace").querySelector(".general-setting-row")),
  });
  conversationSearch = window.createConversationSearch?.({ $, esc, apiPost, renderList: renderListView, render, feedback: desktopFeedback, displaySessionTitle,
    providerMark: session => providerMark(session.provider, "tiny", Boolean(session.customProviderId), `search-${session.sessionId}`),
    selectSession: id => selectSession(id, { direct: true, searchHit: true }),
    revealTurn({ sessionId, turnId, turn, source }) {
      if (state.selectedId !== sessionId) return;
      const key = `${sessionId}:${turnId}`;
      state.expandedTurns.add(key);
      state.expandedPrompts.add(key);
      for (const item of turn.injections || []) state.expandedPrompts.add(`${key}:${item.clientMessageId}`);
      if (source === "tool") for (const step of turn.steps || []) state.expandedActions.add(`${key}:${step.id}`);
      render();
      if (source === "tool" || source === "prompt") {
        for (const button of $("detail-stream").querySelectorAll("[data-group-key]")) {
          if (button.dataset.groupKey.startsWith(`${key}:`)) state.expandedGroups.add(button.dataset.groupKey);
        }
        render();
      }
    },
  });
  $("sidebar-status-legend").innerHTML = $("live-status-legend").innerHTML = taskStatusLegend();
  void standaloneFiles?.detect();
  installExperienceUI();
  state.tickTimer = setInterval(updateTimers, 1000);
  poll(true);
  void loadSettingsData().then(async () => { render(); await initializeOnboarding(); });
  void loadUpdaterStatus();
})();
