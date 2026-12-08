# Clef 设置 · 执行端统一版面 v1

2026-12-08。本轮为设计评审交付，包含静态 HTML、共享 CSS、无依赖构建／导出脚本与 2× PNG 清单。未实现产品功能，未修改产品源码或 `docs/design/ui-v2/`，未安装 npm 依赖，未提交或推送 Git。

## 稿件索引

所有尺寸先列 CSS 逻辑视口，再列 2× PNG 的预期像素尺寸。实际是否导出成功以 [exports.json](exports.json) 和 [render-report.json](render-report.json) 为准。

| 稿件 | 内容 | 逻辑视口 | 2× PNG |
| --- | --- | --- | --- |
| [01-cli-overview](mockups/01-cli-overview.html) | 六端混合状态总览；Codex 默认、Claude 未登录但开启、Antigravity 正常、OpenCode 与 dsh 未安装、pi 的 Node 过低；下方 API Key 服务商 | 1440 × 1000 | 2880 × 2000 |
| [02-enable-checking](mockups/02-enable-checking.html) | 点击 Antigravity 开关后的检测过渡态，尚未开启 | 1440 × 1240 | 2880 × 2480 |
| [02b-enable-ready](mockups/02b-enable-ready.html) | agy 1.5.25 满足兼容要求，检测成功并开启 | 1440 × 1240 | 2880 × 2480 |
| [02c-enable-unauthenticated](mockups/02c-enable-unauthenticated.html) | Claude Code 已安装、未登录，允许开启；行内给出 `claude auth login` 和终端登录入口 | 1440 × 1280 | 2880 × 2560 |
| [03-enable-missing-install](mockups/03-enable-missing-install.html) | OpenCode 开关回弹关闭；完整三种安装方式，与官方脚本二次确认面板并列 | 1440 × 1660 | 2880 × 3320 |
| [04-installing-log](mockups/04-installing-log.html) | 安装阶段、完整执行命令、实时日志、经过时间、取消与完成后自动检测说明 | 1440 × 1660 | 2880 × 3320 |
| [04b-install-failed](mockups/04b-install-failed.html) | 网络解析失败、退出码、错误日志、复制手动命令、重新确认安装，开关仍关闭 | 1440 × 1680 | 2880 × 3360 |
| [04c-install-complete](mockups/04c-install-complete.html) | OpenCode 1.2.9 安装完成，自动重新检测并开启；未登录仅提示 | 1440 × 1280 | 2880 × 2560 |
| [05-update-available](mockups/05-update-available.html) | Claude Code 可选更新 v2.1.69 → v2.1.72、来源 npm、完整命令与二次确认 | 1440 × 1620 | 2880 × 3240 |
| [05b-updating-log](mockups/05b-updating-log.html) | 更新中的独立日志状态，原启用设置保留 | 1440 × 1660 | 2880 × 3320 |
| [05c-version-too-low](mockups/05c-version-too-low.html) | agy 1.0.8 低于 Clef 要求 1.1.1，阻止开启；更新到 1.5.25 的脚本确认 | 1440 × 1620 | 2880 × 3240 |
| [06-expanded-detail](mockups/06-expanded-detail.html) | Codex 右侧详细配置抽屉：授权／重新授权、用量、两组模型与强度、权限、目录、主会话编排、行为纠偏、安装环境 | 1440 × 1360 | 2880 × 2720 |
| [07-first-run-empty](mockups/07-first-run-empty.html) | 六端全部关闭，保留完整列表，默认项不可选，引导检测并开启首个端 | 1440 × 1160 | 2880 × 2320 |
| [07b-new-session-empty](mockups/07b-new-session-empty.html) | 新建会话局部图：无已启用端时的提示、设置入口与不可用的发起按钮 | 860 × 660 | 1720 × 1320 |
| [08-cli-overview-dark](mockups/08-cli-overview-dark.html) | 与 01 相同数据，使用产品 `prefers-color-scheme: dark` 变量 | 1440 × 1000 | 2880 × 2000 |
| [09-dependency-unmet](mockups/09-dependency-unmet.html) | pi 要求 Node ≥22.19.0、dsh 要求 ≥24.9.0；解释原因与解决方式，不提供一键安装 | 1440 × 1660 | 2880 × 3320 |

