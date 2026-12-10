# Clef UI v7 方案（定稿待确认 · 已采纳 agy 审查意见）

基线：`clef/v1.1-ui-v3` @ `c669e9e`。草图：[ui-v7-mockup.html](ui-v7-mockup.html)（只表达结构；最终尺寸以本文为准）。
改动范围：`monitor/app.js`、`monitor/styles.css`、`monitor/index.html`；`tests/desktop-ui-smoke.mjs`、`tests/fixtures/ui-redesign-demo.mjs`、`tests/run-regressions.mjs`；受影响自测 `ui-v3/v4/v5/v6/v6-hub-selftest`、`desktop-ui-selftest`。§7 为可选项，涉及 `core/`。

---

## 1. 设置 · 执行端重新设计

**现状**：实际生效的是 v5 规则 `242px | 1fr | 200px | 28px | 48px`（styles.css 2243），`.cli-*` 在 1786、2132–2146、2242–2260 三处重复覆盖；表头与内容错位，「详情」「⋯」是两个弱按钮，主按钮把版本号塞进按钮里。

**方案**
- 去掉表头，一行一张圆角卡片：`图标 36 | 名称+说明 | 状态+版本 | 主操作 | 开关`，栅格 `36px minmax(140px,1.1fr) minmax(160px,1fr) auto 36px`；`<900px` 时状态+版本换到第二行（两行堆叠）。
- **状态映射（9 种全覆盖）**

| 状态 | 彩点 | 状态文案 | 版本行 | 主按钮 |
|---|---|---|---|---|
| ok | 绿 | 已授权 | `v0.173.0` / `v0.173.0 → v0.174.0`（有更新时箭头橙色）/ `· 已是最新` / `· 最新版未确认` | 有更新：`更新` |
| unauthenticated | 黄 | 未登录 | 同上 | 有更新：`更新` |
| missing | 灰 | 未安装 | 有最新版本号时 `最新 v0.2.2-rc.5`，否则安装要求（如 `需要 Node ≥ 22.13`） | `安装` |
| version-unmet（CLI） | 黄 | CLI 版本过低 | `v1.2.0 · 需要 ≥ x` | `更新` |
| version-unmet（Node） | 黄 | Node 版本过低 | `Node v20 · 需要 ≥ 22.13` | `查看要求`（打开安装弹窗说明，不走 CLI 更新） |
| warn | 黄 | 暂未确认 | 版本或 `检测超时` | 无 |
| unknown | 灰 | 尚未检测 | `—` | 无 |
| checking | 蓝 + 转圈 | 检测中… | 保持上次 | 无 |
| installing / updating | 蓝 + 转圈 | 安装中… / 更新中… / 重新检测中… | 保持上次 | `查看进度` |

  渠道只能更新但无目标版本号（`latest.canUpdate && !latest.version`）时，主按钮为 `更新`，版本行 `· 可更新`。
- 主按钮固定高 28px、`white-space:nowrap`，版本号只出现在版本行。
- **开关规则（保持现有行为）**：只在 busy（检测/安装/更新中）时禁用。未安装或版本过低且未开启时，开关做弱化样式，点击仍走现有「即时重检 → 仍缺失则弹安装框并 `enableAfter`」流程；已开启但已卸载的执行端开关可正常关闭。
- 「详情」：执行端名称是一个可聚焦的 `<button data-cli-action="detail">`（样式为普通文字）；整行点击同样打开详情，但点击 `button / a / details / summary / input / select` 时不触发。`⋯` 菜单保留 重新检测 / 查看文档。
- 不做「全部更新 (N)」（会引入多确认框队列，收益小）。顶部保留 `↻ 检测全部`。
- 自定义 API Key 服务商用同风格 3 列卡片：`图标 | 名称+地址 | 连接与运行方式 + 详情 ›`，不留空列。
- 保留 `#cli-enabled-summary`（放入副标题）和 `#cli-first-run`。
- 清理三段旧 `.cli-*` 规则，保留详情抽屉和安装弹窗仍在用的 `.cli-mark / .cli-notice / .cli-terminal / .cli-steps / .cli-dialog-*`。

## 2. 中控版面尺寸与节点卡片

**现状**：`hubFlowLayout` 把画布宽度按步数平均分，步数越少每段越宽；`.vr-canvas` 有 `min-width 810/900/1080px`，窗口稍窄就横向滚动；卡片 190×88（运行中 118），标题被 `hubStepTitle` 截到 15 字。

