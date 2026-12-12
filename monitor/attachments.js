(() => {
  const $ = (id) => document.getElementById(id);
  const MB = 1024 * 1024, MAX_SIZE = 50 * MB, MAX_COUNT = 20;
  const FOLDER = "application/x-clef-folder";
  const TOO_LARGE = "超过单个附件 50 MB 上限";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const paths = {
    clip: "M21 11.5 12 20.5a5 5 0 0 1-7.1-7.1L15 3.3a3.3 3.3 0 0 1 4.7 4.7l-10 10a1.6 1.6 0 0 1-2.3-2.3l8.7-8.7",
    plus: "M12 5v14M5 12h14", file: "M6 3h8l4 4v14H6zM14 3v5h4",
    text: "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6",
    folder: "M3 7V5h6l2 2h10v12H3V7z", archive: "M4 4h16v5H4zM5 9v11h14V9m-9 4h4",
    video: "M3 6h18v12H3zM10 9l5 3-5 3z", image: "M3 4h18v16H3zM3 16l6-6 4 4 2-2 6 6m-6-9h.01",
    alert: "M12 3 2 21h20zM12 9v5m0 3h.01", info: "M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20zm0-11v6m0-10h.01",
    upload: "M4 16v4h16v-4M12 16V4m-5 5 5-5 5 5",
    close: "m6 6 12 12M18 6 6 18", down: "m6 9 6 6 6-6",
    external: "M14 3h7v7m0-7-9 9m6 1v7H4V6h7",
  };
  const icon = (kind) => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[kind]}"/></svg>`;
  const sizeLabel = (size) => size == null ? "" : size < 1024 ? `${size} B` : size < MB ? `${Math.ceil(size / 1024)} KB` : `${Number((size / MB).toFixed(1))} MB`;
  const mimeFor = (file) => file.type || ({
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
    bmp: "image/bmp", heic: "image/heic", avif: "image/avif", svg: "image/svg+xml", pdf: "application/pdf",
  })[file.name.split(".").at(-1).toLowerCase()] || "application/octet-stream";
  const pendingPath = (path) => /\/attachments\/\.pending\/[^/]+$/.test(path);
  const imageUrl = (item, sessionId) => {
    if (item.preview) return item.preview;
    if (!item.path) return "";
    const params = new URLSearchParams({ path: item.path, mimeType: item.mimeType });
    if (sessionId && !pendingPath(item.path)) params.set("sessionId", sessionId);
    return "/api/attachments?" + params;
  };
  const typeOf = (item) => {
    const ext = item.name.split(".").at(-1).toLowerCase();
    if (item.kind === "text" || typeof item.text === "string") return ["text", "文本附件"];
    if (item.mimeType === FOLDER) return ["folder", "文件夹"];
    if (item.kind === "image") return ["image", ext === item.name.toLowerCase() ? "图片" : ext.toUpperCase()];
    if (item.mimeType === "application/pdf" || ext === "pdf") return ["pdf", "PDF"];
    if (["zip", "tar", "gz", "7z", "rar"].includes(ext)) return ["archive", ext.toUpperCase()];
    if (item.mimeType?.startsWith("video/")) return ["video", ext.toUpperCase()];
    return ["file", item.name.includes(".") ? ext.toUpperCase() : "文件"];
  };
  function card(item, sessionId, detail = "", tag = "div") {
    const [type, label] = typeOf(item), src = item.kind === "image" ? imageUrl(item, sessionId) : "";
    const size = sizeLabel(item.size ?? (typeof item.text === "string" ? new TextEncoder().encode(item.text).length : null));
    const amount = type === "folder" && item.fileCount !== undefined ? `${item.fileCount} 个文件` : size;
    const meta = item.error ? [size, item.error].filter(Boolean).join(" · ")
      : item.uploading ? `上传中${item.progress == null ? "" : ` · ${item.progress}%`}` : [label, amount].filter(Boolean).join(" · ");
    const progress = item.uploading ? `<progress class="attachment-progress" max="100"${item.progress == null ? "" : ` value="${item.progress}"`} aria-label="${esc(item.name)}上传进度"></progress>` : "";
    return `<${tag} class="attachment-card${type === "text" ? " text-attachment" : ""}${item.error ? " has-error" : ""}" data-attachment-id="${esc(item.id)}" title="${esc(item.error ? meta : item.name)}">${src && !item.error ? `<img src="${esc(src)}" alt="">` : `<span class="attachment-icon is-${type}">${icon(item.error ? "alert" : type === "pdf" ? "file" : type)}</span>`}<div><strong>${esc(item.name)}</strong><small>${esc(meta)}</small>${progress}</div>${detail}</${tag}>`;
  }
  const busy = (draft) => draft?.collectingAttachments || draft?.attachments.some((item) => item.uploading || item.error);
  const draftMarkup = (draft, owner) => draft.attachments.map((item) => card(item, owner === "new" ? "" : owner,
    `<button type="button" class="icon-btn attachment-remove" data-remove-attachment="${esc(item.id)}" data-attachment-owner="${esc(owner)}" aria-label="移除 ${esc(item.name)}">${icon("close")}</button>`)).join("");
  function statusMarkup(draft, imagePrompts) {
    const count = draft.attachmentCountError ? `<p class="attachment-status is-error" role="alert">${icon("alert")}每条消息最多添加 20 个附件。移除一个后可继续添加。</p>` : "";
    const hint = imagePrompts === false && draft.attachments.some((item) => item.kind === "image" && !item.error) ? `<p class="attachment-status">${icon("info")}当前执行端将通过文件路径读取图片。</p>` : "";
    return count + hint;
  }
  const menuAction = (text, graphic, attrs) => `<button type="button" ${attrs}>${icon(graphic)}${text}</button>`;
  function bubbleMarkup(items = [], sessionId, desktop) {
    const images = items.filter((item) => item.kind === "image" && item.path);
    const files = items.filter((item) => !images.includes(item));
    return {
      images: images.length ? `<div class="attachment-image-grid">${images.map((item) => {
        const src = imageUrl(item, sessionId);
        return `<button type="button" class="attachment-image user-img-item" data-attachment-image data-action="zoom-image" data-full-src="${esc(src)}" data-caption="${esc(item.name)}" data-path="${esc(item.path)}" aria-label="查看${esc(item.name)}"><img src="${esc(src)}" alt="" loading="lazy"><span>${esc(item.name)}</span></button>`;
      }).join("")}</div>` : "",
      files: files.length ? `<div class="attachment-file-list">${files.map((item) => {
        if (!desktop || !item.path) return card(item, sessionId);
        const attrs = (action) => `data-attachment-action="${action}" data-path="${esc(item.path)}"`;
        const preview = typeOf(item)[0] === "pdf" ? menuAction("用「预览」打开", "external", attrs("openWithPreview")) : "";
        return `<details class="attachment-file-menu" data-preserve="attachment-${esc(item.id)}">${card(item, sessionId, icon("down"), "summary")}<div class="attachment-menu">${preview}${menuAction("在 Finder 中显示", "folder", attrs("revealInFinder"))}</div></details>`;
      }).join("")}</div>` : "",
    };
  }

  function folder(name, entries) {
    const files = entries.filter((entry) => entry.file);
    return { name, mimeType: FOLDER, entries, fileCount: files.length, size: files.reduce((total, entry) => total + entry.file.size, 0) };
  }
  function pickedFolders(files) {
    const groups = new Map();
    for (const file of files) {
      const [root, ...path] = file.webkitRelativePath.split("/");
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push({ file, name: path.join("/") });
    }
    return Array.from(groups, ([name, entries]) => folder(name, entries));
  }
  async function readFolder(root) {
    const entries = [];
    async function visit(directory, prefix = "") {
      const reader = directory.createReader();
      for (;;) {
        const children = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!children.length) break;
        for (const entry of children) {
          const name = prefix + entry.name;
          if (entry.isDirectory) {
            entries.push({ name, directory: true });
            await visit(entry, name + "/");
          } else {
            const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
            entries.push({ name, file });
          }
        }
      }
    }
    await visit(root);
    return folder(root.name, entries);
  }
  function folderBody(entries) {
    const manifest = entries.map((entry) => entry.directory ? { name: entry.name, directory: true } : { name: entry.name, size: entry.file.size });
    const encoded = new TextEncoder().encode(JSON.stringify(manifest));
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, encoded.length);
    return new Blob([length, encoded, ...entries.filter((entry) => entry.file).map((entry) => entry.file)]);
  }
  const fileSource = (file) => ({ name: file.name, mimeType: mimeFor(file), size: file.size, file });
  async function textAttachment(source, id) {
    if (source.text !== undefined) return { id, name: source.name, text: source.text, kind: "text", mimeType: "text/plain", size: source.size };
    if (!source.file || source.size > MB || !/^(?:text\/|application\/(?:octet-stream|(?:[\w.+-]+\+)?(?:json|xml)|javascript|yaml|toml))/.test(source.mimeType)) return null;
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(await source.file.arrayBuffer()); } catch { return null; }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return null;
    return { id, name: source.name, text, kind: "text", mimeType: "text/plain", size: source.size };
  }

  function install({ token, currentOwner, draftFor, changed, desktop, desktopCall }) {
    const pane = $("pane-detail"), overlay = $("attachment-drop-zone"), requests = new WeakMap();
    overlay.innerHTML = `<div><span>${icon("upload")}</span><h2>松开以添加附件</h2><p>文件和文件夹将添加到当前草稿。</p></div>`;
    const hideDrop = () => { overlay.classList.add("hidden"); dragDepth = 0; };
    let dragDepth = 0;

    function upload(source, item, owner) {
      const params = new URLSearchParams({ name: source.name, mimeType: source.mimeType });
      if (owner !== "new") params.set("sessionId", owner);
      if (source.desktop) params.set("desktop", source.desktop);
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        requests.set(item, xhr);
        xhr.open("POST", "/api/attachments?" + params);
        xhr.responseType = "json";
        xhr.setRequestHeader("X-Bridge-Token", token);
        xhr.upload.onprogress = (event) => {
          if (!event.lengthComputable || !event.total) return;
          const progress = Math.round(event.loaded / event.total * 100);
          if (progress !== item.progress) { item.progress = progress; changed(owner); }
        };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300 && xhr.response) resolve(xhr.response);
          else reject(Object.assign(Error(xhr.response?.error || "上传失败"), { size: xhr.response?.size }));
        };
        xhr.onerror = () => reject(Error("上传失败"));
        xhr.onabort = () => reject(Error("上传已取消"));
        xhr.send(source.file || (source.entries ? folderBody(source.entries) : null));
      });
    }

    function add(owner, sources) {
      const draft = draftFor(owner);
      if (!draft || !sources.length) return;
      const remaining = MAX_COUNT - draft.attachments.length;
      draft.attachmentCountError = sources.length > remaining;
      for (const source of sources.slice(0, remaining)) {
        const name = source.name.replace(/[\/\\\0]/g, "_");
        const { mimeType, size, fileCount } = source;
        const item = { id: crypto.randomUUID(), name, mimeType, size, fileCount, kind: mimeType.startsWith("image/") ? "image" : "file" };
        draft.attachments.push(item);
        if (source.error || size > MAX_SIZE) { item.error = source.error || TOO_LARGE; continue; }
        item.uploading = true;
        if (item.kind === "image" && source.file) item.preview = URL.createObjectURL(source.file);
        void (async () => {
          try {
            const text = await textAttachment(source, item.id);
            if (!draft.attachments.includes(item)) return;
            const result = text || await upload({ ...source, name }, item, owner);
            const index = draft.attachments.indexOf(item);
            if (index >= 0) draft.attachments[index] = result;
          } catch (error) {
            item.error = error.message || "上传失败";
            if (error.size !== undefined) item.size = error.size;
          } finally {
            if (item.preview) { URL.revokeObjectURL(item.preview); delete item.preview; }
            requests.delete(item);
            item.uploading = false;
            changed(owner);
          }
        })();
      }
      changed(owner);
    }

    async function collect(owner, sources) {
      const draft = draftFor(owner);
      if (!draft) return;
      draft.collectingAttachments = (draft.collectingAttachments || 0) + 1;
      changed(owner);
      try { add(owner, await sources()); }
      catch (error) {
        add(owner, [{ name: "文件夹", mimeType: FOLDER, size: 0, entries: [], error: error.message }]);
      } finally { draft.collectingAttachments--; changed(owner); }
    }

    for (const [slot, inputId, isNew] of [["composer-attachment-menu", "composer-input", false], ["new-attachment-menu", "new-prompt", true]]) {
      const anchor = $(slot);
      anchor.innerHTML = `<summary class="icon-btn" aria-label="添加附件" title="添加附件">${icon(isNew ? "plus" : "clip")}</summary><div class="attachment-menu attachment-picker">${menuAction("选择文件…", "file", 'data-attachment-pick="file"')}${menuAction("选择文件夹…", "folder", 'data-attachment-pick="folder"')}<div class="attachment-menu-hint"><span>也可以粘贴截图</span><kbd>⌘V</kbd></div></div><input type="file" multiple hidden><input type="file" webkitdirectory multiple hidden>`;
      for (const input of anchor.querySelectorAll("input")) {
        const nativePick = () => {
          if (desktop) void collect(input.dataset.attachmentOwner, async () => await desktopCall("pickedAttachments") || []);
        };
        input.addEventListener("change", () => {
          const files = Array.from(input.files);
          if (files.length) add(input.dataset.attachmentOwner, input.webkitdirectory ? pickedFolders(files) : files.map(fileSource));
          else nativePick();
          input.value = "";
        });
        input.addEventListener("cancel", nativePick);
      }
      anchor.addEventListener("click", (event) => {
        const pick = event.target.closest("[data-attachment-pick]");
        if (!pick) return;
        const input = anchor.querySelector(pick.dataset.attachmentPick === "folder" ? "[webkitdirectory]" : "input:not([webkitdirectory])");
        input.dataset.attachmentOwner = isNew ? "new" : currentOwner();
        anchor.open = false;
        input.click();
      });
      $(inputId).addEventListener("paste", (event) => {
        const clipboard = event.clipboardData, owner = isNew ? "new" : currentOwner();
        if (!owner) return;
        const files = Array.from(clipboard?.files || []);
        if (!files.length) for (const item of clipboard?.items || []) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
        const images = files.filter((file) => mimeFor(file).startsWith("image/"));
        if (images.length) { event.preventDefault(); add(owner, images.map(fileSource)); return; }
        const text = clipboard?.getData("text/plain"), size = text ? new TextEncoder().encode(text).length : 0;
        if (size > 32 * 1024) {
          event.preventDefault();
          const name = "粘贴文本.txt";
          add(owner, size <= 8 * MB ? [{ name, text, mimeType: "text/plain", size }] : [fileSource(new File([text], name, { type: "text/plain" }))]);
        } else if (desktop && (!text || clipboard.types.includes("Files"))) {
          void collect(owner, async () => await desktopCall("pastedAttachments") || []);
        }
      });
    }

    const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).some((type) => type === "Files" || desktop && type === "text/uri-list");
    pane.addEventListener("dragenter", (event) => {
      if (!currentOwner() || !hasFiles(event)) return;
      event.preventDefault();
      dragDepth++;
      overlay.classList.remove("hidden");
    });
    pane.addEventListener("dragover", (event) => {
      if (!currentOwner() || !hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    });
    pane.addEventListener("dragleave", () => { if (dragDepth && --dragDepth === 0) hideDrop(); });
    pane.addEventListener("drop", (event) => {
      const owner = currentOwner();
      hideDrop();
      if (!owner || !hasFiles(event)) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer.items || []).filter((item) => item.kind === "file")
        .map((item) => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
      const directFiles = Array.from(event.dataTransfer.files || []);
      void collect(owner, async () => {
        const sources = (await Promise.all(files.map(({ entry, file }) => {
          if (!entry?.isDirectory) return file && fileSource(file);
          return readFolder(entry).catch((error) => ({ name: entry.name, mimeType: FOLDER, error: error.message || "无法读取文件夹" }));
        }))).filter(Boolean);
        if (desktop && (!sources.length && !directFiles.length || files.some(({ entry, file }) => !entry && (!file || !file.size && !file.type)))) {
          const paths = await desktopCall("droppedAttachments");
          if (paths?.length) return paths;
        }
        if (sources.length) return sources;
        return directFiles.map(fileSource);
      });
    });
    window.addEventListener("dragend", hideDrop);
    function nativeDrop(x, y) {
      const owner = currentOwner();
      hideDrop();
      if (owner && pane.contains(document.elementFromPoint(x, y))) void collect(owner, async () => await desktopCall("droppedAttachments") || []);
    }

    document.addEventListener("click", (event) => {
      for (const menu of document.querySelectorAll(".attachment-trigger[open],.attachment-file-menu[open]"))
        if (!menu.contains(event.target)) menu.open = false;
      const remove = event.target.closest("[data-remove-attachment]");
      if (remove) {
        const owner = remove.dataset.attachmentOwner, draft = draftFor(owner);
        const index = draft?.attachments.findIndex((item) => item.id === remove.dataset.removeAttachment);
        if (index >= 0) {
          const [item] = draft.attachments.splice(index, 1);
          requests.get(item)?.abort();
          draft.attachmentCountError = false;
          changed(owner);
        }
      }
      const action = event.target.closest("[data-attachment-action]");
      if (action) {
        action.closest("details").open = false;
        void desktopCall(action.dataset.attachmentAction, { path: action.dataset.path });
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      const open = event.target.closest?.(".attachment-trigger[open],.attachment-file-menu[open]");
      if (open) { event.preventDefault(); event.stopPropagation(); open.open = false; open.querySelector("summary").focus(); }
      hideDrop();
    }, true);
    return { nativeDrop };
  }

  window.ClefAttachments = { bubbleMarkup, busy, draftMarkup, statusMarkup, install };
})();
