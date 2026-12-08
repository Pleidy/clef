# Clef UI v4 设计稿

本目录只交付设计，须用户确认后再实施。这里的侧栏、中控调度图、API Key 服务商新流程和直接 API 模式均未接入产品。A 部分的问题结案与用户选择修复独立于这些布局提案。

全部数据、模型 ID、用量、连接测试结果均为本地静态样例；`api.example.com` 不会被请求。页面只加载本地样式、脚本与已有 Logo，没有新增 npm 依赖。

## 交付图与尺寸

PNG 为 1× 输出，像素尺寸等于下表尺寸。除窄侧栏外，所有页面均为 **1440 × 1000**，无需缩小整页才能看完中控。

| 编号 / PNG | HTML | 内容 | 尺寸 | 主题 |
| --- | --- | --- | --- | --- |
| [01-sidebar-new-session.png](01-sidebar-new-session.png) | [预览](mockups/01-sidebar-new-session.html) | 280px 侧栏、当前与历史列表、新建会话整页 | 1440 × 1000 | 浅色 |
| [01b-sidebar-narrow.png](01b-sidebar-narrow.png) | [预览](mockups/01b-sidebar-narrow.html) | 独立 240px 窄侧栏，同一列表结构 | 240 × 1000 | 浅色 |
| [01c-new-session-dark.png](01c-new-session-dark.png) | [预览](mockups/01c-new-session-dark.html) | 紧凑侧栏与新建会话 | 1440 × 1000 | 深色 |
| [02-hub-running.png](02-hub-running.png) | [预览](mockups/02-hub-running.html) | 指挥台：已完成、运行、待确认、排队各一项；右侧「其它」输入 | 1440 × 1000 | 浅色 |
| [02b-hub-running-dark.png](02b-hub-running-dark.png) | [预览](mockups/02b-hub-running-dark.html) | 同一进行中状态，检查深色线条、状态与输入区 | 1440 × 1000 | 深色 |
| [02c-hub-complete.png](02c-hub-complete.png) | [预览](mockups/02c-hub-complete.html) | 全部完成、结果回收、主会话验收、用户选择回执 | 1440 × 1000 | 浅色 |
| [02d-hub-complete-dark.png](02d-hub-complete-dark.png) | [预览](mockups/02d-hub-complete-dark.html) | 同一全部完成状态 | 1440 × 1000 | 深色 |
| [03-session-question.png](03-session-question.png) | [预览](mockups/03-session-question.html) | 子会话底部问题条：选项、「其它」与自由输入 | 1440 × 1000 | 浅色 |
| [03b-session-receipt.png](03b-session-receipt.png) | [预览](mockups/03b-session-receipt.html) | 子会话选择后的回执与续接结果，已无可选问题 | 1440 × 1000 | 深色 |
| [04-provider-cli.png](04-provider-cli.png) | [预览](mockups/04-provider-cli.html) | 直接打开空白表单，选择兼容且已启用的 CLI；右侧新建选择器预览 | 1440 × 1000 | 浅色 |
| [04b-provider-direct.png](04b-provider-direct.png) | [预览](mockups/04b-provider-direct.html) | 直接 API 模式、手填/拉取模型、默认模型与强度、仅对话标记 | 1440 × 1000 | 深色 |
| [04c-provider-validation.png](04c-provider-validation.png) | [预览](mockups/04c-provider-validation.html) | 名称与 URL 校验失败；右侧上次连接测试的 401 结果 | 1440 × 1000 | 浅色 |

配套文件：[design.css](mockups/design.css)、[build.mjs](mockups/build.mjs)、[render.mjs](mockups/render.mjs)、[audit.js](mockups/audit.js)、[exports.json](exports.json)、[render-report.json](render-report.json)。`reference/` 中四份原始参考保持原样。

## 逐项设计决策

### 1. 侧栏纵向压缩至少 2/5

统一行高从 **64px → 36px，压缩 43.75%**，满足目标 ≤38px。280px 常规侧栏与 240px 窄侧栏均使用同一个 `.v4-row`，不按主会话、子会话、当前、历史、原生或旧桥创建不同高度。

每行保留两条紧凑基线：第一行是 12px 标题、状态点、待确认或排队文字；第二行以 10px 显示执行端/调用方向、时间与用量。两条基线为 16px + 14px，上下各 3px。标题超长省略，但执行端、时间与用量保持可见，完整内容放在悬停提示与会话详情。选中态是左侧 2px 主色线与浅底，不额外撑高。状态同时使用点与文字，避免只靠颜色区分。