PNG 与 HTML 同名，PNG 输出在本目录顶层。长图用于完整评审操作面板；真实窗口维持现有设置页的纵向滚动，不将窗口高度固定到长图高度。01、07、08 的六个执行端均应同时出现在视口中。

## 布局与交互决策

- 左侧只保留一个「执行端」入口，与常规、多端 MCP 接入、版本更新并列。六端及自定义 API Key 服务商从同一版面进入，撤掉逐端导航与全局「实验性执行端」开关。OpenCode、pi、dsh 保留行内实验性标记。
- 主区采用固定顺序的紧凑列表。名称与识别色、安装／授权状态与版本、操作、启用四列对齐；安装成功不等于已开启，绿色可用状态与蓝色启用开关分别表达。默认标记跟随实际选中的已启用端。
- 顶部的默认执行端选择器只列已开启的端；六端全关时禁用选择器并说明原因。本稿建议关闭当前默认端时清空默认选择，不自动回退到 Codex；仍可从其余已启用端中显式选择。首次成功启用是否自动设为默认，列为实施前待定项。
- **选择右侧抽屉承载详细配置。** 授权、用量、双预设和权限内容较多，行内全展开会把其余 CLI 推出视口。660px 抽屉保留左侧六端名称及当前行上下文，且能独立滚动；关闭后回到原列表位置。安装／更新操作就近放在对应行下方，最多展开一个操作面板，不另开逐端设置页。
- 启用／禁用为独立即时保存操作。详细模型、权限等配置沿用显式「保存配置」，保存按钮仅在抽屉底部，避免用户误以为检测后的启用还没有生效。
- 自定义 API Key 服务商放在六端列表下方。保留「新增服务商」与已有条目配置入口；明确 API Key 仍需要已启用且协议兼容的 CLI，不能绕过全部禁用状态。这里不展开重做已有服务商编辑器。
- 字体、基础圆角、边框、间距与胶囊遵循现有设置页。共享 [design.css](mockups/design.css) 直接 `@import "../../../../monitor/styles.css"`，按钮复用 `.copy-btn`，导航复用 `.snav-*`；Logo 使用 `monitor/favicon.png`。无外部字体、图片或样式资源。执行端图标采用本地内联 SVG／π 与识别色，不声称为官方 Logo。
- 深色稿没有复制一套产品主题值。`render.mjs` 用 `--force-dark-mode` 加 `--blink-settings=preferredColorScheme=0` 触发实际媒体查询（headless shell 只认后者），并检查媒体查询结果；手动打开 08 的 HTML 时会跟随系统主题。

## 状态流转

