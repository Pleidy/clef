# Clef

<p>
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

本地 MCP 桥接工具、实时协作监听面板与原生 macOS 桌面端，支持 **Codex、Claude Code、Antigravity（`agy`）、OpenCode、pi 和 dsh**。Clef 桥接与监听服务没有外部 npm 依赖；各执行端 CLI 单独安装。

## 执行端 × 模型来源

这两个维度可以独立选择：

- **执行端**：负责调用工具、管理上下文和续接会话的 CLI。
- **模型来源**：该 CLI 的本机账号/配置，或在 Clef 中保存的自定义 API Key 服务商。

例如，可以让 Claude Code 通过 DeepSeek 的 Anthropic 兼容 API 执行任务，也可以让 OpenCode 或 pi 通过 DeepSeek 的 OpenAI Chat 兼容 API 执行同一任务。服务商的**默认执行端**指定兼容 CLI；有多个兼容端时，新建页提供选择。本机 CLI 来源本身已经确定执行端。

### 支持的执行端

六端都支持新建、续接、Master 编排和 Clef 四档权限。下表的流式粒度指 Clef 从 CLI 接收到的输出。

| 执行端 | 分叉 | Master | 终端接管 | 流式粒度 | 权限模式 |
| --- | --- | --- | --- | --- | --- |
| Codex | 支持 | 支持 | TUI | 完整块 | 四档均支持 |
| Claude Code | 不支持 | 支持 | TUI | Token 增量 | 四档均支持 |
| Antigravity（`agy`） | 不支持 | 支持 | Headless CLI | Token 增量 | 四档均支持 |
| OpenCode | 支持 | 支持 | TUI | 完整块 | 四档均支持 |
| pi | 支持 | 支持 | TUI | Token 增量 | 四档均支持 |
| dsh · 开发者预览 | 不支持 | 支持 | Headless CLI | 完整块 | 四档均支持 |

在**设置 → 常规 → 实验性执行端**中开启后，才显示 OpenCode、pi、dsh（`experimentalProviders` 默认 `false`）。新建入口、侧栏筛选、设置/集成入口及 MCP 执行端枚举均跟随该开关；已有会话仍然可见。

dsh CLI 需要 **Node.js ≥24.9**。**允许 dsh 上传会话日志**默认**关闭**；用户主动开启前，Clef 显式关闭会话日志上传和会话遥测。dsh 只显示开发者预览标签，不增加确认弹窗。

### 自定义服务商与 DeepSeek

在设置页选择 **+ 新增 API Key 服务商 → DeepSeek**，会创建以下草稿：

- 协议 `anthropic`，Base URL `https://api.deepseek.com/anthropic`，默认执行端 `claude`。
- 模型 `deepseek-v4-pro` / `deepseek-flash`。
- API Key 留空，由用户在本机填写并保存。

另一种方式是选 `openai-chat`、Base URL `https://api.deepseek.com`，开启实验性执行端后选择 OpenCode 或 pi 作为默认执行端。Clef 会规范化 OpenAI 接口路径。模型是否可用取决于 API 服务商与账号。

| 保存的协议 | API | 兼容执行端 |
| --- | --- | --- |
| `anthropic` | Anthropic Messages | Claude Code、OpenCode、pi、dsh |
| `openai-responses` | OpenAI Responses | Codex、OpenCode、pi、dsh |
| `openai-chat` | OpenAI Chat Completions | OpenCode、pi、dsh |

自定义服务商分别保存协议与 `defaultDriver`，选中的执行端必须兼容该协议。旧 `openai` 自动迁移为 `openai-responses`；旧数据缺少默认执行端时，Responses 补为 Codex，Anthropic 补为 Claude，Chat 使用首个兼容端。API Key 仅保存在本机设置和子进程环境中，生成的 CLI 配置引用环境变量；argv 不包含密钥，Worker 日志会脱敏。

## 权限：跟随你的配置

新执行端默认**自动（Auto）**，跟随用户配置。**劳工模式 / 烧脑模式**只是独立的模型与思考强度预设，两者都可以出方案或构建，不决定执行权限。

