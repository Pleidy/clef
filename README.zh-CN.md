<div align="center">

# Clef

**一个主会话，调度多个编码智能体。**<br>
本地编排器 + MCP 服务 + macOS 应用：让一个 AI 会话派发、监看并引导
**Codex、Claude Code、Antigravity、OpenCode、pi 与 dsh**，等待不耗 token。

[English](README.md) · **简体中文**

[![Version](https://img.shields.io/badge/version-1.1.3-2563eb)](https://github.com/Pleidy/clef/releases)
![Platform](https://img.shields.io/badge/macOS-13%2B%20%C2%B7%20Apple%20Silicon-111827)
![Node](https://img.shields.io/badge/Node.js-%E2%89%A522.13-3c873a)
![Dependencies](https://img.shields.io/badge/npm%20%E4%BE%9D%E8%B5%96-0-16a34a)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/Pleidy/clef/releases/download/readme-assets/hub-dark.png">
  <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/hub.png" alt="Clef 中控版面：主会话向四种 CLI 派发五个子会话" width="100%">
</picture>

</div>

## 为什么选择 Clef

| | |
| --- | --- |
| **六种执行端，一套接口** | Codex、Claude Code、Antigravity（`agy`）、OpenCode、pi、dsh 共用会话模型、权限档位与 MCP 工具。 |
| **常驻会话** | 每个会话保持一个 CLI 进程，走它的原生协议：运行中可插话引导、就地审批、任意一轮可撤销。 |
| **直接表述即委派** | 在会话里说「让 opencode 写…」或输入 `@opencode`，需求原样交给子会话。 |
| **0 token 等待** | 子会话脱离运行；主会话一次 `agent_wait` 阻塞等待，结果就绪即被唤醒。 |
| **实时协作版面** | 每一轮都绘制成流程图：谁在做什么、用时多久、消耗多少、哪些在等你决定。 |
| **自带模型** | 用 Anthropic / OpenAI Responses / OpenAI Chat 兼容 API 驱动本机 CLI，或直接对话。 |
| **安全并行** | 按检出目录加写锁，FIFO 排队或 Git 工作树，嵌套派发有上限，中断级联整棵子树。 |
| **本地、零依赖** | 纯 Node.js、原生 Swift 应用，全部状态位于 `~/.clef`。 |

## 快速开始

```sh
curl -fsSL https://raw.githubusercontent.com/Pleidy/clef/main/scripts/install.sh | sh
```

1. 打开 **Clef.app**，在 **设置 → 执行端** 开启你的 CLI（未安装的可直接安装）。
2. 在 **设置 → 多端 MCP 接入** 中，把 Clef 接入作为主会话的 CLI。
3. 点击 **新聊天** 开始，或直接让智能体委派：
   > *用 Clef 让 Codex 实现订单状态机，同时让 Claude Code 评审支付方案。*

   在 Clef 会话里，「让 codex 修复登录测试」这类直接表述会立即开子会话；`@<执行端>` 则不经主会话推理直接派发。

需要 macOS 13+（Apple Silicon；Intel 可源码构建）与 Node.js 22.13+。未检测到 Node 时可一键下载，Clef 不会静默升级。

## 在任意 CLI 中使用

任何受支持的 CLI 都可以作为主会话。以下示例来自演示项目。

| Claude Code 并行委派 | Codex 发起交叉审查 | Antigravity 批量派发 |
| :---: | :---: | :---: |
| <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/cli-claude.png" alt="Claude Code 通过 Clef 启动 Codex 与 Antigravity 子会话"> | <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/cli-codex.png" alt="Codex 通过 Clef 请求 Claude Code 审查"> | <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/cli-antigravity.png" alt="Antigravity 并行派发并合并工作树"> |

## 应用界面

| 实时会话 | 新聊天 |
| :---: | :---: |
| <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/live.png" alt="实时会话：运行中的子会话与待确认问题"> | <img src="https://github.com/Pleidy/clef/releases/download/readme-assets/new-chat.png" alt="新聊天：执行端菜单"> |

每个主会话有三个视图：**主会话**、**中控版面**、**实时会话**。中控版面按需求展示一轮协作：主会话主线、每个子会话
轮次一张卡片（CLI、状态、用时、tokens），以及可一键作答的待确认问题，并随窗格宽度自适应。

会话里可以：

- **与运行中的轮次交互**：排队或插话、停止与继续，以及处理审批卡片和提问卡片；子会话的审批也会出现在主会话里。
- **查看改动**：每轮改动以 diff 展示，可撤销。
- **查看图片和思考**：图片以缩略图显示在回复下方，思考折叠为一行并显示用时。
- **无项目聊天**：可以先不选项目，之后再转为项目。

## 执行端与服务商代理端

| 执行端 | 会话协议 | 分叉 | 终端接管 | 流式 | 备注 |
| --- | --- | :---: | --- | --- | --- |
| Codex | app-server | ✓ | TUI | 完整块 | 快速模式 |
| Claude Code | stream-json | — | TUI | 逐 token | 快速模式 |
| Antigravity（`agy`） | ACP | — | 无界面 | 逐 token | |
| OpenCode | ACP | ✓ | TUI | 完整块 | |
| pi | RPC | ✓ | TUI | 逐 token | |
| dsh · 预览 | ACP | — | 无界面 | 完整块 | Node.js 24.9+ |

协议不可用时，Clef 回退为每轮单独启动进程。

已经使用 CC Switch 等中转工具时，直接选本机执行端即可。Clef 会沿用 Codex 当前服务商、Claude Code 的本机配置与环境，或 Antigravity 的 Enterprise Gateway。设置页显示 **已配置中转**，连接在实际模型请求时验证。

Codex、Claude Code、Antigravity 和 OpenCode 可分别检测「官方 OAuth 订阅」与「沿用环境配置」。pi 和 dsh 使用环境配置。环境模式的模型菜单读取当前配置。没有可确认的模型列表时可跟随 CLI 默认。

Claude 的「沿用环境配置」默认自动检测。支持本机客户端授权的 CC Switch 正在运行时，点「检测全部」，Clef 会向当前 Desktop 网关验证为自己签发的凭据。看到 **本机客户端已获网关授权** 后即可新建会话。菜单显示当前配置中的模型别名和显示名，同一个 Desktop 网关负责映射模型。如果上游接入了带故障切换队列的路由，重试和切换由该路由处理。

公开的 CC Switch 4.0.50 尚未提供此授权。v1.1.3 的发布页附有兼容版本 CC Switch Local Clients。它可以与原版分别安装。当你选择使用兼容版时，先退出原版，再由兼容版启动已有的本机网关，最后在 Clef 点「检测全部」。使用其它网关时，Clef 仍可沿用 Claude Code 现有的中转，或复用当前 Desktop 网关可用的客户端凭据。

检测和对话使用相同的 CLI 查找顺序。Clef 会查找登录 shell 与应用启动时的 PATH、包管理器目录，以及受支持的 macOS 应用内置的 CLI。自定义安装位置可以在登录 shell 中用 `CLEF_CODEX_BIN`、`CLEF_CLAUDE_BIN` 或 `CLEF_AGY_BIN` 指定绝对路径，再点「检测全部」。

**服务商代理端**接入你自己的端点与密钥：**CLI 驱动**时由兼容执行端以完整工具集运行你的模型；**直接 API** 时由
Clef 进行纯文本对话。

| 协议 | 兼容执行端 |
| --- | --- |
| `anthropic` | Claude Code、OpenCode、pi、dsh |
| `openai-responses` | Codex、OpenCode、pi、dsh |
| `openai-chat` | OpenCode、pi、dsh |

主会话可用已保存的 ID 或名称调用代理端（`provider: "my-gateway"`）：先匹配 ID，重名直接报错，错误中列出可用项。

## 模型配置与权限

- **模型配置**：每个执行端与代理端都有「默认」与命名配置（如「深度」），固定模型、思考强度、快速模式、权限档位与
  行为约束（派发为子会话时注入首轮）；主会话用 `model_profile` 选择。
- **快速模式**仅官方 Codex 与 Claude Code 提供，代理端一律不启用。
- **权限档位**（作用于 Clef 发起的会话）：

  | 档位 | 不询问 | 先询问 |
  | --- | --- | --- |
  | **请求批准**（默认） | 工作目录内的读取、编辑和命令 | 编辑工作目录外的文件、任何联网、风险操作 |
  | **帮我批准** | 以上全部，加工作目录外编辑和联网 | 仅风险操作 |
  | **完全访问权限** | 全部 | 不询问 |

  风险操作包括 `git reset --hard`、强制推送、`sudo`、工作目录外的递归删除、写入凭据或系统位置、`curl … | sh` 等，
  以红色卡片询问，而不是直接拒绝。
- **委派**在各档位都可用：子会话按该执行端设置的档位运行，要求更高档位时弹出「允许 / 拒绝」确认卡片。只读审查仍可
  作为单次选项使用（`read_only`）。

## 安全并行

- **嵌套派发**：每个子会话是一棵派发树的根，默认 16 个后代、深度 3，中断级联整棵子树。
- **写锁**按检出目录生效；子会话与其后代共享，父会话不会因等待子会话而死锁。
- **冲突**时 FIFO 排队，或在 `<repo>/.clef/worktrees/` 下使用独立工作树；合并前预览提交，以 `--no-ff` 合并，
  冲突时干净中止。

## MCP 工具

| 工具 | 用途 |
| --- | --- |
| `agent_start` / `agent_run` | 启动或续接子会话，后台运行或等待结果。 |
| `agent_reply` | 追问，或代答子会话的问题。 |
| `agent_review` | 深度审查，优先选择与调用方不同的执行端。 |
| `agent_batch` | 并行任务，自动隔离与排队。 |
| `agent_wait` | 对会话或批次一次 0 token 阻塞等待。 |
| `agent_view` / `agent_list_sessions` | 查看步骤；列出会话、模型配置与代理端（不含密钥）。 |
| `agent_resolve_waiting` | 结案主会话已处理的问题。 |
| `agent_interrupt` | 终止子会话及其子树。 |
| `agent_merge_worktree` / `agent_discard_worktree` | 经确认合并或放弃工作树。 |
| `agent_name_session` / `agent_check_update` | 重命名会话；检查更新。 |

`permission_mode` 取值为 `ask`、`auto-review`、`full-access`，默认沿用执行端设置。同一需求全程保持同一个 `run_id`，
派发、审查、修复与验收才会归为一轮。手动注册时，将
`node /path/to/clef/mcp/server.mjs` 配置为 MCP 服务即可。

不经 MCP 也可使用同一引擎：

```sh
node cli.mjs start --provider codex --cwd ./repo --prompt "为支付客户端补充重试测试"
node cli.mjs reply <sessionId> --prompt "同时覆盖超时路径"
node core/wait.mjs <sessionId>:<turnId>
```

## 源码安装

```sh
git clone https://github.com/Pleidy/clef.git && cd clef
bash desktop/build.sh --standalone --install
```

源码构建需要 Xcode Command Line Tools（`xcode-select --install`）。发布包见 [Releases](https://github.com/Pleidy/clef/releases)。可执行文件取自登录 shell 的 `PATH` 或
`CLEF_CODEX_BIN`、`CLEF_CLAUDE_BIN`、`CLEF_AGY_BIN` 等；状态位于 `~/.clef`（`CLEF_HOME`）。新增执行端只需在
[`adapters/`](adapters/) 下添加一个导出 `descriptor`、`buildCommand`、`parseStreamLine` 的文件。
