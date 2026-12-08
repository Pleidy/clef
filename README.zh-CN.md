# Clef

<p>
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

本地 MCP 桥接工具、实时协作监听面板与原生 macOS 桌面端，支持 **Codex、Claude Code、Antigravity（`agy`）、OpenCode、pi 和 dsh**。Clef 桥接与监听服务没有外部 npm 依赖；各执行端 CLI 单独安装。

## 30 秒快速开始

1. 在 macOS 13+ 的 Apple Silicon Mac 上运行：

   ```sh
   curl -fsSL https://raw.githubusercontent.com/Pleidy/clef/main/scripts/install.sh | sh
   ```

2. 打开「应用程序」里的 `Clef.app`（`/Applications` 不可写时会安装到 `~/Applications`）。
3. 在新建会话卡片或**设置 → 执行端**启用一个已安装的 CLI，然后创建会话；未安装时使用页面上的安装入口。

已有 Node.js ≥22.13 时直接使用；没有时，启动页提供「下载 Node.js」与「重试」，点击下载后才安装最新兼容 LTS，不自动升级。支持 `NODEJS_ORG_MIRROR` / `NVM_NODEJS_ORG_MIRROR`，SHA-256 校验值始终从 nodejs.org 获取。发布包仅支持 Apple Silicon，Intel Mac 暂不支持，可自行从源码构建。

## 执行端 × 模型来源

这两个维度可以独立选择：

- **执行端**：负责调用工具、管理上下文和续接会话的 CLI。
- **模型来源**：该 CLI 的本机账号/配置，或在 Clef 中保存的自定义 API Key 服务商。

例如，可以让 Claude Code 通过 DeepSeek 的 Anthropic 兼容 API 执行任务，也可以让 OpenCode 或 pi 通过 DeepSeek 的 OpenAI Chat 兼容 API 执行同一任务。服务商的**驱动 CLI**（`defaultDriver`）指定兼容 CLI；新建页把服务商与各已启用兼容驱动的组合分别列为选项。本机 CLI 来源本身已经确定执行端；也可选择「直接 API · 仅对话」，无需 CLI。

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

在**设置 → 执行端**统一管理六个本机 CLI。全新安装六端默认**全部关闭**；打开开关后检测安装与版本，缺失或不满足要求时保持关闭，未登录仅提示。五列固定对齐，紧凑「安装 / 更新到 vX」按钮旁常显「详情」，⋯ 仅放重新检测与文档。详情抽屉提供优先于环境变量和 PATH 的「可执行文件路径」；安装完成与重新检测会刷新登录 shell 环境，无需重启。详细配置仍需点「保存配置」，启用开关即时保存。

安装与更新先弹确认对话框：展示自动识别的来源、登记方式、只读命令、写入位置、网络/远程脚本提示及预计耗时，可「取消」「复制命令自行安装/更新」或「继续」。npm、Homebrew、官方脚本均可自动执行，后端只接受登记的方式 ID，只执行 `core/cli-install.mjs` 中的命令，不接受浏览器传命令。执行中展示脱敏实时日志并可取消，结束后自动重新检测；失败保留原因和手动命令。收起窗口后任务继续，可从「查看进度」或详情抽屉「安装记录」重开。取消会停止进程组，已写入的文件可能保留；Homebrew 沿用登记的 formula/cask 与 tap，未能确认的最新版本显示未知。

已有设置且完全没有逐端 `enabled` 字段时，仅迁移一次：Codex、Claude Code、Antigravity 保持开启；OpenCode、pi、dsh 仅在旧实验开关开启时保持开启。保留模型、权限、API Key 服务商等配置；新设置使用 `settings.providers[id].enabled`，读入后丢弃旧全局开关。

不再提供全局默认执行端。显式 `provider` 优先；续接沿用原会话 CLI；新任务未指定时按注册顺序使用第一个已启用端。CLI 驱动的 API Key 服务商只在已启用且兼容的 CLI 中选择；直接 API 对话不依赖 CLI。CLI 模式无候选时沿用「在 Clef 设置 → 执行端中开启」错误，不自动启用，也不暗中回落 Codex。关闭执行端后，已有运行会话及受管续接仍可继续。旧设置中的 `defaultProvider` 读入时忽略，下次保存时移除。

dsh CLI 需要 **Node.js ≥24.9**。**允许 dsh 上传会话日志**默认**关闭**；用户主动开启前，Clef 显式关闭会话日志上传和会话遥测。dsh 只显示开发者预览标签，不增加确认弹窗。

