window.createClefTurnContent = (escapeHtml) => {
  const languages = new Map([
    ["typescript", "TypeScript", "ts"], ["javascript", "JavaScript", "js", "mjs", "cjs"],
    ["json", "JSON"], ["bash", "Bash"], ["python", "Python", "py"], ["go", "Go"],
    ["rust", "Rust", "rs"], ["swift", "Swift"], ["java", "Java"], ["kotlin", "Kotlin", "kt", "kts"],
    ["c", "C"], ["cpp", "C++", "c++"], ["css", "CSS"], ["html", "HTML", "markup"], ["xml", "XML"],
    ["yaml", "YAML", "yml"], ["toml", "TOML"], ["sql", "SQL"], ["diff", "Diff"], ["markdown", "Markdown", "md"],
  ].flatMap(([grammar, label, ...aliases]) => [grammar, ...aliases].map((tag) => [tag, { grammar, label }])));
  languages.set("sh", { grammar: "bash", label: "Shell" });
  languages.set("zsh", { grammar: "bash", label: "Zsh" });
  const keywordTokens = new Set(["keyword", "atrule", "tag", "selector", "important", "coord", "title", "bold", "italic"]);
  const typeTokens = new Set(["class-name", "builtin", "function", "property", "attr-name", "symbol", "variable", "constant", "namespace", "key", "table", "inserted-sign"]);
  const valueTokens = new Set(["string", "char", "attr-value", "number", "boolean", "regex", "url", "entity", "datetime", "deleted-sign"]);
  const icons = {
    down: '<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>',
    up: '<path d="m6.5 14.5 5.5-5.5 5.5 5.5"/>',
    right: '<path d="m9 6 6 6-6 6"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    list: '<path d="M10 6h10m-10 6h10m-10 6h10M4 6l1 1 2-2M4 12l1 1 2-2M4 18h3"/>',
  };
  const icon = (name, className = "") => `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
  const expandedBlocks = new Set(), copiedBlocks = new Map(), collapsedPlans = new Set();
  const visibleCodeLines = 10;
  const codeText = (source) => escapeHtml(source).replaceAll("\r", "&#13;");

  function renderTokens(tokens) {
    return tokens.map((token) => {
      if (typeof token === "string") return codeText(token);
      const { type, content } = token;
      const text = Array.isArray(content) ? renderTokens(content) : codeText(content);
      const color = keywordTokens.has(type) ? "keyword" : typeTokens.has(type) ? "type" : valueTokens.has(type) ? "value" : "";
      return color ? `<span class="syntax-${color}">${text}</span>` : text;
    }).join("");
  }

  const copyLabel = (copied) => `${icon(copied ? "check" : "copy")}<span aria-live="polite">${copied ? "已复制" : "复制"}</span>`;
  const foldLabel = (expanded, lines) => `${icon(expanded ? "up" : "down")}${expanded ? "收起代码" : `展开全部（${lines} 行）`}`;

  function renderCode(source, tag, key) {
    const language = languages.get(tag.toLowerCase());
    const label = escapeHtml(language?.label || tag || "纯文本");
    const prism = window.Prism;
    const grammar = language && prism?.languages[language.grammar];
    const code = grammar ? renderTokens(prism.tokenize(source, grammar)) : codeText(source);
    const lines = source.replace(/\r?\n$/, "").split("\n").length;
    const collapsible = lines > visibleCodeLines;
    const expanded = collapsible && expandedBlocks.has(key), copied = copiedBlocks.has(key);
    return `<section class="code-block${collapsible ? " is-collapsible" : ""}${expanded ? " is-expanded" : ""}" data-preserve="${escapeHtml(key)}" aria-label="${label} 代码">` +
      `<header class="code-head"><span class="code-language">${label}</span><button type="button" class="copy-btn copy-code${copied ? " success" : ""}" data-code-copy>${copyLabel(copied)}</button></header>` +
      `<pre class="code-lines" tabindex="0"><span class="code-gutter" aria-hidden="true">${"<i></i>".repeat(lines)}</span><code>${code}</code></pre>` +
      (collapsible ? `<button type="button" class="code-footer" data-code-fold="${lines}" aria-expanded="${expanded}">${foldLabel(expanded, lines)}</button>` : "") + `</section>`;
  }

  function renderFenced(text, key, renderProse) {
    const fences = /^ {0,3}(`{3,})[ \t]*([^\s`]*)(?:[ \t]+[^`\r\n]*)?\r?\n([\s\S]*?)^ {0,3}\1`*[ \t]*(?=\r?$)/gm;
    let html = "", offset = 0, index = 0;
    for (const match of text.matchAll(fences)) {
      html += renderProse(text.slice(offset, match.index)) + renderCode(match[3], match[2], `code-${key}:${index++}`);
      offset = match.index + match[0].length;
    }
    return html + renderProse(text.slice(offset));
  }

  function setCodeExpanded(block, expanded) {
    const fold = block.querySelector("[data-code-fold]");
    const key = block.dataset.preserve;
    if (expanded) expandedBlocks.add(key); else expandedBlocks.delete(key);
    block.classList.toggle("is-expanded", expanded);
    fold.setAttribute("aria-expanded", expanded);
    fold.innerHTML = foldLabel(expanded, fold.dataset.codeFold);
    if (!expanded) block.querySelector(".code-lines").scrollTop = 0;
  }

  function revealCodeHit(hit) {
    const block = hit.closest(".code-block.is-collapsible:not(.is-expanded)");
    if (block && hit.getBoundingClientRect().bottom > block.querySelector(".code-lines").getBoundingClientRect().bottom) {
      setCodeExpanded(block, true);
    }
  }

  async function copyCode(button) {
    if (!navigator.clipboard) return;
    const block = button.closest(".code-block"), key = block.dataset.preserve;
    try { await navigator.clipboard.writeText(block.querySelector("code").textContent); }
    catch { return; }
    const setCopied = (copied) => {
      for (const copy of document.querySelectorAll(`.code-block[data-preserve="${CSS.escape(key)}"] [data-code-copy]`)) {
        copy.classList.toggle("success", copied);
        copy.innerHTML = copyLabel(copied);
      }
    };
    clearTimeout(copiedBlocks.get(key));
    copiedBlocks.set(key, setTimeout(() => { copiedBlocks.delete(key); setCopied(false); }, 1200));
    setCopied(true);
  }

  function renderPlan(tasks, turnKey, running = false) {
    if (!tasks?.length) return "";
    const key = `plan-${turnKey}`;
    const completed = tasks.filter((task) => task.status === "completed").length;
    const status = completed === tasks.length ? "已完成" : running ? "运行中" : "已结束";
    const rows = tasks.map((task) => {
      const done = task.status === "completed", active = task.status === "in_progress";
      return `<li${active ? ' class="active"' : ""}><span class="plan-task-icon${done ? " done" : active ? " active" : ""}" aria-hidden="true">${done ? icon("check") : active ? '<i class="plan-task-dot"></i>' : ""}</span>` +
        `<span>${escapeHtml(task.text)}</span><small>${done ? "已完成" : active ? "进行中" : "待开始"}</small></li>`;
    }).join("");
    return `<details class="plan-card" data-preserve="${escapeHtml(key)}"${collapsedPlans.has(key) ? "" : " open"}>` +
      `<summary>${icon("right", "plan-disclosure")}${icon("list", "plan-icon")}<strong>${running ? "计划" : "待办清单"}</strong><span class="plan-state${!running && completed < tasks.length ? " ended" : ""}">${status}</span>` +
      `<span class="plan-count">${completed} / ${tasks.length} 项完成</span><span class="plan-progress" aria-hidden="true">${'<i class="complete"></i>'.repeat(completed)}${"<i></i>".repeat(tasks.length - completed)}</span></summary>` +
      `<ul class="plan-list">${rows}</ul></details>`;
  }

  function searchHits(root, query) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), groups = new Map();
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (parent?.closest("button, .hidden, script, style")) continue;
      // Search the source as a whole so syntax spans cannot split a match.
      const key = parent?.closest(".code-lines > code") || node;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(node);
    }
    const hits = [], pattern = new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"), "giu");
    for (const nodes of groups.values()) {
      const text = nodes.map((part) => part.nodeValue).join("");
      const ranges = [];
      for (const match of text.matchAll(pattern)) {
        const marks = [];
        ranges.push({ start: match.index, end: match.index + match[0].length, marks });
        hits.push(marks);
        if (hits.length === 1000) break;
      }
      if (!ranges.length) continue;
      let offset = 0, index = 0;
      for (const part of nodes) {
        const source = part.nodeValue, end = offset + source.length;
        if (index < ranges.length && ranges[index].start < end) {
          const fragment = document.createDocumentFragment();
          let cursor = 0;
          while (index < ranges.length && ranges[index].start < end) {
            const range = ranges[index];
            const start = Math.max(range.start - offset, 0), stop = Math.min(range.end - offset, source.length);
            if (start > cursor) fragment.appendChild(document.createTextNode(source.slice(cursor, start)));
            const mark = document.createElement("mark");
            mark.className = "session-search-hit";
            mark.textContent = source.slice(start, stop);
            fragment.appendChild(mark);
            range.marks.push(mark);
            cursor = stop;
            if (range.end > end) break;
            index++;
          }
          if (cursor < source.length) fragment.appendChild(document.createTextNode(source.slice(cursor)));
          part.replaceWith(fragment);
        }
        offset = end;
      }
      if (hits.length === 1000) break;
    }
    return hits;
  }

  document.addEventListener("click", (event) => {
    const copy = event.target.closest("[data-code-copy]"), fold = event.target.closest("[data-code-fold]");
    if (copy) void copyCode(copy);
    if (fold) setCodeExpanded(fold.closest(".code-block"), fold.getAttribute("aria-expanded") !== "true");
    const plan = event.target.closest(".plan-card > summary")?.parentElement;
    if (plan) {
      if (plan.open) collapsedPlans.add(plan.dataset.preserve); else collapsedPlans.delete(plan.dataset.preserve);
    }
  });
  document.addEventListener("toggle", (event) => {
    const plan = event.target;
    if (!plan.matches?.(".plan-card") || !plan.isConnected) return;
    if (plan.open) collapsedPlans.delete(plan.dataset.preserve); else collapsedPlans.add(plan.dataset.preserve);
  }, true);

  return { renderFenced, renderPlan, revealCodeHit, searchHits };
};
