(() => {
  const FAST_POLL_MS = 1000;
  const IDLE_POLL_MS = 2500;
  const HIDDEN_POLL_MS = 15000;
  const BG_LIST_SYNC_MS = 5000;
  const WIDE_BREAKPOINT = 900;

  const $ = (id) => document.getElementById(id);
  const BRIDGE_TOKEN = document.querySelector('meta[name="bridge-token"]')?.getAttribute("content") || "";
  const isSidecarHost = Boolean(window.sidecar);
  const rawSearch = (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === "string" && window.__ANTIGRAVITY_SIDECAR_SEARCH__)
    ? (window.__ANTIGRAVITY_SIDECAR_SEARCH__.startsWith("?") ? window.__ANTIGRAVITY_SIDECAR_SEARCH__ : `?${window.__ANTIGRAVITY_SIDECAR_SEARCH__}`)
    : location.search;
  const urlParams = new URLSearchParams(rawSearch);

  function apiPost(url, jsonBody) {
    const headers = {};
    if (BRIDGE_TOKEN) headers["X-Bridge-Token"] = BRIDGE_TOKEN;
    const opts = { method: "POST", headers };
    if (jsonBody !== undefined) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(jsonBody);
    }
    if (isSidecarHost && typeof window.sidecar?.fetch === "function") {
      return window.sidecar.fetch(url, opts);
    }
    return fetch(url, opts);
  }
  const nativeHandler = window.webkit?.messageHandlers?.agentBridge;
  const isDesktop = Boolean(nativeHandler);
  let desktopPrevious = null;
  let infoVersionTimer = null;
  function desktopFeedback(text) {
    const el = $("desktop-feedback");
    el.textContent = text;
    el.classList.remove("hidden");
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.add("hidden"), 4000);
  }
  async function desktopCall(action, args = {}) {
    if (!nativeHandler) return null;
    try { return await nativeHandler.postMessage({ action, ...args }); }
    catch (e) { desktopFeedback(String(e.message || e)); return null; }
  }
  function syncDesktop(data) {
    if (!isDesktop || !data.desktop) return;
    const info = data.desktop;
    desktopCall("updateBadge", { running: info.running, waitingHigh: info.waitingHigh });
    const current = new Map(info.sessions.map((s) => [s.sessionId, s]));
    if (desktopPrevious) for (const session of current.values()) {
      const previous = desktopPrevious.get(session.sessionId);
      const high = session.status === "waiting_input" && session.riskLevel === "high";
      if (high && (previous?.status !== "waiting_input" || previous?.riskLevel !== "high")) {
        desktopCall("notify", { sessionId: session.sessionId, title: "任务需要确认", body: session.title });
      } else if (previous && ["running", "starting"].includes(previous.status) && ["completed", "failed"].includes(session.status)) {
        desktopCall("notify", { sessionId: session.sessionId, title: session.status === "completed" ? "任务已完成" : "任务执行失败", body: session.title });
      }
    }
    desktopPrevious = current;
  }
  const sidecarConvId = (typeof window.sidecar?.conversationId === "string" && window.sidecar.conversationId.trim()) || "";
  const explicitMasterId = urlParams.get("masterSessionId") || "";
  const initialMasterId = explicitMasterId || sidecarConvId;
  const initialSessionId = urlParams.get("sessionId") || "";

  const DEFAULT_CATALOG = {
    codex: { label: "Codex", models: ["gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6-astra"], efforts: ["low", "medium", "high", "xhigh", "ultra", "max"], defaultModel: "gpt-6.1-sol", defaultEffort: "max" },
    claude: { label: "Claude Code", models: ["", "opus", "sonnet", "haiku", "claude-opus-5-5"], efforts: ["", "low", "medium", "high", "xhigh", "max"], defaultModel: "", defaultEffort: "" },
    antigravity: { label: "Antigravity", models: [""], efforts: ["", "low", "medium", "high", "xhigh", "max"], defaultModel: "", defaultEffort: "" },
  };
  const DEFAULT_SETTINGS = {
    defaultProvider: "codex", customProviders: [],
    providers: Object.fromEntries(["codex", "claude", "antigravity"].map((key) => [key, {
      plan: { model: DEFAULT_CATALOG[key].defaultModel, effort: DEFAULT_CATALOG[key].defaultEffort },
      build: { model: DEFAULT_CATALOG[key].defaultModel, effort: DEFAULT_CATALOG[key].defaultEffort },
      permissionMode: "auto", defaultCwd: "", allowMasterOrchestration: true,
    }])),
  };
  function loadCollapsedChains() {
    try {
      const raw = globalThis.localStorage?.getItem("ab.collapsedChains");
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : []);
    } catch { return new Set(); }
  }
  function saveCollapsedChains(set) {
    try { globalThis.localStorage?.setItem("ab.collapsedChains", JSON.stringify([...set])); } catch {}
  }

  function loadSidebarCollapsed() {
    try { return globalThis.localStorage?.getItem("clef.sidebarCollapsed") === "1"; } catch { return false; }
  }
  function saveSidebarCollapsed(val) {
    try { globalThis.localStorage?.setItem("clef.sidebarCollapsed", val ? "1" : "0"); } catch {}
  }

  const state = {
    masterSessionId: initialMasterId,
    scope: initialMasterId ? "current" : "all",
    statusFilter: "all",
    provider: "all",
    source: ["bridge", "native", "all"].includes(urlParams.get("source")) ? urlParams.get("source") : "bridge",
    search: "",
    listEtag: "",
    snapshot: null,
    selectedId: initialSessionId || null,
    detailEtag: "",
    detailSession: null,
    lastListPollAtMs: 0,
    menuOpen: false,
    userBackedOut: false,
    sidecarFallbackChecked: false,
    followChainLatest: true,
    initialSelectionResolved: false,
    lastFilterKey: "",
    canvas: "detail", // "detail" | "new" | "settings"
    settings: DEFAULT_SETTINGS,
    catalog: DEFAULT_CATALOG,
    modelCatalog: {},
    cliAuth: {},
    cliVersions: {},
    updater: null,
    updaterChecking: false,
    updaterApplying: false,
    updaterError: "",
    settingsTab: "codex",
    settingsLoaded: false,
    metaMoreOpen: false,
    sidebarCollapsed: loadSidebarCollapsed(),
    collapsedChains: loadCollapsedChains(),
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
    detailInFlight: false,
    detailInFlightId: null,
    detailReqSeq: 0,
    composerSending: false,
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

  function formatSummaryStatus(s) {
    if (s.status === "waiting_input") {
      return s.questionInfo?.riskLevel === "high"
        ? `待用户确认：${formatCompactActionLabel(s.questionInfo?.question || "", 44)}`
        : `待主会话确认：${formatCompactActionLabel(s.questionInfo?.question || "", 44)}`;
    }
    const cs = s.currentStep;
    if (s.status === "running" || s.status === "starting") {
      if (!cs) return "正在执行中…";
      if (cs.kind === "thinking") {
        const hint = formatCompactActionLabel(cs.lastActionLabel, 42);
        return hint ? `思考中 · ${hint}` : "思考中…";
      }
      return formatCompactActionLabel(cs.label || "正在执行中…", 52);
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

  function renderLiveStatusRow(cs) {
    const dot = '<span class="live-pulse-dot"></span>';
    if (!cs) return `${dot}<span class="live-status-main">等待响应…</span>`;
    if (cs.kind === "thinking") {
      const start = cs.startedAtMs || Date.now();
      const elapsed = `<span class="live-elapsed" data-start="${start}">${formatDuration(Date.now() - start)}</span>`;
      return `${dot}<span class="live-status-main">${esc(cs.label || "思考中")}</span><span class="live-status-sep">·</span><span class="live-status-time">${elapsed}</span>`;
    }
    const label = cs.kind === "commandExecution"
      ? formatCommandActionLabel({ label: cs.label, detail: cs.detail }, true)
      : formatCompactActionLabel(cs.label || "正在执行中…", 68);
    if (typeof cs.durationMs === "number" && Number.isFinite(cs.durationMs)) {
      return `${dot}<span class="live-status-main">${esc(label)}</span><span class="live-status-sep">·</span><span class="live-status-time">${esc(formatDuration(cs.durationMs))}</span>`;
    }
    if (cs.startedAtMs) {
      const elapsed = `<span class="live-elapsed" data-start="${cs.startedAtMs}">${formatDuration(Date.now() - cs.startedAtMs)}</span>`;
      return `${dot}<span class="live-status-main">${esc(label)}</span><span class="live-status-sep">·</span><span class="live-status-time">${elapsed}</span>`;
    }
    return `${dot}<span class="live-status-main">${esc(label)}</span>`;
  }

  // ==================== MARKDOWN & IMAGES ====================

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

  function renderMarkdown(raw, sessionId = state.selectedId || "") {
    const text = String(raw || "").trim();
    if (!text) return "";
    const parts = text.split(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g);
    let html = "";
    for (let i = 0; i < parts.length; i += 3) {
      if (parts[i]) html += renderProseBlocks(parts[i], sessionId);
      if (i + 2 < parts.length) html += `<pre><code>${esc(parts[i + 2])}</code></pre>`;
    }
    return html;
  }

  function renderInline(line, sessionId = state.selectedId || "") {
    const segments = String(line || "").split(/(`[^`]+`)/g);
    return segments
      .map((seg) => {
        if (seg.startsWith("`") && seg.endsWith("`") && seg.length >= 2) {
          return `<code>${esc(seg.slice(1, -1))}</code>`;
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
            return keepLink(`<button type="button" class="md-file-link" data-action="copy" data-text="${esc(cleanPath)}" title="点击复制路径: ${esc(cleanPath)}">${label}</button>`);
          })
          .replace(/(?:clef|agentbridge):\/\/session\/([0-9a-fA-F-]{8,64})(?![A-Za-z0-9/_?#%.-])/g,
            (_, id) => keepLink(`<button type="button" class="md-file-link" data-action="select" data-id="${esc(id)}">桌面端打开</button>`))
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
    if (s.status === "waiting_input" && s.questionInfo?.riskLevel === "high") return "waiting_high";
    return s.status;
  }

  const isActiveSession = (s) => ["running", "starting", "waiting_input"].includes(s.status);
  const isBridgeSession = (s) => !s.readonlyNative && s.source !== "native";
  const sessionPriority = (s) => s.status === "waiting_input" && s.questionInfo?.riskLevel === "high" ? 3
    : ["running", "starting"].includes(s.status) ? 2 : s.status === "waiting_input" ? 1 : 0;
  const compareSessions = (a, b) => sessionPriority(b) - sessionPriority(a) || (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
  const chronological = (a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0) || (a.updatedAtMs || 0) - (b.updatedAtMs || 0) || a.sessionId.localeCompare(b.sessionId);
  const isPlatformMaster = (s) => Boolean(s && (s.sessionRole === "master" || (s.masterSessionId && s.sessionId === s.masterSessionId)));
  const chronologicalChain = (a, b) => {
    const am = isPlatformMaster(a) ? 1 : 0;
    const bm = isPlatformMaster(b) ? 1 : 0;
    if (am !== bm) return bm - am;
    return chronological(a, b);
  };

  function chainSiblings(session, sessions = state.snapshot?.sessions || []) {
    if (!isBridgeSession(session) || !session.masterSessionId) return [];
    return sessions.filter((s) => isBridgeSession(s) && s.masterSessionId === session.masterSessionId).sort(chronologicalChain);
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
    const rawMode = String(session.permissionMode || "").trim();
    const rawSandbox = String(session.sandbox || "").trim();
    if (!rawMode && !rawSandbox && !session.readOnly) return null;

    const effective = rawMode || (
      isReadOnlySession(session) ? "read-only"
        : rawSandbox === "bypassPermissions" || rawSandbox === "danger-full-access" ? "turbo"
        : rawSandbox === "accept-edits" || rawSandbox === "acceptEdits" || rawSandbox === "accept-edits+sandbox" ? "accept-edits"
        : rawSandbox === "workspace-write" ? "auto"
        : ""
    );
    if (!effective) return null;

    if (effective === "read-only") {
      return { label: "只读权限", cls: "is-readonly", title: "只读权限：仅允许读取与检索，禁止修改文件" };
    }
    if (effective === "turbo") {
      return { label: "完全放行", cls: "is-turbo", title: "Turbo 完全放行：绕过审批与沙箱限制，所有命令直接执行" };
    }
    if (effective === "accept-edits" || (effective === "auto" && session.provider === "antigravity")) {
      return {
        label: "允许编辑",
        cls: "is-writable",
        title: session.provider === "antigravity" && effective === "auto"
          ? "允许编辑（Antigravity 自动模式回落）：沙箱内可编辑文件并执行白名单命令，高危命令自动拦截"
          : "允许编辑：沙箱内可编辑文件并执行白名单命令，高危命令自动拦截",
      };
    }
    return { label: "自动权限", cls: "is-writable", title: "自动权限：工作区内自动审批常规操作，危险命令仍受限" };
  }

  function isLatestInChain(session, sessions = state.snapshot?.sessions || []) {
    if (!session || !isBridgeSession(session) || !session.masterSessionId) return false;
    const siblings = chainSiblings(session, sessions);
    return !siblings.length || siblings.at(-1)?.sessionId === session.sessionId;
  }

  function currentFilterKey() {
    return `${state.scope}|${state.source}|${state.provider}|${state.statusFilter}`;
  }

  function maybeAutoFollowChain(nextSnapshot, filterChanged) {
    if (filterChanged || state.canvas !== "detail" || state.userBackedOut || !state.selectedId || !state.followChainLatest) {
      return false;
    }
    if (state.composerSending) return false;
    const input = $("composer-input");
    if (input && (input.value?.trim() || document.activeElement === input)) return false;

    const sessions = nextSnapshot?.sessions || [];
    const cur = sessions.find((s) => s.sessionId === state.selectedId)
      || (state.detailSession?.sessionId === state.selectedId ? state.detailSession : null);
    if (!cur || !isBridgeSession(cur) || !cur.masterSessionId || isActiveSession(cur)) return false;

    const siblings = chainSiblings(cur, sessions);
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
      if (sum?.estimatedOnly || usage.estimatedOnly) return { total: (sum?.total || 0) + usage.total, estimatedOnly: true };
      return Object.fromEntries(["input", "cacheRead", "cacheWrite", "output", "reasoning", "total"].map((key) => [key, (sum?.[key] || 0) + (usage[key] || 0)]));
    }, null);
  }

  function getFilteredSessionGroups() {
    const groups = [], masters = new Map();
    for (const session of state.snapshot?.sessions || []) {
      let group = isBridgeSession(session) && session.masterSessionId ? masters.get(session.masterSessionId) : null;
      if (!group) {
        group = { sessions: [] };
        groups.push(group);
        if (isBridgeSession(session) && session.masterSessionId) masters.set(session.masterSessionId, group);
      }
      group.sessions.push(session);
    }
    for (const group of groups) {
      group.sessions.sort(chronologicalChain);
      group.isChain = group.sessions.length >= 2;
      group.masterSessionId = group.sessions[0]?.masterSessionId || "";
      group.latest = group.sessions.at(-1);
      group.priority = group.sessions.slice().sort(compareSessions)[0];
      group.active = group.sessions.some(isActiveSession);
      group.updatedAtMs = Math.max(...group.sessions.map((s) => s.updatedAtMs || 0));
      group.usage = sumUsage(group.sessions);
    }
    groups.sort((a, b) => sessionPriority(b.priority) - sessionPriority(a.priority) || b.updatedAtMs - a.updatedAtMs);
    const q = state.search.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter((group) => group.sessions.some((s) => [
        s.title,
        s.masterTitle,
        s.masterSessionId,
        s.project,
        s.lastPreview,
        s.sessionId,
        s.masterCallerLabel,
        s.providerLabel,
        s.readonlyNative ? "原生 本机" : "桥接",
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
    for (const [scale, suffix, digits] of [[1e9, "B", 2], [1e6, "M", 2], [1e3, "K", 1]]) {
      if (value >= scale) return `${Number((value / scale).toFixed(digits))}${suffix}`;
    }
    return String(value);
  }

  const exactTokens = (value) => (value || 0).toLocaleString("en-US");
  const usagePercent = (value, total) => total > 0 ? value / total * 100 : 0;
  const newInput = (usage) => Math.max(0, usage.input - usage.cacheRead - usage.cacheWrite);

  function usageTitle(usage) {
    if (usage.estimatedOnly) return `总计约 ${exactTokens(usage.total)} Token`;
    return `总计 ${exactTokens(usage.total)} · 输入 ${exactTokens(usage.input)} · 新输入 ${exactTokens(newInput(usage))} · 缓存命中 ${exactTokens(usage.cacheRead)} · 缓存写 ${exactTokens(usage.cacheWrite)} · 输出 ${exactTokens(usage.output)} · 思考 ${exactTokens(usage.reasoning)} Token`;
  }

  function renderUsageSummary(usage, className = "row-usage") {
    if (!usage) return "";
    const text = usage.estimatedOnly ? `总计 ${formatTokens(usage.total)}`
      : usage.input > 0 ? `新入 ${formatTokens(newInput(usage))} · 缓存 ${usagePercent(usage.cacheRead, usage.input).toFixed(0)}%`
      : `输出 ${formatTokens(usage.output)}`;
    return `<span class="usage-mini ${className}" title="${esc(usageTitle(usage))}">${esc(text)}</span>`;
  }

  function getSelectedSession() {
    if (!state.selectedId) return null;
    if (state.detailSession && state.detailSession.sessionId === state.selectedId) return state.detailSession;
    return state.snapshot?.sessions?.find((s) => s.sessionId === state.selectedId) || null;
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

  function resetComposerConfirm() {
    const btn = $("btn-composer-send");
    if (!btn) return;
    clearTimeout(btn._confirmTimer);
    btn.classList.remove("confirming");
    if (!state.composerSending) btn.textContent = "发送续接";
  }

  function selectSession(id) {
    const changed = state.selectedId !== id;
    const target = (state.snapshot?.sessions || []).find((s) => s.sessionId === id)
      || (state.detailSession?.sessionId === id ? state.detailSession : null);
    state.selectedId = id;
    state.followChainLatest = target ? isLatestInChain(target) : true;
    state.canvas = "detail";
    state.menuOpen = false;
    state.autoFollow = true;
    if (changed) {
      state.detailEtag = "";
      state.detailInFlight = false;
      state.detailInFlightId = null;
      state.detailReqSeq += 1;
      if (state.detailSession?.sessionId !== id) state.detailSession = null;
      showComposerMsg("");
      resetComposerConfirm();
      if (state.logDrawerOpen) fetchLogs(id);
    }
    render();
    scrollToBottom(false);
    pollDetail(true);
  }

  function backToList() {
    state.canvas = "detail";
    state.selectedId = null;
    state.userBackedOut = true;
    state.menuOpen = false;
    state.logDrawerOpen = false;
    $("log-drawer").classList.add("hidden");
    render();
    pollList(false);
  }

  function updateFilterUI() {
    const hasCurrent = Boolean(state.masterSessionId);
    $("scope-row").classList.toggle("hidden", !hasCurrent);
    document.querySelector(".source-tabs")?.classList.toggle("hidden", state.scope === "current");
    for (const btn of document.querySelectorAll(".scope-tab[data-scope]")) {
      btn.classList.toggle("active", btn.dataset.scope === state.scope);
    }
    for (const btn of document.querySelectorAll(".source-tab[data-source]")) {
      btn.classList.toggle("active", btn.dataset.source === state.source);
      btn.setAttribute("aria-selected", String(btn.dataset.source === state.source));
    }
    for (const btn of document.querySelectorAll(".status-tab[data-status]")) {
      btn.classList.toggle("active", btn.dataset.status === state.statusFilter);
    }
    for (const chip of document.querySelectorAll(".filter-chip")) {
      chip.classList.toggle("active", chip.dataset.provider === state.provider);
    }
  }

  // ==================== LIST PANE ====================

  function renderSessionRow(s, chainIndex = null) {
    const isRunning = s.status === "running" || s.status === "starting";
    const isHigh = s.status === "waiting_input" && s.questionInfo?.riskLevel === "high";
    const isSelected = s.sessionId === state.selectedId;
    const subText = formatSummaryStatus(s);
    const rightTime =
      isRunning && s.turnStartedAtMs
        ? `<span class="live-elapsed" data-start="${s.turnStartedAtMs}">${formatDuration(Date.now() - s.turnStartedAtMs)}</span>`
        : isHigh
          ? "待确认"
          : chainIndex !== null && s.lastDurationMs
            ? esc(formatDuration(s.lastDurationMs))
            : `${s.lastDurationMs ? `${esc(formatDuration(s.lastDurationMs))} · ` : ""}${esc(formatRelativeTime(s.updatedAtMs))}`;

    const rowCls = [
      "session-row",
      chainIndex !== null ? "chain-step" : "",
      isRunning ? "is-running-card" : "",
      isHigh ? "is-high-alert" : "",
      isSelected ? "is-selected" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const isMaster = isPlatformMaster(s);
    const stepBadge = chainIndex !== null
      ? (isMaster ? '<span class="master-tag">主</span>' : `<span class="chain-step-index">#${chainIndex + 1}</span>`)
      : "";
    return `
      <div class="${rowCls}" role="listitem" tabindex="0" data-action="select" data-id="${esc(s.sessionId)}">
        <div class="row-top">
          <div class="row-title-wrap">
            ${stepBadge}
            <span class="status-dot ${esc(dotStatusClass(s))}"></span>
            <span class="row-title" title="${esc(s.title)}">${esc(s.title)}</span>
          </div>
          <span class="row-time ${isRunning ? "is-running" : isHigh ? "is-alert" : ""}">${rightTime}</span>
        </div>
        <div class="row-bottom">
          <div class="row-meta-line">
            <span class="flow-tag provider-${esc(s.provider)}">${s.readonlyNative ? `原生 ${esc(s.providerLabel)}` : chainIndex !== null ? esc(s.providerLabel) : isMaster ? esc(s.providerLabel) : `${esc(s.masterCallerLabel)} → ${esc(s.providerLabel)}`}</span>
            ${chainIndex === null && isMaster ? '<span class="master-tag">主</span>' : ""}
            ${s.legacy ? '<span class="legacy-tag">旧桥</span>' : s.readonlyNative ? '<span class="native-tag">只读</span>' : ""}
            <span class="row-sub-text ${isHigh ? "is-alert" : ""}" title="${esc(subText)}">${esc(subText)}</span>
          </div>
          <div class="row-bottom-right">
            ${renderUsageSummary(s.usage, "row-usage-inline")}
            <div class="row-hover-actions">
              ${s.takeoverCommand ? `<button type="button" class="row-mini-btn" data-action="copy" data-text="${esc(s.takeoverCommand)}" title="复制终端接管命令">复制</button>` : ""}
              ${!isRunning ? `<button type="button" class="row-mini-btn danger" data-action="delete-session" data-id="${esc(s.sessionId)}" data-compact="1" title="${s.readonlyNative ? "隐藏原生会话（保留原文件）" : s.legacy ? "移除旧桥历史记录" : "删除此会话记录"}">删</button>` : ""}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function renderSessionGroup(group) {
    if (!group.isChain) return renderSessionRow(group.latest);
    const latest = group.latest;
    const masterId = group.masterSessionId || latest.masterSessionId;
    const isCollapsed = !state.search.trim() && state.collapsedChains.has(masterId);
    const isSelectedChain = isCollapsed && group.sessions.some((s) => s.sessionId === state.selectedId);
    const started = Math.min(...group.sessions.map((s) => s.createdAtMs || group.updatedAtMs));
    const span = group.updatedAtMs > started ? formatDuration(group.updatedAtMs - started) : formatRelativeTime(group.updatedAtMs);
    const title = latest.masterTitle || latest.title || "主会话调用链";
    const chevronSvg = '<svg class="chain-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg>';
    return `<div class="chain-card ${isCollapsed ? "is-collapsed" : ""} ${isSelectedChain ? "is-selected" : ""}" role="group" aria-label="${esc(title)} 调用链" data-master-id="${esc(masterId)}" data-latest-id="${esc(latest.sessionId)}">
      <div class="chain-head">
        <button type="button" class="chain-toggle-btn" data-action="toggle-chain" data-master-id="${esc(masterId)}" aria-expanded="${!isCollapsed}" title="${isCollapsed ? "展开调用链" : "收起调用链"}">${chevronSvg}</button>
        <div class="chain-head-main" role="button" tabindex="0" data-action="select-chain" data-master-id="${esc(masterId)}" data-latest-id="${esc(latest.sessionId)}" title="点击查看调用链最后一个会话：${esc(latest.title)}">
          <div class="row-top"><div class="row-title-wrap"><span class="status-dot ${esc(dotStatusClass(group.priority))}"></span><span class="chain-title" title="${esc(title)}">${esc(title)}</span></div><span class="row-time" title="调用链时间跨度">${esc(span)}</span></div>
          <div class="chain-meta"><span>${esc(latest.masterCallerLabel || latest.masterCaller)} · ${group.sessions.length} 步</span>${renderUsageSummary(group.usage, "chain-usage")}</div>
        </div>
      </div>
      ${isCollapsed ? "" : `<div class="chain-steps">${group.sessions.map((s, index) => renderSessionRow(s, index)).join("")}</div>`}
    </div>`;
  }

  function renderListView() {
    const snap = state.snapshot;
    if (!snap) return;

    $("list-live-dot").classList.toggle("busy", snap.runningCount > 0);
    const rb = $("list-running-badge");
    if (snap.runningCount > 0) {
      rb.textContent = `运行中 ${snap.runningCount}`;
      rb.classList.remove("hidden");
    } else {
      rb.classList.add("hidden");
    }

    const ab = $("list-alert-badge");
    if (snap.waitingHighCount > 0) {
      ab.textContent = `待确认 ${snap.waitingHighCount}`;
      ab.classList.remove("hidden");
    } else {
      ab.classList.add("hidden");
    }

    const counts = snap.counts || { all: snap.totalCount || 0, active: snap.runningCount || 0, history: 0 };
    $("cnt-all").textContent = String(counts.all ?? 0);
    $("cnt-active").textContent = String(counts.active ?? 0);
    $("cnt-history").textContent = String(counts.history ?? 0);

    const filtered = getFilteredSessionGroups();
    const listEl = $("list-items");
    const emptyEl = $("list-empty");

    if (!filtered.length) {
      if (listEl.dataset.sig !== "empty") {
        listEl.innerHTML = "";
        listEl.dataset.sig = "empty";
      }
      $("list-empty-title").textContent = state.search.trim() ? `未找到匹配「${state.search.trim()}」的会话` : "暂无匹配会话";
      emptyEl.classList.remove("hidden");
      return;
    }

    emptyEl.classList.add("hidden");
    const collapsedSig = [...state.collapsedChains].sort().join(",");
    const listSig =
      state.search.trim() +
      "||" +
      collapsedSig +
      "||" +
      filtered.flatMap((group) => group.sessions)
        .map(
          (s) =>
            `${s.sessionId}:${s.masterSessionId}:${s.masterTitle}:${s.sessionRole || ""}:${s.createdAtMs}:${s.status}:${s.title}:${s.provider}:${s.updatedAtMs}:${s.totalTurns}:${s.currentStep?.kind || ""}:${s.currentStep?.label || ""}:${s.deniedCount}:${s.questionInfo?.riskLevel || ""}:${JSON.stringify(s.usage)}`
        )
        .join("|");

    if (listEl.dataset.sig !== listSig) {
      listEl.dataset.sig = listSig;
      const activeList = filtered.filter((group) => group.active);
      const historyList = filtered.filter((group) => !group.active);
      const activeCount = activeList.reduce((n, group) => n + group.sessions.length, 0);
      const historySessions = historyList.flatMap((group) => group.sessions);
      const clearableCount = historySessions.filter(isBridgeSession).length;

      const parts = [];
      if (activeList.length) {
        parts.push(`<div class="list-section-head"><span>进行中 / 待确认（${activeCount}）</span></div>`);
        parts.push(...activeList.map(renderSessionGroup));
      }
      if (historyList.length) {
        parts.push(
          `<div class="list-section-head"><span>历史会话（${historySessions.length}）</span>${clearableCount ? `<button type="button" class="clear-hist-btn" data-action="clear-history" data-count="${clearableCount}" title="清理已结束桥接与旧桥记录">清理已完成</button>` : ""}</div>`
        );
        parts.push(...historyList.map(renderSessionGroup));
      }
      listEl.innerHTML = parts.join("");
    }

    // Keep selection highlight synchronized without destroying hover/confirm DOM states
    for (const row of listEl.querySelectorAll(".session-row[data-id]")) {
      row.classList.toggle("is-selected", row.dataset.id === state.selectedId);
    }
    const selMaster = getSelectedSession()?.masterSessionId || "";
    for (const card of listEl.querySelectorAll(".chain-card[data-master-id]")) {
      const collapsed = card.classList.contains("is-collapsed");
      card.classList.toggle("is-selected", Boolean(collapsed && selMaster && card.dataset.masterId === selMaster));
    }
  }

  // ==================== DETAIL PANE (INCREMENTAL DOM) ====================

  function renderFlowItem(step, keyPrefix, sessionId = state.selectedId || "") {
    if (!step) return "";
    if (step.kind === "agentMessage") {
      const txt = (step.detail || "").trim();
      return txt ? `<div class="flow-prose">${renderMarkdown(txt, sessionId)}</div>` : "";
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
    if (step.kind === "reasoning") {
      if (step.status !== "running" && !(step.detail || "").trim()) return "";
      const key = `${keyPrefix}:${step.id}`;
      const open = step.status === "running" || state.expandedActions.has(key);
      return `
        <div class="flow-action">
          <button type="button" class="flow-action-row ${step.detail ? "" : "no-expand"}" ${step.detail ? `data-action="toggle-action" data-key="${esc(key)}"` : ""}>
            <span class="flow-action-icon">${actionIconSvg("reasoning")}</span>
            <span class="flow-action-text">${step.status === "running" ? "正在思考…" : "思考过程"}</span>
          </button>
          ${step.detail && open ? `<div class="flow-action-detail prose" data-detail-key="${esc(key)}">${esc(step.detail)}</div>` : ""}
        </div>
      `;
    }

    const key = `${keyPrefix}:${step.id}`;
    const isRunning = step.status === "running";
    const isDenied = Boolean(step.denied || step.kind === "deniedAction");
    const chunks = [];
    if (step.kind === "commandExecution") {
      if (step.detail) chunks.push(`$ ${step.detail}`);
      if (step.outputPreview) chunks.push(step.outputPreview);
    } else {
      if (step.detail && step.detail !== step.label) chunks.push(step.detail);
      if (step.outputPreview) chunks.push(step.outputPreview);
    }
    const hasBody = chunks.length > 0;
    const isOpen = isRunning || isDenied || state.expandedActions.has(key);

    let displayLabel = formatCompactActionLabel(step.label || step.kind, 90);
    if (step.kind === "commandExecution" && !isDenied) {
      displayLabel = formatCommandActionLabel(step, isRunning);
    } else if (step.kind === "fileChange" && !isDenied) {
      displayLabel = String(step.label || "修改了文件").replace(/^修改文件/, "已修改").replace(/^正在修改文件/, "正在修改");
    }

    return `
      <div class="flow-action">
        <button type="button" class="flow-action-row ${isRunning ? "is-running" : ""} ${isDenied ? "is-denied" : ""} ${hasBody ? "" : "no-expand"}" ${hasBody ? `data-action="toggle-action" data-key="${esc(key)}"` : ""}>
          <span class="flow-action-icon">${actionIconSvg(isDenied ? "deniedAction" : step.kind)}</span>
          <span class="flow-action-text">${esc(displayLabel)}</span>
        </button>
        ${hasBody && isOpen ? `<div class="flow-action-detail" data-detail-key="${esc(key)}">${esc(chunks.join("\n\n"))}</div>` : ""}
      </div>
    `;
  }

  function summarizeGroup(items) {
    let cmds = 0, files = 0, imgs = 0, denied = 0, tools = 0;
    for (const s of items) {
      if (s.denied || s.kind === "deniedAction") denied++;
      else if (s.kind === "commandExecution") cmds++;
      else if (s.kind === "fileChange") files++;
      else if (s.kind === "imageView") imgs++;
      else tools++;
    }
    const parts = [];
    if (cmds) parts.push(`运行了 ${cmds} 条命令`);
    if (files) parts.push(`编辑了 ${files} 处文件`);
    if (imgs) parts.push(`查看了 ${imgs} 张图片`);
    if (tools) parts.push(`调用了 ${tools} 项工具`);
    if (denied) parts.push(`被拒绝 ${denied} 项`);
    return parts.join("、") || `完成了 ${items.length} 个步骤`;
  }

  function renderStepSequence(rawSteps, keyPrefix, isLiveTurn, sessionId = state.selectedId || "") {
    const visible = (rawSteps || []).filter((st) => {
      if (!st) return false;
      if (st.kind === "reasoning" && st.status !== "running" && !(st.detail || "").trim()) return false;
      if (st.kind === "agentMessage" && !(st.detail || "").trim()) return false;
      return true;
    });

    const segments = [];
    for (const st of visible) {
      if (st.kind === "agentMessage" || st.denied || st.kind === "deniedAction") {
        segments.push({ type: "single", step: st });
      } else {
        const prev = segments[segments.length - 1];
        if (prev && prev.type === "actions") prev.items.push(st);
        else segments.push({ type: "actions", items: [st] });
      }
    }

    const out = [];
    const renderGroup = (items, gKey) => {
      const open = state.expandedGroups.has(gKey);
      const inner = open
        ? `<div class="flow-group-body">${items.map((st) => renderFlowItem(st, keyPrefix, sessionId)).filter(Boolean).join("")}</div>`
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

    segments.forEach((seg, idx) => {
      if (seg.type === "single") {
        const h = renderFlowItem(seg.step, keyPrefix, sessionId);
        if (h) out.push(h);
        return;
      }
      const items = seg.items;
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

  function captureScroll(root) {
    const map = new Map();
    if (!root) return map;
    for (const el of root.querySelectorAll(".flow-action-detail[data-detail-key]")) {
      if (el.scrollTop > 0) map.set(el.dataset.detailKey, el.scrollTop);
    }
    return map;
  }

  function restoreScroll(root, map) {
    if (!root || !map.size) return;
    for (const el of root.querySelectorAll(".flow-action-detail[data-detail-key]")) {
      const v = map.get(el.dataset.detailKey);
      if (v) el.scrollTop = v;
    }
  }

  function renderUserBubble(text, promptKey, images = [], sessionId = state.selectedId || "") {
    const raw = String(text || "").trim();
    const imgList = Array.isArray(images) ? images : [];
    if (!raw && !imgList.length) return "";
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
        ${stripHtml}
        ${raw ? `<div class="msg-user-body ${isOpen ? "" : "is-clamped"}">${renderMarkdown(raw, sessionId)}</div>` : ""}
        ${isLong ? `<button type="button" class="msg-user-toggle" data-action="toggle-prompt" data-prompt-key="${esc(promptKey)}">${isOpen ? "收起提示词" : `展开完整提示词（${raw.length} 字）`}</button>` : ""}
      </div>
    `;
  }

  function buildCompletedTurnDescriptor(session, turn) {
    const turnKey = `${session.sessionId}:${turn.turnId}`;
    const isExpanded = state.expandedTurns.has(turnKey);
    const promptExpanded = state.expandedPrompts.has(turnKey);
    const steps = turn.steps || [];
    const lastStep = steps[steps.length - 1];
    const finalText = turn.finalMessage || turn.latestMessage || "";
    const sig = [
      turn.status,
      turn.durationMs ?? "",
      steps.length,
      lastStep?.id || "",
      (turn.userMessage || "").length,
      promptExpanded ? 1 : 0,
      finalText.length,
      isExpanded ? 1 : 0,
      isExpanded ? expandedSigForPrefix(`${turnKey}:`) : "",
    ].join("|");

    return {
      key: `turn:${turn.turnId}`,
      type: "turn",
      sig,
      renderHtml: () => {
        const durLabel = turn.durationMs ? `用时 ${formatDuration(turn.durationMs)}` : "过程详情";
        const visible = steps.filter((s) => !(s.kind === "reasoning" && !s.detail));
        const hasProcess = visible.some((s) => s.kind !== "agentMessage");
        let bodyHtml = "";
        if (hasProcess && isExpanded) {
          bodyHtml = renderStepSequence(visible, turnKey, false, session.sessionId).join("");
        } else if (finalText) {
          const deniedSteps = visible.filter((s) => s.denied || s.kind === "deniedAction");
          const deniedHtml = deniedSteps.map((s) => renderFlowItem(s, turnKey, session.sessionId)).join("");
          bodyHtml = `${deniedHtml}<div class="flow-prose">${renderMarkdown(finalText, session.sessionId)}</div>`;
        } else if (hasProcess) {
          bodyHtml = renderStepSequence(visible, turnKey, false, session.sessionId).join("");
        }

        const leftHead = hasProcess
          ? `<button type="button" class="turn-duration-btn ${isExpanded ? "" : "collapsed"}" data-action="toggle-turn" data-turn-key="${esc(turnKey)}">
              <span>${esc(durLabel)}</span>
              <svg class="dur-chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg>
            </button>`
          : turn.durationMs
            ? `<div class="turn-duration-btn" style="cursor:default"><span>${esc(durLabel)}</span></div>`
            : `<span></span>`;

        const copyBtn = finalText
          ? `<button type="button" class="turn-copy-reply" data-action="copy" data-text="${esc(finalText)}" title="复制本轮最终回复">复制回复</button>`
          : "";

        const headerHtml = leftHead || copyBtn ? `<div class="turn-head-row">${leftHead}${copyBtn}</div>` : "";
        return `
          <div class="turn-group" data-block-key="turn:${esc(turn.turnId)}" data-sig="${esc(sig)}">
            ${turn.userMessage || turn.userImages?.length ? renderUserBubble(turn.userMessage, turnKey, turn.userImages, session.sessionId) : ""}
            ${headerHtml}
            ${bodyHtml ? `<div class="turn-flow">${bodyHtml}</div>` : ""}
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
    const lastStep = steps[steps.length - 1];
    const startMs = session.turnStartedAtMs || runningTurn?.startedAtMs || Date.now();
    const cs = session.currentStep;

    const promptExpanded = state.expandedPrompts.has(keyPrefix);
    const headSig = `${prompt.length}|${promptExpanded ? 1 : 0}|${startMs}`;
    const stepsSig = [
      steps.length,
      steps.map((s) => `${s.id || ""}:${s.status || ""}:${(s.detail || "").length}:${(s.outputPreview || "").length}`).join(","),
      expandedSigForPrefix(`${keyPrefix}:`),
    ].join("|");
    const ls = session.liveStream;
    const streamText = ls?.text || "";
    const streamThinking = ls?.thinking || "";
    const streamSig = `${streamText.length}|${streamText.slice(-32)}|${streamThinking.length}`;
    const statusSig = [cs?.kind || "", cs?.label || "", cs?.lastActionLabel || "", cs?.durationMs ?? "", cs?.startedAtMs || ""].join("|");

    const renderHead = () => `
      ${prompt || runningTurn?.userImages?.length ? renderUserBubble(prompt, keyPrefix, runningTurn?.userImages, session.sessionId) : ""}
      <div class="turn-duration-btn" style="cursor:default">
        <span class="status-dot running"></span>
        <span>进行中 <span class="live-elapsed" data-start="${startMs}">${formatDuration(Date.now() - startMs)}</span></span>
      </div>
    `;
    const renderSteps = () => renderStepSequence(steps, keyPrefix, true, session.sessionId).join("");
    const renderLiveStream = () => {
      const parts = [];
      if (streamThinking) parts.push(`<div class="live-stream-thinking">${esc(streamThinking)}</div>`);
      if (streamText) parts.push(`<div class="live-stream-text">${esc(streamText)}<span class="live-stream-cursor" aria-hidden="true"></span></div>`);
      return parts.join("");
    };
    const renderStatus = () => renderLiveStatusRow(cs);
    const statusLabelText = !cs ? "等待响应…"
      : cs.kind === "thinking" ? (cs.label || "思考中")
      : cs.kind === "commandExecution" ? formatCommandActionLabel({ label: cs.label, detail: cs.detail }, true)
      : formatCompactActionLabel(cs.label || "正在执行中…", 68);
    const statusShapeSig = `${cs?.kind || ""}|${cs?.durationMs ?? ""}|${cs?.startedAtMs || ""}`;

    return {
      key: `active:${activeTurnId}`,
      type: "active",
      headSig,
      stepsSig,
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
            <div class="turn-live-stream${streamText || streamThinking ? "" : " hidden"}">${renderLiveStream()}</div>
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
        mutated = true;
        return;
      }
      if (d.type === "active") {
        if (node.dataset.headSig !== d.headSig) {
          const el = node.querySelector(".turn-active-head");
          if (el) el.innerHTML = d.renderHead();
          node.dataset.headSig = d.headSig;
          mutated = true;
        }
        if (node.dataset.stepsSig !== d.stepsSig) {
          const el = node.querySelector(".turn-active-steps");
          if (el) {
            const sc = captureScroll(el);
            el.innerHTML = d.renderSteps();
            restoreScroll(el, sc);
          }
          node.dataset.stepsSig = d.stepsSig;
          mutated = true;
        }
        if (node.dataset.streamSig !== d.streamSig) {
          const el = node.querySelector(".turn-live-stream");
          if (el) {
            const html = d.renderLiveStream();
            el.innerHTML = html;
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
        const sc = captureScroll(node);
        const rep = createElFromHtml(d.renderHtml());
        restoreScroll(rep, sc);
        node.replaceWith(rep);
        node = rep;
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
      ...b.tasks.map((t) => `${t.sessionId}:${t.state}:${t.diff?.shortstat || ""}:${(t.diff?.files || []).length}`),
    ].join("|");
    if (wrap.dataset.sig === sig) return;
    wrap.dataset.sig = sig;

    const tasksHtml = b.tasks
      .map((t) => {
        const isCurrent = t.sessionId === session.sessionId;
        const stCls = t.state === "running" || t.state === "starting" ? "running" : t.state === "failed" ? "failed" : "completed";
        const filesText = t.diff?.files?.length ? t.diff.files.join("\n") : "（工作区暂无未提交变更）";
        const statText = t.diff?.shortstat || (t.state === "done" || t.state === "completed" ? "已完成" : t.state);
        return `
          <details class="batch-task-item">
            <summary>
              <span style="display:inline-flex;align-items:center;gap:7px;min-width:0">
                <span class="status-dot ${stCls}"></span>
                <strong>${esc(t.label || `任务 #${t.index + 1}`)}</strong>
                <span class="flow-tag provider-${esc(t.provider || "codex")}">${esc(t.provider || "codex")}</span>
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
            <div class="batch-task-files">${t.branch ? `分支: ${esc(t.branch)}\n` : ""}${t.worktree ? `目录: ${esc(t.worktree)}\n\n` : ""}${esc(filesText)}</div>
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
    box.innerHTML = sessions
      .map(
        (s) => `
          <button class="switcher-opt ${s.sessionId === state.selectedId ? "selected" : ""}" type="button" data-action="select" data-id="${esc(s.sessionId)}">
            <span class="status-dot ${esc(dotStatusClass(s))}"></span>
            <span class="switcher-opt-main">
              <div class="switcher-opt-title">${esc(s.title)}</div>
              <div class="switcher-opt-sub">${esc(s.masterCallerLabel)} → ${esc(s.providerLabel)} · ${esc(formatSummaryStatus(s))}</div>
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
    if (siblings.length < 2) {
      bar.innerHTML = "";
      return;
    }
    const latest = siblings.at(-1);
    bar.innerHTML = `<span class="chain-master" title="${esc(latest.masterTitle)}">主: ${esc(latest.masterCallerLabel || latest.masterCaller)}</span>${siblings.map((s, index) => {
      const running = ["running", "starting"].includes(s.status);
      const duration = running && s.turnStartedAtMs
        ? `<span class="live-elapsed" data-start="${s.turnStartedAtMs}">${esc(formatDuration(Date.now() - s.turnStartedAtMs))}</span>`
        : esc(formatDuration(s.lastDurationMs));
      return `<span class="chain-arrow" aria-hidden="true">→</span><button type="button" class="chain-nav-step ${s.sessionId === session.sessionId ? "active" : ""}" data-action="select" data-id="${esc(s.sessionId)}" ${s.sessionId === session.sessionId ? 'aria-current="step"' : ""} title="${esc(s.title)}"><span class="status-dot ${esc(dotStatusClass(s))}"></span><span>${index < 20 ? String.fromCodePoint(0x2460 + index) : `#${index + 1}`} ${esc(s.providerLabel)}${duration ? ` · ${duration}` : ""}</span></button>`;
    }).join("")}`;
  }

  function renderDetailUsage(session) {
    const bar = $("detail-usage-bar");
    const usage = session.usage;
    const alertVisible = session.status === "waiting_input" && Boolean(session.questionInfo);
    const visible = !alertVisible && usage && typeof usage.total === "number" && Number.isFinite(usage.total) && usage.total >= 0;
    bar.classList.toggle("hidden", !visible);
    if (!visible) {
      bar.innerHTML = "";
      bar.dataset.sig = "";
      return;
    }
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
    const cacheRate = usagePercent(usage.cacheRead, usage.input).toFixed(1);
    const stats = [
      total,
      stat("输入", `${formatTokens(usage.input)} (${inputShare}%)`, `输入 ${exactTokens(usage.input)} Token（含缓存）`),
      stat("新输入", formatTokens(fresh), `新输入 ${exactTokens(fresh)} Token`),
      stat("缓存命中", `${cacheRate}%`, `缓存命中 ${exactTokens(usage.cacheRead)} / 输入 ${exactTokens(usage.input)} Token`),
    ];
    if (usage.cacheWrite > 0) stats.push(stat("缓存写", formatTokens(usage.cacheWrite), `缓存写 ${exactTokens(usage.cacheWrite)} Token`));
    stats.push(stat("输出", `${formatTokens(usage.output)} (${outputShare}%)${usage.reasoning > 0 ? ` · 思考 ${formatTokens(usage.reasoning)}` : ""}`, `输出 ${exactTokens(usage.output)} Token（含思考 ${exactTokens(usage.reasoning)}）`));
    if (usage.mainThreadOnly) stats.push('<span class="usage-scope">仅主线程</span>');
    const segment = (kind, value, title) => `<span class="usage-segment usage-${kind}" style="width:${usagePercent(value, usage.total).toFixed(4)}%" title="${esc(title)}"></span>`;
    bar.innerHTML = `<div class="usage-stats">${stats.join("")}</div><div class="usage-ratio" role="img" aria-label="${esc(usageTitle(usage))}">${segment("cache", usage.cacheRead, `缓存命中 ${exactTokens(usage.cacheRead)} Token`)}${segment("input", fresh + usage.cacheWrite, `新输入 ${exactTokens(fresh)} · 缓存写 ${exactTokens(usage.cacheWrite)} Token`)}${segment("output", usage.output, `输出 ${exactTokens(usage.output)} Token（含思考 ${exactTokens(usage.reasoning)}）`)}</div>`;
  }

  function renderDetailView(session) {
    const dotCls = `status-dot ${dotStatusClass(session)}`;
    if ($("switcher-dot").className !== dotCls) $("switcher-dot").className = dotCls;
    if ($("switcher-title").textContent !== session.title) $("switcher-title").textContent = session.title;

    const isRunning = session.status === "running" || session.status === "starting";
    $("btn-interrupt").classList.toggle("hidden", !isRunning || Boolean(session.legacy));

    const pill = $("detail-status-pill");
    const pillCls = `status-pill ${dotStatusClass(session)}`;
    const pillSig = `${pillCls}:${isRunning ? session.turnStartedAtMs || "" : ""}`;
    if (pill.dataset.sig !== pillSig) {
      pill.dataset.sig = pillSig;
      pill.className = pillCls;
      if (isRunning && session.turnStartedAtMs) {
        pill.innerHTML = `运行中 <span class="live-elapsed" data-start="${session.turnStartedAtMs}">${formatDuration(Date.now() - session.turnStartedAtMs)}</span>`;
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

    const metaParts = [session.readonlyNative ? `原生 ${session.providerLabel} · 只读历史` : `${session.masterCallerLabel} → ${session.providerLabel}`];
    if (session.project && session.project !== "无") metaParts.push(session.project);
    if (session.model) metaParts.push(session.effort ? `${session.model} · ${session.effort}` : session.model);
    const permBadge = formatPermissionBadge(session);
    const metaTitleParts = permBadge ? [...metaParts, permBadge.label] : metaParts;

    const metaEl = $("detail-meta");
    const metaSig = `${session.sessionId}|${isRunning ? 1 : 0}|${state.logDrawerOpen ? 1 : 0}|${state.metaMoreOpen ? 1 : 0}|${metaParts.join("|")}|${permBadge?.label || ""}|${permBadge?.cls || ""}|${session.takeoverCommand || ""}`;
    if (metaEl.dataset.sig !== metaSig) {
      metaEl.dataset.sig = metaSig;
      const metaChips = metaParts.map((part, i) => `<span class="${i === 0 ? "meta-route-chip" : "meta-info-chip"}">${esc(part)}</span>`).join("");
      const permChipHtml = permBadge
        ? `<span class="meta-perm-chip ${permBadge.cls}" title="${esc(permBadge.title)}">${esc(permBadge.label)}</span>`
        : "";
      metaEl.innerHTML = `
        <span class="meta-left" title="${esc(metaTitleParts.join(" · "))}">${metaChips}${permChipHtml}<button type="button" class="meta-id-chip mono" data-action="copy" data-text="${esc(session.sessionId)}" title="复制完整 session_id">${esc(session.sessionId.slice(0, 8))}</button></span>
        <span class="meta-actions">
          ${isDesktop && session.nativeSessionId ? `<button type="button" class="copy-btn" data-action="desktop-terminal" data-id="${esc(session.sessionId)}">终端接管</button>` : ""}
          ${!session.readonlyNative ? `<button type="button" class="copy-btn ${state.logDrawerOpen ? "active" : ""}" data-action="toggle-logs" title="查看原始执行日志">日志</button>` : ""}
          <span class="meta-more-wrap">
            <button type="button" class="copy-btn meta-more-btn" data-action="toggle-meta-more" aria-expanded="${state.metaMoreOpen}" title="更多操作">···</button>
            <span class="meta-more-menu ${state.metaMoreOpen ? "" : "hidden"}">
              ${isDesktop && session.cwd ? `<button type="button" class="meta-menu-item" data-action="desktop-reveal" data-path="${esc(session.cwd)}">Finder 显示</button>` : ""}
              ${session.takeoverCommand ? `<button type="button" class="meta-menu-item" data-action="copy" data-text="${esc(session.takeoverCommand)}" title="复制终端接管命令">复制接管命令</button>` : ""}
              <button type="button" class="meta-menu-item mono" data-action="copy" data-text="${esc(session.sessionId)}">复制 ID (${esc(session.sessionId.slice(0, 8))})</button>
              ${!isRunning ? `<button type="button" class="meta-menu-item danger" data-action="delete-session" data-id="${esc(session.sessionId)}" title="${session.legacy ? "从监听列表中移除此历史记录" : "删除此会话记录"}">删除会话</button>` : ""}
            </span>
          </span>
        </span>
      `;
    }

    renderDetailChain(session);
    renderDetailUsage(session);

    const isRo = isReadOnlySession(session);
    const alertEl = $("detail-alert");
    if (session.status === "waiting_input" && session.questionInfo) {
      const q = session.questionInfo;
      const isNormal = q.riskLevel === "normal";
      const deniedCount = Number(session.deniedCount || 0);
      const needsPermUpgrade = isRo && deniedCount > 0;
      const alertSig = `${session.sessionId}|${session.totalTurns || 0}|${session.permissionMode || ""}|${deniedCount}|${q.riskLevel}|${q.question}|${q.impact || ""}|${(q.options || []).join(",")}`;
      if (alertEl.dataset.sig !== alertSig) {
        alertEl.dataset.sig = alertSig;
        alertEl.className = `detail-alert ${isNormal ? "is-normal" : ""}`;
        const quickButtons = [];
        const upgradeBtn = {
          label: "切换为自动权限并继续",
          reply: "已批准，切换为自动权限并继续执行",
          permissionMode: "auto",
          primary: true,
          title: "将此会话持久切换为自动权限并继续执行（删除类等高危命令仍会被拦截）",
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
        const quickHtml = !session.legacy
          ? `<div class="alert-quick-row">${quickButtons
              .map(
                (btn) =>
                  `<button type="button" class="quick-reply-btn ${btn.primary ? "primary" : ""}" data-action="quick-reply" data-reply="${esc(btn.reply)}"${btn.permissionMode ? ` data-permission-mode="${esc(btn.permissionMode)}"` : ""}${btn.title ? ` title="${esc(btn.title)}"` : ""}${state.composerSending ? " disabled" : ""}>${esc(btn.label)}</button>`
              )
              .join("")}</div>${needsPermUpgrade ? '<div class="alert-note">切换后本会话将持久保持自动权限，删除类等高危命令仍会被拦截</div>' : ""}`
          : "";
        alertEl.innerHTML = `
          <div class="alert-title">${isNormal ? "待主会话确认（普通风险）" : "⚠ 待用户确认（高风险）"}</div>
          <div class="alert-question" title="${esc(q.question || "")}">${esc(q.question || "")}</div>
          ${q.impact ? `<div class="alert-impact">影响：${esc(q.impact)}</div>` : ""}
          ${quickHtml}
        `;
      }
    } else {
      alertEl.className = "detail-alert hidden";
      alertEl.dataset.sig = "";
    }

    // P0 Bottom Composer visibility & inherited permission hint
    const composerEl = $("detail-composer");
    const canReply = !isRunning && !session.legacy && !session.readonlyNative;
    composerEl.classList.toggle("hidden", !canReply);
    if (canReply) {
      const modeBadge = permBadge || {
        label: isRo ? "只读权限" : "可写权限",
        cls: isRo ? "is-readonly" : "is-writable",
        title: isRo ? "只读权限：仅允许读取与检索，禁止修改文件" : "可写权限：允许在工作区内执行操作",
      };
      const modelLabel = session.model ? (session.effort ? `${session.model} ${session.effort}` : session.model) : "";
      const hintSig = `${session.sessionId}|${modeBadge.cls}|${modeBadge.label}|${modelLabel}`;
      const hintEl = $("composer-hint");
      if (hintEl.dataset.sig !== hintSig) {
        hintEl.dataset.sig = hintSig;
        hintEl.innerHTML = `
          <span class="composer-hint-left">
            <span class="mode-badge ${modeBadge.cls}" title="${esc(modeBadge.title)}">${esc(modeBadge.label)}</span>
            ${modelLabel ? `<span>继承 ${esc(modelLabel)}</span>` : ""}
          </span>
          <span>直连子会话 · 不会同步至主会话上下文</span>
        `;
      }
      $("composer-input").placeholder =
        session.status === "waiting_input"
          ? "输入自定义回复或补充说明，发送后立即续接此会话…"
          : isRo
            ? "向此只读会话发送追问（不会修改文件）…"
            : "向此会话发送追问（二次确认后执行）…";
    }

    renderBatchCard(session);

    const streamEl = $("detail-stream");
    if (!Array.isArray(session.turns)) {
      reconcileBlocks(streamEl, session.sessionId, [
        { key: "loading", type: "static", sig: "loading", renderHtml: () => '<div class="empty-state" data-block-key="loading" data-sig="loading"><div class="empty-sub">正在加载会话详情…</div></div>' },
      ]);
      return;
    }

    const turns = session.turns;
    const lastTurn = turns[turns.length - 1] || null;
    const hasRunningTurn = Boolean(!session.readonlyNative && lastTurn && lastTurn.status === "running");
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
      return buildCompletedTurnDescriptor(session, t);
    });

    if (isRunning || hasRunningTurn) {
      descriptors.push(buildActiveTurnDescriptor(session, hasRunningTurn ? lastTurn : null));
    } else if (session.error) {
      const es = `err:${session.error}`;
      descriptors.push({ key: "error", type: "static", sig: es, renderHtml: () => `<div class="error-line" data-block-key="error" data-sig="${esc(es)}">${esc(session.error)}</div>` });
    }

    if (!descriptors.length) {
      descriptors.push({ key: "empty", type: "static", sig: "empty", renderHtml: () => '<div class="empty-state" data-block-key="empty" data-sig="empty"><div class="empty-sub">暂无对话内容</div></div>' });
    }

    const mutated = reconcileBlocks(streamEl, session.sessionId, descriptors);
    renderTurnRail(streamEl);
    if (mutated && state.autoFollow) scrollToBottom(false);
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

  function render() {
    updateFilterUI();

    // Auto-select first visible session on wide desktop or when opening a scoped master view
    if (state.canvas === "detail" && !state.selectedId && !state.userBackedOut && (isWideScreen() || state.masterSessionId)) {
      const group = getFilteredSessionGroups()[0];
      const first = group && (group.sessions.filter(isActiveSession).sort(compareSessions)[0] || group.latest);
      if (first) {
        state.selectedId = first.sessionId;
        state.followChainLatest = isLatestInChain(first);
        pollDetail(true);
      }
    }

    renderListView();

    const sel = getSelectedSession();
    const showNew = state.canvas === "new";
    const showSettings = state.canvas === "settings";
    const showDetail = state.canvas === "detail" && Boolean(sel);
    const showPlaceholder = state.canvas === "detail" && !sel;

    if (isSidecarHost && typeof window.sidecar?.ui?.setTabTitle === "function") {
      const nextTabTitle = showDetail && sel?.title
        ? `Clef · ${String(sel.title).slice(0, 26)}`
        : showSettings ? "Clef · 设置" : showNew ? "Clef · 新建会话" : "Clef";
      if (state._lastSidecarTabTitle !== nextTabTitle) {
        state._lastSidecarTabTitle = nextTabTitle;
        try { window.sidecar.ui.setTabTitle(nextTabTitle); } catch {}
      }
    }

    $("app").classList.toggle("has-selection", showNew || showSettings || showDetail);
    $("app").classList.toggle("sidebar-collapsed", Boolean(state.sidebarCollapsed));
    $("btn-new-session").classList.toggle("active", showNew);
    $("btn-bridge-info").classList.toggle("active", showSettings);
    $("detail-new-chat").classList.toggle("hidden", !showNew);
    $("detail-settings").classList.toggle("hidden", !showSettings);
    $("detail-content").classList.toggle("hidden", !showDetail);
    $("detail-placeholder").classList.toggle("hidden", !showPlaceholder);

    if (showDetail) renderDetailView(sel);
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
    const now = Date.now();
    for (const el of document.querySelectorAll(".live-elapsed[data-start]")) {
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

  async function loadSettingsData(force = false) {
    if (state.settingsLoaded && !force) return state.settings;
    try {
      const res = await fetch("/api/settings");
      if (!res.ok) return state.settings;
      const data = await res.json();
      if (data.settings) state.settings = data.settings;
      if (data.catalog) state.catalog = data.catalog;
      state.settingsLoaded = true;
      await loadModelCatalog();
    } catch {}
    return state.settings;
  }

  function formatEffortLabel(val) { return val ? `思考：${val}` : "思考强度：跟随默认"; }
  function providerChoice(value) {
    const id = value?.startsWith("custom:") ? value.slice(7) : "";
    const custom = id ? state.settings?.customProviders?.find((p) => p.id === id) : null;
    const provider = custom ? (custom.protocol === "openai" ? "codex" : "claude") : value || "codex";
    return { provider, customProviderId: id, key: id || provider, profile: custom ? { ...state.settings?.providers?.[provider], ...custom } : state.settings?.providers?.[provider] || DEFAULT_SETTINGS.providers[provider] || {} };
  }
  function populateProviderChoices() {
    const select = $("new-provider"), previous = select.value;
    select.innerHTML = ["codex", "claude", "antigravity"].map((key) => `<option value="${key}">${esc(DEFAULT_CATALOG[key].label)}</option>`).join("") +
      (state.settings?.customProviders || []).map((p) => `<option value="custom:${esc(p.id)}">${esc(p.name)} · ${p.protocol === "openai" ? "OpenAI Responses" : "Anthropic Messages"}</option>`).join("");
    select.value = previous || state.settings?.defaultProvider || "codex";
    renderNewProviderTabs();
  }
  function authDotClass(provider) {
    const a = state.cliAuth?.[provider];
    if (!a) return "";
    if (a.status === "ok") return "is-ok";
    if (a.status === "warn") return "is-warn";
    return "is-off";
  }
  function renderNewProviderTabs() {
    const wrap = $("new-provider-tabs");
    if (!wrap) return;
    const current = $("new-provider").value || state.settings?.defaultProvider || "codex";
    const customs = state.settings?.customProviders || [];
    const builtIns = ["codex", "claude", "antigravity"].map((key) =>
      `<button type="button" class="prov-tab ${current === key ? "active" : ""}" data-new-provider="${key}"><span class="pdot ${authDotClass(key)}"></span>${esc(DEFAULT_CATALOG[key].label)}</button>`
    ).join("");
    const customBtns = customs.map((p) => {
      const val = `custom:${p.id}`;
      return `<button type="button" class="prov-tab ${current === val ? "active" : ""}" data-new-provider="${esc(val)}"><span class="pdot is-ok"></span>${esc(p.name || "自定义")}</button>`;
    }).join("");
    wrap.innerHTML = builtIns + customBtns;
  }
  function renderNewModeTabs() {
    const wrap = $("new-mode-tabs");
    if (!wrap) return;
    const mode = $("new-task-mode").value || "build";
    for (const btn of wrap.querySelectorAll(".mode-tab[data-new-mode]")) {
      btn.classList.toggle("active", btn.dataset.newMode === mode);
    }
  }
  function renderNewAuthHint() {
    const bar = $("new-auth-hint");
    if (!bar) return;
    const choice = providerChoice($("new-provider").value);
    if (choice.customProviderId) {
      const custom = state.settings?.customProviders?.find((p) => p.id === choice.customProviderId);
      bar.className = "new-auth-hint";
      bar.innerHTML = `<div class="hint-left"><span class="hint-badge is-ok">● API Key 服务商</span><span>${esc(custom?.name || "")} · ${custom?.protocol === "openai" ? "OpenAI Responses" : "Anthropic Messages"}</span></div><button type="button" class="hint-link" data-action="open-settings-tab" data-tab="${esc(choice.customProviderId)}">调整配置 →</button>`;
      return;
    }
    const auth = state.cliAuth?.[choice.provider];
    const tierLabel = $("new-task-mode").value === "plan" ? "烧脑模式" : "劳工模式";
    const model = currentNewModel() || "跟随默认";
    const effort = $("new-effort").value;
    const permMap = { auto: "自动 Auto", "read-only": "只读", "accept-edits": "允许编辑", turbo: "Turbo" };
    const perm = permMap[$("new-permission").value] || "自动 Auto";
    if (!auth) {
      bar.className = "new-auth-hint";
      bar.innerHTML = `<div class="hint-left"><span class="hint-badge">正在检测 ${esc(DEFAULT_CATALOG[choice.provider]?.label || choice.provider)} 授权状态…</span></div><button type="button" class="hint-link" data-action="open-settings-tab" data-tab="${esc(choice.provider)}">调整默认预设 →</button>`;
      return;
    }
    const ok = auth.status === "ok";
    const cls = ok ? "is-ok" : "is-warn";
    bar.className = `new-auth-hint ${ok ? "" : "is-warn-bar"}`;
    bar.innerHTML = `<div class="hint-left"><span class="hint-badge ${cls}">● ${esc(auth.summary)}</span><span>${ok ? `当前模型档位（${tierLabel}）：${esc(model)}${effort ? ` · ${esc(effort)}` : ""} · 权限：${esc(perm)}` : esc(auth.detail || "")}</span></div><button type="button" class="hint-link" data-action="open-settings-tab" data-tab="${esc(choice.provider)}">${ok ? "调整默认预设 →" : "前往设置授权 →"}</button>`;
  }
  async function loadCliAuth({ force = false, provider = "" } = {}) {
    try {
      const p = new URLSearchParams();
      if (force) p.set("force", "1");
      if (provider) p.set("provider", provider);
      const q = p.toString();
      const res = await fetch(`/api/cli-auth${q ? `?${q}` : ""}`);
      if (!res.ok) return state.cliAuth;
      const data = await res.json();
      if (data.auth) Object.assign(state.cliAuth, data.auth);
      renderSettingsNav();
      syncSettingsAuthBanners();
      renderNewProviderTabs();
      renderNewAuthHint();
    } catch {}
    return state.cliAuth;
  }
  async function launchCliAuthFlow(provider) {
    if (!["codex", "claude", "antigravity"].includes(provider)) return;
    if (isDesktop) {
      const res = await desktopCall("launchCliAuth", { provider });
      if (res) {
        desktopFeedback("已在终端打开授权流程，完成后请点击刷新图标同步状态");
      }
      return;
    }
    const auth = state.cliAuth?.[provider];
    const cmd = auth?.loginCommand || (provider === "codex" ? "codex login" : provider === "antigravity" ? "agy" : "claude auth login");
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(cmd);
      desktopFeedback(`已复制授权命令，请在终端粘贴执行后刷新：${cmd.slice(0, 60)}`);
    } catch {
      desktopFeedback(`请在终端执行：${cmd}`);
    }
  }
  function modelList(key, provider) {
    if (state.modelCatalog[key]) return state.modelCatalog[key].models;
    if (key !== provider) {
      const profile = state.settings?.customProviders?.find((p) => p.id === key);
      return [...new Set([...(profile?.models || []), profile?.plan?.model, profile?.build?.model].filter(Boolean))].map((id) => ({ id, label: id, efforts: [] }));
    }
    return (state.catalog?.[provider]?.models || [""]).map((id) => typeof id === "string" ? { id, label: id } : id);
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
    return { model: cleanModel, effort: cleanEffort };
  }
  function modelOptions(key, provider, desired) {
    const list = modelList(key, provider);
    const options = [{ id: "", label: "跟随 CLI 默认" }, ...list.filter((m) => m.id !== "")];
    const known = options.some((m) => m.id === desired);
    return options.map((m) => `<option value="${esc(m.id)}" ${m.id === desired ? "selected" : ""}>${esc(m.label || m.id || "跟随 CLI 默认")}</option>`).join("") +
      `<option value="__custom__" ${!known && desired ? "selected" : ""}>自定义模型…</option>`;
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
      if (desired && !supported.includes(desired)) supported = [...supported, desired];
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
      populateNewChatControlsForProvider($("new-provider").value, { useProfileDefaults: false, applyAdvanced: false });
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
  async function loadModelCatalog(options = {}, refresh = false) {
    if (modelRefreshTimer) { clearTimeout(modelRefreshTimer); modelRefreshTimer = null; }
    if (refresh) modelRefreshAttempts = 0;
    const response = refresh ? await apiPost("/api/models/refresh", options) : await fetch(`/api/models?${new URLSearchParams(options)}`);
    const data = await response.json();
    if (!response.ok || data.ok === false) throw new Error(data.error || "模型目录读取失败");
    Object.assign(state.modelCatalog, data.catalog || {});
    syncModelDropdownsFromCatalog();
    const pending = Object.values(data.catalog || {}).some((entry) => entry?.refreshing);
    if (!refresh && pending && modelRefreshAttempts < 20) {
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
  function currentNewModel() { return $("new-model").value === "__custom__" ? $("new-model-custom").value.trim() : $("new-model").value; }
  function syncNewEfforts(desired) {
    const choice = providerChoice($("new-provider").value);
    fillEfforts($("new-effort"), choice.key, choice.provider, currentNewModel(), desired);
  }
  function populateNewChatControlsForProvider(value, { useProfileDefaults = false, applyAdvanced = useProfileDefaults } = {}) {
    const choice = providerChoice(value), profile = choice.profile;
    const preset = profile[$("new-task-mode").value || "build"] || profile;
    const modelSel = $("new-model"), customInput = $("new-model-custom");
    const oldModel = currentNewModel();
    const rawDesiredModel = useProfileDefaults ? preset.model ?? "" : oldModel;
    const rawDesiredEffort = useProfileDefaults ? preset.effort ?? "" : $("new-effort").value;
    const norm = normalizeModelPreset(choice.key, choice.provider, rawDesiredModel, rawDesiredEffort);
    const desiredModel = norm.model;
    const desiredEffort = norm.effort;
    const known = desiredModel === "" || modelList(choice.key, choice.provider).some((m) => m.id === desiredModel);
    modelSel.innerHTML = modelOptions(choice.key, choice.provider, desiredModel);
    modelSel.value = known ? desiredModel : "__custom__";
    customInput.classList.toggle("hidden", known);
    customInput.value = known ? "" : desiredModel;
    syncNewEfforts(desiredEffort);
    if (applyAdvanced) {
      $("new-permission").value = profile.permissionMode || (profile.readOnly ? "read-only" : "auto");
      $("new-as-master").checked = profile.allowMasterOrchestration !== false;
      $("new-cwd").value = profile.defaultCwd || getSelectedSession()?.cwd || "";
    }
    syncNewChatPermissionMasterState();
    renderNewProviderTabs();
    renderNewModeTabs();
    renderNewAuthHint();
  }
  function permissionNotice(provider, permission) {
    if (permission === "turbo") return "⚠ Turbo 将绕过审批与沙箱，命令可访问工作区外文件。请仅在可信目录使用。";
    return provider === "antigravity" && permission === "auto" ? "本账号暂不支持 auto，已自动回落 accept-edits（保留沙箱）。" : "";
  }
  function syncNewChatPermissionMasterState() {
    const permission = $("new-permission").value;
    const isRead = permission === "read-only", chk = $("new-as-master");
    chk.disabled = isRead;
    if (isRead) chk.checked = false;
    chk.closest(".master-check")?.classList.toggle("is-disabled", isRead);
    const note = $("new-permission-warning");
    note.textContent = permissionNotice(providerChoice($("new-provider").value).provider, permission);
    note.className = `permission-notice ${permission === "turbo" ? "permission-danger" : ""} ${note.textContent ? "" : "hidden"}`;
  }

  function renderRecentCwds() {
    const wrap = $("new-recent-cwds");
    const dirs = [...new Set((state.snapshot?.sessions || []).map((s) => s.cwd).filter(Boolean))].slice(0, 6);
    wrap.classList.toggle("hidden", !dirs.length);
    wrap.innerHTML = dirs
      .map((dir) => {
        const short = dir.split("/").filter(Boolean).slice(-2).join("/") || dir;
        return `<button type="button" class="cwd-chip" data-action="pick-recent-cwd" data-cwd="${esc(dir)}" title="${esc(dir)}">${esc(short)}</button>`;
      })
      .join("");
  }

  function permissionOptions(permission, inherit = false) {
    return (inherit ? [["", "继承默认配置"]] : []).concat([["auto", "自动（Auto）"], ["read-only", "只读（Read-only）"], ["accept-edits", "允许编辑（Accept-edits）"], ["turbo", "Turbo · 绕过审批与沙箱"]])
      .map(([val, label]) => `<option value="${val}" ${permission === val ? "selected" : ""}>${label}</option>`).join("");
  }
  function renderAuthBannerHtml(provider) {
    const auth = state.cliAuth?.[provider];
    if (!auth) {
      return `<div class="auth-banner is-loading"><div class="auth-info"><div class="auth-title">正在检测 ${esc(DEFAULT_CATALOG[provider]?.label || provider)} CLI 登录状态…</div><div class="auth-desc">支持不依赖桌面端的独立 CLI 授权检测与一键登录。</div></div><div class="auth-actions"><button type="button" class="icon-mini-btn" data-action="refresh-cli-auth" data-provider="${esc(provider)}" title="重新检测">↻</button></div></div>`;
    }
    const cls = auth.status === "ok" ? "is-ok" : auth.status === "warn" ? "is-warn" : "is-off";
    const btnCls = auth.status === "ok" ? "copy-btn" : "auth-cta-btn";
    return `<div class="auth-banner ${cls}">
      <div class="auth-info">
        <div class="auth-title"><span class="auth-dot"></span>${esc(auth.summary)}</div>
        <div class="auth-desc">${esc(auth.detail || "")}</div>
      </div>
      <div class="auth-actions">
        ${auth.canAuthorize ? `<button type="button" class="${btnCls}" data-action="launch-cli-auth" data-provider="${esc(provider)}">${esc(auth.loginLabel || "发起授权")}</button>` : ""}
        <button type="button" class="icon-mini-btn" data-action="refresh-cli-auth" data-provider="${esc(provider)}" title="重新检测授权状态">↻</button>
      </div>
    </div>`;
  }
  function syncSettingsAuthBanners() {
    for (const key of ["codex", "claude", "antigravity"]) {
      const slot = document.querySelector(`[data-auth-slot="${key}"]`);
      if (slot) slot.innerHTML = renderAuthBannerHtml(key);
    }
  }
  function presetFields(key, provider, cfg, mode) {
    const preset = cfg[mode] || cfg;
    const norm = normalizeModelPreset(key, provider, preset.model || "", preset.effort || "");
    const model = norm.model;
    const effort = norm.effort;
    const known = !model || modelList(key, provider).some((m) => m.id === model);
    const isDeep = mode === "plan";
    const title = isDeep ? "烧脑模式" : "劳工模式";
    const hint = isDeep ? "深度思考 / 方案审查 / 复杂攻坚" : "日常干活 / 编码构建 / 高效执行";
    return `<div class="model-preset preset-box" data-mode="${mode}">
      <div class="preset-head"><div class="preset-head-left"><span class="tier-dot ${isDeep ? "is-deep" : "is-standard"}"></span><span class="preset-title">${title}</span><span class="preset-hint">${hint}</span></div><span class="preset-head-right"><button type="button" class="icon-mini-btn" data-action="refresh-zone-models" ${key.startsWith("draft-") ? 'disabled title="请先保存服务商"' : 'title="刷新模型列表"'}>↻</button></span></div>
      <label class="zone-field"><span class="field-lbl">模型</span><select data-model-select>${modelOptions(key, provider, model)}</select>
      <input class="mono ${known ? "hidden" : ""}" data-model-custom value="${esc(known ? "" : model)}" placeholder="自定义模型名" maxlength="160" /></label>
      <label class="zone-field"><span class="field-lbl">思考强度</span><select data-effort-select>${effortsFor(key, provider, model, effort).map((ef) => `<option value="${esc(ef)}" ${effort === ef ? "selected" : ""}>${esc(formatEffortLabel(ef))}</option>`).join("")}</select></label>
    </div>`;
  }
  function permissionSegButtons(permission) {
    const items = [["read-only", "只读 Read-only"], ["accept-edits", "允许编辑"], ["auto", "自动 Auto（推荐）"], ["turbo", "Turbo ⚠"]];
    return `<div class="perm-seg-group" role="group" aria-label="权限模式">${items.map(([val, label]) =>
      `<button type="button" class="perm-seg ${val === "turbo" ? "is-danger" : ""} ${permission === val ? "active" : ""}" data-action="pick-zone-permission" data-permission="${val}">${label}</button>`
    ).join("")}</div>`;
  }
  function advancedFields(key, provider, cfg, custom = false) {
    const permission = cfg.permissionMode || (cfg.readOnly ? "read-only" : custom ? "" : "auto");
    const note = permissionNotice(provider, permission);
    if (custom) {
      return `<label class="zone-field"><span class="field-lbl">默认权限模式</span><select data-zone-field="permissionMode">${permissionOptions(permission, true)}</select></label>
        <div data-permission-notice class="permission-notice ${permission === "turbo" ? "permission-danger" : ""} ${note ? "" : "hidden"}">${esc(note)}</div>
        <label class="zone-field"><span class="field-lbl">默认工作目录</span><span class="zone-field-row"><input class="mono" data-zone-field="defaultCwd" value="${esc(cfg.defaultCwd || "")}" placeholder="留空自动使用当前目录" />
        ${isDesktop ? `<button type="button" class="copy-btn nowrap-btn" data-action="pick-zone-cwd" data-zone="${esc(key)}">选择目录…</button>` : ""}</span></label>
        <label class="zone-field"><span class="field-lbl">主会话编排</span><select data-zone-field="allowMasterOrchestration"><option value="inherit" ${cfg.allowMasterOrchestration === undefined ? "selected" : ""}>继承默认配置</option><option value="true" ${cfg.allowMasterOrchestration === true ? "selected" : ""}>允许</option><option value="false" ${cfg.allowMasterOrchestration === false ? "selected" : ""}>禁用</option></select></label>`;
    }
    return `<div class="scard">
      <div class="scard-head"><div class="scard-title">权限模式与工作目录</div></div>
      <div class="zone-field">
        <span class="field-lbl">默认权限模式</span>
        ${permissionSegButtons(permission)}
        <select class="sr-select" data-zone-field="permissionMode">${permissionOptions(permission, false)}</select>
      </div>
      <div data-permission-notice class="permission-notice ${permission === "turbo" ? "permission-danger" : ""} ${note ? "" : "hidden"}">${esc(note)}</div>
      <div class="perm-bottom-grid">
        <label class="zone-field"><span class="field-lbl">默认工作目录（可选）</span><span class="zone-field-row"><input class="mono" data-zone-field="defaultCwd" value="${esc(cfg.defaultCwd || "")}" placeholder="留空自动使用当前目录" />
        ${isDesktop ? `<button type="button" class="copy-btn nowrap-btn" data-action="pick-zone-cwd" data-zone="${esc(key)}">选择目录…</button>` : ""}</span></label>
        <label class="toggle-switch-row"><span>允许作为主会话调度其他 CLI</span><input type="checkbox" class="ios-switch" data-zone-field="allowMasterOrchestration" ${cfg.allowMasterOrchestration !== false ? "checked" : ""} /></label>
      </div>
    </div>`;
  }
  function claudeAuthFields(cfg) {
    const guard = cfg.proxyGuard || {};
    const isOAuth = cfg.authMode === "oauth";
    return `<div class="scard">
      <div class="scard-head">
        <div class="scard-title">认证模式与代理门禁</div>
        <label class="inline-switch-label"><span>启用 HTTP(S) 代理门禁</span><input type="checkbox" class="ios-switch" data-proxy-field="enabled" ${guard.enabled ? "checked" : ""} /></label>
      </div>
      <div class="auth-mode-grid">
        <button type="button" class="auth-mode-card ${isOAuth ? "selected" : ""}" data-action="pick-auth-mode" data-auth-mode="oauth">
          <strong><span>官方 OAuth 订阅</span><span class="mode-rec">推荐</span></strong>
          <span>使用官方登录态，启动时自动屏蔽 ~/.claude/settings.json 中转凭据</span>
        </button>
        <button type="button" class="auth-mode-card ${!isOAuth ? "selected" : ""}" data-action="pick-auth-mode" data-auth-mode="native_env">
          <strong><span>沿用环境配置</span></strong>
          <span>直接继承 ~/.claude/settings.json 与终端环境变量</span>
        </button>
      </div>
      <select class="sr-select" data-zone-field="authMode"><option value="native_env" ${!isOAuth ? "selected" : ""}>沿用环境配置</option><option value="oauth" ${isOAuth ? "selected" : ""}>官方 OAuth 订阅</option></select>
      <div class="proxy-inline-grid">
        <label class="zone-field"><span class="field-lbl">HTTP(S) 代理地址</span><input class="mono" data-proxy-field="proxyUrl" value="${esc(guard.proxyUrl || "http://127.0.0.1:7897")}" placeholder="http://127.0.0.1:7897" /></label>
        <label class="zone-field"><span class="field-lbl">允许地区</span><input class="mono" data-proxy-field="allowedRegions" value="${esc((guard.allowedRegions || []).join(","))}" placeholder="US, JP" /></label>
        <label class="zone-field"><span class="field-lbl">禁止地区</span><input class="mono" data-proxy-field="blockedRegions" value="${esc((guard.blockedRegions || []).join(","))}" placeholder="CN, HK" /></label>
        <button type="button" class="copy-btn nowrap-btn" data-action="proxy-test">测试连通与地区</button>
      </div>
      <div class="proxy-result-line" data-proxy-result role="status"></div>
    </div>`;
  }
  function renderCustomProvider(cfg = {}, draft = "") {
    const key = cfg.id || draft, provider = cfg.protocol === "openai" ? "codex" : "claude";
    return `<div class="provider-zone-card custom-provider-card" data-zone="${esc(key)}" data-custom-id="${esc(cfg.id || "")}" data-driver="${provider}">
      <div class="sp-hero">
        <div class="sp-hero-title"><h2>${esc(cfg.name || "新增 API Key 服务商")}</h2><span class="cli-ver-pill">${cfg.protocol === "openai" ? "OpenAI Responses 兼容" : "Anthropic Messages 兼容"}</span></div>
        <button type="button" class="copy-btn danger-btn" data-action="remove-custom-provider">移除服务商</button>
      </div>
      <div class="scard">
        <div class="scard-head"><div class="scard-title">连接与凭据</div></div>
        <div class="custom-fields-grid">
          <label class="zone-field"><span class="field-lbl">名称</span><input data-custom-field="name" maxlength="80" value="${esc(cfg.name || "")}" placeholder="如 DeepSeek / 自建中转" /></label>
          <label class="zone-field"><span class="field-lbl">协议</span><select data-custom-field="protocol"><option value="anthropic" ${cfg.protocol !== "openai" ? "selected" : ""}>Anthropic Messages 兼容</option><option value="openai" ${cfg.protocol === "openai" ? "selected" : ""}>OpenAI Responses 兼容</option></select></label>
          <label class="zone-field"><span class="field-lbl">Base URL</span><input class="mono" data-custom-field="baseUrl" value="${esc(cfg.baseUrl || "")}" placeholder="https://api.example.com" /></label>
          <label class="zone-field"><span class="field-lbl">API Key</span><input type="password" autocomplete="new-password" data-custom-field="apiKey" value="" placeholder="${cfg.hasApiKey ? "已保存 · 留空保留原密钥" : "输入 API Key"}" /></label>
        </div>
      </div>
      <div class="scard">
        <div class="scard-head">
          <div><div class="scard-title">模型与思考强度预设</div><div class="scard-sub">「烧脑模式」与「劳工模式」仅为两组快捷模型预设，不限制执行权限（均可构建或出方案）；保存后可刷新接口模型</div></div>
          <button type="button" class="copy-btn nowrap-btn" data-action="refresh-zone-models" ${key.startsWith("draft-") ? 'disabled title="请先保存服务商"' : ""}>↻ 刷新模型列表</button>
        </div>
        <div class="preset-grid">${presetFields(key, provider, cfg, "plan")}${presetFields(key, provider, cfg, "build")}</div>
      </div>
      <details class="zone-advanced"><summary>高级配置（默认继承服务商配置）</summary><div class="advanced-inner">${advancedFields(key, provider, cfg, true)}</div></details>
    </div>`;
  }
  function renderSettingsNav() {
    const builtEl = $("settings-nav-builtin");
    const customEl = $("settings-nav-custom");
    if (!builtEl || !customEl) return;
    const defProv = $("settings-default-provider")?.value || state.settings?.defaultProvider || "codex";
    builtEl.innerHTML = ["codex", "claude", "antigravity"].map((key) => {
      const auth = state.cliAuth?.[key];
      const dot = authDotClass(key);
      const isDef = defProv === key;
      const badge = isDef
        ? '<span class="snav-badge is-default">默认</span>'
        : auth && auth.status !== "ok"
          ? '<span class="snav-badge is-warn">待授权</span>'
          : "";
      return `<button type="button" class="snav-item ${state.settingsTab === key ? "active" : ""}" data-settings-tab="${key}">
        <span class="snav-left"><span class="pdot ${dot}"></span>${esc(DEFAULT_CATALOG[key].label)}</span>${badge}
      </button>`;
    }).join("");
    const customCards = [...($("settings-custom-providers-body")?.querySelectorAll(".custom-provider-card") || [])];
    customEl.innerHTML = customCards.map((card) => {
      const key = card.dataset.zone;
      const name = card.querySelector('[data-custom-field="name"]')?.value.trim() || "新服务商";
      return `<button type="button" class="snav-item ${state.settingsTab === key ? "active" : ""}" data-settings-tab="${esc(key)}">
        <span class="snav-left"><span class="pdot is-ok"></span>${esc(name)}</span>
      </button>`;
    }).join("");
    for (const btn of document.querySelectorAll('.settings-nav .snav-item[data-settings-tab="integrations"], .settings-nav .snav-item[data-settings-tab="system"]')) {
      btn.classList.toggle("active", btn.dataset.settingsTab === state.settingsTab);
    }
  }
  function applySettingsTab(tab = state.settingsTab) {
    const validBuiltIn = ["codex", "claude", "antigravity"];
    const customZones = [...($("settings-custom-providers-body")?.querySelectorAll(".custom-provider-card") || [])].map((c) => c.dataset.zone);
    const allValid = [...validBuiltIn, ...customZones, "integrations", "system"];
    if (!allValid.includes(tab)) tab = state.settings?.defaultProvider || "codex";
    state.settingsTab = tab;

    const isProv = tab !== "integrations" && tab !== "system";
    $("settings-pane-providers")?.classList.toggle("hidden", !isProv);
    $("settings-pane-integrations")?.classList.toggle("hidden", tab !== "integrations");
    $("settings-pane-system")?.classList.toggle("hidden", tab !== "system");
    $("settings-footer")?.classList.toggle("hidden", !isProv);

    for (const card of document.querySelectorAll(".provider-zone-card[data-zone]")) {
      card.classList.toggle("is-active-panel", isProv && card.dataset.zone === tab);
    }
    const scroller = $("detail-settings")?.querySelector(".settings-scroll");
    if (scroller) scroller.scrollTop = 0;
    renderSettingsNav();
  }
  function renderSettingsProviders() {
    const settings = state.settings || DEFAULT_SETTINGS;
    $("settings-default-provider").value = settings.defaultProvider || "codex";
    $("settings-providers-body").innerHTML = ["codex", "claude", "antigravity"].map((key) => {
      const cfg = settings.providers?.[key] || DEFAULT_SETTINGS.providers[key], isDef = settings.defaultProvider === key;
      const ver = state.cliVersions?.[key];
      return `<div class="provider-zone-card ${isDef ? "is-default" : ""}" data-zone="${key}" data-driver="${key}">
        <div class="sp-hero">
          <div class="sp-hero-title">
            <h2>${esc(DEFAULT_CATALOG[key].label)}</h2>
            ${ver ? `<span class="cli-ver-pill">v${esc(ver)}</span>` : ""}
          </div>
          <div class="sp-hero-actions">
            ${isDef
              ? '<span class="master-tag">默认主服务商</span>'
              : `<button type="button" class="copy-btn nowrap-btn" data-action="set-default-provider" data-provider="${key}">设为默认主服务商</button>`}
          </div>
        </div>
        <div data-auth-slot="${key}">${renderAuthBannerHtml(key)}</div>
        <div class="scard">
          <div class="scard-head">
            <div>
              <div class="scard-title">模型与思考强度预设</div>
              <div class="scard-sub">「烧脑模式」与「劳工模式」仅为两组独立的模型与思考强度预设，无权限本质区别（均可直接构建或做方案）；读写权限由下方「权限模式」独立控制（24h 缓存）</div>
            </div>
            <button type="button" class="copy-btn nowrap-btn" data-action="refresh-zone-models">↻ 刷新模型列表</button>
          </div>
          <div class="preset-grid">${presetFields(key, key, cfg, "plan")}${presetFields(key, key, cfg, "build")}</div>
        </div>
        ${advancedFields(key, key, cfg)}${key === "claude" ? claudeAuthFields(cfg) : ""}
      </div>`;
    }).join("");
    $("settings-custom-providers-body").innerHTML = (settings.customProviders || []).map((p) => renderCustomProvider(p)).join("");
    applySettingsTab(state.settingsTab);
  }
  function collectPreset(preset) {
    const select = preset.querySelector("[data-model-select]");
    return { model: select.value === "__custom__" ? preset.querySelector("[data-model-custom]").value.trim() : select.value, effort: preset.querySelector("[data-effort-select]").value };
  }
  function collectProfile(card) {
    const field = (name) => card.querySelector(`[data-zone-field="${name}"]`);
    const result = { plan: collectPreset(card.querySelector('[data-mode="plan"]')), build: collectPreset(card.querySelector('[data-mode="build"]')),
      defaultCwd: field("defaultCwd").value.trim(), allowMasterOrchestration: field("allowMasterOrchestration").checked };
    result.permissionMode = field("permissionMode").value;
    if (card.classList.contains("custom-provider-card")) {
      const val = field("allowMasterOrchestration").value;
      result.allowMasterOrchestration = val === "inherit" ? null : val === "true";
    }
    return result;
  }
  function collectProxyGuard(card) {
    const field = (name) => card.querySelector(`[data-proxy-field="${name}"]`);
    const regions = (value) => value.split(/[,;\s]+/).filter(Boolean).map((s) => s.toUpperCase());
    return { enabled: field("enabled").checked, proxyUrl: field("proxyUrl").value.trim(), allowedRegions: regions(field("allowedRegions").value), blockedRegions: regions(field("blockedRegions").value) };
  }

  function renderUpdaterBadges() {
    const u = state.updater;
    const hasUpdate = Boolean(u?.hasUpdate);
    const curVer = u?.currentVersion || "1.0.0";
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
      sideTag.textContent = hasUpdate && u?.latestVersion ? `可更新 v${u.latestVersion}` : "检查更新";
    }
  }
  function openUpdatesPanel({ check = false } = {}) {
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
            <span class="updater-ver-pill">当前 v${esc(u.currentVersion || "1.0.0")}</span>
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
      const enabledCount = Object.values(integrationData.targets || {}).filter((e) => e.enabled).length;
      const totalCount = Object.keys(integrationData.targets || {}).length;
      const mcpBadge = $("snav-mcp-badge");
      if (mcpBadge && totalCount) mcpBadge.textContent = `${enabledCount}/${totalCount}`;
      if (refreshProviders) {
        renderSettingsProviders();
        void loadCliAuth();
      }
      renderUpdaterCard();
      void loadUpdaterStatus();
      const rows = Object.entries(integrationData.targets || {}).map(([target, entry]) => `
        <div class="integration-row">
          <div class="integration-main"><strong>${esc(entry.label)}</strong><span>${entry.cli.installed ? `${esc(entry.cli.name)} ${esc(entry.cli.version || (entry.cli.versionPending ? "检测版本中…" : "版本未知"))}` : "未找到 CLI"}</span>
          <code title="${esc(entry.cli.path || "")}">${esc(entry.cli.path || "")}</code>
          <span>${entry.mcp ? "MCP 已接入" : "MCP 未接入"}${target === "claude" ? ` · 技能${entry.skill ? "已安装" : "未安装"} · clef-watch ${entry.clefWatch ?? entry.agentWatch ? "已启用" : "未启用"}` : ""}${entry.partial ? " · 部分接入" : ""}</span></div>
          <button type="button" class="integration-toggle ${entry.enabled ? "enabled" : ""}" role="switch" aria-checked="${entry.enabled}" aria-label="${esc(entry.label)} 接入" data-action="toggle-integration" data-target="${esc(target)}" data-enabled="${entry.enabled}" ${target !== "antigravity" && !entry.cli.installed ? "disabled" : ""}>${entry.enabled ? "已开启" : "开启"}</button>
        </div>`).join("");
      const login = isDesktop ? await desktopCall("getLaunchAtLogin") : null;
      integEl.innerHTML = `
        <div class="integration-list">${rows}</div>
        ${Object.keys(integrationData.errors || {}).length ? `<div class="form-error">${esc(Object.values(integrationData.errors).join(" · "))}</div>` : ""}
        <div id="integration-feedback" role="status"></div>
      `;
      sysEl.innerHTML = `
        ${isDesktop ? `<div class="info-kv"><span>开机自启</span><button type="button" class="copy-btn" data-action="toggle-login" data-enabled="${Boolean(login?.enabled)}">${login?.enabled ? "已开启" : "开启"}${login?.requiresApproval ? "（待系统批准）" : ""}</button></div>` : ""}
        <div class="info-kv"><span>监听服务</span><code>127.0.0.1:${esc(d.port)} · PID ${esc(d.pid)}</code></div>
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
    const btn = $("btn-save-settings");
    const msg = $("settings-save-msg");
    btn.disabled = true;
    btn.textContent = "保存中…";
    msg.className = "composer-msg hidden";
    try {
      const payload = {
        defaultProvider: $("settings-default-provider").value,
        providers: {},
      };
      for (const card of $("settings-providers-body").querySelectorAll(".provider-zone-card[data-zone]")) {
        const key = card.dataset.zone;
        payload.providers[key] = collectProfile(card);
        if (key === "claude") Object.assign(payload.providers[key], { authMode: card.querySelector('[data-zone-field="authMode"]').value, proxyGuard: collectProxyGuard(card) });
      }
      payload.customProviders = [...$("settings-custom-providers-body").querySelectorAll(".custom-provider-card")].map((card) => {
        const fields = Object.fromEntries(["name", "protocol", "baseUrl", "apiKey"].map((key) => [key, card.querySelector(`[data-custom-field="${key}"]`).value.trim()]));
        return { ...fields, ...collectProfile(card), ...(card.dataset.customId ? { id: card.dataset.customId } : {}) };
      });
      const res = await apiPost("/api/settings", payload);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "保存失败");
      state.settings = data.settings;
      if (data.catalog) state.catalog = data.catalog;
      state.settingsLoaded = true;
      renderSettingsProviders();
      populateProviderChoices();
      void loadCliAuth({ force: true });
      msg.textContent = "配置已保存（0600 持久化）";
      msg.className = "composer-msg is-ok";
      setTimeout(() => msg.classList.add("hidden"), 3000);
    } catch (e) {
      msg.textContent = String(e.message || "保存失败");
      msg.className = "composer-msg is-error";
    } finally {
      btn.disabled = false;
      btn.textContent = "保存配置";
    }
  }

  // ==================== POLLING ====================

  async function pollList(force = false) {
    if (state.listInFlight) return;
    state.listInFlight = true;
    try {
      const p = new URLSearchParams();
      if (state.masterSessionId) p.set("masterSessionId", state.masterSessionId);
      p.set("scope", state.scope);
      p.set("provider", state.provider);
      p.set("source", state.source);
      p.set("status", state.statusFilter);
      if (!force && state.listEtag) p.set("etag", state.listEtag);
      const res = await fetch(`/api/sessions?${p.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      state.lastListPollAtMs = Date.now();
      if (!data.unchanged) {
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
          state.listInFlight = false;
          return pollList(true);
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
            if (cur) state.followChainLatest = isLatestInChain(cur, data.sessions || []);
          }
        }
        if (!maybeAutoFollowChain(data, filterChanged)) {
          render();
        }
      }
    } catch {
    } finally {
      state.listInFlight = false;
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
      if (!force && state.detailEtag && state.detailSession?.sessionId === id) p.set("etag", state.detailEtag);
      const res = await fetch(`/api/session?${p.toString()}`, { cache: "no-store" });
      if (state.selectedId !== id || state.detailReqSeq !== reqSeq) return;
      if (res.status === 404) {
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
        render();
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
      if (state.selectedId) {
        const tasks = [pollDetail(force)];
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
    const detStatus = state.detailSession?.status;
    const busy = Boolean(state.snapshot?.runningCount > 0 || detStatus === "running" || detStatus === "starting");
    const delay = document.hidden ? HIDDEN_POLL_MS : busy ? FAST_POLL_MS : IDLE_POLL_MS;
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

  // ==================== EVENTS ====================

  $("input-search").addEventListener("input", (e) => {
    state.search = e.target.value || "";
    renderListView();
  });

  $("btn-bridge-info").addEventListener("click", () => {
    state.canvas = state.canvas === "settings" ? "detail" : "settings";
    render();
    if (state.canvas === "settings") loadBridgeInfo();
  });

  $("btn-close-settings").addEventListener("click", () => {
    state.canvas = "detail";
    render();
  });

  $("btn-settings-back").addEventListener("click", backToList);
  $("btn-new-back").addEventListener("click", backToList);
  $("btn-add-custom-provider").addEventListener("click", () => {
    const draftKey = `draft-${Date.now()}`;
    const wrap = document.createElement("div");
    wrap.innerHTML = renderCustomProvider({ protocol: "anthropic" }, draftKey);
    const card = wrap.firstElementChild;
    if (card) {
      $("settings-custom-providers-body").appendChild(card);
      applySettingsTab(draftKey);
    }
  });
  $("settings-nav")?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-settings-tab]");
    if (btn?.dataset.settingsTab) applySettingsTab(btn.dataset.settingsTab);
  });
  $("btn-reset-settings")?.addEventListener("click", () => {
    renderSettingsProviders();
    desktopFeedback("已重置未保存的修改");
  });
  function updateZoneNotice(card) {
    const permission = card.querySelector('[data-zone-field="permissionMode"]').value || "auto";
    for (const seg of card.querySelectorAll(".perm-seg[data-permission]")) {
      seg.classList.toggle("active", seg.dataset.permission === permission);
    }
    const authSel = card.querySelector('[data-zone-field="authMode"]');
    if (authSel) {
      for (const opt of card.querySelectorAll(".auth-mode-card[data-auth-mode]")) {
        opt.classList.toggle("selected", opt.dataset.authMode === authSel.value);
      }
    }
    const note = card.querySelector("[data-permission-notice]");
    note.textContent = permissionNotice(card.dataset.driver, permission);
    note.className = `permission-notice ${permission === "turbo" ? "permission-danger" : ""} ${note.textContent ? "" : "hidden"}`;
  }
  async function handleZoneClick(event) {
    const card = event.target.closest(".provider-zone-card");
    if (!card) return;
    if (event.target.closest('[data-action="remove-custom-provider"]')) {
      card.remove();
      applySettingsTab(state.settings?.defaultProvider || "codex");
      return;
    }
    const setDef = event.target.closest('[data-action="set-default-provider"]');
    if (setDef?.dataset.provider) {
      const next = setDef.dataset.provider;
      $("settings-default-provider").value = next;
      state.settings = { ...(state.settings || DEFAULT_SETTINGS), defaultProvider: next };
      for (const c of $("settings-providers-body").querySelectorAll(".provider-zone-card[data-zone]")) {
        const isDef = c.dataset.zone === next;
        c.classList.toggle("is-default", isDef);
        const slot = c.querySelector(".sp-hero-actions");
        if (slot) {
          slot.innerHTML = isDef
            ? '<span class="master-tag">默认主服务商</span>'
            : `<button type="button" class="copy-btn nowrap-btn" data-action="set-default-provider" data-provider="${esc(c.dataset.zone)}">设为默认主服务商</button>`;
        }
      }
      renderSettingsNav();
      return;
    }
    const permSeg = event.target.closest('[data-action="pick-zone-permission"]');
    if (permSeg?.dataset.permission) {
      const sel = card.querySelector('[data-zone-field="permissionMode"]');
      if (sel) sel.value = permSeg.dataset.permission;
      updateZoneNotice(card);
      return;
    }
    const authCard = event.target.closest('[data-action="pick-auth-mode"]');
    if (authCard?.dataset.authMode) {
      const sel = card.querySelector('[data-zone-field="authMode"]');
      if (sel) sel.value = authCard.dataset.authMode;
      updateZoneNotice(card);
      return;
    }
    const authLaunch = event.target.closest('[data-action="launch-cli-auth"]');
    if (authLaunch?.dataset.provider) {
      await launchCliAuthFlow(authLaunch.dataset.provider);
      return;
    }
    const authRefresh = event.target.closest('[data-action="refresh-cli-auth"]');
    if (authRefresh?.dataset.provider) {
      authRefresh.disabled = true;
      try { await loadCliAuth({ force: true, provider: authRefresh.dataset.provider }); }
      finally { authRefresh.disabled = false; }
      return;
    }
    const refresh = event.target.closest('[data-action="refresh-zone-models"]');
    if (refresh) {
      refresh.disabled = true;
      try {
        const data = await loadModelCatalog({ provider: card.dataset.driver, customProviderId: card.dataset.customId || "" }, true);
        for (const preset of card.querySelectorAll(".model-preset")) {
          const current = collectPreset(preset), select = preset.querySelector("[data-model-select]");
          select.innerHTML = modelOptions(card.dataset.zone, card.dataset.driver, current.model);
          const known = !current.model || modelList(card.dataset.zone, card.dataset.driver).some((m) => m.id === current.model);
          select.value = known ? current.model : "__custom__";
          const input = preset.querySelector("[data-model-custom]"); input.classList.toggle("hidden", known); input.value = known ? "" : current.model;
          fillEfforts(preset.querySelector("[data-effort-select]"), card.dataset.zone, card.dataset.driver, current.model, current.effort);
        }
        if (data.catalog?.[card.dataset.zone]?.error) desktopFeedback(data.catalog[card.dataset.zone].error);
      } catch (error) { desktopFeedback(error.message); }
      finally { refresh.disabled = false; }
    }
    const test = event.target.closest('[data-action="proxy-test"]');
    if (test) {
      test.disabled = true;
      const result = card.querySelector("[data-proxy-result]");
      result.textContent = "测试中…";
      try {
        const response = await apiPost("/api/proxy-test", { proxyGuard: collectProxyGuard(card) });
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error || "代理测试失败");
        result.textContent = `代理可达 · 出口 ${data.region || "未知"}`;
      } catch (error) { result.textContent = error.message; }
      finally { test.disabled = false; }
    }
  }
  function handleZoneChange(event) {
    const card = event.target.closest(".provider-zone-card");
    if (!card) return;
    if (event.target.matches('[data-custom-field="protocol"]')) {
      card.dataset.driver = event.target.value === "openai" ? "codex" : "claude";
      const pill = card.querySelector(".cli-ver-pill");
      if (pill) pill.textContent = event.target.value === "openai" ? "OpenAI Responses 兼容" : "Anthropic Messages 兼容";
    }
    if (event.target.matches('[data-custom-field="name"]')) {
      const h2 = card.querySelector(".sp-hero-title h2");
      if (h2) h2.textContent = event.target.value.trim() || "新增 API Key 服务商";
      renderSettingsNav();
    }
    if (event.target.matches("[data-model-select], [data-model-custom], [data-custom-field=protocol]")) {
      for (const preset of card.querySelectorAll(".model-preset")) {
        const current = collectPreset(preset);
        preset.querySelector("[data-model-custom]").classList.toggle("hidden", preset.querySelector("[data-model-select]").value !== "__custom__");
        fillEfforts(preset.querySelector("[data-effort-select]"), card.dataset.zone, card.dataset.driver, current.model, current.effort);
      }
    }
    updateZoneNotice(card);
  }
  for (const id of ["settings-providers-body", "settings-custom-providers-body"]) {
    $(id).addEventListener("click", handleZoneClick);
    $(id).addEventListener("change", handleZoneChange);
    $(id).addEventListener("input", handleZoneChange);
  }
  $("btn-save-settings").addEventListener("click", saveSettingsFromUI);
  $("settings-default-provider").addEventListener("change", (e) => {
    state.settings = { ...(state.settings || DEFAULT_SETTINGS), defaultProvider: e.target.value };
    for (const card of $("settings-providers-body").querySelectorAll(".provider-zone-card[data-zone]")) {
      card.classList.toggle("is-default", card.dataset.zone === e.target.value);
    }
  });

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
    resetComposerConfirm();
  });

  async function sendReply(prompt, { permissionMode, sourceBtn = null, clearInput = false } = {}) {
    const text = String(prompt || "").trim();
    if (!text || state.composerSending || !state.selectedId) return;
    const sel = getSelectedSession();
    if (sel?.readonlyNative || sel?.legacy) return;

    const sendBtn = $("btn-composer-send");
    const quickBtns = $("detail-alert")?.querySelectorAll(".quick-reply-btn") || [];
    const origSourceText = sourceBtn ? sourceBtn.textContent : "";

    resetComposerConfirm();
    state.composerSending = true;
    if (sendBtn) {
      sendBtn.disabled = true;
      sendBtn.textContent = "发送中…";
    }
    for (const btn of quickBtns) btn.disabled = true;
    if (sourceBtn) {
      sourceBtn.disabled = true;
      sourceBtn.textContent = "执行中…";
    }
    showComposerMsg("");

    try {
      const payload = { id: state.selectedId, prompt: text };
      if (typeof permissionMode === "string" && permissionMode) payload.permissionMode = permissionMode;
      const res = await apiPost("/api/reply", payload);
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showComposerMsg(data.error || "续接发送失败", "is-error");
      } else {
        if (clearInput && $("composer-input")) $("composer-input").value = "";
        showComposerMsg("已发送，子会话正在继续执行…", "is-ok");
        setTimeout(() => showComposerMsg(""), 3000);
        state.detailEtag = "";
        state.listEtag = "";
        state.autoFollow = true;
        poll(true);
      }
    } catch (err) {
      showComposerMsg(String(err.message || "网络异常"), "is-error");
    } finally {
      state.composerSending = false;
      if (sendBtn) {
        sendBtn.disabled = false;
        sendBtn.textContent = "发送续接";
      }
      for (const btn of $("detail-alert")?.querySelectorAll(".quick-reply-btn") || []) btn.disabled = false;
      if (sourceBtn) {
        sourceBtn.disabled = false;
        sourceBtn.textContent = origSourceText;
      }
    }
  }

  $("composer-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (state.composerSending || !state.selectedId) return;
    const input = $("composer-input");
    const prompt = input.value.trim();
    if (!prompt) return;

    const sel = getSelectedSession();
    if (sel?.readonlyNative || sel?.legacy) return;
    const isRo = isReadOnlySession(sel);
    const needsConfirm = !isRo && sel?.status !== "waiting_input";
    const sendBtn = $("btn-composer-send");

    if (needsConfirm && !sendBtn.classList.contains("confirming")) {
      sendBtn.classList.add("confirming");
      sendBtn.textContent = "确认执行?";
      showComposerMsg("当前会话可修改工作区，再次点击或回车确认发送。", "");
      clearTimeout(sendBtn._confirmTimer);
      sendBtn._confirmTimer = setTimeout(() => {
        resetComposerConfirm();
        showComposerMsg("");
      }, 4500);
      return;
    }

    await sendReply(prompt, { clearInput: true });
  });

  $("detail-scroll").addEventListener("scroll", () => {
    const el = $("detail-scroll");
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 44;
    state.autoFollow = atBottom;
    $("btn-jump-bottom").classList.toggle("hidden", atBottom);
    updateActiveRailTick();
  });

  $("btn-jump-bottom").addEventListener("click", () => { state.autoFollow = true; scrollToBottom(true); });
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
  $("btn-interrupt").addEventListener("click", async () => {
    if (!state.selectedId) return;
    await apiPost(`/api/interrupt?id=${encodeURIComponent(state.selectedId)}`);
    state.detailEtag = "";
    state.listEtag = "";
    poll(true);
  });

  function openLightbox(src, caption, path) {
    const lb = $("image-lightbox");
    if (!lb || !src) return;
    $("lightbox-img").src = src;
    $("lightbox-caption").textContent = caption || "";
    const cpBtn = $("btn-lightbox-copy");
    if (path) {
      cpBtn.dataset.action = "copy";
      cpBtn.dataset.text = path;
      cpBtn.classList.remove("hidden");
    } else {
      cpBtn.classList.add("hidden");
    }
    for (const [id, action] of [["btn-lightbox-finder", "revealInFinder"], ["btn-lightbox-preview", "openWithPreview"]]) {
      const button = $(id);
      const local = path && !/^(https?:|data:)/i.test(path);
      button.classList.toggle("hidden", !isDesktop || !local);
      button.onclick = () => desktopCall(action, { path });
    }
    const terminal = $("btn-lightbox-terminal");
    terminal.classList.toggle("hidden", !isDesktop || !getSelectedSession()?.nativeSessionId);
    terminal.onclick = () => desktopCall("openTerminal", { sessionId: state.selectedId });
    lb.classList.remove("hidden");
  }

  function closeLightbox() {
    const lb = $("image-lightbox");
    if (!lb) return;
    lb.classList.add("hidden");
    $("lightbox-img").removeAttribute("src");
  }

  $("detail-stream").addEventListener(
    "error",
    (e) => {
      if (e.target && e.target.tagName === "IMG") {
        const wrap = e.target.closest(".md-img-wrap, .step-img-card, .user-img-item");
        if (wrap) wrap.classList.add("is-broken");
      }
    },
    true
  );

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const lb = $("image-lightbox");
      if (lb && !lb.classList.contains("hidden")) {
        closeLightbox();
        return;
      }
      if (state.canvas !== "detail") {
        state.canvas = "detail";
        render();
        return;
      }
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      const chainHead = e.target.closest?.('.chain-head-main[data-action="select-chain"]');
      if (chainHead && e.target === chainHead && chainHead.dataset.latestId) {
        e.preventDefault();
        selectSession(chainHead.dataset.latestId);
        return;
      }
      const row = e.target.closest?.('.session-row[data-action="select"]');
      if (row && e.target === row && row.dataset.id) {
        e.preventDefault();
        selectSession(row.dataset.id);
      }
    }
  });

  document.addEventListener("click", (e) => {
    if (state.menuOpen && !e.target.closest(".switcher-wrap")) {
      state.menuOpen = false;
      renderSwitcherDropdown();
    }

    const sourceTab = e.target.closest(".source-tab[data-source]");
    if (sourceTab && sourceTab.dataset.source !== state.source) {
      state.source = sourceTab.dataset.source;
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

    const recentCwdBtn = e.target.closest('[data-action="pick-recent-cwd"]');
    if (recentCwdBtn?.dataset.cwd) {
      $("new-cwd").value = recentCwdBtn.dataset.cwd;
      return;
    }

    const zoneCwdBtn = e.target.closest('[data-action="pick-zone-cwd"]');
    if (zoneCwdBtn?.dataset.zone) {
      desktopCall("pickDirectory").then((dir) => {
        if (typeof dir === "string" && dir) {
          const input = document.querySelector(`.provider-zone-card[data-zone="${CSS.escape(zoneCwdBtn.dataset.zone)}"] [data-zone-field="defaultCwd"]`);
          if (input) input.value = dir;
        }
      });
      return;
    }

    const toggleChainBtn = e.target.closest('[data-action="toggle-chain"]');
    if (toggleChainBtn?.dataset.masterId) {
      const mid = toggleChainBtn.dataset.masterId;
      if (state.collapsedChains.has(mid)) state.collapsedChains.delete(mid);
      else state.collapsedChains.add(mid);
      saveCollapsedChains(state.collapsedChains);
      renderListView();
      return;
    }

    const selectChainEl = e.target.closest('[data-action="select-chain"]');
    if (selectChainEl?.dataset.latestId) {
      selectSession(selectChainEl.dataset.latestId);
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
      state.listEtag = "";
      updateFilterUI();
      pollList(true);
      return;
    }

    const chip = e.target.closest(".filter-chip");
    if (chip && chip.dataset.provider !== state.provider) {
      state.provider = chip.dataset.provider;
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
      const defaultLabel = compact ? "删" : "删除";
      const confirmLabel = compact ? "确认?" : "确认删除?";
      const actionsWrap = delBtn.closest(".row-hover-actions");
      if (!delBtn.classList.contains("confirming")) {
        delBtn.classList.add("confirming");
        delBtn.textContent = confirmLabel;
        if (actionsWrap) actionsWrap.classList.add("force-show");
        clearTimeout(delBtn._resetTimer);
        delBtn._resetTimer = setTimeout(() => {
          delBtn.classList.remove("confirming");
          delBtn.textContent = defaultLabel;
          if (actionsWrap) actionsWrap.classList.remove("force-show");
        }, 3500);
        return;
      }
      clearTimeout(delBtn._resetTimer);
      delBtn.disabled = true;
      delBtn.textContent = "…";
      apiPost(`/api/delete?id=${encodeURIComponent(id)}`)
        .then((r) => {
          if (!r.ok) throw new Error("delete failed");
          if (state.selectedId === id) {
            state.selectedId = null;
            state.detailSession = null;
            state.detailEtag = "";
            state.logDrawerOpen = false;
            $("log-drawer").classList.add("hidden");
          }
          state.listEtag = "";
          render();
          pollList(true);
          if (state.canvas === "settings") loadBridgeInfo({ refreshProviders: false });
        })
        .catch(() => {
          delBtn.disabled = false;
          delBtn.classList.remove("confirming");
          delBtn.textContent = defaultLabel;
          if (actionsWrap) actionsWrap.classList.remove("force-show");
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
      openLightbox(zm.dataset.fullSrc, zm.dataset.caption || "", zm.dataset.path || "");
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
      render();
      return;
    }

    const tt = e.target.closest('[data-action="toggle-turn"]');
    if (tt?.dataset.turnKey) {
      const k = tt.dataset.turnKey;
      state.expandedTurns.has(k) ? state.expandedTurns.delete(k) : state.expandedTurns.add(k);
      render();
      return;
    }

    const gt = e.target.closest('[data-action="toggle-group"]');
    if (gt?.dataset.groupKey) {
      const k = gt.dataset.groupKey;
      state.expandedGroups.has(k) ? state.expandedGroups.delete(k) : state.expandedGroups.add(k);
      render();
      return;
    }

    const at = e.target.closest('[data-action="toggle-action"]');
    if (at?.dataset.key) {
      const k = at.dataset.key;
      state.expandedActions.has(k) ? state.expandedActions.delete(k) : state.expandedActions.add(k);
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
      state.canvas = "settings";
      render();
      loadBridgeInfo({ refreshProviders: true });
      return;
    }

    const openSettingsTab = e.target.closest('[data-action="open-settings-tab"]');
    if (openSettingsTab?.dataset.tab) {
      state.settingsTab = openSettingsTab.dataset.tab;
      state.canvas = "settings";
      render();
      loadBridgeInfo({ refreshProviders: true });
      return;
    }

    const sel = e.target.closest('[data-action="select"]');
    if (sel?.dataset.id) {
      selectSession(sel.dataset.id);
      return;
    }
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

  async function showNewSession() {
    await loadSettingsData();
    state.canvas = "new";
    const defProv = state.settings?.defaultProvider || "codex";
    populateProviderChoices();
    $("new-task-mode").value = "build";
    $("new-provider").value = defProv;
    populateNewChatControlsForProvider(defProv, { useProfileDefaults: true });
    if (!$("new-cwd").value) {
      $("new-cwd").value = state.settings?.providers?.[defProv]?.defaultCwd || getSelectedSession()?.cwd || "";
    }
    renderRecentCwds();
    $("new-session-error").classList.add("hidden");
    render();
    void loadCliAuth();
    $("new-prompt").focus();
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
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "b" || e.key === "B" || e.key === "\\")) {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.target?.isContentEditable) return;
      e.preventDefault();
      toggleSidebar();
    }
  });
  $("btn-new-session").addEventListener("click", showNewSession);
  $("btn-placeholder-new")?.addEventListener("click", showNewSession);
  $("btn-close-new-session").addEventListener("click", () => {
    state.canvas = "detail";
    render();
  });
  $("new-provider-tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".prov-tab[data-new-provider]");
    if (!btn) return;
    $("new-provider").value = btn.dataset.newProvider;
    populateNewChatControlsForProvider(btn.dataset.newProvider, { useProfileDefaults: true });
  });
  $("new-mode-tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".mode-tab[data-new-mode]");
    if (!btn) return;
    $("new-task-mode").value = btn.dataset.newMode;
    populateNewChatControlsForProvider($("new-provider").value, { useProfileDefaults: true, applyAdvanced: false });
  });
  $("new-provider").addEventListener("change", (e) => {
    populateNewChatControlsForProvider(e.target.value, { useProfileDefaults: true });
  });
  $("new-model").addEventListener("change", (e) => {
    const isCustom = e.target.value === "__custom__";
    $("new-model-custom").classList.toggle("hidden", !isCustom);
    if (isCustom) $("new-model-custom").focus();
    syncNewEfforts();
    renderNewAuthHint();
  });
  $("new-model-custom").addEventListener("input", () => { syncNewEfforts(); renderNewAuthHint(); });
  $("new-effort").addEventListener("change", renderNewAuthHint);
  $("new-task-mode").addEventListener("change", () => populateNewChatControlsForProvider($("new-provider").value, { useProfileDefaults: true, applyAdvanced: false }));
  $("btn-new-model-refresh").addEventListener("click", async () => {
    const button = $("btn-new-model-refresh"), choice = providerChoice($("new-provider").value);
    button.disabled = true;
    try {
      const data = await loadModelCatalog({ provider: choice.provider, customProviderId: choice.customProviderId }, true);
      if ($("new-provider").value === (choice.customProviderId ? `custom:${choice.customProviderId}` : choice.provider)) populateNewChatControlsForProvider($("new-provider").value);
      const error = data.catalog?.[choice.key]?.error;
      if (error) throw new Error(error);
    } catch (error) { $("new-session-error").textContent = error.message; $("new-session-error").classList.remove("hidden"); }
    finally { button.disabled = false; }
  });
  $("new-permission").addEventListener("change", () => { syncNewChatPermissionMasterState(); renderNewAuthHint(); });
  $("new-prompt").addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      $("new-session-form").requestSubmit();
    }
  });
  $("btn-pick-directory").classList.toggle("hidden", !isDesktop);
  $("btn-pick-directory").addEventListener("click", async () => {
    const path = await desktopCall("pickDirectory");
    if (typeof path === "string" && path) $("new-cwd").value = path;
  });
  $("new-session-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("btn-start-session");
    if (button.disabled) return;
    const error = $("new-session-error");
    button.disabled = true;
    button.textContent = "启动中…";
    error.classList.add("hidden");
    try {
      const modelVal = $("new-model").value === "__custom__" ? $("new-model-custom").value.trim() : $("new-model").value;
      const readOnly = $("new-permission").value === "read-only";
      const choice = providerChoice($("new-provider").value);
      const response = await apiPost("/api/start", {
        provider: choice.provider,
        customProviderId: choice.customProviderId,
        taskMode: $("new-task-mode").value,
        permissionMode: $("new-permission").value,
        prompt: $("new-prompt").value.trim(),
        cwd: $("new-cwd").value.trim(),
        title: $("new-title").value.trim(),
        model: modelVal,
        effort: $("new-effort").value,
        asMaster: !readOnly && $("new-as-master").checked,
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "启动失败");
      $("new-prompt").value = "";
      $("new-title").value = "";
      state.canvas = "detail";
      state.source = "bridge";
      state.scope = state.provider = state.statusFilter = "all";
      state.search = "";
      $("input-search").value = "";
      state.listEtag = "";
      selectSession(data.sessionId);
      await pollList(true);
    } catch (e) { error.textContent = e.message; error.classList.remove("hidden"); }
    finally { button.disabled = false; button.textContent = "发起主会话"; }
  });

  window.addEventListener("resize", () => {
    if (!state.selectedId && isWideScreen()) render();
  });

  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(true); });
  window.addEventListener("focus", () => { if (!document.hidden) poll(true); });
  state.tickTimer = setInterval(updateTimers, 1000);
  poll(true);
  void loadUpdaterStatus();
})();
