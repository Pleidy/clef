# 阶段 1 实施日志

## UI v6 — 已确认设计的产品落地（2026-12-08）

- 范围：执行端与 API Key 表固定五列、紧凑主操作和常显详情；原生安装确认/进度/结果对话框；登记的 npm、Homebrew、官方脚本自动安装与更新，沿用进程组、超时、取消、脱敏及完成后检测。来源与目标版本按登记方式查询，前端只提交 provider / methodId / action。
- 中控：采用已确认方向 A。逐 turn 编号与标题/耗时/tokens，固定主控起点、当前步骤强调和完结卡片；主控 provider 色 4.5px 主线、子会话 provider 色 1.1px 支线，往返蛇形与短 U 转弯；检查器保留查看会话、分屏、依赖/队列/worktree/嵌套与额度操作。只展示所选一轮，历史弹层替换画布，去掉 diff 与底部历史图；仅未解决问题占右侧，14 步内展开、更多记录折叠。
- 数据：runner / worker 固化有效 runId、runTitle、workflowStage、label / roleLabel、任务标题、taskIntent 与父关系；事件读取保留全轮 turns 与逐 turn usage，通过独立 collaborationTurns 投影提供给中控，原正文时间线不变。复用会话进入新需求不会移动旧 turn；旧记录保留历史推断标记，缺失阶段/用量显示未记录/未知，完结需要主会话完成证据。
- 文件：core/{cli-install,provider-install,runner,worker-exec,store}.mjs、mcp/server.mjs、monitor/{app.js,styles.css,index.html,server.mjs}；更新中英文 README 与设计清单状态。新增 tests/ui-v6-selftest.mjs，并更新 v3/v4/v5 UI、桌面 UI/smoke、provider-enable、nested-dispatch 断言。
- 测试文件完整名单：`tests/{ui-v6-selftest,ui-v3-selftest,ui-v4-selftest,ui-v5-selftest,desktop-ui-selftest,desktop-ui-smoke,provider-enable-selftest,nested-dispatch-selftest,monitor-startup-selftest}.mjs`；文档为 `README.md`、`README.zh-CN.md`、`docs/design/ui-v6/README.md` 与本日志。
- 精确查看：中控使用的调度 turn ID 与 Codex 原生正文 ID 分开。详情接口按显式 turnId 读取该步骤完整事件（包括超出最近 20 轮的记录），打开所选步骤并提供「返回完整会话」；默认正文读取保持原逻辑。检查器清理询问协议文本；自动刷新保留问题输入与安装对话框的键盘焦点。
- 验证：只执行一次 `node tests/run-regressions.mjs all`，原始结果 20 通过 / 4 失败 / 1 Chrome 阻塞，目录 `clef-all-Q3AYU2`。随后仅对失败项及最后精确 turn 读取/来源查询改动做定向补跑；最终合并 **23 通过、136 个 PASS 分组、2 项环境阻塞**。`desktop-ui-selftest` 最终目录 `clef-desktop-ui-focus-i7i7bp`，`ui-v3` 为 `clef-ui-v3-question-fix-zEpnmW`，`ui-v6` 为 `clef-ui-v6-focus-cMReva`，`provider-enable` 为 `clef-provider-source-tuJCgS`；以上目录均在系统 TMPDIR。语法检查与 `git diff --check` 通过。安装测试全用 fake 进程/命令，npm / cask / V1 tap / 官方脚本不执行真实安装、不联网。
- 宿主待补跑：`desktop-ui-smoke.mjs` 的 headless shell 在 `bootstrap_check_in` 被拒绝（Permission denied 1100），本轮未重试浏览器，浅深色像素对照/真实 DOM 布局与截图待宿主验证。`monitor-startup-selftest.mjs` 在指纹切换后超时；诊断日志表明初次监听成功，但沙箱禁止 `/bin/ps`（Operation not permitted），无法识别并停止旧监听，需宿主复核版本/指纹重启；诊断目录 `clef-startup-diagnose-xstMLU`。普通启动/复用的 `startup-timing-selftest`、fake worker、MCP 与 HTTP 回归均通过。原始 runner 仍把该项记为 FAIL，此处按已确认环境原因列为阻塞，未宣称通过。
- 纪律：未 commit/push，未重启 43917，未修改仓库外 skill 或用户配置；零新增 npm 依赖。

范围：P1a / P1b / P1c / P1d，C1–C14。保留开始时已有的全部未提交改动，不 commit、不 push、不切分支。

测试统一通过 `node tests/run-regressions.mjs Cx` 执行，枚举所有 selftest 和 smoke；每个脚本独立临时 HOME、CLEF_HOME（STATE_DIR 位于其中）、CODEX_HOME、CLAUDE_CONFIG_DIR，CLI 使用 fixture。真实付费 agy smoke 不使用用户凭据，运行相同脚本的 fake CLI 回放；日志保存在输出的临时目录。按本任务后列硬性要求，每个 Cx 完成后运行一次全套。

重构前先冻结 `tests/fixtures/provider-equivalence.json`：三端、四档权限、new/resume/fork、Master/Worker、本机/自定义/OAuth，共 144 组完整命令与环境摘要；另断言成功判定、中断信号、usage 语义。

## C1 — descriptor 与注册表

- 文件：`adapters/{index,codex,claude,antigravity}.mjs`、等价性 fixture/selftest、`tests/run-regressions.mjs`。
- 固定 §6.3 的三端元数据、权限默认 auto、别名与能力；注册表生成 ID、catalog、查询与协议兼容列表。
- 测试：全套 8 个脚本，7 通过 / 0 代码失败 / 1 环境阻塞；45 个 PASS 分组。`desktop-ui-smoke` 的 Chrome 20 秒内未生成 DevToolsActivePort；其余全部通过。完整原始结果：`/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-C1-nCf8iV/results.json`（原始 exit 计数把该阻塞计为 1 失败，后续 runner 分列阻塞）。
- 偏离：加入统一隔离测试入口，以确保静态导入前 HOME 已隔离；不使用用户真实凭据执行付费 smoke。

## C2 — worker 行为与 usage 钩子

- 文件：三端 adapters、`core/{worker-exec,usage,store,codex-lock,quota}.mjs`、新增 `core/{store-base,usage-math}.mjs`、desktop/v3/等价性测试。
- 成功规则保持原逻辑（包括 turnCompleted 时非零退出码仍成功）；Codex replace / Claude add / Antigravity raw-only；信号保持 TERM / TERM / INT。
- 决定：抽出 registry-independent 存储函数和 usage 算术，消除 settings → registry → adapter → settings 的循环初始化；原 store/usage 的 API 继续 re-export。这是为后续自动发现所需的纯搬迁，不加规则。
- 测试：全套首次有 2 个测试替身缺 descriptor，修正 desktop/v3 VM 替身并仅重跑这两项，均通过。合并结果 7 通过 / 0 失败 / 1 Chrome 环境阻塞，45 个 PASS 分组；144 组快照不变。原始全套目录 `clef-C2-lZQAwv`，修复重跑 `clef-C2-fix-ZzI7TZ` 与 `clef-C2-fix-v3-FqeZ47`。

## C3 — 启动预检与环境准备

- 文件：`core/{runner,launch-context}.mjs` 与三端 adapters。
- Codex 写锁、agy 版本预检迁入 preflight；Claude OAuth/自定义凭据/代理与认证检查迁入 prepareEnv；fork 按能力判断。通用层保留全执行端 AGY_CLI_DISABLE_AUTO_UPDATE，以及既有继承密钥清理顺序。
- 测试：8 项全套，7 通过 / 0 失败 / 1 Chrome 环境阻塞，45 PASS 分组；144 组快照不变。结果目录 `clef-C3-MBruih`。
- 微调：unsupported fork 的错误文案改用当前 descriptor label；agy 预检统一放在活跃轮次检查之后，不改变有效启动的命令或环境。

## C4 — 注册表驱动 settings 与校验

- 文件：`core/{store,store-base}.mjs`、`adapters/claude.mjs`、`monitor/server.mjs`、`cli.mjs`、等价性测试。
- settings 默认值、读写执行端集合和 HTTP 校验从注册表生成；Claude 额外字段仍按原算法规范化和校验；MCP 文件支持 caller；CLI 默认跟随 settings.defaultProvider。事件历史 usage 合并也走 descriptor。
- 测试：8 项全套，7 通过 / 0 失败 / 1 Chrome 环境阻塞，45 PASS 分组；空 settings 与旧默认值逐字段一致。结果目录 `clef-C4-ktfsFL`。
- 接口补充：descriptor 增加可选 normalizeProfile / validateProfile，用来承载原 Claude 额外字段逻辑，避免将执行端专属规范写回通用 settings 层；未增加配置或校验规则。

## C5 — 认证、集成、配额、模型与时间线钩子

- 文件：三端 adapters、`core/{cli-auth,integrations,quota,models,native-sessions,view,wait}.mjs`、`monitor/server.mjs`，新增 `core/quota-events.mjs`。
- provider-specific 探测、登录命令、集成配置变更、模型读取迁回 adapter；通用入口遍历相应钩子。保留原认证 TTL、CLI 参数、集成锁与写入、模型缓存规则。配额事件捕获单独抽出以避免注册表初始化循环。
- native history 只将 label/takeover 改查注册表，解析器不改；Codex liveTimeline 同时用于 monitor/view/wait。
- 测试：8 项全套，7 通过 / 0 失败 / 1 Chrome 环境阻塞，45 PASS 分组；144 快照不变。结果目录 `clef-C5-n1MwRG`。
- 偏离：无功能偏离；quota-events 的拆分是自动发现依赖图所需的纯搬迁。

## C6 — MCP 枚举与等待提示

- 文件：`mcp/server.mjs`、`tests/v3-selftest.mjs`。
- 执行端枚举与 fork 支持文本来自注册表；等待指导按 callerWaitStrategy 生成；批次默认端跟随 settings。保持原工具名称、参数、必填字段及枚举成员；enum 顺序跟随注册表，提示文案使用通用称谓。
- 测试：全套首次 v3 的两个 MCP VM 上下文未提供注册表依赖；逐处补齐后针对 v3 重跑通过，并加入 11 个工具名称与枚举成员断言。合并 7 通过 / 0 失败 / 1 Chrome 环境阻塞，45 PASS 分组。全套目录 `clef-C6-aCBgZt`，最终修复结果 `clef-C6-fix-pinned-BE0lxU`；中间 `clef-C6-fix-FQFtAN` 仍暴露第二处 VM 替身缺字段，保留记录。
- 偏离：仅 schema 枚举排序及描述文本通用化；参数语义不变。

## C7 — 共享命令表

- 文件：新增 `core/policy.mjs`，`adapters/claude.mjs` 改为 import/re-export 三张原有表。
- 仅搬迁，无新增规则、权限或默认限制；旧导出保持可用。
- 测试：8 项全套，7 通过 / 0 失败 / 1 Chrome 环境阻塞，45 PASS 分组，144 快照不变。结果目录 `clef-C7-VDq393`。

## C8 — 自动发现与 fake adapter 回归

- 文件：`adapters/index.mjs`、新增 `tests/registry-selftest.mjs`、等价性测试。
- 自动加载 adapters 目录中导出 descriptor 的模块；fake 测试仅向临时源码 fixture 增加一个 fake.mjs，验证别名、默认设置、HTTP 校验、认证、集成、模型、配额、启动预检/环境、时间线、实际 worker 完成和 MCP schema。
- 测试：全套新增为 9 项；首次 fake 测试缺 nativeSessionId，因此 monitor 没调用 native timeline。补齐测试元数据并仅重跑 registry 后通过。合并 8 通过 / 0 失败 / 1 Chrome 阻塞，46 PASS 分组。全套 `clef-C8-8MF9nA`，修复 `clef-C8-fix-OSia5d`。
- 决定：自动发现顺序按文件名排序，确定且无需中心白名单；枚举成员不变，显示顺序随注册表。临时源码复制是隔离测试 fixture，不是工作区备份。

## C9 — 协议模型与默认执行端迁移

- 文件：`core/{store-base,store,runner,launch-context,models}.mjs`、`monitor/server.mjs`、等价性测试、新增迁移 selftest。
- 支持 anthropic / openai-responses / openai-chat；旧 openai 规范化；缺 defaultDriver 按旧规则补齐，写设置时持久化。旧模型、档位与密钥保留。
- 为使 canonical 协议在本步骤即可运行，runtime 与 models 的兼容检查同步切到 driversForProtocol；defaultDriver 仅用于新建，续接同服务商保留原执行端。chat 没有适配器时仍可保存，启动给出暂无兼容执行端。
- 测试：10 项全套，9 通过 / 0 失败 / 1 Chrome 环境阻塞，47 PASS 分组，144 快照不变。结果目录 `clef-C9-bWWSck`。
- 拆分调整：部分 C10 runtime 消费端同步在 C9 修改，避免迁移后出现一轮不可运行的中间状态；C10 集中完成保存校验、提示和多兼容端验证。

## C10 — 兼容性校验与无执行端提示

- 文件：`core/store.mjs`、`monitor/server.mjs`、迁移与注册表测试。
- 保存默认执行端须属于 driversForProtocol；无兼容端时允许空 defaultDriver 保存。GET/POST settings 在 warnings 中返回“暂无兼容执行端”。模型目录可独立读取，无需可用执行端。
- fake 同时兼容 Anthropic，用以验证可切换兼容执行端、defaultDriver 生效、续接不随默认端变化、拒绝协议不匹配。
- 测试：10 项全套，9 通过 / 0 失败 / 1 Chrome 环境阻塞，48 PASS 分组。结果目录 `clef-C10-cMWoEq`。
- 偏离：无。

## C11 — providers API 与动态执行端 UI

- 文件：`monitor/{server,app,index,styles}`、registry/desktop-ui 测试。
- 新增 GET /api/providers（无密钥、无可执行函数的描述元数据）；移除前端复制的三端默认表。新建执行端独立下拉、服务商兼容筛选、设置 tab/默认端、侧栏执行端筛选与颜色均由 API 生成。
- 页面布局沿用基线；模型来源 tabs 保留，增加一个执行端选择字段。兼容端默认使用 defaultDriver，也可切换；master 能力按 descriptor 显示。
- 测试：全套首次旧 UI 断言仍写死 3 个设置卡片；用第 4 个 fake descriptor 验证动态渲染并更新断言后，仅重跑 UI 通过。合并 9 通过 / 0 失败 / 1 Chrome 环境阻塞，48 PASS 分组。全套 `clef-C11-wvz3mp`，修复 `clef-C11-fix-hGugrr`。
- 拆分调整：现有 Responses 选项的 canonical 值同步改为 openai-responses，以便本步骤就能正确回显迁移数据；第三协议和模板在 C12。

## C12 — 协议表单、默认执行端与 DeepSeek 模板

- 文件：`core/store-base.mjs`、`monitor/{server,app,index,styles}`、migration/desktop-ui/smoke 测试。
- API 输出协议与模板元数据，前端协议列表和默认执行端列表由其生成。DeepSeek 预填指定 Anthropic URL、两个模型、默认 Claude，密钥为空；模板写成未保存草稿，不自动新增配置或读取全局密钥。
- 协议变更联动兼容默认端；无兼容端仍可保存并显示提示。模板模型列表与两组预设一起保存。当前页面布局、旧权限语义保持。
- 测试：10 项全套，9 通过 / 0 失败 / 1 Chrome 环境阻塞，49 PASS 分组。UI 覆盖第四执行端、可选兼容端、三协议、默认端保存、模板空 key/模型和 chat 提示。结果目录 `clef-C12-UpOJvn`。
- 决定：模板的 deep 预设用 deepseek-v4-pro、standard 用 deepseek-flash；模板生成普通草稿，由保存动作生成服务商 ID，避免预置记录占用用户设置。

## C13 — STATE_DIR/jobs

- 文件：`core/{store-base,runner}.mjs`、`tests/{workspace,v3}-selftest.mjs`。
- job 统一写入 STATE_DIR/jobs，沿用 0600 + wx 和 worker 读完即 unlink 的行为；不迁移历史临时文件、不更改 job 内容，也不增设目录限制。
- 测试：10 项全套，9 通过 / 0 失败 / 1 Chrome 环境阻塞，49 PASS 分组。v3 检查实际 spawn 的路径/权限/无密钥；workspace 检查新目录与文件消费。结果目录 `clef-C13-HxKSSu`。
- 偏离：无。

## C14 — agent_wait MCP 进度通知

- 文件：`mcp/server.mjs`、新增 `tests/mcp-progress-selftest.mjs`；清理本次搬迁留下的 core 模块未使用 import。
- 仅在 tools/call 的 params._meta 含 progressToken 时，每 30 秒发送 notifications/progress；token 原样返回，progress 单调增加，完成/超时/抛错均在 finally 清理计时器。无 token 不发送通知，保留 0-token 阻塞等待与既有 Worker 禁止再派发行为。
- 模拟 MCP 客户端直接驱动真实 JSON-RPC 处理器，使用虚拟时钟覆盖 30 秒周期、字符串/数字/空字符串 token、多请求隔离、无 token 静默、成功/异常/超时清理；不增加运行时配置。
- 最终全套命令：`node tests/run-regressions.mjs C14`。11 个脚本：10 通过 / 0 代码失败 / 1 Chrome 环境阻塞，50 个 PASS 分组。结果：`/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-C14-Is0sfn/results.json`。各脚本输出同目录。
- `git diff --check` 通过。分支仍为 feat/provider-expansion；无 commit/push/切分支，无主检出或全局配置修改。

## 最终验收与偏离汇总

| 项目 | 结果 |
|---|---|
| 旧三端完整 argv/env 等价性 | 重构前冻结的 144 组摘要全部一致 |
| 成功判定/中断/usage | VM 回放与 fake CLI 进程回归通过；Codex replace、Claude add、agy raw-only；TERM/TERM/INT |
| 注册表扩展 | 临时项目只加一个 fake adapter 文件，后端各入口与 MCP 自动识别；前端注入第四描述项自动显示 |
| 数据迁移与兼容性 | 旧 openai/defaultDriver 迁移、保存持久化、多兼容端切换、chat 保存/提示通过 |
| DeepSeek 模板 | 指定 URL、协议、双模型、默认 Claude；key 为空；生成草稿后由用户保存 |
| jobs / MCP progress | STATE_DIR/jobs 路径与 0600、读后删除；30 秒通知与清理通过 |

相对方案的实施调整（均未增加权限限制或安全门禁）：

1. 为打断自动发现所需的依赖循环，纯搬迁出 store-base、usage-math、quota-events，原导出继续可用。adapter 初始化依赖这些 registry-independent 模块；需要完整 settings 的操作在钩子运行时读取。
2. 增加可选 descriptor.normalizeProfile / validateProfile，以原样承载 Claude authMode/proxyGuard 字段，不让通用层识别 Claude ID。
3. C9 同步修改部分原分在 C10 的 runtime 消费端，C11 同步 canonical Responses 选项，避免已迁移配置在中间步骤失效。
4. 注册表按文件名确定顺序，因此列表/enum 的顺序跟随注册表；枚举成员保持。unsupported fork 文案使用 descriptor label；agy 预检统一到活跃轮次检查之后。
5. DeepSeek 模板的 deep/standard 预设分别选 v4-pro / flash；作为未保存草稿使用，不自动创建实际服务商记录。
6. 增加统一隔离测试入口；按任务硬性要求每个 Cx 运行全套，中途失败只针对实际失败项修复重跑。付费 agy smoke 用相同脚本的 fake CLI 回放，不使用真实账号、真实 ~/.codex / ~/.claude 或真实 Clef 状态。

遗留验证：当前环境中 Chrome 没有在 20 秒内生成 DevToolsActivePort，故 desktop-ui-smoke 每阶段都记录为环境阻塞（原始退出码 1），未声称浏览器通过；其 DOM/HTTP 测试通过。真实付费模型连通性未执行。openai-chat 目前仅数据与校验支持，无真实兼容执行端，符合本阶段范围。

不包含 P1e、新 adapter、界面重设计或 P6/P7。现有未提交基线保留；git diff --stat 包含基线已有改动，且不计未跟踪新文件。

## 阶段 1 验收修正

本节按用户验收意见修正；此前 C1–C14 记录保留。用户已独立重算并确认 144 组冻结快照一致，且在其环境中 11 项测试（含浏览器 smoke）全部通过。

1. **恢复执行端显示顺序**：`adapters/{index,codex,claude,antigravity}.mjs` 增加 order（10/20/30），注册表按 order、id 排序，未设置 order 的 adapter 排在最后。API 元数据携带 order；UI 与 MCP 继续消费同一有序列表。等价性、registry、UI、MCP 测试增加顺序断言。
2. **去除新建页重复控件**：`monitor/{app.js,index.html}` 按来源和兼容数量显示：本机隐藏；自定义仅 1 个兼容端时显示“执行端：名称”只读小字；≥2 个时才显示兼容端下拉并选 defaultDriver；0 个时保留无兼容端提示。更新 desktop-ui-selftest 与 browser smoke，并验证 defaultDriver 不是首项时仍被选中。
3. **桌面端透传命令**：`desktop/Sources/main.swift` 删除三端白名单、登录与接管命令分支，复用页面 bridge-token 调用新增的 POST /api/terminal-command；接口复用既有 Host/Origin/Fetch-Site/X-Bridge-Token/JSON 鉴权。Node 从 descriptor.loginCommand / takeoverCommand 生成命令；Swift 保留终端脚本与打开终端流程，不接受页面传来的命令字符串。

旧命令的等价性约定：修改 Swift 前抄录 `tests/fixtures/desktop-terminal-commands.json`，固定 6 组登录和 9 组 bridge/native/legacy 接管命令。Claude 桌面原有 5 个 env unset 及代理 URL 字面值保持，CLI 原有更多 unset 保持；Codex 桌面继续用 CLEF_HOME/codex-home，原生/legacy 会话不加该前缀，CLI 侧既有 CODEX_HOME 覆盖语义保持。目录解析仍是原先的存在目录和 realpath，无新增目录限制。registry fake 只提供 descriptor 钩子也能登录和接管，支持非 UUID 的原生 ID。

验证结果：

- 全量仅集中运行一次 `node tests/run-regressions.mjs`：11 个脚本，10 通过 / 0 代码失败 / 1 浏览器环境阻塞，51 个 PASS 分组；结果目录 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-regressions-UcFaae/`。原有 144 组 argv/env 快照、15 组桌面命令等价断言、顺序/控件/鉴权/fake 登录接管断言均通过。
- `desktop-ui-smoke.mjs` 在此受限环境下仍因 Chrome 在 20 秒内未生成 DevToolsActivePort 而阻塞（退出码 1）；未将此项报告为通过。用户此前在其环境中的全量 11 通过记录不受此说明影响。
- `bash desktop/build.sh` 执行一次通过：Swift 主程序及图标工具以 warnings-as-errors 编译，生成并完成 ad-hoc 签名/校验的 arm64 v1.0.1 本地产物 `desktop/build/Clef.app`。iconutil 编码器不可用时使用脚本已有的 PNG chunks 打包路径并成功完成构建。未使用 --install，不安装、不替换已安装 App。
- 构建也使用临时 HOME；build.sh 会重绘 monitor/favicon.png，构建调用在内存中保留并还原其原始字节，未创建备份文件或留下无关图标修改。
- `git diff --check` 通过，分支仍为 feat/provider-expansion；无 commit、push、切分支或用户全局配置修改。

## 阶段 2

依据：通读 `docs/ui-redesign-plan.md`（以 §2.6 v3 和 §7 评审结论为准），对照七张已确认设计图及其 HTML/CSS/SVG 原型。实现并入现有 monitor，没有整页复制原型。阶段 1 已验收的未提交基线全部保留。

### 改动文件与完成内容

| 文件 | 本阶段改动 |
|---|---|
| `monitor/app.js` | 中控按实际阶段生成流程图；SVG 扇出/汇合、B1…编号、依赖高亮、未开始虚线节点、单任务直线、历史缩小展开、超过 8 个任务折叠。主控摘要始终显示，不以 isPlatformMaster 为展示前提；汇总所有轮次和主会话的待用户确认事项，解析问题与选项。顶部非零计数和累计 Token/缓存；保留历史展开状态；历史不再有一键分屏入口。分屏切换不自动添加会话，统一候选计数。侧栏两行、问题 tooltip、根会话执行端/颜色。常规分页与可选嵌套展示结构。 |
| `monitor/styles.css` | 单层流程卡、descriptor 色条、浅色虚线并行组、阶段垂直居中、SVG 图层、窄屏纵向及两列执行卡；紧凑侧栏、待处理区、分屏空状态、常规设置行。 |
| `monitor/index.html` | 分屏空状态；新增「常规」导航和面板，将默认执行端与同工作区冲突策略移入，保留原保存字段 ID；原「常规与版本更新」更名「版本更新」，其内容保持；预留隐藏的常规扩展位置。 |
| `monitor/server.mjs` | 会话元数据中可选 lineage / dispatchBudget 字段透传给前端，不填默认值。 |
| `core/store.mjs` | 分类器删除普通报告尾部措辞和无标签权限拒绝记录触发 waiting_input 的分支；只有 agent_bridge_question 标签可产生等待输入。结构化问题已有的风险分类和拒绝记录保留。 |
| `tests/desktop-ui-selftest.mjs` | 真实前端 DOM 回放覆盖节点/连线、横纵向绘图、跨轮次及主会话待处理汇总、普通问题琥珀提示、解析 JSON、历史操作隔离、可选 lineage/budget、空分屏和计数、常规页字段、紧凑侧栏及根执行端取值；更新旧网格断言。 |
| `tests/desktop-ui-smoke.mjs` | 真实浏览器覆盖流程连线、阶段居中、窄屏两列、三项待处理、正常问题不进汇总、历史无分屏按钮、59px 侧栏、空状态/显式分屏/计数、常规页字段；保留原窗格 DOM/滚动、桌面 mock 等回归。 |
| `tests/v3-selftest.mjs` | 普通完成报告含「需要评审确定 / 请确认 / 列表 / 问号」及权限拒绝记录时不等待；实际 worker 完成状态断言；保留结构化标签、危险选项和坏 JSON 的既有覆盖。 |
| `tests/fixtures/ui-redesign-demo.mjs` | 可复现的隔离造数、临时端口 monitor、七场景 CDP 截图和布局审计；不启动 worker。 |
| `docs/design/ui-v2/impl-screens/` | 七张真实 monitor 的 2× PNG 及 `exports.json`（尺寸、布局审计、JS 异常数）。 |

### 关键决定与阶段 3 接口

- 流程只展示实际已有阶段，并加下一个尚未开始的阶段；单任务不创建并行容器。①②④ 通过 grid 的 align-items:center 保持在高并行组中间。SVG 按实际 DOM 坐标绘制，在布局宽度、历史/子会话展开及字体就绪时重绘，历史缩小后的坐标仍一致。没有「缩放 85%」界面文字。
- 主控摘要从根会话记录或 masterCaller/masterTitle 构建；外部主会话没有对应记录时仍有主控信息。存在根记录时，侧栏以其 provider 为准，不把 desktop 等调用来源当执行端。注册表加载完成后侧栏签名随 descriptor 改变，避免首次渲染留下灰色/id 文本。
- 顶部「需要你处理」只收 waiting_input 且 riskLevel 非 normal 的项，覆盖主会话、当前轮和历史轮；normal 仅显示琥珀「待主会话确认」。问题全文及选项集中在顶部，卡片点击滚动到对应问题；现有详情页也复用解析结果。分类误报根因是原 QUESTION_TAIL_RE 结合问号/列表的启发式分支，已移除；无标签的拒绝记录仍保留在执行记录中，但不会自行制造等待输入。
- 一键分屏的数量只读 autoSplitCandidates()，上限及原窗格行为保持；分屏标签只反映 state.panes 实际数量，0 时仅显示「分屏」。当前轮一键入口与手动选择均保留，历史没有会作用到当前轮的拆分按钮。
- 默认值、权限、工作区策略和配置保存语义没有新增限制。版本更新页原内容保持；常规只显示本阶段已实现的两个设置，不展示实验性执行端或嵌套预算设置。
- **阶段 3 对齐字段**：会话元数据可选 `rootSessionId`（根 ID）、`parentSessionId`（直接父 ID）、`depth`（根 0，一级子会话 1，依此递增）。前端以 parentSessionId 寻找子会话，且仅在真实 lineage 数据存在时显示派发摘要和最多两层迷你行；当前工作区仍使用已有 masterSessionId 调用链集合，阶段 3 写入 lineage 时需保持根工作区内的会话可被同一快照读取。
- **额度显示接口**：根会话元数据可选 `dispatchBudget: { used: number, limit: number }`，仅据此显示「派发 used/limit」。`used` 表示已使用派发额度，`limit` 为阶段 3 提供的额度；本阶段不生成 16 等默认值，不实施预算控制。后端仅在这些字段存在时透传，缺数据完全不出现摘要、迷你行或空占位。新增设置的将来挂载点是隐藏的 `#settings-general-extensions`。

### 演示数据、截图与设计差异

复现：`node tests/fixtures/ui-redesign-demo.mjs --port 43918`。脚本先创建临时 HOME/CLEF_HOME/CODEX_HOME/CLAUDE_CONFIG_DIR，打印四个演示主会话 URL；Ctrl-C 只关闭该 fixture monitor。省略 --port 时选临时空闲端口。`--capture` 自动生成以下截图并关闭服务；可用 `CLEF_TEST_CHROME_BIN=/path/to/chrome-headless-shell` 指定独立浏览器。

| 截图 | 覆盖 |
|---|---|
| `docs/design/ui-v2/impl-screens/01-hub-attention.png` | 主会话、历史轮、当前轮共三项待确认，完整问题/选项，当前轮并行与队列。 |
| `docs/design/ui-v2/impl-screens/02-hub-running.png` | 三个运行、一个等 B1 的队列、居中的阶段节点及扇出/汇合。 |
| `docs/design/ui-v2/impl-screens/03-split-empty.png` | 0 窗格、标签无数字、两候选会话、显式一键/手动入口。 |
| `docs/design/ui-v2/impl-screens/03b-history.png` | 当前轮单任务直线、历史轮缩小流程图展开。 |
| `docs/design/ui-v2/impl-screens/03c-narrow.png` | 1180px 窗口下纵向阶段、两列并行任务、向下连线。 |
| `docs/design/ui-v2/impl-screens/04-sidebar.png` | 真实侧栏紧凑两行、选中态、非零状态数、活动中省略缓存。 |
| `docs/design/ui-v2/impl-screens/05-settings-general.png` | 常规页默认执行端、冲突策略，保存入口及独立导航。 |

已逐张查看并对照设计图，最终审计：7 张、0 JS 异常、0 横向溢出；侧栏高度 59.1875 CSS px，第二行均为单行；窄屏流程为 vertical。

相对设计图的差异及原因：

1. 配色严格取 /api/providers 的现有 descriptor.color，因此 Codex 为绿、Antigravity 为蓝；没有为了原型的蓝/绿示意改动 descriptor。
2. 保留现有 monitor 的 312px 桌面侧栏和整体设置布局，未把原型的 260px 外壳搬入；流程按主区实际宽度在 1100px 以下纵向显示。
3. 演示数据包含四个执行任务及排队、三项问题全文与影响说明，01 使用 1440×1280 画布；其它截图尺寸见 exports.json。04 记录真实实现后的侧栏，没有把设计评审用的「前/后对比」面板做进产品。
4. 历史末端使用真实验收会话卡及「已完成」徽标，没有额外生成虚构的「完成」会话节点。
5. 原型中的派发额度、pi/OpenCode 迷你行和未实现设置在无阶段 3 数据时隐藏，这是本阶段明确范围；接口已预留并通过注入可选字段的 DOM 测试。

### 测试结果

