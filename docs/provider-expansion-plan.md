# Clef 多执行端扩展方案（v6）：解耦重构 + dsh / pi / OpenCode + 嵌套派发

> 状态：**草案 v6，待确认**　·　更新：2026-12-07　·　仍为方案阶段，未改业务代码
>
> **v6 变化：**
> - 权限默认值跟随配置：新执行端也默认 `auto`
> - 系统沙箱确定为可选能力
> - dsh 会话日志上传暂定关闭
> - **新增 §5.5「嵌套派发」**：Worker 也能派发子会话，用「派发树 + 共享额度」从机制上保证不会无限套娃
>
> 配套的界面改进见 [ui-redesign-plan.md](ui-redesign-plan.md)。
>
> **v5 的核心变化：按「开放优先、尽量少限制」重新设计。**
> - 删掉派发代理、权限封顶、目录白名单、配置防篡改、默认禁读等限制性设计
> - 不加隐式限制：权限档位完全由用户配置决定（v6：默认 `auto`，选 `turbo` 即全开放）
> - 系统沙箱降为可选能力，默认关闭，放到最后一个阶段
> - 改动面从 18 个提交缩减到 14 个

## 0. 决策记录

| # | 问题 | 结论 |
|---|---|---|
| 1 | DeepSeek 用模型还是用 dsh | 都支持，用户自己选执行端 |
| 2 | 先重构还是先接入 | 先做解耦重构 |
| 3 | 新增哪些执行端 | dsh、pi、OpenCode |
| 4 | Master / Worker | 每个执行端都支持，用户自己选 |
| 5 | 「执行端 × 模型来源」两维架构 + 协议迁移 | ✅ |
| 6 | 接入顺序 | ✅ OpenCode → pi → dsh |
| 7 | 本机安装 pi、dsh 用于实测 | ✅ |
| 8 | Master 派发 Worker 的权限封顶 | ❌ **不做**（v4 → v5） |
| 9 | Worker 的工作目录限制 | ❌ **不限制**（v4 → v5） |
| 10 | job 文件挪到 `STATE_DIR/jobs/` | ✅ 做（内部整理，不限制任何行为） |
| 11 | OpenCode / pi 改写自己的配置 | ✅ **不限制**（v5 补充） |
| 12 | 总原则 | ✅ **尽量少限制，默认全开放**，避免需要人工反复纠正的设计（v5 补充） |
| 13 | 系统沙箱（v3 同意「默认开启 + 默认禁读敏感目录」） | 按第 12 条改为**可选、默认关闭**（v5，见 §4） |
| 14 | 派发代理（v3 同意） | 沙箱默认关闭、Master 不进沙箱以后，**不再需要，已删除**（v5，见 §5.3） |
| 15 | 权限默认档位 | ✅ **跟随配置**：配置是 `auto` 就是 `auto`；新执行端的默认值同样是 `auto`（v6） |
| 16 | 系统沙箱（P7） | ✅ 保留为**可选功能**，默认关闭（v6） |
| 17 | dsh 会话日志上传 | ✅ **暂定关闭**，设置里可以打开（v6） |
| 18 | Worker 能否派发子会话 | ✅ **允许**，但要用更安全、能从根本上杜绝无限套娃的机制 → §5.5（v6，待确认） |

---

## 1. 目标架构：「执行端 × 模型来源」两个维度分开

现在「API Key 服务商」的协议直接决定执行端（`anthropic → claude`、`openai → codex`），这个 1:1 绑定写死在：

- `core/launch-context.mjs:20`
- `core/runner.mjs:169`
- `core/models.mjs:48`
- `monitor/server.mjs:785`
- `monitor/app.js:2125 / 2505 / 3193`

改为两个独立的选择：

| 执行端 \ 模型来源 | 本机登录 | Anthropic Messages | OpenAI Responses | OpenAI Chat Completions |
|---|---|---|---|---|
| Codex | ✅ 现有 | ❌ | ✅ 现有 | ❌（Codex 已不支持 chat） |
| Claude Code | ✅ 现有 | ✅ 现有 | ❌ | ❌ |
| Antigravity | ✅ 现有 | ❌ | ❌ | ❌ |
| dsh | ✅ | ✅ `anthropic-messages` | ✅ `openai-responses` | ✅ `openai-completions` |
| pi | ✅ | ✅ `anthropic-messages` | ✅ `openai-responses` | ✅ `openai-completions` |
| OpenCode | ✅ | ✅（provider 包待实测） | ✅（待实测） | ✅ `openai-compatible` |

DeepSeek 举例：建一个「DeepSeek」服务商（`https://api.deepseek.com/anthropic`），可以任选 Claude Code / dsh / pi / OpenCode 来跑。dsh、pi、OpenCode 也内置了 DeepSeek，用本机登录模式只需要设置 `DEEPSEEK_API_KEY`。

