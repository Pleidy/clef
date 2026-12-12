# 手机协同 P1 构建契约（5 个子会话共用）

方案：[mobile-companion-plan.md](./mobile-companion-plan.md)。设计图（唯一视觉依据）：`docs/design/mobile/`，总览 `00-overview.png`，分组 `chat/`、`home/`、`pairing/`，各组 README 写明每张图的含义。

本文件是 5 个子会话之间的接口约定。实现时如发现契约有缺口，按最小扩展补齐，并在最终汇报的「契约变更」一节逐条列出；不得删改已有字段的含义。

## 0. 文件归属（只改自己名下的文件）

| 任务 | 独占文件 |
|---|---|
| T1 后端 | `core/phone-pairing.mjs`（新）、`monitor/mobile-server.mjs`（新）、`monitor/server.mjs`（只加挂载代码和导出）、`tests/phone-pairing-selftest.mjs`（新） |
| T2 电脑端 | `monitor/phone-settings.js` / `.css`（新）、`monitor/vendor/qrcode*.js` + LICENSE（新）、`monitor/index.html`（设置导航与面板容器、引入新文件）、`monitor/app.js`（只改设置 tabs 数组和最少的挂载调用）、`desktop/Sources/main.swift`（配对通知）、`tests/phone-settings-ui-selftest.mjs`（新） |
| T3 手机外壳 | `monitor/mobile/index.html`、`manifest.webmanifest`、`icons/`、`shell.js`、`base.css`、`pairing.js`、`pairing.css`、`device.js`、`tests/mobile-shell-selftest.mjs`（新） |
| T4 首页与任务 | `monitor/mobile/home.js`、`home.css`、`task.js`、`new-task.js`、`tests/mobile-home-selftest.mjs`（新） |
| T5 会话页 | `monitor/mobile/session.js`、`session.css`、`tests/mobile-session-selftest.mjs`（新） |

`monitor/mobile/index.html` 由 T3 一次性写好，按下列顺序引入全部文件（T4、T5 不改 index.html）：

```
/m/shared/turn-content.css  /m/shared/attachments.css  base.css  pairing.css  home.css  session.css
/m/shared/vendor/prism.min.js  /m/shared/turn-content.js  /m/shared/attachments.js
shell.js  pairing.js  device.js  home.js  task.js  new-task.js  session.js
```

文件尚未存在时，T3 先放一个只调用 `ClefMobile.registerPage` 的空壳占位，T4、T5 直接覆盖。

## 1. 端口与地址（T1）

- 手机端口默认 `43918`（环境变量 `CLEF_PHONE_PORT` 可改），只在「设置 → 手机协同」开启后监听，监听在当前入口对应网卡上。`127.0.0.1:43917` 及其鉴权一律不变。
- 入口只有一个：有 Tailscale 时优先 MagicDNS 主机名（`tailscale status --json` 的 `Self.DNSName`），其次组网 IP（100.64/10 等）；否则局域网 IPv4，并标注「仅限同一 Wi-Fi」。电脑端可手动切换入口，切换后旧配对凭据作废（凭据绑定 host）。
- 设置存 `settings.json` 的 `phone: { enabled, entryKind: "tailnet"|"lan", entryHost }`；设备存 `$STATE_DIR/phone-devices.json`，只存凭据 SHA-256。

## 2. 配对生命周期（T1）

- 配对码：随机 ≥128 bit，10 分钟过期，扫码成功发起请求后立即作废。二维码内容：`http://<entryHost>:<port>/m/pair?c=<code>`。
- 核对数字：每个请求生成 6 位数字，手机和电脑显示同一串；电脑点「允许」才颁发凭据。请求 2 分钟内未处理即过期。
- 凭据：Cookie `clef_device=<token>`，`HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`。30 天未使用自动失效，每次使用续期。移除设备后立即失效，并断开该设备所有 SSE 连接。
- 只读设备：只能 GET；任何写接口返回 `403 {ok:false, code:"read_only"}`。

## 3. 电脑端接口（43917，沿用现有 bridge token 和 Origin 校验；T1 实现，T2 调用）

`GET /api/phone` →
```json
{ "ok": true, "enabled": true, "starting": false, "port": 43918, "computerName": "工作室 MacBook Pro",
  "entry": { "kind": "tailnet", "host": "my-mac.tailnet.ts.net", "url": "http://my-mac.tailnet.ts.net:43918", "label": "Tailscale MagicDNS", "lanOnly": false },
  "entries": [ { "kind": "lan", "host": "192.168.1.32", "url": "...", "label": "局域网", "lanOnly": true } ],
  "pairing": { "url": "http://…/m/pair?c=…", "expiresAt": 0, "readOnly": false },
  "pending": [ { "requestId": "…", "deviceName": "iPhone 14", "browser": "Safari", "verifyCode": "482716", "requestedAt": 0, "expiresAt": 0 } ],
  "devices": [ { "id": "…", "name": "iPhone 14", "browser": "Safari", "readOnly": false, "online": true, "lastSeenAt": 0, "pairedAt": 0 } ] }
```
关闭时 `enabled:false`，其余字段可为空。