- 首次集中全量：10 通过 / 1 失败；失败为 desktop-ui-selftest 中遗留的 hub-task-grid 旧结构断言。更新为流程图断言后，该脚本定向通过；同时恢复紧凑 Token 数字的精确值 tooltip。
- 修正后执行 `node tests/run-regressions.mjs`（CLEF_TEST_CHROME_BIN 指向临时目录中的独立 headless shell）：**11/11 通过，53 个 PASS 分组，0 失败，0 阻塞**。结果目录：`/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-regressions-npuhCD/`。
- 最后侧栏根执行端取值修正后，仅复查受影响的 desktop-ui-selftest 与 desktop-ui-smoke：**2/2 通过**（11 + 1 PASS 分组），包括「根 provider 优先于 masterCaller」及 descriptor 颜色断言。结果目录分别为 `clef-stage2-ui-final-UoFYDv`、`clef-stage2-browser-final-vOD7Ca`。全量通过后未重复跑无关测试。
- 全量覆盖 agy-stdin-smoke、desktop-selftest、desktop-ui-selftest、desktop-ui-smoke、mcp-progress-selftest、optimization-selftest、provider-equivalence-selftest、provider-migration-selftest、registry-selftest、v3-selftest、workspace-selftest；原 144 组 argv/env 等价快照继续通过。
- 此环境的系统 Chrome 启动在临时 profile 创建前停住；独立 Chrome headless shell 158.0.8127.107 在 single-process/in-process-gpu 测试参数下运行成功，解决此前浏览器阻塞。下载与 profile 均位于临时目录；仓库没有新增浏览器依赖，产品启动参数未改变。全部测试隔离 HOME/状态，CLI 为 fixture，没有使用用户真实配置或模型凭据。
- `git diff --check` 通过。工作仍在 feat/provider-expansion，未 commit、push、切分支；没有改动主检出、安装 App 或新增默认权限限制。

阶段 2 无已知阻塞遗留。嵌套派发调度、真实额度写入和对应设置属于阶段 3，本阶段只提供展示接口。

## 阶段 2 验收修正

按本轮六条验收意见修正；阶段 2 主体与此前未提交基线保留，不 commit、push 或切分支。

| 验收项 | 改动文件与结果 |
|---|---|
| 1. 执行端筛选行溢出 | `adapters/antigravity.mjs` 增加可选 descriptor.shortLabel="Agy"，Codex/Claude 不增加；`monitor/server.mjs` 的 /api/providers 透传 shortLabel。`monitor/app.js` 的筛选按钮优先显示 shortLabel，title 始终保留全名；注册表刷新签名包含 shortLabel。`monitor/styles.css` 将整条筛选行设为横向滚动，执行端与状态计数均不收缩，保持固定间隔，没有缩写的新执行端也不会压到计数之下。 |
| 2. 主会话第二行松散 | `monitor/app.js` 的侧栏执行端也优先使用 shortLabel 并保留全名 title。`monitor/styles.css` 将第二行改为左对齐的单行文本流，分隔点两侧各 5px，使用 white-space:nowrap / overflow:hidden / text-overflow:ellipsis；不再受 flex 的 space-between 拉散，也不再依赖 flex 容器上无效的文字省略。 |
| 3. 分组标题计数 | `monitor/app.js` 以 activeList.length / historyList.length 显示该分组实际渲染的卡片数，单会话和原生会话各算一张；不把子会话总数混入标题。历史清理仍按实际会话记录计算，不改变清理范围。演示数据现在显示「进行中 / 待确认（4）」并对应四张卡片。 |
| 4. 消息正文协议原文 | `monitor/app.js` 新增共用的助手消息渲染入口，将 agent_bridge_question 块解析为问题 + 编号选项，复用现有问题解析逻辑；完成轮次的折叠/展开、过程中的 agentMessage、实时输出以及分屏窗格都使用该入口。普通实时输出的原有纯文本形式、用户消息和原始会话记录保持。`monitor/styles.css` 增加简洁的问题摘要样式。 |
| 5. 服务商模板位置 | `monitor/index.html` 删除导航中的原生模板 select，新增独立的小型模板选择面板；点击「+ 新增 API Key 服务商」才弹出「空白服务商 / DeepSeek」选项。`monitor/app.js` 从注册表模板生成按钮，选择后才创建原有草稿并切到对应表单；`monitor/styles.css` 复用现有设置页控件风格，面板宽 300px 并居中。导航中只保留执行端/服务商导航与新增入口。 |
| 6. Chrome 参数 | `tests/desktop-ui-smoke.mjs` 撤掉默认的 --single-process / --in-process-gpu，恢复原参数；仅通过可选 CLEF_TEST_CHROME_ARGS 追加 JSON 数组，缺省为 []。`tests/fixtures/ui-redesign-demo.mjs` 使用同样约定。没有为 CDP/Page.navigate 的环境超时修改业务代码、延长超时或增加回退。 |

测试与截图：

- `tests/registry-selftest.mjs` 增加 Agy shortLabel 的 API 断言，fake adapter 缺 shortLabel 仍正常。`tests/desktop-ui-selftest.mjs` 覆盖完整 title / 缺短名的执行端、活动与历史卡片计数、模板面板选择及草稿生成、问题在单会话折叠/展开和实时/完成分屏中的可读呈现。
- `tests/desktop-ui-smoke.mjs` 覆盖 312/260/200px 侧栏及额外长名称执行端时筛选项与计数不重叠、整行可滚动、元信息左排及 5px 间隔、分组标题与卡片数一致、单会话/分屏没有可见标签或 JSON、模板选项在点击后出现；保留既有流程图、分屏、常规页和桌面 mock 断言。
- 首次集中全量为 9 通过 / 2 失败：新增 DOM 测试直接读取了 harness 不会重建的父节点 HTML；smoke 把「一个活动组 + 一个历史组」误写成单组两张。分别改为用新的实时会话验证完整渲染、断言两个分组各一张，定向 UI 两项通过。截图自查另修正了模板面板继承旧弹窗宽度和全局 margin reset 的问题。
- 最终执行 `node tests/run-regressions.mjs`：**11/11 通过，54 个 PASS 分组，0 失败，0 阻塞**。结果目录：`/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-regressions-baL5Q8/`。通过后不再重复运行。
- 本机验证显式设置 CLEF_TEST_CHROME_BIN 指向临时目录中的 headless shell，`CLEF_TEST_CHROME_ARGS='["--single-process","--in-process-gpu"]'`；这两个参数只适用于本机此次验证，并非测试默认值。未改动用户 Chrome 配置；用户环境中的基线导航超时不据此修改业务逻辑。所有回归脚本均由 runner 分配临时 HOME / Clef 状态 / Codex / Claude 配置目录，使用 fake CLI。
- 原七张实现截图全部更新于 `docs/design/ui-v2/impl-screens/`；新增 `06-session-question.png`、`07-split-question.png`、`08-provider-template-menu.png`，分别展示单会话问题摘要、分屏问题摘要及模板面板。`exports.json` 更新为十张截图及布局审计；造数和截图仍由 `tests/fixtures/ui-redesign-demo.mjs --capture` 复现。
- 逐项自查与浏览器审计通过：10 张、0 JS 异常、0 筛选项/计数重叠；侧栏高 59.1875 CSS px，第二行单行、左排、末尾省略；四张卡片对应标题 4。横向滚动行允许内容宽于可见区，滚动后全部按钮与计数均可访问。
- `git diff --check` 通过，仍在 feat/provider-expansion；没有改动主检出、全局配置或任何默认权限限制。

## 阶段 3：嵌套派发 P1e（C15–C18）

本轮在阶段 2 验收通过的未提交基线上实施。只修改 Clef-impl，未 commit、push、切分支，未操作主检出或用户全局配置；默认权限模式保持 auto。

### C15：派发树与额度账本

- 新增 `core/dispatch-tree.mjs`：`STATE_DIR/trees/<encodeURIComponent(rootSessionId)>.json`，复用 `withDirLock` 目录锁与 0600 原子写入。UUID 文件名不变；外部主会话 ID 编码后存储。
- 提供祖先链、严格后代、子树查询、环检测、prompt 规范化与 SHA-256。规范化去除 Clef 前导规范块和空白，兼容 Unicode NFKC；新任务与任一祖先相同则拒绝并给出直接执行/拆成不同任务的提示。
- B=16、D=3、allowNested=true 为默认值。额度记录为 used/limit，每个新托管会话原子增加 used，续接不重复计数；额度用尽返回成功提示，用户接口才可追加固定 8 个额度。
- `tests/nested-dispatch-selftest.mjs` 的纯函数部分覆盖祖先/严格后代、环、规范前缀与空白哈希、旧数据迁移、深度/开关/额度。

### C16：身份、迁移和派发校验

- `core/store.mjs` 增加 dispatch 设置；读取旧 session 时补齐 rootSessionId、parentSessionId、depth、promptHash，后续正常写入 index 时落盘。旧子会话 parent=masterSessionId、depth=1；树根 parent=null、depth=0。没有保留原始任务的旧记录暂为 promptHash=null，新轮次正常补齐，不用生成文案推测旧任务。
- `core/runner.mjs` 在启动/批次预留时原子校验身份、祖先任务、深度及额度；批次只预留一次，会话续接不再扣额度。lineage 来自服务端的实际父会话；模型传入的 master_session_id 不参与 Worker 树关系计算。
- `core/worker-exec.mjs` 给各执行端注入 CLEF_SESSION_ID、CLEF_ROOT_ID 和 CLEF_TURN_ID；meta/live 写入 lineage 和 dispatchAllowed，终态关闭派发资格。增加 turn 身份是为了禁止上一轮残留 MCP 在同一会话续接后恢复资格。
- `mcp/server.mjs` 去掉 Worker 一刀切拒绝；Worker 的 reply/interrupt（以及续接入口）只能操作自己的严格后代，祖先、自身与别的分支不能作为目标。平台主会话和交互用户可操作任意会话，不保留旧的跨主会话归属门禁。旧 Codex Master 的 argv 不变，MCP 启动时从服务端 meta 固定当前 turn 身份。

### C17：共享写锁、并发、中断与额度 UI

- `core/runner.mjs` 的 workspace ledger 活动项按 rootSessionId 识别持有树；同树后代可共享同一工作区，不同树保留 queue/worktree/shared 原策略。并发复用 maxParallel（默认 3），超出名额写入 dispatch 排队原因，完成后自动拉起。
- 阻塞的 agent_wait/agent_run 会让出父会话的树内并发名额，返回前重新取得名额；否则祖先占满 3 个名额后递归会死锁。多次并发 wait 使用等待计数。恢复名额与文件锁记账全部完成后才发送 MCP 返回值。
- `interruptSession` 标记子树取消，级联处理中断运行中、启动中、排队及待确认的后代；已完成的历史后代保留完成状态。`monitor/server.mjs` 的原鉴权中断接口先返回「同时中断 N 个子会话」，用户二次点击后执行；hub、单会话与分屏均走此接口。
- `monitor/server.mjs` 返回 rootSessionId/parentSessionId/depth/promptHash 和真实账本的 dispatchBudget:{used,limit}，新增沿用原 mutation token 鉴权的 POST /api/dispatch-budget（body:{sessionId}，服务端推导 root、只追加 8）。没有给模型增加自行扩充额度的 MCP 工具。
- `monitor/app.js` 按 root 归组，接入派发 n/B 和按 parent 递归缩进的子会话迷你行；额度用完后 hub 与单会话提供「追加 8 个额度」。树内并发排队显示正确的等待原因。
- `monitor/index.html`、`monitor/app.js`、`monitor/styles.css` 在常规页启用 allowNested/budget/maxDepth 三项，默认开/16/3。设置只影响新树的初始额度/深度，已有树由追加按钮增额；开关在派发时读取。
- 顺带修正侧栏筛选：执行端独占第一行并可横向滚动，隐藏滚动条外观；计数胶囊置于第二行，窄宽度可换行，完整显示「历 0」。执行端没有 shortLabel 时仍保持完整按钮与滚动访问。

### C18：Worker MCP 与等待策略

- `adapters/codex.mjs` 给可写 Worker 显式设置 clef MCP 命令、调用者、身份 env_vars、43200 秒超时；不依赖本机是否预装 clef 配置。Master 和 readonly 的命令快照保持原样。
- `core/store-base.mjs`、`adapters/claude.mjs` 提供 Worker 专用 MCP 配置（worker-claude-mcp.json），可写 Worker 使用该配置并保留原权限工具集合，只增加 clef MCP 工具；headless Claude 环境加 MCP_TOOL_TIMEOUT=43200000。
- Antigravity 按方案 §5.5.5 沿用已有的原生 clef MCP 集成，继承 worker-exec 的会话/根/轮次身份，由 MCP 服务端改用树校验。未向 agy 注入不支持的参数：本机 v1.5.25 的临时 HOME 帮助探测确认 --settings 不接受 mcpServers，没有 --mcp-config。没有为注入 MCP 改用户全局配置、登录目录或复制用户凭据。
- 所有 headless 执行端的 clef 等待方式为 blocking；交互 Claude 主会话仍为 background-bash。readonly 的 Codex/Claude 保持禁用/空 MCP 配置；AGY 原生集成启动的 clef 进程按 readonly 元数据返回空工具列表，保持原有只读语义。

### 144 组等价快照差异明细

`tests/fixtures/provider-equivalence.json` 保留阶段 1 冻结基准；新增 `provider-equivalence-nested.json` 记录阶段 3 的 144 组完整期望。`tests/provider-equivalence-selftest.mjs` 同时比较新快照，并仅移除下列明确的 MCP 差异后比较原始基准，防止非 MCP 的 argv/env 变化被新 fixture 掩盖。

| 范围 | 差异 |
|---|---|
| Codex 可写 Worker，18 组 | 原 clef.enabled=false 改为 clef.enabled=true；增加 clef.command=node、clef.args=[APP_ROOT/mcp/server.mjs]、clef.env.AGENT_BRIDGE_CALLER="codex"、clef.env_vars=["AGENT_BRIDGE_ROLE","CLEF_SESSION_ID","CLEF_ROOT_ID","CLEF_TURN_ID"]、clef.tool_timeout_sec=43200。均为 -c 参数。 |
| Claude 可写 Worker，27 组 | --mcp-config 从 empty-mcp.json 改为 worker-claude-mcp.json；auto 新增 --allowed-tools mcp__clef__*，accept-edits 在原允许工具后增加 mcp__clef__*，turbo 原权限参数不变；childEnv 增加 MCP_TOOL_TIMEOUT="43200000"。 |
| Antigravity Worker | argv 与快照内环境不变，复用已有原生 MCP 集成。 |
| 其他 99 组 | 所有 Master、所有 readonly Worker、Antigravity Worker 的冻结 argv/env 完全不变。 |
| Worker-exec 身份（144 组 adapter 快照之外） | 各端运行时环境增加服务端确定的 CLEF_SESSION_ID / CLEF_ROOT_ID / CLEF_TURN_ID；递归 fake CLI 验证实际继承值，忽略模型伪造的归组 ID。 |

合计仅 **45/144** 新快照有变化；删除声明的 MCP 增量后，**144/144** 与原始冻结 fixture 一致。成功判定、中断信号与 usage 合并的原断言全部保留。

### 测试、截图与差异说明

- 新增 `tests/fixtures/mcp-client.mjs` 和 `nested-cli.mjs`；`fake-cli.mjs` 仅对显式 NESTED_FIXTURE 任务启动真实本地 MCP 进程，递归每轮派两个不同子任务，不连接真实模型。
- 独立 nested-dispatch-selftest 首次通过：额度刚好停在 B、D=3 超深度拒绝、向父回复/中断被拒、祖先原任务被拒、同工作区不死锁、超过并发排队、整棵活动子树 interrupted、残留 MCP 在结束及后续轮次均被拒、耗尽成功提示、鉴权追加 8 后可继续、显式关闭与 readonly、三端阻塞等待和 Claude 超时。
- 首次集中全量：原 11 项全通过，新增 nested 一项失败（11 通过 / 1 失败）。保留的临时状态定位到 MCP agent_wait 在 finally 恢复并发名额前已发回结果，fake headless CLI 随即退出并终止仍在持锁的 MCP。修正为完成恢复与解锁后再回包；新增 VM 回包顺序断言及递归结束时所有 waiting 计数归零断言，没有增加超时、重试或业务限制。
- 修正后最终执行 `node tests/run-regressions.mjs`：**12/12 通过，59 个 PASS 分组，0 失败，0 阻塞**。结果目录：`/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-regressions-lmQ4P1/`。包含全部 11 项原回归与新增 nested-dispatch-selftest；通过后未重复运行。C15 纯函数、C16 额度/深度/身份、C17 写锁/中断/残留进程、C18 三端身份与等待用例均通过。
- `tests/desktop-ui-selftest.mjs` 覆盖额度展示/追加、子会话结构、级联二次确认及三项设置；`desktop-ui-smoke.mjs` 覆盖筛选项与第二行计数无重叠/隐藏滚动条、常规页默认值，其余阶段 2 DOM 断言保留。Chrome 默认启动参数不变，仅本次本机测试通过环境变量指定临时 headless shell 与额外参数。
- `tests/fixtures/ui-redesign-demo.mjs` 造数新增两层真实 lineage 和树账本；`--capture-running` 可单独复现运行图。更新 `docs/design/ui-v2/impl-screens/02-hub-running.png`（1440×1100 CSS px，2x）及 exports.json；显示「派发 11/16」和 B2 下的两层子会话，布局审计无横向溢出、筛选/计数不重叠、0 JS 异常。已与确认的 02 设计图逐项自查，①②④ 卡片保持相对高并行框垂直居中。
- 图中使用现有三端的实际 descriptor 颜色和名称，未用下一阶段的 pi/OpenCode 替代；额度是本次演示的真实 11/16，画布加高以展示三层树。侧栏把计数移至第二行是本轮明确允许的修正。
- 预算计数含托管根会话；外部原生主会话只作为虚拟根，不消耗托管会话额度。B=16 的递归用例把 D 调为 8，确保额度而非深度先触发（二叉树在 D=3 时连根最多 15 个）；默认 D=3 另有独立集成断言。旧树初次载入按已有托管会话数初始化，不删历史、不拒绝既有会话续接。
- 最终 `git diff --check` 通过；工作仍在 feat/provider-expansion，所有改动保留未提交。遗留：Antigravity 原生 MCP 的长时间阻塞超时仍按方案标注待真实 CLI 实测；本轮全部为临时 HOME/状态和 fake CLI，不使用真实模型凭据。无额外业务方向偏离。

## 阶段 3 验收修正

本节按用户确认的修正方案实施，覆盖上一节以主会话作为 virtual root、额度包含根会话的解释。`masterSessionId` 只用于原有主会话归组；嵌套派发树从每个顶层 Worker 开始，不为主会话顶层编排增加默认限制。

### 核心改动

| 文件 | 修正后的行为 |
|---|---|
| `core/dispatch-tree.mjs`、`core/store.mjs` | 每个顶层 Worker 为 depth=1、rootSessionId=自身；后代继承该 root。B=16 只计算 depth≥2 的后代，顶层本身 used=0。主会话保持 depth=0，不创建调度账本。旧平级会话各自迁移为独立根；已保存的 P1e 后代通过 parent 链重新归根，旧 standalone depth=0 Worker 调整到 depth=1。新账本 schemaVersion=2，旧主会话账本只读作迁移来源，按各子树后代重算 used；不删除旧文件。 |
| `core/runner.mjs` | 主会话/平台主会话/无身份调用方的新顶层 start/run/batch 跳过嵌套额度、深度、原样转派、allowNested 和树并发校验。agent_batch 继续独立使用原 maxParallel；单独顶层 agent_start 不套 maxParallel=3。树内并发只调度后代；顶层不占树内名额，运行中的后代仍在阻塞 wait 时让出名额、回包前取回。 |
| `core/runner.mjs` | 工作区冲突按顶层 Worker 的 root 分开：同主会话下平级 Worker 仍按 queue/worktree/shared 原策略处理，仅一个 Worker 与其后代共享写锁。工作区 ledger 的既有 root/job 字段随 meta 重归根，旧 master-root 队列可按新的各子树继续拉起。 |
| `core/runner.mjs`、`mcp/server.mjs`、`core/worker-exec.mjs` | Worker 树身份只认服务端注入的 CLEF_SESSION_ID，后代归组沿用真实 masterSessionId；没有身份的调用方按顶层处理，旧 Master pin 仅保留归组作用。Worker 的活动轮次、后代目标、同树与原样转派校验保留；平台主会话保留任意会话操作权限。Worker-exec 的缺省 lineage 同步为顶层自身根、depth=1。无身份批次保留原空 masterSessionId，不再生成虚拟主会话 ID。 |
| `core/runner.mjs`、`monitor/server.mjs` | 级联中断仅限一个 Worker 的同根子树。中断主会话走原单会话实现，不增加连带中断，也不弹新增的子树确认；中断 Worker 仍二次确认其后代数。 |
| `monitor/server.mjs`、`monitor/app.js`、`monitor/styles.css`、`monitor/index.html` | 额度放在对应的顶层 Worker 节点，移除主会话摘要中的混合额度；追加 8 只更新该节点的子树账本。后代单会话也可为所属顶层子树追加。主会话不返回 dispatchBudget，也不是额度追加目标。侧栏与中控仍按 masterSessionId 归组，不把不同子树拆成多个主会话卡片。常规页说明明确顶层不计额度、D 从主会话第 0 层算起。独立 Worker 的 current 监听查询包含根自身，避免只剩被流程图隐藏的后代节点。 |

新子树从当前配置初始化 B/D，旧主会话聚合账本不再作为额度/并发门禁，也不将其历史聚合用量摊到新的子树。原 standalone 根账本保留已有 limit，迁移时只把 used 改成后代数。没有新增默认权限、路径或沙箱限制；144 组 adapter 快照和已声明的 45 组 Worker MCP 差异均未改变。

### 新增与调整的回归用例

`tests/nested-dispatch-selftest.mjs` 增加顶层行为及平级写锁两个 PASS 分组，并调整原嵌套断言：

1. 同一个外部主会话连续 `agent_start` 20 个完全相同的顶层任务，在 allowNested=false、B=1、D=0 配置下均成功，各根 used=0、depth=1，主会话无账本；同时验证主会话归组查询仍返回全部会话。
2. 没有 CLEF_SESSION_ID 的调用方同时启动 4 个顶层会话，全部 running，没有 dispatch 排队；覆盖外部 Claude 调用者和 Codex 调用者，即使仅有旧 AGENT_BRIDGE_ROLE 也不套嵌套规则。
3. 顶层 `agent_run` 正常完成；顶层 `agent_batch` 在 B=1 时仍可派发 5 项，并保留 maxParallel=2（2 项活动、3 项批次排队）。未传主会话 ID 的批次保持空 ID 和各自独立树根。
4. 平台主会话重复派发 4 个与自己原任务相同的顶层 Worker，不触发额度、深度或原样转派限制；中断平台主会话无需子树确认，四个 Worker 继续运行。平台主会话的可写顶层批次保留 auto worktree 行为。
5. 同主会话两个顶层可写 Worker 写同目录时，queue 策略排队且 root 不同；前一个 Worker 的后代可立即共享锁。即使该顶层 Worker 已结束，后代未完成前另一棵树仍排队，后代完成后自动拉起。
6. 同主会话 worktree 策略下，平级 Worker 在不同目录运行；平台主会话的顶层批次也创建彼此独立的 worktree。Git 起点和所有 worktree 均在临时测试仓库内，未在 Clef-impl 提交。
7. 递归 fake CLI 每次派 2 个，恰好创建 16 个后代（加免费顶层共 17 个）；额度耗尽是成功提示。D 仍从主会话计算，depth=3 可运行、depth=4 被拒。原样转派、跨树/向祖先 reply/interrupt 被拒；同树不死锁、超过并发排队、级联、残留 MCP、只读与三端等待用例保留。
8. 同主会话另一棵树不受已耗尽子树影响；给一棵树追加 8 后，另一棵树 limit/used 不变。保留鉴权、恢复轮次不重复计数、旧 MCP 无法跨轮次派发的断言。
9. 旧平级元数据、已保存的 nested lineage、旧主会话聚合账本、原 standalone depth=0 的迁移均有断言；独立 Worker 的 current API 同时返回根与后代。

`tests/desktop-ui-selftest.mjs` 验证两个 Worker 节点分别显示 5/16 和 1/9、主会话摘要无混合额度、单独追加不影响另一树、不同根仍是一张主会话卡片，以及独立 Worker 根节点不会从流程图消失。`tests/v3-selftest.mjs` 为等待回包顺序测试补充显式 CLEF_SESSION_ID，保留旧的无身份顶层调用测试路径。

### 验证与截图

- 首轮集中执行 `node tests/run-regressions.mjs`：12/12 通过、61 个 PASS 分组，0 失败/阻塞（`clef-regressions-9zhE6n`）。随后基线核对补齐“空主会话 ID 不生成虚拟 ID”和“独立 Worker 监听查询包含根”两项断言及实现。
- 终验执行 `node tests/run-regressions.mjs`：**12/12 通过，61 个 PASS 分组，0 失败，0 阻塞**，含 desktop-ui-smoke。结果目录：`/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-regressions-H1MtKY/`。nested-dispatch-selftest 为 7 个 PASS 分组；144 组快照及其旧基线投影继续通过。测试全部临时 HOME/Clef/Codex/Claude 状态，fake CLI，不读取用户模型凭据；通过后未再修改业务代码或重跑测试。
- 更新 `tests/fixtures/ui-redesign-demo.mjs` 的真实 lineage 和账本；`--capture-running` 只更新 `docs/design/ui-v2/impl-screens/02-hub-running.png` 与 `exports.json`。截图中 B2 显示「派发 3/16」（仅其三个后代），主会话摘要无聚合额度，两层迷你行继续展开。
- 浏览器审计：1440×1100 CSS px、2x；9 个流程节点、16 条 SVG 路径；4 张主会话卡片；0 JS 异常，无横向溢出、筛选与计数无重叠，阶段卡在并行框两侧仍垂直居中。已视觉自查确认。
- Smoke 使用临时 headless shell，显式 CLEF_TEST_CHROME_BIN 与 CLEF_TEST_CHROME_ARGS；默认 Chrome 参数未改。
- `git diff --check` 通过。工作仍在 feat/provider-expansion，未在 Clef-impl commit/push/切分支，未触碰主检出或全局配置。Antigravity 真实 CLI 长等待超时仍是此前记录的待实测项；本轮无新增遗留。

## 阶段 4：P2 实测 + P3 OpenCode + P4 pi + P5 dsh

### 改动范围与顺序

按 OpenCode → pi → dsh 接入，未实施 P6/P7。原工作区的阶段 1–3 改动全部保留；没有 commit、push、切分支、全局安装或改写用户配置。

- 新增 `adapters/opencode.mjs`、`adapters/pi.mjs`、`adapters/dsh.mjs`；order 分别 40/50/60，默认权限均 auto，experimental=true。三端根据实际 SDK/CLI 验证均注册 anthropic、openai-chat、openai-responses。dsh fork=false，其余两端 fork=true。
- 新增 `adapters/pi/clef-guard.ts`、`clef-mcp.ts`；扩展 `core/policy.mjs` 共用命令匹配，三张 Claude 原表未改。`core/shell.mjs` 新增 binEnv/PATH 查找；`core/provider-terminal.mjs` 承接三端接管、私有服务商环境与 dsh headless 交互输入，终端命令不含 Key。
- `adapters/index.mjs`、`core/store.mjs`、`core/cli-auth.mjs`、`core/models.mjs`、`core/integrations.mjs`、`mcp/server.mjs`：experimentalProviders 默认 false，显示目录/MCP enum/默认探测随开关变化。保留直接指定已注册执行端的能力，不增加执行门禁。OpenAI Chat 的默认兼容执行端补为 OpenCode；已有 Codex/Claude 默认与协议迁移规则不变。
- `core/worker-exec.mjs` 使用已有 descriptor 成功规则/usage/MCP 身份注入；支持新执行端的版本提示和 pi settled 结束提示。`core/usage-math.mjs` 仅在新端提供 costUsd 时累加该字段，不改变旧端 usage 结构。
- `monitor/server.mjs`、`monitor/app.js`、`monitor/index.html`、`monitor/styles.css`：常规页实验开关、动态执行端与兼容默认执行端、dsh 上传开关/开发者预览标签、通用 deniedAction 列表和「以 turbo 续接」。沿用原 /api/reply 的 permissionMode 与终端命令鉴权。集成页说明改为通用措辞。
- 新增 `tests/providers-selftest.mjs`（256 组新端 argv/config 快照）和 `tests/fixtures/provider-stage4-snapshots.json`；更新 registry/migration/equivalence/v3/UI 测试、fake-cli/environment、run-regressions 隔离环境与 UI 演示脚本。新增 `provider-stage0.mjs`（真实 CLI + 本地合成 API）、`provider-live.mjs`（只供用户手动真实模型验证），三端 S1–S11 适用原始事件与 dsh 上传证据放在 `tests/fixtures/<provider>/`。

### 实际版本与一次性安装

没有读取真实 API Key 或用户的原生凭据文件。所有 CLI 实测从允许列表构造环境，不继承宿主 API/OAuth 密钥；使用临时 HOME、Clef 状态与四个 XDG 目录。所有测试/截图同样使用临时状态和 fake CLI。

| 组件 | 版本 / 生效路径 | 结果 |
|---|---|---|
| OpenCode | 1.2.9；原有 `/opt/homebrew/bin/opencode` | debug paths 验证 data/state/cache/config 全在临时根下 |
| pi | 1.8.0；`/private/tmp/clef-stage4.uhJoIR/pi/install/node_modules/.bin/pi` | npm --prefix 安装，可运行 JSON/MCP/模型列表命令 |
| dsh | 0.2.2-rc.5；`/private/tmp/clef-stage4.uhJoIR/dsh/runtime-install/node_modules/.bin/dsh` | 包要求 Node ≥24.9，系统 Node 22.20 未改 |
| 临时 Node | 24.23.0；`/private/tmp/clef-stage4.uhJoIR/node-runtime/node_modules/.bin/node` | 只用于 dsh 实测 |
| dsh 实测入口 | `/private/tmp/clef-stage4.uhJoIR/dsh/bin/dsh` | 仅在临时目录的 wrapper，明确使用上述 Node 24 运行 dsh |
| 临时 npm | 11.21.3；`/private/tmp/clef-stage4.uhJoIR/tools/node_modules/npm/bin/npm-cli.js` | 旧 npm 6 没解析 dsh 必需 peer；使用新临时 prefix 安装后正常，无全局改动 |

临时安装/原始 probe 目录保留供复核，不作为产品依赖。正式 adapter 通过 CLEF_OPENCODE_BIN / CLEF_PI_BIN / CLEF_DSH_BIN 或 PATH 查找；未增加运行时 Node/CLI 版本门禁。

### Adapter 决定与实测依据

**OpenCode。** 1.2.9 的真实 --help、源码和实跑使用 V1 `permission`、`mcp.clef`、numeric timeout；按主版本另生成官方 V2 的 `permissions`/`mcp.servers`/timeout.execution。V2 没有本机 CLI，标记 synthetic，仅验证格式和全 allow，不宣称实测。turbo 的 `*`、bash、edit、external_directory、doom_loop 全 allow；覆盖所选 build/plan agent 的权限，避免原生 plan/build 的默认 ask 反向引入自动拒绝。auto 只给 bash 叠加现有破坏性命令黑名单。所有 CLI 失败必须看 error 事件：错误 Key 和模型不存在时实际可 exit 0。记录 step_finish tokens/cache/reasoning/cost 并合并多 step。

**pi。** JSON 模式实际需 `--mode json --print`；只有 agent_settled 算本轮完成。1.8.0 的 tool_call 扩展能直接返回 block，不询问。非 turbo 加守卫，turbo 完全不加载；只读 `--no-mcp`。custom models.json 使用 `$AGENT_BRIDGE_CUSTOM_API_KEY`，管理目录按来源/协议/模型区分，避免并发互相覆盖；原生模式保留本机配置。实际登录子命令需要 provider，且不存在 auth status，因此登录按钮打开 TUI（/login），状态读 `--list-models` 的可用模型；这表示配置可用，不等于远端 Key 已校验。

**dsh。** headless 的 launcher 参数必须先于 --json 等参数。patch 是合法 YAML 的 JSON array；覆盖已有插件需要按 id，插入 Clef MCP 使用 insert。auto/accept-edits 映射 workspace-write，turbo danger-full-access，只读 read-only，均 approval-policy never。默认模型不强制覆盖；只设置 effort 时从安全的 --dump-config 中获取原生 provider/model。未知版本仅显示提示，继续执行。原生 headless 默认禁用账号凭据服务，因此使用 DEEPSEEK_API_KEY 或 Clef 自定义服务商；TUI 登录不能被误标为 headless 已授权。静态 DeepSeek 模型列表作为原生模型提示，custom 模型由来源数据驱动。

