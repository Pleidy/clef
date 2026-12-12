# 中转配置导入与服务商代理端体验改造方案（待确认）

> 状态：**方案稿，等待你确认第七节的决定**。本轮只做了分析，没有改业务代码。
> 依据：
> - Clef `main` @ `5411fc9`
> - CC Switch 公开文档（README、用户手册、深链指南、v4.0.52 发布说明）
> - 本机 `~/.cc-switch/cc-switch.db` 的**表结构**（只读，没有读取任何密钥值）
> - Orca 公开资料（README、发布页、package.json、CONTRIBUTING），以及仓库里已有的 [orca-lessons-plan.md](orca-lessons-plan.md)
> - 本机实测：诊断脚本见附录 A
>
> 回答你的三个问题：
> 1. mac mini 上调用 `cc-ocgo` 不顺：从你的截图看，**主会话根本没有调用 Clef**。它先在 shell 里找名叫 `cc-ocgo` 的命令，没找到，就改用了自己的 `ocx-*` 子代理。根本原因在主会话这一侧：
>    - Clef 的 `agent` 技能不是由 Clef 自动安装的，本机那份是手动放进去的。
>    - 代理端的名字只写在工具参数里，而 Claude Desktop 会延迟加载 MCP 工具，所以主会话看不到这个名字。
>    - 主会话用的是 deepseek-v4.1-flash，不是本机的 Opus。
>
>    详见 2.0。原来分析的子会话链路问题（模型映射、代理出口）降为次要，派发真正进入 Clef 之后才会遇到。
> 2. 配置不如 CC Switch 顺手：问题出在**流程**，不在技术栈。CC Switch 有预设、首启导入、模型映射字段和一键切换；Clef 把"沿用环境配置"塞进了执行端，靠运行时推断。按你描述的流程重做：**执行端只管订阅登录；所有中转都变成"服务商代理端"，可以检测后一键导入，也可以手动添加。**详见第三节。
> 3. 是否用 Rust 重构：**现在不建议**。卡顿和配置体验都与语言无关。如果以后要做 Windows/Linux，只把外壳换成 Tauri（Rust），Node 核心作为 sidecar 保留。详见第五节。

---

## 一、现状：Clef 的模型配置分两套

| 位置 | 存储 | 作用 | 关键代码 |
| --- | --- | --- | --- |
| **执行端**（Claude Code / Codex / agy / OpenCode / pi / dsh） | `settings.providers.<id>.authMode` = `oauth` 或 `native_env`；Claude 还有 `environmentSource` = `auto` / `cli` / `cc-switch-desktop` | 选 `oauth` 用官方订阅；选 `native_env` 时运行时去读 `~/.claude/settings.json`、Claude Desktop 3p 配置、`~/.codex/config.toml` 等，推断出中转 | [native-profile.mjs:113](../core/native-profile.mjs:113)、[cli-auth.mjs](../core/cli-auth.mjs) |
| **服务商代理端** | `settings.customProviders[]`：协议、地址、Key、模型列表、驱动 CLI、运行方式 | 用你自己的端点驱动某个兼容 CLI（或直接 API） | [launch-context.mjs:12](../core/launch-context.mjs:12)、[provider-selection.mjs:18](../core/provider-selection.mjs:18) |

Claude Desktop + CC Switch 的组合，现在的处理路径是这样的：
1. [desktopClaude()](../core/native-profile.mjs:42) 能读到 Desktop 当前应用的网关地址和模型。
2. 但要拿到凭据，需要 CC Switch 向 `~/.cc-switch-clients/clef-<hash>.json` 发放授权（[local-gateway-grant.mjs](../core/local-gateway-grant.mjs)）。**公开版 CC Switch 不发放这个授权**，只有我们随 v1.1.3 附带的兼容版才发。
3. 所以在一台装着原版 CC Switch 的新电脑上，Claude 执行端会提示"已识别网关及模型，未检测到可用凭据"。你只能手动建代理端，这正是你在 mac mini 上遇到的情况。

结论：这套"执行端沿用环境 + 运行时推断"的设计，需要用户理解三种来源、两种认证方式，以及一个第三方授权兼容版。它是"不丝滑"的根源。

---

## 二、问题一：mac mini 上调用 cc-ocgo 不顺

### 2.0 截图结论：派发没有进入 Clef（主因）

截图中 mac mini 的调用过程如下。主会话是 Claude Desktop 的 Code 标签页，部署为 `hhh · Gateway`，模型是 `deepseek-v4.1-flash`。

| 用户输入 | 主会话的实际动作 | 应有的动作 |
| --- | --- | --- |
| 调用 codex 询问今天的天气 | `Ask codex about today's weather` 失败 → 说"codex 不在 PATH 里"→ 在 shell 里跑命令找安装位置 | `mcp__clef__agent_start(provider:"codex")`；失败就如实报告，不绕路 |
| 调用 cc-ocgo 询问 hi | 跑了 3 条 shell 命令找 `cc-ocgo`，没找到 → 改用会话自带的 `ocx-deepseek-v4-flash` 子代理（走 opencodex 代理） | `mcp__clef__agent_start(provider:"cc-ocgo")` |

