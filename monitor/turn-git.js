window.ClefTurnGit = function ({ apiPost, esc, providerMark, findTurn, render, openExternal }) {
  const icon = (path) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  const branchIcon = icon('<circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 8v8m0 0c0-5 12-2 12-7"/>');
  const gitIcon = icon('<path d="m10.6 3.4-7.2 7.2a2 2 0 0 0 0 2.8l7.2 7.2a2 2 0 0 0 2.8 0l7.2-7.2a2 2 0 0 0 0-2.8l-7.2-7.2a2 2 0 0 0-2.8 0Z"/><path d="m8 6 8 8m-4-4v7"/><circle cx="12" cy="10" r=".8"/><circle cx="12" cy="17" r=".8"/><circle cx="16" cy="14" r=".8"/>');
  const warningIcon = icon('<path d="M10.3 4.6 2.7 18a1 1 0 0 0 .9 1.5h16.8a1 1 0 0 0 .9-1.5L13.7 4.6a2 2 0 0 0-3.4 0ZM12 9v4m0 3h.01"/>');
  const checkIcon = icon('<path d="m5 12 4 4L19 6"/>');
  const copyIcon = icon('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>');
  const externalIcon = icon('<path d="M13 5h6v6m0-6-9 9m7-2v6a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h6"/>');
  const install = '安装并登录 GitHub CLI 后，可为这次提交创建 PR。<code>brew install gh</code> · <code>gh auth login</code>';
  const receipts = new Map(), pending = new Set();
  const dialog = document.createElement("dialog");
  dialog.className = "turn-git-dialog";
  dialog.setAttribute("aria-labelledby", "turn-git-title");
  dialog.innerHTML = `<form class="turn-git-form"><header class="turn-git-head">
    <div><h2 id="turn-git-title">提交本轮改动</h2><p class="turn-git-target"></p></div>
    <button type="button" class="copy-btn turn-git-close" data-turn-git-cancel aria-label="关闭">×</button>
  </header><div class="turn-git-body">
    <div class="turn-git-notice hidden" data-git-identity role="status">${warningIcon}<div><strong>未配置 Git 提交身份</strong><p>设置此仓库的 Git 用户名和邮箱后，再试一次。</p></div></div>
    <div><div class="turn-git-row turn-git-label"><label for="turn-git-message">提交说明</label><button type="button" class="turn-git-quiet turn-git-end" data-git-generate></button></div>
      <textarea id="turn-git-message" name="message" rows="2" required></textarea></div>
    <label><span class="turn-git-row turn-git-label">${branchIcon}分支</span><input type="text" name="branch" required autocomplete="off" spellcheck="false">
      <span class="turn-git-hint" data-git-current></span></label>
    <fieldset><legend>提交后</legend>
      <label class="turn-git-choice"><input type="checkbox" name="push"><span><strong>推送到 origin</strong><small class="turn-git-hint">把本次提交推送到远端分支。</small></span></label>
      <label class="turn-git-choice" data-git-pr><input type="checkbox" name="pr"><span><strong>用 gh 创建 PR</strong><small class="turn-git-hint">先推送分支，再向仓库默认分支创建 PR。</small></span></label>
      <div class="turn-git-notice hidden" data-git-no-gh>${warningIcon}<div><strong>未安装 GitHub CLI（gh）</strong><p>${install}</p></div></div>
    </fieldset><p class="turn-git-error hidden" role="alert"></p>
  </div><footer class="turn-git-foot">
    <button type="button" class="copy-btn hidden" data-git-external>${externalIcon}在外部终端打开</button>
    <button type="button" class="copy-btn" data-turn-git-cancel>取消</button>
    <button type="submit" class="copy-btn primary" data-git-submit>提交</button>
  </footer></form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form"), fields = form.elements;
  const current = dialog.querySelector("[data-git-current]"), identityNotice = dialog.querySelector("[data-git-identity]"), missingGh = dialog.querySelector("[data-git-no-gh]");
  const generate = dialog.querySelector("[data-git-generate]"), submit = dialog.querySelector("[data-git-submit]"), external = dialog.querySelector("[data-git-external]");
  const errorLabel = dialog.querySelector(".turn-git-error");
  let draft;

  function error(message) {
    errorLabel.textContent = message;
    errorLabel.classList.toggle("hidden", !message);
  }

  function updateForm() {
    identityNotice.classList.toggle("hidden", !draft.identityMissing);
    external.classList.toggle("hidden", !draft.identityMissing || !openExternal);
    generate.disabled = draft.busy || draft.generating || !draft.ready;
    generate.innerHTML = `${providerMark(draft.session.provider, "tiny", Boolean(draft.session.customProviderId), "git-draft")}${draft.generating ? "正在生成…" : "让执行端生成"}`;
    submit.disabled = draft.busy || !draft.ready;
    submit.textContent = draft.busy && draft.ready ? "提交中…" : draft.failed || draft.identityMissing ? "重试提交" : fields.pr.checked ? "提交并创建 PR" : fields.push.checked ? "提交并推送" : "提交";
  }

  async function request(action, { sessionId, turnId }, options = {}) {
    return (await apiPost("/api/turn-git", { action, sessionId, turnId, ...options })).json();
  }

  async function open(session, turn) {
    const target = draft = { session, sessionId: session.sessionId, turnId: turn.turnId, busy: true };
    form.reset();
    error("");
    current.textContent = "";
    missingGh.classList.add("hidden");
    dialog.querySelector("[data-git-pr]").classList.add("hidden");
    const project = session.project && session.project !== "无" ? session.project : session.title;
    const number = turn.index || session.turns.indexOf(turn) + 1;
    dialog.querySelector(".turn-git-target").textContent = `${project}｜第 ${number} 轮 · ${turn.changes.fileCount} 个文件`;
    updateForm();
    dialog.showModal();
    fields.message.focus();
    try {
      const result = await request("prepare", target);
      if (draft !== target) return;
      if (!result.ok) throw Error(result.error);
      target.ready = true;
      target.identityMissing = result.identityMissing;
      fields.branch.value = result.branch;
      current.innerHTML = result.branch ? `当前分支为 <code>${esc(result.branch)}</code>。` : "请输入新分支名。";
      missingGh.classList.toggle("hidden", result.hasGh);
      dialog.querySelector("[data-git-pr]").classList.toggle("hidden", !result.hasGh);
    } catch (failure) { if (draft === target) error(failure.message); }
    finally { if (draft === target) { target.busy = false; updateForm(); } }
  }

  form.addEventListener("change", (event) => {
    if (event.target === fields.pr && fields.pr.checked) fields.push.checked = true;
    if (event.target === fields.push && !fields.push.checked) fields.pr.checked = false;
    updateForm();
  });
  dialog.addEventListener("cancel", (event) => { if (draft?.busy && draft.ready) event.preventDefault(); });
  dialog.addEventListener("close", () => { if (!dialog.open) draft = null; });
  dialog.addEventListener("click", (event) => {
    if (event.target.closest("[data-turn-git-cancel]") && (!draft.busy || !draft.ready)) dialog.close();
  });
  external.addEventListener("click", async () => {
    const target = draft;
    try { await openExternal(target.sessionId); }
    catch (failure) { if (draft === target) error(failure.message); }
  });
  generate.addEventListener("click", async () => {
    const target = draft, previous = fields.message.value;
    target.generating = true;
    error("");
    updateForm();
    try {
      const result = await request("generate", target);
      if (!result.ok) throw Error(result.error);
      if (draft === target && fields.message.value === previous) fields.message.value = result.message;
    } catch (failure) { if (draft === target) error(failure.message); }
    finally { if (draft === target) { target.generating = false; updateForm(); } }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!draft.ready || draft.busy) return;
    const target = draft;
    target.busy = true;
    error("");
    updateForm();
    try {
      const result = await request("submit", target, { message: fields.message.value, branch: fields.branch.value, push: fields.push.checked, pr: fields.pr.checked });
      if (result.receipt) {
        receipts.set(`${target.sessionId}:${target.turnId}`, result.receipt);
        dialog.close();
        render();
        return;
      }
      target.identityMissing = result.identityMissing;
      target.failed = true;
      error(result.error || "");
    } catch (failure) { target.failed = true; error(failure.message); }
    finally { if (draft === target) { target.busy = false; updateForm(); } }
  });

  function receiptFor(session, turn) {
    const local = receipts.get(`${session.sessionId}:${turn.turnId}`);
    return local && local.updatedAtMs >= (turn.gitReceipt?.updatedAtMs || 0) ? local : turn.gitReceipt;
  }

  function markup(session, turn) {
    const receipt = receiptFor(session, turn), key = `${session.sessionId}:${turn.turnId}`;
    const target = `data-session-id="${esc(session.sessionId)}" data-turn-id="${esc(turn.turnId)}"`;
    if (!receipt) return turn.changesRestored ? "" : `<button type="button" class="copy-btn turn-git-action" data-turn-git="open" ${target}>${gitIcon}提交</button>`;
    const hash = `<code title="${esc(receipt.hash)}">${esc(receipt.hash.slice(0, 7))}</code><button type="button" class="turn-git-quiet" data-action="copy" data-text="${esc(receipt.hash)}" title="复制提交哈希" aria-label="复制提交哈希">${copyIcon}</button>`;
    const step = receipt.pushRequested && !receipt.pushed ? "push" : receipt.prRequested && !receipt.prUrl ? "pr" : "";
    if (step) {
      const working = pending.has(key), failed = !working && Boolean(receipt.failedStep || receipt.error);
      const remoteUpdated = /non-fast-forward|fetch first/i.test(receipt.error || "");
      const rejected = remoteUpdated || /rejected/i.test(receipt.error || "");
      const title = failed ? receipt.noGh ? "未安装 GitHub CLI（gh）" : step === "push" ? rejected ? "推送被拒绝" : "推送失败" : "创建 PR 失败"
        : step === "push" ? working ? "正在推送…" : "未推送" : working ? "正在创建 PR…" : "未创建 PR";
      const detail = !failed ? "" : receipt.noGh ? `<p>${install}</p>` : `${remoteUpdated && step === "push" ? "<p>远端分支有更新。同步分支后可继续推送这次提交。</p>" : ""}${receipt.error ? `<pre>${esc(receipt.error)}</pre>` : ""}`;
      const retry = step === "push" ? "重试推送" : "重试创建 PR";
      return `<div class="turn-git-receipt ${failed ? receipt.noGh ? "is-warning" : "is-error" : ""}" role="status">
        <div class="turn-git-row">${failed ? warningIcon : ""}<strong>${title}</strong><button type="button" class="copy-btn turn-git-end" data-turn-git="retry" ${target} ${working ? "disabled" : ""}>${retry}</button></div>
        <div class="turn-git-row">${receipt.pushed ? "已提交并推送" : "已提交"} ${hash}${receipt.pushed ? "" : "<span>· 未推送</span>"}${receipt.prRequested ? "<span>· 未创建 PR</span>" : ""}</div>${detail}</div>`;
    }
    const status = receipt.prUrl ? "已提交、推送并创建 PR" : receipt.pushed ? "已提交并推送" : "已提交";
    const prNumber = receipt.prUrl?.match(/\/pull\/(\d+)/)?.[1];
    const prLink = receipt.prUrl && /^https?:\/\//i.test(receipt.prUrl) ? `<a class="copy-btn turn-git-end" href="${esc(receipt.prUrl)}" target="_blank" rel="noreferrer">查看 PR${prNumber ? ` #${prNumber}` : ""}${externalIcon}</a>` : "";
    return `<div class="turn-git-receipt is-ok" role="status"><div class="turn-git-row">${checkIcon}<strong>${status}</strong>${prLink}</div>
      <div class="turn-git-row">提交 ${hash}<span>·</span><code>${esc(receipt.branch)}${receipt.base ? ` → ${esc(receipt.base)}` : ""}</code></div></div>`;
  }

  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-turn-git]");
    if (!button) return;
    const { turnGit, sessionId, turnId } = button.dataset;
    if (turnGit === "open") {
      const entry = findTurn(sessionId, turnId);
      if (entry && !dialog.open) await open(entry.session, entry.turn);
      return;
    }
    const key = `${sessionId}:${turnId}`;
    if (pending.has(key)) return;
    pending.add(key);
    render();
    try {
      const result = await request("retry", { sessionId, turnId });
      if (result.receipt) receipts.set(key, result.receipt);
      else if (result.error) throw Error(result.error);
    } catch (failure) {
      const entry = findTurn(sessionId, turnId), receipt = entry && receiptFor(entry.session, entry.turn);
      if (receipt) receipts.set(key, { ...receipt, updatedAtMs: Date.now(), error: failure.message });
    } finally { pending.delete(key); render(); }
  });

  return { markup, hasReceipt: (session, turn) => Boolean(receiptFor(session, turn)),
    signature: (session, turn) => JSON.stringify([receiptFor(session, turn), pending.has(`${session.sessionId}:${turn.turnId}`)]) };
};
