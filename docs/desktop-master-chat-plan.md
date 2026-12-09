# 桌面主会话体验修正方案（已采纳 agy 审核意见 · 待确认）

基线：`clef/v1.1-ui-v3` @ `077a7e0`（已含 UI v7）。
改动范围：`core/runner.mjs`、`core/store.mjs`、`core/native-sessions.mjs`、`adapters/codex.mjs`、`adapters/dsh.mjs`、`adapters/pi/clef-mcp.ts`、`monitor/server.mjs`、`monitor/app.js`、`monitor/index.html`，以及相关自测。

## 目标

用户在 Clef 桌面端「新建主会话」发起的会话，就是一个普通、简洁、没有限制的聊天。
- CLI 只收到用户原话。
- 页面与外部发起的主会话一致：只显示执行端名称（如 `Codex`）。
- 主会话照常可以在对话里说「调用 codex / agy」来派发子会话，子会话自动挂到它名下。

子会话（经 MCP 派发）的行为、规则和页面保持不变。

判定「桌面主会话」统一用已有的 `isPlatformMaster(s)`：`sessionRole === "master" && masterSessionId === sessionId`，旧记录同样生效。

---

## 问题 1：桌面主会话收到的不是用户原话

**现象**：用户发送「Hi,你能为我做什么」，CLI 实际收到前面拼接的【执行规范】和【行为约束】两段规则，用户原话在最后。

**原因**：
- `buildEffectivePrompt`（core/runner.mjs）在每个**新会话**的首条消息前拼接：
  - 【执行规范】：主会话版本（`buildMasterPreamble`），内容为主会话身份、master_session_id、派发方式、run_id 规则，以及子会话才需要的高危操作清单和 `<agent_bridge_question>` 提问协议。
  - 【行为约束】：执行端设置里的 guardrails 文本（Codex 默认开启），主、子会话都会拼。
- 会话详情直接读 Codex 自己的 rollout，所以拼接后的整段文字原样出现在用户气泡里。

**派发靠环境变量，不靠提示词（已逐个执行端核实）**：

| 执行端 | 主会话 Clef MCP 能拿到的身份 | 需要补的 |
|---|---|---|
| codex | 只有 `AGENT_BRIDGE_ROLE`、`AGENT_BRIDGE_MASTER_SESSION`（`env_vars` 白名单） | 补 `CLEF_SESSION_ID`、`CLEF_ROOT_ID`、`CLEF_TURN_ID`，否则 MCP 不知道是谁在派发，子会话继承不到 runId、工作目录 |
| claude | 全部继承 | 无 |
| antigravity | 继承（依赖本机已启用 Clef MCP，既有前提） | 真机确认 agy 的 MCP 子进程继承环境变量 |
| opencode | 全部继承 | 无 |
| pi | `CLEF_SESSION_ID` 等，缺 `AGENT_BRIDGE_MASTER_SESSION` | 补上，与其他执行端一致 |
| dsh | `CLEF_SESSION_ID` 等，缺 `AGENT_BRIDGE_MASTER_SESSION` | 补上，与其他执行端一致 |

派发权限看会话记录的主会话标记（`isDispatchMaster`），派发方法、等待方式、run_id 规则已写在 Clef MCP 工具描述里，主会话有问题在聊天里直接问用户，不需要 `<agent_bridge_question>`。

**修改**：
1. `role === "master"` 时，`buildEffectivePrompt` 不拼【执行规范】、不拼【行为约束】，首条和后续消息都只发用户原话。删除 `buildMasterPreamble`。
   - 主会话以只读模式发起时，只保留一行【只读约束】（用户自己选的限制）。
2. 子会话（`role === "worker"`）不变：继续拼 `WORKER_PREAMBLE`、【行为约束】、【分析约束】、【只读约束】。
3. 补环境变量：`adapters/codex.mjs` 主会话 `env_vars` 加 `CLEF_SESSION_ID`、`CLEF_ROOT_ID`、`CLEF_TURN_ID`；`adapters/pi/clef-mcp.ts`、`adapters/dsh.mjs` 加 `AGENT_BRIDGE_MASTER_SESSION`。
4. 子会话标题兜底：主会话不再在提示词里拿到 master_title，`startWorkerSession` 的 `effectiveMasterTitle` 在未传时回落到派发方会话（`callerMeta`）或主会话记录的标题。
5. 设置页【行为约束】文案改为只对派发的子会话生效（标题「子会话行为约束」，说明「注入派发子会话的首轮消息；桌面主会话不注入，可留空」）。

## 问题 2：桌面主会话的页面是子会话样式

**现象**：
- 顶部芯片显示「Codex → Codex」。
- 输入框底部写着「直连子会话 · 不会同步至主会话上下文」。
- 占位符是「向此会话发送追问（二次确认后执行）…」，发送要点两次，按钮叫「发送续接」。