两次都没有进入 Clef。所以"不丝滑"出在**主会话不知道该把请求交给 Clef**，不是 Clef 子会话慢。

**原因（代码已核对）**

1. **技能文件不会自动安装。**
   - 本机的 `~/.claude/skills/agent/SKILL.md` 是 12 月 9 日手动放进去的。它告诉主会话："用户点名执行端，就交给 Clef"。
   - Clef 的"多端 MCP 接入"只做两件事：运行 `claude mcp add -s user clef`，并写入 clef-watch 插件目录（[claude.mjs:570-591](../adapters/claude.mjs:570)）。技能文件只在检测状态时读一下（`state.skill`），**从来不写**。
   - 新机器上没有这个技能，主会话就不会把"调用 X"和 Clef 联系起来。
2. **代理端名字对主会话不可见。**
   - `cc-ocgo` 只出现在 `agent_start` 等工具 `provider` 参数的 `enum` 里（[server.mjs:87-88](../mcp/server.mjs:87)、[server.mjs:326-329](../mcp/server.mjs:326)）。
   - Claude Desktop 会**延迟加载** MCP 工具：模型只看到工具名，要先用工具搜索才能拿到参数定义。工具搜索按关键词匹配，`cc-ocgo` 搜不到 `agent_start`。
   - 一直留在上下文里的只有 MCP 的 `instructions`（[server.mjs:91](../mcp/server.mjs:91)），但里面**没有列出可派发的执行端和代理端名字**。
   - 结果：模型把 `cc-ocgo` 当成了 shell 命令。
3. **mac mini 没有开启"多端 MCP 接入"（你已确认），而 Clef 从来不提示。**
   - 这个开关只在 设置 → 多端 MCP 接入 标签页里（[app.js:4128-4165](../monitor/app.js:4128)）。首次启动、首页、新聊天都不会提到它。
   - 用户不知道要开，Claude Desktop 里就没有任何 Clef 工具，"调用 X"自然只能落到 shell 和原生子代理上。**这是截图现象最直接的原因**，修复见 M0。
   - 另外，接入走的是 `claude mcp add`，[claude.mjs:571](../adapters/claude.mjs:571) 在找不到 `claude` CLI 时直接报错。Clef 会尝试使用 Claude Desktop 内置的 CLI（[shell.mjs:21](../core/shell.mjs:21)），但新版 Desktop 是否还内置不确定，所以保留 M4 作为兜底。
4. **主会话模型较弱，而且有现成的替代路径。**
   - deepseek-v4.1-flash 对"失败不绕路"这类指令的遵循不如 Opus。
   - mac mini 的 Claude 配置里还有 `ocx-*` 子代理，名字和 ocgo 很像，模型自然会选它。
5. **codex 在 mac mini 上找不到。**
   - 要么没装，要么不在 Desktop 子进程的 PATH 里。
   - 如果是 Clef 派发失败（第一条 Failed），Clef 那边也需要能找到 codex。

**修复（列入第一期，排在 F1～F4 前面）**

| # | 改动 | 文件 | 规模 |
| --- | --- | --- | --- |
| **M0** | **首次启动：先播放自动检测动画，再提示是否开启各端 MCP 接入**（设计见 2.0.1） | `monitor/app.js`、`monitor/server.mjs`、`core/store.mjs` | ~100 行 |
| M1 | MCP `instructions` 动态列出可派发目标，并写一条明确规则。示例：「可派发：codex、claude（执行端）；cc-ocgo（代理端 · Claude Code 驱动）。用户说"调用 / 让 / 用 / 问 <名称>"时，直接调用 `mcp__clef__agent_start`，`provider` 填该名称；不要在 shell 里找同名命令，也不要用原生子代理代替」。这段文字一直在上下文里，不受延迟加载影响 | `mcp/server.mjs` | ~15 行 |
| M2 | `agent_start` / `agent_run` 的工具描述里也写上目标名字，这样工具搜索按 `cc-ocgo`、`codex` 能直接命中 | `mcp/server.mjs` | ~5 行 |
| M3 | "多端 MCP 接入"把技能文件一起装上，内容由模板生成并附带当前目标列表；关闭接入时删除；检测到内容过期时提示修复 | `adapters/claude.mjs`、新增技能模板 | ~40 行 |
| M4 | 没有 `claude` CLI 时，直接用原子写入的方式把 `mcpServers.clef` 写进 `~/.claude.json`（与 `claude mcp add -s user` 的结果一致），不再报错 | `adapters/claude.mjs` | ~15 行 |
| M5 | 设置页在"多端 MCP 接入"下显示三项状态：MCP 已注册、技能已安装、目标列表已同步，并提供"修复"按钮 | `monitor/app.js` | ~20 行 |