**卡片**
- 尺寸 **176×72**，`padding:7px 10px`；运行中不加高，只换蓝色描边+光晕；完结步骤只换绿色描边。去掉 `.vr-node.running / .is-terminal` 标题的固定高度和色条，去掉浮在卡片上方的 `.vr-node-badge` 角标（状态并入第 1 行和描边颜色）。
- 第 1 行（10.5px）：`编号 · CLI 图标 · CLI 短名（Codex / Claude / Agy / OpenCode / pi / dsh）· 会话标签 · 状态符 · 时间`。状态符：`✓` 完成、`●` 运行中、`!` 待确认、`◷` 排队、`×` 失败，悬停有文字提示；时间 `flex-shrink:0` 靠右，名称与标签可省略号收缩，保证不溢出。
- 第 2–3 行（12px，行高 15.5px）：标题。渲染完整标题 `step.fullTitle || step.title`，取消 `hubStepTitle` 的 15 字截断，由 CSS `-webkit-line-clamp:2` 控制，超出 “…”，悬停显示全文。
- **只在卡片上移除 tokens**；检查器（下方步骤详情）、轮次表头、项目累计、历史轮次列表里的 tokens 全部保留（已确认）。
- 运行中的"实时 · 当前动作"只在检查器里显示。

**布局（重写 `hubFlowLayout`，删除 is-short / is-long 两套魔法坐标与三档 min-width）**
- 卡片统一放在主线上方，固定间距 `PITCH = 176 + 20 = 196px`，不再按画布宽度平均拉开。
- 第 1 行从主会话卡片右侧（x=214）开始；第 2 行起从 x=24 开始（左侧不再被主会话占用）。每行个数 `max(1, floor((可用宽 − 终点宽 130) / PITCH))`。
- 蛇形换行：奇数行反向，反向行起点对齐上一行末端 `left + perRow × PITCH`，U 形弯连续。
- 行距 150px（单向卡片，不会行间重叠）；主会话卡片固定高 96px、垂直居中于第 1 行主线，与第 2 行卡片至少留 12px；画布高度 = 行数 × 150 + 上下边距，1 行约 200px。
- 终点卡片收窄到 124×54，紧跟最后一步。
- 步数少时画布内容宽度 = 实际所需宽度，不再铺满；默认 100% 时不出现横向滚动。
- 截断上限从 14 步提高到 40 步（超过 40 步才把较早步骤收进「展开全部 N 步记录」）。
- 参考数据（100%）：1000px 画布第 1 行 3 个、之后每行 4 个；700px 画布第 1 行 1 个、之后每行 2 个，配合「适应」缩放查看全貌。

## 3. 侧边栏收起后版面错位

**根因（已修正）**：`renderHubBoard` 末尾每次都会 `requestAnimationFrame(drawHubFlows)`，但 `.app` 有 `transition: grid-template-columns 0.18s`。收起侧边栏时那一帧读到的是过渡刚开始的旧宽度，过渡结束后不再重画，于是节点、终点和主线按旧宽度定位。

**方案**
- 在常驻容器 `#hub-board` 上挂一个 `ResizeObserver`（`typeof ResizeObserver === "function"` 时才挂，兼容无浏览器的自测）。只在宽度变化 ≥1px 时、合并到同一帧调用 `drawHubFlows()`，忽略纯高度变化，避免画布改高度又触发重排的循环。原 `window resize` 监听删除。
- 收起侧边栏时显示的「展开侧边栏」按钮，在展开状态下隐藏（现在 `#workspace-toolbar` 里的 `☷` 一直显示）。
- `.vr-content` 统一 `padding:18px 28px 20px; max-width:1600px; margin:0 auto`，超宽屏不过度拉散。

## 4. Chrome 意外退出 / 找不到钥匙串

**排查结论（agy 复核同意）**：不是 Clef 运行时的问题，是回归测试里的 UI 冒烟测试在沙箱里启动了真实 Google Chrome。
- 12/8 13:37 至 12/9 01:35 共 17 份 `Google Chrome-*.ips` + 2 份 `chrome-headless-shell-*.ips`，父进程都是 `node`，与 Codex worker 跑回归的时间吻合（22:52:24 同一秒 4 份 = 并行）。
- 崩溃栈全是 `RegisterApplication → TransformProcessType → abort()`：Codex 沙箱不允许向 WindowServer 注册，Chrome 一启动就 abort。钥匙串弹窗是同一场景下访问登录钥匙串被拒；另外 `ui-redesign-demo.mjs` 启动 Chrome 时 HOME 是临时目录，非沙箱下也会弹。

