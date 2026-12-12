(function () {
  const $ = id => document.getElementById(id);
  const inputs = ["composer-input", "new-prompt"];
  const keys = [
    ["全局", [
      { label: "打开命令面板", badge: "⌘K", key: "k", action: "palette" },
      { label: "打开快捷键一览", badge: "⌘/", key: "/", action: "shortcuts" },
      { label: "新建会话", badge: "⌘N", key: "n", action: "newSession" },
      { label: "切换侧边栏", badge: "⌘B", key: "b", alias: "\\", action: "toggleSidebar" },
    ]],
    ["会话", [
      { label: "搜索当前会话", badge: "⌘F", key: "f", action: "searchSession" },
      { label: "发送消息", badge: "↵" },
      { label: "输入框换行", badge: "⇧↵" },
      { label: "关闭弹层", badge: "Esc" },
    ]],
  ];
  const globalKeys = keys.flatMap(([, shortcuts]) => shortcuts.filter(item => item.action));
  const newSessionKey = globalKeys.find(item => item.action === "newSession");
  const commandNames = [
    ["model", "切换模型"], ["effort", "调整思考强度"], ["permission", "切换权限模式"],
    ["clear", "在当前项目中新建会话"], ["fork", "从最近已完成的轮次分叉"],
    ["undo", "撤销最近一轮改动"], ["compact", "压缩上下文"],
  ];
  const effortLabels = { minimal: "最低", low: "低", medium: "中等", high: "高", xhigh: "极高", max: "最高" };
  const mentionKeys = [["↑↓", "选择"], ["↵ / Tab", "插入"], ["Esc", "关闭"]];
  const commandKeys = [["↑↓", "选择"], ["↵", "打开或执行"], ["Esc", "关闭"]];
  const parameterKeys = [["↑↓", "选择"], ["↵", "确定"], ["Esc", "返回"]];
  const paletteKeys = [["↑↓", "切换"], ["↵", "打开或执行"], ["Esc", "关闭"]];
  const nativeContext = {
    title: "查看上下文用量",
    current: "/context",
    choices: [{ label: "概览", value: "/context", detail: "/context" }, { label: "展开明细", value: "/context all", detail: "/context all" }],
  };
  const mentionPattern = /(?:^|[\s([{（【「『，。！？、；：,])(@[^\s@()[\]{}，。！？、；：,]*)$/u;
  const mentionTail = /^[^\s@()[\]{}，。！？、；：,]*/u;
  const slashPattern = /^\s*\/(\S*)$/u;
  const icons = {
    file: '<path d="M6 3h8l4 4v14H6zM14 3v5h4"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10H3Z"/>',
    session: '<path d="M4 4h16v12H9l-5 4z"/>',
    command: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 8 3 3-3 3m6 0h4"/>',
    settings: '<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="17" r="2"/>',
  };
  const icon = name => `<svg class="composer-menu-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${icons[name]}</svg>`;

  function matchedCharacters(value, query) {
    if (!query) return [];
    const search = value.toLowerCase(), found = [];
    let start = 0;
    for (const char of query) {
      const index = search.indexOf(char, start);
      if (index < 0) return null;
      found.push(index);
      start = index + char.length;
    }
    return found;
  }

  window.installComposerMenus = function (api) {
    const { esc, context } = api;
    const mentions = $("delegation-mention-menu"), commands = $("composer-commands");
    const commandList = $("composer-command-list"), commandOptions = $("composer-command-options");
    const palette = $("command-palette"), search = $("command-palette-input"), results = $("command-palette-results");
    const shortcuts = $("keyboard-shortcuts");
    const shortcutActions = { ...api.shortcuts, palette: openPalette, shortcuts: openShortcuts };
    let completion, dismissed, paletteState, returnFocus;

    function markup(element, html) {
      if (element.dataset.markup !== html) {
        element.dataset.markup = html;
        element.innerHTML = html;
      }
    }

    function highlight(value, query) {
      const positions = matchedCharacters(value, query);
      if (!positions?.length) return esc(value);
      const selected = new Set(positions);
      return value.split("").map((char, index) => selected.has(index) ? `<b>${esc(char)}</b>` : esc(char)).join("");
    }

    function footer(items) {
      return items.map(([badge, label]) => `<span><kbd>${badge}</kbd> ${label}</span>`).join("");
    }

    function group(title, html, note = "") {
      return html ? `<div class="composer-menu-group" role="group" aria-label="${esc(title)}"><div class="composer-menu-title">${esc(title)}${note ? `<span>${note}</span>` : ""}</div>${html}</div>` : "";
    }

    function row(id, index, body, { active, title = "", disabled = "", attributes = "" }) {
      return `<button type="button" class="composer-menu-row" id="${id}-${index}" data-menu-index="${index}" role="option" tabindex="-1" aria-selected="${active === index}"${disabled ? ' aria-disabled="true"' : ""}${title || disabled ? ` title="${esc(disabled || title)}"` : ""}${attributes}>${body}</button>`;
    }

    function parameterRows(parameters, id, index) {
      return parameters.choices.map(({ label, value, detail }, n) => row(id, n, `<span class="composer-menu-copy"><strong>${esc(label)}</strong>${detail ? `<small>${esc(detail)}</small>` : ""}</span><span class="composer-menu-end">${value === parameters.current ? '<span class="composer-menu-check">✓</span>' : ""}</span>`, { active: index })).join("");
    }

    function parameterHeader(action) {
      return `<div class="composer-submenu-head"><button type="button" data-menu-back aria-label="返回命令列表">‹</button><strong>${action.parameters.title}</strong><code>/${esc(action.name)}</code></div>`;
    }

    function actions(ctx) {
      if (!ctx) return [];
      const { session, busy } = ctx;
      const caps = session?.capabilities || {};
      const turns = (session?.turns || []).filter(turn => !turn.hidden && !turn.queued && !turn.supersededBy && turn.status !== "removed");
      const latest = turns.at(-1), finished = turns.findLast(turn => turn.status === "completed");
      const undoReason = busy ? "请先停止当前轮次"
        : !latest ? "当前会话还没有可撤销的轮次"
        : latest.changesRestored ? "最近一轮改动已撤销"
        : latest.changes?.disabled ? latest.changes.message || "改动追踪不可用"
        : !latest.changes?.fileCount ? "最近一轮没有可撤销的文件改动"
        : !latest.changes.restorable ? "最近一轮的检查点不可恢复" : "";
      const clef = commandNames.flatMap(([name, label]) => {
        if (["model", "effort", "permission"].includes(name)) {
          const parameters = api.parameters(ctx, name);
          if (!parameters) return [];
          return [{ name, label, parameters, run: value => api.apply(ctx, name, value) }];
        }
        if (name === "clear" && session) return [{ name, label, disabled: ctx.clearAvailable ? "" : "当前执行端未启用", run: () => api.clear(session) }];
        if (name === "fork" && caps.fork) return [{ name, label, disabled: finished ? "" : "当前会话还没有已完成的轮次", run: () => api.turnAction(name, session) }];
        if (name === "undo") return [{ name, label, disabled: undoReason, run: () => api.turnAction(name, session, latest.turnId) }];
        if (name === "compact" && caps.compact) return [{ name, label, disabled: busy ? "请先停止当前轮次" : "", run: () => api.turnAction(name, session) }];
        return [];
      });
      const names = new Set(commandNames.map(([name]) => name));
      const native = (caps.nativeCommands || []).filter(command => command.name && !names.has(command.name)).map(command => {
        const special = session.provider === "claude";
        const label = special && command.name === "init" ? "为项目生成 CLAUDE.md"
          : special && command.name === "context" ? nativeContext.title : command.description || "";
        return { name: command.name, label, group: `${ctx.providerLabel} · 原生命令`,
          parameters: special && command.name === "context" ? nativeContext : undefined,
          hint: command.argumentHint || command.input?.hint || "",
          run: value => api.sendNative(session, value || `/${command.name}`) };
      });
      return clef.concat(native);
    }

    function selectRow(input, list, index, count, id) {
      input.setAttribute("aria-controls", list.id);
      if (count) {
        input.setAttribute("aria-activedescendant", `${id}-${index}`);
        list.querySelector(`#${id}-${index}`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
      } else input.removeAttribute("aria-activedescendant");
    }

    function place(popup, input) {
      const rect = input.closest(".composer-card,.new-chat-composer").getBoundingClientRect();
      const above = rect.top - 16, below = window.innerHeight - rect.bottom - 16;
      const upward = above >= Math.min(340, below);
      popup.style.setProperty("--composer-popup-height", `${Math.max(100, upward ? above : below)}px`);
      const { width, height } = popup.getBoundingClientRect();
      popup.style.left = `${Math.max(12, Math.min(rect.left + 14, window.innerWidth - width - 12))}px`;
      popup.style.top = `${Math.max(8, Math.min(upward ? rect.top - height - 8 : rect.bottom + 8, window.innerHeight - height - 8))}px`;
    }

    function hideCompletion() {
      if (!completion) return;
      completion.input.removeAttribute("aria-controls");
      completion.input.removeAttribute("aria-activedescendant");
      mentions.classList.add("hidden");
      commands.classList.add("hidden");
      completion = null;
    }

    function renderMention(menu) {
      const { input, query, index } = menu;
      const endpoints = menu.leading ? api.targets().filter(target => [target.token, target.name, target.provider === "antigravity" && !target.customProviderId ? "agy" : ""].some(value => matchedCharacters(value, query))) : [];
      menu.rows = [...endpoints, ...menu.files];
      menu.index = Math.min(index, Math.max(0, menu.rows.length - 1));
      const end = i => `<span class="composer-menu-end">${i === menu.index ? "<kbd>↵</kbd>" : ""}</span>`;
      const targets = endpoints.map((target, i) => row("mention-option", i, `${api.mark(target)}<strong class="mention-provider">${esc(target.name)}</strong><span class="composer-menu-note">@${esc(target.token)}</span>${end(i)}`, { active: menu.index })).join("");
      const files = menu.files.map((file, n) => {
        const i = endpoints.length + n;
        const slash = file.kind === "folder" ? "/" : "";
        return row("mention-option", i, `${icon(file.kind)}<strong>${highlight(file.name, query)}${slash}</strong><span class="composer-menu-path">${highlight(file.path, query)}${slash}</span>${end(i)}`, { active: menu.index, title: file.path + slash });
      }).join("");
      const body = group("执行端", targets) + group("项目文件与文件夹", files, "Clef");
      const empty = !body && !menu.loading ? '<p class="mention-empty">没有匹配的执行端、文件或文件夹</p>' : "";
      markup(mentions, `${body}${empty}<div class="composer-menu-footer">${footer(menu.rows.length ? mentionKeys : mentionKeys.slice(-1))}</div>`);
      mentions.classList.remove("hidden");
      place(mentions, input);
      selectRow(input, mentions, menu.index, menu.rows.length, "mention-option");
    }

    function renderCommands(menu) {
      const { input, child } = menu;
      menu.rows = actions(menu.ctx).filter(action => action.name.toLowerCase().startsWith(menu.query));
      if (child && !menu.rows.some(action => action.name === child.action.name)) menu.rows.push(child.action);
      if (!menu.rows.length) { hideCompletion(); return; }
      menu.index = Math.min(menu.index, menu.rows.length - 1);
      const groups = new Map();
      menu.rows.forEach((action, i) => {
        const title = action.group || "Clef 命令";
        const body = `<code>/${esc(action.name)}</code><span class="composer-menu-copy">${esc(action.label)}${action.disabled ? `<small>${esc(action.disabled)}</small>` : ""}</span><span class="composer-menu-end">${action.parameters ? "›" : ""}</span>`;
        const html = row("command-option", i, body, { active: menu.index, title: action.hint, disabled: action.disabled, attributes: ` data-command-completion="${esc(action.name)}"` });
        groups.set(title, (groups.get(title) || "") + html);
      });
      markup(commandList, [...groups].map(([title, html]) => group(title, html)).join("") + `<div class="composer-menu-footer">${footer(child ? parameterKeys : commandKeys)}</div>`);
      if (child) {
        commandOptions.setAttribute("aria-label", child.action.parameters.title);
        markup(commandOptions, parameterHeader(child.action) + parameterRows(child.action.parameters, "parameter-option", child.index));
      }
      commands.classList.toggle("has-parameters", Boolean(child));
      commandOptions.classList.toggle("hidden", !child);
      commands.classList.remove("hidden");
      place(commands, input);
      if (child) selectRow(input, commandOptions, child.index, child.action.parameters.choices.length, "parameter-option");
      else selectRow(input, commandList, menu.index, menu.rows.length, "command-option");
    }

    async function requestFiles(menu) {
      try {
        const params = new URLSearchParams(menu.ctx.project);
        params.set("q", menu.query);
        const response = await fetch(`/api/project-files?${params}`);
        if (response.ok) menu.files = (await response.json()).files;
      } catch {
        // The execution-endpoint choices remain usable while the directory is unavailable.
      }
      menu.loading = false;
      if (completion === menu) renderMention(menu);
    }

    function update(input, edited = false) {
      const ctx = context(input.id);
      if (!ctx) { hideCompletion(); return; }
      if (edited) dismissed = null;
      const { value, selectionStart: caret, selectionEnd } = input;
      if (dismissed?.input === input && dismissed.value === value && dismissed.caret === caret && dismissed.key === ctx.key) return;
      if (completion?.input === input && completion.child?.value === value && completion.ctx.key === ctx.key) {
        completion.ctx = ctx;
        renderCommands(completion);
        return;
      }
      const slash = slashPattern.exec(value);
      const mention = caret === selectionEnd && mentionPattern.exec(value.slice(0, caret));
      const kind = slash ? "slash" : mention ? "mention" : "";
      if (!kind) { hideCompletion(); return; }
      const start = mention ? caret - mention[1].length : 0;
      const leading = Boolean(mention && !value.slice(0, start).trim());
      const query = (slash ? slash[1] : mention[1].slice(1)).toLowerCase();
      const end = mention ? caret + mentionTail.exec(value.slice(caret))[0].length : value.length;
      const projectKey = ctx.project ? new URLSearchParams(ctx.project).toString() : "";
      const same = completion?.input === input && completion.kind === kind && completion.ctx.key === ctx.key
        && completion.query === query && completion.start === start && completion.leading === leading && completion.projectKey === projectKey && !completion.child;
      if (!same) {
        hideCompletion();
        completion = { input, ctx, kind, query, start, end, leading, projectKey, index: 0, rows: [], files: [], loading: Boolean(mention && ctx.project) };
        if (completion.loading) void requestFiles(completion);
      } else Object.assign(completion, { ctx, end });
      if (slash) renderCommands(completion);
      else renderMention(completion);
    }

    function editInput(input, value) {
      input.value = value;
      input.setSelectionRange(value.length, value.length);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus({ preventScroll: true });
    }

    function chooseCompletion(index, parameter = false) {
      const menu = completion;
      if (menu.kind === "mention") {
        const target = menu.rows[index];
        if (!target) return;
        api.addReference(menu.input.id, target);
        hideCompletion();
        menu.input.setRangeText("", menu.start, menu.end, "start");
        menu.input.dispatchEvent(new Event("input", { bubbles: true }));
        menu.input.focus({ preventScroll: true });
        return;
      }
      const action = parameter ? menu.child.action : menu.rows[index];
      if (!action || action.disabled) return;
      if (action.parameters && !parameter) {
        const selected = action.parameters.choices.findIndex(choice => choice.value === action.parameters.current);
        menu.index = index;
        menu.child = { action, index: Math.max(0, selected), previous: menu.input.value, value: `/${action.name} ` };
        editInput(menu.input, menu.child.value);
        return;
      }
      const value = parameter ? action.parameters.choices[index].value : undefined;
      hideCompletion();
      editInput(menu.input, "");
      perform(action, value);
    }

    function perform(action, value) {
      void Promise.resolve().then(() => action.run(value)).catch(error => api.feedback(error.message));
    }

    function backToCommands() {
      const { input, child } = completion;
      completion.child = null;
      editInput(input, child.previous);
    }

    function submit(inputId) {
      const input = $(inputId), match = slashPattern.exec(input.value.trim()), ctx = context(inputId);
      if (!match || !actions(ctx).some(action => action.name === match[1].toLowerCase())) return false;
      update(input, true);
      const index = completion?.rows.findIndex(action => action.name === match[1].toLowerCase()) ?? -1;
      if (index < 0) return false;
      chooseCompletion(index);
      return true;
    }

    function referenceTags(draft) {
      const route = draft?.route, references = draft?.references || [];
      const tag = (label, graphic, index, path = "", isRoute = false) =>
        `<span class="composer-reference${isRoute ? " is-route" : ""}"${path ? ` title="${esc(path)}"` : ""}>${graphic}<span class="composer-reference-label">${esc(label)}</span><button type="button" data-remove-reference="${index}" aria-label="移除 ${esc(label)}">×</button></span>`;
      return (route ? tag(`@${route.name}`, api.mark(route), -1, "", true) : "") + references.map((ref, i) => {
        const suffix = ref.kind === "folder" ? "/" : "";
        return tag(ref.name + suffix, icon(ref.kind), i, ref.path + suffix);
      }).join("");
    }

    function annotate(prompt, draft) {
      return [prompt, ...(draft?.references || []).map(ref => `引用文件：${ref.absolutePath}`)].filter(Boolean).join("\n");
    }

    function renderPalette() {
      const { child } = paletteState;
      if (child) {
        markup(results, parameterHeader(child) + parameterRows(child.parameters, "palette-parameter", paletteState.index));
        markup($("command-palette-footer"), footer(parameterKeys));
        selectRow(search, results, paletteState.index, child.parameters.choices.length, "palette-parameter");
        return;
      }
      const query = search.value.trim().toLowerCase();
      const contains = value => String(value || "").toLowerCase().includes(query);
      const sessions = paletteState.sessions.filter(session => [session.title, session.project, session.sessionId].some(contains))
        .sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0)).slice(0, query ? 12 : 2).map(session => ({
          label: session.title, note: [session.project, session.providerLabel].filter(Boolean).join(" · "),
          icon: "session", run: () => api.selectSession(session.sessionId),
        }));
      const commandRows = [
        { label: newSessionKey.label, badge: newSessionKey.badge, run: api.shortcuts.newSession },
        ...actions(context()).map(action => ({ ...action, label: action.name === "compact" ? "压缩当前会话上下文" : action.label || `/${action.name}`, note: `/${action.name}` })),
        ...api.extraCommands(),
      ].filter(action => query ? contains(action.label) || contains(action.note) : action.badge || action.name === "compact")
        .map(action => ({ ...action, icon: "command" }));
      const availableSettings = api.settings();
      const settings = (query ? availableSettings.filter(item => contains(item.label) || contains(item.note))
        : [availableSettings.find(item => item.label === "默认编辑器") || availableSettings[0]])
        .filter(Boolean).map(item => ({ ...item, icon: "settings" }));
      paletteState.rows = [...sessions, ...commandRows, ...settings];
      paletteState.index = Math.min(paletteState.index, Math.max(0, paletteState.rows.length - 1));
      let index = 0;
      const renderRows = items => items.map(item => {
        const i = index++;
        const end = item.parameters ? "›" : i === paletteState.index ? "<kbd>↵</kbd>" : "";
        return row("palette-option", i, `${icon(item.icon)}<span class="composer-menu-copy">${esc(item.label)}${item.disabled ? `<small>${esc(item.disabled)}</small>` : ""}</span><span class="composer-menu-note">${item.badge ? `<kbd>${item.badge}</kbd>` : esc(item.note)}</span><span class="composer-menu-end">${end}</span>`, { active: paletteState.index, disabled: item.disabled });
      }).join("");
      const body = group(query ? "会话" : "最近会话", renderRows(sessions)) + group("命令", renderRows(commandRows)) + group("设置", renderRows(settings));
      markup(results, body || '<p class="mention-empty">没有匹配的结果</p>');
      markup($("command-palette-footer"), footer(paletteKeys));
      selectRow(search, results, paletteState.index, paletteState.rows.length, "palette-option");
    }

    function showDialog(dialog) {
      if (dialog.open) { closeDialog(dialog); return false; }
      if (palette.open || shortcuts.open) closeDialog(palette.open ? palette : shortcuts);
      hideCompletion();
      returnFocus = document.activeElement;
      dialog.showModal();
      return true;
    }

    function closeDialog(dialog) {
      dialog.close();
      if (dialog === palette) paletteState = null;
      returnFocus?.focus({ preventScroll: true });
      returnFocus = null;
    }

    function openPalette() {
      if (!showDialog(palette)) return;
      const current = { sessions: api.recentSessions(), index: 0, rows: [], child: null };
      paletteState = current;
      search.value = "";
      search.focus();
      renderPalette();
      void api.loadSessions().then(sessions => {
        if (paletteState === current) { current.sessions = sessions; renderPalette(); }
      }).catch(() => {});
    }

    function openShortcuts() {
      $("keyboard-shortcuts-list").innerHTML = keys.map(([label, items]) => `<div><h4>${label}</h4><dl>${items.map(item => `<div><dt>${item.label}</dt><dd><kbd>${item.badge}</kbd></dd></div>`).join("")}</dl></div>`).join("");
      if (showDialog(shortcuts)) shortcuts.querySelector("[data-close-shortcuts]").focus();
    }

    function choosePalette(index) {
      const action = paletteState.child || paletteState.rows[index];
      if (!action || action.disabled) return;
      if (action.parameters && !paletteState.child) {
        paletteState.child = action;
        paletteState.parentIndex = index;
        paletteState.index = Math.max(0, action.parameters.choices.findIndex(choice => choice.value === action.parameters.current));
        renderPalette();
        return;
      }
      const value = paletteState.child ? action.parameters.choices[index].value : undefined;
      closeDialog(palette);
      perform(action, value);
    }

    function backToPalette() {
      paletteState.child = null;
      paletteState.index = paletteState.parentIndex;
      search.focus();
      renderPalette();
    }

    function shortcut(key, target) {
      const entry = globalKeys.find(item => item.key === key || item.alias === key);
      if (!entry) return false;
      if (entry.action === "toggleSidebar" && target?.closest?.("input,textarea,[contenteditable]")) return false;
      return shortcutActions[entry.action]() !== false;
    }

    function intercept(event) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }

    document.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229) return;
      const { key, metaKey, ctrlKey, altKey, shiftKey } = event;
      if ((metaKey || ctrlKey) && !altKey && !shiftKey && shortcut(key.toLowerCase(), event.target)) { intercept(event); return; }
      if (metaKey || ctrlKey || altKey || shiftKey) return;
      if (shortcuts.open) {
        if (key === "Escape") { intercept(event); closeDialog(shortcuts); }
        return;
      }
      const arrow = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
      if (palette.open) {
        if (key === "Escape") { intercept(event); if (paletteState.child) backToPalette(); else closeDialog(palette); }
        else if (key === "Enter") { intercept(event); choosePalette(paletteState.index); }
        else if (arrow) {
          intercept(event);
          const count = paletteState.child?.parameters.choices.length ?? paletteState.rows.length;
          if (count) paletteState.index = (paletteState.index + arrow + count) % count;
          renderPalette();
        }
        return;
      }
      if (completion?.input !== event.target) return;
      if (key === "Escape") {
        intercept(event);
        if (completion.child) backToCommands();
        else {
          const { input, ctx } = completion;
          dismissed = { input, value: input.value, caret: input.selectionStart, key: ctx.key };
          hideCompletion();
        }
      } else if (key === "Enter" || key === "Tab" && completion.kind === "mention" && completion.rows.length) {
        intercept(event);
        chooseCompletion(completion.child?.index ?? completion.index, Boolean(completion.child));
      } else if (arrow) {
        intercept(event);
        const { child, rows } = completion, selection = child || completion;
        const count = child ? child.action.parameters.choices.length : rows.length;
        if (count) selection.index = (selection.index + arrow + count) % count;
        if (completion.kind === "mention") renderMention(completion); else renderCommands(completion);
      }
    }, true);

    for (const id of inputs) {
      const input = $(id);
      input.addEventListener("input", () => update(input, true));
      input.addEventListener("click", () => update(input));
      input.addEventListener("select", () => { if (completion?.input === input) update(input); });
    }
    for (const popup of [mentions, commands]) {
      popup.addEventListener("mousedown", event => { if (event.target.closest("button")) event.preventDefault(); });
      popup.addEventListener("click", event => {
        if (event.target.closest("[data-menu-back]")) { backToCommands(); return; }
        const option = event.target.closest("[data-menu-index]");
        if (option) chooseCompletion(Number(option.dataset.menuIndex), commandOptions.contains(option));
      });
    }
    search.addEventListener("input", () => { paletteState.child = null; paletteState.index = 0; renderPalette(); });
    results.addEventListener("mousedown", event => { if (event.target.closest("button")) event.preventDefault(); });
    results.addEventListener("click", event => {
      if (event.target.closest("[data-menu-back]")) { backToPalette(); return; }
      const option = event.target.closest("[data-menu-index]");
      if (option) choosePalette(Number(option.dataset.menuIndex));
    });
    for (const dialog of [palette, shortcuts]) {
      dialog.addEventListener("cancel", event => { event.preventDefault(); closeDialog(dialog); });
      dialog.addEventListener("click", event => {
        if (event.target.closest("[data-close-shortcuts]")) { closeDialog(dialog); return; }
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeDialog(dialog);
      });
    }
    document.addEventListener("click", event => {
      const remove = event.target.closest("[data-remove-reference]");
      if (remove) api.removeReference(remove.closest("#composer-references") ? "composer-input" : "new-prompt", Number(remove.dataset.removeReference));
      if (completion && event.target !== completion.input && !event.composedPath().some(node => node === mentions || node === commands)) hideCompletion();
    });
    window.addEventListener("resize", refresh);

    function refresh() {
      if (completion) update(completion.input);
      if (paletteState) renderPalette();
    }

    return { annotate, hideCompletion, referenceTags, refresh, shortcut, submit, effortLabel: value => effortLabels[value] || api.effortLabel(value) };
  };
})();