| 模式 | 行为 |
| --- | --- |
| 只读 Read-only | 读取工具/命令，不挂 Clef 编排 MCP。 |
| 允许编辑 Accept-edits | 可使用编辑工具，shell 命令沿用已有白名单/黑名单。 |
| 自动 Auto | 跟随执行端配置；OpenCode/pi 只应用已有破坏性命令黑名单。 |
| Turbo | 完全放行：pi 不加载守卫，OpenCode 全部 allow（含外部目录/doom_loop），dsh 使用 `danger-full-access`。 |

Codex、Claude Code、Antigravity 保持原有映射。dsh 的 Auto/允许编辑对应 `workspace-write`，只读对应 `read-only`，headless 执行不进行交互审批。Clef 不新增默认系统沙箱、目录白名单或权限封顶。被拒绝的操作会在详情中显示，点击**以 turbo 续接**，即可按用户明确选择的权限续接原会话。

每个执行端/自定义服务商还提供可编辑、可关闭的首轮行为纠偏规则（Guardrails）。`agent_review` 继承权限并增加分析任务提示；希望执行只读时，显式选择只读档位。

## 嵌套派发与工作区协调

主会话或用户直接派发的每个顶层 Worker 都是**自己派发树的根**，depth=1，后代继承该根。常规设置默认允许子会话继续派发、每棵树额度为 **16 个后代**、最大深度 **3（从主会话计算）**；根 Worker 自身不占额度。

- 后代可以派发不同子任务。任务规范化后按哈希检查，和任一祖先相同的原样转派会被拒绝，并提示直接完成或重新拆分。
- Worker 只能向自己的后代回复或中断。结果通过完成状态和 `agent_wait` 向上传递；轮次结束后，残留 MCP 不能继续派发。
- 额度用完时，工具正常返回提示，让模型在当前会话自行完成剩余工作。对应 Worker 节点显示**派发 n/B**，点击**追加 8 个额度**可扩充该子树额度。
- 中断 Worker 会级联到其子树，界面会确认受影响的子会话数量。

**主会话自身的顶层派发不消耗嵌套额度，也不受嵌套深度、原样转派或树并发规则限制**；原有 `agent_batch` 并发与工作区冲突策略仍然适用。停止主会话不会新增“连带中断全部 Worker”的行为。

同一 Worker 与后代共享树的工作区写锁，避免父等子时死锁。不同顶层 Worker 即使属于同一主会话，也按 `workspaceConflictPolicy` 默认 FIFO 排队，或按配置使用独立 Git worktree；非 Git 目录排队。没有冲突时会话直接修改原目录，不创建工作树；`agent_batch` 的可写任务（`isolation: auto`）在启动时若与其他写入会话冲突，自动使用独立 worktree，否则同样直接修改。Master、只读、分析轮次沿用已有写锁占位行为。后代并发沿用现有 `maxParallel`，超出时排队。

Git 工作树位于 `<仓库>/.clef/worktrees/<名称>`，分支为 `clef/<任务名 slug>-<短 ID>`。Clef 自动把 `.clef/` 写入 Git common dir 的 `info/exclude`，不修改 `.gitignore`。工作树基于源检出的最新提交创建，保留子目录 cwd 映射；源检出的未提交改动不带入，并显示明确提示。会话记录创建时的分支和提交。同一派发树的后代共享根 Worker 的工作树，顶层批量任务各自独立。

会话详情及 hub 卡片提供「合并回 <baseBranch>」和「放弃工作树」，二次确认展示提交与变更文件。合并先自动提交工作树改动，要求源检出仍在记录的分支上，且涉及的文件无未提交改动，再执行 `git merge --no-ff`。冲突时 abort 并报告文件；成功后删除工作树及分支。确认放弃同样删除二者，未提交改动与未合并提交会丢失。续接会话时从 baseBranch 最新提交重新创建，若分支或目录同名则加后缀。Codex、Antigravity、dsh 的可写沙箱会额外放行共享 Git 元数据目录，使 Worker 能在 linked worktree 内提交。

## 中控版面、分屏与设置