**方案**
- `desktop-ui-smoke.mjs`、`ui-redesign-demo.mjs`：
  - 启动前：`CODEX_SANDBOX` 或 `AGENT_BRIDGE_ROLE` 非空（Clef 启动的任何执行端都有）且未设置 `CLEF_TEST_CHROME_ALLOW=1` 时，不启动 Chrome，输出 `blocked: sandboxed` 并以退出码 2 结束。
  - Chrome 参数固定加 `--use-mock-keychain --password-store=basic`；`ui-redesign-demo.mjs` 启动 Chrome 时用真实 HOME（同 smoke 测试）。
  - 等待 DevTools 时同时检查 `exitCode` 和 `signalCode`，收到 `SIGABRT` 等信号立即输出 `blocked: chrome aborted (SIGABRT)`，不再空等 20 秒，不重试。
- `run-regressions.mjs`：`blocked:` 前缀统一识别为 blocked，blocked 不计入 passed。
- 主会话验收时在非沙箱环境单独跑：`node tests/run-regressions.mjs smoke desktop-ui-smoke.mjs`。

## 5. 视图：只留「中控版面」+「实时会话」

- 顶部页签：`中控版面 | ● 实时会话 N`。删除 `分屏 · N`、`单会话` 页签、`一键分屏 (N)` 按钮、检查器里的 `+ 分屏`、横向滚屏/2×2 布局切换、手动选择会话（以及因此变空的 `⋯` 菜单）。
- **实时会话的范围**：当前工作区**子会话**中状态为 `running / starting / interrupting / waiting_input` 的会话，跨轮次（旧轮遗留的待确认也算，因为仍需处理）。不含排队中的会话，不含主会话（主会话从中控画布进入）。会话结束立即移出，新会话开始运行立即加入。
  - 排序：待确认 → 运行中 → 启动中 / 终止中，同状态按开始时间。
  - 布局：1 个占满；2 个并排；3–4 个 2×2；5 个以上 3 列，每格最小高度 `minmax(320px, 46vh)`，区域纵向滚动；列数 = min(按会话数的列数, floor(容器宽 / 320))，保证每列至少 320px（常见 1340px 窗口带侧边栏时仍为 3 列，窄窗口自动降为 2 列或 1 列）。
  - 每格：标题栏（CLI 图标 · 标题 · 会话标签 · `■ 终止`（运行中） · `查看会话 ↗`）+ 实时事件流；待确认的格子在底部直接显示选项按钮（复用 `renderQuestionChoices`）和「标为已处理」。
  - 页签数字 = 实时会话数；为 0 时灰色无数字，空状态："当前没有进行中的会话"，有排队任务时补一句"另有 N 个任务排队中，可在中控版面查看"。
- **单会话入口**：中控画布步骤的 `查看会话 ↗`、实时会话格的 `查看会话 ↗`，以及**新增：中控画布左侧主会话卡片可点击**（有主会话记录时）进入主会话。单会话页左上角 `← 返回中控版面`。工作区只有 1 个会话时直接显示单会话，不显示页签和返回按钮（现有行为）。
- **代码**：`viewMode` 取值 `hub | live | single`，所有 `=== "split"` 改为 `"live"`。保留按 `sessionId` 维护的窗格状态（改名 `state.livePanes`）和 `invalidatePanes()`（折叠/展开、停止确认仍依赖它）；只删除 `splitLayout / maximizedPane / pickerReplace / split-controls / split-picker / autoSplitCandidates / openPanePicker / addPane`。`live` 视图下每轮 poll 都同步会话列表（有 etag，未变化几乎无开销），某格轮询到结束状态时立即移出，不再等 5 秒的后台列表同步。切换工作区、删除会话时清掉对应窗格。

## 6. 中控版面缩放

- 画布右上角：`− | 100% | + | 适应`，控件不随缩放变小。范围 50%–150%，步长 10%。
- **三层结构**：外层不缩放框（标题、图例、缩放控件、底部注记、滚动区）→ 中间 sizer（`宽 = 逻辑宽 × z，高 = 布局高 × z`）→ 内层 stage（`宽 = 逻辑宽，高 = 布局高，transform: scale(z)`，SVG 与所有卡片都在内层，同一坐标系，点击命中准确）。测量一律取外层视口宽度。
- **逻辑宽度**：`z < 1` 时 `视口宽 / z`（缩小时能放下更多列）；`z ≥ 1` 时 `视口宽`（放大保持 100% 的排布，等比放大并出现横向滚动）。
- **快捷键**：`⌘= / ⌘+ / ⌘− / ⌘0`，只在中控版面显示时生效，焦点在输入框内时不拦截。桌面端没有绑定这些快捷键，WKWebView 默认不开启页面缩放，不冲突。
- **手势**：`gesturestart` 记录起始比例，`gesturechange` 用 `起始比例 × e.scale`（WKWebView / Safari）；`Ctrl + 滚轮`（Chrome 触控板捏合）只绑在画布上，`passive:false`，按增量累积并节流。
- **适应**：在 50%–100% 内取最大比例，使流程宽度和高度都放进当前可视区域；不会放大到 100% 以上。
- 比例按主会话 ID 存在 `localStorage`（键 `clef.hubZoom`），最多保留最近 50 个。