---

## 2. 三个新执行端：能力调研结果

| 能力 | **dsh** | **pi** | **OpenCode** |
|---|---|---|---|
| 版本 / 本机 | npm `0.2.2-rc.5`，开发者预览，未安装 | npm `1.8.0`（Node ≥22.19，本机 22.20 ✅），未安装 | `1.2.9` ✅ 已安装 |
| 单轮非交互 | `dsh --profile headless --json -` | `pi --mode json` | `opencode run --format json` |
| 事件格式 | NDJSON，**字段没有文档** ⚠️ | JSONL，文档完整（`session` → `agent_start` → `message_update`（`text_delta`/`thinking_delta`/`toolcall_*`）→ `tool_execution_start/end` → `message_end` → `agent_end` → `agent_settled`） | JSONL，已从本机二进制确认：`step_start` / `text` / `reasoning` / `tool_use` / `step_finish` / `error`，每条都带 `sessionID` |
| 流式粒度 | 待实测 | token 级 | 段落级 |
| prompt 输入 | stdin（`-`） | stdin | stdin（二进制确认：非 TTY 时读 `Bun.stdin.text()`） |
| 续接 / 分叉 | `--session-id` / ❌ | `--session` / `--fork` | `-s` / `-s … --fork` |
| 工作目录 | spawn cwd | spawn cwd | `--dir` |
| 模型 / 思考强度 | `--patch` 配置层 | `--model` / `--thinking off…max` | `-m` / `--variant` |
| Usage | 待实测 | ✅ 含美元 cost | `step_finish` 中（待实测字段） |
| 全开放怎么开 | `--permission-mode danger-full-access --approval-policy never` | 默认就是全开放（没有沙箱、没有审批） | `OPENCODE_PERMISSION` 全部设为 `allow` |
| 限制模式用什么实现（用户主动选择时） | 自带预设 | 扩展 `tool_call` 拦截 | `OPENCODE_PERMISSION` 规则 |
| 注入配置 | `--patch <file>` | `-e` / `--agent-dir` / `--session-dir` / `--append-system-prompt` | `OPENCODE_CONFIG_CONTENT` |
| MCP | patch 挂载 `dsh-mcp-client`（格式待查） | 内置，`mcpServers.<n>.timeout`（秒，默认 60，进度通知会重置计时） | `mcp.<n>`（local） |
| 接管 | headless 续接（弱） | `pi --session <id>`（TUI） | `opencode -s <id>`（TUI） |

---

## 3. 三个新 adapter 的设计要点

### 3.1 OpenCode（`adapters/opencode.mjs`）

```
argv:  run --format json --dir <cwd> [--title t] [-m provider/model] [--variant e]
           [-s <id> [--fork]] [--agent plan（仅 read-only）]
stdin: prompt
env:   OPENCODE_CONFIG_CONTENT（自定义服务商、Master 的 clef MCP）
       OPENCODE_PERMISSION（按权限模式生成；turbo = 全部 allow）
       服务商密钥（只放环境变量，配置里用 {env:VAR} 引用）
```

- 本机 1.2.9 用 V1 配置格式（`permission` 对象，键为 `edit` / `bash` / `webfetch` / `doom_loop` / `external_directory`），官网已是 V2（`permissions` 数组、`mcp.servers`）。adapter 按版本生成对应格式
- 全开放时，`external_directory` 和 `doom_loop` 也设为 `allow`；否则 run 模式会把需要询问的操作**自动拒绝**，用户会遇到意外的拦截
- 运行中被拒绝的操作表现为 `tool_use(status=error)` → 映射成 `deniedAction`
- 会话状态变成 `idle` 时 run 退出；失败时会先发 `error` 事件

### 3.2 pi（`adapters/pi.mjs`）

```
argv:  --mode json [--session <id> | --fork <id>] [-n title] [--model m] [--thinking e]
       [--append-system-prompt <guardrails>]
       [-e <Clef>/adapters/pi/clef-guard.ts]        ← 只在非 turbo 模式下加载（§4.2）
       [Master: -e builtin:mcp + mcp.json | Worker: --no-mcp]
stdin: prompt      cwd: job.cwd
```

- 收到 `agent_settled` 才算本轮结束；最后一条 `role=assistant` 的 `message_end` 是最终回复
- 自定义服务商：生成临时 `models.json`（`apiKey: "$CLEF_CUSTOM_API_KEY"`），放在 Clef 管理的 `--agent-dir` 下；本机登录模式用用户自己的 `~/.pi/agent`

### 3.3 dsh（`adapters/dsh.mjs`）

```
argv:  --profile headless --patch <Clef patch.yml> --json [--session-id id]
       --permission-mode <preset> --approval-policy never -
env:   服务商密钥      cwd: job.cwd
```