### 2.0.1 M0 设计：首次启动的检测与接入提示

**触发时机**：首次进入应用时触发，判断依据是 `settings.onboarding.completedAt` 为空。老用户升级后，如果一个端都没接入，也触发一次。

**第 1 步：自动检测动画**

全屏引导页，逐行显示检测项。每行有三种状态：转圈 → ✓ / —，各项**并行检测**，单项最多等 8 秒，超时显示"未确认"，不卡住流程。

| 检测项 | 来源（都是现成逻辑） |
| --- | --- |
| 各 CLI 是否安装、版本 | `getIntegrations()` 里的 `cli` 字段（[integrations.mjs](../core/integrations.mjs)） |
| Claude Desktop、Codex App 等桌面客户端 | `registeredApps`（[shell.mjs:21](../core/shell.mjs:21)） |
| 各端 MCP 是否已接入 Clef（`mcp` / `skill` / `needsRepair`） | `GET /api/integrations` |
| 订阅登录状态 | `GET /api/cli-auth` |
| 本机中转配置 | 第三节的扫描接口 |

**第 2 步：提示开启各端 MCP 接入**

检测完成后，自动进入"接入你的 AI 客户端"：

```
在这些客户端里说「调用 codex …」「让 cc-ocgo …」，任务会交给 Clef 执行
  ☑ Claude Code / Claude Desktop（Code 标签页）   已安装 · 未接入
  ☑ Codex                                          已安装 · 未接入
  ☐ OpenCode                                       未安装（灰色，不可选）
  ✓ Antigravity                                    已接入
                                       [一键接入所选]   [跳过]
  ▸ 将修改的文件（展开查看）：~/.claude.json、~/.claude/settings.json、~/.claude/skills/agent/SKILL.md、~/.codex/config.toml …
```

- **默认勾选**：所有"已安装但未接入"的端。未安装的置灰；已接入的显示 ✓，不能勾选。需要修复的（`needsRepair`）默认勾选，按钮文字改为"修复"。
- **Claude 一行要写明也覆盖 Claude Desktop**：Desktop 的 Code 标签页读取 `~/.claude.json` 的 user 级 MCP。本机这个 Desktop 会话能直接看到 clef 工具，已经验证过。
- **一键接入**：按顺序调用现有的 `POST /api/integrations/toggle`，每行实时显示 转圈 → ✓ / 失败原因，失败的行可以单独重试。M3 之后会同时写入技能文件。
- **完成提示**：「已接入 2 个客户端。已经打开的 Claude / Codex 会话需要新开一个会话才会加载 Clef。」
- **跳过**：写入 `onboarding.integrationSkippedAt`，之后不再全屏打扰，只在设置 → 多端 MCP 接入 的标签上显示一个圆点。

**第 3 步：继续"连接模型"**：订阅登录 → 导入中转 → 手动添加，即 3.2 的流程。全部完成或跳过后，写入 `onboarding.completedAt`。

**后续的轻量提示**（非全屏）：
- 之后新装了某个 CLI（检测到"已安装 · 未接入"），或某个端变成 `needsRepair`：设置标签显示圆点，弹一次提示「检测到 Codex，接入 Clef？[接入]」。
- 同一个端只提示一次，记录在 `onboarding.promptedTargets` 里。

**数据**：`settings.onboarding = { completedAt, integrationSkippedAt, promptedTargets: [] }`。不新增后端接口，检测和接入都复用现有接口。

### 2.1 本机为什么顺

- 本机的 `ocgo` 代理端：协议 `openai-responses`，驱动 **Codex**，开启常驻会话（`runMode: cli`、`defaultDriver: codex`）。
- 这条链路是我们实测最多的一条（真实回归测试都走 ocgo + DeepSeek）。
- 本机近 5 轮的数据：**首个输出约 11～14 秒**，偶发 `tls handshake eof` 后由 Codex 自动重连（附录 A 的脚本实测）。

### 2.2 派发进入 Clef 之后可能遇到的问题（次要，按可能性排序）

这几项要等 M1～M5 修好、派发真正进入 Clef 之后才会遇到，但仍然值得一起修。

**A. 走的是另一条链路：Anthropic 协议 + Claude Code 驱动（待你确认）**

名字 `cc-ocgo` 看起来是照着 CC Switch 里 Claude 侧的配置建的。如果协议选了 `anthropic`，[resolveProviderSelection](../core/provider-selection.mjs:18) 会选 Claude Code 当驱动。这条链路从没用 ocgo 实测过，问题集中在 B、C 两项。

**B. Claude Code 驱动代理端时，只注入了地址、密钥和主模型（代码已确认）**