### 自定义服务商与 DeepSeek

在设置页选择 **+ 新增 API Key 服务商**直接打开空白表单。若使用 DeepSeek 的 CLI 驱动方式，可手动填写以下示例：

- 协议 `anthropic`，Base URL `https://api.deepseek.com/anthropic`，驱动 CLI `claude`。
- 模型 `deepseek-v4-pro` / `deepseek-flash`。
- API Key 留空，由用户在本机填写并保存。

另一种方式是选 `openai-chat`、Base URL `https://api.deepseek.com`，启用对应 CLI 后选择 OpenCode 或 pi 作为驱动 CLI。Clef 会规范化 OpenAI 接口路径。模型是否可用取决于 API 服务商与账号。

| 保存的协议 | API | 兼容执行端 |
| --- | --- | --- |
| `anthropic` | Anthropic Messages | Claude Code、OpenCode、pi、dsh |
| `openai-responses` | OpenAI Responses | Codex、OpenCode、pi、dsh |
| `openai-chat` | OpenAI Chat Completions | OpenCode、pi、dsh |

CLI 驱动的自定义服务商分别保存协议与 `defaultDriver`，选中的执行端必须已启用且兼容该协议。旧 `openai` 自动迁移为 `openai-responses`；未指定驱动时使用第一个已启用的兼容端；没有已启用兼容端时，可先保存服务商并将驱动留空，启用 CLI 后再使用。API Key 仅保存在本机设置和子进程环境中，生成的 CLI 配置引用环境变量；argv 不包含密钥，Worker 日志会脱敏。

## 权限：跟随你的配置

新建会话权限默认**自动（Auto）**，与模型独立选择。**劳工模式 / 烧脑模式**作为独立的模型与思考强度预设保留在设置详情抽屉与 MCP 中；新建页直接使用模型目录，不再使用这些预设。

| 模式 | 行为 |
| --- | --- |
| 只读 Read-only | 读取工具/命令，不挂 Clef 编排 MCP。 |
| 允许编辑 Accept-edits | 可使用编辑工具；Antigravity 保留命令白名单并叠加共用拒绝列表，其余执行端沿用原映射。 |
| 自动 Auto | 跟随执行端沙箱；Claude/Antigravity/OpenCode/pi 共用不可逆命令拒绝列表。正常的 `rm`/`rmdir`、shell 和构建工具可用。 |
| Turbo | 完全放行：pi 不加载守卫，OpenCode 全部 allow（含外部目录/doom_loop），dsh 使用 `danger-full-access`。 |

Codex、Claude Code 保持原生权限映射。Antigravity 的 Auto 使用 `accept-edits --sandbox`，命令默认放行；允许编辑档位保留命令白名单。两者共用拒绝列表（`git reset --hard`、强推、`git clean -f`、`sudo`、`mkfs`、`dd`）。dsh 的 Auto/允许编辑对应 `workspace-write`，只读对应 `read-only`，headless 执行不进行交互审批。Clef 不新增默认系统沙箱、目录白名单或权限封顶。被拒绝的操作会在详情中显示，点击**以 turbo 续接**，即可按用户明确选择的权限续接原会话。

存活会话超过 10 分钟没有输出时，界面和 `agent_wait` 进度显示「已 N 分钟无输出」，会话继续运行。

命令拒绝列表是防止误操作的护栏，不是安全边界。

每个执行端/自定义服务商还提供可编辑、可关闭的首轮行为纠偏规则（Guardrails）。`agent_review` 继承权限并增加分析任务提示，默认优先选择不同于调用方的已启用执行端；希望执行只读时，显式选择只读档位。

Codex、Claude Worker 继承用户 MCP 和插件。只读模式显式禁用 Clef，可写模式注入带 Worker 身份的 Clef；Claude 将全局/本地 MCP 与用户侧记录已批准的项目 MCP 合并为本次配置，并尊重项目禁用记录；插件自带 MCP 的加载行为仍取决于 CLI。

## 嵌套派发与工作区协调

主会话或用户直接派发的每个顶层 Worker 都是**自己派发树的根**，depth=1，后代继承该根。常规设置默认允许子会话继续派发、每棵树额度为 **16 个后代**、最大深度 **3（从主会话计算）**；根 Worker 自身不占额度。