**中控版面**按协作轮次绘制流程：编号阶段、扇出/汇合连线、并行组、执行端颜色，以及运行/排队/完成/待确认状态。**需要你处理**汇总所有轮次的用户问题；普通待主会话确认只显示琥珀小胶囊。历史轮次可展开为缩小流程，窄屏纵向排列；嵌套任务显示在所属 Worker 下方，并展示该树额度。问题以可读文字与选项呈现。

侧栏主会话卡片紧凑为两行，分组计数等于实际卡片数。执行端筛选按钮自动多行排列，状态计数独占一行。

**分屏**最多四个独立实时窗格，标签数量与实际窗格数一致。零窗格时显示空状态，通过**一键分屏当前轮次**或手动添加/替换来选择内容；布局切换、最大化、关闭不影响其他窗格的内容与滚动位置。

**设置 → 常规**收纳默认执行端、工作区冲突策略、实验性执行端和嵌套派发配置。执行端分页提供预设、权限、授权与 Guardrails；**多端 MCP 接入**可一键安装 Clef 集成。已有 Claude 代理偏好和 Codex/Claude 被动配额读数继续保留，Antigravity 也支持主动同步配额。

## 环境要求与安装

- 桌面端需要 macOS 13+；提供 Apple Silicon 发布包，Intel 可源码构建。
- Clef 需要 Node.js 22.5+；dsh CLI 需要 Node.js ≥24.9。
- 至少安装一个支持的 CLI。`CLEF_CODEX_BIN`、`CLEF_CLAUDE_BIN`、`CLEF_AGY_BIN`、`CLEF_OPENCODE_BIN`、`CLEF_PI_BIN`、`CLEF_DSH_BIN` 可指定可执行文件，新 adapter 也会查找 PATH。