1. 初装六端的 `enabled` 均为 `false`，本机探测可以显示已安装，但不自动启用。用户点开关后进入检测态，检测期间锁定该开关，不先画成开启。
2. 检测结果为 `ok`：开启、显示实际版本并保存。`unauthenticated`：同样允许开启，在当前行提供登录说明、命令复制与桌面端终端登录入口。API Key／中转可能使登录探测不完整，继续遵守现有不阻塞规则。
3. `warn` 表示版本或认证暂未确认，使用中性／琥珀提示和重新检测入口；不新增阻塞门槛。只有 `missing`、`version-unmet` 阻止开启，与 `unavailableReason()` 一致。
4. `missing`：开关回弹关闭，展开该端的 `CLI_INSTALL.commands`。每种符合前置依赖的方式均有「复制命令」与「一键安装」。03 示范 OpenCode 的官方 V1 脚本、npm、Homebrew 三种方式，命令原文直接来自仓库元数据。
5. 点击一键安装先显示二次确认面板，用户可同时核对安装方式与完整命令。确认面板说明网络需要、执行环境和写入位置；`curl | sh/bash` 额外显示下载脚本直接执行的风险。复制命令不要求执行确认。
6. 确认后显示实际阶段、经过时间、完整命令、实时日志和取消。没有可靠百分比时使用阶段进度，不虚构下载百分比。成功后自动重新检测，只有满足安装／版本要求才开启；未登录允许开启并显示认证命令。
7. 安装失败保留关闭状态，显示可读错误、退出码、日志与同一条手动命令。再次安装重新进入确认。取消停止任务，安装器已经写入的文件可能保留；不承诺自动卸载或回滚。
8. 可选新版本与最低要求不满足分开表达。05 可选更新不阻止当前已启用端；05c 最低 CLI 版本过低保持关闭。两者均展示「一键更新到 vX.Y.Z」、完整命令与确认，再进入与安装一致的日志／取消流程。由“启用失败”触发的更新成功后重新检测并开启；已启用端的可选更新保留原启用意图。
9. Node 前置依赖不满足时先解释要求与当前运行时差异，再引导升级／切换 Node、重启 Clef、重新检测。此时不提供直接一键安装。即使 pi 官方脚本支持按需安装 Node，本稿也遵循本轮要求先解决依赖；dsh 只展示解决依赖后可使用的手动命令。
10. 新建会话与派发入口只展示已启用的兼容执行端。全关时保留清晰的设置入口，发起按钮不可用；不把 API Key 条目当成独立 CLI。

安装方式与认证应全部复用现有登记数据，不能只照搬 OpenCode 示例：

| 执行端 | 现有安装方式 | 认证命令／说明 | 已登记的要求 |
| --- | --- | --- | --- |
| Codex | npm、Homebrew cask、官方 sh 脚本 | `codex login` | 原生无需 Node；npm 要求 Node ≥16；CLI 最低版本未确认 |
| Claude Code | 官方 bash 脚本、Homebrew cask、npm | `claude auth login` | 当前 npm 安装要求 Node ≥22；原生无需 Node；CLI 最低版本未确认 |
| Antigravity | 官方 bash 脚本 | `agy`，按终端提示登录 Google | Clef 兼容要求 agy ≥1.1.1，不声称为官方最低版本 |
| OpenCode | 官方 V1 bash 脚本、npm V1、Homebrew V1 tap | `opencode auth login` | 已测试 V1 1.2.9，不自动切换到 V2 |
| pi | 官方 sh 脚本、npm `--ignore-scripts` | 运行 `pi` 后 `/login` | Node ≥22.19.0；CLI 最低版本未确认 |
| dsh | npm | 配置 `DEEPSEEK_API_KEY` 或 Clef API Key 服务商；TUI 登录不能代替 headless 凭据 | Node ≥24.9.0；开发者预览 |

安装后检测搜索目录、`CLEF_*_BIN`、nvm／PATH 改动需要重启的提示，继续使用 `CLI_INSTALL.search` 与 `INSTALL_ACTIVATION` 的真实含义。授权弹窗、模型目录、用量窗口、Claude 认证偏好、dsh 日志上传偏好等已有端专属内容仍归入该端抽屉；没有把它们变成跨端全局选项。

## 后端需要配合的能力

以下是实施清单，本轮没有增加接口或持久化字段。