`POST /api/phone {action, ...}`，`action` 取值：`enable`、`disable`、`refresh-code`、`set-entry {kind}`、`set-readonly {readOnly}`（作用于当前二维码）、`approve {requestId}`、`deny {requestId}`、`rename {deviceId, name}`、`set-permission {deviceId, readOnly}`、`remove {deviceId}`。返回同 `GET /api/phone` 的完整快照。

## 4. 手机端接口（43918；T1 实现，T3–T5 调用）

所有手机端请求都校验 Host 等于当前入口 `host:port`；写请求还校验 Origin。

| 路径 | 说明 |
|---|---|
| `GET /m/`、`/m/pair`、`/m/<file>` | 静态文件，来自 `monitor/mobile/`；无需凭据 |
| `GET /m/shared/<file>` | 白名单映射到 `monitor/` 下的 `turn-content.js/.css`、`attachments.js/.css`、`vendor/prism.min.js` |
| `POST /m/api/pair/start {code, deviceName}` | → `{ok, requestId, verifyCode, expiresAt}`；失败 `code`: `expired` / `used` / `disabled` |
| `GET /m/api/pair/status?requestId=` | → `{ok, status: "pending"\|"approved"\|"denied"\|"expired"}`；`approved` 的那次响应里下发 Cookie |
| `GET /m/api/me` | → `{ok, device:{id,name,readOnly,pairedAt,lastSeenAt}, computerName, entry:{kind,host,url,label}}`；未配对 `401 {code:"unpaired"}`，被移除 `401 {code:"revoked"}`，过期 `401 {code:"expired"}`，入口已切换 `421 {code:"entry_changed"}` |
| `POST /m/api/me/disconnect` | 手机主动断开配对（撤销自身凭据） |
| `/m/api/<rest>` | 校验凭据后转发到同进程主服务的 `/api/<rest>`，与桌面端返回体完全一致 |

转发白名单：
- GET：`status`、`sessions`、`session`、`stream`（SSE）、`image`、`native-image`、`models`、`providers`、`quota`、`project-info`；
- POST：`sessions/command`、`reply`、`queue`、`queue/remove`、`interrupt`、`attachments`、`session/resolve-waiting`、`run/reopen`、`start`。
- `sessions/command` 只放行会话内操作（发送、续接、回答、批准、停止、队列、标记完成、重新打开、新建会话等），拒绝删除、终端、设置、项目转换、导出。

不在白名单的路径一律 404。

## 5. 手机前端外壳 API（T3 提供，T4、T5 使用）

`window.ClefMobile`：
- `api(path, {method, body})`：自动加 `/m/api` 前缀，JSON 收发；遇 401、421 时交给外壳跳转到对应页。
- `stream(params, onEvent) → close()`：基于 `/m/api/stream` 的 EventSource，断线自动重连，并更新连接状态。
- `connection`：取值 `connected | reconnecting | offline | entry_changed`；`onConnection(fn)` 订阅变化。
- `me`：`/m/api/me` 的结果；`me.device.readOnly` 为真时隐藏或禁用所有写操作。
- `registerPage(name, {mount(el, params), unmount()})`、`go(hash)`、`back()`。
  - 路由：`#/`（首页）、`#/live`、`#/history`、`#/task/<runId 或 sessionId>`、`#/new`、`#/session/<sessionId>`、`#/device`、`#/pair`（配对流程）。
- `sheet({title, body, onClose}) → close()`：底部弹层，与设计图一致，带拖拽条和关闭按钮。
- `banner({tone, text, action})`：页内横幅；有新的「需要你」时外壳调用它并振动（`navigator.vibrate`，不支持时静默）。
- `icon(name)`：返回内联 SVG，与 `turn-content.js` 的图标风格一致。
- 工具函数：`esc(str)`、`fmtDuration(ms)`、`fmtClock(ts)`、`providerLabel(id)`、`providerIcon(id)`。

## 6. 设计规格（T3 在 base.css 定义，T4、T5 只用变量）

- 画板 390 × 844 pt；页面左右边距 16；卡片圆角 14；最小触控 44 × 44。
- 字体：系统字体栈，数字与计时用 `ui-monospace`。
- 颜色变量：`--bg`、`--surface`、`--surface-2`、`--line`、`--text`、`--text-2`、`--text-3`、`--brand`（#2563EB 一系）、`--ok`、`--warn`、`--danger`、`--live`。
- 状态色：「需要你」为琥珀色，「进行中」为绿色，「失败」为红色，「已完成」为绿色对勾。
- 支持深色模式（`prefers-color-scheme`），尊重安全区（`env(safe-area-inset-*)`）。

## 7. 测试约定

- 每个任务只跑自己的单测：`node tests/run-regressions.mjs <stage> <file>`。全量回归由主会话统一跑，子会话不要跑全量。
- 一律用临时 `HOME` / `CLEF_HOME`，不碰真实 `~/.clef`、`~/.claude`；不启停 43917，不碰正在运行的 Clef 进程。
- 界面任务：在 390 × 844 下截图，逐张对照对应设计图自查，汇报时附截图路径。
- 不提交 git，不新增 npm 依赖。