- 使用用户自己的 `DSH_HOME`，复用设置页已保存的 Key；Clef 的定制（模型、思考强度、自定义服务商、Master 的 MCP）通过 `--patch` 叠加
- 默认 `auto` → `workspace-write`；选 `turbo` → `danger-full-access`
- 会话日志上传：dsh 默认把会话日志上传给 DeepSeek。这是数据外发，不是对 agent 行为的限制，所以单独做一个开关：**「允许 dsh 上传会话日志」默认关闭**（已确认）
- 退出码 0 = completed；记录测试过的版本，遇到未测试的版本只**提示**，不阻止启动

---

## 4. 权限模型：开放优先

### 4.1 原则

1. **权限跟随配置**：新执行端的默认档位和现有执行端一样是 `auto`，用户选 `turbo` 就是完全开放。除了用户所选档位本身的含义，不加沙箱、审批、目录限制，也不禁止改自己的配置
2. **限制只在用户主动选择时生效**：Clef 现有的四档权限（read-only / accept-edits / auto / turbo）保留，作为用户可以选的选项，各执行端尽量给出一致的含义
3. **不做「为安全而加」的隐式限制**：不做权限封顶、目录白名单、敏感目录禁读、配置防篡改
4. **限制被触发时必须看得见**：守卫或权限规则拦截了什么，都以「被拒绝的操作」显示在会话里，方便用户一键提升权限后续接

### 4.2 各执行端在四档权限下的行为

| 权限 | pi | OpenCode | dsh | 说明 |
|---|---|---|---|---|
| turbo | 不加载守卫，所有工具可用 | 全部 `allow`（含 `external_directory`、`doom_loop`） | `danger-full-access` | 完全开放 |
| **auto（默认）** | 守卫只拦截破坏性命令黑名单 | 规则同左 | `workspace-write` | 用户主动选择时生效 |
| accept-edits | 守卫：bash 走白名单 + 黑名单 | 规则同左 | `workspace-write` | 同上 |
| read-only | 守卫：只放行只读工具和只读命令 | `--agent plan` + 规则同左 | `read-only` | 同上 |

- 黑名单和白名单直接复用 `adapters/claude.mjs` 现有的三张表（`CLAUDE_READONLY_ALLOWED_TOOLS` / `CLAUDE_WORKER_ALLOWED_TOOLS` / `CLAUDE_WORKER_DISALLOWED_TOOLS`），抽到 `core/policy.mjs` 共用。**不新增任何规则**
- pi 守卫扩展（`adapters/pi/clef-guard.ts`）利用 pi 官方的 `tool_call` 事件，返回 `{ block: true, reason }` 拦截；json 模式下没有界面，只做确定的放行或拒绝，不询问。**turbo 下不加载**

### 4.3 系统沙箱：可选能力（P7，默认关闭）

v3 设计的 Seatbelt 进程级沙箱（本机 macOS 26.5 实测有效：工作区外写入被拦截，网络和 git 正常）保留为**可选能力**：

- 设置 → 安全 → 「为以下执行端启用系统沙箱」，**默认一个都不勾**
- 勾选后，只对该执行端在 accept-edits / auto 档位下的 **Worker** 生效，turbo 和 Master 一律不套
  - Master 不套沙箱，它派发 Worker 就和现在完全一样，**不需要派发代理**
- 不默认禁读任何目录；需要的话，用户可以自己在设置里加
- 实现放在 P7（三个 adapter 都接完之后）；如果你觉得用不上，可以直接不做

### 4.4 现有执行端不受影响

Codex / Claude / Antigravity 的权限逻辑、argv、默认值**都不变**。现有 settings 里每个执行端的默认档位是 `auto`（`core/store.mjs:69`），保持不变（已确认）。

---

## 5. Master 角色

### 5.1 平台 Master（Clef 启动 `role=master` 的会话，并注入 `clef` MCP）

| 执行端 | 注入方式 | Worker 不挂 clef MCP（沿用现有防递归设计） |
|---|---|---|
| Codex / Claude / Antigravity | 现有 | 现有 |
| OpenCode | `OPENCODE_CONFIG_CONTENT` → `mcp.clef` | 配置里不加 `clef`；用户全局配置如果有 `clef`，就覆盖为 `enabled:false` |
| pi | Clef 管理的 `--agent-dir` 下写 `mcp.json`（`timeout: 43200`）+ `-e builtin:mcp` | `--no-mcp` |
| dsh | patch 挂载 MCP | patch 不挂 MCP |

Worker 不挂 clef MCP 是现有行为（`mcp/server.mjs:359`）。v6 用 §5.5 的嵌套派发替代：Worker 也挂 clef MCP，由派发树机制防止套娃。

### 5.2 用户自己的 CLI 当 Master（设置页「集成」一键安装 clef MCP）

