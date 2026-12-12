(() => {
  const { api, esc, go, icon } = ClefMobile;
  const ua = navigator.userAgent;
  const chrome = /CriOS|Chrome/.test(ua);
  const android = /Android/.test(ua);
  const logo = '<img src="/m/icons/icon-180.png" alt="">';
  const tile = (name, tone) => `<span class="tile tone-${tone}">${icon(name)}</span>`;
  const hint = (text) => `<p class="pair-hint">${icon("info")}${text}</p>`;
  const header = (context = "设备配对") => `<header class="pair-top"><strong>${logo} Clef</strong>${context}</header>`;

  function deviceName() {
    if (/iPhone/.test(ua)) return "iPhone";
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
    if (android) return ua.match(/Android [^;)]*;\s*([^;)]+?)(?: Build\/|[;)])/)?.[1].replace(/^K$/, "Android") || "Android";
    return /Macintosh/.test(ua) ? "Mac" : "手机";
  }

  function intro(done) {
    const tone = done ? "ok" : "info";
    return `<div class="pair-intro">
      <div class="pair-art tone-${tone}" aria-hidden="true">
        ${tile("computer", tone)}<div>${tile(done ? "check" : "link", tone)}</div>${tile("phone", tone)}
      </div>
      <h1>${done ? "配对成功" : "等待电脑确认"}</h1>
      <p>${done ? "手机已就绪，可以接续电脑上的任务。" : "核对两端的数字，再在电脑上点「允许」。"}</p>
    </div>`;
  }

  function host({ computerName, entry, device }) {
    const lan = entry?.kind === "lan";
    const connection = lan ? "局域网" : "组网";
    const permission = device?.readOnly ? "只读" : "完整权限";
    const method = lan ? "通过局域网配对" : "通过 Tailscale 组网配对";
    return `<div class="card pair-host">
      ${tile("computer", device ? "ok" : "muted")}
      <div><strong>${esc(computerName || location.hostname)}</strong>
      <small>${device ? `${connection}连接 · ${permission}` : entry ? method : esc(location.host)}</small></div>
      ${device ? icon("check") : ""}
    </div>`;
  }

  function waiting({ verifyCode, ...computer }) {
    return `${header()}<main class="pair-flow">
      ${intro(false)}
      <section class="pair-code card">
        <span>核对数字</span>
        <div class="pair-digits" aria-label="核对数字 ${esc(verifyCode)}">${[...verifyCode].map(digit => `<span aria-hidden="true">${esc(digit)}</span>`).join("")}</div>
        <div role="status"><i class="spinner"></i>正在等待电脑允许</div>
      </section>
      ${host(computer)}
      ${hint("如果电脑没有显示请求，请打开「设置 → 手机协同」。")}
    </main>`;
  }

  function success() {
    return `${header()}<main class="pair-flow">
      ${intro(true)}
      ${host(ClefMobile.me)}
      <div class="pair-prompt">${logo}<div><strong>下次从主屏幕打开</strong><p>把 Clef 添加到主屏幕，一点即可进入任务列表。</p></div></div>
      <div class="pair-actions">
        <button class="button primary" data-pair="install">${icon("add-home")}添加到主屏幕</button>
        <button class="button quiet" data-pair="enter">直接进入 Clef</button>
      </div>
    </main>`;
  }

  function install() {
    const browser = chrome ? "Chrome" : "Safari";
    const address = esc(new URL(ClefMobile.me.entry.url).host);
    const start = android ? "点地址栏右侧的菜单图标" : chrome ? "点地址栏右侧的共享图标" : "打开页面菜单，点「共享」";
    return `<header class="pair-top with-back">
      <button class="icon-button" aria-label="返回" data-pair="success">${icon("back")}</button>
      <strong>设备配对</strong>${browser}
    </header>
    <main class="pair-install">
      <header><div><h1>添加到主屏幕</h1><p>请在完成配对的 ${browser} 中操作。<br>下次点 Clef 图标即可进入。</p></div>${logo}</header>
      <ol>
        <li class="card"><b>1</b><div>
          <h2>${start}</h2>
          ${chrome ? "" : "<p>如工具栏已显示共享图标，可直接点它。</p>"}
          <div class="pair-example" aria-hidden="true">
            ${icon(chrome ? "globe" : "more")}<span>${address}</span>${chrome ? "" : icon("arrow-right")}
            <i class="tone-info">${icon(android ? "more" : "share")}</i>
          </div>
        </div></li>
        <li class="card"><b>2</b><div>
          <h2>选择「添加到主屏幕」</h2>
          <div class="pair-example tone-info" aria-hidden="true">${icon("add-home")}<strong>添加到主屏幕</strong>${icon("right")}</div>
        </div></li>
        <li class="card"><b>3</b><div>
          <h2>${chrome ? "确认名称，点「添加」" : "确认以网页 App 打开"}</h2>
          ${chrome ? "" : "<p>保持「作为网页 App 打开」开启，再点「添加」。</p>"}
          <div class="pair-example" aria-hidden="true">${logo}<strong>Clef</strong>${chrome ? "" : "<i></i>"}<b>添加</b></div>
        </div></li>
      </ol>
      <div class="pair-actions"><button class="button primary" data-pair="enter">${icon("arrow-right")}进入 Clef</button></div>
    </main>`;
  }

  function recovery(reason, computer = localStorage.getItem("clef.computer")) {
    const name = esc(computer || location.hostname);
    const changed = reason === "entry_changed";
    const errors = {
      unpaired: ["scan", "info", "扫描二维码配对", "用手机相机扫描电脑上的 Clef 配对二维码。", "打开配对链接，再核对两端的 6 位数字。"],
      expired: ["clock", "warn", "配对码已过期", "二维码 10 分钟内有效。刷新二维码后可以继续。", "点「刷新二维码」，再用手机相机扫码。"],
      denied: ["close", "danger", "电脑已拒绝配对", `「${name}」拒绝了这次请求。`, "扫描新的二维码，并在电脑上确认允许。"],
      revoked: ["disconnect", "muted", "此设备已被移除", `这台手机与「${name}」的配对已解除。`, "用手机相机扫码，在电脑上重新允许配对。"],
      entry_changed: ["link", "warn", "重新扫码配对", `「${name}」已换用新入口，请重新扫码。`, "用手机相机扫描新码，再核对两端的 6 位数字。"],
    };
    const [symbol, tone, title, description, next] = errors[reason];
    return `${header(changed || reason === "revoked" ? "" : "设备配对")}
      <main class="pair-flow pair-recovery">
        <div class="pair-intro">${tile(symbol, tone)}<h1>${title}</h1><p>${description}</p></div>
        <ol class="card">
          <li class="list-row">${tile("computer", "muted")}<div><strong>回到电脑上的 Clef</strong><p>打开「设置 → 手机协同」。</p></div></li>
          <li class="list-row">${tile("scan", "info")}<div><strong>扫描当前二维码</strong><p>${next}</p></div></li>
        </ol>
        ${changed ? hint("配对后，可把新入口重新添加到主屏幕。") : ""}
      </main>`;
  }

  let timer;
  async function request(el, code) {
    el.innerHTML = `${header()}<p class="boot-state" role="status"><i class="spinner"></i>正在发起配对请求…</p>`;
    let result;
    try {
      result = await api("/pair/start", { method: "POST", body: { code, deviceName: deviceName() } });
    } catch (error) {
      if (!el.isConnected) return;
      const expired = ["expired", "used"].includes(error.code);
      el.innerHTML = recovery(expired ? "expired" : "unpaired");
      if (!expired) ClefMobile.banner({ tone: "danger", text: "无法发起配对，请确认电脑已开启手机协同。" });
      return;
    }
    if (!el.isConnected) return;
    el.innerHTML = waiting(result);
    async function poll() {
      try {
        const { status } = await api("/pair/status?requestId=" + encodeURIComponent(result.requestId));
        if (!el.isConnected) return;
        if (status === "approved") {
          await api("/me");
          if (el.isConnected) el.innerHTML = success();
          return;
        }
        if (status !== "pending") {
          el.innerHTML = recovery(status, result.computerName);
          return;
        }
      } catch {
        if (!el.isConnected) return;
        if (Date.now() >= result.expiresAt) {
          el.innerHTML = recovery("expired");
          return;
        }
      }
      timer = setTimeout(poll, 1000);
    }
    timer = setTimeout(poll, 1000);
  }

  ClefMobile.registerPage("pair", {
    mount(el, { reason = "unpaired", code }) {
      el.onclick = (event) => {
        const action = event.target.closest("button")?.dataset.pair;
        if (action === "install") el.innerHTML = install();
        if (action === "success") el.innerHTML = success();
        if (action === "enter") go("#/");
      };
      if (code) void request(el, code);
      else el.innerHTML = ClefMobile.me ? success() : recovery(reason);
    },
    unmount() { clearTimeout(timer); },
  });
})();