- [claude.mjs:113-125](../adapters/claude.mjs:113) 和 [claude.mjs:358-378](../adapters/claude.mjs:358) 只设置了 `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY`，以及 `--model`。
- **缺 Haiku / Sonnet / Opus 档位映射**（`ANTHROPIC_DEFAULT_HAIKU_MODEL` 等）和子代理模型。Claude Code 会用官方小模型 ID 做后台请求（会话标题、命令前缀判定等），子代理也默认用官方档位。第三方网关不认识这些 ID，就会报错、重试，表现为卡顿或中途失败。
- **缺 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`**。没有它，Claude Code 会去连 Anthropic 域名做遥测、错误上报、更新检查。在没有代理出口的网络里，这些请求会拖慢启动。
- 对照：CC Switch 把 `haikuModel` / `sonnetModel` / `opusModel` / `fableModel` 作为导入的一等字段，说明这层映射是第三方端点"顺不顺"的关键。

**C. 网络出口不同（本机已确认，mac mini 待确认）**

- 本机：Claude 执行端开启了"Claude 代理"（`127.0.0.1:7897`，带地区门禁），登录 shell 也导出了 `HTTPS_PROXY`。
- 关键细节：[launch-context.mjs:32](../core/launch-context.mjs:32) 取的是 `settings.providers[job.provider]`，所以**由 Claude Code 驱动的代理端也会用 Claude 执行端的代理设置**。新机器上这个设置默认关闭。
- GUI 启动的 CLI 子进程**只认环境变量，不认 macOS 系统代理**；Claude Desktop（Electron）会走系统代理。所以可能出现"Desktop 很顺，Clef 子会话直连海外很卡"。

**D. 新机器首轮冷启动**

登录 shell 探测、CLI 路径查找、首个 Claude 会话合并全部用户 MCP 服务器（[mergedWorkerMcpFile](../adapters/claude.mjs:37)），这几步都没有缓存。这只影响第一轮；如果后续轮次仍然慢，就不是这个原因。

**E. 主会话的位置**：截图已确认是 Claude Desktop 的 Code 标签页。这里有 Bash，后台 `wait.mjs` 等待方式可以用，这一项排除。

### 2.3 需要你在 mac mini 上确认

1. **Clef MCP 是否已接入**。任选一种方式：
   - 在那个会话里输入"列出 clef 的工具"；
   - 看 Clef 设置 → 多端 MCP 接入 → Claude Code 的状态；
   - 在终端运行下面这条命令（只打印服务器名）：

     ```bash
     node -e 'console.log(Object.keys(require(require("os").homedir()+"/.claude.json").mcpServers||{}))'
     ```
2. **展开截图里第一条失败的调用** `Ask codex about today's weather · Failed`，看它是 Clef 工具还是子代理，以及报的什么错。
3. **`cc-ocgo` 的协议和驱动**：设置 → 服务商代理端里的"协议"和"驱动 CLI"。附录 A 的脚本也会打印这两项。

### 2.4 子会话链路修复（第一期，排在 M1～M5 之后）

| # | 改动 | 文件 | 规模 |
| --- | --- | --- | --- |
| F1 | Claude Code 驱动 Anthropic 协议代理端时注入：主模型、Haiku/Sonnet/Opus 映射（默认都等于所选模型）、子代理模型、`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`。实施前按当前 Claude Code 文档逐个核对变量名 | `adapters/claude.mjs` | ~20 行 |
| F2 | 代理端表单（仅 Anthropic 协议）增加可选的"档位映射"：Haiku / Sonnet / Opus 各一个下拉，留空就用主模型 | `core/store.mjs`、`monitor/app.js` | ~40 行 |
| F3 | 网络代理从"Claude 执行端"移到"每个代理端 / 执行端"通用：`跟随系统代理`（读 `scutil --proxy`，环境里没设代理时才注入）/ `指定 HTTP 代理` / `直连`。地区门禁保留为可选项 | `core/proxy-guard.mjs`、`core/launch-context.mjs`、`monitor/app.js` | ~60 行 |
| F4 | 记录每轮的"首个输出耗时"，并在轮次卡片上显示；连续重连时显示一行"上游重连中 2/5" | `core/session-host.mjs` 或 `core/runner.mjs`、`monitor/app.js` | ~30 行 |

---

## 三、问题二：配置流程重做

### 3.1 CC Switch 为什么顺手

| CC Switch 的做法 | Clef 现状 |
| --- | --- |
| 首次启动把各工具的现有配置导入为 `default` 供应商 | 没有导入，只在运行时推断 |
| 90+ 预设：选一个预设，填 Key 就能用 | 只有空白表单 |
| 模型映射是一等字段（主模型 / Haiku / Sonnet / Opus / Fable） | 没有 |
| 托盘一键切换；切换只改关键字段，`hooks`、`permissions` 等原样保留 | 没有对应功能（Clef 按会话选择，本来就不需要全局切换） |
| 深链导入 `ccswitch://v1/import?resource=provider&...`，需用户点确认 | 没有 |
| 数据集中在 `~/.cc-switch/cc-switch.db`（SQLite），`providers` 表保存所有供应商，`is_current` 标记当前项 | 中转散落在各 CLI 配置里，靠推断 |