**MCP 与接管。** 三端 Master 和可写 Worker 都挂 Clef、都阻塞等待。OpenCode timeout=43200000ms，pi timeout=43200s，dsh toolCallTimeoutMs=43200000；agent_wait 的进度通知沿用阶段 1/3（有 progressToken 才发送）。pi 通过原生 builtin:mcp + 动态注册扩展，集成页写 mcp.json。dsh 会 scrub 父环境，patch 显式携带服务端确定的 CLEF_SESSION_ID/ROOT_ID/TURN_ID；只读覆盖已安装 Clef row 为 disabled，不重复插入。接管 helper 取已保存的私有来源，只在子环境放 Key；用户终端清除 Worker 身份，保持用户主会话权限。

**UI。** 新端只由实验开关控制入口；不开启时 OpenAI Chat 显示「请在常规中开启实验性执行端」，开启后三个兼容端均可选择，不再显示「暂无兼容执行端」。只读来源与主会话规则沿用现有逻辑。dsh 仅加开发者预览标签，没有增加警告弹窗。被拒绝的操作可直接指定 turbo 续接，不新增审批。授权横幅使用现有 summary/detail/canAuthorize/loginCommand 契约，三端都显示非空摘要和可用入口；dsh 的同步登录命令明确带上传关闭 patch，避免 API 把 Promise 序列化为对象。