- OpenCode：`opencode mcp add`，或写入 `~/.config/opencode/opencode.json`
- pi：`pi mcp add clef -- node <server>`
- dsh：写入 `$DSH_HOME/cordis.patch.yml`

### 5.3 派发：沿用现有直接 spawn

Master 默认不进任何沙箱，`clef` MCP 继续直接 spawn `worker-exec`（`core/runner.mjs:153`），**和现在完全一样**。v3/v4 的派发代理、token、R1-R5 规则**全部删除**。

### 5.4 0-token 等待

新执行端统一用阻塞式 `agent_wait`。给 `agent_wait` 加 **MCP 进度通知**：客户端提供了 `progressToken` 时，每 30s 发一次，避免 pi 默认 60s 的 MCP 超时。`WAIT_HELP` 改为按 descriptor 的 `callerWaitStrategy` 生成。


### 5.5 嵌套派发：允许 Worker 派发子会话，并从机制上杜绝无限套娃

#### 5.5.1 套娃问题的五个根源

| 根源 | 表现 | 只限制深度能解决吗 |
|---|---|---|
| ① 深度无界 | A → B → C → … 一直往下派 | 能 |
| ② 总量无界 | 每层派 4 个，深度 3 就有 84 个会话 | ❌ 深度限制挡不住指数扩张 |
| ③ 环路 | A 派 B，B 又给 A 发消息，来回乒乓 | ❌ |
| ④ 原样转派 | 子会话把自己收到的任务原封不动再派下去 | ❌（只会在撞到深度上限时才停） |
| ⑤ 自锁死 | 父会话占着工作区写锁在等子会话，子会话却在排队等父会话释放写锁 | ❌ 这是死锁，不是套娃，但嵌套后一定会遇到 |

所以「本质上解决」不能只靠深度上限，需要一个**能证明一定会停下来**的机制。

#### 5.5.2 核心机制：派发树 + 共享额度

1. **派发树**：每个会话记录 `rootSessionId`（树根）、`parentSessionId`、`depth`。这些信息由 Clef **在服务端写入**：
   - worker-exec 启动会话时，把 `CLEF_SESSION_ID` 和 `CLEF_ROOT_ID` 注入它的 clef MCP 进程
   - MCP 从环境变量识别「是谁在派发」，不再依赖模型传入的 `master_session_id`
2. **共享额度（终止性保证）**：每棵树有一个**固定的会话额度** B（默认 16，可配置），记在 `STATE_DIR/trees/<rootId>.json`，并发更新时加文件锁（与现有工作区 ledger 的做法一致）。
   - 每派发一个新会话，额度原子地减 1
   - 额度是有限的，而且只减不增，所以一棵树里的会话总数 ≤ B。**无论深度多少、扇出多少，派发都必然会停下来**，这是数学上的保证，不是靠模型自觉
3. **只能向下派发、向下发消息（无环）**：
   - 会话只能新建自己的子会话，或者给**自己的后代**发 `agent_reply` / `agent_interrupt`
   - 不能给祖先或别的分支发消息；结果只能通过「子会话完成 → 父会话 `agent_wait` 拿到结果」向上传
   - 这样派发关系一定是一棵树，不可能有环 → 解决 ③
4. **原样转派检测**：新任务的 prompt 规范化（去掉空白和 Clef 注入的前导规范）后取哈希；如果和任何祖先的任务哈希相同，就拒绝，并提示「这是你收到的原任务，请直接执行，或者拆成不同的子任务」 → 解决 ④
5. **深度上限 D**（默认 3，可配置）：这只是第二道保险，主要是为了界面可读、成本可控。额度才是真正的终止保证 → 配合 ① 和 ②

#### 5.5.3 避免死锁和孤儿

| 机制 | 说明 |
|---|---|
| **写锁属于整棵树** | 工作区写锁的持有者从「会话」改为「派发树」。同一棵树里的后代写同一个工作区时，共享这把锁，不再排在自己祖先后面 → 解决 ⑤。不同树之间仍然按现有策略排队或切 worktree |
| **只在运行中才能派发** | 只有处于活动轮次（running）的会话才能派发；会话结束后，它残留的 MCP 进程无法再派发 → 不会出现孤儿会话继续繁殖 |
| **级联中断** | 中断一个会话时，它的整棵子树一起中断（UI 上二次确认「同时中断 N 个子会话」） |
| **并发** | 同一棵树内同时运行的会话数沿用现有的 `maxParallel`（默认 3），超出的排队，不拒绝 |

#### 5.5.4 额度用完时的行为

额度用完时，派发工具**不报错中断**，而是返回：

> 本次协作的派发额度已用完（16/16），请直接在当前会话里完成剩余工作。