| 能力 | 需要实现的行为／边界 |
| --- | --- |
| 每端启用持久化 | 建议 `settings.providers[id].enabled`，六端新配置均缺省 `false`。安装状态、授权状态与启用意图分别保存／探测。切换成功后立即返回最新状态，前端更新计数和默认选项。 |
| 替代全局实验开关 | 不再用 `experimentalProviders` 决定 OpenCode／pi／dsh 是否出现；六端总是可见，是否可用于新会话取决于各自 `enabled`。实验性仅为展示元数据。 |
| 旧设置迁移 | 建议缺少 `enabled` 的端按 `false` 迁移，保留已有模型、权限、API Key 等配置；旧 `experimentalProviders` 不自动开启任何端。无效默认端清空，不默默回退到未启用 Codex。是否对已用用户采取不同迁移规则，需要用户拍板。 |
| 默认端与会话选项 | `defaultProvider` 只接受已启用端或空值；关闭默认端时同步清空。新会话、服务商兼容驱动、主／子派发与 MCP 可选执行端需要遵循统一启用状态。迁移不应主动终止已经运行的会话。 |
| 单端启用检测 | 复用现有 CLI 探测并返回 `missing / version-unmet / unauthenticated / ok / warn`、实际可执行文件、CLI／Node 版本、要求、认证命令。区分最低 CLI 不满足与 Node 不满足，避免把 Node 升级按钮误当 CLI 更新。 |
| 安装／更新计划 | 以端 ID、安装方式 ID 请求计划，返回完整登记命令、来源、前置依赖、是否联网、脚本风险和将执行的操作。前端显示确认后才能启动任务；不接收用户可编辑的任意 shell 命令作为安装请求。 |
| 可执行命令边界 | 只执行 `CLI_INSTALL` 登记的命令；前端发送登记项标识，由后端解析命令，不能相信前端传来的命令字符串。展示给用户的完整命令与执行计划一致。不能隐式提权或自动处理 sudo 密码。 |
| 更新命令登记 | 当前 `CLI_INSTALL` 只有安装命令，没有独立更新命令表。05 使用已登记的 npm `…@latest` 命令覆盖安装；05c 展示复用已登记官方脚本的更新计划，需核实脚本支持升级。Homebrew 的 `brew upgrade` 等未登记命令需先补充受控元数据，不能在前端任意拼接。 |
| shell 与任务生命周期 | 在当前用户登录 shell 的环境中运行，继承其实际 Node／npm／Homebrew／PATH；向前端回报检测到的运行环境。后台任务有明确 ID、运行／成功／失败／取消状态、退出码、超时与取消机制；取消结束进程组并汇报结果。 |
| 实时日志 | stdout／stderr 流式回传，可采用 SSE 或现有事件通道；支持重新进入设置时继续读取当前安装任务，显示最后状态与可复制日志。日志不包含 API Key 等凭据。 |
| 完成后探测 | 安装或更新结束后自动执行与手动检测同一套逻辑，按用户本次启用意图写入 `enabled`；完成但仍 missing／version-unmet 时显示具体原因，不能仅凭安装器退出码判定可用。 |
| 依赖说明 | 返回 CLI 实际使用的 Node；Node 不满足时不创建一键安装计划，给出最低要求、当前值、桌面端 Node 选择／官方安装说明以及重启提示。 |
| 登录与详细配置 | 复用现有终端授权桥接、模型目录、预设、权限、用量窗口接口。终端登录后明确提供重新检测入口；不把未确认认证新增为启用阻断条件。 |
| 最新版本查询 | 独立于 `testedVersion`、`minVersion`，返回来源、目标版本与检查时间。npm 安装可查对应包的 dist-tag；Homebrew 查对应 formula/cask 元数据；官方脚本安装查对应官方发布源。具体源必须按端和安装方式登记，不能从任意用户 URL 拉取。查询失败显示「最新版暂未确认」，不影响本机已满足要求的版本。 |
| 版本来源与系列 | OpenCode 保持 V1 兼容系列；dsh 明确预览／RC 渠道；官方脚本／npm latest 执行时版本可能变化，完成后以本机探测为准。需要确认 Antigravity 官方版本源与脚本升级行为。 |

## 示例数据的边界

Codex v0.173.0、Antigravity v1.5.25、OpenCode v1.2.9、pi v1.8.0、dsh v0.2.2-rc.5 与当前仓库实测元数据一致；**实测版本不代表线上最新版**。图中的「最新」值、Claude Code v2.1.69／v2.1.72、时间、额度、账号套餐和日志都是用于状态设计的静态示例，没有联网查询或运行安装命令。05c 的 agy 1.0.8 为模拟低于最低要求的独立情景。09 的 Node 20.19.0 为依赖不满足情景；05 使用 Node 22.19.0 演示 npm 更新，两个场景不是同一次检测过程。