**原因**：
- 新建会话时调用方被记成执行端自己，有两处：`/api/start` 传 `masterCaller: body.provider`（monitor/server.mjs），`startWorkerSession` 里新主会话还会再次硬写成 `provider`（core/runner.mjs `effectiveMasterCaller`）。
- 详情头部、会话切换下拉固定渲染 `调用方 → 执行端`。
- 输入框提示、占位符、二次确认和按钮文字（3 处硬编码「发送续接」+ index.html）对所有 Clef 会话一视同仁。
- 另有隐患：只读桌面主会话第 2 轮续接时，`/api/reply` 把角色降成 `worker`，页面又会变回子会话样式。

**修改**：
1. 新建主会话记录调用方为 `desktop`：`/api/start` 传 `desktop`，`effectiveMasterCaller` 改为 `masterCaller || provider`。
2. `/api/reply` 续接保持原角色：`role: rec.sessionRole === "master" ? "master" : "worker"`（只读由 `readOnly` / 权限模式控制）。
3. 详情头部、会话切换下拉：桌面主会话只显示执行端名称（`Codex`），与侧边栏一致。
4. 输入框（桌面主会话）：
   - 底部提示：不显示。
   - 占位符：「给 Codex 发消息…」（按执行端名称）。
   - 回车或点击直接发送，不要二次确认（`needsConfirm` 排除 `isPlatformMaster`）。
   - 按钮文字：「发送」。抽出 `composerSendLabel(session)`，3 处和 index.html 统一使用。
   - 运行中排队、⌘↩ 打断重发、模式徽标、模型保持。
5. 子会话的芯片、提示、二次确认、按钮文字不变。
6. 不新增任何「主会话」字样或说明。

## 问题 3：中断后计时不停；运行中出现两个计时

**现象**：
- 用户手动中断后，会话状态是「已中断」，但轮次头部「进行中 21分53秒」继续每秒增加。
- 运行中轮次头部有一个总计时，底部状态行（如「思考中 · 12秒」）还有一个计时；中断后底部那里变成「已中断」。

**原因**：
- Codex 会话的轮次来自 Codex 自己的 rollout（`loadSessionTimeline`）。中断时 Codex 进程被结束，来不及写 `task_complete`，rollout 里这一轮永远是 `running`。
- Clef 自己的事件日志已写入 `turn_complete`（status=interrupted，durationMs），但合并时没有用它收尾。
- 页面只看 `lastTurn.status === "running"` 就认为在运行（`hasRunningTurn`），于是一直走「进行中」视图并计时。
- 运行中视图有两个计时源：头部总时长，以及 `renderLiveStatusRow` 的当前步骤计时。

**修改**（对所有 Clef 会话生效）：
1. 服务端收尾：rollout 末轮仍是 `running`，且它的**开始时间不晚于** Clef 最近一次 `turn_complete` 的时间（留 2 秒余量）时，视为 Clef 已结束的同一轮，用 `turn_complete` 补上状态、完成时间和用时。
   - 末轮开始时间晚于 `turn_complete`：是用户在终端手动续接的新一轮，不收尾。
   - 收尾时复制数组和末轮对象，不改 rollout 解析缓存里的原对象。
2. 终端续接显示：现有「rollout 15 分钟内有活动则显示运行中」的规则，从只对 `completed` 放宽到 `completed / interrupted / failed`，但仅限上一条判定为终端新轮次的情况。这样「先在 Clef 中断、再去终端续接」也能正确显示运行中。
3. 页面兜底：`hasRunningTurn` 额外要求 `isBusySession(session)`。
4. 只保留一个计时：运行中只保留头部「进行中 <总时长>」；底部状态行只显示当前动作（思考中、命令名等），不再单独计时（同步去掉签名里的 `startedAtMs`，避免无效重绘）。已有固定 `durationMs` 的步骤照常显示时长。
5. 已结束轮次显式显示中断：`buildCompletedTurnDescriptor` 在 `turn.status === "interrupted"` 时，在「用时 3分07秒 ›」旁显示「已中断」。

## 问题 4：新建主会话的目录列表出现临时文件夹

**现象**：「最近目录」里出现 `codex-880767fa`、`codex-3b041646`、`stability-worktree-install`、`Clef-impl` 等；标题写着「我们应该在 ui-v7-build-d11d8411 中做些什么？」。

**原因**：
- 这些是 Clef 为隔离子会话建的 git worktree（`<仓库>/.clef/worktrees/<名称>`，分支 `clef/<名称>`，`.clef/` 已在 `.git/info/exclude`），或主会话手动指定的临时目录。
- 合并后 Clef 会删除 worktree 和分支（会话记录有 `isolation.cleanedAtMs`），实测这几个目录都已不存在；git 管理本身正常。
- 「最近目录」（`renderRecentCwds`）取所有历史会话（含子会话）的 `cwd` 和本地记住的上次目录（`localStorage`），不检查是否存在，也不把 worktree 归回主项目。
- 新建时默认目录取「当前选中会话」的 `cwd`，选中的若是子会话，就落在它的 worktree 里。
- 标题直接用目录最后一段名称。