- 后代可以派发不同子任务。任务规范化后按哈希检查，和任一祖先相同的原样转派会被拒绝，并提示直接完成或重新拆分。
- Worker 只能向自己的后代回复或中断。结果通过完成状态和 `agent_wait` 向上传递；轮次结束后，残留 MCP 不能继续派发。
- 额度用完时，工具正常返回提示，让模型在当前会话自行完成剩余工作。对应 Worker 节点显示**派发 n/B**，点击**追加 8 个额度**可扩充该子树额度。
- 中断 Worker 会级联到其子树，界面会确认受影响的子会话数量。

**主会话自身的顶层派发不消耗嵌套额度，也不受嵌套深度、原样转派或树并发规则限制**；原有 `agent_batch` 并发与工作区冲突策略仍然适用。停止主会话不会新增“连带中断全部 Worker”的行为。

同一 Worker 与后代共享树的工作区写锁，避免父等子时死锁。不同顶层 Worker 即使属于同一主会话，也按 `workspaceConflictPolicy` 默认 FIFO 排队，或按配置使用独立 Git worktree；非 Git 目录排队。没有冲突时会话直接修改原目录，不创建工作树；`agent_batch` 的可写任务（`isolation: auto`）在启动时若与其他写入会话冲突，自动使用独立 worktree，否则同样直接修改。Master、只读、分析轮次沿用已有写锁占位行为。后代并发沿用现有 `maxParallel`，超出时排队。

Git 工作树位于 `<仓库>/.clef/worktrees/<名称>`，分支为 `clef/<任务名 slug>-<短 ID>`。Clef 自动把 `.clef/` 写入 Git common dir 的 `info/exclude`，不修改 `.gitignore`。空仓库或 detached HEAD 下，显式创建工作树返回原因，自动隔离退回排队。有未清理工作树的会话须先合并或放弃，再删除。工作树基于源检出的最新提交创建，保留子目录 cwd 映射；源检出的未提交改动不带入，并显示明确提示。会话记录创建时的分支和提交。仓库根目录的 `.worktreeinclude` 可列出被 Git 忽略的字面相对路径（如 `.env`、`node_modules`），仅在同一 APFS 卷上整项克隆，且不覆盖已存在文件；普通复制保留符号链接；克隆不可用时只普通复制小于 10MB 的项，大项跳过并提示。工作树 Worker 带有 `CLEF_WORKTREE_PATH`、`CLEF_REPO_PATH` 环境变量。同一派发树的后代共享根 Worker 的工作树，顶层批量任务各自独立。

会话详情及 hub 卡片提供「合并回 <baseBranch>」和「放弃工作树」，二次确认展示提交与变更文件。合并先自动提交工作树改动，要求源检出仍在记录的分支上，且涉及的文件无未提交改动，再执行 `git merge --no-ff`。冲突时 abort 并报告文件；成功后删除工作树及分支。确认放弃同样删除二者，未提交改动与未合并提交会丢失。续接会话时从 baseBranch 最新提交重新创建，若分支或目录同名则加后缀。Worker 在沙箱内不能提交；合并回 baseBranch 时，由 Clef 在沙箱外自动提交 `clef: <标题>` 后再合并。需要 Worker 自己提交时，由用户明确选择 Turbo。

## 中控版面、分屏与设置

**中控版面**一次展示当前或所选的一轮需求。有正在执行的轮次时，最近开始的活动轮次为当前轮；全部结束后才取最近开始的一轮。无可继承 ID 的派发按主会话和 `run_title` 生成固定轮次 ID，仍建议显式传 `run_id`。每个子会话 turn（含同会话续接）成为独立编号步骤，显示 CLI 全称、简要标题、状态、耗时与 tokens。固定的 Clef 主会话起点卡片与完结/验收卡片相呼应；主线取主控 CLI 色，支线取对应子会话 CLI 色，奇数行向右、偶数行向左，以短 U 形换行。运行步骤持续高亮，查看其它步骤不改变当前进度；点选后在检查器查看摘要、度量、会话/分屏操作，以及依赖、排队、worktree、嵌套与派发额度记录。最多 14 步首屏展示，更多记录可展开。完结必须有真实主会话完成证据，缺失阶段与用量不补造。

「一键分屏」旁的「历史轮次」选择器替换当前画布，「回到当前轮」恢复当前活动轮次（无活动时为最新轮次）；移除中控 diff 按钮与底部历史图。仅展示所选轮次中未解决的待确认问题，沿用选项与「其它」输入；已处理回执只留在会话中，没有问题时流程满宽。