「当前 / 历史」分组标题统一为 **22px**，标题、数量和清理入口排在同一行。没有为待确认增加一条独立大胶囊。所有行共用状态点、标记与元信息位置。

### 2. 一屏指挥台，采用 Clef Logo 的交叉汇聚与分发

以 [原始 Logo](reference/clef-logo.png) 的交叉路径为骨架：主会话处于任务流中心，实线汇聚到调度点，再分发到 B1–B4 子会话；底部虚线路径收回结果。Logo 是已有本地资源，路径为 HTML 内联 SVG，不生成新的品牌图形。

页面依次展示主会话与快捷操作、四项全局读数、当前轮阶段、调度图与待处理区、结果回收摘要、历史轮摘要。主标题 20px，任务节点高 61px；删除卡片内的长报告与长任务摘要。节点保留任务名、执行端、状态、耗时、用量和会话入口；完整摘要悬停查看或进入会话查看。

- **进行中两图**：已完成、运行、待确认、排队同时可见；待确认信息与调度节点相邻；排队使用虚边框并写明等待 B2。
- **全部完成两图**：四项任务完成，主会话验收完成，所有结果已回收，右侧换成用户决定回执。
- 一键分屏、查看 diff、进入会话、手选分屏、更多操作和历史轮展开均保留。HTML 中历史轮可以展开；导航按钮可在相应静态稿之间跳转。分屏与 diff 在本稿中是能力位置设计，没有调用真实接口。
- 阶段取实际会话状态或 A2 的已结束轮次推断。「主会话完成 / 主会话验收」是归属说明，不伪造设计、审核或验收子会话。用时只作读数，不换算完成百分比。
- 图中展示当前轮主要任务，更多任务在实施时增加折叠入口；嵌套后代、依赖、工作树和终止能力继续放在节点详情或更多操作中，不承诺取消既有能力。

### 3. 两处问题卡片与选择回执

中控 02 / 02b 的右侧和子会话 03 底部均直接列出问题选项与「其它」。选「其它」展开输入区，可写自己的要求；提交按钮明确写「按此需求继续」。普通风险同样可由用户主动选择，页面不要求先进入另一层弹窗。

选择立即走现有 reply 路径，记录 `userDecision { questionTurnId, choice, text, atMs }`。等待状态结束后，旧问题不再可选择。02c / 02d 与 03b 显示「用户已选择，已告知主会话」，并保留原选择和时间。

这里「已告知」指决定已记录、将随主会话下一次工具结果传回，不表示主会话已经阅读。主会话后续针对该问题的相同决定是 no-op；不同决定遵循用户选择。这一语义属于 A1，本目录没有另外设计一套通知后端。

### 4. 新增 API Key 服务商直接进入配置

移除「空白服务商 / DeepSeek」中间选择。04 直接展示空白名称、Base URL、API Key 与模型字段；协议示例选中 Responses，运行方式示例选中 Codex，均为当前表单选择，不新增全局默认执行端。

表单包含全部要求：名称；Anthropic / OpenAI Responses / OpenAI Chat 兼容三种协议；Base URL；API Key；模型列表拉取或手填；默认模型；模型支持的思考强度；运行方式。强度跟随模型能力，没有相应能力时不伪造可选强度。

CLI 模式显示 Codex / Claude Code / OpenCode / pi / dsh，只有**已启用且协议兼容**的项可选。不可用项写明协议不兼容或尚未启用，并给出管理执行端入口；选择服务商不自动开启 CLI。稿中 Codex 可用，Claude 与 Responses 不兼容，其余端示例未启用。实际兼容关系从已有 adapter registry 读取，不能照抄静态样例作为配置。

| 运行方式 | 模型调用方 | 文件与命令能力 | 新建会话呈现 |
| --- | --- | --- | --- |
| CLI 驱动 | 所选 CLI | 由 CLI 提供，沿用现有权限语义 | 「服务商名 · Codex 驱动 / 可使用工具」，保留目录、权限、模型与强度 |
| 不使用 CLI，直接 API 请求 | Clef | 仅对话；无工具、无文件访问/修改、无命令与子派发 | 「服务商名 · 直接 API / 仅对话」，隐藏无意义的目录与权限选择，保留模型与强度 |

新建选择器把本机 CLI 与 API Key 服务商分组，使用文字明确运行方式。右侧两个同名服务商条目是两种已保存配置的比较示例，不表示每个服务商被自动复制成两条记录。

04c 在字段旁显示校验错误，右栏展示**上次**连接测试结果及当时测试地址，明确「输入已更改，修正后请重新测试」。当前无效表单不会被标成已通过，也不把旧测试的 401 结果错配到当前地址。测试由用户点击触发，模型列表也可手填；打开表单不发模型请求。

