(() => {
  const externalIcon = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 3H3v10h10V7.5M9 3h4v4m0-4L7 9"/></svg>';

  function firstChangedLine(diff) {
    let line;
    for (const text of (diff || "").split("\n")) {
      const hunk = text.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) {
        line = Number(hunk[1]);
        continue;
      }
      if (line === undefined) continue;
      if (text.startsWith(" ")) line++;
      if (/^[+-]/.test(text)) return Math.max(1, line);
    }
    return undefined;
  }

  function exportStem(title) {
    const name = String(title || "会话").replace(/[\\/:\x00-\x1f]/g, "_").trim();
    const encoder = new TextEncoder();
    let result = "";
    for (const character of name) {
      if (encoder.encode(result + character).length > 245) break;
      result += character;
    }
    return result || "会话";
  }

  window.createStandaloneFileTools = ({ $, esc, apiPost, desktopCall, isDesktop, feedback, settings, changeEditor, openEditorSettings }) => {
    let editors = [], detected = false, pendingEditors, editorDraft = "", exportingSession;
    const editorSelect = $("settings-editor"), detectButton = $("btn-detect-editors");
    const sessionDialog = $("session-export-dialog"), sessionForm = $("session-export-form");
    const locationDialog = $("export-location-dialog"), locationInput = $("export-location-path");
    const preferred = () => editors.find(editor => editor.id === settings().defaultEditor) || editors[0];
    const editorName = () => preferred()?.name || "";
    const editorLabel = () => editorName() ? `在 ${editorName()} 中打开` : "在编辑器中打开";

    async function request(path, body) {
      const response = body === undefined ? await fetch(path) : await apiPost(path, body);
      const data = await response.json();
      if (!response.ok || !data.ok) throw Object.assign(new Error(data.error || "操作未完成"), { code: data.code });
      return data;
    }

    function syncPreference() {
      if (!detected) return;
      editorSelect.disabled = !editors.length;
      editorSelect.classList.toggle("hidden", !editors.length);
      detectButton.classList.toggle("hidden", Boolean(editors.length));
      $("settings-editor-description").textContent = editors.length ? "从项目标题或文件改动打开时使用。" : "未检测到已安装的编辑器。安装 VS Code、Cursor 或 Zed 后可重新检测。";
      editorSelect.value = editors.some(editor => editor.id === editorDraft) ? editorDraft : preferred()?.id || "";
    }

    async function detect(refresh = false) {
      if (pendingEditors) return pendingEditors;
      if (detected && !refresh) { syncPreference(); return; }
      pendingEditors = (async () => {
        detectButton.disabled = true;
        try {
          const data = await request(`/api/editors${refresh ? "?refresh=1" : ""}`);
          editors = data.editors;
          detected = true;
          editorSelect.replaceChildren(...editors.map(({ id, name }) => new Option(name, id)));
          syncPreference();
          changeEditor();
        } catch (error) {
          if (refresh) feedback(error.message);
        } finally { pendingEditors = null; detectButton.disabled = false; }
      })();
      return pendingEditors;
    }

    async function openEditor(button) {
      const { sessionId, editorFile, editorLine } = button.dataset;
      try { await request("/api/editor/open", { sessionId, file: editorFile, line: Number(editorLine) || undefined }); }
      catch (error) {
        if (error.code === "no_editor") { await detect(true); openEditorSettings(); }
        else feedback(error.message);
      }
    }

    async function chooseDestination(filename) {
      if (isDesktop) {
        const path = await desktopCall("pickExportPath", { filename });
        return path ? { path, replace: true } : null;
      }
      const { directory } = await request("/api/export-location");
      locationInput.value = `${directory}/${filename}`;
      locationDialog.returnValue = "";
      locationDialog.showModal();
      locationInput.setSelectionRange(directory.length + 1, directory.length + 1 + filename.lastIndexOf("."));
      return new Promise(resolve => locationDialog.addEventListener("close", () => resolve(locationDialog.returnValue === "save" ? { path: locationInput.value } : null), { once: true }));
    }

    async function reveal(path) {
      try {
        if (isDesktop) await desktopCall("revealInFinder", { path });
        else await request("/api/export/reveal", { path });
      } catch (error) { feedback(error.message); }
    }

    function exportOptions() {
      const { format, tools, attachments } = sessionForm.elements;
      return { format: format.value, includeTools: tools.checked, includeAttachments: attachments.checked };
    }

    function updateName() {
      const { format, includeAttachments } = exportOptions(), json = format === "json";
      $("export-attachment-hint").textContent = json ? "附件内容和文件信息一并写入 JSON。" : "Markdown 与附件原文件一起打包为 ZIP。";
      const name = `${exportStem(exportingSession.title)}.${json ? "json" : includeAttachments ? "zip" : "md"}`;
      $("session-export-name").textContent = name;
      return name;
    }

    function showSessionExport(session) {
      exportingSession = session;
      sessionForm.reset();
      sessionForm.classList.remove("hidden");
      $("session-export-receipt").classList.add("hidden");
      $("session-export-title").textContent = "导出会话";
      $("session-export-subtitle").textContent = [session.project !== "无" ? session.project : "", session.title].filter(Boolean).join("｜");
      $("session-export-error").textContent = "";
      updateName();
      sessionDialog.showModal();
    }

    sessionForm.addEventListener("change", updateName);
    sessionForm.addEventListener("submit", async event => {
      event.preventDefault();
      const button = event.submitter || sessionForm.querySelector('[type="submit"]');
      const session = exportingSession, options = exportOptions();
      button.disabled = true;
      $("session-export-error").textContent = "";
      try {
        const destination = await chooseDestination(updateName());
        if (!destination) return;
        const data = await request("/api/session/export", { ...destination, ...options, sessionId: session.sessionId });
        $("session-export-title").textContent = "导出完成";
        $("session-export-subtitle").textContent = `「${session.title}」已保存。`;
        $("session-export-saved-name").textContent = data.name;
        $("session-export-path").textContent = data.path;
        $("session-export-receipt").querySelector("[data-reveal-export]").dataset.path = data.path;
        sessionForm.classList.add("hidden");
        $("session-export-receipt").classList.remove("hidden");
        $("session-export-receipt").querySelector("[data-close-export]").focus();
      } catch (error) { $("session-export-error").textContent = error.message; }
      finally { button.disabled = false; }
    });

    $("btn-export-diagnostics").addEventListener("click", async event => {
      const button = event.currentTarget;
      button.disabled = true;
      $("diagnostics-error").textContent = "";
      try {
        const destination = await chooseDestination(`Clef-诊断-${new Date().toLocaleDateString("sv-SE")}.zip`);
        if (!destination) return;
        const data = await request("/api/diagnostics/export", destination);
        $("diagnostics-path").textContent = data.path;
        $("btn-copy-diagnostics").textContent = "复制路径";
        $("diagnostics-receipt").querySelector("[data-reveal-export]").dataset.path = data.path;
        $("diagnostics-redaction").classList.add("hidden");
        $("diagnostics-receipt").classList.remove("hidden");
      } catch (error) { $("diagnostics-error").textContent = error.message; }
      finally { button.disabled = false; }
    });
    $("btn-copy-diagnostics").addEventListener("click", async event => {
      const button = event.currentTarget;
      try { await navigator.clipboard.writeText($("diagnostics-path").textContent); button.textContent = "已复制路径"; }
      catch (error) { feedback(error.message); }
    });
    locationDialog.querySelector("[data-cancel-export-location]").addEventListener("click", () => locationDialog.close());
    sessionDialog.addEventListener("click", event => { if (event.target.closest("[data-close-export]")) sessionDialog.close(); });
    editorSelect.addEventListener("change", () => { editorDraft = editorSelect.value; });
    detectButton.addEventListener("click", () => void detect(true));
    document.addEventListener("click", event => {
      const editor = event.target.closest("[data-open-editor]"), finder = event.target.closest("[data-reveal-export]");
      if (editor?.dataset.sessionId) void openEditor(editor);
      if (finder?.dataset.path) void reveal(finder.dataset.path);
    });

    return {
      detect, syncPreference, editorName, showSessionExport,
      editorPatch: () => editorDraft && editors.some(editor => editor.id === editorDraft) ? { defaultEditor: editorDraft } : {},
      savedEditor: () => { if (settings().defaultEditor === editorDraft) editorDraft = ""; syncPreference(); },
      project(session) {
        const button = $("btn-open-project"), available = session.cwd && !session.noProject && session.project && session.project !== "无";
        button.classList.toggle("hidden", !available);
        if (!available) return;
        button.dataset.sessionId = session.sessionId;
        button.title = `${editorLabel()}项目`;
        button.setAttribute("aria-label", `${editorLabel()} ${session.project} 项目`);
        $("open-project-title").textContent = session.project;
      },
      diffButton(sessionId, file) {
        const label = editorLabel(), line = firstChangedLine(file.diff);
        return `<button type="button" class="editor-link diff-editor-link" data-open-editor data-session-id="${esc(sessionId)}" data-editor-file="${esc(file.path)}"${line ? ` data-editor-line="${line}"` : ""} title="${esc(`${label} ${file.path}${line ? ` 第 ${line} 行` : ""}`)}">${externalIcon}${label}</button>`;
      },
    };
  };
})();