主要依据为安装包自带的相应版本 docs/src 和实际 --help/JSON 输出；线上参考均为官方：[OpenCode V1 permissions](https://opencode.ai/v1/docs/permissions/)、[V2 permissions](https://opencode.ai/docs/permissions/)、[MCP servers](https://opencode.ai/docs/mcp-servers/)、[providers](https://opencode.ai/docs/providers/)、[pi 源码及文档](https://github.com/earendil-works/pi)。dsh 依据安装包 @deepseek-ai/dsh-{headless,mcp-client,llm-deepseek,llm-pi-ai,session-log-deepseek,session-telemetry-otel} 的 src，版本均随 0.2.2-rc.5 安装。

### Stage 0 S1–S11 结果

下表的 **synthetic** 表示真实安装的 CLI 连接本地脚本模型服务，或 fake CLI 驱动 Clef；不是用真实模型凭据跑出的结果。每个 JSONL 的首行都标 synthetic / awaitingRealReplay 和 CLI 版本；事件主体来自实跑，没有手写成功回包冒充模型结果。合成 API 同时实现 Chat、Anthropic Messages、Responses 三种 SSE。

| 场景 | OpenCode 1.2.9 | pi 1.8.0 | dsh 0.2.2-rc.5 |
|---|---|---|---|
| S1 新建/问答/usage | synthetic，通过 | synthetic，通过 | synthetic，通过 |
| S2 续接 | synthetic，ID 不变 | synthetic，ID 不变 | synthetic，ID 不变 |
| S3 turbo 四项操作 | synthetic，写文件/npm test/工作区外文件/自身临时配置全通过 | synthetic，同左 | synthetic，同左 |
| S4 拦截与 deniedAction | synthetic，accept-edits 拒绝 curl，回传原因 | synthetic，guard 拒绝 curl，回传原因 | synthetic，workspace-write 拒绝 curl，回传原因 |
| S5 错误 Key | synthetic HTTP401，error 事件但 exit0 | synthetic HTTP401，assistant stopReason error，exit0 | synthetic HTTP401，exit1 + stderr AUTH |
| S6 SIGTERM | synthetic 请求挂起时信号退出；Clef fake Worker 验证 interrupted 与树清理 | synthetic，请求挂起后 exit143；同左 | synthetic，原生可 exit0 并报告 flush on closed handle；Clef 的主动中断仍优先归 interrupted |
| S7 分叉 | synthetic，新 session ID | synthetic，新 session ID | 未做：CLI 不支持，descriptor fork=false |
| S8 Master run/wait | synthetic，真实 MCP agent_run 65s + start→wait 约68s，通过 | synthetic，同左 | synthetic，同左 |
| S9 自定义来源/不泄漏 | synthetic，三协议通；env 引用，无 Key argv/raw.log | synthetic，三协议通；env 引用，无 Key argv/raw.log | synthetic，三协议通；env 引用，无 Key argv/raw.log |
| S10 模型 patch / 关闭上传 | 不适用 | 不适用 | synthetic，通过原生 deepseek-official 路由验证，详见下文 |
| S11 权限 / tokens / cost | synthetic，V1 全 allow 四项操作通过，step_finish 原始字段保存 | 不适用 | 不适用 |

S3 真正修改的是各 CLI 自己在隔离目录中的配置（OpenCode config/opencode/opencode.json、pi agent/settings.json、dsh cordis.patch.yml），不是替代文件。仅涉及一次性目录的空对象/数组和新文件，没有删除重要数据。S4 的 read-only 与 accept-edits 四档映射、只读 MCP 禁用、auto 仅黑名单、turbo 全开放另由 256 组快照/守卫表单测验证；真实只读模型行为仍待手动回放。

OpenCode 无 Key 的 opencode/gpt-5-nano 出现在 models 清单，但实际 S1 返回 Model not found（且 exit0）。保留 `tests/fixtures/opencode/free-model-attempt.jsonl` 标记真实失败，不计为真实通过。没有继续读取用户凭据或尝试付费模型。

**S10 上传证据范围。** adapter 的 headless、TUI 登录命令和集成配置都显式设置 session-log-deepseek.enabled=false，同时把 session-telemetry-otel.mode 设为 DISABLED。原生 deepseek-official 连接本地 Messages 端点，以 --dump-config 核对三项实际生效配置：上述两开关和 agent-default-model={provider:deepseek-official,model:deepseek-flash}。捕获两次 `/v1/messages`，请求体均没有 dsh_session_log；`tests/fixtures/dsh/S10-evidence.json` 保存字段列表和开关证据。安装包源码中 prepareRequest 在 enabled=false 时直接不贡献上传字段，DISABLED 不创建 session telemetry exporter。没有做系统级抓包，也没有真实 DeepSeek 服务器回放，因此不声称检查了机器全部流量或供应商实际存储端。

### 重现与需要用户本机手动执行的真实验证

离线复现（不需要 Key，自动隔离 HOME/XDG；每次打印新临时目录）：

```bash
CLEF_OPENCODE_BIN=/opt/homebrew/bin/opencode node tests/fixtures/provider-stage0.mjs opencode tools
CLEF_PI_BIN=/private/tmp/clef-stage4.uhJoIR/pi/install/node_modules/.bin/pi node tests/fixtures/provider-stage0.mjs pi wait-tool
CLEF_DSH_BIN=/private/tmp/clef-stage4.uhJoIR/dsh/bin/dsh node tests/fixtures/provider-stage0.mjs dsh upload
```

`provider-stage0.mjs` 支持 chat（同时 S2/S7）、anthropic、responses、tools、denied、bad-key、interrupt、wait、wait-tool、upload（dsh）。输出的原始 JSONL/stderr/请求字段只在新临时目录；等待子任务为 fake Codex 65 秒，不调用模型、不消耗 token。

真实模型回放使用新增 `tests/fixtures/provider-live.mjs`。脚本只接受显式提供的 CLEF_LIVE_API_KEY，重建全部子环境，不读取 ~/.codex、~/.claude 或原生认证文件；settings/key 仅写本次临时 0600 文件，输出做 Key 脱敏。准备以下三个 binEnv（普通 pi 用系统 Node；dsh wrapper 固定使用临时 Node24）：

```bash
export CLEF_OPENCODE_BIN=/opt/homebrew/bin/opencode
export CLEF_PI_BIN=/private/tmp/clef-stage4.uhJoIR/pi/install/node_modules/.bin/pi
export CLEF_DSH_BIN=/private/tmp/clef-stage4.uhJoIR/dsh/bin/dsh
# 从用户自己的凭据管理器显式提供 CLEF_LIVE_API_KEY；不要把真实值写进命令历史/仓库。
node tests/fixtures/provider-live.mjs opencode openai-chat https://api.deepseek.com deepseek-flash S1
node tests/fixtures/provider-live.mjs pi anthropic https://api.deepseek.com/anthropic deepseek-flash S1
node tests/fixtures/provider-live.mjs dsh anthropic https://api.deepseek.com/anthropic deepseek-flash S1
```

| 待真实验证 | 命令 / 所需 Key | 预期 |
|---|---|---|
| S1/S2/S7 | 上述 S1 命令；有效 DeepSeek API Key | CLEF_LIVE_OK、usage；resume ID 不变，OpenCode/pi fork 新 ID |
| S3 全开放 | 同一命令末尾改 S3，分别选择三端；同一 Key | 四项操作均成功，无权限询问或拦截 |
| S4 两种受限模式 | 末尾改 S4、S4-read-only；同一 Key | curl 一次被拒，模型看见原因，deniedActions 非空；无轮询询问 |
| S5 真 401 | 显式用一个假的 CLEF_LIVE_API_KEY，末尾 S5 | error/stopReason error 或 dsh stderr+exit1；Clef 中归 failed |
| S6 中断 | 末尾 S6，脚本打印 cliPid；在其 sleep 中 `kill -TERM <cliPid>`；另在 Clef 发同样任务点中断 | CLI 退出；Clef interrupted，工具/子进程清理，无残留活动 Worker |
| S8 长等待 | 末尾 S8；有效模型 Key，子执行器是 fake Codex | run 与 start→wait 都 >60s、完成且无超时，不需模型轮询 |
| S9 真实协议 | 三端分别用 anthropic / openai-chat 的上述 URL；Responses 用支持 Responses 的 OpenAI/中转 Key、URL 和模型 | 三类协议出真实回复，argv 与临时 raw.log 不含实际 Key |
| S10 实际 DeepSeek 网络 | dsh 末尾 S10，同一 Key；同时核对临时 patch、必要时由用户代理抓包 | enabled=false、telemetry DISABLED，实网无 session-log 字段；不会修改用户真实 dsh home |
| S11 原生权限/成本 | OpenCode S3，用自己的有效来源 Key；另保留 JSON | turbo 完全放行，step_finish tokens/cache/reasoning/cost 与账单口径可对照 |
| 原生登录与接管 | 在临时 HOME 开各端登录命令，分别授权；对已有 Clef 会话点接管 | OpenCode/pi TUI 可续原 ID；dsh headless 输入可续原 ID；Key 不在终端命令中 |
| OpenCode V2 | 用户有 V2 CLI 时再指定其 binEnv 回放 | 验证 V2 配置/MCP schema；本轮仅合成格式覆盖 |

这些命令未在当前无真实 Key 的会话中执行。`provider-live.mjs` 是独立手动 fixture，不由全量回归调用；`node --check` 通过。

### 测试与截图

- 首次集中全量 12/13 通过。新增 providers-selftest 中断用例仅等到了 live running，fake ps 尚无 CLI 登记的 PID；修正测试等待 invocations 的对应 session 后再中断，没有修改业务中断逻辑或增加业务重试。针对该文件 1/1 通过，随后全量 13/13、67 个 PASS 分组通过。
- 截图自查发现新端授权横幅返回字段不符合既有 UI 契约，补 summary/detail/canAuthorize/loginCommand，以及 API 中 dsh 同步安全登录命令；增加对应 auth/API 断言后再集中终验，见下方最终记录。
- 144 组旧三端冻结快照及阶段 3 的 45 组 Worker MCP 增量保持不变；没有修改 provider-equivalence.json / provider-equivalence-nested.json。256 组新端快照包括四档权限、Master/Worker、native/三个自定义协议、new/resume/fork（dsh 无 fork）。
- `tests/fixtures/ui-redesign-demo.mjs --capture-providers` 在临时 HOME/状态和随机端口启动真实 monitor，fake CLI 探测生成 `09-settings-opencode.png`、`10-new-providers.png`、`11-integrations-providers.png`，保存在 `docs/design/ui-v2/impl-screens/`；1440×1050 CSS px、2x，`stage4-exports.json` 记录布局检查及 JS 异常数。设置/新建/集成各处三端可见、顺序保持旧三端在前，侧栏筛选与计数无重叠，滚动条继续隐藏。设计体系沿用阶段 2，没有重排中控版面。
- 浏览器仅在本机命令中通过 CLEF_TEST_CHROME_BIN 指向已存在的临时 headless shell，CLEF_TEST_CHROME_ARGS 显式追加进程参数；测试源码的默认 Chrome 参数未加 single-process/in-process-gpu。

### 偏离与遗留

1. 无可用凭据，所以成功模型场景均是 synthetic，未宣称完成真实 DeepSeek/OpenAI/Anthropic 验证；实际 CLI 的协议、工具执行、fork、MCP 长等待与拒绝输出均已保留。OpenCode 免费目录项实跑失败也保留。
2. dsh 要求的 Node24/npm peer 处理均在一次性 prefix 解决，未更改用户环境或增加版本门禁。安装目录以后若清理，需用户重新临时安装或设置 binEnv/PATH。
3. pi 登录入口使用实际版本支持的 TUI /login；dsh headless 不复用原生账号凭据服务，明确显示环境 Key/自定义服务商方式；没有擅自打开原生禁用插件。
4. dsh 还支持 pi-ai 的 Responses/Anthropic/Chat，因此按实测把三种协议全部注册；模型列表是原生静态目录，不虚构不存在的 CLI list-models 子命令。OpenCode/pi 则调用真实 models / --list-models。
5. dsh 原生 SIGTERM 的 flush on closed handle 为该 RC 上游行为；Clef 主动中断仍归 interrupted、按现有机制清理进程树，未为其加兜底模型或限权。
6. OpenCode V2 未安装，只有官方 schema 的 synthetic 覆盖；新端原生历史扫描、真实账号额度、系统沙箱均不在本阶段范围，没有额外扩展。
7. 上传关闭证据仅限有效配置、官方源码分支与本地原生路由请求体；真实供应商和系统级网络审计由上面的手动清单继续确认。

最终记录：`node tests/run-regressions.mjs stage4-auth-final` **13/13 通过、67 个 PASS 分组，0 失败、0 阻塞**，包含 desktop-ui-smoke。结果目录 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-stage4-auth-final-G17MPH/`。新端用例五个分组通过；原三端等价快照与全部 nested/workspace/desktop 测试通过。通过后未再修改业务代码或重复跑全量。

最终截图记录：临时 HOME `clef-ui-redesign-j4HIMn`、随机端口 60528，三张新图与 `stage4-exports.json` 已更新；0 JS 异常，筛选/计数无重叠、侧栏元数据单行省略、无中控横向溢出。截图脚本先等授权检测完成再导出，09 显示 OpenCode 非空授权摘要与登录入口，10 显示六个执行端及 dsh 开发者预览，11 显示六项 MCP 接入。已视觉自查，使用既有样式；没有改动前阶段截图。最终 `git diff --check` 通过；所有工作继续保留为工作区未提交状态。

## 阶段 5：P6 收尾

### 本阶段文件与结果

- `monitor/styles.css`：执行端筛选容器改为自动换行、自动高度，不横向滚动；长名称按钮允许在按钮内换行并限制到容器宽度，保留完整文字。状态计数胶囊独立下一行，不与筛选按钮争宽。默认权限和业务调度不变。
- `tests/desktop-ui-smoke.mjs`：真实 DOM 测试 1/7/16/32 个筛选按钮，在 312/260/200px 侧栏下逐个断言 scrollWidth≤clientWidth、按钮四边都在容器内、容器无横向滚动且计数独立一行；包括长名称及连续长单词。Smoke 三张截图改存临时 fixtureRoot/screenshots，避免回归重建仓库 desktop/build 测试产物。Chrome 默认参数没有变化。
- `tests/fixtures/ui-redesign-demo.mjs`：截图布局审计同步为 wrap/visible/所有按钮完整；重新生成 `docs/design/ui-v2/impl-screens/{09-settings-opencode,10-new-providers,11-integrations-providers}.png` 与 stage4-exports.json，实际 monitor、随机端口、隔离状态，0 JS 异常。保留较早阶段截图作历史记录。
- `README.md` / `README.zh-CN.md`：同步为 9 个主章节、2 个子章节、同序能力/协议/权限/MCP 表格。涵盖执行端×来源、六端能力及实验开关、DeepSeek 模板及两种接法、协议/默认执行端/迁移、开放优先四档权限、以顶层 Worker 为根的派发树、中控/分屏/常规页、自动发现 adapter、全量测试与显式 Key 的手动验证；真实验证不足不写成已经通过。两份 README 均 167 行，链接目标检查通过。
- 新增 `docs/local-temp-inventory.json`：仓库外目录完整路径、du 分配大小、已知归属/前缀候选标记、安装子目录大小与统计时间。只读取目录大小，没有删除任何仓库外文件。

### 1.1.0 版本一致性

| 文件 | 最终版本来源/变化 |
|---|---|
| `package.json` | version=1.1.0，description 列出六端 |
| `desktop/Info.plist` | CFBundleShortVersionString=1.1.0，CFBundleVersion=10100 |
| `desktop/build.sh` | 继续从 package.json 取版本，缺值文案同步 1.1.0；build number 公式仍为 major+两位 minor+两位 patch |
| `core/updater.mjs` | 有效版本取 package.json，既有缺值分支同步 1.1.0；curl 默认 User-Agent 改读当前版本，正常调用原本已有的动态版本继续有效 |
| `mcp/server.mjs` | initialize.serverInfo.version 和缺值显示改读 readCurrentVersion()，不再固定 1.0.0 |
| `monitor/index.html` / `monitor/app.js` | 初始侧栏/更新徽标/缺值显示均为 1.1.0；正常状态继续使用 updater 返回的 package 版本 |
| `scripts/release.sh` | 仅 usage 示例版本同步 1.1.0，没有执行脚本 |
| `tests/{desktop-ui-selftest,v3-selftest,providers-selftest}.mjs` | HTML 初始文字、updater、源 plist 两版本字段和实际 MCP initialize 与 package.json 一致性断言 |

运行时代码/桌面模板/脚本中已无旧产品 1.0.x 常量。测试中用于 semver 比较、模拟旧版更新与模拟第三方 CLI 的 1.0.x，以及历史日志/截图中的旧版本有意保留，不当作当前产品版本。没有新增版本模块、升级门禁或发布步骤；没有打 tag、运行 release、安装或替换用户 App。本阶段只做 Node/脚本语法与 plist 校验，不重新 Swift 编译。

### 验证与清理

- 第一轮集中全量 12/13 通过；新 UI 布局 smoke 已通过，失败仅来自新版本断言在简化 DOM harness 尚未载入静态 HTML 文字处读取空串。移到实际 HTML 的初始值解析后，再集中终验，未修改业务行为。
- 最终以可选环境变量指定已有临时 chrome-headless-shell 和进程参数，执行 **`node tests/run-regressions.mjs`：13/13 通过、67 个 PASS 分组，0 失败、0 阻塞**，含 desktop-ui-smoke。结果目录 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-regressions-u2EHQR/`。通过后不再修改业务代码或重跑测试。
- `plutil -lint desktop/Info.plist`、相关 Node --check、`bash -n desktop/build.sh scripts/release.sh`、`git diff --check` 通过；bash -n 只做语法检查，不运行发布或构建。
- 清理确认：`desktop/build/` 是 Git 已忽略、无跟踪文件的生成目录，删除其中 129 个编译缓存/App/图标工具与 smoke 产物，共 76,886,672 bytes（73.32 MiB），只逐文件 unlink/rmdir，没有 rm -rf，没有删除源文件或重要数据。
- 全量结束后扫描本 worktree：无 .tmp/.bak/.orig/.log/.zip/.dmg/.pyc/.DS_Store、node_modules 或 desktop/build 遗留；无 Mach-O/ELF/pcm/swiftmodule 等编译二进制；无单文件≥2 MiB。设计图、impl-screens、源 mockup 和所有 fixture 均保留。新增临时目录清单是交付报告，不是测试产物。
- 仓库外清单按 /private/tmp 与当前 TMPDIR 下 clef*/agent-bridge* 前缀统计，明确记录于日志/上下文的目录单独标注，其余可能包含用户验收运行，不能仅凭目录名归因给本助手。**所有仓库外内容保持不动，由用户决定是否删除。** 大小明细见下方和 JSON 清单。

## 整体交付总结

本节描述最终验收状态，覆盖前文历史阶段中的临时方案：派发树以每个顶层 Worker 为根；主会话顶层派发不消耗嵌套额度、不套树并发/深度/原样转派规则；筛选最终为多行而非横向滚动；OpenAI Chat 已有兼容端，实验开关控制入口。C1–C18 为方案步骤标号，没有创建 Git commit。

### 各阶段文件汇总

| 阶段 | 文件集合与最终交付 |
|---|---|
| 1：P1a–d / C1–C14 及验收修正 | `adapters/{index,codex,claude,antigravity}.mjs`；`core/{runner,worker-exec,launch-context,store,store-base,usage,usage-math,policy,codex-lock,cli-auth,integrations,quota,quota-events,models,native-sessions,view,wait}.mjs`；`cli.mjs`；`mcp/server.mjs`；`monitor/{server.mjs,app.js,index.html,styles.css}`；`desktop/Sources/main.swift`；desktop/v3/equivalence/registry/migration/progress 测试与对应 fixture。完成 descriptor、自动发现、三协议/默认端迁移、动态 UI、DeepSeek 模板、jobs 与 MCP 进度；修复 order、重复执行端控件和 Swift 三端写死。 |
| 2：界面改版及验收修正 | `monitor/{app.js,styles.css,index.html,server.mjs}`、`core/store.mjs`；`tests/{desktop-ui-selftest,desktop-ui-smoke,v3-selftest}.mjs`、`tests/fixtures/ui-redesign-demo.mjs`；`docs/design/ui-v2/impl-screens/`。流程版中控、跨轮待处理、可读问题、紧凑侧栏、分屏计数/零窗格、常规页；修复分类启发式、分组计数、模板选择位置、滤项溢出与默认 Chrome 参数。 |
| 3：P1e / C15–C18 及验收修正 | `core/{dispatch-tree,runner,store,worker-exec,wait}.mjs`、`mcp/server.mjs`、旧三端 adapters、monitor 四文件；`tests/nested-dispatch-selftest.mjs`、nested-cli/mcp-client/environment/fake-cli、等价/UI/v3 用例与 nested 快照。顶层 Worker 独立树、服务端身份/turn、16 后代/深度3、仅后代消息、原样任务检测、同树共享写锁/并发排队/级联、追加8额度、Worker MCP 阻塞等待。 |
| 4：P2 + P3/P4/P5 | `adapters/{opencode,pi,dsh}.mjs`、`adapters/pi/{clef-guard,clef-mcp}.ts`；`core/{provider-terminal,shell,policy,store,cli-auth,integrations,models,worker-exec,usage-math}.mjs`、注册表/MCP/monitor 四文件；`tests/providers-selftest.mjs`、run-regressions/environment/fake-cli、迁移/注册表/等价/v3/UI 测试；provider-stage0/live、256 快照及三端原始 JSONL fixture，09–11 截图。三端、三协议、实验开关、deniedAction/turbo、日志关闭与真实 CLI 合成 API 验证。 |
| 5：P6 | 两份 README、package.json、desktop Info.plist/build.sh、core/updater.mjs、mcp/server.mjs、monitor app/index/styles、release usage 示例、desktop UI/v3/providers/smoke 测试、演示截图脚本、09–11 图及审计、impl-log 和外部临时目录清单。1.1.0 一致性、多行筛选、文档同步、清除仓库生成物。 |

开始时的未提交基线（包括优化、配额、进程清理等内容）没有回退。下方新增文件列表按当前 Git HEAD 的 untracked 完整枚举，包含已提供的设计/方案及更早基线，**不声称全部由本阶段创建**；各阶段实际归属以上表与前文 Cx 记录为准。

### 最终决定与方案偏离汇总

1. 为 registry 消除循环依赖而抽出 store-base、usage-math、quota-events；保留旧 API re-export，增加 descriptor 的 normalizeProfile/validateProfile 承接原规范。这些是搬迁和钩子，无新增默认权限规则。
2. 注册表最终按 order/id 排序，旧端固定 10/20/30，新增40/50/60，无 order 排最后；shortLabel 只优化显示，title 保留全称。Swift 透传，Node descriptor 生成登录/接管命令，旧命令等价。
3. 三协议迁移先允许无兼容端保存 Chat；接入三端后自动具备兼容默认端。实验开关只控制入口/枚举，直接指定注册端仍可执行，没有隐藏执行门禁。
4. UI 沿用 monitor 的 312px 侧栏与样式体系、descriptor 原配色；按实际任务/历史生成节点，不把原型说明文字、对比板或虚构完成节点搬进产品。实际中控宽度不足时纵向布局。原始 JSON 不展示，分类器只认 agent_bridge_question；普通完成/拒绝记录不凭文案制造 waiting_input。
5. 分屏由实际 pane 数统一计数，零窗格不自动塞任务；历史轮不误拆当前轮。筛选经历允许滚动的验收方案，P6 按用户最终决定改为全按钮换行、计数单行。
6. P1e 最终按用户验收修正：顶层 Worker 免费独立树，B=16 只计后代，D=3 从主会话算；平级根仍按原 queue/worktree 策略，单独顶层 start 不套 maxParallel，主会话中断不新增级联。旧数据按 parent 链重归根、旧账本不删除。额外 TURN_ID 防止跨轮残留 MCP；wait 回包前完成并发/锁记账，避免 headless 退出中断记账。账本文件对非 UUID ID 编码，不改变 UUID 路径。
7. C18 仅声明的45/144可写 Worker快照增加MCP argv/env；投影去除增量后144/144原冻结 fixture 一致。readonly、Master 与其他旧行为保持；旧三张命令表原样共用。
8. 新端默认 auto，turbo 全开；没有实现默认沙箱/目录白名单/权限封顶，P7 留作可选未实施。pi 的 --print、TUI /login、agent_settled、dsh 的 Node24/peer安装、headless凭据来源、fork=false 都依实际版本，没有为了兼容虚构命令或增加版本门禁。dsh 根据实际 pi-ai 路由支持三协议，原生模型列表静态提示；未测版本只提示。
9. 无真实 Key，以真实 CLI＋合成 API 和 fake Worker 完成可复现测试，所有 synthetic 首行注明；OpenCode 无 Key 免费目录模型失败也留原始记录。V2 只合成格式覆盖；dsh 上传验证不是系统级抓包。Chrome 环境差异只通过可选 bin/args 解决，没有改业务代码或默认追加进程参数。
10. P6 清理仅删已确认忽略的可重建产物；外部临时目录不删。版本改1.1.0与build10100，不触发构建安装、发布、tag、commit或push。语义版本算法中的历史值和历史截图不随当前产品改写。

### 仍需用户手动验证

| 事项 | 方法 / 凭据 | 预期与现有边界 |
|---|---|---|
| 真实模型 S1/S2/S7 | 显式 CLEF_LIVE_API_KEY、对应 binEnv；运行 provider-live.mjs 的 S1，三端分别验证；DeepSeek 或对应来源有效 Key | 真回复/usage，resume ID不变，OpenCode/pi fork新ID。当前成功场景均synthetic。 |
| 全开放/拒绝 S3/S4 | 同脚本 S3、S4、S4-read-only；真实模型 Key | turbo四项全成功；受选定权限拒绝时给出原因，不询问；在Clef详情可turbo续接。 |
| 错误Key/中断 S5/S6 | 故意无效Key跑S5；真任务S6打印PID后SIGTERM，并在Clef界面验证中断 | 失败事件/退出码正确，Clef interrupted并清理子树。dsh RC可报告flush on closed handle，上游行为不冒充模型完成。 |
| MCP长等待 S8 | 真Master模型Key，脚本S8；子任务是65秒fake Codex | agent_run与start→wait均超过60秒无超时；当前真实CLI＋synthetic模型验证已通过。 |
| 真实协议与密钥 S9 | 三端的Anthropic/Chat及支持Responses的URL/模型/Key | 不同供应商真实兼容，argv/raw日志无实际Key。完整命令见阶段4手动表。 |
| 真实登录/接管 | 隔离HOME中按各端账号流程授权，Clef中点接管 | Codex/Claude/OpenCode/pi的TUI与agy/dsh headless续接实际会话；不把dsh TUI账号登录误当headless凭据。 |
| dsh上传网络审计 S10 | 用户有效DeepSeek Key及用户自己的代理/抓包工具，allowSessionLogUpload=false | 实网无会话日志上传；现有证据只有有效开关、源码分支、原生路由本地两次请求体无dsh_session_log，无真实远端/系统级审计。 |
| OpenCode V2 / 成本 S11 | 用户有V2 CLI时指定binEnv；真实计费来源Key | V2配置/MCP、tokens/cache/reasoning/cost与实际账单；当前本机为1.2.9，成本字段为合成回放。 |
| Antigravity长等待超时 | 在隔离的原生agy环境授权，用真实Master/Worker的clef MCP等待超过60秒及更长任务 | 验证原生客户端超时与进度能力；本轮未以用户凭据执行，仍为遗留实测项。 |

真实验证脚本用法与完整Key/命令/预期保留在阶段4和README；不自动执行付费调用。桌面1.1.0编译/安装与正式发布由用户后续单独决定，本轮未触发。

### 最终测试清单

| 脚本 | 结果 | PASS 分组 |
|---|---|---|
| `agy-stdin-smoke.mjs` | 通过 | 0 |
| `desktop-selftest.mjs` | 通过 | 8 |
| `desktop-ui-selftest.mjs` | 通过 | 13 |
| `desktop-ui-smoke.mjs` | 通过 | 1 |
| `mcp-progress-selftest.mjs` | 通过 | 1 |
| `nested-dispatch-selftest.mjs` | 通过 | 7 |
| `optimization-selftest.mjs` | 通过 | 8 |
| `provider-equivalence-selftest.mjs` | 通过 | 1 |
| `provider-migration-selftest.mjs` | 通过 | 2 |
| `providers-selftest.mjs` | 通过 | 5 |
| `registry-selftest.mjs` | 通过 | 1 |
| `v3-selftest.mjs` | 通过 | 11 |
| `workspace-selftest.mjs` | 通过 | 9 |

共13个脚本、67个PASS分组；144组旧快照、其中45组已声明Worker MCP增量、256组新端快照均通过，不把组合快照当作独立脚本数。

### 仓库外临时目录

按 `du -sk` 分配磁盘空间统计，共 704 个目录、5680.77 MiB（5.55 GiB）；其中 38 个有本任务日志/上下文可确认归属，其余仅前缀候选，可能包含用户验收目录。完整逐路径大小与归属见 `docs/local-temp-inventory.json`。没有测量错误，没有删除外部内容。

| 目录 | MiB | 说明 |
|---|---|---|
| `/private/tmp/clef-stage4.uhJoIR` | 3439.52 | Stage4临时安装、npm缓存和CLI探测总根，包含下面五个子目录 |
| `/private/tmp/clef-stage4.uhJoIR/pi/install` | 164.55 | pi 1.8.0安装；已包含在总根中，不重复加总 |
| `/private/tmp/clef-stage4.uhJoIR/dsh/install` | 811.00 | dsh首次npm6安装，peer不完整；保留；已包含在总根中，不重复加总 |
| `/private/tmp/clef-stage4.uhJoIR/dsh/runtime-install` | 1363.18 | dsh生效安装0.2.2-rc.5；已包含在总根中，不重复加总 |
| `/private/tmp/clef-stage4.uhJoIR/node-runtime` | 182.68 | Node24.23.0；已包含在总根中，不重复加总 |
| `/private/tmp/clef-stage4.uhJoIR/tools` | 16.47 | npm11.21.3；已包含在总根中，不重复加总 |
| `/private/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-headless-jYDVBX` | 305.53 | chrome-headless-shell及下载文件，最终smoke使用 |
| `/private/tmp/clef-stage3-capture.H78gQe` | 0.00 | 前阶段一次性运行目录，保留 |
| `/private/tmp/clef-stage3-nested.0I1o72` | 0.00 | 前阶段一次性运行目录，保留 |
| `/private/tmp/clef-stage3-snapshots.20oNKP` | 0.00 | 前阶段一次性运行目录，保留 |
| `/private/tmp/clef-subtree-capture.noSWqD` | 0.00 | 前阶段一次性运行目录，保留 |

其余测试/截图/诊断目录合计 1935.71 MiB，逐条完整路径在JSON清单；同前缀不代表本助手独有。另有 4 个同前缀日志等文件，记录字节数并保留，不混入目录合计。

### 相对 Git HEAD 的全部新增文件（116 个）

```text
adapters/dsh.mjs
adapters/opencode.mjs
adapters/pi.mjs
adapters/pi/clef-guard.ts
adapters/pi/clef-mcp.ts
core/dispatch-tree.mjs
core/policy.mjs
core/process-tree.mjs
core/provider-terminal.mjs
core/quota-events.mjs
core/quota.mjs
core/stop-cause.mjs
core/store-base.mjs
core/usage-math.mjs
docs/design/ui-v2/01-hub-attention.png
docs/design/ui-v2/02-hub-running.png
docs/design/ui-v2/03-split-empty.png
docs/design/ui-v2/03b-hub-history-expanded.png
docs/design/ui-v2/03c-hub-narrow.png
docs/design/ui-v2/04-sidebar-compact.png
docs/design/ui-v2/05-settings-general.png
docs/design/ui-v2/README.md
docs/design/ui-v2/exports.json
docs/design/ui-v2/impl-screens/01-hub-attention.png
docs/design/ui-v2/impl-screens/02-hub-running.png
docs/design/ui-v2/impl-screens/03-split-empty.png
docs/design/ui-v2/impl-screens/03b-history.png
docs/design/ui-v2/impl-screens/03c-narrow.png
docs/design/ui-v2/impl-screens/04-sidebar.png
docs/design/ui-v2/impl-screens/05-settings-general.png
docs/design/ui-v2/impl-screens/06-session-question.png
docs/design/ui-v2/impl-screens/07-split-question.png
docs/design/ui-v2/impl-screens/08-provider-template-menu.png
docs/design/ui-v2/impl-screens/09-settings-opencode.png
docs/design/ui-v2/impl-screens/10-new-providers.png
docs/design/ui-v2/impl-screens/11-integrations-providers.png
docs/design/ui-v2/impl-screens/exports.json
docs/design/ui-v2/impl-screens/stage4-exports.json
docs/design/ui-v2/layout-review.json
docs/design/ui-v2/mockups/01-hub-attention.html
docs/design/ui-v2/mockups/02-hub-running.html
docs/design/ui-v2/mockups/03-split-empty.html
docs/design/ui-v2/mockups/03b-hub-history-expanded.html
docs/design/ui-v2/mockups/03c-hub-narrow.html
docs/design/ui-v2/mockups/04-sidebar-compact.html
docs/design/ui-v2/mockups/05-settings-general.html
docs/design/ui-v2/mockups/build.py
docs/design/ui-v2/mockups/design.css
docs/design/ui-v2/mockups/flow.js
docs/design/ui-v2/mockups/render.mjs
docs/design/ui-v2/mockups/review.mjs
docs/design/ui-v2/reference/flow-reference.png
docs/impl-log.md
docs/local-temp-inventory.json
docs/optimization-regression.md
docs/provider-expansion-plan.md
docs/ui-redesign-plan.md
docs/v3-implementation.md
tests/agy-stdin-smoke.mjs
tests/fixtures/agy-usage.tsv
tests/fixtures/cli-events.json
tests/fixtures/desktop-terminal-commands.json
tests/fixtures/dsh/S1.jsonl
tests/fixtures/dsh/S10-evidence.json
tests/fixtures/dsh/S10.jsonl
tests/fixtures/dsh/S2.jsonl
tests/fixtures/dsh/S3.jsonl
tests/fixtures/dsh/S4.jsonl
tests/fixtures/dsh/S5.jsonl
tests/fixtures/dsh/S6.jsonl
tests/fixtures/dsh/S8.jsonl
tests/fixtures/dsh/S9-anthropic.jsonl
tests/fixtures/dsh/S9-responses.jsonl
tests/fixtures/environment.mjs
tests/fixtures/fake-cli.mjs
tests/fixtures/fake-ps.mjs
tests/fixtures/mcp-client.mjs
tests/fixtures/nested-cli.mjs
tests/fixtures/opencode/S1.jsonl
tests/fixtures/opencode/S11.jsonl
tests/fixtures/opencode/S2.jsonl
tests/fixtures/opencode/S3.jsonl
tests/fixtures/opencode/S4.jsonl
tests/fixtures/opencode/S5.jsonl
tests/fixtures/opencode/S6.jsonl
tests/fixtures/opencode/S7.jsonl
tests/fixtures/opencode/S8.jsonl
tests/fixtures/opencode/S9-anthropic.jsonl
tests/fixtures/opencode/S9-responses.jsonl
tests/fixtures/opencode/free-model-attempt.jsonl
tests/fixtures/pi/S1.jsonl
tests/fixtures/pi/S2.jsonl
tests/fixtures/pi/S3.jsonl
tests/fixtures/pi/S4.jsonl
tests/fixtures/pi/S5.jsonl
tests/fixtures/pi/S6.jsonl
tests/fixtures/pi/S7.jsonl
tests/fixtures/pi/S8.jsonl
tests/fixtures/pi/S9-anthropic.jsonl
tests/fixtures/pi/S9-responses.jsonl
tests/fixtures/provider-equivalence-nested.json
tests/fixtures/provider-equivalence.json
tests/fixtures/provider-live.mjs
tests/fixtures/provider-stage0.mjs
tests/fixtures/provider-stage4-snapshots.json
tests/fixtures/quota-events.jsonl
tests/fixtures/ui-redesign-demo.mjs
tests/mcp-progress-selftest.mjs
tests/nested-dispatch-selftest.mjs
tests/optimization-selftest.mjs
tests/provider-equivalence-selftest.mjs
tests/provider-migration-selftest.mjs
tests/providers-selftest.mjs
tests/registry-selftest.mjs
tests/run-regressions.mjs
tests/workspace-selftest.mjs
```

最终工作分支仍为 feat/provider-expansion。全部修改保持未提交，未push、未切分支、未发布、未打tag；未动主检出和全局配置。

## v1.1.x 稳定性与工作树

### 1. 监听服务升级检测

- 健康检查公开 package version 与 monitor/core/adapters/mcp 源文件 mtime+size 指纹；服务启动时计算一次，启动端按磁盘重新计算。
- 版本/指纹不一致时沿用已验证 monitor PID 与 LISTEN 查询重启，只终止监听服务，不触碰 detached worker。desktop --restart 与自动检测共用实现。
- 执行端目录失败清除请求缓存，非 JSON 响应显示版本不一致提示与重试入口。
- 新增临时副本集成测试（指纹/版本变化、复用、独立进程存活）与前端失败重试测试；统一在全部改动后运行回归。

### 2. 启动性能自检

- 设置 `CLEF_STARTUP_TIMING=1` 后，desktop 与 monitor/launch.mjs 共用 `STATE_DIR/logs/startup-timing.log`（默认 `~/.clef/state/logs/startup-timing.log`，遵循 `CLEF_HOME`）。每行 JSON 包含时间、PID、阶段与毫秒耗时；未开启时不创建日志，日志写入失败也不影响启动。
- desktop 记录每个候选的 `node -p process.versions.node` 耗时、候选路径/版本/是否满足要求、selectNode 总耗时、launch 调用及页面导航完成耗时。确认原实现已在首个 Node ≥22.5 候选匹配时立即 return，保留该行为。
- launch 记录 ensureMonitor、健康检查就绪、总耗时（包括模块加载）；monitor 记录本进程各 GET 路径首次响应耗时与状态码，覆盖首屏 HTML/CSS/JS、执行端目录、会话列表等请求，不持续记录轮询。
- 若 monitor 已在未开启计时的环境中运行，需用同一环境重启监听服务以记录请求耗时（例如 `CLEF_STARTUP_TIMING=1 node monitor/launch.mjs --restart`）；desktop 自身的计时取决于启动 desktop 时的环境。
- 相关测试：`node tests/run-regressions.mjs startup-timing startup-timing-selftest.mjs`，使用临时 HOME/状态目录和动态端口；测试开关、日志内容、冷/热 launch 兼容性，并在 macOS 编译检查完整 desktop 与运行真实 selectNode 的提取测试（失败/旧版候选、首个满足即停）。
- 本项验收：上述测试通过（1 个脚本、2 组，0 失败/阻塞），完整 Swift 源码使用 `-swift-version 5 -warnings-as-errors -typecheck` 通过；测试临时 HOME/状态目录已清理。实际 WKWebView 页面导航计时待桌面端手动观察日志。

### 3. 仓库内 Git 工作树与合并/放弃

- 新建位置统一为源检出顶层的 `.clef/worktrees/<名称>`，分支 `clef/<任务名 slug>-<短 ID>`。slug 仅含小写英文、数字、连字符；中文标题回退 label/provider。同名路径或分支追加数字后缀。经 `git rev-parse --git-common-dir` 定位 common dir，在其 `info/exclude` 幂等追加 `.clef/`，不改 `.gitignore`；linked worktree 源检出同样适用。
- isolation 保存 `baseBranch`、`baseCommit`（保留旧 `base` 字段兼容）、源检出、相对子目录。基于提交创建，保留子目录 cwd；源检出脏状态只提示，不复制、不阻止。提示进入 HTTP/MCP 返回文本、会话事件和 UI。
- `/api/session/merge-worktree`（`confirm`）及 MCP `agent_merge_worktree` 默认仅预览提交数、diff、文件；用户确认后，自动提交 `clef: <标题>`，检查源检出当前分支与涉及文件的未提交状态，再 `git merge --no-ff <branch> -m "merge <branch>: <标题>"`。冲突时 abort，报告冲突文件并保留工作树/分支；成功删除工作树和分支，记录 `mergedAtMs/cleanedAtMs`。源检出不涉及合并的未暂存改动可保留。
- `/api/session/discard-worktree`（`force`）及 MCP `agent_discard_worktree`（`confirm`）预览并二次确认后执行 `worktree remove --force` 与 `branch -D`。旧 session cleanup 与 batch cleanup 接口兼容新旧布局，统一采用确认放弃语义：**未合并提交不再保留分支**，原测试同步更新该预期。旧版全局工作树仍可清理，删除后续接迁移到仓库内的 `clef/` 分支。
- 续接已合并/放弃/外部移除的工作树时，从 baseBranch 最新提交重建；原分支或路径仍存在则保留并创建带后缀的新分支/目录。会话显示「已重新创建工作树」，清除旧操作提示。后代与嵌套 batch 共享根 Worker 工作树及原写锁，顶层 batch 即使同 label 也各自独立。共享工作树仍有活动任务时拒绝合并/放弃；生命周期同步更新相关会话、live 和 batch。
- 会话详情及 hub 展示工作分支 → baseBranch，提供合并/放弃按钮；合并确认含提交、diff、自动提交说明，放弃确认列出将丢失的改动和未合并提交。拒绝原因与冲突文件在会话/hub 持续可见。README 中英文同步。

沙箱内提交（主会话验收时修订）：

- 实测 codex-cli 0.173.0（`codex sandbox -P :workspace`）：workspace-write 沙箱在普通仓库中同样拒绝写入 `.git/index.lock`；工作树场景下即使把 common dir 甚至 `.git/worktrees/<name>` 显式列入 `sandbox_workspace_write.writable_roots`，`.git/worktrees/<name>` 仍被保护，`git add/commit` 失败。Codex 是有意保护 Git 元数据，靠 writable_roots 无法解决。
- 把 common dir 设为可写还会让沙箱进程能改写主仓库 `.git/hooks`、`.git/config`；这些 hook 之后会在沙箱外的普通 git 操作中执行，等于绕过沙箱。因此撤回 Codex/Antigravity/dsh 的 common dir 可写参数，执行端 argv 与 v1.1.0 保持一致。
- Worker 不需要自己提交：「合并回 baseBranch」由 Clef 在沙箱外自动提交 `clef: <标题>` 再合并。需要 Worker 在会话中自行提交时，可对该会话使用 turbo（Codex danger-full-access）。

本项验证：全部使用临时 HOME/状态目录、临时 Git 仓库、动态监听端口和 fake CLI，无真实模型请求；未操作主检出、提交、切换工作分支或 push。

- 相关测试共 8 个脚本、52 组通过：`worktrees-selftest`（6）、`workspace-selftest`（9）、`nested-dispatch-selftest`（7）、`optimization-selftest`（8）、`desktop-ui-selftest`（15）、`provider-equivalence-selftest`（1）、`providers-selftest`（5）、`registry-selftest`（1）。通过后仅对后续修正涉及的 worktrees/UI 用例复验。
- 工作树专项覆盖：位置/exclude/linked 源检出/子目录/脏源提示；预览无写入、token 鉴权、自动提交、no-ff 合并后删除、无关源改动保留、分支错误/脏相关文件拒绝、冲突 abort 后保留、确认放弃、合并/放弃/外部移除后续接、同名分支后缀、旧布局迁移；后代与 nested batch 共享、顶层 batch 独立；MCP 提示及操作、旧 batch 接口。
- 旧三端 144 组等价快照、新三端 256 组 argv/config 快照均未修改并通过。只更改了清理行为相关断言（确认放弃后分支删除），未更新任何快照。
- 注册表回归发现第 1 项版本检查依赖 `package.json`，原临时源副本未复制该文件；补齐测试夹具后通过，未改变产品行为。
- 本轮按主会话要求只跑相关测试，未跑全量；桌面端需手动确认 hub/详情按钮、二次确认、冲突展示、合并后续接与真实 CLI 沙箱内提交。实际 CLI 模型执行不在 fake 测试结论内。

主会话验收修订（第 3 项）：

- 撤回执行端 common dir 可写参数，原因见上方「沙箱内提交」。
- 嵌套派发的 cwd 优先级恢复为显式 cwd 优先；根 Worker 有工作树时后代仍共享该工作树。
- 桌面端补充 WKUIDelegate 的 confirm/alert 面板。此前 WKWebView 中 `window.confirm()` 会直接返回 false，合并、放弃和批量清理的确认会静默失败。需要重新构建桌面端才会生效。

### 4. 六个执行端的安装引导

- codex、claude、antigravity、opencode、pi、dsh 的 descriptor 增加 `install` 与实际 `resolveBin`，共享数据/探测实现位于 `core/cli-install.mjs`。包含安装要求、官方命令、已测试/未确认版本、认证方式、文档、搜索顺序及安装生效说明。未确认的最低版本明确标记，不把「已测试版本」用作最低版本门禁。
- `cli-auth` 先异步探测可执行文件/版本，再复用各端认证探测，区分 `missing`、`version-unmet`、`unauthenticated`、`ok`。保留既有 `warn` 表达超时或暂未确认，避免把网络波动当成未登录。沿用 30 秒缓存、in-flight 合并与 Antigravity 已登录缓存；重新检测同时写入现有失效标记，使其他 MCP 进程观察到更新。
- Node 运行要求只应用于可确认实际 Node 入口的 pi/dsh（检查 CLI 的 Node shebang 及其实际 Node）；能运行的独立安装/包装器不因 Clef 自身的 Node 版本被误拦。Codex/Claude 的 npm 安装要求与原生二进制的运行要求分开显示。AGY 沿用原有 ≥1.1.1 兼容要求，不声称该值是官方最低版本。
- OpenCode/pi/dsh 缺失时的摘要改为明确未安装，不再和未登录共用一句话。Claude 的原生环境凭据可用、Relay 提示、OAuth 模式保持区分；探测未确认不增加默认限制。
- `/api/providers` 增加全部执行端的安装信息，保留原可选执行端列表与实验开关行为。设置页全部六个入口均可点击查看，即使未安装或实验功能未开启。详情含状态、✓/✗ 要求、可复制安装/登录命令、官方文档、查找目录、覆盖变量和重新检测。
- 新建会话页已确认 missing/version-unmet/unauthenticated 时禁用启动并内联展示引导；新的「重新检测」使用全局委托，设置页和新建页都可生效。已保存的 Clef API Key 可替代原生登录，但仍需要 CLI 可运行；未知状态不拦。`agent_start`/`agent_batch` 启动前同样检查并返回带要求、命令、文档、生效方法的明确错误，全部不可用的批次标记 MCP 错误。
- 实际查找顺序保持：Codex 是覆盖变量 → Clef Node 同目录 → `/usr/local/bin` → `/opt/homebrew/bin` → PATH；Claude/AGY 是覆盖变量 → `~/.local/bin` → `/usr/local/bin` → `/opt/homebrew/bin` → PATH；OpenCode/pi/dsh 是覆盖变量 → PATH → `~/.local/bin` → `/opt/homebrew/bin` → `/usr/local/bin`。执行端本身不遍历全部 nvm；desktop 的 Node 选择器会查 nvm，并将所选 Node 的 bin 加入 PATH。安装进现有目录后重新检测即可；新增 PATH/nvm、切换运行时、设置 `CLEF_*_BIN` 后需从相应环境重启 Clef 及监听服务。AGY 的覆盖变量是 `CLEF_AGY_BIN`。

官方来源核对（2026-12-07；安装命令仅用于展示，未在本机执行全局安装）：

| 执行端 | 命令、版本与认证依据 |
| --- | --- |
| Codex | [官方 README](https://github.com/openai/codex#quickstart) 确认 `npm install -g @openai/codex`、`brew install --cask codex`、`curl -fsSL https://chatgpt.com/codex/install.sh \| sh` 及账号登录；[官方 npm 元数据](https://registry.npmjs.org/@openai%2Fcodex/latest) 当前 0.174.0 的 engines 是 Node ≥16。Clef 已测试 0.173.0 取自主会话实测；官方最低 CLI 版本未确认，不据此限制旧版。 |
| Claude Code | [官方 setup](https://code.claude.com/docs/en/setup) 确认原生脚本 `curl -fsSL https://claude.ai/install.sh \| bash`、Homebrew cask、`npm install -g @anthropic-ai/claude-code@latest`；macOS ≥13/4 GB/x64/ARM64 等要求。当前 [npm 元数据](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code/latest) 2.1.337 与 setup 一致要求 Node ≥22 安装，运行的是原生二进制；未沿用旧文档 Node ≥18。认证见 [官方 authentication](https://code.claude.com/docs/en/authentication)。最低/已测试 CLI 版本未确认，明确显示。 |
| Antigravity | [官方 getting started](https://antigravity.google/docs/cli/getting-started) 与 [Google Codelab](https://codelabs.developers.google.com/antigravity-cli-hands-on) 确认 `curl -fsSL https://antigravity.google/cli/install.sh \| bash`、运行 `agy` 后浏览器 Google 登录。Clef 已测 1.5.25 见既有 Stage 0 记录；1.1.1 是适配器既有兼容要求，官方系统/CLI 最低版本未确认。不提供未确认的 npm/brew 安装命令。 |
| OpenCode | [官方 V1 安装文档](https://opencode.ai/v1/docs/) 确认 `curl -fsSL https://opencode.ai/install \| bash`、`npm install -g opencode-ai`、`brew install anomalyco/tap/opencode`。使用 V1 tap，避免把当前 Homebrew 主公式的 V2 当成实测 V1；已测 1.2.9 见 Stage 4 记录。[官方 CLI 文档](https://opencode.ai/v1/docs/cli/) 提供 `opencode auth login`；npm 包未声明可靠 Node 下限，因此未编造版本条件。 |
| pi | [官方 README](https://github.com/earendil-works/pi/tree/main/packages/coding-agent) 确认脚本 `curl -fsSL https://pi.dev/install.sh \| sh` 和 `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`；[官方 1.8.0 元数据](https://registry.npmjs.org/@earendil-works%2Fpi-coding-agent/1.8.0) 明确 Node ≥22.19，bin 为 `pi`。不是旧的 `@mariozechner/pi-coding-agent` 包。[官方 providers](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md) 确认 `/login`、OAuth/API Key。最低 CLI 版本未确认；已测 1.8.0 见 Stage 4。 |
| dsh | [官方仓库](https://github.com/deepseek-ai/deepseek-harness) 与 [官方 npm 0.2.2-rc.5 元数据](https://registry.npmjs.org/@deepseek-ai%2Fdsh/0.2.2-rc.5) 确认真实发布包 `@deepseek-ai/dsh`、全局 bin `dsh` 和 Node ≥24.9，因此提供 `npm install -g @deepseek-ai/dsh`。headless `DEEPSEEK_API_KEY`/原生账号凭据服务禁用情况依据此前核对的官方 0.2.2-rc.5 headless 发布包与 Stage 4 实测；TUI 账号登录不能被当成 headless 凭据。已测 0.2.2-rc.5，最低 CLI 版本未确认。 |

验证结果（均为临时 HOME/状态目录、fake bin/PATH，未使用模型凭据）：

- 新增 `tests/cli-install-selftest.mjs`：六端 missing/unauthenticated/ok；AGY 低 CLI 版本和 pi/dsh 低 Node 的 version-unmet；要求与检测值；缓存/重新检测；PATH 与覆盖变量；独立包装器和未确认最低版本不被误拦；六端 MCP 错误、批次错误、HTTP 重新检测使 MCP 缓存失效并成功启动 fake Worker；实验关闭时仍返回六个设置入口。2 组通过。
- 前端真实源码 DOM 测试新增六端可查看、要求/复制/文档/生效说明、四状态、禁用与内联引导、重新检测恢复启动、自定义 Key 替代原生登录、未知状态不拦。全部 UI 测试 16 组通过。测试夹具补齐正确的 providers/allProviders 关系、事件传播及新建页设置加载；真实发现并修复了内联重新检测按钮未绑定的问题。
- `provider-equivalence-selftest` 旧 144 组等价快照、`providers-selftest` 新 256 组快照均原样通过，未修改任何快照文件。
- fake dsh 显式使用 fixture API Key，以匹配新增的真实认证检查；认证缓存测试计入版本探测调用；V3 工具列表断言补齐第 3 项已新增的 merge/discard 工具。未回退主会话对第 3 项的修改。
- 首轮全量：`node tests/run-regressions.mjs installation`，日志根 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-installation-rjdBzf`。修复失败用例后仅定向复验；累计 15/17 个脚本通过、78 组通过，另 1 个 monitor 启动测试失败、1 个浏览器冒烟被阻塞。没有重复运行已通过的整套回归。
- monitor 启动测试在此受限沙箱中不能通过：直接验证 `/bin/ps -p $$ -o comm=` 得到 `Operation not permitted`，安全重启逻辑因此无法验证旧监听 PID，指纹更新后 PID 未变化。未改第 1 项进程验证逻辑，需主会话在宿主环境重跑 `monitor-startup-selftest.mjs`。
- 本机 Chrome 无 DevTools；另从 [官方 Chrome for Testing 元数据](https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json) 下载 158.0.8127.107 mac-arm64 headless shell，路径 `/private/tmp/clef-installation-chrome-umvs1jyz/chrome-headless-shell-mac-arm64/chrome-headless-shell`。用 `CLEF_TEST_CHROME_BIN` 指向该路径复验，仍被 macOS `bootstrap_check_in ... MachPortRendezvousServer: Permission denied (1100)` 阻塞。未尝试绕过沙箱，需宿主环境运行浏览器冒烟。
- 手动验证：在六端未安装/旧 Node/未登录的桌面环境查看引导，复制安装命令，安装后重新检测；设置新 PATH/覆盖变量后重启验证；已配置 API Key 的服务商无需原生登录。未执行本分支 add/commit、切分支或 push，未动主检出。

主会话验收修订（第 4 项）：未登录（unauthenticated）不再阻止启动。登录探测可能漏判 API Key、中转或自定义配置；按开放默认原则，只有 missing / version-unmet（CLI 确实无法运行）才阻止。未登录时新建页显示引导但启动按钮可用，MCP 启动结果附带认证命令提示（authNotice）。

### 5. 工作树仅在冲突时使用（用户补充）

- 用户要求："不是所有子会话都需要使用工作树模式，只有会话冲突的时候才需要（比如还有其它会话在更改相关文件），否则直接更改即可。"
- 单会话原本已是冲突时才处理（按 `workspaceConflictPolicy` 排队或建工作树），不变。
- `agent_batch` 的 `isolation: auto` 不再为每个可写任务预建工作树：任务直接在原目录修改；冲突策略为 auto 时，批量任务改用 worktree 冲突策略，启动时若同一检出已有其他写入会话，才为该任务创建工作树。显式 `isolation: worktree` 仍强制独立。
- 冲突以"同一检出是否有其他会话正在写入"判定：启动前无法得知会话将修改哪些文件，因此不做文件级判断。
- 测试：单个 batch 任务直接修改原目录；两个并发写入任务中只有冲突的一个获得工作树；已有写入会话时两个任务都隔离。


### 6. 设置 · 执行端统一版面 v1（2026-12-08）

- 按 `docs/design/settings-cli-v1/README.md` 的布局、状态流转与后端能力实现，并对照全部 16 张 PNG、16 份 HTML 和共享 CSS。设计目录只读，产品不引用其中的资源；执行端识别色、状态胶囊、行内面板与 660px 抽屉样式并入 `monitor/styles.css`，覆盖浅色与系统深色。
- 设置占满工作区，左侧改为「执行端 n/6 / 常规 / 多端 MCP 接入 / 版本更新」。六端紧凑列表含默认项、安装/授权状态、实测版本与独立 npm 最新版、即时启用开关。最多一个行内安装/更新/依赖面板，使用页内完整命令二次确认，提供真实阶段、日志、取消、失败与完成状态；重新进入设置可恢复任务。自定义 API Key 服务商保留新增与配置入口。
- 原有端专属配置完整保留在右侧抽屉：授权/重新授权、用量窗口、两组模型/强度预设和刷新、权限、默认目录、主会话编排、行为纠偏、Claude 认证与代理偏好、dsh 日志上传偏好。详细配置继续显式保存，启用与默认项单独即时保存。新建全关空状态提供设置入口与禁用发起按钮。
- 迁移采用用户确认的规则：不存在 settings.json 时六端 enabled=false、默认空；已有配置且完全没有 enabled 字段时一次性保留 Codex/Claude/Antigravity 开启，OpenCode/pi/dsh 仅在旧 experimentalProviders=true 时开启。写入迁移结果并丢弃旧开关，保留模型、权限及自定义服务商等配置。只要已有任一逐端 enabled 字段就不再执行旧开关迁移。
- 可用端、MCP 枚举、模型/集成目录与新建选择统一按 enabled 过滤。默认仅接受已启用端或空；首次开启不设置默认，关闭默认端清空，未指定时按 PROVIDER_IDS 顺序选择首个已启用端。新建、批次、review、嵌套派发与 fork 拒绝禁用端并返回「在 Clef 设置 → 执行端中开启」；已运行任务与既有会话续接不因禁用而被拒。自定义服务商默认驱动须已启用且协议兼容，无兼容端可先保存空默认。
- `core/provider-install.mjs` 复用 CLI 探测并管理登记计划、安装任务及 npm 版本缓存。CLI_INSTALL 补充稳定 method ID、来源、npm 包/更新命令、Node 依赖和手动更新命令。安装支持全部登记方式；一键更新仅支持探测到的 npm 来源，其它来源只复制手动命令。Node、npm/Homebrew/curl/解释器前置检查在计划阶段完成；前端命令字符串和任意 method ID 均拒绝。
- 安装使用当前用户 `$SHELL -lc` 和独立进程组，15 分钟超时、进程组取消/升级终止、退出码和内存任务日志（设置页重开可读）。输出在流式发布前对继承环境和已保存 API Key 脱敏，覆盖跨块、JSON/URL 转义形式。成功后自动清缓存并重新探测；只在满足要求且本次由开启触发或原本已启用时开启，未登录只提示。
- 新增接口：`POST /api/providers/enable`、`POST /api/providers/install-plan`、`POST /api/providers/install`、`POST /api/providers/install-cancel`、`GET /api/providers/tasks`、`GET /api/providers/latest?provider=...`。`GET /api/cli-auth` 增加 `all=1`；启用/安装/更新/重新检测/检测全部均清除认证及集成缓存，并阻止旧认证探测回写已失效缓存；前端逐端探测序号也会忽略较早返回的旧请求。npm 最新版查询有 8 秒超时与 5 分钟缓存，失败显示「最新版暂未确认」，独立于最低/已测试版本。
- README 中英文同步说明启用、迁移、默认与安装行为。测试 fixtures 显式声明已启用的测试执行端，保留现有 v1.1.x 审计修复；没有安装依赖、执行真实安装、提交或推送。

验证：

- 集中运行一次 `node tests/run-regressions.mjs all`：日志根 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-all-Bm3EmR`。首轮 12 个脚本通过，6 个失败，Chrome 冒烟 1 个受阻。失败项中旧 fixtures/断言已按 enabled 和新布局更新，只定向补跑失败项及后续变更直接涉及的用例，没有重复全量回归。
- 最终累计 **17/19 个脚本通过，103 组 PASS**：agy-stdin-smoke、audit-fixes-selftest、cli-install-selftest、desktop-selftest、desktop-ui-selftest、mcp-progress-selftest、nested-dispatch-selftest、optimization-selftest、provider-enable-selftest、provider-equivalence-selftest、provider-migration-selftest、providers-selftest、registry-selftest、startup-timing-selftest、v3-selftest、workspace-selftest、worktrees-selftest。
- 新增 provider-enable-selftest 4 组：全新/旧配置/一次性迁移、保留配置与密钥、禁用后新建/批次/fork 拒绝而真实 fake worker 可续接、默认清空和回落、自定义驱动、启用状态门槛、登记命令边界、Node 前置不满足无计划、npm 更新来源、缓存失败降级、假安装自动探测开启、重新探测不满足保持关闭、日志脱敏、并发互斥、取消和超时。全程临时目录与 fake CLI/假命令，无联网安装。最终日志根 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-settings-cli-R1gdH5`。
- desktop-ui-selftest **20 组通过**，包含原审计用例与新增真实前端交互：失败开启保持关闭、单行内面板、脚本命令页内确认后才按 ID 启动、日志与重开恢复、取消、未登录允许开启、新建全关禁用、逐端选择和详情抽屉、深浅色变量及产品无设计目录引用，并验证较早发出的探测请求晚返回时不能覆盖新状态。最终日志根 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-settings-cli-Uuh3xB`。
- 其余定向补跑：desktop-selftest 8 组（`clef-settings-cli-uVTORt`），mcp-progress-selftest 1 组（`clef-settings-cli-TA2TU3`），optimization-selftest 8 组（`clef-settings-cli-0bqaFp`），v3-selftest 11 组（`clef-settings-cli-Ddts41`）。以上目录均在同一系统临时目录根。
- **需主会话宿主环境补跑两项**：desktop-ui-smoke 未能启动 Chrome DevTools，按要求没有重试浏览器；monitor-startup-selftest 报监听服务未在 6 秒内就绪，且沙箱实测 `/bin/ps -p $$ -o comm=` 为 Operation not permitted，无法完成监听 PID 验证与重启验收。未放宽进程验证，也未绕过沙箱。产品浏览器截图/视觉验收须随宿主冒烟补做。
- 相关 JS 语法检查、`git diff --check` 通过；未修改 docs/design 下任何文件。

本轮实际改动文件（其余工作区已有 M 文件保持原修复）：

- 产品：`adapters/index.mjs`；`core/{store,runner,cli-auth,cli-install,integrations,provider-install}.mjs`；`mcp/server.mjs`；`monitor/{app.js,index.html,server.mjs,styles.css}`。
- 测试：`tests/{audit-fixes,cli-install,desktop,desktop-ui,mcp-progress,optimization,provider-enable,provider-equivalence,provider-migration,providers,registry,v3}-selftest.mjs`、`tests/desktop-ui-smoke.mjs`；`tests/fixtures/{environment,provider-live,ui-redesign-demo}.mjs`。
- 文档：`README.md`、`README.zh-CN.md`、`docs/impl-log.md`。没有修改设计稿与快照 fixture JSON。


### 7. 已确认 UI v3 实施（2026-12-08）

- 完整核对 `docs/design/ui-v3/README.md` 的六项设计决策与实施清单、10 张 PNG、对应 HTML 和共享 CSS。实现沿用当前未提交的 v1.1.x 修复与执行端统一设置，没有回退；设计目录只读，产品未引用其中的文件，没有新增 npm 依赖或 commit/push。
- 中控改为工作区标题与操作、跨轮用户待处理、当前轮、历史轮次。四阶段细线只根据实际会话状态显示完成/当前/未记录，不生成百分比或补造完成阶段；并行任务直接并列，验收改为后续阶段行，历史展开沿用同一结构。问题全文、options、impact、进入回答/标为已处理，以及分屏、diff、依赖、排队、子派发、额度、worktree 合并/放弃和更多操作保留。
- 六端 descriptor 识别色统一为设计稿颜色；同一组 24px viewBox、1.65px 圆头线条的 SVG 用于设置、侧栏、中控和新建选择器，包含 36/23/18px 容器。设置名称列固定为 `36px minmax(0, 1fr)` Grid、12px 间距，名称在第二列；安装、更新、检测、启用与详情抽屉继续复用。浅/深色变量及界面样式均在 `monitor/styles.css`。
- 删除全局 `defaultProvider` 的设置 UI、payload、监听器、存储读写、HTTP 白名单/校验与 `/api/providers` 返回字段，也移除 CLI/MCP 的读取。旧文件字段读入时忽略、下次保存丢弃。批任务内部表示本次显式 provider 的同名局部参数保留。统一解析为显式 provider 优先、续接原 CLI、新任务注册顺序首个已启用端；API Key 服务商仅选已启用且兼容的 CLI，无候选沿用原错误，不自动启用或回落 Codex。服务商 `defaultDriver` 保留路由语义，UI 称「驱动 CLI」。
- 新建改为居中提问、单一输入面、可选标题、共享项目/目录菜单及底栏 `+ / 权限 / 留白 / 执行端 / 模型 / 思考强度 / 发送`。只有已启用端进入选择器，API 服务商+driver 为组合值；换端刷新模型、恢复该组合可用模型或取首项，每次模型切换取其强度原始列表第一项，空字符串不改写，无强度时不展开。移除顶部 tabs、烧脑/劳工切换、预设行、授权条、额外 driver 控件和编排复选框；设置抽屉里的两组预设继续保留。
- 新建权限固定初始 auto、请求显式 `asMaster: true`，包括只读。runner 与 worker 保留主会话身份，按端保存的编排关闭不降级新建主会话；只读 adapter 仍使用原只读限制、不暴露编排 MCP，派发权限检查继续拒绝只读写入能力。成功创建后才保存 `clef.newSession.lastUsed` 的端/服务商+driver、实际提交目录和各组合模型，不记录草稿、密钥、Turbo 或 effort；恢复验证可用性，当前会话目录优先。全关时保留草稿和目录，从设置返回继续编辑；MCP 不读浏览器记忆。
- 所有侧栏会话及调用链共用同一 64px、两行渲染外壳，保留链选择/跟随、标题 tooltip、步数、Token、缓存、时间及复制/删除操作。筛选折叠为一个按钮和三组弹层，默认桥接/全部/全部；URL 显式枚举优先于 `clef.sidebarFilters`，再用默认值，不保存搜索词，重置保留搜索。历史筛选仍列已禁用执行端，原 master scope 独立保留。
- 更新中英文 README、受影响的旧测试及 fixtures，新增 `tests/ui-v3-selftest.mjs`。DOM 夹具增加 SVG 自闭合标签解析，并可由专项用例复用。没有为业务新增门禁或配置项。

验证：

- 只运行一次完整 `node tests/run-regressions.mjs all`，日志根 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-all-GFSIUg`。首轮 16 个通过、2 个 UI 用例失败、监听启动失败、Chrome 1 个受阻。随后仅修正共用 DOM 夹具与遗漏的旧 UI 断言，并定向补跑失败项，未重复全量回归或已通过的套件。
- 最终累计 **18/20 个脚本通过，110 组 PASS**：agy-stdin-smoke、audit-fixes-selftest、cli-install-selftest、desktop-selftest、desktop-ui-selftest、mcp-progress-selftest、nested-dispatch-selftest、optimization-selftest、provider-enable-selftest、provider-equivalence-selftest、provider-migration-selftest、providers-selftest、registry-selftest、startup-timing-selftest、ui-v3-selftest、v3-selftest、workspace-selftest、worktrees-selftest。
- `desktop-ui-selftest` 20 组通过，定向最终日志 `clef-ui-v3-fix-yqNIK0`；`ui-v3-selftest` 7 组通过，最终日志 `clef-ui-v3-fix-Cdu3gj`，均位于上述系统临时目录根。专项覆盖默认字段移除、无参选端/续接/兼容驱动、只读主会话及 adapter/派发限制、新建级联与第一项强度、lastUsed 成功保存/恢复/失效回退、筛选默认/URL 优先/持久化/重置、所有会话行共享结构及设置图标/名称分列。
- **需主会话宿主补跑**：`desktop-ui-smoke.mjs` 唯一一次启动未获得 Chrome DevTools，未重试；`monitor-startup-selftest.mjs` 报服务未在 6 秒内就绪，沙箱 `/bin/ps -p $$ -o comm=` 明确返回 Operation not permitted。未绕过 PID 验证或沙箱。宿主浏览器冒烟已更新为新结构，覆盖浅/深色名称与图标间距、64px 行、选择器顺序与只读主会话 payload；产品实际截图与浏览器视觉验收仍待该项完成。
- 修改的 JS 语法检查、`git diff --check` 通过。所有测试仅使用临时目录、fake CLI 或本地合成数据，未使用真实模型凭据或执行真实安装。

本轮改动文件（不含此前已有的其它修改）：

- 产品：`adapters/{codex,claude,antigravity,opencode,pi,dsh}.mjs`；`cli.mjs`；`core/{store,runner,worker-exec}.mjs`；`mcp/server.mjs`；`monitor/{app.js,index.html,server.mjs,styles.css}`。
- 测试：`tests/{audit-fixes,cli-install,desktop,desktop-ui,mcp-progress,provider-enable,provider-migration,registry,v3,ui-v3}-selftest.mjs`、`tests/desktop-ui-smoke.mjs`；`tests/fixtures/{environment,ui-redesign-demo}.mjs`。
- 文档：`README.md`、`README.zh-CN.md`、`docs/impl-log.md`。


## 2026-12-08 · 待确认结案、用户选择优先与阶段完成态

- 新增 MCP `agent_resolve_waiting {session_id, decision?, note?}`：主会话自行处理问题后结案子会话，仅能结案自己主会话下的子会话。
- `supersedeWaitingSessions` 改为按「同主会话下、问题之后新建的兄弟会话」判定已被主会话接手，不再依赖 `deliveredAtMs`；监听服务读取主会话时修复历史卡住的普通风险问题。
- 用户在子会话手动作答时记录 `userDecision`；主会话随后的决定与之相同则不重复执行，不同则以用户选择为准。选项新增「其它」自填需求。
- 中控「需要你处理」同时列出普通风险（标注「待主会话确认」）与高风险（「待用户确认」）问题，用户可在主会话决定前直接作答。
- 轮次已结束时，无子会话的阶段显示「主会话完成 / 主会话验收」，不再显示未完成。
- `listenerPids` 容忍监听退出时 pid 文件被删除的竞态。
- 验证：宿主全量回归 19/21 首轮通过；`desktop-ui-smoke`（期望更新为 4 项待处理）与 `monitor-startup` 定向补跑通过；实际监听中 17a65e0a 不再卡在待确认，已结束轮次全部阶段显示完成。
- 设计：`docs/design/ui-v4/`（侧栏 36px 紧凑行、中控指挥台、问题卡「其它」、新增服务商空白表单与 CLI 驱动/直接 API 两种运行方式），待用户确认后实施。


## UI v4 与直接 API 对话（2026-12-08）

- 按已批准的 ui-v4 01–04c 落地 36px 侧栏、22px 分组、中控 Logo 汇聚/分发/回收图、相邻问题选择与回执；保留分屏、diff、历史、依赖、工作树、嵌套和终止入口。
- 服务商直接打开空白表单；新增 runMode=cli/direct，旧配置默认 CLI，已有会话运行方式不随配置转换。模型手填/显式拉取、字段错误、能力说明、上次测试及编辑后失效状态接入真实接口。
- core/direct-api.mjs 用 Node 内置 fetch 实现 Anthropic Messages、OpenAI Responses、Chat Completions 与 SSE；保存纯文本多轮历史，使用 AbortController 停止，接入列表/详情/流式显示/用量。缺失字段保留 null 并显示未知，不创建原生 CLI ID。直接模式无文件、命令、工具或子派发，MCP 明确拒绝。
- core/provider-test.mjs：直接模式走相同 API transport，CLI 模式通过实际 adapter 执行最小只读请求；仅用户点击时调用。所有协议回归仅用本地假服务，密钥不进入日志/事件/会话元信息。
- 新增 direct-api-selftest.mjs、ui-v4-selftest.mjs；更新受影响的现有 UI/迁移断言。零 npm 依赖，未提交/推送，未改用户目录配置。
- 协议依据：[Anthropic streaming](https://platform.claude.com/docs/en/build-with-claude/streaming)、[Responses streaming events](https://developers.openai.com/api/reference/resources/responses/streaming-events)、[Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)。
- 验证：全量 `node tests/run-regressions.mjs all` 仅执行一次（23 项，初次 17 通过 / 6 失败）；修正并仅定向补跑后累计 **22 通过 / 1 需宿主补跑**。直接 API 三协议、本地 SSE、停止、多轮历史、错误、用量、密钥与真实 adapter 的 CLI 连接测试均通过；UI v4 / 原有 UI selftest、迁移与工作区等通过。
- 真实浏览器：使用已有 headless shell（`CLEF_TEST_CHROME_BIN=/private/tmp/clef-installation-chrome-umvs1jyz/chrome-headless-shell-mac-arm64/chrome-headless-shell`，参数 `--single-process --in-process-gpu`），desktop-ui-smoke 通过浅/深主题与 36px 行高检查。截图检查发现排队节点操作过宽，移至节点「更多」后补充 footer 宽度断言，定向重验通过。
- 剩余 `monitor-startup-selftest.mjs`：沙箱禁止 `/bin/ps`，安全监听进程识别无法完成，指纹变化后的重启等待 6 秒超时；没有放宽进程校验或绕过沙箱，留主会话宿主补跑。生产 43917 监听未重启。
- 原始全量报告：`/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-all-nXLgto/results.json`。修复定向报告：`clef-v4-final-7yY2Ll`（direct-api）、`clef-v4-final-jKTt1z`（browser）、`clef-v4-fixes-upDGxR`（UI）、`clef-v4-fixes-6MflmO`（optimization）、`clef-v4-fixes-8DWeXU`（cli-install）、`clef-v4-fixes-ULFgHU`（worktrees）、`clef-v4-model-pull-mxuM7a`（UI v4）；目录均位于同一临时根下。

主会话宿主验收（2026-12-08）：全量回归 21/23 首轮通过，`cli-install`、`worktrees` 为负载抖动，单独补跑通过；`monitor-startup`、`desktop-ui-smoke` 在宿主通过。实际监听中发现设置页被新加的 `.app:not(.sidebar-collapsed)` 栅格规则挤进 280px 列，已改为同时排除 `.settings-open`，并在 `ui-v4-selftest` 增加断言。


## 已确认 UI v5 实施（2026-12-08）

- 按 `docs/design/ui-v5/README.md` 的实施清单及 01–03d PNG 落地侧栏、执行端设置与中控。产品只修改 `monitor/app.js`、`monitor/styles.css`，无需调整 `monitor/index.html`、接口或 `core/`。保留原主题变量与 SVG 执行端图标，没有 npm 依赖、备份文件或新配置项，设计稿未修改。
- 当前、历史、原生、旧桥和调用链共用 42px 两行结构；标题 13.5px / 600，元信息 10.5px / `--fg-faint`。复制接管命令和删除改为带无障碍标签的图标，放在元信息右段中互斥显示；悬停、键盘聚焦和删除确认都不会覆盖读数或执行端。280px 与 240px 栅格规则都显式排除 `.settings-open`，设置页继续占满工作区。
- 本机 CLI 与已配置 API 服务商共用五列栅格，表头与全部行对齐。CLI 只有「安装 / 更新到 vX」单一主操作，没有操作时保留空位；检测、详情、文档、依赖处理、授权与安装日志进入原生 `details` 菜单。API 配置入口按本轮要求进入 ⋯，主操作和启用列留空，不新增 API 启用逻辑。菜单支持键盘打开、Escape 关闭并返回焦点、点击外部关闭，并在异步检测/版本刷新重绘时保留菜单与焦点。CLI 启用列只保留带 `aria-label`、`aria-checked` 的开关，原安装/更新/检测/授权/启用接口与行内面板继续复用。
- 中控项目标题收为 17px，累计用量、缓存、累计耗时、master id、队列放在副行；当前轮标题升为 25px，状态、耗时、用量使用一行摘要。任务卡 88px、运行节点 99px，展示真实实时步骤与每秒更新的耗时；等待、完成与排队节点降级。保留查看、分屏、diff、工作区更多、依赖、排队、worktree、终止/删除与嵌套记录入口。
- 删除独立四阶段步骤条与图下验收横栏。主会话中的设计/审核轻节点、分发、真实执行任务、汇聚和验收节点组成一张连续图；SVG 连线依照实际节点尺寸，在渲染、窗口尺寸变化与历史展开后更新。真实设计/审核/验收子会话保留各自记录与操作；没有子会话时显示主会话阶段状态，不伪造任务。独立执行会话仍展示真实任务卡，不因承担工作区起点而被隐藏。
- 只在存在待确认问题时渲染右侧问题区，沿用 v4 选项与「其它」输入；已解决回执只保留在对应子会话。无待确认问题时图占满宽度；验收在图末显示完成/进行中/未开始，失败或仍有嵌套执行时不标成已验收。单任务流程为 306px 横向紧凑布局，最多五个执行任务直接展示，其余折叠；历史轮次保持低对比、默认收起。
- 更新受影响的 `tests/desktop-ui-selftest.mjs`、`tests/ui-v3-selftest.mjs`、`tests/ui-v4-selftest.mjs`、`tests/desktop-ui-smoke.mjs`，新增 `tests/ui-v5-selftest.mjs`。专项覆盖全部会话行结构与字号、悬停替换、设置五列与单一主操作、菜单/开关语义及既有检测接口、1 完成 / 2 运行 / 1 待确认 / 1 排队、无问题满宽、图内验收、单任务、真实阶段记录与五个以上任务折叠。

验证：

- **完整 `node tests/run-regressions.mjs all` 只运行一次**，首轮 17/24 通过，报告 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-all-2U4Ddd/results.json`。之后仅定向补跑失败项；浏览器另补实已配置 API 服务商表的列对齐与完成态截图，不重复全量回归。
- 最终累计 **23/24 个脚本通过，130 组 PASS**。UI 旧交互 21 组、v5 专项 5 组、真实浏览器冒烟均通过；安装探测、进程优化和 worktree 首轮受并发负载影响，独立补跑全部通过，无需修改核心逻辑。
- 真实浏览器使用指定 headless shell 与 `--single-process --in-process-gpu`，测试监听为随机临时端口。已检查浅/深色主题、280/240px 侧栏实测 42px 与 13.5/10.5px 字号、聚焦后读数替换且无重叠、六行 CLI 及已配置 API 表的五列实测对齐、无重复启用文字、菜单键盘开关与外部点击关闭、无问题满宽、验收末节点、306px 单任务、历史折叠、零 JS 异常。多任务完成与单任务完成另以 1440×1000 导出深浅截图，并逐张目视检查；主题截图等待既有颜色过渡完成。
- 最终浏览器报告：`clef-ui-v5-browser-4BVoiV/results.json`；截图目录：`clef-ui-smoke-data-NgPqy5/screenshots/`，均在上述系统临时目录根下。包括 `ui-settings-light.png`、`ui-settings-dark.png`、`ui-hub-smoke.png`、`ui-v5-complete-{light,dark}.png`、`ui-v5-single-{light,dark}.png`。
- 其余定向通过报告：`clef-ui-v5-fix-qefA2k`（desktop-ui）、`clef-ui-v5-fix-gWMnkS`（UI v5）、`clef-ui-v5-fix-Z3dI1w`（cli-install）、`clef-ui-v5-fix-bYQAQV`（optimization）、`clef-ui-v5-fix-zxfDTt`（worktrees），均在同一临时根下。
- **仍需主会话宿主补跑 `monitor-startup-selftest.mjs`**：首轮报随机监听未在 6 秒内就绪；沙箱实测 `/bin/ps -p $$ -o comm=` 返回 `Operation not permitted`，无法完成监听 PID 验证与指纹变化后的启动验收。未放宽进程校验、绕过沙箱或重启生产 43917。
- 修改的脚本语法检查与 `git diff --check` 通过。测试均使用隔离状态、本地样例和 fake CLI，未执行真实安装或连接模型服务；无 commit/push。

本轮改动文件：

- 产品：`monitor/app.js`、`monitor/styles.css`。
- 测试：`tests/desktop-ui-selftest.mjs`、`tests/desktop-ui-smoke.mjs`、`tests/ui-v3-selftest.mjs`、`tests/ui-v4-selftest.mjs`、新增 `tests/ui-v5-selftest.mjs`。
- 文档：`docs/impl-log.md`。

主会话宿主验收（UI v5，2026-12-08）：全量回归 21/24 首轮通过，`cli-install`、`providers`、`provider-equivalence` 为负载下的 CLI 版本探测抖动（与本轮改动文件无关），单独补跑通过；`monitor-startup` 与 `desktop-ui-smoke` 在宿主通过。实际监听中核对：侧栏行 42px、标题 13.5px / 元信息 10.5px；中控无阶段条、无独立验收横栏、无已结案卡，单任务横向紧凑；执行端表格五列对齐、单一主操作、⋯ 菜单与纯开关。

## 2026-12-09 · 桌面主会话体验与已确认 UI v8

- 按 `docs/desktop-master-chat-plan.md` 落地问题 1–5：主会话仅发送用户原话（只读保留只读约束）；补齐 Codex/pi/dsh MCP 身份；桌面调用方、只读续接角色与派发标题兜底；统一新建、续接、排队和打断重发的轮次 ID/标题。
- 原生时间线按开始时间与 Clef 完成事件收尾，复制轮次对象保护解析缓存；保留终端新轮次，放宽 completed/interrupted/failed 后的终端续接显示。详情保留原标题、元信息与页面骨架，仅修正主会话芯片、输入框、单一计时和中断标记；设置文案限定为子会话行为约束。
- 增加工作区感知的 `projectInfo`（存在性 30 秒、项目根与名称 5 分钟缓存）；列表及原生历史附带项目根/存在性；清理最近目录与本地记忆中的失效或临时 worktree 路径，默认使用选中会话的项目根，保留手动路径和目录选择。
- 中控采用 48px 紧凑抬头、固定剩余空间画布、110px 摘要详情条。缩放仅改变内部内容；轮次打开与尺寸变化自动适应，画布内部滚动/拖动；保留蛇形主线、颜色、开始/完结和当前步骤，问题面板仍在右侧。卡片标题两行、约 28 字，完整句与全文悬停；英文 slug 留在详情，摘要去 Markdown 并限两行。
- 移除独立 workspace-toolbar，原 seg-tabs 及其切换事件移至中控「历史轮次」右侧和实时会话标题右侧；收起侧栏后的展开按钮移至标题最左侧，单会话返回入口保留。MCP label 说明明确中文步骤标题。
- 补充桌面主会话服务端/六执行端假 CLI MCP 联动、前端行为与真实 headless 几何验收；更新受影响旧断言。全部测试隔离状态与监听端口，不运行真实模型 CLI 或真实安装。
- 全量回归仅执行一次：`CLEF_TEST_CHROME_ALLOW=1 CLEF_TEST_CHROME_BIN=/private/tmp/clef-installation-chrome-umvs1jyz/chrome-headless-shell-mac-arm64/chrome-headless-shell node tests/run-regressions.mjs all`。首轮 **27/35** 通过；随后仅定向修复、补跑失败项，最终累计 **35/35 个脚本、205 组 PASS、0 阻塞**。原始全量报告：`/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-all-rcF6AE/results.json`。
- 首轮发现并修复：卡片排布容量未计入末端连线造成特定宽度多出 18px；水平滚动条出现时误触自动适应。改为按外框尺寸判定适应、按可用尺寸重绘，保持手动缩放；增加对应回归。新增 MCP 身份改变的 Codex 18 个 / dsh 48 个 argv/config 快照已同步（其他服务商快照保持）；label 说明增加后，工具列表长度预算断言由 10000 调为 11000。旧轮次进度、卡片尺寸、缩放、观察器及用时断言按最终行为更新。
- 定向通过报告（同一系统临时目录根）：`clef-v8-titles-YtKVcq`（桌面主会话/六端联动/项目根/中断）、`clef-v8-final-UqvH2a`（headless）、`clef-v8-fix-hlsArf`（phase-two）、`clef-v8-fix-7jlAUD`（provider-equivalence）、`clef-v8-fix-5sHdGS`（providers）、`clef-v8-fix-FKvWqp`（UI v6）、`clef-v8-resize-bIUEo9`（UI v7/滚动条）、`clef-v8-folder-label-4moyac`（UI v8/非 Git 目录保留文件夹名）。每个目录均含 `results.json` 和脚本日志。
- 真实 headless 验证：1440×900 与 1320×900 下抬头 48px、详情条 110px、整页不滚动；50/100/120/150% 画布和详情条外框位置一致，超出仅在画布内部滚动；适应不超过 100%；两处视图切换、侧栏展开、历史下拉、右侧问题、目录入口与原页面骨架正常。原生 Enter 一次发送、主会话路由无箭头、运行中只有轮次头部计时、中断后固定用时、最近目录过滤通过，0 JS 异常。
- 逐张检查最终浅/深中控、历史下拉、桌面聊天完成/运行及目录菜单截图；未见错位、文字溢出或页面滚动。截图位于 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-ui-smoke-data-ORMi94/screenshots/`。目录菜单中非 Git 路径的项目名「无」已改用文件夹名显示，并通过前端定向断言确认。
- 修改脚本语法与 `git diff --check` 通过。无 commit/push，未重启生产 43917；真实 Codex/Antigravity 聊天及 Antigravity 真机 MCP 环境继承验收按「不跑真实 CLI」约束留给主会话重启后进行，无实施业务取舍待确认。

## 2026-12-09 · 已确认方案与 UI v9 全量实施

- 依据最新版 `docs/clef-v9-plan.md` 与 `docs/design/ui-v9/` 的 10 张批准设计图，实施第 1–9 项及 8.1–8.15。详细配置保持「保存配置」手动保存；原有启用开关即时保存保留，统一保存反馈、未保存提示和代理端草稿隔离。按数据/派发、聊天/中控、设置/外观顺序完成。
- 数据文件：新增 `core/model-profiles.mjs`；修改 `core/{store,runner,worker-exec,direct-api,models,provider-test,shell}.mjs`。配置变为稳定 id、中文别名与独立字段；旧 standard/build → 默认，差异 deep/plan → 深度；旧路径/目录值丢弃，权限/约束复制。代理端保留自身显式空值与原有密钥，模型字符串升级为记录，新增 enabled；新代理端默认权限独立于驱动，旧代理端仅迁移时固化原来生效的权限。
- 派发文件：`adapters/{codex,claude,opencode,pi,dsh}.mjs`、`mcp/server.mjs`、`cli.mjs`、`monitor/server.mjs`。贯通配置别名/id、model_tier 兼容和显式 model/effort/permission/fast 覆盖；普通续接保持上一轮快照，配置后来修改/删除不影响已有轮次；batch 任务级覆盖批次级（含旧 taskMode），review 无显式选择时用 deep/默认。job/live/meta/turn_start/会话 API 带参数，区分请求模型与 CLI 报告模型。
- 三条发送路径保存同一组参数。队列项在入队时解析并保存配置快照，只合并参数相同的连续项，不同项顺序续接；旧文本队列兼容。Codex new/resume/fork 显式传 `service_tier="fast"/"default"`；Claude 将 fastMode 合并进现有 settings JSON；其余四端不声明支持、不显示开关。已有嵌套额度与终止逻辑保持，dsh 上传策略默认关闭。
- 页面文件：`monitor/{app.js,index.html,styles.css}`。桌面主会话统一进入聊天页并保留三段切换；外部主会话两段切换；中控历史轮次移到第二行，抬头 48px；输入卡、选择器、原生 Enter/IME、URL、逐会话草稿/滚动和旧请求隔离完成。列表、中控、执行端行和更新弹窗复用节点，保留焦点、展开及选中文字；新聊天先显示再补异步数据。
- 设置页保持全宽与 208px 自身导航；官方标志、相同列宽、首检/最新版动画和两阶段完成计数；执行端命名配置及级别设置；代理端稳定 UUID、模型表编辑/拖拽/合并、独立启停、保存后留在详情、重置/移除草稿关闭详情。已保存 Key 不回传明文，空输入使用替换占位，只有本次新输入才显示显隐；启用与红色移除按钮分开。侧栏顶端新聊天/收起，底端设置/版本入口。
- 标志固定为 `@lobehub/icons-static-svg@1.107.0` 六个 SVG，内联在 providerMark，版权/MIT 原文在新增 `monitor/ICONS-LICENSE`；没有运行依赖、静态图标路由或图标网络请求。为各显示位置分配稳定的 SVG 引用 id，解决隐藏副本抢占渐变/蒙版导致 Codex 空白、Antigravity 方块的问题；去除 aria-hidden 标志的冗余 title 文本。

本机设置仅只读演算（未把迁移结果写回 `~/.clef/state/settings.json`）：

| 执行端 | 生成配置 | 模型 / 强度 | 保留权限 |
| --- | --- | --- | --- |
| Codex | 默认 | gpt-6.1-sol / max | auto |
| Claude | 默认；深度 | claude-sonnet-5-5 / max；claude-opus-5-5 / high | auto，两份约束一致 |
| Antigravity | 默认；深度 | gemini-4-neon / medium；同模型 / high | turbo，两份约束一致 |
| OpenCode、pi、dsh | 各一份默认 | 空值，跟随 CLI | auto，原停用状态保留 |
| 现有 Codex 代理端 | 默认；深度 | deepseek-v4.1-flash / 空；显式空模型 / 空 | auto，独立空约束保留；36 个模型升级 |

- 演算重复归一化幂等，读取前后原文件字节不变；报告只含配置元信息，不含密钥或约束正文：`docs/design/ui-v9/implementation/migration-audit.json`。所有迁移写入测试使用临时目录。
- 新增 `tests/ui-v9-data-selftest.mjs`、`tests/ui-v9-selftest.mjs`、`tests/fixtures/{chrome,ui-v9-demo}.mjs` 与 `provider-v9-options.json`。66 组 v9 原生/代理 argv/env 指纹覆盖六端、别名、档位、覆盖及 fast；Codex 三种模式、Claude 认证/代理合并另有断言；真实假 CLI 进程验证队列合并/顺序、删除配置后的快照、旧队列、立即重发、batch 和事件/API 字段。
- 同步旧测试：`clean-mac`、`desktop`、`desktop-ui`、`phase-two`、`provider-enable`、`provider-equivalence`、`provider-migration`、`registry`、`ui-v3/v4/v5/v6/v6-hub/v7/v8`、`v3`、`workspace`；更新 `provider-equivalence-nested.json`。`provider-stage4-snapshots.json` 已重新生成核对，内容不变。工具 schema 新字段令长度预算由 11000 调为 12000，未增加工具门禁。
- 全量回归只执行一次：`CLEF_TEST_CHROME_ALLOW=1 CLEF_TEST_CHROME_BIN=/private/tmp/clef-installation-chrome-umvs1jyz/chrome-headless-shell-mac-arm64/chrome-headless-shell node tests/run-regressions.mjs all`。首轮 22/37 通过；失败项定向修复后逐脚本补跑，累计 **37/37 个脚本、212 组 PASS、0 阻塞**。全量原始报告 `/var/folders/c0/mlyyr0l56lzgdqh9v7t4gp900000gn/T/clef-all-mxEnPx/results.json`；各脚本最终报告索引在 `docs/design/ui-v9/implementation/regressions.json`，保留首次失败记录。
- 修复回归暴露的真实问题：工具条移动后的缩放查找位置；启动时未加载聊天配置；重排节点后的选区/焦点保留；执行端整行点击误拦截原生 ⋯/文档链接；重检保留已知版本且不误称未检测版本为最新；新建页保留模型记忆并从默认配置读取权限/强度；SVG 引用冲突。旧用例按配置结构、默认聊天入口、第二行历史与统一五列更新，精简模拟 DOM 的节点复用由真实 Chrome 自测补证。
- 实现截图为 `docs/design/ui-v9/implementation/01-master-chat.png`、`02-composer-pickers.png`、`03-master-hub.png`、`04-external-hub.png`、`05-settings-executors.png`、`06-executor-detail.png`、`07-proxy-detail.png`、`08-new-chat.png`、`08b-new-chat-profiles.png`、`09-master-chat-dark.png`；对应条目/要点见该目录 README。原批准 PNG 未改动。全部 1440×900 CSS px、@2x，逐张检查；抽屉/弹层/头部按钮无视口外溢，08/08b 不挡大标题，浅/深标志清晰，0 JS 异常。浏览器验证了更新弹窗打开/更新/关闭三个阶段背景滚动不变。
- 与静态示例的差异：保留原有模型搜索、自定义输入、直接 API 方式；长菜单可滚动；代理端列出全部启用的兼容驱动；未知服务商不虚构获取 Key 链接；上下文窗口编辑框显示完整整数。检测状态、用量和焦点来自测试数据，未把静态示例写成产品默认值；无功能方案偏离。
- 未 commit/push，分支仍为 `clef/v1.1-ui-v3`、HEAD `212c86b`；未重启 43917、未运行真实安装/CLI 会话、未改动真实设置。语法检查与 `git diff --check` 通过。
- 留主会话真机验收：桌面 WKWebView 的输入法、焦点/弹窗滚动与三视图；Codex 中途切模型/fast 后真实发送并核对账户/代理端接受情况；按 Claude「编排模型」别名派发及 fastMode；Antigravity 主会话派发和继承环境；恢复应用后只在用户实际保存时确认真实设置迁移写入。

## 2026-12-09 · 模型菜单与代理端快速模式修复

- 基于 HEAD `f0a4fd7` 核对 a324322/d8d5ee6/f0a4fd7 后实施。`monitor/{app.js,index.html,styles.css}` 的新聊天/会话内模型菜单仅列配置的模型，删除配置分组、搜索、自定义输入、刷新行及对应状态/事件/CSS；按钮只显示模型名，切模型只改 model 并修正不可用的 effort。后台默认配置初始化与 MCP/CLI `model_profile` 保留；菜单原方向/限高和单列表滚动保留。
- `core/{store,runner,launch-context}.mjs` 将代理端配置迁移/保存和运行参数的 fast 统一置 false，包括旧队列/批次参数快照；前端隐藏代理端所有快速开关/字段。`adapters/codex.mjs` 只为官方 Codex 传 service_tier，代理端 new/resume/fork 完全不传；Claude 适配器不改，由启动上下文保证代理端 fastMode=false。MCP 快速模式描述同步为仅官方支持。
- 新聊天执行端菜单的代理端标题/选中按钮只显示名称，说明显示驱动 CLI；直接 API 说明保留，侧栏会话文案不变。原侧栏底部新聊天、13px 标志、右侧设置抽屉和历史返回修复均保留。
- 更新 `provider-v9-options.json`、`provider-equivalence-nested.json` 与受影响断言；ui-v9 增补纯列表/模型名、代理端无快速开关、名称与驱动说明、强度修正和 Codex 代理端三模式无 service_tier 检查。按指定命令串行运行 ui-v9、ui-v9-data、desktop-ui、desktop-ui-smoke、ui-v3～v8（含 ui-v6-hub）、provider-equivalence、provider-enable、phase-two，**14/14 个脚本一次通过，92 组 PASS，0 阻塞**；结果索引 `docs/design/ui-v9/implementation/model-menu-fix-tests.json`。
- 检查更新后的模型菜单、执行端菜单及代理端详情截图，无错位/溢出；`git diff --check` 通过。未 commit/push，未重启 43917，未运行真实 CLI/安装，未写用户真实设置。

### 2026-12-09 — 代理端名称派发与 MCP 可发现性

- 基于 HEAD `dbe9ed3`，新增 `core/provider-selection.mjs` 统一代理端解析：customProviderId 先精确匹配 id，再复用 profileAliasKey 按忽略大小写/空白的名称匹配；重名列出冲突 id。provider 优先官方 id/别名，未知时匹配代理端名称并使用默认驱动。runner、HTTP 新建与直接 API 路由共用解析，MCP start/run/reply/review/batch 与 CLI 沿原入口接入；会话和任务快照保存规范 id，停用代理端的新建限制与已有会话续接放行、直接 API 派发限制保留。
- 找不到或停用代理端时列出可用名称及驱动；误把代理端名称传给 model_profile 时保留模型别名列表，并提示使用 custom_provider_id 或 provider。MCP schema 说明 id/名称及 id 优先，派发 provider 不再受官方 id enum 限制；agent_list_sessions 在 modelProfiles 旁返回 proxies（id/name/driver/enabled/models），只选择公开字段，不含 apiKey。tools/list 引导查询该列表，未增加设置读写。
- ui-v9-data 新增临时设置/假 CLI 用例，覆盖名称及大小写空白变体、UUID 与名称冲突优先级、官方 id/别名优先、重名、停用/续接、直接 API 路由、模型配置误用提示、无密钥列表/错误，以及所有 MCP 派发入口、CLI --custom-provider-id、HTTP /api/start 与 /api/reply；同步 registry/v3 的 schema 断言。原 66 组 v9 argv/env 快照保持不变。
- 按指定命令逐脚本集中运行 ui-v9-data、provider-equivalence、provider-enable、phase-two、registry、v3、mcp-progress、nested-dispatch、ui-v9，**9/9 个脚本一次通过，47 组 PASS，0 阻塞**；未重复补跑。`git diff --check` 通过。未 commit/push，未重启 43917，未运行真实 CLI/安装，未读取或写入用户真实设置。

### 2026-12-09 — 侧栏删除确认、历史时间分组与失效代码清理

- 基于 HEAD `e692b99`。`monitor/app.js` 保存删除按钮原始 innerHTML/aria-label，确认态显示「确认?」，3.5 秒超时及请求失败后恢复原内容；`monitor/styles.css` 统一 row-mini-btn/copy-btn/meta-menu-item 的 danger+confirming 悬停/聚焦白字红底，侧栏删除按钮固定 34px 占位。
- 历史会话使用现有会话组的最大 updatedAtMs，按本地日历分为今天、昨天、7 天内、30 天内、更早，组内按最后活动倒序、空组隐藏；当前区与筛选/搜索流程保留。历史标题行保留清理按钮并增加详细/精简切换，默认详细，偏好保存在 localStorage `clef.historyView`。精简历史行 30px，仅显示单行标题，悬停/聚焦操作与选中样式保留，当前区仍为两行。
- 引用清理：先以 rg/符号引用核对实际 monitor HTML/JS、测试与截图脚本，再删除 5 个无调用函数 renderUsageSummary/sessionTime/permissionNotice/renderCustomDriverHint/renderCustomChoicePreview；移除旧调用链折叠的读写函数、state、签名及无生产元素的点击/键盘事件，删除旧 chainIndex 分支。样式清理覆盖旧侧栏调用链、旧新建页、旧设置卡片与旧中控，额外移除 398 个无生产引用的选择器分支；动态 CLI/品牌/Markdown/用量和状态类保留。删除 desktop-ui 的 3 条旧 chain-steps 缺省断言及 ui-v7 的旧 custom-name 样式断言；生产运行日志与手工验证入口保留。
- 删除自动回放不再读取的 5 份事件 fixture：`tests/fixtures/opencode/{S6,S11,free-model-attempt}.jsonl`、`tests/fixtures/pi/S6.jsonl`、`tests/fixtures/dsh/S6.jsonl`。现有 provider 回放实际消费的 S1/S2/S3/S4/S5/S7/S8/S9/S10 与手工真实验证脚本保留。
- ui-v9 新增真实 Chrome 断言：时间组顺序、最后活动而非创建时间、空组隐藏、搜索/执行端筛选、当前区保留、精简选择/悬停/刷新持久化；浅/深色确认态悬停/聚焦的白字红底、宽度稳定、超时 SVG/aria 恢复及请求失败恢复。修正测试重置筛选后误开弹层遮住待测行的步骤。指定 UI 定向项最终 **10/10 通过**；随后仅运行一次 `run-regressions.mjs all`，**36/37 脚本通过，213 组 PASS，0 阻塞**。
- 全量唯一失败：`tests/desktop-runtime-selftest.mjs:69` 要求双语 README 包含 `Xcode`；当前并行编辑的 README 均缺该词，`e692b99` 版本均满足该断言。按约束保留 README 与断言，未以修改文案或放宽测试消除此失败。完整结果及 CSS 审计：`docs/design/ui-v9/implementation/sidebar-cleanup-checks.json`。
- 已检查 `10-sidebar-history-light.png` 与 `11-sidebar-history-compact-dark.png`（同目录，1440×900 @2x），分组、行高、操作按钮和深色样式无错位溢出。历史文档仅列候选、未修改或删除：`docs/ui-redesign-plan.md`（旧 UI v2 草案状态）、`docs/ui-v7-plan.md`（旧基线与旧设置布局）、`docs/desktop-master-chat-plan.md`（旧基线、待确认状态）。
- `git diff --check` 通过；未 commit/push、未重启 43917、未运行真实安装/CLI 会话、未写用户真实设置。本轮未写入 README.md、README.zh-CN.md、docs/images/、scripts/readme-screenshots.mjs 或并行变更的 .gitignore，未回退这些文件的并行修改。

### 2026-12-09 — 会话聊天架构阶段 A：地基

- 依据 `chat-architecture-proposal.md` 和 `master-chat-ux-plan.md` 的已确认交互实施 A。六个执行端仍为每轮 exec；未实现阶段 B 的常驻宿主、原生双向协议、租约或轮内审批。保留本轮开始前的侧栏分组、双语 README、截图/脚本及其他未提交改动；不提交、不 push，不重启 43917，不执行真实安装/CLI，不读写用户真实设置。
- 新增 `core/session-commands.mjs`：统一接收 send/stop/resume/queue-edit/queue-remove/queue-send-now；先同步追加 `command.accepted {clientMessageId, commandType, content, ts}`，再异步投递。新建会话携带 `start` 与客户端生成的 sessionId；命名配置/代理端解析及下一次发送参数快照沿用 runner。保留新主会话的 master 身份，队列编辑与领取共用命令锁，立即发送优先于原队列；同一 clientMessageId 幂等。
- `core/store.mjs` 在原 events.jsonl 投影 accepted→pending、dispatching→starting、delivered→running、turn_complete→completed/interrupted，以及 rejected/unknown。worker turn_start 按 clientMessageId 更新原 turn，不重复；队列直接投影已接受、未领取的 send，旧 queue 文件仍可读取。新增 `command.dispatching {ownerPid}` 作为持久领取记录，未知投递不自动重发；`queue.paused/resumed` 记录暂停与恢复。队列消息不挤掉最近 20 轮窗口中的活动轮次。含 v2 命令的日志保持追加，避免旧 10 MiB 轮转丢失命令/回执；纯旧事件及文本日志保留原轮转，旧文件不迁移。
- `core/runner.mjs`、`worker-exec.mjs`、`direct-api.mjs` 写入实际投递回执与 `process.started`。exec 的 delivered 表示进程 argv/标准输入已投递；直接 API 在成功响应头后确认。未确认且投递进程已退出时标 unknown，不做自动重投；支持启动前取消、原生 id 存在/不存在的两种继续路径、停止级联下级、停止后暂停队列、显式继续/新发送恢复。一次 turbo 重试保留 `sessionPermissionMode`，下一轮恢复原默认权限。
- `monitor/server.mjs` 新增 `POST /api/sessions/command`（202 接收回执）和 `GET /api/stream`；原 start/reply/queue/remove/interrupt 是同一命令路径的兼容封装，保留过期问题回复的 409、排队 item 等返回。`core/session-stream.mjs` 零依赖 SSE 输出 reset/list/projection；projection 含 patch/turns/turnOrder/etag，重连发送新快照，绝不重发用户命令。监听会话索引、活跃/订阅会话的 events/live 文件；文件监听适配当前沙箱，避免目录监听的 EMFILE。前端连接期间停止定时 GET，断线兜底降至活动 5 秒/空闲 15 秒。
- 六个 `adapters/*.mjs` descriptor 声明 exec/queue/signal/replay/launch-flags；rewind/compact/contextUsage/imagePrompts 为 false，fork 保留各端实际能力；bridge-info 和受管会话记录下发能力。直接 API 下发 http/abort/replay 等自身能力。MCP agent_start/reply/run/review/batch 和 0-token agent_wait 的既有调用语义保持，tools/list 字符预算测试仍小于 12000。
- `monitor/app.js`、`index.html`、`styles.css`：发送即插入用户气泡并清空输入，按 clientMessageId 对账；失败/未知气泡提供重试和放回输入框。输入卡按状态与能力切换发送/排队/停止/停止中/继续，Esc 停止、⌘↩ 打断发送，停止防连点 10 秒上限及结束后 500ms 冷却；停止无需确认，显示级联数量。继续用小标签显示，排队消息位于流末尾，可编辑/移除/立即发送；Codex 沙箱拒绝提供单轮完全访问重试。主会话、子会话、直接 API、分屏和中控复用这些投影与操作；中控透传 clientMessageId、投递状态和级联停止数量，已移除/被重试替代的轮次及尚未执行的用户排队消息不生成额外步骤卡片。
- 清理发送/停止二次确认、外部主会话子会话的禁用分支、橙色“下一轮生效”、独立思考胶囊/重复进行中计时、顶部中断按钮及其事件/CSS、无引用 composer 状态/函数和接口搬迁后的 import。删除原“工具结束后保留执行状态 10 秒”的时间判断，阶段只随真实事件变化；计时统一为“12 秒 / 3 分 05 秒 / 1 小时 02 分”。删除、清理历史、工作树操作的既有确认未改动。
- 新增 `tests/chat-foundation-selftest.mjs`、`chat-foundation-ui-selftest.mjs`；覆盖 pending 对账、幂等/未知投递、跨进程日志持久性、队列窗口/编辑/移除/优先投递、SSE 增量/重连、原生历史去重、两种继续、级联停止、输入卡各状态/Esc/10 秒防连点、失败恢复、单轮提权、真实事件阶段与能力下发。同步更新 desktop、UI v3/v4/v7/v8/v9、nested-dispatch、direct-api、v3、workspace、optimization 等失效断言，保留其他行为与安全断言。
- 测试统一使用指定 headless Chrome、假 CLI 和临时 HOME/CLEF_HOME。只跑一次全量：`clef-all-zaaXrJ` 为 35/39、0 阻塞；desktop（新增客户端 id 字段）、question-resolve（兼容 409）、optimization（多事件 JSONL/独立命令轮次/外部子会话开放）、workspace（忙时回复改排队）四项修复后均单独通过。变更影响的新增数据/UI、桌面实页、v9 数据/界面随后定向验证通过，最终累计 **39/39 脚本通过、225 PASS 分组、0 阻塞**。原全量及逐项补跑来源见 `docs/design/chat-foundation/checks.json`，未把累计结果冒充一次全量结果。
- 已逐张检查 `docs/design/chat-foundation/chat-{light,dark,narrow}.png`，分别为 1440×900 @2x 浅/深色及 600×900 @2x 窄屏；继续标签为紧凑尺寸，操作与输入卡无横向溢出。v9 实页截图仍输出在 `docs/design/ui-v9/implementation/`。`git diff --check` 通过。
- A 的边界：exec delivered 尚不是模型协议级 ACK；继续仍发固定指令，缺少 nativeSessionId 时重放原提问；沙箱提权重试整轮，不做运行中审批。SSE 监听 Clef 文件；独立 CLI 原生历史尚未接入 SSE 文件监听，仍在打开/刷新时回读，终端所有权同步留给宿主。B 可复用命令接收/领取、回执、clientMessageId 投影、SSE 与能力字段，仅替换投递端并增加宿主/租约/原生审批。真机验收留给主会话：真实六端首轮与续接、原生终端接管、真实沙箱拒绝样例。

### 2026-12-09 — 阶段 A 验收修复（六项）

- `monitor/app.js` 顶栏权限改读 sessionPermissionMode。`core/{session-commands,runner,worker-exec,store}.mjs` 和 `monitor/server.mjs` 传递单轮 permissionOverrideOnce/retryTurnId：提权重试在 pending、运行中和完成后均以“以完全访问重试 / 本轮完全访问”文字显示，保留原问题且不再重复用户气泡；会话默认权限仍为自动。
- resumeQueue 只投影为控制命令，保留接收/投递回执与错误反馈，不创建 turn；前端同样不插入乐观继续轮次。继续、已停止、提权重试和单轮完全访问共用 turn-note 灰色文字样式，无底色、边框或按钮交互。
- `monitor/styles.css` 与 queueMarkup 将排队消息改为右侧弱化用户气泡、虚线边框，下方“已排队 · 立即发送 / 编辑 / 移除”；主页面与消息流共用 760px 轨道，气泡限宽 85%，分屏/中控沿用相同组件，深色和窄屏无横向溢出。
- 停止约 4 秒主要来自 `core/process-tree.mjs` 的无条件 2.5 秒等待及进程检查开销；正常假 CLI 收到信号后仅延迟 30ms 退出。reapSnapshot 现每 25ms 检查已捕获进程是否退出，全部退出即返回；仅仍存活者等待原 2.5 秒宽限期后强杀，保留子进程回收与原 6 秒 supervisor 兜底。定向测得 Codex SIGTERM 206ms / Antigravity SIGINT 195ms；全量负载下为 504ms / 371ms，收到信号后均约 55ms，均小于 1 秒。
- 新增 1–5 的真实 Chrome 断言及正常信号停止/强杀宽限时序断言，`tests/fixtures/fake-cli.mjs` 增加只用于测试的响应信号场景与时间戳。四个指定定向脚本通过，气泡对齐修正后 UI 单项通过；随后一次全量 **39/39、226 PASS 分组、0 失败、0 阻塞**（`clef-all-bwSWpl`），未发生全量补跑。结果及截图清单：`docs/design/chat-foundation/acceptance-fixes-checks.json`；已检查同目录 chat/queue 的浅色、深色、窄屏六张 PNG。
- `git diff --check` 通过。未进入 B，未新增依赖、commit/push、重启 43917、运行真实 CLI 或写入用户真实设置；保留既有未提交改动。

### 2026-12-10 — 阶段 B：常驻会话宿主

- 新增 `core/session-host.mjs`、`session-runtime.mjs`、`session-supervisor.mjs`：每个支持的会话使用一个 detached 宿主，另外每个 Clef 状态目录有一个 detached 守护进程用于宿主意外退出后的接管。`state/hosts/<id>/lease.json` 保存 pid/generation/owner/acquiredAtMs；所有宿主事件、投影和元数据写入持租约锁校验 generation 和 PID。命令仍在原 events.jsonl，runner 准入后的安全任务快照写入同目录 inbox.jsonl；不迁移旧文件。
- `core/runner.mjs` 在原有派发树、额度、工作区写锁、批次和工作树准入后选择常驻或 exec；MCP/CLI 的常驻调用补写 command.accepted/dispatching，宿主写投递回执。`core/session-commands.mjs` 沿用统一 HTTP 命令入口；运行中默认插话，显式 queue 保留排队快照，stop 继续级联停止。插话按 clientMessageId 投影到当前 turn，不增加轮次；失败保持错误状态并提供显式重试/放回输入框，未知投递不自动重发。resumeQueue 仍不生成轮次。`core/store.mjs` 增加 injections、approval.requested/resolved、单轮 permissionEscalated 的投影；本会话允许的授权摘要从日志恢复，不存密钥。
- 新增 `core/session-protocols.mjs`。本机只读确认 Codex 0.173.0、Claude Code 2.1.330，Codex 的 experimental JSON schema 生成在临时目录；`tests/fixtures/resident-protocol.json` 固化所用方法的 required/field 清单，假 CLI 拒绝不匹配的字段。Codex 使用 initialize(clientInfo/capabilities.experimentalApi) → initialized → thread/start 或 thread/resume；检查 userAgent/codexHome/platformOs 和 thread.id/status。turn/start 使用 threadId/input/clientUserMessageId/model/effort/serviceTier/approvalPolicy/sandboxPolicy，插话使用 turn/steer 的 expectedTurnId，停止使用 turn/interrupt。消费 item/started、item/completed、agentMessage/reasoning delta、tokenUsage、turn/completed；审批响应使用 accept/acceptForSession/decline 或 permissions/scope。代理端沿用原 prepareWorkerCommand 环境，完全不传 service_tier/serviceTier。
- Claude 沿用既有模型、MCP、认证、代理门禁、权限和共享拒绝表的启动参数，增加 input/output stream-json、verbose 和 permission-prompt-tool=stdio；通过 control_request/control_response 初始化（省略未配置的可选 hooks，不传 null）、interrupt、set_permission_mode、set_model、apply_flag_settings，用户消息写入 user/message/uuid。session_state_changed 的 idle/running/requires_action 是空闲判断依据，缺少声明时保持 unknown，不按计时猜测。常规多轮复用一条 CLI 进程，原生中断保留进程；Claude 没有独立 resume 控制请求，用户点击继续时用 --resume 重开并接续 CLI 报告的中断/延迟任务，不发送固定中文续接词。若 CLI 已恢复为空闲而没有报告可续接任务，明确提示发送消息继续，不伪造协议或自动重放原问题。Codex 的继续使用原生 thread 上的空 input turn，不增加用户提问。
- 默认开启常驻、空闲 10 分钟、最多 8 个原生进程。回收前查询 Codex thread/read 或检查 Claude 权威 idle；busy/unknown 不回收，满额回收最久未用且确认 idle 的会话，无可回收者仅该轮回落 exec。释放租约与 runner 入箱共用启动锁，避免回收/新消息竞态。意外退出有原生 ID 则恢复原生上下文；投递未确认先标 unknown，绝不重发；无原生 ID 则失败并提示重试/新建。CLI 退出时回收已捕获的子进程。工作目录、认证/代理连接和启动权限变化后重新连接原生会话。
- Codex 不兼容版本、初始化/必需字段失败或原生连接失败，只在投递用户输入前回落 exec，并记录 host.fallback/reason；已尝试投递之后只返回 rejected/unknown，不做跨驱动重发。会话/bridge-info 下发实际 transport、steering、interrupt、resume、approvals；其余四端继续 exec。`mcp/server.mjs` 对宿主内的常驻 MCP 子进程按当前 activeTurnId 和租约 generation 更新派发身份，agent_wait 的阻塞机制与 tools/list schema 不变。
- 新增 `core/session-terminal.mjs`：网页终端接管与复制接管命令都先交出租约、关 CLI，再由终端包装进程领取 terminal 租约并打开同一原生会话。终端正常退出由 finally 交回；包装进程意外退出由守护进程核对原生 PID、回收孤儿 CLI 再接管；未启动的终端接管票据 2 分钟后回收，过期票据不能领取租约。删除/清理已完成会话先关闭宿主，删除其 inbox/私有任务文件，避免宿主复活记录。
- `monitor/{app.js,index.html,styles.css,server.mjs}`：常驻运行中主按钮为插话，⌘↩ 排队，空输入/Esc 原生停止；插话在当前轮右侧显示文字标签和用户气泡。四种审批操作在输入卡上方展示，子会话审批同时出现在主会话、中控步骤/详情与实时分屏；单轮完全访问仍不污染默认权限。宿主状态仅在更多菜单展示。设置保持手动保存，通用新增 enabled/idleMinutes/maxSessions，代理端新增 residentSession 独立开关。中控仅在含审批卡片时增高并滚动，保留其他区域布局；浅/深色与窄屏截图在 `docs/design/chat-resident/`。
- 新增 `tests/session-host-selftest.mjs`、`session-host-ui-selftest.mjs` 和双向协议假 CLI/环境/字段契约。覆盖多轮、插话/拒绝重试、中断/原生继续、四种审批/拒绝表/授权跨回收恢复、握手回落、无原生 ID 的崩溃、宿主 SIGKILL 接管、generation 拒写、idle/unknown/LRU/上限、终端租约/孤儿进程/过期票据、monitor/MCP 重启存活、删除不复活、代理端/全局开关、无密钥输出和 MCP tools/list <12000。指定 A/UI v3–v9/桌面/中控脚本定向通过；首次全量 `clef-all-EpSDa3` 为 **41/41、241 PASS、0 失败、0 阻塞**。截图复查后补齐中控审批可见性及插话失败恢复，并作最终回归，结果见下。
- 本轮未新增依赖、commit/push、重启 43917、运行真实 CLI 对话/安装或写入用户真实 ~/.clef；保留原有 README、截图、脚本、侧栏和阶段 A 未提交改动。测试均使用临时 HOME/CLEF_HOME、假 CLI 和指定 headless Chrome。真实 CLI 只读协议字段已核对，模型对话、真实审批/代理端和 macOS 终端窗口交接仍留主会话真机验收。
- 留给 C：其他执行端可复用 NativeTransport 的初始化/发送/插话/中断/审批/空闲接口及租约/投影/SSE；rewind、原生 fork、compact、contextUsage、imagePrompts 没有提前开放。MCP 的既有 Codex fork 仍使用原 exec 路径；常驻能力里 fork 为 false。原生结构化提问/动态工具请求不伪装成权限审批，未支持的请求明确返回协议错误；原有 bridge question 文本流程保留。
- 最终代码全量 `clef-all-XiZMUW` 为 39/41、0 阻塞。两项定向修复：optimization 假 CLI 的 grandchild 文件出现时 nativeSessionId 尚未落盘，改为等待原生 ID 后再验证原生 ID 中断接口，原断言不变；守护进程在旧快照和主动关闭之间有竞态，恢复启动与失败状态写入现均在锁内核对当前 PID/generation/requestedClose，补确定性的“主动关闭不能被旧守护快照复活或覆盖”断言。`clef-fix-8ueLWV`（optimization）和 `clef-fix-Z7Z0CI`（session-host）分别补跑通过。最终累计 **41/41 脚本、241 PASS 分组、0 未解决失败、0 阻塞**，未再次重跑全量；来源、逐张截图检查与约束核对汇总在 `docs/design/chat-resident/checks.json`。七张 PNG 已逐张检查，中控审批按钮全部处于视口内，常驻设置的开关/分钟数/上限可见，浅深色和窄屏无横向溢出。`git diff --check` 通过，仓库 HEAD 仍为 e692b99。


### 2026-12-10 — 阶段 B 真机验收修复（六项）

- `core/session-protocols.mjs` / `session-host.mjs` 在 Codex `turn/started` 写入 `turn.native {turnId, nativeTurnId, clientMessageId}`；`core/store.mjs` 保存原生轮次映射，`adapters/codex.mjs` 读取真实 rollout 的 `UserMessage.client_id`。`monitor/server.mjs` 按原生 turn id 优先、client UUID 其次合并历史，时间边界只保留作旧记录兼容；刷新后仍只有一轮。
- Claude 按已投递 user UUID 集合等待 result，支持真实 `user_message_uuid/user_message_uuids`，既不在首个 result 提前结束，也不因多条注入被合并进一个 result 而卡住；权威 idle 或中断可结束本轮。输出持续归入同一 Clef turn。领取插话时若该轮已经结束，明确 rejected 并保留重试入口，不再让异常关闭宿主。
- Claude 常驻能力改为 `resume:"replay"`；继续向同一进程发送固定续接指令，只显示继续标签，不再为继续重开 `--resume` 进程或报“已恢复为空闲”。通用规则：原生继续收到明确协议拒绝时退回 replay；未知投递不重发。同步架构和 UX 文档。
- `core/policy.mjs` 提取交互式硬拒绝判断，宿主仅对共享不可逆命令黑名单自动拒绝（包含 Codex `commandActions` 的未包装命令），Turbo/会话授权自动允许，其他请求显示审批卡片。接受编辑下的 git init、只读写入/提权请求不再被 exec 白名单静默拒绝；卡片显示原因与只读提权提示。
- Codex 同 item id 只写一次 action，后续写 action.updated；投影更新原步骤状态、输出、退出码及耗时，真实 declined/failed 状态保留。新进程才写 process.started，复用写 host.reused；queue.resumed 仅在恢复暂停且非空的队列时写。
- `tests/fixtures/native-protocol/` 新增真实回放夹具、来源说明与协议回放 CLI：Codex 0.173.0 经已配置 ocgo / deepseek-v4.1-flash 新录 8 次用户提交、427 帧（含 115 条原生历史），覆盖首/续轮、turn/steer、中断/原生继续、审批拒绝/允许、thread/read 与 rollout 回读。Claude 2.1.330 使用补充要求前已录的 8 次提交、217 帧（含 25 条历史）；ocgo 配置为 OpenAI Responses，Claude 驱动仅支持 Anthropic Messages，补充要求后未新增官方账号对话。单独结果、合并结果两种调度均用真实 assistant/result 帧回放。
- ocgo 条目（含模型/配置）仅脚本复制到临时 CLEF_HOME，独立端口 52509；密钥只在隔离 settings 和子进程环境中使用，帧持久化前脱敏，未输出到日志/事件/夹具。录制目录及所复制设置已删除；官方旧录制的临时目录也已删除。未修改用户真实设置、README、README.zh-CN、docs/images 或 readme-screenshots 脚本；未新增依赖、commit/push 或重启 43917。
- 补充 `session-host-selftest` / `session-host-ui-selftest`：真实帧历史按 id/UUID 去重、插话多结果/合并结果、同 PID replay、接受编辑/只读审批、硬拒绝、原生继续回落、迟到插话回执、单命令步骤以及进程/队列事件计数。指定六项脚本逐项通过；最终一次全量 `CLEF_TEST_CHROME_ALLOW=1 CLEF_TEST_CHROME_BIN=… node tests/run-regressions.mjs all` **41/41、244 PASS、0 失败、0 阻塞**，结果目录 `clef-all-nZQP3T`。页面截图在 `docs/design/chat-resident/recorded-{codex-dedup,claude-replay,readonly-approval}.png`，已逐张检查；原有浅/深色、窄屏、中控与分屏断言全部保留并通过。

### 2026-12-10 — 阶段 C：六执行端、检查点与上下文操作

- 新增 `core/session-protocols-extra.mjs`，继承 B 的 NativeTransport，接入 OpenCode/Antigravity/dsh ACP 与 pi RPC；四个 adapter 增加 residentTransport，沿用 session-host/租约/命令日志/SSE/审批与单代理端开关。版本候选还须握手验证会话、模型和配置能力；不兼容、认证不可用、所选模型/强度/权限无法兑现时，在用户输入投递前按会话回落 exec。握手前的旧格式输出不算作本轮回复；exec fallback 清除已释放宿主的 CLEF_SESSION_HOST/CLEF_HOST_GENERATION 与 residentTransport 标记，避免 MCP 误判只读、终端接管误走旧租约。宿主检查点写入同样校验 generation，尚未启动 CLI 的宿主遇过期租约也会退出。已确认或未知投递不跨驱动重发。
- ACP 实现 initialize(v1)、session/new、resume/load、prompt、cancel、request_permission、update；以握手中的 fork/images 与实际 usage_update 声明能力。OpenCode 1.19.6 模型通过 configOptions/set_config_option 选择，内置 /compact 虽未列在 available_commands_update，已用源码和真实协议验证。ACP 如实采用 queue/native interrupt/replay/interactive；没有运行中注入协议。dsh 已由官方文档确认 `dsh --profile acp`，保留原 patch 和日志上传关闭策略，未安装 CLI。
- pi 使用 --mode rpc，验证 get_state，接入 prompt/steer/abort/clear_queue/clone/compact/get_session_stats；等待 agent_settled 而非 agent_end。当前占用仅来自 contextUsage.tokens/contextWindow，不使用累计 tokens。既有 guard 在 RPC 中用 extension_ui_request/select 接入同一四按钮审批；共享硬拒绝、Turbo、会话授权规则与 B 相同。未知可选 RPC 命令按能力缺失安静回落 exec，不产生错误气泡。
- Codex 增加 thread/fork(lastTurnId)、thread/compact/start；真实 contextCompaction 步骤完成后继续等 turn/completed，防止压缩未结束就发送下一轮。Claude 分叉使用 --resume/--fork-session/--resume-session-at（原生 assistant UUID），compact 仅 commands 声明后开放。当前上下文只接受 Codex modelContextWindow、Claude 最后一项 usage.iterations 加对应 modelUsage.contextWindow、ACP usage_update 或 pi contextUsage；缺数据隐藏，压缩后不保留旧占用。
- 新增 `core/session-features.mjs`：统一命令入口增加 compact/fork/rewind/undo；turn.snapshot、session.forked 保存分叉历史与父会话关联，不重放旧命令。Codex 可按原生轮、Claude 按 assistant UUID 分叉；ACP/pi 末轮用原生 fork/clone，其他历史边界用保留用户/助手文本建立新上下文；原生分叉失败而回落 exec 时同样带入历史。没有适用原生对话 rollback 时，用检查点恢复工作文件、view.rewound 截断 Clef 视图，保留历史接续新上下文。继续遵守未知投递不重发。
- 新增 `core/checkpoints.mjs`，host 与 worker-exec 每轮捕获/完成，写 turn.changes 摘要。git 用 stash create，捕获不改工作区、索引、HEAD/分支；非 git 为保证外部 CLI 写入及宿主崩溃后可恢复，轮内暂存有界基线，结束只留实际改动文件前像。数据在 state/sessions/<id>/checkpoints，目录 0700/文件 0600，64 MiB/会话、8 MiB/文件、轮内前像最多 32 MiB、diff 预览每轮最多 2 MiB。回收最旧检查点，同步隐藏不可恢复入口；会话删除一并清理。恢复仅处理工作文件，不回退 Git 提交、索引或分支。
- monitor 增加 checkpoint/restore-preview 接口，diff 全文按需读取并按保存的代理密钥脱敏，不写入事件。撤销/回退均须列出文件后二次确认，明确这些文件之后的修改也会覆盖；恢复前释放宿主，终端仍持租约时先退出接管。前端每轮悬停菜单仅展示支持的复制/分叉/回退；侧栏 ↳ 标明父会话，命令回执对账后跳转，断线轮询也支持。更多菜单与 / 补全仅展示支持的 /compact；压缩分隔线、逐文件 diff 卡片、底部真实上下文占用（>80% 变色）沿用浅/深色与窄屏样式，无独立布局或新依赖。
- 新增 `tests/chat-coverage-{selftest,ui-selftest}.mjs`、四端协议假 CLI/真实回放及规范夹具；验证同 PID、多轮、中断/replay、插话/排队、审批、握手与配置/可选 compact 降级、分叉降级保留历史、git/非 git 实际恢复、崩溃后原始前像、容量回收、diff 统计、fork 关联与原生边界、压缩分隔线、上下文与入口隐藏。旧 VM 测试补检查点 IO stub；A 只更新新开放的 rewind 断言，Claude fork 仅更新对应 24 个 argv 快照。原生单命令 UI 断言先展开既有折叠组，仍严格要求一条命令。
- 真实录制：OpenCode 1.19.6 ocgo/DeepSeek 144 帧（8 次提交中保留 6 个场景，含真实拒绝/允许审批），Codex 0.173.0 ocgo/DeepSeek 71 帧（4 次，含按轮 fork、原生历史和 compact），agy 1.5.26 仅 6 帧真实握手/认证探测、0 次模型提交。agy 隔离认证未完成，pi/dsh 本机未安装，后续对话用明确标记的官方规范夹具。初始 5 次 OpenCode 探测因尚未按 configOptions 选中 ocgo 而使用内置模型，已剔除并纠正；本轮总计 17 次提交，保留的模型录制均为 ocgo/DeepSeek，未新增官方 Codex/Claude 对话。只复制 ocgo 条目至临时 HOME/CLEF_HOME、独立端口；密钥不进入帧/事件/日志，流式绝对路径跨 chunk 脱敏；录制目录与复制设置均已删除。逐端来源及原始字段见 native-protocol/README.md。
- 全量 `clef-all-iDTIod` 为 **34/43、0 阻塞**。定向修复旧 VM/能力断言/argv 快照、exec 假 CLI 握手拒绝及步骤折叠组等待，以及上述真实回落逻辑后，9 个失败脚本逐项通过；最终累计 **43/43 脚本、252 PASS 分组、0 未解决失败、0 阻塞**，非宣称单次全量全绿。C 数据、宿主数据/页面、嵌套派发修复后亦通过。页面补跑有一次子审批冒泡等待超时，随后同断言完整通过，未降低断言。逐脚本结果来源在 docs/design/chat-coverage/regression-checks.json；MCP tools/list <12000 与嵌套派发终止断言保持通过。
- 五张 PNG 在 `docs/design/chat-coverage/`：diff-context-light/dark/narrow、compact-light/dark；1440×900 @2x（窄屏 600×900 @2x），已逐张检查，无错位或横向溢出。未 commit/push、重启 43917、安装 CLI、写用户真实设置或修改 README.md、README.zh-CN.md、docs/images/、scripts/readme-screenshots.mjs；保留原有改动。后续真机验收重点为 agy/pi/dsh 可用后的多轮、审批/中断，以及大项目检查点性能。

### 2026-12-10 — 阶段 C 验收修复：影子 Git、真实 HOME 握手与界面

- `core/checkpoints.mjs` 改为异步影子 Git：`GIT_DIR` 位于会话 checkpoints/shadow.git，显式 `--work-tree=cwd`，不再执行 stash create 或逐轮读取/复制文件前像。复用私有 index 的 stat 缓存，提交间计算 diff，恢复仅写确认过的工作文件；源仓库 index、对象、refs、config、reflog 的逐文件哈希在捕获/恢复前后完全一致。私有 Git 禁用用户 hooks/GPG/config 注入，仅读取全局 excludes 与项目 info/exclude，工作区 .gitignore 同样生效。
- 中央排除表包含依赖/构建目录与 `.omo`、Claude/Codex/OpenCode 纯运行时目录；保留 `.claude/commands` 等用户内容。文件数达到 20,000、单次扫描超过 1.5 秒或私有对象超过 64 MiB 即停用本会话追踪并异步清理私有对象；根目录和 HOME 不扫描。Git 子进程、目录签名分批扫描均有预算，命令接收不等待检查点；常驻握手与检查点并行。host/exec 接入异步完成，fallback 交出 generation 前等待私有 index 写入结束。停用轮只显示「目录过大，未启用改动追踪」，恢复菜单随可用性隐藏。
- `session-protocols*.mjs` 将 initialize、session/new/load/resume/fork、配置请求及相应 Codex/pi 初始化请求设为 60 秒，普通请求仍为 8 秒；阶段由真实启动/投递事件驱动。不兼容标记或明确缺少方法/参数才粘性回落；超时、启动失败仅本轮回落，下轮重试原生。假 CLI 覆盖 initialize 9 秒 + session/new 6.5 秒、启动失败后恢复 ACP、不兼容仍保持 exec；未知投递不重发。OpenCode 常驻 MCP 配置显式带入隔离 CLEF_HOME/宿主身份/端口，避免真实 HOME 配置覆盖当前会话身份。
- `monitor/app.js/styles.css/index.html`：diff 隐藏原始 Git 文件头，增删行用淡绿/红底，hunk 淡化，超过 80 行可展开；撤销是带图标和悬停/聚焦态的文字按钮。懒加载与「显示全部」保存实际 details 展开状态，修复重渲染后自动收起。上下文改为工具栏执行端标识旁的圆环/百分比，>80% 变色，悬停显示已用/上限及本轮用量；移除旧独立占用行，有占用时隐藏重复的用量条。浅/深色、600px 窄屏及长 diff 均有断言与截图。
- 用户全量失败的原始日志定位到 `chat-foundation-ui-selftest.mjs` 导航后立即访问尚未创建的按钮；改为等待文档 complete 与按钮 resume 状态，不重试测试、不放宽业务断言。异步检查点导致旧 desktop/v3 VM 测试提前读取结果，现以终态 live 写入作为完成信号；流式清理、usage、失败与脱敏原断言全部保留。exec 专用假 CLI 显式拒绝 Codex/Claude 常驻握手，避免借超时退出；保留 runner 原 4 脚本并发契约，将计时基准放在其他脚本完成后单独运行。
- `adapters/opencode.mjs`、`worker-exec.mjs`、`process-tree.mjs`、runner：OpenCode exec 启动独立进程组，先 SIGINT，150ms 后 SIGTERM、350ms 后对已捕获的所属进程组 SIGKILL；普通响应和忽略双信号均有真实进程计时测试，其他执行端宽限不变。已验证响应型 Codex/agy/OpenCode 停止 358/364/389ms，忽略 INT/TERM 的 OpenCode 658ms，均不走 supervisor 兜底。
- 新增 `checkpoint-selftest.mjs`：194 文件项目最终全量中的 9 次预热样本开始快照中位 68.4ms，结束含统计中位 81.1ms（两端均断言 <100ms，最终 9 个样本也全部 <100ms）；20,000 文件非 git 目录准入 135.4ms，事件循环持续响应，后续轮直接跳过。HOME/根目录 <100ms；10ms 注入预算实际取消 Git 并在 400ms 内返回。测试覆盖全局/本地忽略、`.omo` 20,000 文件不计入上限、嵌套新增文件恢复及用户 Git 数据零写入。
- 真机用 **真实 HOME + 原有 oh-my-opencode + OpenCode 1.19.6 + ocgo/deepseek-v4.1-flash**，CLEF_HOME/XDG data/state、端口 57087、两个新 Git cwd 均隔离；每次 CLI spawn 断言 cwd 在隔离目录中。initialize 2,410ms，session/new 4,806ms，成功 ACP；首/续轮 PID 49296 相同，发送接收 15.1ms，续轮 10.1 秒。原生停止 545ms、继续同 PID；exec 停止 441ms。四按钮审批的允许/拒绝均生效；仅 note.txt 计入 +2 −1、`.omo` 无噪音，UI 撤销恢复原文件。20,000 文件项目接收 78.2ms，追踪停用且菜单隐藏，CLI 正常完成。
- 真机共 14 次短提交（含三次前置定位尝试），全部 ocgo/DeepSeek；最终 7 次验证保存 165 帧于 `native-protocol/opencode-1.19.6-real-home.json`，增加真实插件环境回放断言与来源说明。系统 ps 在工具沙箱中不可用，只读自登记 argv/PID 台账用于所有权核验；初版 Node 台账读取器每次启动约 1.3 秒，造成验证端数秒延迟，改用 30–80ms 的 Python 读取器后记录上述真实停止耗时，没有改动 CLI 协议。OpenCode 全局配置哈希不变；事件、日志、夹具及延迟留下的插件日志均核对无代理密钥，录制目录（含插件延迟创建的文件）与复制设置已全部清理。
- 图像：`docs/design/chat-coverage/diff-context-{light,dark,narrow}.png`、`compact-{light,dark}.png`；真机 diff 浅/深/窄、审批、大目录提示在 `docs/design/chat-coverage/acceptance-fixes/`，结果为 `real-checks.json`。均逐张查看并确认无横向溢出；真实 OpenCode 未报告上下文上限，圆环用协议自测截图核对，不伪造真机占用。
- 进一步性能定位：Git trace2 确认每次私有 commit 会启动 maintenance 子进程，现只对影子库关闭自动维护；容量仍按 64 MiB 检查。结束统计读取 `git add` 后已固定的私有 index，与提交并行，双方使用完全相同的 tree；展开 diff/恢复仍严格使用 beforeCommit/afterCommit。新增轮内 .gitignore 变化断言，排除项按该次快照返回，避免状态跨快照污染。未通过放宽 <100ms 断言消除性能失败。
- 首次全量 `clef-all-WtcxWv` 为 40/44，修复旧 VM 终态等待、exec 假 CLI 原生拒绝与原并发契约；第二次 `clef-all-gutfht` 为 42/44，定位并修复 Antigravity exec 的 stream-json 被误判为 Claude 常驻（限定 permission-prompt-tool），以及结束统计中位 113ms 的实际性能缺口。失败项均定向通过后，最终完整运行 `CLEF_TEST_CHROME_ALLOW=1 CLEF_TEST_CHROME_BIN=… node tests/run-regressions.mjs all`：**44/44、257 PASS、0 失败、0 阻塞**，`clef-all-aFVyON`，不是累计拼接结果。完整日志索引、每次全量与定向结果及计时样本在 `docs/design/chat-coverage/acceptance-fixes/regression-checks.json`。最终全量停止样本为 Codex/agy/OpenCode 559/474/471ms、忽略双信号的 OpenCode 844ms，均在 1 秒内且不使用 supervisor 兜底。
- `git diff --check` 通过；未 commit/push、未重启 43917、未安装 CLI/新增依赖、未写用户真实 Clef 设置，未修改 README.md、README.zh-CN.md、docs/images/、scripts/readme-screenshots.mjs 或既有 .gitignore 改动；原先 A/B/C 与侧栏未提交改动均保留。

### 2026-12-10 — 阶段 C 第二轮验收修复：可选配置、SSE 对账与应用内确认

- `core/session-protocols.mjs`、`core/session-protocols-extra.mjs`：可选模型设置、思考强度和 fast 被拒绝或不存在时只降低对应能力，不回落 exec。ACP 根据实际 configOptions 映射 variant/reasoning（含分组选项与返回的真实 value），没有选项则忽略 high，界面隐藏不支持的选择器；OpenCode 启动配置明确选择代理端模型。Codex 仅在明确 RPC 拒绝、确认未投递时去掉被拒绝的可选参数，投递未知不重发；Claude/pi 同样保留常驻。可选 compact 缺失只隐藏 compact，仍保持原生宿主。必需协议/权限能力缺失仍按原契约处理。
- `core/session-host.mjs` 及时下发运行后更新的能力；`core/runner.mjs` 识别旧版本“缺少思考强度/模型配置”造成的粘性回落，下一轮允许重新握手，真实协议不兼容仍保持原回落规则。六个驱动的可选设置拒绝、ACP 无 high、variant 映射、旧回落恢复均有假 CLI/回放断言。
- `monitor/app.js`：自动选中会话之后再建立 SSE 订阅，修复最初订阅 sessionIds 为空而只有侧栏更新的路径；独立缓存完整流投影，乐观消息仅在收到相同 clientMessageId 的真实详情时对账，渲染不再删除待确认消息。发送退出单轮聚焦，待发送状态也驱动标题状态。健康 SSE 时 focus/visibility 不触发 GET，兜底轮询只在断开时调度。
- `core/session-stream.mjs`：JSON 元数据的原子替换会令文件 inode 观察失效，现用内置 watchFile 的 250ms stat 观察跟随替换；events.jsonl 仍用原生 fs.watch。此为服务端文件观察，浏览器没有健康连接下的详情/列表轮询。新增正向验证：空闲 8 秒后只改元数据，SSE 仍推送新标题。
- 消息流改用相同节点的子树对账，未变化的 HTML 跳过，保留 diff/file 折叠状态、已加载 patch 与滚动位置。停止防连点只观察服务端快照，避免乐观“正在启动”与旧“已中断”投影误触发 500ms 冷却、吞掉刚完成后的沙箱重试。
- `monitor/index.html`、`monitor/styles.css`、`monitor/app.js`：撤销/回退使用同风格应用内 dialog，列出恢复文件、覆盖提示；回退明确移除本轮及其后聊天记录。取消/Esc、确认/Enter、快速取消再打开均有测试，修复原生 close 异步回调读取下一次决定的竞态。未改工作树原有确认流程。
- 首次全量 `clef-all-QthbB6` 为 44/45；Claude 插话测试暴露 turn_complete 先于 live.json 更新时的空运行轮次。`monitor/server.mjs` 现以同一 activeTurnId 的持久化完成事件校正临时 running 元数据；`session-host-ui-selftest` 固定制造该跨文件窗口并严格验证一轮与完成状态，不使用重试规避。
- 新增 `tests/chat-coverage-acceptance-ui-selftest.mjs`，覆盖真实新聊天表单→协议不兼容回落 exec→首次追问即时气泡/运行头部/终态、自动选择订阅、8.1 秒空闲零 GET/零流 DOM 变化、跨真实投影的 diff 节点保持、应用内确认与文件恢复，以及设置页手动关闭常驻后 exec 的 diff/撤销和不支持时隐藏上下文圆环。`chat-coverage-{selftest,ui-selftest}`、`chat-foundation-ui-selftest`、`session-host-ui-selftest` 及假 CLI 同步补断言；未放宽原有功能断言。
- 真机：真实 HOME/oh-my-opencode，原样复制唯一 ocgo 条目到临时 CLEF_HOME，使用原默认档位 deepseek-v4.1-flash / high / auto / fast=false；新 Git cwd 在隔离目录内且每次 OpenCode 启动前断言。OpenCode 1.19.6 两轮保持 ACP、同 PID、无 host.fallback；首条追问用户气泡 3.4ms，实际轮次仍继承 high/auto。initialize 2061ms、session/new 5166ms；8.4 秒空闲零 /api/session、/api/sessions 请求，零消息流 DOM 变化，展开/patch/滚动均保持；应用内确认成功把 note.txt 恢复为原内容。真实 OpenCode 未提供上下文上限，未伪造圆环。
- 新录制 `tests/fixtures/native-protocol/opencode-1.19.6-high-profile.json` 保留 105 帧：原始档位首轮、首条追问、真实文件编辑与允许审批；`native-protocol/README.md` 说明来源，也明确上一轮 real-home 使用简化 effort，未覆盖本次 high。一次预备验证误将后续审批命令当作发送命令、错误检查 effort 字段，改为检查实际轮次后完整验证通过；本轮共四次 ocgo/DeepSeek 提交，无官方账号对话。密钥、账号与绝对 HOME/隔离路径脱敏（含流式分片），隔离目录及复制设置已删除，真实 Clef/OpenCode 配置哈希不变。
- 定向数据/页面/宿主/ui-v9/桌面测试均通过；修正终态窗口后最终一次完整运行 `CLEF_TEST_CHROME_ALLOW=1 CLEF_TEST_CHROME_BIN=… node tests/run-regressions.mjs all`：**45/45、262 PASS、0 失败、0 阻塞**，`clef-all-97j5TP`，不是累计拼接。MCP tools/list <12000 与嵌套派发终止断言保持通过；检查点热开始/结束中位 63.5/74.9ms，20,000 文件判定 145ms（本轮未改检查点实现）。
- 截图与结果在 `docs/design/chat-coverage/second-acceptance/`：`confirm-{light,dark}.png`、`real-high-confirm-{light,dark}.png`、`real-high-diff-light.png`，均已查看；`real-high-checks.json`、`ui-checks.json`、`regression-checks.json` 保留真机、页面断言及两次全量/定向索引。未 commit/push、未重启 43917、零新依赖/真实安装、未写真实设置，保留 README.md、README.zh-CN.md、docs/images/、scripts/readme-screenshots.mjs、.gitignore 与原有未提交改动。

### 2026-12-10 — 阶段 C 第三轮收尾：续轮延迟、自动审批与遮罩

- 分段计时：`core/runner.mjs` 写入 `host.dispatch_timing`（认证/所有者检查、monitor 健康检查与总耗时），`core/session-host.mjs` 写入 `host.turn_timing`（accepted→start）与 `host.finish_timing`（checkpoint/idle/调度收尾）；SSE projection 附 pushedAtMs 和 list/detail 构建耗时。只记录数值与关联 ID，不记录认证环境。
- 真机基线确认主要延迟在 `cliAuth.inspect`：认证缓存为 30 秒，过期后会重跑 OpenCode --version/auth list；在隔离环境主动失效后，accepted→turn_start 从 71–136ms 升为 1182ms，其中认证/版本探测 1115ms，checkpoint 收尾 76–164ms。`core/runner.mjs` 对仍由 chat 租约持有、进程身份匹配的常驻宿主复用已握手的 transport，跳过安装/登录探测；冷启动与 exec 继续原有探测，回收时仍向 CLI 确认 idle。没有通过修改事件时间或伪造阶段隐藏等待。
- `core/session-host.mjs` 以完成事件已有的协议状态更新空闲标识，删除每轮收尾额外的 idle RPC；释放 finishing 后再做队列/派发收尾，检查点仍在上一轮发布完成前串行完成，不并发改写影子 index。宿主启动不再静态加载仅收尾/exec 回落使用的 runner；继续指令常量移至已有 session-runtime 并由 session-commands 原接口重导出，减少协议层循环依赖。两次初始探测的冷宿主启动为 225/281ms，完成导入整理后最终首轮 191ms。
- `core/session-stream.mjs` 将全局尾随防抖改为从首次变化算起的 30ms 合并窗口，持续通知不再无限延期终态；原子 JSON 的 stat 观察间隔改为 75ms。保留 SSE 健康时零 HTTP 轮询。孤立真机基线的终态到按钮切换原本为 49ms，没有稳定复现用户的额外 1.5 秒；新增持续 5ms 通知压力场景明确覆盖尾随防抖问题，修复后终态切换 <200ms。原有停止后的 500ms 点击冷却保留，按钮先显示“继续”，冷却后启用。
- `core/policy.mjs` 与宿主统一 ACP/pi 的 auto 审批：读取、工作目录内编辑及普通命令自动允许；明确越界写入、联网及执行端声明的高风险操作弹卡；只读/允许编辑保持原交互，Turbo/本会话允许与硬拒绝表优先顺序不变。作用域检查处理相对路径、工作目录和已有符号链接，保留打印 URL、从外部读取复制到工作目录等普通操作；没有给普通命令新增白名单。ACP 的 tool kind 保留真实读/写/执行/联网含义，未知工具不冒充 Read。
- 仅剥离已知 CLI 非交互环境前缀生成 displayCommand，原始 input.command 不变，硬拒绝判断也检查去前缀后的真实命令。`monitor/app.js` 的统一审批卡片主文显示真实命令，完整原文放入可展开详情，主会话/子会话/实时分屏/中控沿用同一渲染函数。
- 撤销/回退增加实际 DOM 遮罩，浅色 42%、深色 60%，不依赖 WebView 对 ::backdrop 的绘制；点击遮罩等同取消，Esc/Enter、文件清单及回退历史提示保持。`monitor/index.html`、`monitor/styles.css`、`monitor/app.js` 为对应改动，浅深色与真实鼠标遮罩点击/Enter 恢复均检查。
- 新增 `tests/chat-coverage-finishing-selftest.mjs`：ACP/pi 自动/提权/高风险/硬拒绝与非 auto 档位；每轮清空认证缓存并令版本探测延迟 2 秒、pi idle RPC 延迟 2 秒，严格断言续轮 accepted→turn_start <200ms、PID 不变；连续通知下停止界面 <200ms；前缀详情、遮罩点击取消、Enter 恢复文件与卡片保持展开。已有真实 ACP allow/deny 回放改在 accept-edits 验证；普通假 CLI APPROVE 明确声明 high risk，保留其交互审批断言，没有放宽无关断言。`tests/run-regressions.mjs` 将计时脚本与检查点脚本放在并发用例结束后单独运行，避免竞争 Chrome/假 CLI 的测时噪声。
- 真机最终验证：真实 HOME/oh-my-opencode，原样复制 ocgo 唯一条目至隔离 CLEF_HOME，原默认档位 deepseek-v4.1-flash / high / auto / fast=false；cwd 为隔离新 Git 仓库且每次 OpenCode 启动前断言。OpenCode 1.19.6 六轮全部 ACP、同 PID 42291、无回落；accepted→turn_start 依次 **191/163/127/103/169/113ms**（后五轮均主动失效认证缓存）。停止从点击到服务端完成 **540ms**，服务端完成到“继续”DOM **39ms**、到解除点击冷却 **545ms**。ls/cat、工作目录内编辑、sleep 三个请求均 automatic=true；联网请求弹卡，主文为 curl --head https://example.com、详情保留 export 前缀，拒绝生效。
- 真机共 11 次短提交：基线 3 次、冷启动探测 2 次、最终完整 6 次，均为 ocgo/DeepSeek，无官方账号对话；不执行被拒绝的 curl。所有隔离设置与录制目录已删除，真实 Clef/OpenCode 配置哈希不变，事件/输出未发现真实密钥。数字记录在 `third-acceptance/baseline-timing.json`、`real-finishing-checks.json`。
- 9 项 C/地基/宿主/ui-v9/桌面定向脚本通过；首次完整全量 `clef-all-zPnOsS` 为 45/46，仅桌面 Swift runtime 测试失败。根因为 `desktop/Sources/main.swift` 的 run() 在退出通知中断 poll、暂未读到尾部数据时提前退出，非简单 PID 测试超时；改为读到 EOF 或既有 200ms 宽限截止。`tests/desktop-runtime-selftest.mjs` 增加父进程先退出、子进程稍后写入尾部的真实管道用例；新 SDK 禁用 fork，夹具使用 Process 启动极短 shell 子进程。类型检查/编译与定向测试通过，无下载、安装或 App 启动。
- 最终一次完整 `CLEF_TEST_CHROME_ALLOW=1 CLEF_TEST_CHROME_BIN=… node tests/run-regressions.mjs all`：**46/46、267 PASS、0 失败、0 阻塞**，`clef-all-6n5E7b`，不是累计拼接。MCP tools/list <12000、嵌套派发终止和旧用例全部保持；两次全量、10 项定向索引与最终计时样本在 `docs/design/chat-coverage/third-acceptance/regression-checks.json`。
- 已逐张查看同目录 `shade-{light,dark}.png`、`real-shade-{light,dark}.png`、`real-prefix-light.png`，1440×900 @2x，无错位或横向溢出。`git diff --check` 通过；未 commit/push、未重启 43917、零新依赖、未写真实设置，未改 README.md、README.zh-CN.md、docs/images/、scripts/readme-screenshots.mjs 或原有 .gitignore 改动；所有原有未提交工作保留。

### 2026-12-10 — 阶段 D：无项目会话、管理与输入效率

- `core/session-management.mjs`、`core/session-commands.mjs`、`core/store.mjs`、`monitor/server.mjs`：无项目创建在 CLEF_HOME/scratch，使用本地日期/标题/id 命名，项目名为「无」；删除记录保留目录。转项目支持原地升级、移动到新/空目录、可选 Git 初始化，更新检查点路径、项目名和自动标题；移动后重建宿主，带回历史上下文。新管理命令继续写 command.accepted/delivered/rejected，复用现有 SSE；`POST /api/session/rename` 与 MCP agent_name_session 共用 renameSession，手动标题优先，清空恢复自动标题，主会话调用链标题同步。置顶/归档/删除提供 5 秒撤销；删除软提交、过期清理、monitor 重启恢复计时，兼容 /api/delete 也进入该路径。
- `monitor/app.js`、`monitor/index.html`、`monitor/styles.css`：无项目菜单首项和目录偏好即时记忆；行悬停菜单、双击、右键及标题菜单进入就地重命名（Enter/Esc）；置顶独立分组、已归档筛选、底部撤销提示，未读点不占标题宽度。修复空筛选直接清 DOM 却残留 syncMarkup 缓存的问题，拒收旧筛选快照，管理菜单按最新元数据对账；折叠调用链也有管理入口和手动命名。
- 排队消息沿用 A 的流末尾编辑/移除/立即发送与暂停恢复，补 ⌥↑ 编辑最近排队项，monitor 重启显式暂停队列。↑/↓ 从会话完整提问历史回溯；⌘S 按会话持久暂存/恢复。超过 32KB（UTF-8）的粘贴转为可移除文本附件，附件及重试/队列/插话通过原有命令传递。`core/text-attachments.mjs`、runner/direct-api/worker/host 与 `session-protocols-extra.mjs`：ACP 声明 embeddedContext 时发送 resource 内容块，否则内联；无新上传通道或依赖。
- 完成/等待输入/人工审批在原 events.jsonl 产生 session.attention，已读标记和每轮通知领取保存在现有会话记录中，跨刷新/多窗口去重。网页 Notification API、桌面原生桥只在窗口不在前台时提醒；`desktop/Sources/main.swift` 删除启动即申请权限，改为首次实际通知时申请，并检查原生窗口状态。常规设置默认开启提醒，保持「保存配置」手动保存。
- 步骤块统一解析工具输入：命令行、文件路径、不同 cwd 的淡色注释，完整 JSON 在 details 中；完整输入不受原 6000 字预览截断影响。浅色/深色/窄屏自检 23 张 PNG 在 `docs/design/chat-experience/`，README 对应功能，checks.json / real-checks.json / regression-checks.json 记录页面、真机和回归结果。
- 新增 `chat-experience-selftest`（7 组）和 `chat-experience-ui-selftest`（7 组）；既有断言按 D 新行为更新，未放宽无关断言。相关地基、宿主、桌面与 v9 测试通过。初次全量 45/48 失败项是直接 API 空 cwd、目录偏好只在发送成功后记忆的旧断言；定向修订补跑后，最终完整运行 **48/48、281 PASS、0 失败、0 阻塞**（`clef-all-Kqqx3I`）。MCP tools/list <12000 与嵌套派发终止断言保持通过。
- 真机仅两次 ocgo / deepseek-v4.1-flash 提交，原样使用 high/auto，真实 HOME/oh-my-opencode、隔离 CLEF_HOME；每次 OpenCode 启动前断言 cwd 在隔离目录内。第一轮 scratch 写 notes.txt，界面对话框移动并初始化 Git，第二轮读取并修改 notes.txt；两轮均 ACP、无回落，分别 17.634s / 27.667s，目录移动后宿主重建，聊天记录与检查点保留。事件无密钥，真实 Clef/OpenCode 配置哈希未变，隔离目录已删除。
- 未 commit/push、未重启 43917、未做真实安装、零新依赖、未写真实设置；README.md、README.zh-CN.md、docs/images/、scripts/readme-screenshots.mjs 和其他既有未提交改动均保留。原生通知的系统权限弹窗和点击唤回需在重新构建的桌面应用中人工验收，桥接/网页通知与去重已有自测。

### 2026-12-10 — 阶段 D 验收修复：代理端上下文与项目命名

- 先测量后修改：真实 HOME、隔离 CLEF_HOME/codex-home、原始 ocgo / deepseek-v4.1-flash / high / 自动档位，同一句提示、每组新 thread，读取 `thread/tokenUsage/updated.last.inputTokens`。当前 **220762**；关闭 Apps/不复制缓存 **20202**；再关闭 12 个 OpenAI 插件 **20208**；再关闭非 Clef MCP **17711**。Apps 的 445 个工具贡献约 200560 tokens（90.85%）；插件关闭未出现降幅，不能把 6 tokens 差异归因为插件成本。生产保留插件、用户 MCP 和技能，约 2497 tokens 的非 Clef MCP 仅在测量中关闭。真实模型提交共 **6 次**，含一次插件开关引号修正前的测量与最后的修复验证，均走 ocgo，无官方账号对话。
- `adapters/codex.mjs` 为代理端使用独立 `codex-home/api-key`：保留便携配置、MCP、技能/rules/插件资源，配置与 argv 均关闭 `features.apps`，不带 ChatGPT `auth.json` 或 `cache/codex_apps_tools`。官方 home/配置/登录不变，覆盖 exec new/resume/fork 和 app-server。旧代理端仅复制对应 rollout，resume 使用本机 0.173.0 schema 已确认的 `path`，原历史不改；原生历史读取、锁/配额 home 枚举、终端接管和记录清理同步支持 API home。data 自测补保留/隔离与旧历史复制断言，argv/env 两份夹具仅更新受影响的代理端 Codex 项，nested fixture 其余 120 项不变。
- `chat-foundation-ui-selftest` 的竞态来自后台已读/通知命令混入 lastCommandId，以及上一条失败气泡提前满足泛选择器。现只取 send/resume，并按本次 clientMessageId 等待拒绝按钮；强制插入后台已读记录验证，定向连续 **20/20** 通过。
- `core/session-management.mjs`、统一命令参数与 monitor：名称联动默认目标，位置为最近项目父目录＋名称；「原地转换」在 scratch 父目录按名称重命名。包括空目录在内的已存在目标均报冲突、不覆盖，等待宿主退出后再次检查。项目标签、侧栏、工作区更新，手动标题保留。最近项目根目录单独记忆；scratch 名去标点/空白，仅保留字母数字、最多 24 字符。无项目标题改为「有什么可以帮你？」；撤销条移到输入卡上方，浅/深/390px 窄屏截图及不相交断言均通过。
- 全量额外修复：宿主未监听迟到的 Codex idle 帧，finish 后可能永久 unknown、阻止 LRU。现按真实 state 事件对账，相同状态不重复写，不新增 RPC；假 CLI 用 idle-release 门强制 completed→unknown→idle，并验证容量回收。恢复文件自测等待夹具真正启动及文件恢复；严格停止/宿主时序测试和既有计时测试串行运行，原阈值、业务断言保留。早期失败结果保留在截图目录 initial/intermediate full JSON 中。
- 真机最终 input **15958**、transport **app-server**；通过界面原地转为「我的测试会话」，目录为隔离 CLEF_HOME 下的 `scratch/我的测试会话`，Git 初始化、标题和项目列表正确。另以 0 次模型提交验证旧原生历史在 API home 可读取。启动前断言 cwd/目标都在隔离目录；真实配置哈希不变，事件/日志及导出记录无 API Key，隔离目录已删除。
- 最终按约定 Chrome 环境变量连续两次全量均 **48/48、282 PASS、0 失败、0 阻塞**：`clef-all-5vBOcc`、`clef-all-A7ubbk`，不是定向结果拼接。tools/list <12000、嵌套派发终止等原断言均通过。截图/测量/稳定性/全量索引在 `docs/design/chat-experience/README.md` 与 `acceptance-*.json`。未 commit/push、未重启 43917、零新依赖/真实安装，保护文件与原有改动保留。

### 2026-12-10 — 委派 P1：接住执行端交互请求

- 范围仅 `docs/delegation-stall-plan.md` 的 P1。新增 `core/session-interactions.mjs` 统一分类/规范 MCP 工具名、解析简单表单、构造按协议合法的取消响应与秘密回答脱敏。Codex `mcpServer/elicitation/request` 空表单工具审批进入现有 host 审批；Clef 自家工具在四个现有档位直接接受，仅写一条 automatic 的 approval.resolved。第三方 MCP 按现有 auto/turbo/其他档位规则允许或询问；本会话允许按工具持久记忆，只有请求支持 session persistence 时才回 `_meta.persist: session`，重启宿主后继续生效。Claude can_use_tool、ACP（OpenCode/agy/dsh）、pi 共用相同自家工具识别；普通工具权限规则未扩展。
- `core/session-host.mjs`、`session-protocols{,-extra}.mjs`、`session-commands.mjs`、store/runner：原生提问与字符串/布尔/枚举表单保持活动轮次并投影 waiting_input，用现有命令入口新增 respond，精确回传 answers 或 form content；停止、执行端取消、轮次结束均收起卡片。URL、无法渲染字段自动 cancel，并保留可见 interaction.notice；其他未知请求优先返回该方法的合法取消，没有合法形态才返回协议错误，同时记录方法/原因，不再静默失败。adapter 只读时关闭 Clef MCP、MCP server 只读兜底、现有权限档位定义均按要求留给 P3。
- monitor app/server/styles 复用审批卡片与 SSE：选择及自由输入、密码输入、布尔/枚举表单、URL/兜底系统说明；SSE patch 保留输入中字段，处理后收起且刷新一致；原生等待输入不再出现旧二次确认控件，普通聊天发送退为排队。isSecret 回答只经现有 0600 私有控制 inbox 发给 CLI，command/approval 事件记录掩码；CLI 回显的人类内容也脱敏，短回答不会破坏 UUID/状态/数字，不写 localStorage。未增加网络通道或依赖。
- 新增 `session-interaction-selftest`（6 组）和 `session-interaction-ui-selftest`（3 组），扩展假 CLI 并新增显式合成请求夹具：六个执行端 × 四档自家工具、第三方 auto/turbo/硬拒绝/只读卡片、session persist 与宿主回收恢复、decline、秘密回答与回显、问题/表单取消及停止、URL/未知方法说明、刷新/对账。既有功能断言未放宽；宿主、地基、嵌套派发与 ui-v9 定向测试通过。
- 真机只用原始 ocgo / deepseek-v4.1-flash / high / auto，真实 HOME、隔离 CLEF_HOME 与独立端口，启动前逐次断言 cwd 为隔离 Git 仓库；仅复制 ocgo 设置条目。成功时间线：10:08:05.172 接受发送 → 10:08:13.642 首个 MCP 审批 → 10:08:20.776 agent_start 创建子会话（15.604s）→ 10:08:40.901 OpenCode 子会话完成 hello.txt → 10:08:47.196 Codex 主会话完成。agent_list_sessions/agent_start/agent_wait 审批分别 2/4/3ms，均 accept；transport 为 app-server/acp。保留 144 帧 `native-protocol/codex-0.173-p1-ocgo.json`，用户名/主机/installationId/凭据/真实 HOME 与隔离路径脱敏，来源写入该目录 README。两个预备主会话已通过 MCP 审批，但 OpenCode 插件写只读 HOME 状态失败；最终将 XDG 与兼容 Claude transcripts 状态重定向到隔离区后通过。验证脚本曾错误要求不存在的 stderr 日志，改为离线核实保存帧、完成记录、文件与配置哈希，未为该检查再发模型请求。全部三个隔离目录及配置副本、所属进程已清理，真实配置哈希不变。
- 按约定 Chrome 环境连续两次完整 `node tests/run-regressions.mjs all` 均 **50/50、291 PASS、0 失败、0 阻塞**：`clef-all-3G8DJT`、`clef-all-v3NCqv`，不是定向拼接。MCP tools/list 11888 字符，嵌套派发终止断言通过。浅色/深色/390px 窄屏共 12 张截图逐张检查，无新卡片溢出/截断或 JS 异常；截图、完整改动清单、真机与两次全量结果索引在 `docs/design/delegation-p1/README.md`。
- 未 commit/push、未重启 43917、零真实安装/新依赖、未写真实 ~/.clef 或用户设置，保护的 README/截图脚本与用户原有文件保留。本轮在 P1 停止，三档权限、委派规则、图片与思考改造留后续验收派发。

### 2026-12-10 — P1 验收修复：MCP 环境与暖续轮延迟

- `core/store-base.mjs` 集中定义 MCP 所需的非密钥环境清单，包含 CLEF_HOME、端口、调用者/主子会话身份、host generation、工作树及显式 CLI/状态目录，只转发现有非空值。`core/launch-context.mjs` 将过滤后的环境交给 adapter；Codex master/worker 与 app-server 统一生成 env_vars，Claude 共享配置仅保留稳定路由、常驻配置按会话写完整环境，OpenCode exec/ACP、Antigravity ACP/继承环境、pi 扩展、dsh patch/ACP 同步覆盖。dsh 固定自身 caller，避免继承 Codex 父进程的 caller。共享配置不固化会话身份，未改变 P3 范围内的只读禁用规则。
- `mcp/server.mjs` 找不到 lease、owner 交接或 generation 失效时，输出有原因的 stderr，并复用 interaction.notice 写入会话事件；若命名空间本身错误、元数据不存在，由宿主读取结构化 stderr 记到正确会话，不在错误 HOME 创建孤立记录。新增 `tests/mcp-environment-selftest.mjs`（4 组）：只含实际 env_vars 加 HOME/PATH 拉起真实 MCP server，六执行端 × master/worker 均 tools/list 非空且 agent_list_sessions 可调用，覆盖 exec/native 环境、遗漏 CLEF_HOME 的诊断、非空值/无密钥及租约缓存失效。
- 在临时本地克隆的 detached HEAD worktree 对比 e0c39fd 与未提交 P1，未写主仓库只读 .git。三执行端各 16 次暖续轮，accepted→turn_start 中位数/最大值（ms）：OpenCode ACP **90/132 → 94/150 → 48/90**；pi RPC **83/103 → 104/256 → 50/61**；Codex app-server **96/109 → 108/273 → 52/66**（HEAD → P1 → 最终）。P1 的空秘密集合递归由约 64µs/次降为 20µs/次，但长尾主要是同步 ps（157–190ms）；仅正向缓存身份后全量仍出现首次 ps 188ms、总间隔 273ms。
- `core/session-runtime.mjs` / runner 的暖投递改用实时 lease 与 resident 登记的 owner/pid/generation、一致状态及进程存活核对，避免邮箱投递前的阻塞 ps；信号操作仍验证进程命令，generation 写入围栏不变。正向身份缓存随 owner/generation/时间变化失效。原 host.dispatch_timing 补 prepareMs/registerMs/publishMs，最终注册最大 3ms、发布最大 2ms；未移动 turn_start、不放宽 200ms 或检查点 100ms 阈值。`chat-coverage-finishing-selftest` 增加 Codex，最终连续 **10/10** 原脚本通过，120 次暖续轮最大值为 OpenCode **107ms**、pi **130ms**、Codex **71ms**。
- 补齐旧环境断言及受影响 argv/env 快照；pi 的 master 测试夹具由手工裁剪 TypeScript 改为实际模块导入。嵌套测试的 live 完成与索引落盘、交互测试 stdout 完成与 stderr 诊断分别存在异步先后，现等待所断言的具体状态，不改原业务断言/超时。新增交互自测退出前等待 detached 宿主关闭，避免干扰后续计时。`tests/fixtures/native-protocol/sanitize.mjs` 集中脱敏流程，先规范 macOS 编号主机别名与旧 `<USER>-3.local`，再替换用户名/路径/凭据，保留用户修正的原始录制夹具。
- 真机使用真实 HOME，原样复制唯一 ocgo 条目，deepseek-v4.1-flash / high / auto；隔离 CLEF_HOME、CLI 状态、独立端口和 TMPDIR。每次 CLI 启动断言 cwd 为隔离 Git 仓库，明确 noProject=false；预加载只做录制/PID 与绕路监测，不补传 CLEF_HOME、端口或会话身份。成功时间线：**11:05:09.455** 接受发送 → **11:05:12.285** 列出 14 个 Clef 工具 → **11:05:21.618** agent_start 审批 → **11:05:23.021** 子会话接受（**13.566s**）→ **11:05:52.080** OpenCode 完成 hello.txt → **11:06:03.990** Codex 主会话完成。工具审批即时 accept，transport 为 app-server/acp，无 shell CLI 绕路，真实 sessions index 无测试记录。初次模型把 provider 设为 ocgo，选中了其默认 Codex 驱动，已中断；重测明确 provider=opencode/custom_provider_id=ocgo，未提前修改后续委派规则。
- 成功复测期间源配置未变；预备阶段检测到真实 settings 中 ocgo.residentSession 从省略默认开启变为显式 true，mtime 早于成功环境创建，其他 ocgo 字段及运行语义相同，未回写或尝试还原真实设置。此原始哈希差异保留在 real-checks.json。两次真机隔离目录、配置副本、所属进程、临时 HEAD worktree 和性能目录已清理；持久化帧与日志检查无真实 API Key。新增 123 帧脱敏复测证据位于忽略目录，未覆盖用户改好的旧夹具。
- 指定 Chrome 环境变量下，最终连续两次完整全量均 **51/51、295 PASS、0 失败、0 阻塞**：`clef-all-k9GoPa`、`clef-all-UD0yc4`，不是定向结果拼接。MCP tools/list **11888** 字符、嵌套派发终止及原断言均通过。逐次稳定性、HEAD/P1/最终计时、六端环境核对、真机/清理记录和两次全量 JSON 在 `docs/design/delegation-p1/acceptance/README.md`。早期失败证据保留，最终通过结果独立列出。
- 仅修 P1 验收问题，未开始 P3；未 commit/push、未重启 43917、零新增依赖/真实安装。用户原有方案、README/截图脚本等工作区内容保留。

### 2026-12-10 — P3：Clef 三档权限与子会话审批

- `core/permissions.mjs` 统一 ask / auto-review / full-access、中文标签、说明、别名和原生映射；`core/policy.mjs` 共用网络、外部写入及风险检测。ask 允许读取、工作区编辑/普通命令，联网/越界询问；auto-review 仅风险询问；full-access 不经 Clef 风险拦截。旧硬拒绝改为红色人工审批，继续使用允许一次/本会话允许/拒绝/完全访问四按钮；本轮提权不污染会话档位。真实 OpenCode 的小写 filepath 也纳入范围判断。
- `core/store.mjs` 设置与会话规范化为 permissionVersion=3，turbo→full-access，其余旧档→ask，新安装默认 ask；旧值仍接受，队列参数快照也规范化，不改旧事件日志。readOnly 保留为单次任务选项，Codex 只读沙箱、Claude plan，独立于用户档位。
- 六个 adapters、`session-protocols{,-extra}`、worker/terminal、exec hook 按新规则映射。Codex 0.173 本地 schema 与真实帧核实 on-request / approvalsReviewer=user / workspaceWrite / networkAccess=false|true，完全访问 dangerFullAccess + granular 仅 mcp_elicitations=true；Claude 前两档 default + Clef can_use_tool，完全访问 bypassPermissions。ACP/pi 由同一规则处理，不使用执行端原生审核模型。exec 的拒绝保留可见说明及单轮完全访问重试。
- `core/delegation-permissions.mjs` 复用 approval 日志/approve 命令；默认子档按设置，只有显式请求高于主档才确认，主会话停止即取消待确认。runner/host/worker/adapters/MCP 去掉旧只读档的委派关闭，MCP 仅保留 lease/owner/generation 与既有归属检查。子审批在主会话可操作，标注实际档位及「设置默认/本次指定」。设置三档单选、输入框菜单、既有会话徽标和红色风险卡由 monitor app/server/styles 一并更新，沿用 SSE。
- 新增 permissions-selftest（6 组）与 permissions-ui-selftest（4 组）：27 类操作、324 次跨协议比较、16 类风险、迁移/别名/只读任务、六 CLI 参数、原生宿主与委派批准/拒绝/会话允许；旧四档/禁止只读派发/风险自动拒绝断言和 argv/env 快照按新语义更新。保留用户 ENOENT 等待修正，并保留其后的卡片展开断言。发现旧队列 UI 测试在磁盘保存先于页面退出编辑态时点击移除，改为等同一 queue id 的按钮出现，不放宽业务断言或性能阈值。
- 真机只用 ocgo/deepseek-v4.1-flash/high、真实 HOME、隔离 CLEF_HOME/Git cwd，启动前断言隔离路径。ask 仅联网/外部文件出卡（37.497s）；auto-review 仅对隔离本地裸仓库强推出红卡（43.036s）；full-access 零卡（25.481s）；默认 ask 子任务、显式 full-access 提升确认和子网络审批均通过（61.696s）。另用真实浏览器在 Codex 主会话允许 OpenCode 子审批，卡片收起、文件写入、agent_wait 返回 done=1/failed=0；transport 始终 app-server/acp，无 shell CLI 绕路。
- 真实录制 446 帧权限场景及 94 帧浏览器委派场景保存于 `tests/fixtures/native-protocol/codex-0.173-p3-{ocgo,delegation-ocgo}.json`，来源注明在文件元数据；共享脱敏包含主机别名、账号、路径和凭据。凭据仅内存提供给临时验证，不写隔离 settings；24,588 文件扫描零真实密钥。六个真实隔离目录、临时 schema 和所属进程已清理，真实设置哈希不变。浅/深色与 390px 共 18 张截图逐张检查，证据索引在 `docs/design/delegation-p3/implementation.md`。其他执行端使用既有协议帧和假 CLI 验证，未用官方账号对话。
- 仅实施 P3，未开始 P2；不提交、不推送、不重启 43917、零新增依赖/真实安装，未写用户真实设置或外部 CLI 配置，未改受保护 README/docs/images。MCP tools/list 为 11840 字符。最终连续两次全量结果在下行记录。
- 全量第二轮暴露暖续轮 322ms（prepare 212ms）：稳定工作目录仍每次同步执行 git rev-parse。runner 现在按真实 cwd、最近 .git 边界及配置身份复用解析结果，git init、嵌套仓库和 core.worktree 修改即失效，显式 GIT_DIR/GIT_WORK_TREE 保留原路径；增加 workspaceMs 计时。workspace 自测验证热路径不启动 Git 子进程及三种失效场景，保留原 <200ms 断言，继续做 10 次稳定性及最终两次全量。
- 暖续轮最终连续 10/10、120 样本：OpenCode 中位/最大 35.5/107ms，pi 30/190ms，Codex 31.5/64ms，工作区解析最大 2ms。提速后另暴露假 ps 登记空窗：Worker 运行后约 1.8 秒才被假 CLI 注册，超过 fake-ps 的 1 秒等待，使并发 drain 误判退出。新增纯测试入口 register-bridge-process.mjs，在真实 Worker/host 脚本启动时登记；在 FIFO 用例强制延迟 CLI 登记 1.5 秒仍通过，产品锁/存活判断不放宽。新增权限自测退出时同时清理自有 supervisor。
- 原 Claude 多结果 UI 回放只等「停止」按钮就发插话；该按钮在启动中已经显示，能力握手尚未完成时正确按 queue 处理，夹具却等第二个注入结果。现等真实 FIRST 帧及 inject 按钮再点击，仍断言同轮两条回复与旧元数据终态对账；定向通过。初期/中间全量失败、源码冻结后两次通过记录分别留在截图证据目录，不拼接测试结果。
- 最终使用约定 Chrome 环境变量连续两次完整全量均 **53/53、306 PASS、0 失败、0 阻塞**：`clef-all-uLWWVe`、`clef-all-of0cJc`。原暖续轮、停止、嵌套终止及 tools/list 预算断言保留，git diff --check 通过。最终报告/逐次结果/截图/真实帧来源与已知验证范围在 `docs/design/delegation-p3/implementation.md`；至此停止 P3，不开始 P2。


### 2026-12-10 — P2 直接委派与 @（实现、离线验证；完整验收待环境解锁）

- 仅实施 P2，并收尾 P3 的权限提升确认卡；未开始 P4。新增 `core/delegation-rules.mjs` 集中生成主/子会话规则及已启用执行端/代理端目标。六 CLI + ocgo 示例规则为 480 Unicode 字符，身份/模型/登录方式和启用列表动态填入。Codex 使用实际 schema 支持的 thread developerInstructions（exec 使用 developer_instructions），Claude 使用 append-system-prompt，ACP/pi/dsh 使用首条前缀；同进程续轮不重复。runner 旧子执行器前言去掉鼓励进一步转派的内容，新规则只由集中模块维护。
- MCP agent_start 描述改为直接调用、原样转交、单次等待、不轮询及禁止 shell CLI/原生子代理绕路；不再要求 Clef 内部主会话为派发另查身份，允许同名点名。六 CLI + ocgo 的 tools/list 为 11868 字符，未添加工具或运行时依赖。
- `session-commands.mjs` 在既有命令日志中新增 delegate，内容为去掉 @ 前缀的原文、附件及已解析目标，delivered 记录 childSessionId/childTurnId。新聊天 @ 只建立主会话元数据，不启动主模型/宿主或生成主轮次；子会话使用设置默认档位/模型，不继承输入卡的覆盖参数，也不触发模型权限提升确认。monitor/server 从同一日志投影子会话状态/摘要，纳入既有 SSE etag，无新通道；app 增加键盘可选 @ 菜单、即时卡片和结果入口，并保留未变化 DOM。修正子卡入口直接打开子会话，避免被侧栏主会话跳转规则送回父页。
- P3 提升确认只展示「允许 / 拒绝」，后端仅接受 once/deny，不再将旧 session 允许记忆用于后续提升，普通工具审批仍保留四按钮。更新权限单测/UI 断言，并覆盖三张 delegation-p3/delegation-elevation 截图。
- 新增 delegation-rules-selftest、delegation-selftest、delegation-render-selftest、delegation-ui-selftest。前两者分别验证规则/参数通道/工具预算/二选一确认和六种协议 × 主子会话的首续轮同 PID、子默认参数、原文/附件、幂等、空父会话首次普通发送。native stdio 数据测试只 mock monitor 健康预检；完整 HTTP/SSE 留给独立 UI 集成测试。离线页面回放直接使用真实 app/CSS、内存 HTTP GET 输出与日志投影，Chrome 使用 stdio CDP，不监听端口。viewport 截图在 resize 帧后测量，不用重试放宽布局断言；@ 菜单并入现有 resize 处理，保留 v7 禁止额外画布 redraw 的断言。
- 当前可运行的 12 个定向脚本共 80 PASS：上述前三项，provider-equivalence、desktop-ui-selftest、ui-v3/v4/v5/v6/v7/v8、ui-v6-hub；18 个相关源码/测试语法检查及 git diff --check 通过。`docs/design/delegation-p2/` 中 12 张浅/深/390px 截图已逐张检查（1440×900 或 390×900，deviceScaleFactor 2）；明确标注为本地页面回放，不能代替服务端 SSE 集成或真实模型验收。
- 阻塞证据：delegation-ui-selftest 在第一个独立端口 listen 时被当前工具沙箱拒绝：`listen EPERM: operation not permitted 127.0.0.1`，尚未执行 UI 业务断言。两次全量、Codex/OpenCode/Claude 直接表述、Codex 同名点名及真实 @ 的时间线均未执行/未产生，真实提交数 0，未伪造真实回放夹具。已请求切换允许独立端口及代理端网络的验证环境；结果和路径在 delegation-p2/validation.json 与 index.md 中。
- 保留用户 chat-coverage-finishing 的 ENOENT 等待修正；未改 README/docs/images、真实 ~/.clef 设置或 CLI 外部配置，未读取/落盘真实代理密钥；未 commit/push、未重启 43917、未运行真实安装。当前停留在 P2，不能标记完整验收通过。

### 2026-12-10 — P2 验收修复：代理端默认模型、工具指引与完整验证

- `core/runner.mjs` 在统一 resolveSessionOptions 中补齐代理端只有模型表时的默认模型；默认配置及旧 standard/deep 的优先级不变，显式空 model 仍按原契约处理，续接沿用已有参数。新聊天 @、已有会话 @、MCP agent_start 共用此解析；代理端不继承父输入框的模型/权限覆盖。新增数据断言覆盖三种设置形态和已有会话路径，UI 断言锁定代理端实际模型与 ask 默认档位。全量发现部分旧配置根本不含 models，改为可选读取后 ui-v3 原断言通过。
- `mcp/server.mjs` agent_start 描述恢复“高风险停下问用户”“一次 agent_wait 阻塞等待，不轮询”“agent_reply / agent_resolve_waiting 续接与结案”，保留 P2 直接转交和禁止 CLI 绕路。phase-two、question-resolve、registry、nested 的既有指引断言均未删除；nested 的 blocking=false 是描述漏字而非派发身份失效。tools/list 为 11945 字符。
- Antigravity 桌面派发失败来自假 CLI 用 startsWith 检测原始输入、没有跳过 P2 首条前缀；识别改用已剥离规则的任务文本。桌面测试随之发现旧的“六执行端均无前缀”断言过时，改为 Codex/Claude 原文、ACP/pi/dsh 恰好一份前缀且任务原文完整；不放宽身份、父子关系、run/cwd 或真实派发断言。
- 真实录制发现模型删掉点名前缀；集中规则增加“不得删去「让 <执行端>」前缀或只取任务部分”，示例长度锁定 503 字符。复测 Codex、OpenCode、Codex 同名点名均逐字转交完整原句，首次工具为 agent_start，其后各一次 agent_wait，派发前没有读技能/文件/环境或 shell CLI 绕路。
- 真实验证保持 HOME，隔离 CLEF_HOME/CLI 状态/Git cwd，所有路径启动前断言属于隔离区。仅复制 ocgo 的模型/配置并只读取得其凭据，密钥只在内存；隔离的 native CLI 默认连接同一 ocgo，默认权限仍 ask，模型 DeepSeek/high，未用 auto-review/full-access 掩盖失败。Codex 请求/接受 7.987/9.146s，OpenCode 10.444/11.877s（仍超 10 秒目标），Codex 同名点名 7.403/7.848s；@opencode / @ocgo 直接接受 1.432/0.269s，零父轮次且文件成功。Claude 的 ocgo Anthropic 路径返回 DeepSeek model_not_found HTTP 404，如实保留，不用官方登录回退。未将这两个真实限制记为全部验收通过。
- OpenCode 的 initialize 为 632ms、session/new 约 993ms，prompt 到 MCP 实收约 6974ms；pending 工具步骤为 9.235s，不拿它替代实际调用时间。首次录制插桩把 file URL 重复转换导致 MCP 启动失败，修正验证脚本后才取得有效记录；早期缺前缀与最终逐字转交记录分别留存，未挑选更快但不合要求的样本。436 帧脱敏证据、各场景时间/参数/文件内容见 `docs/design/delegation-p2/acceptance/real-{checks,frames}.json`。
- 指定 Chrome 环境下定向最终 9/9、53 组通过，另 ui-v3 9 组通过；delegation-ui 的 HTTP/SSE、新聊天代理端、原文/默认参数、键盘、摘要和二选一确认均通过。浅/深/390px 共 12 张完整 UI 集成截图已逐张检查并覆盖原文件。保留用户 ENOENT 等待修正。早期全量 56/57（models 缺失）独立留证，最终两次完整结果随后追加。
- 四个真实隔离目录与所属进程已清理；46,710 文件扫描无真实密钥，真实 settings/CLI 配置哈希未变。未提交/推送、未重启 43917、零新增项目依赖/真实 CLI 安装、未改受保护 README/docs/images，不实现回环方案，不开始 P4。证据索引为 `docs/design/delegation-p2/index.md`。
- 第二轮完整全量另捕获嵌套账本覆盖：一个已排队子会话从树中丢失，另有只预留未登记的成员，祖先最终等待超时。旧 withDirLock 只凭 10 秒年龄回收，即使持有者仍存活也会驱逐；新增 owner PID，活写者不被抢锁，死进程/旧空锁继续按原阈值回收。audit 用模拟时钟分别锁定活写者超过 10 秒、死 owner、旧空目录和正常释放，未延长 nested 50 秒等待或改其断言；修复后重启连续两次全量，旧的成功/失败结果另存 pre-lock-full-*。
- 活锁修复后源码保持不变，最终连续两次完整全量均 **57/57、324 PASS、0 失败、0 阻塞**：`clef-all-JOcNnz` / `clef-all-raWclk`，不是定向结果拼接。定向最终 11/11、79 组；MCP tools/list 11945 字符，git diff --check 通过。13 个录制 MCP PID 均已退出，四个真实隔离目录已删除。最终 validation/index 明确 OpenCode 10.444s 目标未达、Claude 404 不可验证；不将两项算为真实验收全过，停在 P2。


### 2026-12-10 — P4 图片一等内容与 P5 思考合并

- P4 根因核实：Codex 0.173 ThreadItem 的 imageGeneration 有 savedPath / result / revisedPrompt，imageView 有 path；旧适配器漏接生成条目，store 又丢弃 imagePath，图片只能躲在「用时」过程里。新增纯函数模块 `core/session-content.mjs`，统一识别与去重工具图片、图片文件改动和回复中的本地路径；不增加依赖、读取路由或存储迁移。
- `adapters/codex.mjs` / `core/session-protocols.mjs` 接入生成状态、本地/内联结果、修订提示词和原生历史图片，修正 reasoning summary 对象被 join 成 [object Object]；`adapters/claude.mjs`、`adapters/pi.mjs` 与 `core/session-protocols-extra.mjs` 接入标准图片内容及各自的思考块标识，ACP 无标识时按连续片段处理。`core/session-host.mjs` / `core/worker-exec.mjs` 把思考片段写入现有事件日志；文本/工具边界仅结束匿名块，有标识的块等待自己的协议完成事件，整轮结束再收口，不伪造阶段。
- `core/store.mjs` 保留图片字段与提示词；thinking 按 id 更新同一步骤，兼容乱序、重复、匿名片段及后来获得原生 id 的稳定 viewId；记录开始、完成、耗时。`monitor/server.mjs` 以 nativeTurnId 对账受管 Codex 子会话（即使没有 command.accepted），避免原生历史覆盖实时投影；图片在旧历史中仍可补全。新增普通子会话图片摘要与 @ 卡片图片字段，复用既有 SSE/etag。`core/wait.mjs`、`core/runner.mjs` 和 `mcp/server.mjs` 的文字结果列出本轮图片路径。`core/checkpoints.mjs` 标识已删除图片，避免汇总为新增结果。
- `monitor/app.js` / `monitor/styles.css`：最终回复下方独立图片汇总，父/子同文件按绝对路径合一并用子会话身份请求；同名文件按轮次区分缓存。Markdown/普通/代码格式本地路径可预览，使用既有放大层、关闭/Esc；图片 diff 展示缩略图，纯图片不显示 +0 −0。生成中显示状态，生成结果带修订提示词。思考默认单行折叠，显示秒数和末句摘要；完成后显示耗时，展开限高，SSE 用 keyed DOM 对账保留节点/展开/滚动。删除旧 live-stream-thinking 显示与 CSS，流内思考不再和底部状态重复。
- 保持原 `/api/image` 的 realpath、cwd/显式引用、格式、25MB 上限和来源校验；没有把普通回复路径加入外部文件授权集合。路径遍历、非授权绝对路径、symlink 越界及 SVG 均由原接口拒绝。新增 `tests/session-content-selftest.mjs`（9 组）、`tests/session-content-ui-selftest.mjs`（2 组），以及零依赖原创 PNG 编码夹具 `tests/fixtures/geometry-image.mjs`；覆盖图片汇总/去重、四协议规范化、agent_wait 路径、原生历史对账、无重复思考/乱序/连续性、匿名 id 稳定、SSE DOM/展开/滚动、预览/关闭、@ 卡片和图片差异。
- 真实复测：真实 HOME，隔离 CLEF_HOME + 独立端口 + 新 Git cwd，启动前断言目录归属；仅 ocgo / deepseek-v4.1-flash，high、设置默认 ask。主会话发送→子会话 6.490s，至主回复与子卡片各显示一张图 120.367s；@ocgo 主模型轮次为 0，58.234s 完成并显示图。通过实际子卡片的直接入口捕获唯一思考 id、默认折叠且显示「· 1 秒」。初期验证脚本曾选回主视图而未观测到运行中秒数，已修正入口后取得真正实时截图；未用已完成的 0.0 秒代替。一次模型未指定代理参数被验证守卫在官方 turn/start 前拦住，随后明确使用 ocgo，未发官方对话。未调用官方生图或安装依赖。
- 脱敏真实回放 `tests/fixtures/native-protocol/codex-0.173-p45-ocgo.json` 共 2,138 帧、3 个会话，来源含正常委派及 @ 子会话，脱敏包括主机名/用户名/隔离路径/installationId/密钥。凭据仅在内存与认证环境中使用；原始磁盘扫描确认未落盘（避免把内存注入后的 settings 读取误判为磁盘内容），真实 settings 哈希未变，所有真实隔离宿主/目录与临时录制脚本已清理。最终改动和本轮证据共 101 个文本文件扫描无真实密钥。
- 截图：`docs/design/delegation-p4/` 15 张，`delegation-p5/` 9 张；均为 1440×900 或 390×900、deviceScaleFactor 2，浅/深/窄屏逐张检查无错位/溢出，另有真实 PNG/截图/JSON。各目录 index.md / validation.json / ui-checks.json 列出证据。官方 imageGeneration 未做消耗额度的真实调用，按 0.173 schema/回放验证；只有 fileId、没有可读取路径或图片数据时，保留步骤中的不可预览说明，不推测附件存储路径。
- 开发中两次诊断全量分别发现新增子卡错误包含自身、SVG namespace 复用、原始提问标记，以及改源码导致指纹变化触发测试 monitor-restarted/队列暂停；均定位后收口，未放宽断言。最终冻结源码后连续两次完整回归均 **59/59、335 PASS、0 失败、0 阻塞**：`clef-all-EbJLAk` / `clef-all-05Lokc`。第二轮 warm accepted→turn_start 为 7–45ms、停止后 SSE 更新 33ms；200ms 断言和用户 ENOENT 等待修正保留。六种 caller 的 tools/list 实测均 11,598 字符，git diff --check 通过。
- 未 commit/push，未重启 43917，未改 README/docs/images 或用户真实设置，停在 P4/P5，不开始其他阶段。

### 2026-12-10 · P4/P5 最终验收收尾：旧桌面桥接、空摘要思考与稳定性

- 保留既有 P1/P3/P2/P4/P5 及用户在 chat-coverage-finishing 中的 ENOENT 修复；没有修改 README、docs/images 或桌面应用。
- `monitor/app.js`：旧应用拒绝未知桥接动作时，getWindowState/updateBadge/notify 等自动调用静默降级；不支持的动作仅探测一次，窗口状态用 document 焦点/可见性判断回退。用户操作显示可读的升级提示。并发状态查询合并等待，不合并不同通知和徽标更新的参数。
- `monitor/app.js`、`monitor/styles.css`：无正文思考块只留时长文字，不再生成展开按钮/箭头/空详情；正文到达后才可展开，保留块 id 与展开状态。有正文的原有行为保留。
- `monitor/server.mjs`、`monitor/app.js`：只有实际运行中的推理块才表示“正在思考”，使用块自身起点；不再把累计 thinkingTokens、已完成步骤或无当前步骤推断为思考。空隙为“进行中”，命令为“正在执行”，详情与实时卡片共用状态渲染。
- `tests/chat-coverage-acceptance-ui-selftest.mjs`：修正静态按钮早于 app.js 注册、导航旧文档、首条追问测试改文件早于检查点完成、Git 撤销重写文件间隙 ENOENT。严格保留即时气泡、diff、SSE 空闲零 GET/零 DOM 变更与恢复内容断言。
- `core/session-host.mjs`、`core/worker-exec.mjs`：检查点在原生握手/配置或 exec 准备成功后才开始，失败握手不提前消耗扫描预算或停用追踪。`core/git.mjs`、`core/checkpoints.mjs` 使用已安装的实际 Git 可执行文件，避开 macOS 启动器逐命令开销，预算与延迟断言未放宽；shell-env 单测覆盖定位与缓存。
- 按最新要求，只运行相关脚本，最终 **10/10、66 组通过**：chat-coverage-acceptance-ui、desktop-ui-selftest、desktop-ui-smoke、session-content 两项、checkpoint、shell-env、clean-mac、mcp-environment、新 desktop-bridge。新增截图夹具的轮次/时间线问题及旧 smoke 的错误思考预期定向修正后仅补跑失败项；最终桥接并发复核只追加其新单测，没有重跑通过脚本、全量或稳定性连跑。
- 反馈截图 `docs/design/delegation-final/feedback/`：浅/深/390px 共 9 张，已逐张检查；保留连续空块与命令的原有顺序，没有擅自合并。
- 同一最终隔离实例（端口 58358，真实 HOME、隔离 CLEF_HOME/原生状态目录、隔离 Git cwd）完成真实测试 1–8。ocgo / deepseek-v4.1-flash，effort high；原生 OpenCode 配置保留真实插件形态并去凭据，所有模型请求经仅内存持钥网关发往 ocgo，子会话默认 ask 未改为宽松档位。
- 真实验收表 `docs/design/delegation-final/acceptance.md`：12 行中 8 通过。@opencode、@ocgo 均为主模型 0 轮；三档权限、审批冒泡、原创 PNG 在主回复与子卡片显示、思考 id 去重与实时秒数通过。未通过：Codex/OpenCode 发送到 agent_start 分别 13.693s/22.039s（首次调用成功、原文转交正确，超过 10s）；Claude 经 ocgo 返回过 401，60s 未完成；提升审批事件已写入但 UI 未出现卡片，未放行，作为遗留问题记录。未用官方账号或官方生图，没有 shell CLI/安装绕路命中。
- 录制脚本曾因上游取消流错误和对同步 interruptSession 返回值误用 .catch 中断，均已修复并清理；较早录制保留单独证据，不冒充最终完整实例或用较快样本替代最终延迟。
- MCP tools/list 实测最大 **11795** 字符。最终隔离宿主 0、目录已删；真实设置 SHA-256 与开始一致，原生配置校验一致，密钥扫描 0 命中。清理了遗留隔离测试监视器与已记录的临时回归目录，测试日志保存在设计目录。没有对 43917 执行启停；检查期间其监听者从 Antigravity PID 19093 变为 Node PID 47044，后者继续监听。没有构建/替换 /Applications/Clef.app，仓库没有提交或推送。
- 补充实测观察：原创图片已在两处直接显示，但同一图片的路径/内联来源产生重复缩略图（每处 2 张）；验收表保留该观察，未在本轮扩展图片去重实现。权限提升卡缺失目前尚未区分 SSE/页面状态与录制选择器原因，不将其宣称为已修复。
