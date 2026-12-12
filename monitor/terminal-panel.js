window.ClefTerminalPanel = function ({ apiPost, root, esc, onLayout }) {
  if (!window.Terminal || !window.FitAddon?.FitAddon) return;
  const icon = (path) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  const terminalIcon = icon('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>');
  const externalIcon = icon('<path d="M13 5h6v6m0-6-9 9m7-2v6a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h6"/>');
  const closeIcon = icon('<path d="m7 7 10 10M17 7 7 17"/>');
  const plusIcon = icon('<path d="M12 5v14M5 12h14"/>');
  const caret = (open) => icon(`<path d="${open ? "m6 9 6 6 6-6" : "m6 15 6-6 6 6"}"/>`);
  const endpoint = "/api/terminal-panel";
  const themeQuery = matchMedia("(prefers-color-scheme: dark)");
  const sessions = new Map();
  let visible, connection;

  root.innerHTML = `<div class="terminal-grip hidden" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="调整终端高度" aria-valuemin="145" aria-valuemax="385" title="拖动调整终端高度"></div>
    <header class="terminal-header">
      <button type="button" class="terminal-quiet terminal-toggle" data-terminal-toggle></button>
      <span class="terminal-cwd"></span><span class="terminal-count"></span>
      <button type="button" class="terminal-quiet terminal-external" data-terminal-external>${externalIcon}在外部终端打开</button>
    </header>
    <div class="terminal-status hidden" role="status"></div>
    <div class="terminal-tabs hidden" role="group" aria-label="终端标签页"></div>
    <div class="terminal-screen hidden" aria-label="终端输出"><div class="terminal-empty"><button type="button" class="copy-btn" data-terminal-add>${plusIcon}新建终端</button></div></div>`;
  const grip = root.querySelector(".terminal-grip"), toggle = root.querySelector(".terminal-toggle");
  const cwdLabel = root.querySelector(".terminal-cwd"), count = root.querySelector(".terminal-count");
  const tabs = root.querySelector(".terminal-tabs"), screen = root.querySelector(".terminal-screen"), status = root.querySelector(".terminal-status");
  const empty = screen.querySelector(".terminal-empty");

  function load(session) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(`clef.terminal:${session.sessionId}`)); } catch {}
    return { id: session.sessionId, cwd: session.cwd, open: saved?.open === true, height: saved?.height || 236,
      active: saved?.active, nextId: saved?.nextId || 1, tabs: new Map((saved?.tabs || []).map((tab) => [tab.id, tab])) };
  }

  function save(entry) {
    const { open, height, active, nextId } = entry;
    const tabs = [...entry.tabs.values()].map(({ id, cwd, shell }) => ({ id, cwd: cwd || entry.cwd, shell }));
    try { localStorage.setItem(`clef.terminal:${entry.id}`, JSON.stringify({ open, height, active, nextId, tabs })); } catch {}
  }

  async function request(body) {
    const response = await apiPost(endpoint, body), result = await response.json();
    if (!result.ok) throw Error(result.error);
    return result;
  }

  function ended(tab, message) {
    tab.clientId = null;
    tab.term.options.disableStdin = true;
    tab.term.writeln(`\r\n[${message}]`);
  }

  function handleFrame(frame) {
    const entry = sessions.get(frame.sessionId), tab = entry?.tabs.get(frame.tabId);
    if (!tab?.term) return;
    if (frame.output) tab.term.write(Uint8Array.from(atob(frame.output), (byte) => byte.charCodeAt(0)));
    if (frame.cwd && frame.cwd !== tab.cwd) { tab.cwd = frame.cwd; save(entry); }
    if (frame.exit) ended(tab, frame.error || "终端进程已退出");
  }

  function connect() {
    if (connection) return connection.ready;
    const controller = new AbortController();
    let resolveReady, rejectReady;
    const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    const active = connection = { controller, ready };
    void (async () => {
      try {
        const response = await apiPost(endpoint, { action: "connect" }, { signal: controller.signal });
        if (!response.ok) throw Error((await response.json()).error);
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let end;
          while ((end = buffer.indexOf("\n\n")) >= 0) {
            const event = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (!event.startsWith("data: ")) continue;
            const frame = JSON.parse(event.slice(6));
            if (frame.clientId) { active.id = frame.clientId; resolveReady(frame.clientId); }
            else handleFrame(frame);
          }
        }
      } catch (error) { rejectReady(error); }
      finally {
        rejectReady(Error("终端连接已断开"));
        if (connection === active) connection = null;
        for (const entry of sessions.values()) for (const tab of entry.tabs.values()) {
          if (tab.clientId && tab.clientId === active.id) ended(tab, "终端连接已断开");
        }
      }
    })();
    return ready;
  }

  function theme() {
    const colors = getComputedStyle(root), color = (name) => colors.getPropertyValue(name).trim();
    return { background: color("--code-bg"), foreground: color("--fg"), cursor: color("--primary"),
      ...(themeQuery.matches ? {} : { black: "#111827", blue: "#2563eb", green: "#217344", yellow: "#93620e", white: "#4b5563", brightWhite: "#111827" }) };
  }

  function send(entry, tab, action, fields) {
    tab.pending = (tab.pending || Promise.resolve()).then(async () => {
      if (!tab.clientId) return;
      await request({ action, clientId: tab.clientId, sessionId: entry.id, tabId: tab.id, ...fields });
    }).catch((error) => {
      if (tab.clientId && tab.term && entry.tabs.get(tab.id) === tab) ended(tab, error.message);
    });
  }

  function start(entry, tab) {
    const term = new window.Terminal({ theme: theme(), fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace', fontSize: 12, lineHeight: 1.25, cursorBlink: true });
    const fit = new window.FitAddon.FitAddon();
    const mount = document.createElement("div");
    mount.className = "terminal-instance";
    screen.append(mount);
    Object.assign(tab, { term, fit, mount });
    term.loadAddon(fit);
    term.open(mount);
    fit.fit();
    tab.pending = (async () => {
      tab.clientId = await connect();
      if (entry.tabs.get(tab.id) !== tab) { tab.clientId = null; return; }
      const result = await request({ action: "open", clientId: tab.clientId, sessionId: entry.id, tabId: tab.id, cwd: tab.cwd, cols: term.cols, rows: term.rows });
      tab.shell = result.shell;
      save(entry);
      if (entry === visible) renderTabs();
    })().catch((error) => {
      if (entry.tabs.get(tab.id) === tab) ended(tab, error.message);
    });
    term.onData((input) => send(entry, tab, "input", { input }));
    term.onResize(({ cols, rows }) => send(entry, tab, "resize", { cols, rows }));
  }

  function renderTabs() {
    const label = (tab) => `${tab.shell || "Shell"}${tab.id === 1 ? "" : ` ${tab.id}`}`;
    tabs.innerHTML = [...visible.tabs.values()].map((tab) => `<div class="terminal-tab">
      <button type="button" class="terminal-quiet" data-terminal-tab="${tab.id}" aria-pressed="${tab.id === visible.active}">${terminalIcon}${esc(label(tab))}</button>
      <button type="button" class="terminal-quiet terminal-icon" data-terminal-close="${tab.id}" title="关闭 ${esc(label(tab))}" aria-label="关闭 ${esc(label(tab))}">${closeIcon}</button>
    </div>`).join("") + `<button type="button" class="terminal-quiet terminal-icon" data-terminal-add title="新建终端标签页" aria-label="新建终端标签页">${plusIcon}</button>`;
  }

  function refresh() {
    root.classList.toggle("hidden", !visible);
    for (const mount of screen.querySelectorAll(".terminal-instance")) mount.hidden = true;
    if (!visible) return;
    const { open, cwd } = visible;
    root.classList.toggle("is-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.innerHTML = `${terminalIcon}终端${caret(open)}`;
    cwdLabel.textContent = cwd;
    cwdLabel.title = `工作目录 ${cwd}`;
    count.textContent = `· ${visible.tabs.size} 个标签页`;
    count.classList.toggle("hidden", open);
    for (const node of [grip, tabs, screen]) node.classList.toggle("hidden", !open);
    status.textContent = visible.error || "";
    status.classList.toggle("hidden", !visible.error);
    if (!open) return;
    setHeight(visible.height);
    renderTabs();
    const tab = visible.tabs.get(visible.active);
    empty.classList.toggle("hidden", Boolean(tab));
    if (tab && !tab.term) start(visible, tab);
    if (tab) { tab.mount.hidden = false; tab.fit.fit(); }
  }

  function setHeight(height) {
    visible.height = Math.max(145, Math.min(385, Math.round(height)));
    root.style.setProperty("--terminal-height", `${visible.height}px`);
    grip.setAttribute("aria-valuenow", String(visible.height));
  }

  function add(entry) {
    const id = entry.nextId++;
    entry.active = id;
    entry.tabs.set(id, { id });
  }

  const observer = new ResizeObserver(() => { if (visible?.open) visible.tabs.get(visible.active)?.fit?.fit(); });
  observer.observe(screen);
  themeQuery.addEventListener("change", () => {
    for (const entry of sessions.values()) for (const tab of entry.tabs.values()) if (tab.term) tab.term.options.theme = theme();
  });
  window.addEventListener("pagehide", () => connection?.controller.abort());

  let drag;
  grip.addEventListener("pointerdown", (event) => {
    drag = { y: event.clientY, height: visible.height };
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener("pointermove", (event) => {
    if (!drag) return;
    setHeight(drag.height + drag.y - event.clientY);
    onLayout();
  });
  grip.addEventListener("lostpointercapture", () => { drag = null; if (visible) save(visible); });
  grip.addEventListener("keydown", (event) => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    setHeight(visible.height + (event.key === "ArrowUp" ? 16 : -16));
    save(visible);
    onLayout();
  });

  const openExternal = (sessionId) => request({ action: "external", sessionId });
  root.addEventListener("click", async (event) => {
    const button = event.target.closest("button"), entry = visible;
    if (!button || !entry) return;
    const data = button.dataset;
    if ("terminalExternal" in data) {
      try { await openExternal(entry.id); entry.error = ""; }
      catch (error) { entry.error = error.message; }
      if (entry === visible) refresh();
      return;
    }
    if ("terminalToggle" in data) {
      entry.open = !entry.open;
      if (entry.open && entry.nextId === 1) add(entry);
    } else if ("terminalAdd" in data) add(entry);
    else if (data.terminalTab) entry.active = Number(data.terminalTab);
    else if (data.terminalClose) {
      const tab = entry.tabs.get(Number(data.terminalClose));
      entry.tabs.delete(tab.id);
      send(entry, tab, "close");
      tab.term?.dispose();
      tab.mount?.remove();
      if (entry.active === tab.id) entry.active = [...entry.tabs.keys()].at(-1);
    } else return;
    save(entry);
    refresh();
    onLayout();
    if (entry.open && !("terminalClose" in data)) entry.tabs.get(entry.active)?.term?.focus();
  });

  return {
    openExternal,
    show(session) {
      if (!session?.cwd) {
        if (visible) { visible = null; refresh(); }
        return;
      }
      if (visible?.id === session.sessionId && visible.cwd === session.cwd) return;
      const entry = sessions.get(session.sessionId) || load(session);
      entry.cwd = session.cwd;
      sessions.set(entry.id, entry);
      visible = entry;
      refresh();
    },
  };
};
