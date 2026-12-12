(() => {
  const labels = { prompt: "用户消息", reply: "回复", tool: "工具输出" };

  window.createConversationSearch = ({ $, esc, apiPost, renderList, render, selectSession, revealTurn, providerMark, feedback, displaySessionTitle }) => {
    let query = "", hits = [], status = "", timer, location, generation = 0;
    let paintedTurn, paintedLocation;
    const input = $("input-search"), stream = $("detail-stream");

    async function request(current, revision) {
      try {
        const response = await apiPost("/api/session-search", { query: current });
        const data = await response.json();
        if (generation !== revision) return;
        if (!response.ok || !data.ok) throw new Error(data.error || "读取全文搜索结果失败");
        status = data.indexing ? "indexing" : "ready";
        hits = data.hits || [];
      } catch {
        if (generation !== revision) return;
        status = "error";
      }
      renderList();
      timer = setTimeout(() => void request(current, revision), status === "indexing" ? 220 : 2000);
    }

    const signature = hit => `${hit.sessionId}:${hit.turnId}`;
    function clearLocation() {
      if (!location) return;
      location = null;
      clearPaint();
    }

    function change(value) {
      const current = value.trim();
      if (current === query) return;
      const hadLocation = Boolean(location);
      clearLocation();
      clearTimeout(timer);
      const revision = ++generation;
      query = current;
      hits = [];
      status = query ? "indexing" : "";
      if (query) timer = setTimeout(() => void request(current, revision), 120);
      if (hadLocation) render();
      else renderList();
    }

    function list(sessions, hasTitleMatches) {
      if (!query) return null;
      if (status === "indexing") return hasTitleMatches ? null : { summary: "全文搜索", html: `<div class="conversation-search-status" role="status"><span class="search-index-spinner" aria-hidden="true"></span><strong>正在建立全文索引</strong><p>索引完成后会自动搜索「${esc(query)}」。</p></div>` };
      const allowed = new Map(sessions.map(session => [session.sessionId, session]));
      const groups = new Map();
      for (const hit of hits) {
        if (!allowed.has(hit.sessionId)) continue;
        if (!groups.has(hit.sessionId)) groups.set(hit.sessionId, []);
        groups.get(hit.sessionId).push(hit);
      }
      const count = [...groups.values()].reduce((total, records) => total + records.length, 0);
      const summary = `全文搜索 · ${groups.size} 个会话 · ${count} 个轮次`;
      const body = [...groups].map(([id, records]) => {
        const session = allowed.get(id);
        const html = records.map(hit => `<button type="button" class="conversation-hit" data-search-session="${esc(id)}" data-search-turn="${esc(hit.turnId)}" data-preserve="search:${esc(signature(hit))}"${location && signature(hit) === signature(location) ? ' aria-current="true"' : ""}>
          <span class="conversation-hit-meta"><span>第 ${hit.number} 轮 · ${labels[hit.source]}</span><time>${hit.at ? new Date(hit.at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : ""}</time></span>
          <span class="conversation-hit-snippet">${esc(hit.before)}<mark>${esc(hit.match)}</mark>${esc(hit.after)}</span>
        </button>`).join("");
        const title = esc(displaySessionTitle(session));
        return `<section class="conversation-hit-group" aria-label="${title}" data-preserve="search-group:${esc(id)}"><header><strong>${title}</strong><span><span class="conversation-hit-provider">${providerMark(session)}${esc(session.providerLabel || session.provider)}</span><span>${records.length} 个轮次</span></span></header>${html}</section>`;
      }).join("");
      if (body) return { summary, html: body, matched: groups };
      if (hasTitleMatches) return null;
      if (status === "error") return { summary: "全文搜索", html: '<div class="conversation-search-status" role="status"><strong>读取全文搜索结果失败</strong></div>' };
      return { summary, html: `<div class="conversation-search-status" role="status"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/></svg><strong>未找到匹配的会话内容</strong><p>没有找到「${esc(query)}」的相关轮次。试试其他关键词。</p><button type="button" class="copy-btn" data-clear-conversation-search>清除搜索</button></div>` };
    }

    async function locate(hit) {
      clearLocation();
      const target = location = { ...hit, query, scroll: true, turn: null };
      selectSession(hit.sessionId);
      const params = new URLSearchParams({ id: hit.sessionId, turnId: hit.turnId, fullTurn: "1" });
      try {
        const response = await fetch(`/api/session?${params}`, { cache: "no-store" });
        const data = await response.json();
        if (location !== target) return;
        if (!response.ok || !data.session?.focusedTurn) throw new Error("找不到匹配的轮次");
        target.turn = data.session.focusedTurn;
        revealTurn(target);
      } catch (error) {
        if (location !== target) return;
        clearLocation();
        feedback(error.message);
        renderList();
      }
    }

    function clearPaint() {
      if (!paintedTurn) return;
      paintedTurn.classList.remove("conversation-located-turn");
      paintedTurn.querySelector(".conversation-location")?.remove();
      for (const mark of paintedTurn.querySelectorAll("mark.conversation-search-mark")) {
        const parent = mark.parentNode;
        mark.replaceWith(document.createTextNode(mark.textContent));
        parent?.normalize();
      }
      paintedTurn = paintedLocation = null;
    }

    function paint(sessionId, mutated) {
      const target = location;
      if (!target?.turn || target.sessionId !== sessionId) { clearPaint(); return; }
      const id = CSS.escape(target.turnId), clientId = CSS.escape(target.turn.clientMessageId || "");
      const turn = stream.querySelector(`[data-block-key="turn:${id}"], [data-block-key="active:${id}"], [data-block-key="command:${clientId}"]`);
      if (!turn || (!mutated && paintedTurn === turn && paintedLocation === target)) return;
      clearPaint();
      paintedTurn = turn;
      paintedLocation = target;
      turn.classList.add("conversation-located-turn");
      const caption = document.createElement("div");
      caption.className = "conversation-location";
      caption.textContent = `↳ 第 ${target.number} 轮 · 已定位`;
      turn.prepend(caption);

      const queryPattern = new RegExp(target.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
      const walker = document.createTreeWalker(turn, NodeFilter.SHOW_TEXT), nodes = [];
      let node;
      while ((node = walker.nextNode())) {
        if (!node.parentElement.closest("button, .hidden, .conversation-location")) nodes.push(node);
      }
      for (const node of nodes) {
        const text = node.nodeValue, matches = [...text.matchAll(queryPattern)];
        if (!matches.length) continue;
        const parts = document.createDocumentFragment();
        let start = 0;
        for (const match of matches) {
          parts.append(text.slice(start, match.index));
          const mark = document.createElement("mark");
          mark.className = "conversation-search-mark";
          mark.textContent = match[0];
          parts.append(mark);
          start = match.index + match[0].length;
        }
        parts.append(text.slice(start));
        node.replaceWith(parts);
      }
      if (target.scroll) {
        target.scroll = false;
        requestAnimationFrame(() => { if (location === target) turn.scrollIntoView({ block: "start", behavior: "smooth" }); });
      }
    }

    $("list-items").addEventListener("click", event => {
      if (event.target.closest("[data-clear-conversation-search]")) {
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
        return;
      }
      const button = event.target.closest("[data-search-turn]");
      if (!button) return;
      const hit = hits.find(row => row.sessionId === button.dataset.searchSession && row.turnId === button.dataset.searchTurn);
      if (hit) void locate(hit);
    });

    return { change, list, paint, clearLocation,
      turn: id => location?.sessionId === id ? location.turn : null,
      source: key => location && signature(location) === key ? location.source : "",
    };
  };
})();
