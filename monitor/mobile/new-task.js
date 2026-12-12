(() => {
  const M = window.ClefMobile, T = ClefTasks, attachments = window.ClefAttachments;
  const { icon, providerIcon, esc, fmtClock } = M;
  const titles = { project: "选择项目", provider: "选择执行端", model: "选择模型", effort: "选择思考强度", permissionMode: "执行权限", attachment: "添加附件" };
  const descriptions = { ask: "编辑外部文件或使用互联网时始终询问", "auto-review": "仅对检测到的风险操作请求批准", "full-access": "可不受限地访问互联网和电脑上的文件" };
  // LAN HTTP has getRandomValues but no crypto.randomUUID.
  const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
  const lastKey = "clef.newSession.lastUsed";
  const disabled = state => state ? " disabled" : "";
  const row = (key, symbol, label, value, locked = false) =>
    `<button class="mh-setting" data-pick="${key}" aria-expanded="false"${disabled(locked)}><span>${icon(symbol)}${label}</span>
      <span class="mh-value">${value}</span>${icon("down")}</button>`;
  const option = (value, text, selected, graphic = "", detail = "", tail = "", locked = false) =>
    `<button role="option" data-value="${esc(value)}" aria-selected="${selected}"${disabled(locked)}>${graphic}<span><strong>${esc(text)}</strong>
      ${detail ? `<small>${esc(detail)}</small>` : ""}</span>${tail ? `<small>${esc(tail)}</small>` : ""}<i>${selected ? icon("check") : ""}</i></button>`;

  let dispose;
  M.registerPage("new", {
    mount(el) {
      const host = M.me.computerName, readOnly = M.me.device.readOnly;
      const last = JSON.parse(localStorage.getItem(lastKey) || "{}");
      const remembered = { ...last.modelsByChoice };
      const draft = { attachments: [] };
      let projects = [], providers = [], auth = {}, policy, recent, choice, catalog, model, effort, permissionMode, fast;
      let cwd = "", sending = false, closed = false, timer, lastConnected = localStorage.getItem("clef.lastSync");
      const direct = () => choice?.provider === "direct";
      const fastSupported = () => !choice?.customProviderId && ["claude", "codex"].includes(choice?.provider);
      const models = () => catalog?.models || [];
      const modelName = () => models().find(item => item.id === model)?.label || model || "跟随 CLI 默认";
      const efforts = () => models().find(item => item.id === model)?.efforts || choice?.catalog?.efforts || [];
      const offline = () => M.connection !== "connected";
      const issue = p => {
        if (!p) return "不可用";
        const state = auth[p.provider]?.status;
        if (state === "missing") return "未安装";
        if (state === "version-unmet") return "版本不满足";
        if (p.enabled === false) return "未启用";
        if (!p.customProviderId && state === "unauthenticated") return "未登录";
        return "";
      };
      el.innerHTML = `<div class="mh-page">${T.nav("新任务")}
        <main class="mh-main mh-form">
          <aside class="mh-note" role="status" hidden></aside>
          <section>${T.section("运行设置")}<div class="mh-card mh-settings">正在读取运行设置…</div><div class="mh-isolation"></div></section>
          <section>${T.section("需求")}<div class="mh-card mh-prompt">
            <textarea aria-label="任务需求" rows="3" maxlength="100000" placeholder="描述你希望完成的任务…" ${disabled(readOnly)}></textarea>
            <div class="mh-attachments"></div>
            <div class="mh-tools"><button class="mh-btn" data-pick="attachment" aria-expanded="false"${disabled(readOnly)}>${icon("plus")}附件</button>
              <span>${icon("mic")}用手机键盘麦克风听写</span></div>
            <input hidden type="file" data-file="camera" accept="image/*" capture="environment">
            <input hidden type="file" data-file="image" accept="image/*" multiple>
            <input hidden type="file" data-file="file" multiple>
          </div></section>
        </main>
        <footer class="mh-send"><p></p><button class="mh-btn mh-primary" data-send disabled>${icon("send")}发出任务</button></footer></div>`;
      const root = el.firstElementChild, $ = selector => root.querySelector(selector);
      const prompt = $("textarea"), send = $("[data-send]"), note = $(".mh-note");

      function availability() {
        send.disabled = readOnly || sending || offline() || !catalog || Boolean(issue(choice)) || (!prompt.value.trim() && !draft.attachments.length) || attachments.busy(draft);
      }
      function notice() {
        const problem = issue(choice);
        let title, message;
        if (readOnly) { title = "只读设备"; message = "当前设备只能查看任务。"; }
        else if (offline()) { title = host + " 已离线"; message = "草稿已保留，重新连接后可以发出。"; }
        else if (choice && problem) {
          title = choice.label + " " + problem;
          message = problem === "未登录" ? `在电脑上登录 ${choice.label}，或选择其他可用执行端。` : "请在电脑端处理，或选择其他可用执行端。";
        }
        note.hidden = !title;
        note.classList.toggle("offline", offline());
        if (title) note.innerHTML = `${icon(offline() ? "offline" : "alert")}<div><strong>${esc(title)}</strong><p>${esc(message)}</p></div>`;
        $(".mh-send p").innerHTML = offline() ? icon("offline") + (lastConnected ? "上次连接于 " + esc(lastConnected) : "电脑已离线") : `${icon("monitor")}将在 ${esc(host)} 上运行`;
        availability();
      }
      function renderAttachments() {
        $(".mh-attachments").innerHTML = attachments.draftMarkup(draft, "new") + attachments.statusMarkup(draft, auth[choice?.provider]?.imagePrompts);
        availability();
      }
      function settings() {
        if (!choice) return;
        const project = projects.find(p => p.cwd === cwd);
        const problem = issue(choice);
        $(".mh-settings").innerHTML =
          row("project", "folder", "项目", `<strong>${esc(direct() ? "无项目" : project?.name || "无项目")}</strong>`, direct()) +
          row("provider", "terminal", "执行端", `${providerIcon(choice.provider)}<strong>${esc(choice.label)}</strong>${problem ? `<i>${problem}</i>` : ""}`) +
          row("model", "chips", "模型", `<strong>${esc(modelName())}</strong>`, !catalog) +
          (choice.capabilities?.effort === false ? "" : row("effort", "activity", "思考强度", esc(T.effortName(effort)), !efforts().length)) +
          (direct() ? "" : row("permissionMode", "shield", "权限模式", T.permissions[permissionMode])) +
          (fastSupported() ? `<button class="mh-setting" role="switch" aria-checked="${fast}"><span>${icon("bolt")}快速模式</span>
            <small>${fast ? "开启" : "关闭"}</small><i class="switch" aria-checked="${fast}"></i></button>` : "");
        if (readOnly) for (const button of root.querySelectorAll(".mh-setting")) button.disabled = true;
        const explanation = { worktree: "同一工作区有写入冲突时，自动使用独立工作树。", queue: "同一工作区有写入冲突时，自动排队等待。" }[policy];
        $(".mh-isolation").innerHTML = direct() ? `${icon("info")}直接 API · 仅对话，无工具、无文件访问或修改` :
          `${icon("branch")}<div><strong>隔离方式 · 跟随电脑</strong>${explanation ? `<p>${explanation}</p>` : ""}</div>`;
        notice();
        renderAttachments();
      }
      function report(error) {
        if (!closed) M.banner({ tone: "danger", text: error.message });
      }
      async function loadCatalog(reset, attempt = 0) {
        clearTimeout(timer);
        const path = cwd, selected = choice;
        const data = await M.api("/models?" + new URLSearchParams(path ? { cwd: path } : {}));
        if (closed || path !== cwd || choice !== selected) return;
        for (const entry of Object.values(data.catalog)) {
          if (!entry.customProviderId || providers.some(p => p.customProviderId === entry.customProviderId)) continue;
          const custom = entry.customProviderId;
          providers.push({ key: `custom:${custom}:${entry.provider}`, customProviderId: custom, provider: entry.provider, label: recent.find(s => s.customProviderId === custom)?.customProviderName || custom });
        }
        if (!choice) {
          choice = providers.find(p => p.key === lastChoice) || providers.find(p => p.enabled !== false);
          if (!choice) { $(".mh-settings").textContent = "暂无可用执行端，请在电脑端启用。"; return; }
        }
        catalog = data.catalog[choice.customProviderId || choice.provider];
        const profile = catalog?.modelProfiles?.find(p => p.id === "default");
        if (reset) {
          permissionMode = profile?.permissionMode || choice.defaults?.permissionMode || "ask";
          fast = profile?.fast === true;
          effort = profile?.effort ?? choice.catalog?.defaultEffort ?? "";
        }
        const saved = remembered[choice.key];
        if (reset || attempt && !model) {
          model = models().some(m => m.id === saved) ? saved : profile?.model ?? choice.catalog?.defaultModel ?? "";
        }
        if (catalog?.mode === "native_env" && !models().some(m => m.id === model)) model = "";
        if (effort && !efforts().includes(effort)) effort = efforts()[0] || "";
        settings();
        if (catalog?.refreshing && attempt < 20) timer = setTimeout(() => loadCatalog(false, attempt + 1).catch(report), 500);
      }
      let lastChoice;
      async function init() {
        const [snapshot, registry] = await Promise.all([T.sessions(), M.api("/providers")]);
        if (closed) return;
        policy = registry.workspaceConflictPolicy;
        providers = (registry.allProviders || registry.providers).map(p => ({ ...p, key: p.id, provider: p.id }));
        recent = snapshot.sessions.slice().sort((a, b) => b.createdAtMs - a.createdAtMs);
        const previous = recent.find(s => s.sessionRole === "master" && !s.external);
        lastChoice = last.customProviderId ? `custom:${last.customProviderId}:${last.driver || last.provider}` : last.provider || previous?.provider;
        const dirs = new Map();
        for (const s of recent) {
          if (!s.projectRootExists || !s.projectRoot || s.project === "无" || dirs.has(s.projectRoot)) continue;
          dirs.set(s.projectRoot, { cwd: s.projectRoot, name: s.project || s.projectLabel, time: s.createdAtMs });
        }
        projects = [...dirs.values()];
        cwd = last.noProject ? "" : dirs.has(last.cwd) ? last.cwd : projects[0]?.cwd || "";
        await loadCatalog(true);
      }
      async function checkAuth() {
        const data = await M.api("/cli-auth?all=1");
        if (closed) return;
        auth = data.auth;
        settings();
      }

      function openPicker(button) {
        const key = button.dataset.pick, body = document.createElement("div");
        body.className = "mh-picker";
        const options = items => `<div class="mh-options" role="listbox" aria-label="${titles[key]}">${items.join("")}</div>`;
        const heading = value => `<p class="mh-caption">${value}</p>`;
        if (key === "project") {
          body.innerHTML = `<label class="mh-search">${icon("search")}<input type="search" placeholder="搜索项目" aria-label="搜索项目"></label>${heading("最近项目")}` +
            options(projects.map(p => option(p.cwd, p.name, cwd === p.cwd, icon("folder"), "", fmtClock(p.time))));
          body.querySelector("input").oninput = e => {
            const q = e.target.value.toLowerCase();
            for (const item of body.querySelectorAll("button")) item.hidden = ![item.dataset.value, item.textContent].join(" ").toLowerCase().includes(q);
          };
        } else if (key === "provider") {
          body.innerHTML = heading(`本机 CLI <span>${esc(host)}</span>`) + options(providers.map(p => {
            const problem = issue(p);
            const help = { 未登录: "未登录 · 请在电脑端登录", 未安装: "未安装 · 请在电脑端安装", 未启用: "未启用 · 请在电脑端启用", 版本不满足: "版本不满足 · 请在电脑端更新" }[problem];
            return option(p.key, p.label, choice === p, providerIcon(p.provider), help || (lastChoice === p.key ? "上次使用" : ""), problem ? "不可用" : "可用", !!problem);
          }));
        } else if (key === "model") {
          const list = [...models()];
          if (!list.some(m => !m.id)) list.unshift({ id: "", label: "跟随 CLI 默认" });
          body.innerHTML = heading(providerIcon(choice.provider) + esc(choice.label)) + options(list.map(m => option(m.id, m.label || m.id || "跟随 CLI 默认", m.id === model)));
        } else if (key === "effort") {
          body.innerHTML = heading(esc(modelName())) + options([...new Set(["", ...efforts()])].map(v => option(v, T.effortName(v), v === effort)));
        } else if (key === "permissionMode") {
          body.innerHTML = options(Object.entries(T.permissions).map(([value, text]) => option(value, text, value === permissionMode, icon(value === "full-access" ? "bolt" : "shield"), descriptions[value]))) +
            `<p class="mh-advice risk">${icon("alert")}完全访问权限对本次任务生效，读写工作区之外的文件无需逐次批准。</p>`;
        } else {
          body.innerHTML = `<div class="mh-options">${[["camera", "拍照"], ["image", "从相册选择"], ["file", "选择文件…"]].map(([value, text]) =>
            `<button data-value="${value}">${icon(value)}${text}</button>`).join("")}</div><p class="mh-advice">${icon("mic")}语音输入可用手机键盘自带的听写。</p>`;
        }
        button.setAttribute("aria-expanded", "true");
        const close = M.sheet({ title: titles[key], body, onClose: () => button.setAttribute("aria-expanded", "false") });
        body.onclick = e => {
          const target = e.target.closest("[data-value]");
          if (!target || target.disabled) return;
          const value = target.dataset.value;
          close();
          if (key === "attachment") return $(`[data-file="${value}"]`).click();
          if (key === "provider" || key === "project") {
            if (key === "provider") {
              remembered[choice.key] = model;
              choice = providers.find(p => p.key === value);
            } else cwd = value;
            catalog = null;
            availability();
            loadCatalog(key === "provider").catch(report);
            return;
          }
          if (key === "model") {
            remembered[choice.key] = model = value;
            if (effort && !efforts().includes(effort)) effort = efforts()[0] || "";
          }
          if (key === "effort") effort = value;
          if (key === "permissionMode") permissionMode = value;
          settings();
        };
      }

      function release(item) { if (item.preview) URL.revokeObjectURL(item.preview); }
      root.addEventListener("change", event => {
        const input = event.target;
        if (!input.dataset.file || readOnly) return;
        const remaining = 20 - draft.attachments.length;
        draft.attachmentCountError = input.files.length > remaining;
        for (const file of Array.from(input.files).slice(0, remaining)) {
          const image = file.type.startsWith("image/");
          draft.attachments.push({ id: id(), name: file.name, mimeType: file.type || "application/octet-stream", size: file.size,
            kind: image ? "image" : "file", preview: image ? URL.createObjectURL(file) : "", file });
        }
        input.value = "";
        renderAttachments();
      });
      async function submit() {
        if (send.disabled) return;
        sending = true;
        availability();
        send.textContent = "正在发出…";
        try {
          const files = [];
          for (const item of draft.attachments) {
            const params = new URLSearchParams({ name: item.name, mimeType: item.mimeType });
            files.push(await M.api("/attachments?" + params, { method: "POST", body: item.file }));
            if (closed) return;
          }
          const start = {
            provider: choice.provider, customProviderId: choice.customProviderId || "", cwd: direct() ? "" : cwd, noProject: direct() || !cwd,
            prompt: prompt.value.trim(), attachments: files, title: "", model, effort, asMaster: true,
            ...(direct() ? {} : { permissionMode }), ...(fastSupported() ? { fast } : {}),
          };
          const data = await M.api("/sessions/command", { method: "POST", body: { sessionId: id(), clientMessageId: id(), type: "send", start } });
          remembered[choice.key] = model;
          localStorage.setItem(lastKey, JSON.stringify({ provider: choice.provider, customProviderId: start.customProviderId, driver: choice.provider,
            runMode: direct() ? "direct" : "cli", cwd, noProject: !cwd, lastProjectCwd: cwd || last.lastProjectCwd, modelsByChoice: remembered }));
          if (!closed) M.go(T.sessionLink(data.sessionId));
        } catch (error) { report(error); }
        finally {
          sending = false;
          send.innerHTML = icon("send") + "发出任务";
          availability();
        }
      }
      root.addEventListener("click", event => {
        const b = event.target.closest("button");
        if (!b) return;
        if (b.hasAttribute("data-back")) return M.back();
        if (readOnly || sending) return;
        if (b.hasAttribute("data-send")) return void submit();
        if (b.dataset.pick) return openPicker(b);
        if (b.getAttribute("role") === "switch") { fast = !fast; settings(); }
        if (b.dataset.removeAttachment) {
          const index = draft.attachments.findIndex(item => item.id === b.dataset.removeAttachment);
          release(draft.attachments.splice(index, 1)[0]);
          draft.attachmentCountError = false;
          renderAttachments();
        }
      });
      prompt.addEventListener("input", availability);
      const off = M.onConnection(state => {
        if (state === "connected") {
          lastConnected = fmtClock(Date.now());
          if (!catalog) init().catch(report);
          checkAuth().catch(report);
        }
        notice();
      });
      const onVisible = () => { if (!document.hidden && !offline()) checkAuth().catch(report); };
      document.addEventListener("visibilitychange", onVisible);
      dispose = () => {
        closed = true;
        clearTimeout(timer);
        off();
        document.removeEventListener("visibilitychange", onVisible);
        draft.attachments.forEach(release);
      };
      notice();
      init().catch(report);
      checkAuth().catch(report);
    },
    unmount() { dispose(); }
  });
})();
