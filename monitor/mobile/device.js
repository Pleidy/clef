(() => {
  const M = ClefMobile;
  const { icon, esc } = M;

  function reminder(key, name, description, supported = true) {
    const checked = supported && localStorage.getItem("clef." + key) !== "off";
    return `<div class="list-row">
      <span class="tile ${checked ? "tone-info" : "tone-muted"}">${icon(key === "banner" ? "bell" : key)}</span>
      <div><strong>${name}</strong><p>${description}</p></div>
      <button class="switch" role="switch" aria-label="${name}" data-setting="${key}" aria-checked="${checked}" ${supported ? "" : "disabled"}></button>
    </div>`;
  }

  function disconnect() {
    const body = document.createElement("div");
    body.className = "device-confirm";
    body.innerHTML = `<span class="tile tone-danger">${icon("disconnect")}</span>
      <p>这台手机将从「${esc(M.me.computerName)}」的设备列表移除。再次使用时需重新扫码。</p>
      <div><button class="button">取消</button><button class="button danger">断开配对</button></div>`;
    const close = M.sheet({ title: "断开与电脑的配对？", body });
    const [cancel, confirm] = body.querySelectorAll("button");
    cancel.onclick = close;
    confirm.onclick = async () => {
      confirm.disabled = true;
      try {
        await M.api("/me/disconnect", { method: "POST" });
      } catch (error) {
        close();
        if (M.me) M.banner({ tone: "danger", text: "断开配对失败，请检查连接后重试。" });
      }
    };
  }

  M.registerPage("device", {
    mount(el) {
      const { device, computerName, entry } = M.me;
      const lan = entry.kind === "lan", vibrate = typeof navigator.vibrate === "function";
      el.innerHTML = `<header class="pair-top with-back">
          <button class="icon-button" aria-label="返回">${icon("back")}</button><strong>我的设备</strong>
        </header>
        <main class="device-content">
          <section class="card device-identity">
            <header><span class="tile tone-info">${icon("computer")}</span>
              <div>当前电脑<h1>${esc(computerName)}</h1></div></header>
            <dl>
              <div><dt>连接方式</dt>
                <dd><strong>${lan ? "局域网" : "组网"}</strong><small>${esc(lan ? new URL(entry.url).host : entry.label)}</small></dd></div>
              <div><dt>本机权限</dt>
                <dd><strong>${device.readOnly ? icon("lock") + " 只读" : "完整权限"}</strong>
                  <small>${device.readOnly ? "可查看任务和会话" : "可查看、回复、批准和发起任务"}</small></dd></div>
            </dl>
          </section>
          <section class="device-reminders">
            <header><h2>提醒</h2><p>页面打开时，收到新的「需要你」事项就提醒。</p></header>
            <div class="card">
              ${reminder("banner", "页内横幅", "在页面顶部显示新事项")}
              ${reminder("vibrate", "振动", vibrate ? "收到新事项时振动一次" : "当前浏览器不支持网页振动", vibrate)}
            </div>
          </section>
          <button class="card list-row device-disconnect">${icon("disconnect")}<span>断开配对</span>${icon("right")}</button>
        </main>`;
      el.querySelector(".icon-button").onclick = M.back;
      el.querySelector(".device-disconnect").onclick = disconnect;
      for (const button of el.querySelectorAll(".switch")) {
        button.onclick = () => {
          const on = button.getAttribute("aria-checked") !== "true";
          localStorage.setItem("clef." + button.dataset.setting, on ? "on" : "off");
          button.setAttribute("aria-checked", String(on));
          button.parentElement.querySelector(".tile").className = "tile " + (on ? "tone-info" : "tone-muted");
        };
      }
    },
  });
})();