### 5. 浅色与深色

[design.css](mockups/design.css) 首行直接导入 `monitor/styles.css`，基础背景、面板、边框、文字、主色、输入框均使用现有 `--bg / --surface / --sidebar / --border / --fg / --fg-muted / --primary` 等变量。少量调度路径色在深色媒体查询中提高亮度。Logo 沿用原图，不反转位图颜色。

## 确认后的实施清单

以下均为后续计划，**本次 B 未实施**。

| 范围 | 必要工作 |
| --- | --- |
| 侧栏 | `monitor/app.js` 两类列表外壳共用 36px 结构；`monitor/styles.css` 行、分组、选中与状态样式；覆盖当前/历史/主/子/原生/旧桥与 240px 宽度 |
| 中控 | 重组 `renderHubBoard / renderHubRun / hubTaskCard`；按真实关系画分发与结果回收线；保留分屏、diff、待确认、队列、依赖、历史、工作树与嵌套记录入口 |
| 问题处理 | 在 A1 已有生命周期上应用本稿布局；两处共享选择控件与回执；续接/结案后旧问题不可选 |
| 服务商表单 | 跳过模板弹窗；协议与启用状态过滤驱动；模型拉取、手填、默认模型与强度；空白/成功/失败/上次测试状态 |
| 设置与选择器数据 | 增加明确运行方式字段，区分 CLI 驱动和直接 API；现有配置仍按原 CLI 驱动解释；保存后在新建页标识能力 |
| 直接 API：Clef 自身调用模型 API | 后端根据三种协议发送消息和模型配置、处理认证与服务错误；API Key 留在后端，现有配置脱敏语义继续适用 |
| 直接 API：流式输出 | 解析服务商流事件，传到监听页；支持停止请求、正常完成与失败状态，避免套用 CLI PID/进程组语义 |
| 直接 API：会话存储 | 独立保存消息、模型、协议、运行方式、轮次和续接记录，接入现有列表与详情；没有原生 CLI session ID，不伪造该字段 |
| 直接 API：用量统计 | 记录协议返回的输入、输出、缓存与推理 token；没有返回的统计应标记未知，不冒充 CLI 实测数；纳入会话和中控汇总 |
| 直接 API：权限语义 | 仅对话，无文件、命令、MCP 和子派发；不允许选一个「自动/Turbo」标签就获得工具能力；新建页隐藏相应权限与工作目录字段 |
| 验证 | 新布局只补相关 UI 断言与截图；直接 API 另补协议请求/流式/停止/存储/统计测试；不需要新增 npm 依赖才能实现本稿 HTML |

直接 API 是新增后端执行能力，现有「自定义 API Key + CLI」配置不足以实现。不能只新增一个选择项就宣称已支持。

## 待用户拍板

1. **实施范围**：先确认侧栏、中控和 CLI 服务商表单，还是把直接 API 对话后端一起纳入下一阶段？建议先落地布局与现有 CLI 流程，直接 API 单列里程碑。
2. **直接 API 能力边界**：是否确认首版只支持纯文本对话、流式回复、停止、续接、持久化和用量？工具、文件修改、命令及派发不属于本稿范围。
3. **运行方式变更**：建议切换 CLI / 直接 API 只影响新会话；已有会话保留创建时的运行方式，不自动转换已有消息或原生会话记录。
4. **连接测试语义**：建议 CLI 模式通过所选 CLI 的最小测试请求验证完整链路，直接 API 通过 Clef 验证；两者都明确提示会产生少量请求用量。是否按此实现？

## 生成与检查

```bash
node docs/design/ui-v4/mockups/build.mjs
node docs/design/ui-v4/mockups/render.mjs /private/tmp/clef-installation-chrome-umvs1jyz/chrome-headless-shell-mac-arm64/chrome-headless-shell
```

可在命令末尾指定不带扩展名的页面名称以只更新受影响图。`--dump-dom` 与 `--screenshot` 始终分为两次进程调用；深色使用 `--force-dark-mode --blink-settings=preferredColorScheme=0`。浏览器启动失败时立即停止，不重试，并记录需要主会话补跑。

本轮已成功输出 **12 / 12 PNG**。DOM 检查包括画布边界、主题媒体查询、36px 行高、输出像素尺寸及无外部资源。结合截图查看了浅深色中控、窄侧栏与服务商表单；校验失败页的连接测试移到侧栏后，整页内容位于 1000px 画布内。完整结果见 `exports.json` 与 `render-report.json`。