侧栏所有主会话调用链、进行中、待确认、历史、原生及旧桥会话统一使用两行布局，悬停操作替换右侧元信息。搜索旁一个筛选按钮展开来源、执行端、状态三组，默认**桥接 / 全部执行端 / 全部状态**。URL 显式参数优先于 localStorage `clef.sidebarFilters`，再使用默认值；不保存搜索文字。重置恢复三项默认值并保留搜索文字。

**新建主会话**采用单一输入面，标题可选，项目名和目录胶囊打开同一个目录菜单，支持最近目录、桌面目录选择器和手动路径。底栏依次为权限、执行端、模型、思考强度与发送。执行端/API 服务商+驱动 CLI 选择决定模型列表；每次选择模型，思考强度取该模型列表第一项，空字符串保持原值；没有强度选项时不提供展开菜单。新建始终是主会话，只读也不降为 Worker，仍保留只读执行限制；按执行端保存的编排关闭配置不覆盖此行为。

成功创建后，本机 localStorage `clef.newSession.lastUsed` 记住端/服务商+driver、目录和每个选择的模型。恢复时只使用仍可用的选择，否则取首个已启用端或目录中的首个模型；初始目录优先当前工作区/会话目录，再取上次目录。不记 prompt、密钥、Turbo 或 effort，MCP 不读取浏览器记忆。所有执行端关闭时保留草稿与目录，并提供执行端设置入口。

**分屏**最多四个独立实时窗格，标签数量与实际窗格数一致。零窗格时显示空状态，通过**一键分屏当前轮次**或手动添加/替换来选择内容；布局切换、最大化、关闭不影响其他窗格的内容与滚动位置。

**设置 → 常规**收纳工作区冲突策略和嵌套派发配置。**设置 → 执行端**统一管理六端启用、安装和更新，详情抽屉提供预设、权限、授权与 Guardrails；**多端 MCP 接入**可一键安装 Clef 集成。已有 Claude 代理偏好和 Codex/Claude 被动配额读数继续保留，Antigravity 也支持主动同步配额。

## UI v4 指挥台与服务商运行方式

中控、详情、安装确认与历史轮次的能力见上文说明；设计草稿保留在本地，不再纳入版本管理。

点击「新增服务商」直接进入空白表单：名称、Anthropic / OpenAI Responses / OpenAI Chat 兼容协议、Base URL、API Key、模型列表（点击拉取或手填）、默认模型、模型支持的思考强度和运行方式。

- **CLI 驱动**（`runMode: "cli"`）：只选择已启用且协议兼容的 CLI，由 CLI 调用模型并按原权限提供文件与命令工具。未启用或不兼容的端显示原因及管理入口。
- **直接 API**（`runMode: "direct"`）：Clef 直接调用模型，仅支持纯文本对话、流式回复、停止、多轮历史续接、持久化与返回的用量统计。无工具、文件读写、命令、MCP 或子派发；MCP 派发工具明确拒绝此模式。新建选择器标注「直接 API · 仅对话」，隐藏工作目录和权限选择。即使所有 CLI 关闭，也可使用已配置的直接 API 服务商。

旧配置未写 `runMode` 时一律解释为 CLI，兼容原 `defaultDriver`。运行方式在创建会话时记录，修改配置只影响新会话，已有会话不转换；直接 API 不伪造原生 CLI 会话 ID。密钥仅供后端使用，不进入会话事件、流式文本、错误或日志。服务未返回的用量字段显示「未知」，不冒充零用量。

只有用户点击才拉取模型或测试连接。CLI 测试通过所选 CLI 发出最小只读模型请求，直接 API 测试由 Clef 发请求，两者均提示会产生少量用量。「上次测试结果」保留测试时的地址与方式，编辑后提示需重新测试。本仓库自动化测试只连接本地 HTTP 假服务器和假 CLI，不请求真实服务商。

## 环境要求与安装

- 桌面端需要 macOS 13+；提供 Apple Silicon 发布包，Intel 可源码构建。
- Clef 需要 Node.js 22.13+（缺少时可由应用下载）；dsh CLI 需要 Node.js ≥24.9。
- 至少安装一个支持的 CLI。`CLEF_CODEX_BIN`、`CLEF_CLAUDE_BIN`、`CLEF_AGY_BIN`、`CLEF_OPENCODE_BIN`、`CLEF_PI_BIN`、`CLEF_DSH_BIN` 可指定可执行文件，新 adapter 也会查找 PATH。