在 [GitHub Releases](https://github.com/Pleidy/clef/releases) 下载已有的 `Clef-vX.Y.Z-macos-arm64.zip`，解压并把 `Clef.app` 移到 `/Applications/`。使用 ad-hoc 签名的包如被拦截，可在**系统设置 → 隐私与安全性 → 仍要打开**中启动。源码构建安装：

```bash
git clone https://github.com/Pleidy/clef.git
cd clef
bash desktop/build.sh --install
open -a /Applications/Clef.app
```

只编译、不安装时，运行 `bash desktop/build.sh`，构建版本取自 `package.json`。运行时设置、凭据、索引与日志放在 `~/.clef/`（或 `CLEF_HOME`），与源码、应用包分离；含凭据的设置文件使用 0600 权限。

## MCP 工具与日常命令

| 工具 | 用途 |
| --- | --- |
| `agent_start` | 后台新建/续接 Worker，返回会话/轮次 ID、监听页与等待命令。 |
| `agent_run` | 同步执行 Worker 轮次并返回结果。 |
| `agent_reply` | 发送追问或确认决定以续接会话。 |
| `agent_review` | 继承权限、使用烧脑模型的分析审查。 |
| `agent_batch` | 并行任务、worktree 隔离与并发排队；可续接 `tasks[].session_id`。 |
| `agent_merge_worktree` | 预览提交/diff，用户确认后合并回记录的分支并清理。 |
| `agent_discard_worktree` | 预览未提交改动/未合并提交，确认后放弃工作树及分支。 |
| `agent_wait` | 单次阻塞、0 模型 Token 等待会话/批次，默认 12 小时、最长 24 小时。 |
| `agent_view` | 按需查看执行步骤与结果。 |
| `agent_list_sessions` | 列出托管会话及状态。 |
| `agent_name_session` | 重命名会话。 |
| `agent_interrupt` | 按各端信号中断 Worker 及其子树。 |
| `agent_check_update` | 检查版本；`apply: true` 显式请求安装与重启。 |

可写 Worker 挂 Clef MCP，只读不挂。Headless Worker 与新执行端使用阻塞等待，交互式 Claude Master 继续使用 background-bash。客户端提供 MCP progress token 时，`agent_wait` 每 30 秒通知进度。Worker 脱离运行，不随 MCP 重启而退出。Antigravity 原生长等待超时仍需真实 CLI 验证。

```bash
node monitor/launch.mjs --restart
node cli.mjs <start|reply|batch|interrupt|list|view>
```

监听服务默认地址为 `http://127.0.0.1:43917`；重启仅针对监听进程。模型档位使用 `model_tier: "deep" | "standard"` / `--model-tier`。旧 `plan/build`、`task_mode` 兼容读取，保存为 `deep/standard`。`agent_wait` 与 `wait.mjs` 可用 `sessionId:turnId` 精确等待某轮；`run_id`、`run_title`、`workflow_stage` 用于协作轮次分组。

## 新增执行端

在 `adapters/` 下增加一个导出 `descriptor`、`buildCommand`、`parseStreamLine` 的 `.mjs` 文件，即可被注册表自动发现；设置、UI、MCP 枚举与钩子均由它驱动，不需要修改中央执行端名单。descriptor 声明身份、`order`（新端排在 30 之后）、可选 `shortLabel`、颜色、默认值、协议、能力、成功判定、中断信号和认证/模型/集成钩子。参考 [OpenCode](adapters/opencode.mjs)、[pi](adapters/pi.mjs)、[dsh](adapters/dsh.mjs) 与[注册表测试](tests/registry-selftest.mjs)。未填写 `order` 时排在最后；可用 `experimental: true` 跟随常规页开关。

## 测试与真实模型手动验证

```bash
node tests/run-regressions.mjs
```

入口自动发现全部 selftest/smoke，隔离 HOME、Clef 状态、CLI 配置和 XDG 目录。当前 13 个脚本覆盖 144 组旧三端冻结快照、256 组新端 argv/config 快照、协议迁移、嵌套派发、UI 与 MCP 进度。回归使用 fake CLI；标明 **synthetic，待真实回放**的服务商 JSONL fixture 来自已安装 CLI 连接本地合成 API，不代表真实模型/账号已验证。

浏览器 smoke 默认使用系统 Chrome。可选指定兼容的 Chrome/headless-shell，并追加 JSON 数组格式的参数；默认不追加：

```bash
CLEF_TEST_CHROME_BIN=/path/to/chrome-headless-shell \
CLEF_TEST_CHROME_ARGS='[]' \
node tests/run-regressions.mjs
```

Smoke 截图与测试日志保存在输出的临时目录。真实模型验证时，选择已安装 CLI，并通过本机凭据流程显式提供 `CLEF_LIVE_API_KEY`（不要把 Key 放到 argv、命令历史或仓库）：

```bash
export CLEF_PI_BIN=/path/to/pi
node tests/fixtures/provider-live.mjs pi anthropic https://api.deepseek.com/anthropic deepseek-flash S1
node tests/fixtures/provider-live.mjs pi openai-chat https://api.deepseek.com deepseek-flash S3
```

参数是 `<执行端> <协议> <baseUrl> <模型> [场景]`。可把 pi 换成 opencode/dsh，并设置对应 binEnv。脚本每次创建独立 HOME/XDG/状态，不读取原生账号凭据，输出对显式提供的 Key 脱敏。S1 同时测续接/分叉；S3 测全开放文件/工具执行；S4 / S4-read-only 测拒绝；S5 使用故意无效的 Key；S6 打印供 SIGTERM 使用的 CLI PID；S8 使用 fake 子 Worker 验证超过 60 秒的等待。`openai-responses` 需使用支持 Responses 的来源、Key 与模型。

尚需真实 Key、原生登录/接管、dsh 上传网络审计、OpenCode V2 与 Antigravity 长等待验证，详见[实施日志](docs/impl-log.md#阶段-4p2-实测--p3-opencode--p4-pi--p5-dsh)。当前 dsh 上传证据仅覆盖有效配置和本地原生路由请求，不等同于真实 DeepSeek 网络审计。

## 自动更新与发版

可从侧栏版本号、设置 → 版本更新、macOS 菜单或 `agent_check_update` 检查更新。已有发布包支持校验和/签名验证与应用替换，源码安装沿用 Git 更新路径。发版自动化位于 [scripts/release.sh](scripts/release.sh)，需维护者另行执行；修改版本或本地构建本身不会发布版本。