### 3.2 目标流程（按你的描述）

```
首次打开 Clef
  └─ 自动检测动画（并行，逐行显示结果，见 2.0.1）
       ├─ 各 CLI / 桌面客户端是否安装
       ├─ 各端 MCP 是否已接入 Clef
       ├─ 是否已订阅登录（claude auth status / codex login status / opencode auth / agy）
       └─ 扫描本机中转配置（只读）
  └─ 「接入你的 AI 客户端」：勾选各端 → [一键接入所选] [跳过]（M0）
  └─ 「连接模型」引导卡（首次自动进入，之后在设置 → 服务商顶部常驻）
       ① 订阅登录：每个 CLI 一行 —— 已登录 ✓ / 未登录 [登录]（打开终端运行官方登录命令）
       ② 发现 N 个中转配置 → 勾选列表 → [一键导入] [稍后]
            每行：名称 · 来源（CC Switch / Claude Code / Claude Desktop / Codex / OpenCode / 环境变量）· 协议 · 主机名 · 模型数 · Key 末 4 位
            默认勾选各来源"当前生效"的那一项；已导入过的标为「已存在」
       ③ 手动添加：预设网格 + 自定义；支持「粘贴配置」自动解析
  └─ 导入或添加之后：自动获取模型列表 → 测试连接 → 选好默认驱动 CLI
```

**执行端（CLI）只做订阅登录检测**：
- 删掉 Claude、Codex、OpenCode 卡片上的"沿用环境配置 / 环境配置来源"。
- 执行端 = 官方订阅；所有中转一律是服务商代理端。
- 例外：agy、pi、dsh 不能作为代理端的驱动，见决定 D1。

### 3.3 导入来源与映射

所有来源都只读，导入的是一份快照，复制进 Clef 的 `settings.json`（权限 0600）。

| 来源 | 位置 | 协议 | 地址 / 凭据 | 模型 |
| --- | --- | --- | --- | --- |
| **CC Switch（首选）** | `~/.cc-switch/cc-switch.db` → `providers` 表（本机已核对表结构） | `app_type` 为 `claude` / `claude-desktop` 时是 `anthropic`；为 `codex` 时看 `wire_api`：`responses` 对应 `openai-responses`，`chat` 对应 `openai-chat` | `settings_config.env.ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN`（Bearer）或 `ANTHROPIC_API_KEY`（x-api-key）；Codex 读 `settings_config.config`（TOML）里的 `base_url`，以及 `auth.OPENAI_API_KEY` 或 `experimental_bearer_token` | `model`、`ANTHROPIC_MODEL`、`ANTHROPIC_DEFAULT_*_MODEL`；Codex 读 `model` 和 `modelCatalog` |
| Claude Code | `~/.claude/settings.json` 的 `env` | `anthropic` | 同上 | 同上 + `availableModels` |
| Claude Desktop 3p | `Claude-3p/configLibrary/<appliedId>.json` | `anthropic` | `inferenceGatewayBaseUrl` + 静态 Key | `inferenceModels`（含显示名） |
| Codex | `~/.codex/config.toml` + `auth.json` | 同 CC Switch 的 codex 行 | `model_providers.<x>`，`env_key` 从登录 shell 环境取值 | `model` |
| OpenCode | `opencode.json` 的 `provider` + `auth.json` | 按 `npm` 包判断：`@ai-sdk/anthropic` 是 `anthropic`，openai-compatible 是 `openai-chat` | `options.baseURL` / `apiKey` | `models` |
| 登录 shell 环境 | `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL` 等 | 按变量名判断 | 同名 Key 变量 | — |

补充说明：
- **读 SQLite 不需要新增依赖**：Clef 要求 Node ≥ 22.13，自带 `node:sqlite`（本机 22.20 已验证可以只读打开）。
- **CC Switch 开启"本地路由"的情况**：这时客户端配置里只有 `127.0.0.1:15721` 和占位 Key `PROXY_MANAGED`。导入规则：
  - 默认从数据库导入上游真实地址，不经过 CC Switch。
  - 如果本地路由正在监听，再额外提供一项"经 CC Switch 本地路由"，保留它的故障切换能力。它是否接受任意客户端的占位 Key，需要实施时实测。
- **去重**：按 `(协议, 规范化地址, Key 指纹)` 判重。Key 指纹是 sha256 的前 8 位，只存指纹，不存明文副本。
- **这样做的效果**：Desktop 网关授权（`~/.cc-switch-clients`）和随发布附带的 CC Switch 兼容版**不再是必需的**，因为可以直接从数据库导入上游供应商。

### 3.4 数据模型变更