模型收到后会继续自己干。中控版面的摘要条显示「派发 7/16」，用户可以在会话里一键「追加 8 个额度」。

#### 5.5.5 Worker 怎么拿到 clef MCP、怎么等待

| 执行端 | Worker 挂 clef MCP 的方式 | 等待方式 |
|---|---|---|
| Codex | 当前 Worker 会把 `clef` 从允许列表里删掉（`adapters/codex.mjs:130-140`），改为保留 | 阻塞 `agent_wait`（设置 `mcp_servers.clef.tool_timeout_sec`） |
| Claude | 当前 Worker 用 `EMPTY_MCP_FILE`，改为 Worker 版 MCP 配置 | **阻塞 `agent_wait`**：headless 的 `claude -p` 一轮结束进程就退出，不能用「后台命令 + 自动唤醒」。同时设置 `MCP_TOOL_TIMEOUT` |
| Antigravity | 当前靠 `AGENT_BRIDGE_ROLE=worker` 在 MCP 内拒绝，改为按派发树判定 | 阻塞 `agent_wait`（超时待实测） |
| OpenCode / pi / dsh | 同 §5.1 的 Master 注入方式 | 阻塞 `agent_wait` + 进度通知 |

`callerWaitStrategy` 因此要按「执行端 × 角色」来决定：headless Worker 一律 `blocking`；只有交互式的 Claude 主会话继续用 `background-bash`。

保持不变的现有规则：`read-only` 会话不挂 clef MCP（`core/runner.mjs:197`，只读会话本来就不编排）。

#### 5.5.6 设置项（放在「常规」页，见界面方案 §5）

| 设置 | 默认值 |
|---|---|
| 允许子会话继续派发 | 开 |
| 每次协作最多会话数（额度 B） | 16 |
| 最大派发深度 D | 3 |

#### 5.5.7 数据与代码改动

- **session meta 新增**：`rootSessionId`、`parentSessionId`、`depth`、`promptHash`
- **旧数据迁移**：已有会话的 `parent = masterSessionId`，`depth = 1`
- **新增** `core/dispatch-tree.mjs`：额度账本、祖先链查询、无环校验、原样转派检测（纯函数 + 文件锁）
- `core/runner.mjs`：`startWorkerSession` 在派发前调用树校验并扣额度；工作区写锁改为按树持有；中断改为级联
- `core/worker-exec.mjs`：注入 `CLEF_SESSION_ID` / `CLEF_ROOT_ID`；会话结束时把它标记为「不可派发」
- `mcp/server.mjs`：去掉 `IS_WORKER` 一刀切拒绝（`:359`），改为按树校验；`agent_reply` / `agent_interrupt` 增加「必须是自己的后代」校验
- 各 adapter：Worker 也注入 clef MCP（上表）
- 中控版面：会话行按树缩进（`↳`），摘要条显示额度

#### 5.5.8 测试（`tests/nested-dispatch-selftest.mjs`）

- 额度：在 fake CLI 里写一个「每次都派 2 个子会话」的递归脚本，验证总数刚好停在 B
- 深度：超过 D 时被拒
- 无环：子会话给父会话 `agent_reply` 被拒
- 原样转派：转派原任务被拒，派发不同的子任务可以通过
- 写锁：父子写同一工作区时不死锁（父会话等子会话，子会话立即运行）
- 级联：中断根会话后，整棵子树都进入 interrupted
- 孤儿：父会话结束后，残留的 MCP 进程派发被拒

---

## 6. 解耦重构（P1）

### 6.1 Descriptor 接口

```js
export const descriptor = {
  id, aliases, label, color, binEnv, binName,
  catalog: { models, efforts, defaultModel, defaultEffort },
  defaults: { permissionMode, guardrails, extraProfileFields },
  customProtocols: ["anthropic", "openai-responses", "openai-chat"],
  capabilities: { fork, master, takeover: "tui" | "headless" | null, nativeSessions, quota,
                  streaming: "token" | "block", permissionModes },
  successRule: "exitCode" | "resultEvent",
  interruptSignal: "SIGTERM" | "SIGINT",
  callerWaitStrategy: "blocking" | "background-bash" | "background-generic",
  // 可选钩子
  preflight, prepareEnv, authProbe, loginCommand, normalizeUsage, mergeUsage,
  listModels, integration, quota, nativeSessions, liveTimeline,
};
```

（v4 的 `sandbox` 字段移到 P7 再加。）

### 6.2 逐文件改动清单