## 7. （可选）worker 最终回复被截断到 2 万字

本次 agy 审查回复约 4.4 万字，主会话只拿到前 2 万字（`core/worker-exec.mjs:644`、`core/store.mjs:785` 的 `truncateText(…, 20000)`），后半部分是从 agy 本地数据库里取回的。
- 方案：完整最终回复另存 `~/.clef/state/finals/<session>-<turn>.md`（0600）；会话记录和界面仍保留 2 万字预览；被截断时 `wait.mjs` / `view.mjs` 的输出末尾给出完整文件路径，`view.mjs --full` 读完整文件。
- 需要你确认是否纳入本次（涉及 core，不涉及 UI）。

---

## 测试与验收
- **必须同步更新的现有自测**（否则回归必失败）：
  - `ui-v3-selftest`（`.cli-identity / .cli-stack`）
  - `ui-v4-selftest`（`一键分屏`、`手动选择会话`）
  - `ui-v5-selftest`（`.cli-columns / .cli-row`、`更新到 v0.174.0`、卡片内 `实时步骤`、`.vr-canvas.is-short`）
  - `ui-v6-selftest`、`ui-v6-hub-selftest`（卡片尺寸、15 字截断、split 视图）
  - `desktop-ui-selftest`（`#cli-enabled-summary` 存在；938 行 `!board.includes("缩放")`——缩放控件文案改用「− / + / 适应」与 `aria-label="画布比例"`，并更新该断言）
- **新增用例**：
  - 布局几何：1/2/4/7/8/15/40 步 × 540/700/1000/1600px 画布，卡片互不重叠、卡片与主会话/终点不重叠、U 形弯连续、`.vr-node-top` 不溢出；步数少时流程内容宽度 ≤ 画布宽度且无横向溢出，并随步数单调增加。
  - 缩放：50%/100%/150%/适应 时的逻辑宽度与 sizer 尺寸；纯高度变化不触发重排。
  - 实时会话：自动增删、排序、排除排队与主会话、跨轮待确认计入、切工作区无残留窗格、窗格内折叠/展开在 etag 不变时仍刷新。
  - 设置页：9 种状态渲染；已开启但未安装的开关可以关闭；未安装未开启点击走重检→安装流程。
  - 冒烟：设置 `CODEX_SANDBOX`、`AGENT_BRIDGE_ROLE`、模拟 SIGABRT 三种情况下 `run-regressions` 统计为 `blocked 1 / passed 0 / failed 0`。
- **截图（非沙箱，主会话执行）**：侧边栏展开/收起；1/4/7/15 步；缩放 50%/150%/适应；实时会话 0/1/2/5 个；设置页（含未安装、更新中、版本过低）。
- **回归**：`node tests/run-regressions.mjs` 全部通过（沙箱内 desktop-ui-smoke 为 blocked）。
- 约束不变：不运行 `desktop/build.sh --install`，不写 /Applications，不动真实 `~/.clef ~/.codex ~/.claude ~/.gemini`，worker 不提交、不启动真实模型会话。

## 执行流程
Codex 实现 → 我审查 → Codex 修复 → agy 审查 → Codex 修复 → 我终审 → 你确认后合并。

## agy 审查意见处理记录
- 采纳：H1 卡片放大到 176×72 + 短名 + 状态符；H2 蛇形布局修正（单向卡片、反向行起点、第 2 行起左移、终点收窄）；H3 缩放三层结构与逻辑宽度公式；H4 主会话卡片可点；H5 取消 15 字截断；H6 保留 livePanes / invalidatePanes，全量替换 split；H7 开关规则保持现状；M1 根因改为 grid 过渡时序；M2 SIGABRT、blocked 计数、命令参数、demo 的 HOME；M3 截断上限提到 40；M4 实时会话口径、待确认选项、空状态、行高与列数降级；M5 9 种状态表、整行点击排除内部控件、窄屏；M6 快捷键条件、手势、适应算法；M7 测试清单；L1–L3。
- 不采纳：「全部更新 (N)」逐项确认队列——直接不做该按钮。
- 调整：卡片统一放在主线上方（agy 给了两个选项，选了更紧凑、高度更低的一种）。