```js
customProviders[i] += {
  source: { kind: "cc-switch" | "claude-code" | "claude-desktop" | "codex" | "opencode" | "env" | "manual" | "preset",
            ref: "<CC Switch 的 provider id，或源文件路径>", fingerprint: "<地址 + Key 指纹>", importedAt },
  modelMap: { haiku: "", sonnet: "", opus: "" },        // 仅 anthropic 协议，留空 = 主模型
  network: { mode: "system" | "proxy" | "direct", proxyUrl, allowedRegions, blockedRegions },
}
providers.<claude|codex|opencode>：删除 authMode 的 native_env 分支、删除 environmentSource
```

**源变化提示**（决定 D2）：每次"检测全部"或窗口获得焦点时重新扫描。如果某个来源的 `fingerprint` 变了（比如 CC Switch 里换了 Key），代理端卡片显示"来源已变化 · [同步]"，不自动覆盖。

### 3.5 迁移（决定 D3）

升级后第一次启动时：
- 如果某个执行端仍是 `native_env`，并且能推断出中转，就弹出导入卡，把它标为"当前在用"。
- 导入后，把引用该执行端的旧会话绑定到新的代理端（写入 `customProviderId`），保证续聊时链路不变。
- 用户选择"稍后"时，保留旧行为一个版本，并在执行端卡片上提示。

本机就有这种情况：Codex 执行端目前是 `native_env`。

### 3.6 手动添加

- **预设**：只内置常用的十来个（Anthropic API、OpenAI、DeepSeek、Kimi、智谱、通义百炼、MiniMax、OpenRouter、OpenCode Go 等）。每个预设带协议、地址和"获取 Key"链接。实施时逐个对照官方文档核对地址。
- **粘贴配置**（借鉴 Orca 的"粘贴 `claude mcp add` 命令自动解析"）：粘贴框能识别以下格式并填好表单：
  - `export ANTHROPIC_BASE_URL=… ANTHROPIC_AUTH_TOKEN=…`
  - Claude 的 `settings.json` 片段
  - Codex 的 `[model_providers.x]` TOML 片段
  - `ccswitch://v1/import?...` 深链（中转站常提供"一键导入 CC Switch"按钮）

### 3.7 改动范围（第二期）

| 文件 | 改动 |
| --- | --- |
| 新增 `core/relay-import.mjs` | 扫描各来源，生成候选项（纯函数 + 只读文件 I/O）；解析粘贴内容 |
| `monitor/server.mjs` | `GET /api/relay-import/scan`、`POST /api/relay-import/apply`。apply 只接受扫描时返回的候选 id，服务端重新读取 Key，Key 不经过浏览器往返 |
| `core/native-profile.mjs`、`core/cli-auth.mjs`、`core/launch-context.mjs` | 执行端只保留 OAuth；删除 Claude `environmentSource` / Desktop 推断分支（保留一个版本的兼容读取） |
| `core/store.mjs` | 新字段、迁移、去重 |
| `monitor/app.js` | 引导卡、导入列表、预设、粘贴解析、源变化提示；执行端卡片简化 |
| `README*.md` | 删除"沿用环境配置 / CC Switch 兼容版"段落，改为"检测并导入中转" |
| `tests/` | 每个来源一个临时 HOME 夹具（含一个最小 `cc-switch.db`）；迁移测试；导入幂等和去重测试 |

---

## 四、从 Orca 借鉴什么

| Orca 的做法 | 对 Clef 的意义 |
| --- | --- |
| "自带一切"：直接运行用户自己的 CLI，认证交给 CLI 本身 | 印证"执行端只检测订阅登录、不接管中转"的方向 |
| 粘贴 `claude mcp add` / `codex mcp add` 命令自动解析成 MCP 服务器 | 照搬为"粘贴配置 → 代理端"（3.6） |
| 用量达到上限时自动切换账号；多账号 | 之前已约定暂不处理额度和多账号问题，本方案不纳入 |
| Electron + React + xterm.js / node-pty，外加少量 macOS 原生 helper；性能靠懒加载和缓存编译代码 | 体验好不好主要看工程，**不看外壳用什么语言**，佐证第五节结论 |
| 没找到 Orca 处理中转、`ANTHROPIC_BASE_URL` 或首启导入的公开资料 | 这一块 CC Switch 才是参照对象 |

[orca-lessons-plan.md](orca-lessons-plan.md) 里已有的登录 shell PATH、可执行文件路径兜底等条目继续有效，本方案不重复。

---

## 五、问题三：是否用 Rust 重构

现状：Swift 外壳约 1,035 行（WKWebView、菜单栏、热键、通知、深链）+ 前端 `monitor/app.js` 约 5,800 行 + Node 核心约 13,000 行（零 npm 依赖）+ MCP 服务。

