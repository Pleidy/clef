# Clef 会话聊天架构方案：从根上解决（已确认，A–D 已实施）

> 研究对象：
> - [stablyai/orca](https://github.com/stablyai/orca)（v1.4.214，`945c2eab`，2026-12-09）
> - [pingdotgg/t3code](https://github.com/pingdotgg/t3code)（`0a3a3976`，2026-12-09）
>
> 两者均为 MIT，只借鉴架构与交互，不移植代码。
> 本文替代 `master-chat-ux-plan.md` 中「逐条修补」的实施路线；该文档里的交互决定（直接发送、停止/继续、无项目、重命名等）全部保留，改为建立在新架构上实现。

---

## 1. 为什么现在的问题会「修一个冒一个」

你最近遇到的问题，表面各不相同，根源只有四个：

| 现象 | 表面修法 | 真正的根源 |
| --- | --- | --- |
| 发送后气泡迟迟不出现；状态显示重复 | 前端乐观渲染、加快轮询 | **R1 每轮冷启动一个进程**，消息要等子进程起来才落盘；**R3 界面靠轮询文件快照** |
| 停止后只能发「继续」；运行中无法插话 | 用新消息模拟继续 | **R1** 没有常驻会话，中断只能杀进程，续接只能重开 |
| Codex 报「not writable」，只能让你手动执行 | 加「以完全访问重试」按钮 | **R4 权限是启动参数，不是对话**：`approval_policy=never`，CLI 想申请权限也没有通道 |
| 子会话要二次确认、「下一轮生效」标记、按会话角色禁用排队 | 逐个删掉 | **R2 没有统一的会话状态机和能力声明**，行为散落在 `isPlatformMaster`、`canQueueSession` 等角色判断里 |

这些根源对应 Clef 当前的运行模型：

```
界面 ──每 1–2.5 秒轮询──▶ monitor ──读──▶ ~/.clef 的 events/live 文件
                                              ▲
/api/reply ─▶ runner ─▶ 每轮拉起 worker-exec ─▶ spawn codex exec resume / claude -p
                                              （本轮结束进程退出）
```

- `core/runner.mjs:117` 每轮拉起一个 `worker-exec.mjs`。
- `core/worker-exec.mjs:371` 再拉起一次性的 CLI 进程。
- 用户消息由子进程写入 `turn_start` 后才进入记录（`core/worker-exec.mjs:299`）。
- 界面按固定间隔轮询（`monitor/app.js` 的 `FAST_POLL_MS`、`IDLE_POLL_MS`）。

只要这个模型不变，体验上的每个改进都要绕开它补一层，补丁之间互相牵制。

---

## 2. Orca 与 t3code 的共同答案

两个项目独立演化，却收敛到同一套结构。这说明它就是这类产品的「正确形状」。

### 2.1 一个对话对应一个常驻 CLI 进程，并且走双向协议
| 执行端 | Orca 用的协议 | t3code 用的协议 | 本机已有 |
| --- | --- | --- | --- |
| Claude Code | `--input-format stream-json` + `--permission-prompt-tool` | Claude Agent SDK（底层同为 stream-json） | ✓ 2.1.330 |
| Codex | `codex app-server`（JSON-RPC） | `codex app-server` | ✓ 0.173.0（标注 experimental） |
| OpenCode | ACP / 私有 `opencode serve` | ACP | ✓ `opencode acp` |
| pi | `jsonl-rpc` | 原生适配器 | 待确认版本 |
| Antigravity | ACP | ACP | ✓ `agy acp` |
| dsh | ACP | — | 待确认 |

有了常驻进程：
- 发送是向已存在的进程写一条消息，不再冷启动。
- 停止是协议里的中断命令，进程保留，随后可以原生续接。
- 运行中的新消息可以直接插进当前轮次（Orca 的 `steering: 'inject'`）。
- 权限请求以消息形式发回宿主，宿主转成界面上的审批卡片。

### 2.2 宿主拥有会话：租约、空闲回收、崩溃恢复
Orca 的 `agent-session-wire/host`：
- 每个对话由宿主持有一份**租约**（lease），保证同一时刻只有一个所有者：聊天界面、终端接管、另一台设备不会同时写同一个原生会话。
- 空闲时先向 CLI 确认「是否真的空闲」，再停止进程（`AgentSessionIdleConfirmation: idle | busy | unknown`）。
- 进程意外退出时区分「请求关闭」和「意外退出」，可以重新拉起并原生续接。

### 2.3 持久日志是唯一事实来源，发送是「命令」而不是「请求」
Orca 的 `agent-session-journal`，以及 t3code 的 orchestrator（Command → Event → Projection → Outbox）：
- 客户端为每条消息生成 `clientMessageId`。
- 宿主**先把「消息已接收」写入日志**，再投递给 CLI。
- 界面立即根据日志显示气泡；同一 ID 的回显只更新状态，不会重复。
- 投递结果有明确状态：已接受 / 已提交待确认 / 被拒绝 / 未知。Orca 的原则是「未确认的投递绝不自动重发」。
- 排队、编辑排队消息、停止时暂停队列，都只是日志上的操作。

### 2.4 能力声明驱动界面，不按执行端名字或会话角色分支
Orca 的 `AgentSessionCapabilities`：

```
rewind、fork（checkpoint | tip | portable）、compact、mcpServers、contextUsage、imagePrompts、
steering: 'inject' | 'queue'、approvalEnforcement: 'provider' | 'orca'
```

- 界面只看能力和会话状态决定按钮：发送、停止、继续、插话或排队、`/compact`、回退。
- 执行端不支持某项能力就隐藏入口或降级，不伪造。
- t3code 的原则相同：「不要伪造权限模式」「声明的能力在运行时失败就是 bug」。

### 2.5 推送而不是轮询
t3code 用 WebSocket，Orca 用 IPC 加流式发布：状态变化即时推送到所有窗口和设备。

---

## 3. 两个项目各自适合借鉴什么

| 维度 | Orca | t3code | 对 Clef 的取舍 |
| --- | --- | --- | --- |
| 定位 | 并行 agent IDE + 编排（协调者派发工作者）+ Bots | 多执行端聊天 GUI，远程与移动端优先 | **Orca 更接近 Clef**：都有「主会话派发子会话」的编排模型 |
| 执行端覆盖 | 含 Clef 的全部 6 种（含 dsh、agy） | 含 Codex、Claude、OpenCode、agy、pi | Orca 的执行端接入方式可以逐个参照 |
| 会话宿主 | 租约、空闲确认、聊天与终端互相交接 | 会话可停可恢复，线程独立于进程存在 | 采用 Orca 的租约模型：同时解决 Codex 写锁冲突和「终端接管」 |
| 日志与状态 | SQLite 日志，体量很大（数千个文件） | 事件溯源 + 命令回执 + Outbox（Effect） | 取 t3code 的**概念模型**（命令 → 事件 → 投影），用 Clef 现有的 JSONL 实现，不引入数据库 |
| 交互 | 聊天与终端互转 | 发送/停止/继续、排队可编辑、无项目、侧栏管理 | 交互以 t3code 为准（已整理在 `master-chat-ux-plan.md` 第 5 节） |
| 技术栈 | Electron、TS、大量依赖 | Effect、TS、pnpm monorepo | **都不照搬**：Clef 保持零依赖 Node + Swift 外壳 |

**结论**：架构骨架学 Orca（常驻会话宿主、租约、执行端协议、能力声明），数据模型学 t3code（命令、事件、投影、回执），交互细节学 t3code。实现上按 Clef 自身的轻量方式重写。

---

## 4. Clef 的目标架构

```
界面（SSE 推送 + 乐观渲染，按 clientMessageId 对账）
   │  POST /api/sessions/:id/commands  {type: send|stop|resume|steer|approve|rename…, clientMessageId}
   ▼
monitor（无状态网关：校验 → 写命令事件 → 通知宿主；GET /api/stream 推送投影变化）
   │                          ▲
   ▼                          │ 追加事件
~/.clef/sessions/<id>/events.jsonl  ← 唯一事实来源（命令、投递状态、CLI 输出事件）
   ▲                          │
   │ 追加事件                  ▼ 读取待投递命令（inbox）
会话宿主 session-host.mjs（每个对话一个，detached，持有租约）
   │  stdio 双向协议
   ▼
常驻 CLI：claude stream-json │ codex app-server │ opencode acp │ pi rpc │ agy acp │ dsh acp
         （不支持常驻的执行端 → 退回现有「每轮 exec」驱动，由能力声明告知界面）
```

### 4.1 会话宿主（把 `worker-exec.mjs` 从「每轮」改成「每会话」）
- 第一条消息时启动；**保持 detached**，monitor 或 MCP 重启不影响运行中的会话（保留 Clef 现有的可靠性优势）。
- 租约文件 `lease.json` 记录 `{pid, generation, owner: chat|terminal}`，保证单一所有者。
  - 「终端接管」改为：宿主交出租约、关闭 CLI → 终端用原生 TUI 打开同一会话 → 终端退出后宿主重新接管并原生续接。
  - 这同时根治 Codex 写锁被 desktop、terminal、exec 抢占的问题。
- 空闲 10 分钟（可配置）先确认 CLI 空闲，再关闭进程；下一条消息原生续接，无感。
- 崩溃时记录退出原因；有可续接的原生会话就自动重启宿主，否则把会话标为失败并提示。

### 4.2 日志 v2（在现有 `events.jsonl` 上演进，不换存储）
- 新增事件：
  - `command.accepted`：带 `clientMessageId`、类型和内容，由 monitor 同步写入，代表用户意图已提交。
  - `command.delivered` / `command.rejected` / `command.unknown`：由宿主写入。
  - `approval.requested` / `approval.resolved`。
- 投影：继续由 `core/store.mjs` 从事件计算 turns，新增「待投递 / 投递中」消息和审批状态。
- 队列就是「已接受、尚未投递」的 send 命令。编辑、移除、立即发送都写成新命令。
- 旧会话按现有格式读取，不迁移历史文件。

### 4.3 推送
- `GET /api/stream?sessionId=…` 以 SSE 推送投影增量（零依赖，自动重连）；侧栏用全局 SSE 推送列表变化。
- 轮询保留为断线后的兜底，不再承担实时性。

### 4.4 能力声明（扩展 `adapters/*.mjs` 的 `descriptor`）
```js
capabilities: {
  transport: "stream-json" | "app-server" | "acp" | "rpc" | "exec",  // exec = 每轮冷启动（兜底）
  steering: "inject" | "queue",
  interrupt: "native" | "signal",
  resume: "native" | "replay",
  approvals: "interactive" | "launch-flags",
  rewind, fork, compact, contextUsage, imagePrompts
}
```
- 输入框主按钮、排队或插话、审批卡片、`/compact`、回退等入口全部由「能力 × 会话状态」决定。
- `resume` 按真实协议声明：Codex app-server 支持原生继续；Claude stream-json 声明 `replay`，中断后向同一常驻进程发送固定续接指令，消息流只显示「继续」标签。任何执行端确认无法原生继续时自动退回 replay，不把能力缺失当作用户错误；投递结果未知时仍不自动重发。
- 删除 `isPlatformMaster`、`canQueueSession`、二次确认等按角色的分支。
- 「外部主会话控制的子会话」只作为一条提示文案，不再禁用操作。

### 4.5 权限：从「启动参数」变为「对话」
- **自动**：Claude 用 `--permission-mode auto` + `--permission-prompt-tool`；Codex app-server 用 `on-request` 审批，Clef 共享拒绝表继续生效。
- CLI 需要越界时发出请求，界面显示卡片：「允许一次 / 本会话允许 / 拒绝 / 以完全访问运行」。
- 交互式审批只共享不可逆高危命令硬拒绝表，不沿用 exec 的工具白名单；硬拒绝自动拒绝，Turbo 或本会话已允许的请求自动允许，其余交给用户。只读模式的写入请求也显示审批卡片，并提示可「以完全访问运行」。
- 「not writable 只能手动执行」从机制上消失。
- **Turbo**（完全访问）不再询问；**只读**、**接受编辑**照旧。
- 默认仍为「自动」，切换即时生效，不再显示「下一轮生效」。
- 你确认的 B（以完全访问重试本轮）保留，作为 `exec` 兜底驱动的权限方案。

### 4.6 MCP 编排保持不变
- `agent_start`、`agent_reply` 变为向宿主投递命令。
- `agent_wait` 仍然 0 token 阻塞在日志上，派发树、额度、写锁、工作树逻辑不变。
- 外部主会话（Claude Code、Codex 等通过 MCP 调用）完全无感。

---

## 5. 迁移路线（每一阶段都可独立交付、可回退）

| 阶段 | 内容 | 解决的问题 | 回退方式 |
| --- | --- | --- | --- |
| **A 地基** | 日志 v2（命令事件、`clientMessageId`）、SSE 推送、乐观渲染与对账、能力声明骨架、输入框状态机（发送/停止/继续/排队，含停止阶段与 500ms 防连点）、删除按角色的限制、单行运行状态、去掉「下一轮生效」 | 发送即显示；状态不重复；所有会话直接发送；按钮行为统一 | 所有执行端仍走 `exec` 驱动，只换数据通道 |
| **B 常驻宿主** | `session-host.mjs`、租约、空闲回收、崩溃恢复；**Claude stream-json** 与 **Codex app-server** 两个常驻驱动；插话、原生中断与续接；交互式审批卡片；终端接管改走租约交接 | 发送零冷启动；停止后原生继续；运行中插话；沙箱越界变为审批；写锁冲突 | 设置开关「常驻会话」，关闭即回到 `exec` 驱动 |
| **C 全覆盖** | OpenCode / Antigravity / dsh 走 ACP，pi 走 rpc；按能力开放回退、分叉、`/compact`、上下文占用；每轮检查点与 diff | 6 个执行端体验一致 | 单个执行端可单独回落 `exec` |
| **D 体验层** | 无项目会话 + 转为项目、重命名/置顶/归档/撤销、排队消息可编辑、`↑` 回溯、长粘贴转附件、完成通知（交互细节见 `master-chat-ux-plan.md` 第 5 节） | 日常使用效率 | 纯界面功能 |

> D 中不依赖常驻进程的项（重命名、无项目、通知）可以与 A 并行开发；其余按 A → B → C 顺序推进。

### 主要风险与对策
| 风险 | 对策 |
| --- | --- |
| `codex app-server` 仍标注 experimental，协议可能变化 | 启动时握手校验版本与能力；不兼容自动回落 `exec`；用录制的真实协议帧做回放测试（Orca、t3code 都这样做） |
| 常驻进程占用内存 | 空闲回收（默认 10 分钟）+ 同时常驻数量上限（默认 8，超出时回收最久未用的） |
| 代理端（如 ocgo）在常驻模式下的兼容性 | 代理端走同一驱动，只是环境变量不同；保留按代理端单独关闭常驻的开关 |
| 宿主与 monitor 都是 detached 进程，可能状态分裂 | 日志是唯一事实来源，宿主只追加事件；租约带 `generation`，过期的宿主写入被拒绝 |
| 测试不能跑真实 CLI | 为每种协议写假 CLI（stream-json、JSON-RPC、ACP 回放），沿用现有 fake CLI 测试体系 |

---

## 6. 与之前方案的关系
- `master-chat-ux-plan.md` 的所有交互决定保留，只是实现位置改变：
  - 乐观气泡、单行状态、停止/继续、直接发送 → 阶段 A。
  - 沙箱越界 → 阶段 B 的审批卡片；B（以完全访问重试）作为 `exec` 兜底。
  - 无项目、重命名、侧栏管理 → 阶段 D。
- 不再做「每轮冷启动上的补丁」，例如单纯加快轮询、用新消息模拟继续。

## 需要你确认
1. **方向**：采用「常驻会话宿主 + 命令日志 + 能力声明 + 推送」作为 Clef 会话的底层架构？
2. **顺序**：A → B（先 Claude、Codex）→ C → D，D 中的独立界面项与 A 并行？
3. **默认值**：常驻会话默认开启、空闲 10 分钟回收、最多同时常驻 8 个会话？
4. **执行方式**：每个阶段由 Codex 实施、我审查测试，每阶段完成后等你确认再提交？