在 [GitHub Releases](https://github.com/Pleidy/clef/releases) 下载已有的 `Clef-vX.Y.Z-macos-arm64.zip`，解压并把 `Clef.app` 移到 `/Applications/`。使用 ad-hoc 签名的包如被拦截，可在**系统设置 → 隐私与安全性 → 仍要打开**中启动。源码构建需要 Node.js ≥22.13 和 Xcode 命令行工具（`xcode-select --install`）。构建安装：

```bash
git clone https://github.com/Pleidy/clef.git
cd clef
bash desktop/build.sh --standalone --install
open -a /Applications/Clef.app
```

只编译、不安装时，运行 `bash desktop/build.sh --standalone`，构建版本取自 `package.json`。运行时设置、凭据、索引与日志放在 `~/.clef/`（或 `CLEF_HOME`），与源码、应用包分离；含凭据的设置文件使用 0600 权限。

本地开发可使用 `bash desktop/build.sh`，生成的 App 会关联当前源码目录。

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
| `agent_resolve_waiting` | 主会话已自行处理子会话的待确认问题时结案（可带 `decision`/`note`）；用户已在 Clef 中作出选择时以用户选择为准。 |
| `agent_interrupt` | 按各端信号中断 Worker 及其子树。 |
| `agent_check_update` | 检查版本；`apply: true` 显式请求安装与重启。 |

可写 Worker 挂 Clef MCP，只读不挂。Headless Worker 与新执行端使用阻塞等待，交互式 Claude Master 继续使用 background-bash。客户端提供 MCP progress token 时，`agent_wait` 每 30 秒通知进度。Worker 脱离运行，不随 MCP 重启而退出。Antigravity 原生长等待超时仍需真实 CLI 验证。

```bash
node monitor/launch.mjs --restart
node cli.mjs <start|reply|batch|interrupt|list|view>
```

监听服务默认地址为 `http://127.0.0.1:43917`；重启仅针对监听进程。模型档位使用 `model_tier: "deep" | "standard"` / `--model-tier`。旧 `plan/build`、`task_mode` 兼容读取，保存为 `deep/standard`。`agent_wait` 与 `wait.mjs` 可用 `sessionId:turnId` 精确等待某轮；**一个用户需求始终使用同一个 `run_id`**：派发、审核、修改、构建、修复、验收及 `agent_reply` 均复用，明确的新需求才换新 ID；跨需求复用旧会话时必须显式传新 ID。`agent_start / agent_reply / agent_batch / agent_run` 同规则，未传时保留既有继承/历史推断行为。

runner 在每次 `turn_start` 固化有效 ID、阶段、label/roleLabel、任务标题与 taskIntent；轮次键为 `(masterSessionId, run_id)`，步骤键为 `(sessionId, turnId)`。同会话跨需求复用不会搬动旧 turn。耗时取墙钟跨度，tokens 累加所选轮次的子会话 turn 用量。旧记录按已有证据归轮，其余保留历史分组并显示「旧记录 · 轮次按历史推断」，阶段缺失显示「未记录」，不补造历史步骤。

## 新增执行端

在 `adapters/` 下增加一个导出 `descriptor`、`buildCommand`、`parseStreamLine` 的 `.mjs` 文件，即可被注册表自动发现；设置、UI、MCP 枚举与钩子均由它驱动，不需要修改中央执行端名单。descriptor 声明身份、`order`（新端排在 30 之后）、可选 `shortLabel`、颜色、默认值、协议、能力、成功判定、中断信号和认证/模型/集成钩子。参考 [OpenCode](adapters/opencode.mjs)、[pi](adapters/pi.mjs)、[dsh](adapters/dsh.mjs) 与[注册表测试](tests/registry-selftest.mjs)。未填写 `order` 时排在最后；可用 `experimental: true` 跟随常规页开关。

## 测试与真实模型手动验证

```bash
node tests/run-regressions.mjs
```

入口自动发现全部 selftest/smoke，隔离 HOME、Clef 状态、CLI 配置和 XDG 目录。回归脚本覆盖 144 组旧三端冻结快照、256 组新端 argv/config 快照、协议迁移、嵌套派发、UI 与 MCP 进度。回归使用 fake CLI；标明 **synthetic，待真实回放**的服务商 JSONL fixture 来自已安装 CLI 连接本地合成 API，不代表真实模型/账号已验证。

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