| 方案 | 收益 | 代价 | 能解决问题一 / 二吗 |
| --- | --- | --- | --- |
| A. 全量 Rust（Tauri + Rust 核心） | 不再需要 Node 运行时；单二进制；跨平台 | 重写约 17k 行，包括 6 种 CLI 协议（stream-json、app-server JSON-RPC、ACP、RPC）、MCP 服务、等待机制；现有测试要全部重写；数月工期，回归风险高 | 不能 |
| B. 只把外壳换成 Tauri，Node 核心作为 sidecar | 能出 Windows / Linux 外壳；可以用 Tauri 的 updater、签名、托盘生态 | 重写约 1k 行 Swift；macOS 上仍然是 WKWebView，性能没有差别 | 不能 |
| **C. 不重构（推荐）** | 精力投在第一期和第二期 | — | 能，问题出在逻辑和流程 |

**什么时候重新考虑**：
- 决定支持 Windows / Linux：走方案 B。
- Node 运行时成为装机的主要障碍：优先考虑内置 Node 或 Node SEA 单文件打包（orca-lessons-plan 的 C1 已经覆盖），不必重写成 Rust。

CC Switch 用 Tauri / Rust 是合理的：它的核心工作是改配置文件、跑本地代理，适合 Rust。Clef 的核心是编排多个 CLI 进程和协议，Node 的子进程和流处理并不是瓶颈。

---

## 六、分期

| 期 | 内容 | 预计规模 | 验证 |
| --- | --- | --- | --- |
| 第一期 | M0：首次启动检测动画 + 一键开启各端 MCP 接入；M1～M5：主会话能把请求派发进 Clef（instructions 列出目标名、自动安装技能、没有 CLI 也能接入 MCP）；F1～F4：Claude Code 驱动补全映射和遥测开关、通用网络代理、首字耗时 | ~350 行 + 测试 | 单元测试；在 mac mini 上先删掉 `~/.clef/state/settings.json` 里的 `onboarding` 字段，重走一遍首启接入，然后用同一个 deepseek 主会话重试"调用 cc-ocgo 询问 hi"和"调用 codex …"，确认进入 Clef；再用附录 A 对比改动前后 |
| 第二期 | 导入、引导卡、执行端简化、迁移、预设、粘贴解析 | ~600～800 行 + 测试 | 夹具测试；在空 HOME 里装一份只有 CC Switch 的环境，走完整首启流程 |
| 第三期（可选） | `clef://` / `ccswitch://` 深链导入；源变化同步；删除 Desktop 授权代码和兼容版说明 | ~150 行 | — |

---

## 七、需要你确认的决定

| # | 问题 | 推荐 | 备选 |
| --- | --- | --- | --- |
| D1 | 执行端只保留订阅登录的范围 | Claude Code、Codex、OpenCode 只保留订阅登录；agy（Enterprise Gateway）、pi、dsh 不能作为代理端驱动，保留"沿用自身配置" | 所有执行端一律只保留订阅登录，agy 网关用户失去支持 |
| D2 | 导入后与来源的关系 | 快照复制 + 来源变化时提示同步 | 实时跟随来源（CC Switch 一切换，Clef 也跟着变） |
| D3 | 老用户迁移 | 首启弹出导入卡，导入后自动把旧会话绑定到新代理端；选"稍后"则保留旧行为一个版本 | 不迁移，让用户手动导入 |
| D4 | 代理端默认网络出口 | 跟随系统代理（与 Claude Desktop 行为一致；只在环境里没设代理时注入） | 默认直连 |
| D5 | CC Switch Local Clients 兼容版与 Desktop 授权 | 立即停止推荐，保留兼容读取一个版本，第三期删除 | 现在就删除 |
| D6 | Rust 重构 | 不重构；以后要跨平台时只换外壳（方案 B） | 立项全量重写 |
| D7 | 预设与深链 | 预设先做十来个常用的；深链放第三期 | 不做预设，只做导入 + 自定义 |
| D8 | 首启接入页的默认勾选 | 所有"已安装但未接入"的端都默认勾选 | 只默认勾选 Claude，其余手动勾选 |

---

## 附录 A：mac mini 诊断脚本

用法：保存为 `clef-diagnose.sh`，然后运行 `bash clef-diagnose.sh cc-ocgo`。

脚本会输出以下内容，**不会打印任何 API Key**：
- 代理端配置（已去掉 Key）
- 驱动 CLI 的路径和版本
- 登录 shell 是否导出了代理变量（只显示是否设置）
- 系统代理
- 直连和走系统代理到上游的连接、TLS、首字节耗时
- 最近 5 轮的首个输出耗时和结束耗时
- 最近的错误事件

