(() => {
  const app = document.getElementById("app"), notice = document.getElementById("banner");
  const pages = new Map(), listeners = new Set(), streams = new Set();
  let me = null, connection = "reconnecting", current, closeSheet, bannerTimer, background;
  let attention, pair = {};
  const code = location.pathname === "/m/pair" && new URLSearchParams(location.search).get("c");
  let opening = true;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const pad = (n) => String(n).padStart(2, "0");
  function fmtDuration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return (s >= 3600 ? pad(Math.floor(s / 3600)) + ":" : "") + pad(Math.floor(s / 60) % 60) + ":" + pad(s % 60);
  }
  function fmtClock(ts) {
    const date = new Date(ts);
    return pad(date.getHours()) + ":" + pad(date.getMinutes());
  }

  function renderConnection() {
    const page = app.firstElementChild.dataset.page;
    app.querySelector(".connection-strip")?.remove();
    if (page !== "device" && !(page === "home" && connection !== "connected") &&
        !(page === "pair" && connection === "entry_changed")) return;
    const last = localStorage.getItem("clef.lastSync");
    const [tone, title, mark, note] = {
      connected: ["ok", "已连接", '<i class="state-dot"></i>'],
      reconnecting: ["info", "重连中", '<i class="spinner"></i>', "显示上次同步的任务，恢复连接后自动更新。"],
      offline: ["muted", "电脑休眠或离线", icon("wifi-off"), "唤醒电脑并恢复网络后，Clef 会自动重连。"],
      entry_changed: ["warn", "电脑地址已变化", icon("warning"), "用电脑上的新二维码重新配对。"],
    }[connection];
    const info = note ? (last ? "最近同步 " + last : "") : (me.entry.kind === "lan" ? "局域网连接" : "组网连接");
    app.querySelector("header")?.insertAdjacentHTML("afterend", `<div class="connection-strip tone-${tone}" role="status">
      <strong>${mark}${title}</strong><span>${esc(info)}</span>${note ? `<p>${note}</p>` : ""}</div>`);
  }

  function setConnection(state) {
    if (connection === state) return;
    connection = document.documentElement.dataset.connection = state;
    if (current) renderConnection();
    for (const listener of listeners) listener(state);
  }

  function showPair(reason) {
    opening = false;
    for (const close of streams) close();
    if (reason === "entry_changed") setConnection("entry_changed");
    me = attention = null;
    delete document.documentElement.dataset.readOnly;
    pair = { reason, code: reason === "scan" ? code : null };
    history.replaceState(null, "", "/m/#/pair");
    render();
  }

  async function api(path, { method = "GET", body } = {}) {
    const endpoint = path.replace(/^\//, "");
    const response = await fetch("/m/api/" + endpoint, {
      method,
      ...(body === undefined || body instanceof Blob ? { body } : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (response.status === 421) showPair("entry_changed");
    else if (response.status === 401) showPair(opening && code ? "scan" : data.code);
    if (!response.ok || data.ok === false) {
      throw Object.assign(new Error(data.error || data.message || data.code || response.statusText), {
        status: response.status, code: data.code, data,
      });
    }
    if (endpoint === "me") {
      me = data;
      document.documentElement.dataset.readOnly = String(me.device.readOnly);
      localStorage.setItem("clef.computer", me.computerName);
      localStorage.setItem("clef.lastSync", fmtClock(Date.now()));
    }
    if (endpoint === "me/disconnect") showPair("unpaired");
    return data;
  }

  // Count the same tasks as the home page, including multi-session runs.
  function checkAttention(snapshot) {
    const pending = ClefTasks.tasks(snapshot).filter(task => task.status === "attention");
    if (attention && pending.length > attention.size) {
      const item = pending.find(task => !attention.has(task.id));
      const target = item.kind === "询问" || item.kind === "批准"
        ? ClefTasks.sessionLink(item.primary.sessionId) : "#/task/" + encodeURIComponent(item.id);
      if (localStorage.getItem("clef.banner") !== "off") {
        const title = item.kind === "询问" ? "有一条新询问" : "有新事项需要你处理";
        banner({ tone: "warn", text: title + "\n" + (item.title || ""), action: () => go(target) });
      }
      if (localStorage.getItem("clef.vibrate") !== "off") navigator.vibrate?.(150);
    }
    attention = new Set(pending.map(task => task.id));
  }

  function stream(params, onEvent) {
    background?.();
    const url = "/m/api/stream?" + new URLSearchParams(params);
    let source, retry, offlineTimer;
    function close() {
      streams.delete(close);
      if (background === close) background = null;
      clearTimeout(retry);
      clearTimeout(offlineTimer);
      source?.close();
      window.removeEventListener("online", connect);
      window.removeEventListener("offline", offline);
    }
    function offline() {
      clearTimeout(retry);
      source?.close();
      setConnection("offline");
    }
    function connect(event) {
      clearTimeout(retry);
      if (!navigator.onLine) return offline();
      if (event?.type === "online") setConnection("reconnecting");
      source = new EventSource(url);
      source.onopen = () => {
        clearTimeout(offlineTimer);
        offlineTimer = null;
        setConnection("connected");
      };
      source.onerror = async () => {
        source.close();
        if (!navigator.onLine) return offline();
        if (!offlineTimer) {
          setConnection("reconnecting");
          offlineTimer = setTimeout(() => setConnection("offline"), 6000);
        }
        // EventSource hides the HTTP status. Recheck removal, entry and permission before reconnecting.
        const readOnly = me?.device.readOnly;
        await api("me").catch(() => {});
        if (!streams.has(close)) return;
        if (readOnly !== me.device.readOnly) {
          close();
          render();
          return;
        }
        retry = setTimeout(connect, 1500);
      };
      for (const type of ["reset", "list", "projection", "message"]) {
        source.addEventListener(type, (event) => {
          const data = JSON.parse(event.data);
          if (type === "list") {
            const time = fmtClock(Date.now());
            if (time !== localStorage.getItem("clef.lastSync")) localStorage.setItem("clef.lastSync", time);
            checkAttention(data.snapshot);
          }
          onEvent(type, data);
        });
      }
    }
    streams.add(close);
    window.addEventListener("offline", offline);
    window.addEventListener("online", connect);
    connect();
    return close;
  }

  function render() {
    closeSheet?.();
    notice.hidden = true;
    current?.unmount?.();
    const [path, query] = location.hash.slice(2).split("?");
    const [name, value] = path.split("/");
    const page = me ? name || "home" : "pair";
    const id = decodeURIComponent(value || "");
    const params = { ...Object.fromEntries(new URLSearchParams(query)), id };
    if (page === "session") params.sessionId = id;
    if (page === "task") params.runId = id;
    current = pages.get(page) || pages.get("home");
    const el = document.createElement("div");
    el.className = "page";
    el.dataset.page = page;
    app.replaceChildren(el);
    current.mount(el, page === "pair" ? pair : params);
    pair.code = null;
    renderConnection();
    if (page === "home") el.querySelector("main")?.before(notice);
    else document.body.append(notice);
    // Pages without a data stream still receive reminders and connection changes.
    if (me && !streams.size) background = stream({ source: "bridge" }, () => {});
  }

  function go(hash) {
    if (!me || hash === location.hash) return;
    if (location.hash === "#/pair") {
      history.replaceState(null, "", hash);
      render();
    } else {
      history.pushState({ mobile: true }, "", hash);
      render();
    }
  }

  function back() {
    if (history.state?.mobile) history.back();
    else go("#/");
  }

  async function start() {
    try {
      await api("me");
    } catch (error) {
      if (!opening) return;
      setConnection("offline");
      app.innerHTML = `<p class="boot-state" role="status">${icon("wifi-off")} 无法连接电脑，正在重连…</p>`;
      setTimeout(start, 2000);
      return;
    }
    opening = false;
    if (code) return showPair("scan");
    setConnection("connected");
    if (!location.hash || location.hash === "#/pair") history.replaceState(null, "", "/m/#/");
    render();
  }

  function sheet({ title, body, onClose }) {
    closeSheet?.();
    const dialog = document.createElement("dialog");
    dialog.className = "sheet";
    dialog.setAttribute("aria-labelledby", "sheet-title");
    dialog.innerHTML = `<div class="sheet-handle"><i></i></div>
      <header class="sheet-header"><h2 id="sheet-title">${esc(title)}</h2>
        <button type="button" class="icon-button" aria-label="关闭">${icon("close")}</button>
      </header><div class="sheet-body"></div>`;
    const content = dialog.querySelector(".sheet-body");
    if (typeof body === "string") content.innerHTML = body;
    else content.append(body);
    function close() {
      if (!dialog.open) return;
      closeSheet = null;
      dialog.close();
      dialog.remove();
      onClose?.();
    }
    closeSheet = close;
    dialog.querySelector(".sheet-header button").onclick = close;
    dialog.oncancel = (event) => { event.preventDefault(); close(); };
    dialog.onclick = (event) => { if (event.target === dialog && event.clientY < dialog.getBoundingClientRect().top) close(); };
    const handle = dialog.querySelector(".sheet-handle");
    handle.onpointerdown = (event) => {
      handle.setPointerCapture(event.pointerId);
      const y = event.clientY;
      handle.onpointermove = (move) => { dialog.style.translate = `0 ${Math.max(0, move.clientY - y)}px`; };
      handle.onpointerup = handle.onpointercancel = (end) => {
        handle.onpointermove = null;
        dialog.style.translate = "";
        if (end.clientY - y > 50) close();
      };
    };
    document.body.append(dialog);
    dialog.showModal();
    return close;
  }

  function banner({ tone = "info", text, action }) {
    clearTimeout(bannerTimer);
    const [title, detail] = text.split("\n");
    notice.className = "banner tone-" + tone;
    notice.innerHTML = `<span class="tile">${icon(tone === "warn" ? "ringing" : "info")}</span>
      <div><strong>${esc(title)}</strong>${detail ? `<small>${esc(detail)}</small>` : ""}</div>
      ${action ? `<button type="button" class="button">${esc(action.label || "查看")}</button>` : ""}`;
    if (action) notice.querySelector("button").onclick = () => {
      notice.hidden = true;
      if (typeof action === "function") action();
      else action.onClick();
    };
    notice.hidden = false;
    bannerTimer = setTimeout(() => { notice.hidden = true; }, 5000);
  }

  // Inline paths from the mobile design boards.
  const icons = {
    'activity': '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M6 12h3l2-4 2 8 2-4h3"/>',
    'archive': '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11h14V8m-9 4h4"/>',
    'back': '<path d="m14.5 5-7 7 7 7"/>',
    'bell': '<path d="M18 8a6 6 0 0 0-12 0c0 5-2 6-2 8h16c0-2-2-3-2-8m-10 11a2 2 0 0 0 4 0"/>',
    'camera': '<path d="M8 6l1.5-2h5L16 6h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="3.5"/>',
    'check': '<path d="m5 12 4.5 4.5L19 7"/>',
    'chevron': '<path d="m9 6 6 6-6 6"/>',
    'clock': '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    'close': '<path d="m6 6 12 12M18 6 6 18"/>',
    'down': '<path d="m6 9 6 6 6-6"/>',
    'edit': '<path d="m14.5 5.5 4 4M5 15l10.5-10.5a2.8 2.8 0 0 1 4 4L9 19H5z"/>',
    'file': '<path d="M6 3h8l4 4v14H6zM14 3v5h4m-9 5h6m-6 4h6"/>',
    'filter': '<path d="M3 6h18M3 12h18M3 18h18"/><circle cx="9" cy="6" r="2" fill="var(--surface)"/><circle cx="15" cy="12" r="2" fill="var(--surface)"/><circle cx="8" cy="18" r="2" fill="var(--surface)"/>',
    'folder': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10H3Z"/>',
    'gear': '<path d="m9 4 .8-1.5h4.4L15 4l2.1 1.2 1.7-.1 2.2 3.8-.9 1.5v3.1l.9 1.5-2.2 3.8-1.7-.1L15 20l-.8 1.5H9.8L9 20l-2.1-1.3-1.7.1L3 15l.9-1.5v-3.1L3 8.9l2.2-3.8 1.7.1L9 4Z"/><circle cx="12" cy="12" r="3.4"/>',
    'image': '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m3 17 5-5 4 4 3-3 6 5"/>',
    'monitor': '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M12 17v4m-4 0h8"/>',
    'more': '<circle cx="5" cy="12" r="1.1" fill="currentColor"/><circle cx="12" cy="12" r="1.1" fill="currentColor"/><circle cx="19" cy="12" r="1.1" fill="currentColor"/>',
    'photo': '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="m4 16 4-4 3 3 4-5 5 6"/><circle cx="8" cy="8" r="1"/>',
    'plus': '<path d="M12 5v14M5 12h14"/>',
    'question': '<path d="M4 5h16v12H9l-5 4z"/><path d="M9.5 9.5a2.5 2.5 0 0 1 5 0c0 1.5-2.5 1.5-2.5 3m0 2h.01"/>',
    'refresh': '<path d="M20 10a8 8 0 0 0-13-4L4 9m0-5v5h5m-5 5a8 8 0 0 0 13 4l3-3m0 5v-5h-5"/>',
    'search': '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    'send': '<path d="M12 20V4m-7 7 7-7 7 7"/>',
    'shield': '<path d="M12 2.8 20 6v5.5c0 4.9-3.4 8.1-8 9.8-4.6-1.7-8-4.9-8-9.8V6l8-3.2Z"/><path d="m8.6 12 2.2 2.2 4.6-4.6"/>',
    'stop': '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
    'terminal': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 8 4 4-4 4m6 0h4"/>',
    'up': '<path d="m6 15 6-6 6 6"/>',
    'wifi': '<path d="M2.8 8.6a14 14 0 0 1 18.4 0M6 12a9 9 0 0 1 12 0m-8.8 3.4a4.4 4.4 0 0 1 5.6 0M12 19h.01"/>',
    'bolt': '<path d="m13 2-8 12h6l-1 8 9-12h-6l1-8Z"/>',
    'branch': '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="6" r="2"/><path d="M6 7v10m12-9a7 7 0 0 1-7 7H6"/>',
    'chips': '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/><rect x="10" y="10" width="4" height="4" rx=".6"/>',
    'alert': '<path d="M10.3 4.5 2.7 18a1.7 1.7 0 0 0 1.5 2.5h15.6a1.7 1.7 0 0 0 1.5-2.5L13.7 4.5a1.9 1.9 0 0 0-3.4 0Z"/><path d="M12 9v4m0 3.5h.01"/>',
    'mic': '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0m-6.5 6.5v3m-3 0h6"/>',
    'layers': '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
    'ringing': '<path d="M18 9a6 6 0 0 0-12 0c0 6-2 6.5-2 8h16c0-1.5-2-2-2-8Zm-8 11a2 2 0 0 0 4 0M2.4 9.5a9.4 9.4 0 0 1 2.4-6.3m16.8 6.3a9.4 9.4 0 0 0-2.4-6.3"/>',
    'offline': '<path d="M3 8.5a14 14 0 0 1 3-1.8m4-.9a14.5 14.5 0 0 1 11 2.7M6 12a9 9 0 0 1 4-1.9m4.7.3A8.7 8.7 0 0 1 18 12m-9 3.5a4.4 4.4 0 0 1 4.5-1M12 19h.01M3 3l18 18"/>',
    'right': '<path d="m9 6 6 6-6 6"/>',
    'plan': '<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M10 8h5m-5 4h5m-5 4h3"/>',
    'spark': '<path d="M12 3c0 5-2 7-7 7 5 0 7 2 7 7 0-5 2-7 7-7-5 0-7-2-7-7ZM5 15v5m-2.5-2.5h5m12-2v4m-2-2h4"/>',
    'claude': '<path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M5.6 18.4 18.4 5.6"/>',
    'diff': '<path d="M6 3h8l4 4v14H6zM14 3v5h4m-9 5h6m-3-3v6m-3 2h6"/>',
    'checkCircle': '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/>',
    'info': '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
    'warning': '<path d="M10.3 4.5 2.7 18a1.7 1.7 0 0 0 1.5 2.5h15.6a1.7 1.7 0 0 0 1.5-2.5L13.7 4.5a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 3.4h.01"/>',
    'steer': '<path d="M12 20v-8m0 0 6-6m-6 6L6 6m12 0h-4m4 0v4"/>',
    'queue': '<path d="M8 6h12M8 12h12M8 18h7M4 6h.01M4 12h.01M4 18h.01" stroke-width="1.9"/>',
    'settings': '<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="var(--surface)"/><circle cx="15" cy="12" r="2" fill="var(--surface)"/><circle cx="10" cy="17" r="2" fill="var(--surface)"/>',
    'lock': '<rect x="5" y="10" width="14" height="10" rx="2.4"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v2"/>',
    'model': '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5m8 4.5v9"/>',
    'effort': '<path d="M5 19V14m5 5V10m5 9V7m5 12V4"/>',
    'fast': '<path d="m13 2-8 12h6l-1 8 9-12h-6l1-8Z"/>',
    'copy': '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    'link': '<path d="M10 13.9a4 4 0 0 0 5.7 0l4.5-4.5a4 4 0 0 0-5.7-5.7l-2.3 2.2m1.8 4.2a4 4 0 0 0-5.7 0l-4.5 4.5a4 4 0 0 0 5.7 5.7l2.3-2.2"/>',
    'reopen': '<path d="M4 10a8 8 0 1 1 1.4 7.3M4 5v5h5"/>',
    'rename': '<path d="m13.5 6.5 4 4M5 19l4.5-1 9-9a2.8 2.8 0 0 0-4-4l-9 9L5 19Z"/>',
    'pin': '<path d="m9 4 10 6-2 2-3-1-2 4-1 4-3-3-4-1 4-2 2-4-2-2 1-3Zm-1 12-3 5"/>',
    'wifiOff': '<path d="M3 9a14 14 0 0 1 18 0M6 12a9.5 9.5 0 0 1 12 0m-9 3a5 5 0 0 1 6 0m-3 3h.01M4 4l16 16"/>',
    'tail': '<path d="M12 4v11m-4-4 4 4 4-4M6 20h12"/>',
    'add-home': '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/>',
    'arrow-right': '<path d="m12 5 7 7-7 7M5 12h14"/>',
    'chevron-left': '<path d="m15 5-7 7 7 7"/>',
    'chevron-right': '<path d="m9 5 7 7-7 7"/>',
    'computer': '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M12 16.5v3m-4.5 0h9"/>',
    'disconnect': '<path d="M10 14l4-4M8 16l-1 1a3 3 0 0 1-4-4l3-3m10-2 1-1a3 3 0 0 1 4 4l-3 3M9 4v2M4 8h2m9 12v-2m5-2h-2"/>',
    'globe': '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
    'phone': '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    'scan': '<path d="M9 4H6a2 2 0 0 0-2 2v3m11-5h3a2 2 0 0 1 2 2v3m0 6v3a2 2 0 0 1-2 2h-3m-6 0H6a2 2 0 0 1-2-2v-3m2-3h12"/>',
    'share': '<path d="M8 8l4-4 4 4m-4-4v11m-4-4H5a1.6 1.6 0 0 0-1.5 1.6v6.8A1.6 1.6 0 0 0 5 21h14a1.6 1.6 0 0 0 1.5-1.6v-6.8A1.6 1.6 0 0 0 19 11h-3"/>',
    'vibrate': '<rect x="8" y="3" width="8" height="18" rx="2"/><path d="m4 8-1 2 1 2-1 2 1 2m16-8 1 2-1 2 1 2-1 2"/>',
    'wifi-off': '<path d="m3 3 18 18M2.8 8.6A14 14 0 0 1 6 6.5m4-1a14 14 0 0 1 11.2 3.1M6 12a9 9 0 0 1 4.4-2m5 .6a9 9 0 0 1 2.6 1.4m-8.8 3.4a4.4 4.4 0 0 1 4.4-.8M12 19h.01"/>',
  };
  const providers = {
    codex: '<svg class="cli-icon official-cli-icon" aria-hidden="true" height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><path d="M19.503 0H4.496A4.496 4.496 0 000 4.496v15.007A4.496 4.496 0 004.496 24h15.007A4.496 4.496 0 0024 19.503V4.496A4.496 4.496 0 0019.503 0z" fill="#fff"></path><path d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z" fill="url(#lobe-icons-codex-_R_0_)"></path><defs><linearGradient gradientUnits="userSpaceOnUse" id="lobe-icons-codex-_R_0_" x1="12" x2="12" y1="3" y2="21"><stop stop-color="#B1A7FF"></stop><stop offset=".5" stop-color="#7A9DFF"></stop><stop offset="1" stop-color="#3941FF"></stop></linearGradient></defs></svg>',
    claude: '<svg class="cli-icon official-cli-icon" aria-hidden="true" height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" fill="#D97757" fill-rule="nonzero"></path></svg>',
    antigravity: '<svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 24 24"><path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z" fill="#3186ff"/></svg>',
    opencode: '<svg class="cli-icon official-cli-icon" aria-hidden="true" fill="currentColor" fill-rule="evenodd" height="1em" style="flex:none;line-height:1" viewBox="0 0 24 24" width="1em" xmlns="http://www.w3.org/2000/svg"><path d="M16 6H8v12h8V6zm4 16H4V2h16v20z"></path></svg>',
  };

  function icon(name) {
    return `<svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
  }

  window.ClefMobile = {
    api, stream, go, back, sheet, banner, icon, esc, fmtDuration, fmtClock,
    get connection() { return connection; },
    get me() { return me; },
    onConnection(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    registerPage(name, page) { pages.set(name, page); },
    providerLabel(id) {
      return ({ codex: "Codex", claude: "Claude Code", antigravity: "Antigravity", opencode: "OpenCode", pi: "pi", dsh: "dsh" })[id] || id;
    },
    providerIcon(id) { return providers[id] || icon("terminal"); },
  };
  window.addEventListener("hashchange", () => { if (!opening) render(); });
  document.addEventListener("DOMContentLoaded", start);
})();