**修改**：
1. `core/store.mjs` 把 `projectName` 扩展为 `projectInfo(cwd)`，返回 `{ name, root, exists }`，共用现有按目录缓存：
   - 先 `existsSync`，不存在直接返回 `exists: false`，不启动 git；
   - 存在时沿用现有 `--git-common-dir` 解析（`.git` 取上级，否则取本身）得到 `root`；有 `isolation.repoCwd` 时优先用它；
   - `exists` 用 30 秒短缓存，名称和根目录沿用 5 分钟缓存。
2. 会话列表每条记录（含原生历史会话）补 `projectRoot`、`projectRootExists`。
3. 「最近目录」只列存在的 `projectRoot`，去重；本地记住的上次目录若是 `.clef/worktrees/` 下的路径或已不存在，丢弃。
4. 新建主会话默认目录用选中会话的 `projectRoot`。
5. 标题显示项目名（如 `Clef`）。
6. 「选择文件夹…」「手动输入路径…」不变，仍可有意选择任意目录（包括某个 worktree）。

## 问题 5：桌面主会话没有轮次 ID

桌面发起的每条消息 `runId` 为空，中控版面只能靠推断分轮。

**修改**：在 `startWorkerSession` 里统一处理：桌面主会话（新建或续接）未传 `runId` 时自动生成新的 `runId`，`runTitle` 取消息前 15 字（去换行和首尾空白）。这样新建、续接、排队发送、⌘↩ 打断重发三条路径都覆盖。它派发的子会话通过 `callerMeta.runId` 继承（依赖问题 1 第 3 条补的环境变量）。页面不显示任何新字样。

---

## 测试与验收

- 单元自测（不跑真实 CLI）：
  - `buildEffectivePrompt`：主会话只返回用户原话；只读主会话只多一行【只读约束】；子会话输出与现在完全一致（更新 `ui-v3-selftest` 中 readonly-master 的断言）。
  - Codex 主会话命令行的 `env_vars` 含 `CLEF_SESSION_ID`（更新 `audit-fixes-selftest`、`desktop-selftest` 断言）。
  - `/api/start` 新建主会话 `masterCaller === "desktop"`、`runId` 非空；只读主会话续接后仍是 `master`。
  - 中断收尾：rollout 末轮 running + `turn_complete`(interrupted) → 末轮 interrupted、带用时；末轮开始时间晚于 `turn_complete` → 保持 running 且会话显示运行中。
  - `projectInfo`：`.clef/worktrees/x` 归为主项目；不存在的目录 `exists: false` 且不调用 git。
- 页面自测（headless）：桌面主会话无「→」芯片（详情头部、切换下拉）、无「直连子会话」、占位符「给 Codex 发消息…」、一次回车即发送、发送后按钮仍为「发送」；子会话仍有原提示和二次确认；已中断轮次显示「已中断」且无 `.live-elapsed`；运行中只有一个计时；最近目录不含 worktree 和已删除目录。
- 派发联动（假 CLI）：6 个执行端分别作为主会话、无前置提示词时调用 `agent_start`，子会话 `masterSessionId` 指向该主会话；Codex 主会话的子会话继承 `runId`。
- 全量回归：`node tests/run-regressions.mjs all`。
- 真机验收：桌面端新建 Codex 主会话发「hi」，CLI 收到的就是「hi」；在对话里让它调用 agy，子会话挂到它名下；中断后计时停止；最近目录只有项目；Antigravity 主会话派发一次确认环境变量继承。

## agy 审核意见处理记录

| 审核意见 | 处理 |
|---|---|
| Codex 主会话 MCP 缺 `CLEF_SESSION_ID` 等，runId 继承失效 | 采纳，问题 1 第 3 条 |
| pi、dsh 补 `AGENT_BRIDGE_MASTER_SESSION` | 采纳，问题 1 第 3 条 |
| 子会话 masterTitle 兜底 | 采纳，问题 1 第 4 条 |
| 设置页【行为约束】文案同步 | 采纳，问题 1 第 5 条 |
| `effectiveMasterCaller` 硬写成 provider | 采纳（已核实 core/runner.mjs），问题 2 第 1 条 |
| 只读主会话续接被降为 worker | 采纳，问题 2 第 2 条 |
| 「发送续接」3 处硬编码、切换下拉也有「→」 | 采纳（已核实），问题 2 第 3、4 条 |
| 收尾按开始时间判断、不改缓存对象、放宽终端续接条件 | 采纳，问题 3 第 1、2 条 |
| 已结束轮次没有显式「已中断」 | 采纳，问题 3 第 5 条 |
| `localStorage` 残留路径、`projectInfo` 合并缓存、先判断存在、原生会话补字段 | 采纳，问题 4 |
| runId 生成下沉到 `startWorkerSession` 覆盖排队路径 | 采纳，问题 5 |
| agy 的 MCP 是否继承环境变量 | 列入真机验收 |