| 文件 | 写死的位置 | 改法 |
|---|---|---|
| `adapters/index.mjs` | 整个文件 | 改成注册表：`ADAPTERS / PROVIDER_IDS / PROVIDER_CATALOG / normalizeProvider / getDescriptor / driversForProtocol` |
| `core/worker-exec.mjs` | 261、511、592-596 | 读 `interruptSignal / successRule / normalizeUsage / mergeUsage` |
| `core/runner.mjs` | 20/351、150、169、352、358、509 | `preflight`、`capabilities.fork`、`customProtocols` 校验；job 文件挪到 `STATE_DIR/jobs/` |
| `core/launch-context.mjs` | 20、23-48、56-70 | Claude 专用的环境变量处理搬进 `claude.prepareEnv()` |
| `core/store.mjs` | 55、62-75、172-176、200、237-239、280、902-905 | 遍历注册表；`ensureMasterMcpFile(caller)`；协议迁移 |
| `core/usage.mjs` | 7-16 | 移进各 adapter |
| `core/quota.mjs` | 25-134 | 遍历带 `quota` 钩子的 adapter |
| `core/cli-auth.mjs` | 11-431 | 遍历注册表，调用 `authProbe` |
| `core/integrations.mjs` | 10-163 | 遍历带 `integration` 钩子的 adapter |
| `core/models.mjs` | 7-166 | 调用 `listModels`（pi：`--list-models`，OpenCode：`opencode models`） |
| `core/native-sessions.mjs` | 287-416 | 只把 label/takeover 改成查注册表 |
| `core/view.mjs`、`core/wait.mjs` | 52-55、153 | 改为 `liveTimeline` 钩子 |
| `mcp/server.mjs` | 45-62、324-329、499、526-528 | 枚举、等待提示通用化；加进度通知 |
| `monitor/server.mjs` | 33-35、96-100、181-182、319-367、537-541、711、762-808、1312 | 新增 `GET /api/providers`；校验全部查注册表 |
| `monitor/app.js` | 72-73、127、497-501、1335、2125-2217、2362、2421、2505-2610、2835、2878、3111、3193、3822 | 改为由 `/api/providers` 渲染 |
| `monitor/index.html` | 75-77、274-276、384-386 | 改为空容器 |
| `monitor/styles.css` | `.provider-*` | 读 descriptor 的 `color`，并提供通用兜底样式 |
| `cli.mjs` | 48、105 | 默认值改为读 `settings.defaultProvider` |
| **新增** `core/policy.mjs` | — | 三张命令表从 `claude.mjs` 抽出来共用 |

### 6.3 现有三个执行端的 descriptor 取值（重构后行为必须和现在一致）

| 字段 | codex | claude | antigravity |
|---|---|---|---|
| `aliases` | — | — | `["agy"]` |
| `customProtocols` | `["openai-responses"]` | `["anthropic"]` | `[]` |
| `defaults.permissionMode` | `auto`（现值） | `auto`（现值） | `auto`（现值） |
| `successRule` | `exitCode` | `exitCode` | `resultEvent`（`worker-exec.mjs:511`） |
| `interruptSignal` | `SIGTERM` | `SIGTERM` | `SIGINT`（`worker-exec.mjs:261`） |
| `callerWaitStrategy` | `blocking` | `background-bash` | `background-generic` |
| `capabilities.fork` | ✅（`runner.mjs:352`） | ❌ | ❌ |
| `capabilities.nativeSessions` | ✅ | ✅ | ❌ |
| `capabilities.quota` | ✅ passive | ✅ passive | ✅ active（`quota.mjs:134`） |
| `capabilities.streaming` | `block` | `token` | `token` |
| `mergeUsage` | `replace`（`worker-exec.mjs:595`） | `add`（`:596`） | `none`（`:592`） |
| `preflight` | Codex 写锁检查（`codex-lock.mjs`） | — | `checkAgyVersion`（`runner.mjs:351`） |
| `prepareEnv` | 自定义服务商时删除 `OPENAI_*`（`launch-context.mjs:36`） | OAuth / 自定义服务商 / 代理守卫（`launch-context.mjs:23-48`）+ OAuth 状态检查（`:56-70`） | — |
| `liveTimeline` | rollout 增量解析（`view.mjs:55`、`wait.mjs:153`、`monitor/server.mjs:322`） | — | — |
| `defaults.extraProfileFields` | — | `authMode`、`proxyGuard` | — |
| `defaults.deep / standard` | `gpt-6.1-sol` / `max` | 空 | 空 |

- `AGY_CLI_DISABLE_AUTO_UPDATE`（`launch-context.mjs:21`）现在对所有执行端都设置，P1 保持原样，以保证 env 快照不变
- **等价性检查**：在 `tests/desktop-selftest.mjs`、`tests/v3-selftest.mjs` 里加断言，对比「重构前抄下来的期望值」和「descriptor 驱动的结果」，覆盖 argv、env 键集合、成功判定、中断信号、usage 合并

### 6.4 提交拆分

每个提交都要能单独通过全部 selftest：