没有真实密钥、真实账号、真实项目路径或真实日志。`api.example.com` 为占位域名；API Key 只显示「已配置」，不显示示例伪密钥。

原稿内的链接可在已制作的状态快照间跳转；开关、复制、取消任务、登录、新增服务商、保存等按钮仅展示设计，没有接入真实操作。确认面板也不会执行命令。

## 构建、导出与检查

主会话在宿主机补跑导出：16/16 张通过布局检查（见 render-report.json）。headless shell 下 `--dump-dom` 与 `--screenshot` 同时使用会挂起，render.mjs 已改为每页分两次运行（截图一次、读取布局检查一次）。

不需要安装任何 npm 依赖。在仓库根目录执行：

```sh
node docs/design/settings-cli-v1/mockups/build.mjs
node docs/design/settings-cli-v1/mockups/render.mjs /private/tmp/clef-installation-chrome-umvs1jyz/chrome-headless-shell-mac-arm64/chrome-headless-shell
```

HTML 已生成，可直接打开评审。只有重新生成稿件时才需要运行 `build.mjs`；它会将清单重置为待导出。只补导出一张或多张时，在浏览器路径后传不带扩展名的稿件名：

```sh
node docs/design/settings-cli-v1/mockups/render.mjs /absolute/path/to/chrome-headless-shell 01-cli-overview 08-cli-overview-dark
```

导出固定使用 `--headless --single-process --in-process-gpu --no-sandbox --force-device-scale-factor=2`。浏览器临时 profile 通过 `mkdtemp` 新建，结束后仅删除该次创建的临时目录。脚本检查 PNG 的实际尺寸，并从同一次浏览器进程获取非视觉布局报告，检查文本溢出、内容边界、六端行数、滚动溢出与深浅主题。出图遇到浏览器启动错误会立即停止，不重试；已成功的图片记录保留。

**本次出图结果：PNG 0 / 16，待主会话补跑。** 首次执行指定 Chrome Headless Shell 后，浏览器创建了临时 profile，但没有产出 PNG，也没有正常退出；已主动中止该次运行（执行会话返回 130），没有重新启动浏览器。未获得可归因于 `spawn -88` 或 `SIGABRT` 的报错，因此这里只记录受限执行环境中本次导出未完成，不推断具体原因。临时 profile 已清理。

导出脚本现已补齐 ui-v2 同样使用的 `--disable-gpu`，并设定每次浏览器进程 45 秒超时、监听退出事件，避免等待管道关闭而长期无反馈；修改后没有重试浏览器。主会话可在可启动浏览器的环境中执行上面的完整导出命令。清单中的 `expectedPixels` 是计划尺寸，不能当作已导出图片的实际尺寸。

已集中完成的检查：16 份 HTML 均可解析，15 份设置全页均含完整六行、局部新建会话图独立；所有本地资源及状态链接存在，无远程媒体资源；脚本语法通过；2× 计划尺寸一致。读取的产品文件与 ui-v2 共 43 个文件在检查时 SHA-256 无变化。因为没有 PNG，本轮没有声称通过浏览器布局或视觉验收。

## 实施前需要用户拍板

1. **老用户升级迁移**：是否同样把缺少逐端启用字段的六端全部置为关闭？本稿按“默认全部禁用”提出该方案；另一选择是保留既有稳定端使用习惯，只对全新配置全关。该选择只影响后续实现，不阻塞本轮静态稿。
2. **首次启用后的默认项**：成功启用第一个端后自动设为默认，还是由用户在顶部显式选择？本稿倾向显式选择；全关时不保存默认端。
3. **自动更新支持范围**：首轮是否先支持已登记 npm 命令的更新，其余安装来源待补全更新元数据？稿件展示了 npm 和官方脚本两种确认形态；官方脚本的升级行为需后端核实后再落地。

确认设计后再实施。本轮没有需要立即代替用户决定的不可逆操作。