```bash
#!/bin/bash
# Clef 代理端诊断：不输出任何 API Key。用法：bash clef-diagnose.sh [代理端名称，默认 cc-ocgo]
NAME="${1:-cc-ocgo}"
S="${CLEF_HOME:-$HOME/.clef}/state"
echo "== Clef 版本"; defaults read /Applications/Clef.app/Contents/Info.plist CFBundleShortVersionString 2>/dev/null
echo "== 代理端配置（已去掉 apiKey）"
BASE=$(node -e '
const s=JSON.parse(require("fs").readFileSync(process.argv[1]+"/settings.json","utf8"));
const p=s.customProviders.find(x=>x.name===process.argv[2]||x.id===process.argv[2]);
if(!p){console.error("未找到代理端 "+process.argv[2]+"；现有："+s.customProviders.map(x=>x.name).join(","));process.exit(1)}
const {apiKey,models,...rest}=p;
console.error(JSON.stringify({...rest,hasKey:!!apiKey,models:(models||[]).map(m=>m.id),claudeProxyGuard:s.providers.claude?.proxyGuard,claudeAuthMode:s.providers.claude?.authMode},null,1));
console.log(p.baseUrl)' "$S" "$NAME") || exit 1
echo "== 驱动 CLI"
for b in claude codex opencode; do p=$(bash -lc "command -v $b" 2>/dev/null); echo "$b: ${p:-未找到} $( [ -n "$p" ] && "$p" --version 2>/dev/null | head -1)"; done
echo "== 登录 shell 是否导出代理（只显示是否设置）"
for v in HTTPS_PROXY https_proxy HTTP_PROXY http_proxy ALL_PROXY all_proxy NO_PROXY; do
  bash -lc "[ -n \"\${$v}\" ]" 2>/dev/null && echo "$v=已设置"; zsh -ilc "[ -n \"\${$v}\" ]" 2>/dev/null && echo "$v=已设置(zsh)"; done
echo "== 系统代理"; scutil --proxy | grep -E "HTTPSEnable|HTTPSProxy|HTTPSPort|SOCKSEnable"
HOSTURL=$(node -e 'const u=new URL(process.argv[1]);console.log(u.origin)' "$BASE")
PX=$(scutil --proxy | awk '/HTTPSProxy/{h=$3}/HTTPSPort/{p=$3}END{if(h)print "http://"h":"p}')
echo "== 到 $HOSTURL 的耗时（connect / TLS / 首字节，秒）"
echo "直连:   $(curl -s -o /dev/null --noproxy '*' -m 15 -w '%{time_connect} / %{time_appconnect} / %{time_starttransfer} HTTP %{http_code}' "$HOSTURL" || echo 失败)"
[ -n "$PX" ] && echo "系统代理: $(curl -s -o /dev/null -x "$PX" -m 15 -w '%{time_connect} / %{time_appconnect} / %{time_starttransfer} HTTP %{http_code}' "$HOSTURL" || echo 失败)"
echo "== 最近 5 轮使用该代理端的会话耗时（毫秒）"
node -e '
const fs=require("fs"),path=require("path"),[S,name]=process.argv.slice(1);
const s=JSON.parse(fs.readFileSync(S+"/settings.json","utf8"));const id=s.customProviders.find(x=>x.name===name||x.id===name).id;
let sessions=[];try{const j=JSON.parse(fs.readFileSync(S+"/sessions.json","utf8"));sessions=Object.values(j.sessions||j).filter(x=>x&&x.customProviderId===id).map(x=>x.id||x.sessionId)}catch{}
const dir=S+"/events",rows=[];
for(const sid of sessions){const f=path.join(dir,sid+".jsonl");if(!fs.existsSync(f))continue;
 const ev=fs.readFileSync(f,"utf8").split("\n").filter(Boolean).map(l=>{try{return JSON.parse(l)}catch{}}).filter(Boolean);
 for(const t of ev.filter(e=>e.type==="turn_start")){const of=ev.filter(e=>e.turnId===t.turnId);const at=ty=>of.find(e=>ty.includes(e.type))?.ts;
  const first=at(["thinking","message","action"]),end=at(["turn_complete","error"]);
  rows.push({session:sid.slice(0,8),provider:t.provider,at:new Date(t.ts).toLocaleString(),"首个输出":first&&first-t.ts,"结束":end&&end-t.ts,"复用常驻":!!of.find(e=>e.type==="host.reused"),"错误":of.filter(e=>e.type==="error").length})}}
console.table(rows.sort((a,b)=>a.at<b.at?1:-1).slice(0,5));' "$S" "$NAME"
echo "== 最近的错误事件（截断）"
grep -h '"type":"error"' $(ls -t "$S"/events/*.jsonl | head -10) 2>/dev/null | tail -3 | cut -c1-300
```

本机对照（`ocgo`，Codex 驱动）：

| 项目 | 结果 |
| --- | --- |
| TLS 握手 | ≈ 0.85 秒 |
| 首字节 | ≈ 1.1 秒 |
| 近 5 轮首个输出 | 10.8～43.7 秒（多数在 11～14 秒） |
| 错误 | 偶发 `tls handshake eof` 后自动重连 |

## 附录 B：顺带发现

本机的 `~/.cc-switch/cc-switch.db` 权限是 **0644**（同一台机器上的其他用户也能读）。库里存着明文 Key，这是 CC Switch 自己的问题，不在本方案范围内。Clef 导入后会把 Key 存在自己的 0600 文件里。你可以自行用 `chmod 600` 收紧权限。
