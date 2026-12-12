window.installPhoneSettings = function ({ root, esc, token, post, desktopCall, foreground, feedback, open, syncMarkup }) {
  const symbols = {
    'arrow-right': '<path d="m12 5 7 7-7 7M5 12h14"/>',
    'check': '<path d="m5 12 4.5 4.5L19 7"/>',
    'clock': '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    'close': '<path d="m6 6 12 12M18 6 6 18"/>',
    'computer': '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M12 16.5v3m-4.5 0h9"/>',
    'edit': '<path d="m14.5 5.5 4 4M5 15l10.5-10.5a2.8 2.8 0 0 1 4 4L9 19H5z"/>',
    'info': '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
    'link': '<path d="M10 13.9a4 4 0 0 0 5.7 0l4.5-4.5a4 4 0 0 0-5.7-5.7l-2.3 2.2m1.8 4.2a4 4 0 0 0-5.7 0l-4.5 4.5a4 4 0 0 0 5.7 5.7l2.3-2.2"/>',
    'lock': '<rect x="5" y="10" width="14" height="10" rx="2.4"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v2"/>',
    'more': '<circle cx="5" cy="12" r="1.1" fill="currentColor"/><circle cx="12" cy="12" r="1.1" fill="currentColor"/><circle cx="19" cy="12" r="1.1" fill="currentColor"/>',
    'phone': '<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    'qr': '<rect x="3" y="3" width="6" height="6" rx=".7"/><rect x="15" y="3" width="6" height="6" rx=".7"/><rect x="3" y="15" width="6" height="6" rx=".7"/><path d="M12 3v5m0 4h-3m-6 0h3m9 0v4h4m2-3v-1h-3m-6 3v6h3m6-3v3h-3m0-3h.01"/>',
    'refresh': '<path d="M20 10a8 8 0 0 0-13-4L4 9m0-5v5h5m-5 5a8 8 0 0 0 13 4l3-3m0 5v-5h-5"/>',
    'scan': '<path d="M9 4H6a2 2 0 0 0-2 2v3m11-5h3a2 2 0 0 1 2 2v3m0 6v3a2 2 0 0 1-2 2h-3m-6 0H6a2 2 0 0 1-2-2v-3m2-3h12"/>',
    'shield': '<path d="M12 2.8 20 6v5.5c0 4.9-3.4 8.1-8 9.8-4.6-1.7-8-4.9-8-9.8V6l8-3.2Z"/><path d="m8.6 12 2.2 2.2 4.6-4.6"/>',
    'trash': '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
    'wifi': '<path d="M2.8 8.6a14 14 0 0 1 18.4 0M6 12a9 9 0 0 1 12 0m-8.8 3.4a4.4 4.4 0 0 1 5.6 0M12 19h.01"/>',
  };
  function glyph(name, size = 18) {
    return `<svg class="phone-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${symbols[name]}</svg>`;
  }

  function tile(name, tone = "blue", size = 20) {
    return `<span class="phone-tile phone-tone-${tone}">${glyph(name, size)}</span>`;
  }

  function spin() {
    return '<span class="phone-spinner phone-tone-blue" aria-hidden="true"></span>';
  }

  function pill(text, tone = "gray", icon = "") {
    return `<span class="pair-pill phone-tone-${tone}">${icon === "dot" ? '<i class="phone-dot"></i>' : icon ? glyph(icon, 13) : ""}${text}</span>`;
  }

  function desktopOff() {
    return `<section class="general-settings-card pair-desktop-intro">
      <div class="desk-intro-copy">
        <h2>在手机上接续电脑任务</h2>
        <p>查看任务进度，回复问题、批准操作，或随手发起新任务。任务继续在这台电脑上运行。</p>
        <div class="desk-privacy">${glyph("shield", 17)}<span>设备直连，无需注册账号，数据留在自己的设备之间。</span></div>
      </div>
      <div class="desk-intro-art" aria-hidden="true">${tile("computer", "blue", 35)}<span class="device-link">${glyph("link", 18)}</span>${tile("phone", "blue", 29)}</div>
    </section>
    <section class="general-settings-card desk-pair-steps">
      <h3>如何配对</h3>
      <ol>
        <li>${tile("scan", "blue", 20)}<div><strong>用手机扫码</strong><p>开启后，Clef 会显示一次性二维码，10 分钟内有效。</p></div></li>
        <li>${tile("shield", "blue", 20)}<div><strong>在电脑上核对</strong><p>对照两端的 6 位数字，并在电脑上点「允许」。</p></div></li>
        <li>${tile("phone", "blue", 20)}<div><strong>在手机上打开 Clef</strong><p>配对后的设备可随时在这里管理和移除。</p></div></li>
      </ol>
    </section>`;
  }

  function desktopStarting() {
    return `<section class="general-settings-card desk-pair-card">
      <div class="pair-card-head"><div><h2>配对新设备</h2><p>开启后，可以用手机相机扫描二维码。</p></div></div>
      <div class="desk-starting-content">
        <div class="desk-starting-graphic" aria-hidden="true">${tile("qr", "blue", 41)}</div>
        <div class="desk-starting-copy"><h3>正在准备配对二维码</h3><p>Clef 正在检测局域网和组网入口。</p>
          <ol aria-label="开启进度">
            <li class="ready">${glyph("check", 15)} 手机协同已启动</li>
            <li class="current">${spin()} 检测可用地址</li>
            <li><i class="progress-ring"></i> 生成配对二维码</li>
          </ol>
        </div>
      </div>
    </section>`;
  }

  root.innerHTML = `<div class="sp-hero"><div><h2>手机协同</h2><p>在手机上查看进度、处理需要你参与的事项，并继续这台电脑上的会话。</p></div></div>
    <div class="phone-config">正在读取手机协同设置…</div>
    <section class="pair-device-section hidden" aria-label="已配对设备"></section>
    <dialog class="cli-install-dialog pair-dialog" aria-labelledby="pair-dialog-title"></dialog>`;
  const config = root.querySelector(".phone-config");
  const list = root.querySelector(".pair-device-section");
  const dialog = root.querySelector(".pair-dialog");
  const endpoint = "/api/phone";
  let snapshot, configKey, pollTimer, clockTimer, saving = false, revision = 0;
  let menuId, editId, newId, verifying;
  const notified = new Set();

  function activation({ enabled, starting, computerName }) {
    const machine = computerName ? `「${esc(computerName)}」` : "这台电脑";
    return `<label class="pair-enable general-settings-card general-setting-row">
      <span><strong>启用手机协同</strong><small>${enabled && !starting ? `允许配对设备连接${machine}。` : `为${machine}开启手机配对入口。`}</small></span>
      <span class="pair-enable-controls">
        ${starting ? `${spin()}<b>开启中</b>` : `<b class="${enabled ? "is-on" : ""}">${enabled ? "已开启" : "已关闭"}</b>`}
        <input type="checkbox" id="phone-enable" class="ios-switch" aria-label="启用手机协同" ${enabled || starting ? "checked" : ""} ${starting ? "disabled" : ""}>
      </span>
    </label>`;
  }

  function codeGraphic(url) {
    const qr = window.qrcode(0, "M");
    qr.addData(url);
    qr.make();
    return qr.createSvgTag({ scalable: true, title: "手机配对二维码" });
  }

  function pairingCard({ entry, entries, pairing }, pending) {
    const lan = entry.lanOnly;
    const other = entries.find(item => item.kind !== entry.kind);
    const hint = lan
      ? `<p><strong>${glyph("wifi", 15)} 仅限同一 Wi-Fi</strong><span>请让手机与电脑连接同一个 Wi-Fi。</span></p>`
      : `<p>手机加入同一${entry.label === "Tailscale MagicDNS" ? " Tailscale 网络" : "组网"}后，在家或外出都可连接。</p>`;
    const guide = lan && !other;
    const switchText = guide ? "组网引导" : lan ? "改用组网地址" : "改用局域网地址";
    return `<section class="general-settings-card desk-pair-card">
      <header class="pair-card-head">
        <div><h2>配对新设备</h2><p>用手机相机扫码，然后在电脑上核对 6 位数字。</p></div>
        <div class="pair-card-actions">
          ${pending ? pill("正在核对", "amber", "dot") : `<span class="pair-timer">${glyph("clock", 15)} 剩余 <time></time></span>`}
          <button type="button" class="copy-btn pair-desk-button" data-phone="refresh-code">${glyph("refresh", 15)}刷新二维码</button>
        </div>
      </header>
      <div class="desk-pair-body">
        <figure class="desk-qr">
          <div class="qr-border">${codeGraphic(pairing.url)}</div>
          <figcaption>10 分钟有效 · 一次性使用</figcaption>
        </figure>
        <div class="desk-entry">
          <div class="entry-head"><strong>当前入口</strong>${pill(esc(entry.label), lan ? "gray" : "green", lan ? "wifi" : "link")}</div>
          <div class="entry-address">${glyph("link", 16)}<code>${esc(entry.url)}</code></div>
          <div class="entry-hint${lan ? " lan" : ""}">${hint}
            ${other || guide ? `<button type="button" class="pair-inline pair-desk-button" data-phone="${guide ? "guide" : "set-entry"}" ${guide ? 'aria-expanded="false"' : `data-kind="${esc(other.kind)}" title="切换后，已配对的设备需重新扫码"`}>${switchText}${glyph("arrow-right", 15)}</button>` : ""}
          </div>
          ${guide ? `<p class="mesh-guide-text">外出时可在两端安装并接入同一组网，例如 Tailscale、蒲公英或 ZeroTier。<span hidden>接入后，在这里改用组网地址，重新扫码配对。</span></p>` : ""}
          <label class="entry-permission"><input type="checkbox" id="phone-readonly" ${pairing.readOnly ? "checked" : ""}>
            <span><strong>只读配对</strong><small>本次配对的手机仅可查看任务和会话。</small></span></label>
        </div>
      </div>
    </section>`;
  }

  const pad = n => String(n).padStart(2, "0");
  function lastOnline(ms) {
    if (!ms) return "—";
    const date = new Date(ms), today = new Date(Date.now()), yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const day = date.toDateString() === today.toDateString() ? "今天"
      : date.toDateString() === yesterday.toDateString() ? "昨天" : `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
    return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function deviceActions({ id, name, readOnly }) {
    if (editId === id) return `<button type="button" class="copy-btn pair-desk-button" data-phone="cancel-rename">取消</button><button type="button" class="send-btn pair-desk-button" data-phone="rename">保存</button>`;
    const expanded = menuId === id;
    return `<div class="device-menu-anchor">
      <button type="button" class="icon-btn device-more" data-phone="more" aria-label="${esc(name)}的设备操作" aria-haspopup="menu" aria-expanded="${expanded}">${glyph("more")}</button>
      ${expanded ? `<div class="meta-more-menu device-menu" role="menu" aria-label="设备操作">
        <button type="button" class="meta-menu-item" role="menuitem" data-phone="edit">${glyph("edit", 15)} 重命名</button>
        <button type="button" class="meta-menu-item" role="menuitem" data-phone="set-permission">${glyph(readOnly ? "shield" : "lock", 15)} ${readOnly ? "改为完整权限" : "改为只读"}</button>
        <button type="button" class="meta-menu-item danger" role="menuitem" data-phone="confirm-remove">${glyph("trash", 15)} 移除设备</button>
      </div>` : ""}
    </div>`;
  }

  function deviceRow(device) {
    const { id, name, browser, readOnly, online, lastSeenAt } = device;
    return `<tr data-id="${esc(id)}" class="${[newId, menuId, editId].includes(id) ? "new-device" : ""}">
      <td><div class="table-device">${tile("phone", online ? "blue" : "gray")}<div>
        ${editId === id ? `<input type="text" class="device-name-input" aria-label="设备名称" value="${esc(name)}">` : `<strong>${esc(name)}</strong>`}
        <small>${esc(browser)}</small></div></div></td>
      <td>${readOnly ? pill("只读", "gray", "lock") : "完整权限"}</td>
      <td><span class="device-presence ${online ? "online" : "offline"}"><i class="phone-dot"></i>${online ? "当前在线" : "已离线"}</span></td>
      <td><time>${lastOnline(lastSeenAt)}</time></td>
      <td class="device-row-actions">${deviceActions(device)}</td>
    </tr>`;
  }

  function renderDevices() {
    const devices = snapshot.devices;
    syncMarkup(list, `<div class="general-settings-card desk-device-card">
      <div class="desk-device-head"><h2>已配对设备</h2><span>${devices.length} 台</span></div>
      <table class="desk-device-table">
        <colgroup><col class="device-col-name"><col class="device-col-perm"><col class="device-col-state"><col class="device-col-last"><col class="device-col-action"></colgroup>
        <thead><tr><th scope="col">设备</th><th scope="col">权限</th><th scope="col">连接状态</th><th scope="col">最后在线</th><th scope="col">操作</th></tr></thead>
        <tbody>${devices.map(deviceRow).join("")}</tbody>
      </table>
    </div>
    <p class="device-expiry">${glyph("info", 15)} 设备 30 天未用会自动失效。移除设备会立即断开连接。</p>`);
  }


  function showDialog({ icon, title, description, body = "", actions }) {
    dialog.classList.toggle("verify", Boolean(verifying));
    dialog.innerHTML = `<header class="cli-dialog-head">${icon}<div><h2 id="pair-dialog-title" tabindex="-1" autofocus>${title}</h2><p>${description}</p></div></header>
      ${body}<footer class="cli-dialog-footer pair-dialog-actions">${actions}</footer>`;
    dialog.showModal();
  }

  function confirmRemoval(device) {
    showDialog({
      icon: tile("trash", "red", 23),
      title: `移除「${esc(device.name)}」？`,
      description: "这台手机会立即断开。再次使用时需重新扫码配对。",
      actions: `<button class="copy-btn pair-desk-button" data-phone="cancel-remove">取消</button>
        <button class="send-btn pair-desk-button pair-danger" data-phone="remove" data-id="${esc(device.id)}">移除设备</button>`,
    });
  }

  function verify(request) {
    verifying = request;
    const digits = Array.from(request.verifyCode, digit => `<span aria-hidden="true">${esc(digit)}</span>`).join("");
    showDialog({
      icon: tile("shield", "blue", 23),
      title: "核对配对数字",
      description: "请确认手机显示的是同一组 6 位数字。",
      body: `<div class="cli-dialog-body pair-dialog-code">
        <div class="verify-digits" aria-label="核对数字 ${esc(request.verifyCode)}">${digits}</div>
        <dl class="pair-request-data">
          <div><dt>设备型号</dt><dd>${esc(request.deviceName)}</dd></div>
          <div><dt>浏览器</dt><dd>${esc(request.browser)}</dd></div>
          <div><dt>权限</dt><dd>${request.readOnly ? "只读" : "完整权限"}</dd></div>
        </dl>
        <p class="pair-verify-hint">${glyph("info", 15)} 只有你在电脑上允许后，手机才会连接。</p>
      </div>`,
      actions: `<button class="copy-btn pair-desk-button" data-phone="deny">拒绝</button>
        <button class="send-btn pair-desk-button" data-phone="approve">允许</button>`,
    });
  }

  function tick() {
    if (verifying && verifying.expiresAt <= Date.now()) {
      dialog.close();
      verifying = null;
      void refresh();
    }
    const time = config.querySelector(".pair-timer time");
    if (!time || root.closest(".hidden")) return;
    const seconds = Math.max(0, Math.ceil((snapshot.pairing.expiresAt - Date.now()) / 1000));
    time.textContent = `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
    if (!seconds && config.querySelector(".qr-border svg")) config.querySelector(".qr-border").textContent = "二维码已过期";
  }

  function render(data) {
    const { enabled, starting, computerName, pairing, entry, entries } = data;
    const pending = data.pending?.some(request => request.expiresAt > Date.now());
    const key = JSON.stringify([enabled, starting, computerName, entry, entries, pairing, pending]);
    if (key !== configKey) {
      config.innerHTML = activation(data) + (starting ? desktopStarting() : enabled ? pairingCard(data, pending) : desktopOff());
      configKey = key;
    }
    list.classList.toggle("hidden", !enabled || starting);
    if (enabled && !starting) renderDevices();
    tick();
  }

  async function handlePending(target) {
    const pending = (snapshot.pending || []).filter(request => request.expiresAt > Date.now());
    const hasRequest = id => pending.some(request => request.requestId === id);
    for (const id of notified) if (!hasRequest(id)) notified.delete(id);
    if (verifying && (!hasRequest(verifying.requestId) || (target && verifying.requestId !== target))) {
      dialog.close();
      verifying = null;
    }
    if (target && root.closest(".hidden")) open();
    if (!pending.length || (verifying && pending.length === 1)) return;
    const current = revision;
    const active = target || ((await desktopCall("getWindowState"))?.foreground ?? foreground());
    if (current !== revision) return;
    if (!active) {
      for (const { requestId, deviceName } of pending) {
        if (notified.has(requestId) || verifying?.requestId === requestId) continue;
        notified.add(requestId);
        void desktopCall("notifyPairing", { requestId, deviceName });
      }
      return;
    }
    const request = target ? pending.find(item => item.requestId === target) : pending[0];
    if (dialog.open || !request || request.expiresAt <= Date.now()) return;
    if (root.closest(".hidden")) open();
    verify(request);
  }

  function accept(data, target) {
    snapshot = data;
    if (!data.enabled) menuId = editId = newId = null;
    render(data);
    if (data.enabled && !clockTimer) clockTimer = setInterval(tick, 1000);
    if (!data.enabled) { clearInterval(clockTimer); clockTimer = null; }
    void handlePending(target);
  }

  function poll() {
    clearTimeout(pollTimer);
    if (snapshot?.enabled || snapshot?.starting) pollTimer = setTimeout(refresh, snapshot.starting ? 750 : 3000);
  }

  // A poll started before a POST must not overwrite its newer snapshot.
  async function refresh(target) {
    if (saving) return;
    const current = ++revision;
    try {
      const response = await fetch(endpoint, { cache: "no-store", headers: { "X-Bridge-Token": token } });
      const data = await response.json();
      if (current !== revision) return;
      if (!response.ok || !data.ok) throw new Error(data.error || "读取手机协同设置失败");
      accept(data, target);
    } catch (error) {
      if (!snapshot) config.textContent = error.message;
    } finally {
      if (current === revision) poll();
    }
  }

  async function change(action, fields = {}, message) {
    if (saving) return;
    saving = true;
    ++revision;
    clearTimeout(pollTimer);
    if (action === "enable") render({ ...snapshot, starting: true });
    try {
      const data = await post(endpoint, { action, ...fields });
      if (action === "rename") editId = null;
      if (action === "approve") newId = data.devices[0].id;
      else newId = null;
      if (dialog.open) { dialog.close(); verifying = null; }
      accept(data);
      if (message) {
        feedback(message);
        document.getElementById("desktop-feedback").insertAdjacentHTML("afterbegin", action === "deny" ? tile("close", "gray", 16) : tile("check", "green", 16));
      }
    } catch (error) {
      configKey = null;
      render(snapshot);
      feedback(error.message);
    } finally {
      saving = false;
      poll();
    }
  }

  root.addEventListener("change", ({ target }) => {
    if (target.id === "phone-enable") void change(target.checked ? "enable" : "disable");
    if (target.id === "phone-readonly") void change("set-readonly", { readOnly: target.checked });
  });

  root.addEventListener("click", event => {
    const button = event.target.closest("[data-phone]");
    if (!button) return;
    const action = button.dataset.phone;
    const deviceId = button.closest("[data-id]")?.dataset.id;
    const device = snapshot.devices?.find(item => item.id === deviceId);
    if (action === "refresh-code") return change(action, {}, "二维码已刷新。");
    if (action === "set-entry") {
      const kind = button.dataset.kind;
      return change(action, { kind }, `已改用${kind === "lan" ? "局域网" : "组网"}地址，二维码已刷新。`);
    }
    if (action === "guide") {
      const text = config.querySelector(".mesh-guide-text span");
      text.hidden = !text.hidden;
      button.setAttribute("aria-expanded", String(!text.hidden));
      return;
    }
    if (action === "approve" || action === "deny") {
      const { requestId, deviceName } = verifying;
      return change(action, { requestId }, action === "approve" ? `已允许 ${deviceName} 配对。设备已加入列表。` : `已拒绝 ${deviceName} 的配对请求。二维码已刷新。`);
    }
    if (action === "more") {
      menuId = menuId === deviceId ? null : deviceId;
      newId = null;
      renderDevices();
      return;
    }
    menuId = null;
    if (action === "edit" || action === "cancel-rename") {
      editId = action === "edit" ? deviceId : null;
      renderDevices();
      list.querySelector(".device-name-input")?.select();
    }
    if (action === "rename") {
      const name = list.querySelector(".device-name-input").value.trim();
      return change(action, { deviceId, name });
    }
    if (action === "set-permission") return change(action, { deviceId, readOnly: !device.readOnly });
    if (action === "confirm-remove") { renderDevices(); confirmRemoval(device); }
    if (action === "cancel-remove") dialog.close();
    if (action === "remove") return change(action, { deviceId });
  });

  document.addEventListener("click", event => {
    if (!menuId || event.target.closest(".device-menu-anchor")) return;
    menuId = null;
    renderDevices();
  });
  root.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Escape" && dialog.open) {
      event.stopPropagation();
      if (verifying) event.preventDefault();
    } else if (event.key === "Escape" && menuId) {
      event.stopPropagation();
      menuId = null;
      renderDevices();
    } else if (event.target.matches(".device-name-input") && ["Enter", "Escape"].includes(event.key)) {
      event.stopPropagation();
      list.querySelector(event.key === "Enter" ? '[data-phone="rename"]' : '[data-phone="cancel-rename"]').click();
    }
  });

  window.__agentBridgePairing = requestId => refresh(requestId);
  void refresh();
  return { refresh };
};