| # | 提交 | 验证 |
|---|---|---|
| C1 | descriptor + 旧三端取值；注册表生成 `ADAPTERS / PROVIDER_CATALOG / normalizeProvider` | argv 快照不变 |
| C2 | worker-exec 改读 `successRule / interruptSignal / mergeUsage`；`usage.mjs` 分派 | fixture 回放三端，结果不变 |
| C3 | runner、launch-context 改读 `preflight / prepareEnv / capabilities.fork` | `v3-selftest` 的 env 断言 |
| C4 | settings 默认值和校验遍历注册表 | 旧 settings 读出来完全一致 |
| C5 | cli-auth、integrations、quota、models 改为钩子遍历 | `desktop-selftest` |
| C6 | `mcp/server.mjs` 的枚举和提示通用化 | 工具 schema 内容不变 |
| C7 | `core/policy.mjs` 抽出三张命令表 | Claude argv 快照不变 |
| C8 | `tests/registry-selftest.mjs`（fake adapter 只加一个文件就能生效） | 新测试通过 |
| — | **P1a 完成** | |
| C9-C10 | P1b：协议扩展 + `defaultDriver` + 迁移 + `driversForProtocol` 校验 | 迁移测试 |
| C11-C12 | P1c：`/api/providers` + 前端动态渲染 | `desktop-ui-selftest` + `desktop-ui-smoke` |
| C13 | job 文件挪到 `STATE_DIR/jobs/` | `workspace-selftest` |
| C14 | `agent_wait` 进度通知 | 用模拟 MCP 客户端验证 |
| — | **P1e 嵌套派发（§5.5）** | |
| C15 | `core/dispatch-tree.mjs`：额度账本、祖先链、无环、原样转派检测 + 单测 | `nested-dispatch-selftest` 的纯函数部分 |
| C16 | session meta 加 lineage + 迁移；runner 派发前校验并扣额度；MCP 改为按环境变量识别身份 | 额度和深度用例 |
| C17 | 写锁按树持有；级联中断；结束后禁止派发 | 写锁、级联、孤儿用例 |
| C18 | 各 adapter 给 Worker 注入 clef MCP，并按角色选择等待方式 | 各端 argv 快照（Worker 新增 MCP 配置） |

---

## 7. 数据模型变更（`settings.json`）

```jsonc
{
  "defaultProvider": "codex",
  "providers": {
    "codex": {…}, "claude": {…}, "antigravity": {…},          // 不变
    "opencode": { "deep": {…}, "standard": {…}, "guardrails": {…},
                  "permissionMode": "auto",                     // 跟随配置，默认 auto
                  "defaultCwd": "", "allowMasterOrchestration": true },
    "pi":  { …同上 },
    "dsh": { …同上, "allowSessionLogUpload": false }
  },
  "customProviders": [{
    "id": "deepseek", "name": "DeepSeek",
    "protocol": "anthropic",                      // anthropic | openai-responses | openai-chat
    "baseUrl": "https://api.deepseek.com/anthropic", "apiKey": "…",
    "defaultDriver": "claude",                    // 新建会话时默认用哪个执行端，可随时改
    "models": ["deepseek-v4-pro", "deepseek-flash"], "deep": {…}, "standard": {…}
  }],
  "experimentalProviders": false,                 // 新执行端总开关（已确认）
  "sandbox": { "applyTo": [] }                    // P7 才加；默认空 = 不启用
}
```

迁移规则：

- `protocol: "openai"` → `openai-responses`
- 没有 `defaultDriver` 时按旧规则补齐（anthropic → claude，openai-responses → codex）
- 缺少的执行端用 descriptor 的默认值补齐

---

## 8. UI 变更

1. **新建会话**：执行端下拉框包含 6 个执行端（新执行端在「实验性」开关打开后才显示）。选了服务商后，只显示兼容的执行端，默认选中 `defaultDriver`
2. **设置 → 执行端**：tab 由注册表生成；显示安装状态、版本、登录状态
3. **设置 → API Key 服务商**：协议增加 `OpenAI Chat Completions 兼容`；新增「默认执行端」；预置 DeepSeek 模板
4. **设置 → 集成**：新增 OpenCode / pi / dsh 的 MCP 一键安装
5. **会话详情**：被拦截的操作显示为「被拒绝的操作」，旁边加一个「以 turbo 续接」按钮，一键提升权限后继续
6. **不新增风险警告弹窗**；dsh 只在设置页标一个「开发者预览」标签

---

## 9. Stage 0 实测清单（P2）

在 scratchpad 的一次性 git 仓库里，每个执行端跑下面这些场景，原始输出存到 `tests/fixtures/<provider>/<scene>.jsonl`：

