# Clef 会话可靠性实施手册

2026-12-10 · 对应总方案的 17 项问题 · 工作区基线 `clef/v1.1-ui-v3@e0c39fd` 加当日未提交改动。下文函数名指现有实现，标有“拟增”的字段、参数和回执是开发约定。问题现象和参考项目源码见[排查总表](./session-reliability-plan.md)。

## 交付顺序

| 建议顺序 | 可以独立交付的改动 | 依赖与交付物 |
| --- | --- | --- |
| 先做两条完整流程 | [R01 分叉删除](#r01-分叉与删除)、[R05 原生答复](#r05-原生提问与审批) | 两项互不依赖。第一项交付后可删除子会话并从磁盘续接父会话。第二项交付后可从 MCP 回答，由执行端继续同一轮。 |
| 同期可单独交付 | R02 工作树、R03 网关、R04 检查点、R06 查看会话、R09 指定轮次等待 | 各自修改现有入口。R06 与 R05 共用“原生待答 / 普通追问”的判断。R09 的批次失败与历史定位可分别合入。 |
| 接通接收、停止与排队 | [R07 命令恢复](#r07-接收回执与进程恢复) → R08 跨进程停止、R10 明确排队 | R07 先交付持久化领取。R08、R10 复用该入口，分别用假网关和假 CLI 观察实际动作。 |
| 完成续接与管理 | R11 历史重建 → R13 项目转换。R12 协议结束、R14 撤销可独立交付 | R11 的历史读取也用于 R01 的兼容回退。R13 调用同一个构建函数，复用 R04 的检查点清单。 |
| 改善日常访问 | R15 详情刷新、R16 历史查询、R17 宿主收件箱 | R15、R16 可先做。R17 涉及宿主重启，验收时复用 R07 的中断夹具。 |

每项以用户的正常入口触发操作，在文件、Git 引用、执行端输入帧或 HTTP 连接处判定效果。下文的“验收”是要加到现有夹具里的断言。从仓库根目录可以先跑一次未发送分叉的最小复现。[可直接运行的 R01 复现](#可直接运行的-r01-复现) · [按改动选择测试命令](#实现时运行哪些检查)

## 第一阶段　保护用户数据

### R01 分叉与删除

1. 在 `executeSessionFeature` 的 `fork` 分支保留 `forkedFromSessionId`、`forkedFromTurnId` 和原生节点定位。拟增 `forkSourceNativeId` 保存首次分叉要读的父 ID，`ownedNativeSessionId` 保存有权清理的子 ID。创建子会话时，子记录及其 live 的 `nativeSessionId`、`ownedNativeSessionId` 均为空。将登记待用来源和创建子记录放入同一次会话索引加锁写入。[分叉创建](../core/session-features.mjs)
2. `startWorkerSession` 在 `forkPending` 时从来源字段组装 job，连同 `forkNativeTurnId` 或 `forkNativeMessageId` 发给执行端。宿主收到成功的原生分叉返回值，或 exec 从执行端取得新的原生 ID 后，在对应轮次和宿主代次内一并写入续接 ID、归属 ID、`forkPending=false`。普通新会话在执行端确认创建历史时也登记归属。如续接已有原生会话或从终端接管，沿用已知归属。仅写入 stdin、投递成功、回显父 ID 都不足以证明已经产生子历史。分叉结果未确认时保留来源，恢复先核对已经返回的新 ID。[启动](../core/runner.mjs) · [常驻回调](../core/session-host.mjs) · [单轮回调](../core/worker-exec.mjs) · [原生分叉请求](../core/session-protocols.mjs)
3. 在 `deleteBridgeSession` 中，先用 `SESSIONS_FILE` 同一把锁重读归属和引用，再移除会话索引。引用检查包括其他会话正在使用的原生 ID、待启动分叉的来源和仍可撤销的删除记录。父先删而子仍待分叉时保留来源文件，等分叉成功或最后一个待分叉记录消失再回收。拟在同一索引变更中记下待清理的归属 ID，回收前在相同锁协议内复核，清理中断可重入。保留现有 Clef 专属 Codex 目录检查。旧 `forkPending + nativeSessionId` 按来源读取，普通旧记录查原生创建事件与其他引用，归属无法证明就保留文件并完成 Clef 会话删除。[索引与清理](../core/store.mjs)

**验收**　在隔离的 Codex 目录创建父 rollout。分别执行“建子 → 删除子”“建子 → 首发 → 删除子”“建子 → 删除父 → 子首发”。第一、二组关掉宿主后从父 ID 续接，读出原文并在父历史追加新轮。第三组从保留的来源成功分叉。核对原生分叉请求的父节点、返回的子 ID 和实际磁盘文件。旧夹具 `liveOnly` 仅凭 live ID 就期望删除文件，应改为“无归属证据则保留”，另加有原生创建证据的独占历史可被清理，以及两个会话共用同 ID 的用例。[需要调整的旧清理断言](../tests/review-two-selftest.mjs#L128) · [宿主夹具](../tests/session-host-selftest.mjs)

### R02 工作树放弃与分支清理

1. `inspectWorktree` 分别解析 `task.branch` 的完整 ref 和 OID、工作树当前符号分支或 detached 状态、工作树 HEAD，以及比较基线的 OID。`base..task.branch` 计算待删分支独有的提交，工作树的暂存、未暂存、未跟踪内容单列。为会随目录丢失的工作文件生成内容指纹，包含路径、类型、模式和内容，覆盖已复制进来的忽略文件。两个分支不一致时预览分别展示“移除哪个目录”和“是否同时删除原任务分支”。[检查与清理](../core/worktrees.mjs)
2. 以这些值和用户选择的动作生成 `previewId`（拟增）。桌面单会话、批次和 MCP 将相同标识带回 `cleanupSessionWorktree / cleanupBatchWorktree`，同步更新 HTTP 字段白名单和 MCP schema。确认时在任务锁内重读。任一目标已变就返回 `needsConfirm: true` 和新预览，保留文件。兼容老客户端只传 `force/confirm` 的方式，在原 MCP 连接或浏览器会话内绑定该任务最近一次预览。没有可匹配预览时首次返回新预览，在同一调用方复核后即可确认。[会话与批次](../core/runner.mjs) · [HTTP 入口](../monitor/server.mjs) · [MCP 入口](../mcp/server.mjs)
3. 记录“已移除工作树”和“已删除任务引用”两个结果。删除引用前核对该分支未在其他工作树检出，只对预览中明确选择的 Clef 管理分支执行 `git update-ref -d <fullRef> <expectedOid>`。OID 已变化则返回 `branchRetained: true` 和实际剩余动作。重试从已完成步骤之后继续。Git 的 OID 比较覆盖引用更新，外部编辑器对工作文件的写入仍有竞态，文件指纹应尽量贴近实际移除时复核。[Orca 比较并删除引用](https://github.com/stablyai/orca/blob/e4a9b5f14f7336c77a99f9740b3fb40e707a3dcb/src/main/git/worktrees/removal/worktree-branch-removal.ts#L211-L232)

**验收**　真实临时 Git 仓库中留一个仅在任务分支的提交，切换工作树分支后预览仍显示该提交。预览后修改同一未跟踪文件的同长度内容，旧确认返回新预览。再模拟移除目录后分支向前推进，断言新 OID 仍在，重试能说明剩余分支。更新现有直接传 `force: true` 的业务用例，使其覆盖旧客户端的“预览 → 确认”链。[工作树夹具](../tests/worktrees-selftest.mjs) · [批次清理夹具](../tests/optimization-selftest.mjs)

### R03 网关、协议与凭据绑定

1. 在 `writeSettings` 及服务商连接测试入口共用目标比较。目标由实例 `id`、协议和规范化后的完整 `baseUrl` 标识，包含端口与路径。保存同一目标时，表单省略密钥可沿用该实例原值。变更目标时，设置页在一次保存内展示新地址及其对已有会话下一轮的影响，允许填新密钥或明确选用原密钥。测试连接也用本次表单选择。旧客户端只提交新地址且没有表达凭据选择时，可保存为待配置，发送前返回缺少该目标凭据。[设置合并](../core/store.mjs) · [地址规范化](../core/store-base.mjs) · [设置与连接测试](../monitor/server.mjs)
2. `startDirectSession` 每轮按 `customProviderId` 读取一次已保存的完整绑定，在内存内固定请求使用的协议、地址、密钥。去掉将旧 `directConfig` 再覆盖到新配置的合并。会话只持久化实例 ID 和目标快照，密钥沿用设置存储。旧记录按现有实例解析，旧 `directConfig` 可用于展示上次目标。实例不存在时给出原实例标识和设置入口。已启动的轮次用自己的快照收尾，续接保持 `runMode=direct`。[选择实例](../core/provider-selection.mjs) · [发起请求](../core/direct-api.mjs)

**验收**　用两个本机 HTTP 端点 A/B 和不同假密钥。让 A 的第一轮请求保持打开，在设置页改为 B，再分别续接旧会话、新建会话、调用连接测试。断言目的地依次为 A、B、B、B，每端只收到本端配置的假密钥。覆盖同一主机改路径、仅轮换密钥和老记录。检查 events/live/history、返回给前端的配置均无密钥原文。[直接 API 夹具](../tests/direct-api-selftest.mjs)

### R04 检查点撤销与扫描失败

1. `previewRestore` 对每个受影响的路径读取该轮 `beforeCommit`、`afterCommit` 两个版本及当前文件。当前等于 after 时直接恢复 before，等于 before 时记为已撤销。普通文本在临时文件内做反向三方合并，以 after 为共同基线，将 before 合入当前内容。发生重叠时列出具体路径及差异，沿用已有确认界面让用户逐文件保留当前内容或采用 before。二进制、权限位、符号链接和新增、删除、改名分别比较类型与内容，无法自动合并的走同一选择。[检查点](../core/checkpoints.mjs) · [撤销与回退入口](../core/session-features.mjs)
2. 多轮 `rewind` 按由新到旧的顺序模拟每次逆变更，以便保留夹在两轮之间的手改。先解析所有冲突，再按路径复核预览时的内容标识，写临时文件并在相同目录替换。记录已应用和由用户保留的路径，某个写入失败后可按实际指纹续做。所有选择落实后才写 `checkpoint.restored` 和 `view.rewound`，避免历史已隐藏而文件只恢复了一半。
3. 把 `disable` 的临时超时或超预算结果写入当轮 manifest。`checkpointAvailability` 和 `previewRestore` 按各轮 manifest 与影子 Git 对象是否可读取决定。保留已有的宽目录保护和大目录快速跳过缓存。清理影子对象时保护仍可恢复轮次的 before/after 引用，撤销当前轮的准入标志与回收历史对象分别处理。老全局 disabled 记录只对仍存在的对象恢复可用标记。

**验收**　轮次改文件首段，用户随后改末段，撤销后首段恢复且末段手改仍在。改同一段则出现选择，预览后再编辑需展示新差异。再用同一会话写成功检查点 A，在 B 注入扫描超时，确认 A 的 diff 可读、可恢复，B 显示本轮原因。用 `git diff --cached` 验证用户仓库原暂存内容。[检查点夹具](../tests/checkpoint-selftest.mjs)

## 第二阶段　打通会话控制

### R05 原生提问与审批

1. `session-host.approval` 已经记录 `approval.requested`。复用 `describeInteraction` 和现有审批策略，将真正等待外部决定的问题、表单和人工审批都投影为 `waiting_input`。按 `sessionId + turnId + approvalId` 定位，宿主再校验请求属于当前连接代次。`approvalId` 沿用原生请求 ID 的字符串形式。自动批准走现有路径。`source=delegation` 的选择仍由现有委派处理器消费，原生协议请求交给持有连接的宿主。完全访问时继续自动放行该档位允许的工具，选项问题仍将选择权交给答题者。[宿主](../core/session-host.mjs) · [协议字段与答案校验](../core/session-interactions.mjs)
2. 让 `inspectSession / waitForTargets` 返回拟增的 `pendingRequests[]`，每条含上述定位、`kind`、可用 `decisions` 和问题或表单字段。`agent_wait` 目前把 `result.text` 交给 MCP，须在文本中也输出定位和合法操作，保留原 `AGENT_WAIT_DONE` 汇总行。批次仍有其他任务在跑时，新增的阻塞原生请求也能唤醒父会话处理，保留现有风险分级和权限策略。[等待汇总](../core/wait.mjs) · [MCP 输出](../mcp/server.mjs)
3. 扩展现有 `agent_reply` schema，拟增 `turn_id`、`approval_id`、`client_message_id`、`decision`、`answers`。普通追问仍需 `prompt`，原生答题允许只提交结构化答案。沿用调用方归属校验，映射为已有 `submitSessionCommand` 的 `respond` 或 `approve`。同一轮只有一个能接收该文本的普通字段时兼容旧 `prompt` 调用。多题、表单或并存的审批，返回待选择的定位和输入格式。已有 `background:false` 继续等待该轮结果。模型以最终文字提出的追问仍由 `startWorkerSession` 续接。显式 `fork:true` 继续走分叉路径，保留调用方选择的执行选项。[工具入口](../mcp/server.mjs) · [命令入口](../core/session-commands.mjs)
4. 在原请求键上串行领取决定，两个窗口同时提交只发一份协议帧。重试同一命令 ID 返回已有回执，另一个 ID 的冲突决定返回已处理结果。`resolveInteraction / resolveApproval` 写出协议答复后才产生 `approval.resolved`、`command.delivered`。还有待答请求就展示下一项，轮次继续运行则转回 `running`。普通文字问题可沿用 `agent_resolve_waiting` 人工结案。对原生请求，该入口返回需要答复的请求，或将用户明确选择的取消投递给原宿主。宿主失联时对账原连接的结果，保持未知或提示恢复，避免生成虚假完成。
5. 复用 `interactionAnswers` 的 `values` 与 `publicAnswers`。日志、等待结果只用公开版本。现有 `hostControl` 会把命令追加到磁盘 `control.jsonl`，秘密答案在控制记录中可改传一次性引用，由同用户宿主读取后清除。恢复时若私密值已丢失且能证明尚未发出，让答题者只补填该项。拟增的去重记录仅存请求定位、命令 ID 和处理结果。[宿主控制通道](../core/session-runtime.mjs)

**接口样例**　以下是拟支持的 MCP 参数，对应宿主问题 `style`。等待结果给出 `approval_id` 后可直接构造本次调用。

```json
{
  "session_id": "11111111-1111-4111-8111-111111111111",
  "turn_id": "turn-7",
  "approval_id": "question-1",
  "client_message_id": "answer-7",
  "decision": "submit",
  "answers": { "style": { "answers": ["保留当前文件"] } }
}
```

内部命令将这些键映射为 `sessionId`、`targetTurnId`、`approvalId`、`clientMessageId`，本例 `type=respond`。表单字段沿用 schema 的布尔、数字或字符串值。工具审批走 `type=approve`，只接受该请求支持的决策。提交回执表示 Clef 已接收，后续以执行端收到答复和真实轮次结果区分“已回答”和“已完成”。[T3 Code 的父会话请求定位](https://github.com/pingdotgg/t3code/blob/0ee1426499d0ed0bf6e7e360f52d6c83a135f6f8/apps/server/src/orchestration-v2/DelegatedTaskQuestionReactor.ts#L43-L55)

**验收**　用现有假 Codex 发出 `item/tool/requestUserInput`。先等到 `waiting_input=1, done=0`，再走 MCP 和桌面同时答复。协议夹具只收到一帧，原 `turnId` 继续运行，最后等到 `done=1`。另跑一条人工文件审批、两项并存、带 `isSecret` 的问题和已经由用户答完的旧页面。核对答案、下游帧数和状态变化。[原生交互夹具](../tests/session-interaction-selftest.mjs) · [MCP 测试客户端](../tests/fixtures/mcp-client.mjs)

### R06 查看会话和替代旧任务

1. 移除 `GET /api/sessions`、`buildSingleDetail` 内对 `supersedeWaitingSessions` 的调用，移除 `agent_start/run/review` 和 CLI 新建同级会话时默认传的 `supersedeWaiting:true`。真正替代任务时允许派发者显式传旧会话和旧轮次，经过现有所有权校验，调用 `resolveWaitingSession` 写下替代原因和新会话 ID。对已被用户答复、已结束或待处理原生请求返回当下结果。新任务启动失败不得先结束旧任务。[桌面读取](../monitor/server.mjs) · [MCP](../mcp/server.mjs) · [CLI](../cli.mjs) · [派发器](../core/runner.mjs)
2. 将读详情时的投递对账和 Direct 异常退出恢复移至 R07/R08 的执行者启动与进程恢复入口。单独先交付 R06 时先移除自动结案，保留现有故障恢复触发，等替代入口可用再迁移。`agent_wait` 可以按现有约定记录“已向父会话展示问题”，该时间不推导用户已作决定。

**验收**　`question-resolve-selftest.mjs` 现有两条断言明确期待读取列表和新建同级时写入 `resolvedReason="superseded"`。替换为“旧问题仍待答且无结案事件”，增加显式替代一次的正例。保留所有权、用户决定优先和迟到回复返回 409 的原断言。分别通过列表、详情、重连 SSE 验证。[需要修改的旧断言](../tests/question-resolve-selftest.mjs#L76)

### R07 接收回执与进程恢复

1. `submitNewSessionCommand` 在创建占位记录时带上首条 `clientMessageId`。若创建后尚未写入 `command.accepted` 就退出，同 ID 的重试可补写。当索引、日志先后落盘时都能用该键找到同一会话。`submitSessionCommand` 在 `.commands` 锁内从最新投影确定首发、排队或插话并写入完整意图。即使 `readLiveState` 返回空，也能根据已接收首条命令将第二条排到后面。[接收入口](../core/session-commands.mjs) · [领取与日志投影](../core/store.mjs)
2. 将 `deliver` 从依赖请求闭包改为读取已持久化命令的执行函数。现场投递和重启扫描走同一个 `claimSessionCommand`。首条发送由启动执行者领取，已标记排队的发送仍由 `drainSessionQueue` 领取，插话由本轮宿主领取，直接 API 由 monitor 进程执行。各领取路径使用同一按命令 ID 的锁，并校验动作、目标轮次与执行者身份。对一次性秘密答复、破坏性操作等不可直接重放的动作走各自卡片的对账规则。
3. 在 monitor 启动时扫描未完成命令，包括业务轮次已完成但随后收到了新命令的会话。平时由命令接收唤醒执行者，对跨进程写入以 `EVENTS_DIR` 变更通知和未处理会话补查兜底。没有打开桌面或 SSE 客户端时也要运行。给 `command.dispatching` 拟增 `attempt/ownerKind/ownerGeneration/targetTurnId`。常驻宿主用现有 lease 代次，monitor 与 exec 用本次进程实例标识。实际向执行端写入前，先追加拟增的 `delivery.started`，带相同的命令 ID 和 attempt。`reconcileCommandDeliveries` 只接受当前领取代次的结果。旧记录仅有 `dispatching` 时按可能已发送处理。[现有对账与队列](../core/runner.mjs) · [宿主代次](../core/session-runtime.mjs)

| 最后可证实的状态 | 恢复动作 | 用相同命令 ID 重试的结果 |
| --- | --- | --- |
| 只有 `accepted` | 未暂停且符合顺序的执行者在锁内领取一次 | 返回同一个回执，可由恢复流程推进 |
| 已领取，能证明该代次退出且尚未越过外部投递边界 | 记录新领取代次，旧代次失效，经同一路径执行 | 同一次逻辑发送 |
| 已开始外部 I/O，缺少确认 | 用原生消息 ID、执行端历史或已持久化结果核对。可证实则补 `delivered`，其余记 `unknown` | 返回现状，用户需要重新发送时显式创建新命令并带 `retryOf` |
| 已送达、被拒绝或已结束 | 返回日志中已有结果 | 不产生额外的执行端帧 |

**验收**　给接收、领取、外部写入三个位置各放一个由测试进程控制的屏障。依次令接收进程退出、领取后写入前退出、夹具已收消息但回执前退出。重启且不打开页面，同时重试相同 ID。前两组最终各收一条，第三组保持一次并可查询原结果或 `unknown`。另外在首份 live 出现前连发两条，夹具应按提交顺序收到两条。[命令日志与投递夹具](../tests/chat-foundation-selftest.mjs)

### R08 从 MCP 停止直接 API

1. `agent_interrupt` 目前直接调用 `interruptSession`，`AbortController` 却在另一个进程的 `active` 表。对 Direct，由 MCP 在现有所有权校验后确保 monitor 已启动，向该会话日志提交 `stop`。接收时固定目标 `targetTurnId`。旧调用缺省轮次时在锁内捕获当前活动轮次。桌面复用同一命令。走 R07 的文件通知唤醒 monitor，无须向 MCP 分发网页令牌或增加 HTTP 监听端口。[MCP 停止入口](../mcp/server.mjs) · [现有停止路由](../core/runner.mjs)
2. monitor 领取后重读 `active.get(sessionId).turnId`。只中断命中的请求。手动停止在确认目标后先将队列标记暂停，再 `abort()`。`executeTurn` 收尾保存部分文本并发出该轮 `turn_complete(interrupted)`，`agent_interrupt` 在此之前只报告“正在停止”。原轮次已结束则返回其实际终态。过期停止命令也不得暂停新轮的队列，所以 `command.accepted(stop)` 的投影不能无条件设置 `queuePaused`。monitor 重启时仅对旧进程持有的活动请求执行 `recoverDirectSession`。[请求持有者](../core/direct-api.mjs) · [队列投影](../core/store.mjs)

**验收**　本机网关先发送一段文本并保持连接。独立 MCP 进程发停止，网关观察到连接关闭、历史保留该段文本、等待返回中断、后续排队项仍暂停。再从桌面重复停止，并将旧轮的停止送到新轮，检查新连接与新队列。继续操作后可正常发下一条。[直接 API 生命周期夹具](../tests/direct-api-selftest.mjs)

### R09 批次启动失败和指定轮次等待

1. `startBatch / launchNextBatchTasks` 已为任务预留 `sessionId/turnId`。以 `batchId + task.index + turnId` 标识本次尝试。预检失败、启动返回错误或抛异常时，在批次锁内核对本次尝试，写 `state=failed`、`error` 和完成时间。对已生成的同轮占位状态及工作区预留作幂等收尾，释放名额并继续派发。批次账本和会话状态分文件写入，恢复时以已记录的本次终态补做残余步骤。[派发与预留](../core/runner.mjs)
2. `waitForTargets` 先读同一次尝试的批次终态，任务启动前即可失败，即使预留会话还显示 `queued` 也返回原始失败原因。指定 `session_id=<id>:<turnId>` 时，`inspectSession` 用完整事件投影（`allTurns:true`）定位该轮，兼顾现存的 `.old` 分段与当前段，按轮次合并跨段事件。保留已有追问被用户答复后跟随 `userDecisionResumeTurnId` 的语义。其他查询严格匹配目标轮次，以区分同一会话的不同尝试。[等待实现](../core/wait.mjs) · [完整投影和最近 20 轮窗口](../core/store.mjs)

**验收**　给两个条目安排不同的启动失败原因，断言 `AGENT_WAIT_DONE sessions=2 done=0 waiting_input=0 failed=2 running=0`，正文分别含原错误。重试其中一个任务成功，旧失败仍可查。生成 21 个完成轮次并为一组保留的旧日志模拟轮转，按 ID 取首轮和末轮，各自正文、轮次和状态正确。[批次与等待夹具](../tests/v3-selftest.mjs) · [工作区预留夹具](../tests/workspace-selftest.mjs)

## 第三阶段　保留用户操作的含义

### R10 排队插话与模型切换

1. `POST /api/queue` 明确传 `queue:true`。`agent_reply` 走同一个命令接收入口，保留其提供的完整选项。将“本轮插话、下一轮、打断后发送”写入 `command.accepted.content`，同时记录 `resolveSessionOptions` 已得到的模型、profile、effort、fast、权限和显式只读。旧记录从已有 `inject / queued / immediate / sessionOptions` 读取。原来未指定模型的调用继续继承当前配置。[HTTP 映射](../monitor/server.mjs) · [接收与选项解析](../core/session-commands.mjs) · [模型配置](../core/model-profiles.mjs)
2. 在接收锁内根据下表定路由并把实际行为返回给调用方。模型或运行参数会变化时，下一轮始终使用接收时的配置快照。MCP 返回已排队的命令 ID，后台等待要跟随该命令真正创建的轮次。`drainSessionQueue` 只领取仍可投递且未暂停的项。保留旧队列合并规则的前提是相邻项配置、附件归属和生效时机均能保真。[队列领取](../core/runner.mjs) · [Codex 协议](../core/session-protocols.mjs)

| 生成中收到的操作 | 执行端应收到的动作 |
| --- | --- |
| 普通发送，当前宿主支持插话，解析后的执行参数相同 | 锁定当前原生轮次，发一次插话。Codex 对应 `turn/steer` |
| 显式排队，或显式指定的新模型、权限或配置与本轮不兼容 | 保留顺序，当前轮完成后发 `turn/start`，携带该项的模型等参数 |
| 明确选择打断后发送 | 先向当前轮发起中断，确认停止后启动选中的项。其他队列项保留 |
| 手动停止后仅编辑队列或追加待发项 | 保留暂停，用户选择“继续”或“立即发送”才消费待发项 |

**验收**　让假 Codex 的模型 A 保持生成，分别提交普通插话、显式排队和 `model_profile` 选择 B。断言 wire 中只有普通插话进入 A，B 出现在目标 `turn/start` 的模型字段中。排队后改设置并重启，B 的本次选择仍生效。一次性权限重试仅影响该轮。再校验排队附件和请求 ID 各抵达一次。[宿主夹具](../tests/session-host-selftest.mjs) · [Pi 对插话和后续消息的区分](https://github.com/earendil-works/pi/blob/b097416cc66f5690f33d573d4ffd4f6f7ef9816c/packages/coding-agent/src/core/agent-session.ts#L2427-L2456)

### R11 分叉、回退与迁移共用历史重建

1. 在 `core/session-features.mjs` 将 `historyText` 替换为一个可复用的历史构建函数。输入为会话 ID、按时间排列的有效轮次和截止位置。分叉包含选中轮，回退到该轮之前，转换项目保留当前可见历史。读取全量投影中的 `originalPrompt`、已投递插话及其附带文本、附件 `id/name/text`、执行端已保留的回复。按事件顺序组装，过滤排队未送达、撤回、被替代和隐藏内容。同一附件被快照与命令重复引用时按其所属消息去重，两个不同消息里同名的不同附件都要保留。[轮次数据](../core/store.mjs) · [分叉与回退](../core/session-features.mjs)
2. 原生节点可用时直接传给执行端。需要重放时，构建函数输出按轮排列的 `{turnId, items}`，每项保留角色、消息 ID、正文、附件。由适配器生成 exec/Pi 的文本或 ACP 对应的输入块，复用 `promptWithAttachments`，使附件正文只进入实际输入一次。`executeSessionFeature`、`session-host.fallback`、`manageSession(project-convert)` 都调用该函数。在已确认投递后消费 `pendingHistoryReplay`。旧记录优先从保留的原始事件补齐，只有预览可用时说明哪一轮缺少原文或附件，保留现有可读内容。[文本附件](../core/text-attachments.mjs) · [降级到 exec](../core/session-host.mjs) · [项目转换](../core/session-management.mjs)

**验收**　OpenCode 第一轮输入超过 6,000 字，在末尾放 `END-A`，附件放 `ATT-A`。第二轮放 `FUTURE-B`。从第一轮分叉，检查首个 `session/prompt` 或假 CLI 实际 stdin，前两个标记各出现一次，`FUTURE-B` 缺席。用支持插话的宿主补一例，已送达的 `STEER-A` 出现一次，尚在队列里的内容缺席。再比较同一历史走目录迁移和宿主回退得到的已交付材料。[已有可移植分叉夹具](../tests/chat-coverage-selftest.mjs) · [Pi 按节点构建上下文](https://github.com/earendil-works/pi/blob/b097416cc66f5690f33d573d4ffd4f6f7ef9816c/packages/coding-agent/src/core/session-manager.ts#L545-L575)

### R12 Pi 与直接 API 的轮次终态

| 改动位置 | 读取的真实信号 | 状态及副作用 |
| --- | --- | --- |
| `RpcTransport.send / onFrame` | `prompt` 的 RPC 回复数据 `disposition=handled`，或旧版本无 disposition 且明确返回 `agentInvoked=false` | 输入已由扩展处理。保存扩展输出，关联本条请求完成一次。若是一次插话，只结算该条插话，外层正在运行的轮次继续 |
| 同上 | `started`、`queued` 或老版本未提供 disposition | `started` 沿用当前运行路线。`queued` 只表示 Pi 已排队，等对应输入实际处理。旧版本沿用已有 `agent_settled` 等信号。按命令与活动轮次去重，兼容终止事件早于 RPC 回复 |
| `requestDirect` 的流式分支 | Responses 的 `response.completed`、Anthropic 的 `message_stop`、Chat 的 `[DONE]` | 先收集终止帧所带正文和用量，随即结束本轮并释放响应 reader。Chat 的 `finish_reason` 后仍可能有 usage 帧，读到 `[DONE]`，或兼容已给出结束原因后正常 EOF 的网关 |
| `requestDirect / executeTurn` 的 JSON 与异常分支 | Responses 的 `status=incomplete/failed`、对应 SSE 事件、提前断流、手动停止 | 取回部分正文、用量及服务端可公开的原因。未完整交付用已有 `failed` 加原因，手动取消用 `interrupted`。成功、失败、取消都只写一次 `turn_complete`，后续续接使用已保留文本 |

**验收**　依次回放 Pi 本地命令、排队输入、普通生成，以及完成事件先到的情况。假 HTTP 服务分别测试发送终止帧后保持连接、Chat 在 `finish_reason` 后补 usage、普通 JSON 返回半段文本加 `incomplete`。第一种情况下，先等 Clef 写完终态再允许服务器关闭连接。另两种检查实际用量及部分正文入库，确保桌面和 `agent_wait` 对同一轮给出相同结果。[Pi 适配器](../core/session-protocols-extra.mjs) · [直接 API](../core/direct-api.mjs) · [Pi/ACP 夹具](../tests/chat-coverage-selftest.mjs) · [API 夹具](../tests/direct-api-selftest.mjs) · [Orca 的 Pi 本地完成分支](https://github.com/stablyai/orca/blob/e4a9b5f14f7336c77a99f9740b3fb40e707a3dcb/src/main/pi/rpc/prompts/rpc-prompt-delivery.ts#L211-L232)

### R13 项目转换中断后继续

1. `manageSession(project-convert)` 在移动前将转换意图写入会话元数据。拟增 `projectMove`，保存原命令 ID、源/目标绝对路径、源目录标识（`dev/ino`）、项目名、`initGit` 和已完成步骤。先持久化意图，再用现有宿主退出检查释放工作目录。执行 `rename → relocateCheckpoints → 可选 git init → 提交 cwd/标题/历史 → project.converted`。每步成功后写进度，事件带原命令 ID。目录未移动时直接从适用的步骤开始。[项目管理](../core/session-management.mjs) · [检查点路径更新](../core/checkpoints.mjs)
2. 恢复时核对文件系统。仅源存在且匹配原目录就继续移动。仅目标存在且标识匹配就承认同一文件系统内的重命名成功，继续更新清单、初始化 Git。两侧都存在、标识不匹配或两侧均不存在时，报告实际路径与冲突，保留现有内容。跨设备 `rename` 返回 `EXDEV` 时，报告原目录位置，结束尚未移动的意图，允许另选目标重试。Git 初始化失败允许同目标继续，迁移中的详情展示真实文件位置。
3. 同 ID 重试经过普通幂等入口后要能驱动未完成步骤。不同 ID 对同会话、同目标和相同选项也关联当前转换，依旧返回原操作的结果。完成与否以元数据、实际目录、每份检查点及一次 `project.converted` 对账。只有真正移动了 cwd 才重置原生续接并采用 R11 的历史。旧记录缺少目录归属证据时，保留现存目标与文件。

**验收**　在 `rename` 之后、进度写回之前强制结束进程。再让第一次 `git init` 失败，用原 ID 和一个新 ID 分别重试。断言原文件校验和、`meta.cwd`、live 的 cwd、检查点 manifest 与后续 CLI 的实际 cwd 完全一致，仅有一条转换完成事件。另用同名无关目录验证冲突时文件仍在。[项目转换夹具](../tests/chat-experience-selftest.mjs)

### R14 撤销与延时删除

1. `manageSession` 继续返回已有 `undo.id/expiresAtMs/before`。额外记下本次改动的字段集合及其最后写入命令 ID。撤销时在会话管理锁内确认该字段仍由目标命令最后写入，再恢复它。后续同字段更新已生效时，返回该字段的新值与“已被后续操作修改”。旧撤销记录可从原命令类型、`content` 和 `result` 推断字段，核对相应的后续命令。[会话管理](../core/session-management.mjs)
2. `scheduleDelete` 的定时器绑定 `sessionId + deleteCommandId`，只在撤销该删除或该意图被替换时取消。定时器到期和 `resumePendingDeletes` 重启恢复都重读 `deletedUntil/deleteCommandId`，与撤销共用同一领取规则，命中后才清理。置顶、归档、改名只触碰各自字段。第二次撤销同一命令返回现有结果。

**验收**　置顶 → 删除 → 撤销置顶 → 重启 monitor → 到期，实查清单和会话文件均已删除。反向用例是删除 → 撤销删除 → 重启，记录可打开。连续改名 A、B，再撤销 A 时最终标题为 B。测试使用可推进时钟或到期屏障，通过持久状态判断。[现有管理夹具](../tests/chat-experience-selftest.mjs) · [桌面撤销入口](../tests/chat-experience-ui-selftest.mjs)

## 第四阶段　历史查询与刷新

### R15 详情刷新标识

1. `buildSingleDetail` 复用列表已有的 SHA-256 做法，返回固定 64 位十六进制 `etag`。摘要基于对客户端可见且会改变渲染的内容，覆盖队列项的顺序、正文和附件版本、审批变化、流式正文、批次清理及指定 `turnId`。相同长度的内容变化也要反映。排除计算耗时等每次请求都会变的值。队列较大时按其日志或旧队列文件版本缓存摘要，避免轮询时重复序列化整个附件。[详情与列表摘要](../monitor/server.mjs)
2. `pollDetail`、多窗格、协作中心和 SSE 共享同一标识。保留当前 `?etag=` 与 `{unchanged:true}` 的兼容协议。前端发请求前丢弃旧格式的长标识，重连时从服务端获取新摘要，旧页面缓存也能恢复。[前端轮询与窗格](../monitor/app.js) · [实时推送](../core/session-stream.mjs)

**验收**　排队一个约 23 KB 的文本附件，首个 `GET /api/session` 得 200，带返回的 etag 再请求得到 `unchanged:true`。把排队项改成等长的新文本，摘要必须改变，详情、窗格和 SSE 均看到新值。检查实际请求 URL 长度与附件大小无关，URL 中无附件标记。[队列与刷新夹具](../tests/optimization-selftest.mjs)

### R16 全部可见历史的查询与分页

1. 给 `GET /api/sessions` 和 `buildSessionsList` 拟增 `q/cursor/limit` 参数。`createNativeSessions().list` 先做来源范围、隐藏记录及已由桥接记录代表的原生 ID 过滤，再匹配标题、项目、ID 和已有侧栏支持的摘要字段，最后才分页。沿用 Codex SQLite 行与 Claude 的文件摘要缓存。冷启动首屏先取最近候选，搜索较旧 Claude 文件时按需读取摘要，只有打开选中记录才读取完整详情。[原生候选与摘要](../core/native-sessions.mjs) · [列表组装](../monitor/server.mjs)
2. 返回 `nextCursor` 和当前查询匹配总数。历史排序以 `updatedAtMs` 降序及 `provider/sessionId` 稳定打破同时间排序，混合活动列表保留原有优先级并纳入游标。游标绑定查询文字、来源、状态及作用域。查询期间有增删改导致排序变化时，前端按会话键合并或刷新首屏。保留桌面徽标的原计数口径，匹配总数单列。
3. `getFilteredSessionGroups` 保留桥接会话原有分组和命中子会话时展示父组的行为。侧栏通过 `pollList` 将搜索词发到服务端，切换条件时清空旧游标，用请求序号丢弃迟到响应。历史下一页通过现有列表继续加载。SSE 重连沿用当前查询，或收到变更后重新拉取相同条件。[侧栏与列表请求](../monitor/app.js)

**验收**　放入 35 条 Claude 记录、一个同时间戳记录、一条隐藏记录及一个已有关联桥接记录的原生 ID。分别按最旧标题、项目和完整 ID 查找并打开对应会话。静态数据连续翻页时遍历到的唯一 ID 数等于匹配总数，排除隐藏与重复项。比较搜索前后的原生详情读取次数，搜索本身不打开完整转录。[原生历史与 HTTP 夹具](../tests/desktop-selftest.mjs)

### R17 常驻宿主增量读取收件箱

1. 替换 `readInbox(path, offset)` 的整文件 UTF-8 读取。每份 inbox/control 分别持有文件身份（设备、inode）、已读字节偏移和未成行的 `Buffer`。使用同一打开的 fd 执行 `fstat/read`，从旧偏移读新增字节，按换行字节切分，整行形成后再解码 JSON。文件身份、长度及修改时间均未变化时只检查元数据，半行保留在内存，下次追加能拼回跨块中文字符。[读取函数](../core/session-runtime.mjs)
2. 同时更新 `tick`、`controls`、空闲关闭前的最后检查和 `--recover`。关闭前的探测只查看有无待办，实际消费时才推进处理位置。轮转时先读完旧 fd 中剩余的完整记录，再打开新文件。文件缩短时重置偏移和残留半行。若同一 inode 的修改时间变化而长度未变，复核上次已读边界的一小段内容，处理截断后写回等长内容的情形。按 `clientMessageId` 或控制命令 ID、宿主代次辨认已处理项。旧进程的字符下标只在内存中使用，新进程从文件和持久回执恢复。若使用文件监听，先订阅再补读，保留轻量检查以应对通知合并或丢失。[宿主调用点](../core/session-host.mjs)

**验收**　预填 1 MiB JSONL，完成初读后进行 25 次空闲检查，统计传入读取缓冲区的**正文字节数**应为 0。把一条中文消息在一个多字节字符中间分两次写入，完成换行后只收到一条。模拟截短、替换文件和关闭前最后一次追加，并断言已确认命令的协议投递次数仍为 1。[宿主夹具](../tests/session-host-selftest.mjs)

## 可直接运行的 R01 复现

这段命令在临时目录生成父历史，调用实际的分叉创建和删除函数，然后检查磁盘。它覆盖的是首次发消息前删除子会话的场景，宿主续接和父先删的完整验收见 R01。

```bash
node --input-type=module <<'NODE'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'clef-r01-'))
process.env.CLEF_HOME = join(root, 'clef')
process.env.CLEF_CODEX_HOME = join(root, 'codex')
try {
  const store = await import('./core/store.mjs')
  const { executeSessionFeature } = await import('./core/session-features.mjs')
  const nativeId = '11111111-1111-4111-8111-111111111111'
  const dir = join(process.env.CLEF_CODEX_HOME, 'sessions')
  const file = join(dir, 'rollout-fixture-' + nativeId + '.jsonl')
  const original = JSON.stringify({ fixture: 'parent-history' }) + '\n'
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, original)
  const parent = store.upsertSessionMeta('parent', {
    cwd: root, provider: 'codex', nativeSessionId: nativeId, status: 'completed',
    capabilities: { fork: true, transport: 'app-server' }
  })
  store.appendEvent('parent', { type: 'turn.snapshot', turnId: 't1',
    turn: { turnId: 't1', nativeTurnId: 'native-t1', status: 'completed', userMessage: 'first' } })
  const fork = await executeSessionFeature(parent, { type: 'fork', targetTurnId: 't1', clientMessageId: 'fork-1' })
  assert.ok(fork.ok && fork.forkSessionId, '应创建子会话')
  assert.ok(store.deleteBridgeSession(fork.forkSessionId), '应能删除未发送的子会话')
  assert.equal(readFileSync(file, 'utf8'), original, '删除子会话后父历史应完整')
  console.log('PASS 父历史仍可读取')
} finally {
  rmSync(root, { recursive: true, force: true })
}
NODE
```

2026-12-10 在本工作区运行时，创建和删除子会话两步均成功，随后读取父文件得到 `ENOENT`。R01 的这条验收应在同一段命令打印 `PASS 父历史仍可读取` 时通过。

## 实现时运行哪些检查

从仓库根目录执行。运行器第一个参数是报告标签，第二个参数是精确的测试文件名。只给标签会运行全套。表中是可运行的现有脚本，实施时将对应卡片的验收断言加到指定夹具。每个分支先跑与当次改动直接相关的一行。[隔离环境与结果汇总](../tests/run-regressions.mjs)

| 改动 | 首选定向命令 |
| --- | --- |
| R01 原生归属与删除 | `node tests/run-regressions.mjs R01 review-two-selftest.mjs` |
| R02 工作树的预览与清理 | `node tests/run-regressions.mjs R02 worktrees-selftest.mjs` |
| R03、R08、R12 的直接 API 路径 | `node tests/run-regressions.mjs direct direct-api-selftest.mjs` |
| R04 检查点 | `node tests/run-regressions.mjs R04 checkpoint-selftest.mjs` |
| R05 原生答复与审批 | `node tests/run-regressions.mjs R05 session-interaction-selftest.mjs` |
| R06 普通问题与显式结案 | `node tests/run-regressions.mjs R06 question-resolve-selftest.mjs` |
| R07 命令领取、中断与恢复 | `node tests/run-regressions.mjs R07 chat-foundation-selftest.mjs` |
| R09 精确等待与批次结果 | `node tests/run-regressions.mjs R09 v3-selftest.mjs` |
| R10 路由与 R17 收件箱 | `node tests/run-regressions.mjs host session-host-selftest.mjs` |
| R11 可移植历史、R12 的 Pi 路径 | `node tests/run-regressions.mjs replay chat-coverage-selftest.mjs` |
| R13、R14 项目和会话管理 | `node tests/run-regressions.mjs manage chat-experience-selftest.mjs` |
| R15 详情与轮询 | `node tests/run-regressions.mjs R15 optimization-selftest.mjs` |
| R16 原生历史 | `node tests/run-regressions.mjs R16 desktop-selftest.mjs` |

**当前验证基线**　2026-12-10 在隔离目录和随机本机端口运行了 `node tests/run-regressions.mjs plan-baseline question-resolve-selftest.mjs`。结果为 1 个脚本通过、4 组通过、0 个阻塞，其中包含 R06 指出的两条旧断言。R06 合入时应以替换后的断言作为验收标准。

## 兼容、发布与故障定位

1. **先更新读取与清理端。** 先让 R01 的删除端保护旧分叉来源，R05 的读取端理解原生待答，R07 的读取端保守解释旧 `dispatching`，随后启用各入口写入的新字段。已有宿主可在轮次结束后按现有机制回收，正在运行的旧请求仍按其原协议收尾。只在能证明归属、投递或文件位置时补齐旧记录，不做全库批量重写。
2. **验收记录实际生效的位置。** 文件操作记录测试用的 Git OID 或内容校验和。交互记录命令 ID、轮次、审批 ID、协议帧数。网关记录端点代号、是否收到正确假凭据和断开事件。结果不一致时，按“接收记录 → 领取者 → 实际输入帧 → 执行端终态 → 读侧投影”定位首个不同点。例如执行端已答而桌面仍待答，应先看 `approval.resolved` 的轮次与请求 ID。
3. **回退按已发生的副作用处理。** UI 映射或 MCP 输出可独立退回兼容读法。已经收到的命令继续凭原 ID 查询，已移动目录按 R13 进度继续，已恢复文件按 R04 指纹对账。涉及原生清理、工作树删除或新网关绑定的故障，保留新版归属检查、OID 检查和目标绑定，单独回退有问题的写入路径，避免旧实现重新处理已经在使用的新数据。
4. **发布候选执行集中回归。** 运行 `node tests/run-regressions.mjs release`，查看汇总的 `failed`、`blocked` 及各组结果。协议行为变动另记执行端版本、录制帧或真实运行来源。假的 CLI 通过覆盖的是调用链，真实账号验证范围单独记在现有实施记录中。[回归运行器](../tests/run-regressions.mjs) · [现有实施记录](./impl-log.md)