| # | 场景 | 要确认的事 |
|---|---|---|
| S1 | 新建会话，问答 | 事件序列、会话 ID、最终回复、usage |
| S2 | 续接 S1 | 会话 ID 不变 |
| S3 | turbo 下写文件、跑 `npm test`、写工作区外的文件、改自己的配置 | **全部畅通，没有任何拦截或询问**（验证全开放真的生效） |
| S4 | read-only / accept-edits 下尝试被禁止的命令 | 拦截原因能回传给模型，并显示为 `deniedAction` |
| S5 | 错误的 API Key | 失败事件、退出码 |
| S6 | 运行中发 SIGTERM | 进程树清理干净、会话状态正确 |
| S7 | 分叉（pi / OpenCode） | 新会话 ID |
| S8 | Master 调用 `agent_run` + `agent_wait` | MCP 注入可用；等待超过 60s 不超时 |
| S9 | 自定义服务商（DeepSeek Anthropic / OpenAI Chat） | 配置注入可用；密钥不出现在 argv 和 raw.log 里 |
| S10 | dsh 专项 | `--patch` 能覆盖模型；关闭上传开关后确实不上传 |
| S11 | OpenCode 专项 | V1 `OPENCODE_PERMISSION` 全部 allow 后没有自动拒绝；`step_finish` 的 tokens/cost 字段 |

---

## 10. 测试计划

| 层次 | 内容 |
|---|---|
| 单元 | 各 adapter 的 `buildCommand` argv 快照（四档权限 × 新建/续接/分叉 × Master/Worker × 本机/自定义服务商）；`parseStreamLine` 用 fixture 回放 |
| 注册表 | `tests/registry-selftest.mjs` |
| 等价性 | §6.3 的旧三端断言 |
| 迁移 | `openai` → `openai-responses`，`defaultDriver` 被补齐 |
| 开放性 | turbo 下生成的 `OPENCODE_PERMISSION` 全为 allow、pi 不加载守卫、dsh 为 `danger-full-access`；auto 下只有黑名单生效 |
| 守卫 | 非 turbo 档位下，pi 守卫和 OpenCode 规则对三张表的判定与 Claude 一致 |
| 回归 | 现有 `tests/*selftest*` 全绿 |
| 端到端 | 每个新执行端跑一次 S1 + S3（需要 Key，手动触发） |

---

## 11. 分阶段计划

| 阶段 | 内容 | 依赖 |
|---|---|---|
| **P1a** | 后端注册表 + descriptor + `core/policy.mjs`（C1-C8） | — |
| **P1b** | 服务商解耦（C9-C10） | P1a |
| **P1c** | 前端注册表（C11-C12） | P1a |
| **P1d** | job 文件整理 + 进度通知（C13-C14） | P1a |
| **P1e** | 嵌套派发（C15-C18） | P1a、P1d |
| **P2** | 安装 pi、dsh；跑 Stage 0 的 S1-S11 | P1 |
| **P3** | OpenCode adapter | P1、P2 |
| **P4** | pi adapter（+ 非 turbo 档位用的守卫扩展） | P1、P2 |
| **P5** | dsh adapter | P1、P2 |
| **P6** | README 中英文、版本号升到 1.1.0 | P3-P5 |
| **P7（可选）** | 系统沙箱，默认关闭（§4.3） | P6；不需要可以不做 |

发布策略（已确认）：新执行端先放在「实验性执行端」开关后面，验证通过后逐个默认打开。

---

## 12. 风险与待验证项

| # | 风险 | 应对 |
|---|---|---|
| 1 | 全开放下，模型的误操作（例如删错文件）没有系统层保护 | 用户主动选择的取舍；建议配合 git 和现有的 worktree 模式（`workspaceConflictPolicy: "worktree"`）；需要时可以开 P7 沙箱 |
| 2 | OpenCode run 模式会自动拒绝需要询问的操作，可能出现意外拦截 | turbo 下所有权限键（含 `external_directory`、`doom_loop`）全部 allow；S3/S11 验证 |
| 3 | dsh 是预览版、`--json` 没有文档 | fixture 锁定版本；未测试的版本只提示不阻止 |
| 4 | OpenCode V1/V2 配置格式差异 | 按版本生成 |
| 5 | OpenCode 没有 token 级流式 | 实时视图降级为按段落更新 |
| 6 | 改动面（约 19 个文件 + 1 个新文件，14 个提交） | 按 §6.4 拆分，每步独立通过测试 |

---

## 13. 需要你确认

1. **§5.5 嵌套派发机制**：派发树 + 共享额度（一定会停下来）+ 无环 + 原样转派检测 + 树级写锁 + 级联中断。这个方向是否同意？
2. **默认值**：每次协作最多 16 个会话、最大深度 3、额度用完后让模型自己继续干（不报错）。是否合适？
3. **中断时级联中断整棵子树**（带二次确认），可以吗？
4. 界面改进见 [ui-redesign-plan.md](ui-redesign-plan.md)：设计图出来后一起确认。
