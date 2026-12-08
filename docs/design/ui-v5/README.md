# Clef UI v5 设计稿

本轮只交付设计，待用户确认后再实施。所有新增文件位于 `docs/design/ui-v5/`；`monitor/`、`core/` 与 v4 稿均未修改，不提交 Git。

基线为已实施的 UI v4（分支 `clef/v1.1-ui-v3`，提交 `3e997c0`）。已先查看本目录 `reference/` 中的三张实际产品截图，再对照当前 `monitor/app.js`、`styles.css` 的结构整理实施位置。

## 稿件索引

全部 PNG 规格为 **1440 × 1000，1×**。`01b` 是在同样的 1440px 画布内把侧栏改为 240px，便于直接比较工作区；不是 240px 宽的整张裁图。

| 稿件 | HTML | PNG | 主要检查点 |
| --- | --- | --- | --- |
| 01-sidebar | [打开](mockups/01-sidebar.html) | [查看](01-sidebar.png) | 280px 侧栏，42px 行，新建会话上下文与悬停操作 |
| 01b-sidebar-narrow | [打开](mockups/01b-sidebar-narrow.html) | [查看](01b-sidebar-narrow.png) | 240px 侧栏，字号与行高保持一致，长执行端省略 |
| 02-settings-cli | [打开](mockups/02-settings-cli.html) | [查看](02-settings-cli.png) | 六个 CLI、统一操作列、两种 API Key 运行方式 |
| 02b-settings-cli-dark | [打开](mockups/02b-settings-cli-dark.html) | [查看](02b-settings-cli-dark.png) | 同一设置页的深色主题 |
| 03-hub-running | [打开](mockups/03-hub-running.html) | [查看](03-hub-running.png) | 1 完成、2 运行、1 待确认、1 排队；右侧问题区 |
| 03b-hub-running-dark | [打开](mockups/03b-hub-running-dark.html) | [查看](03b-hub-running-dark.png) | 同一执行状态的深色主题 |
| 03c-hub-complete | [打开](mockups/03c-hub-complete.html) | [查看](03c-hub-complete.png) | 五任务完成，流程满宽，验收作为最后节点 |
| 03d-hub-single-task | [打开](mockups/03d-hub-single-task.html) | [查看](03d-hub-single-task.png) | 对应实际截图的第 7 轮单任务完成态，缩短流程高度 |

HTML 使用系统的 `prefers-color-scheme`，深色 PNG 按导出清单强制深色。若直接打开深色稿 HTML，需使用深色系统主题或浏览器的主题模拟。

## 1. 侧栏：只放宽一点，拉开标题与元信息层级

> 用户原话：「侧边栏可以稍微宽松一点，一点点即可，其它信息要明显比标题小，标题可以大一号。」

参考：[current-sidebar.webp](reference/current-sidebar.webp)。

- 行高由 v4 的 36px 调到 **42px**，只增加 6px；保留两行结构与原来的当前/历史分组。
- 标题 **13.5px / 600 / 18px 行高**；执行端、时间、用量 **10.5px / 400 / 14px 行高**，统一用 `--fg-faint`。执行端只让小图标保留品牌色，整段名称不再和标题抢视觉权重。
- 保留 v4 的 2px 选中线、轻底色、分组标题样式与固定状态标记位置。
- 280px 和 240px 用同一字号、行高与布局。标题、过长执行端名称允许省略，悬停标题可读完整信息；时间与用量作为右段整体保留。
- 修复「12/6 13:1复制」：元信息行使用两个布局区域，左边是执行端，右边是读数或操作。悬停/键盘聚焦时，**右段整块切换为复制、删除图标**，时间与用量同时退出布局；按钮不绝对定位，不盖在文字上。
- 两张侧栏稿固定展示一条悬停行（`rhino3d 鸿蒙对标修复（1）`），方便 PNG 审阅。其它行可在 HTML 中实际悬停。复制图标保留现有「复制终端接管命令」语义。

## 2. 执行端设置：统一列位置与每行操作数量

> 用户原话：「执行端设置页展示比较混乱（截图中红框的『操作 / 启用』列）。」

参考：[current-settings-cli.webp](reference/current-settings-cli.webp)。

- 表头与全部六行使用同一栅格：**执行端 / 状态与版本 / 主操作 / ⋯ / 启用**。主操作左对齐，⋯ 与开关各占固定位置；不根据本行按钮数量右对齐整段操作。
- 每行最多一个主操作：未安装显示「安装」，存在可更新版本显示「更新到 vX」，其它情况保留空列。例如 Antigravity 行没有主按钮，但菜单与开关位置不移动。
- 所有安装/更新按钮使用相同的描边、字号与强调色。重新检测、详情、查看文档统一进入该行 **⋯** 菜单。
- 状态第一行展示「正常 · 已授权」或「未安装」，第二行展示当前版本与可更新版本。只有更新提示用弱琥珀色；实验性标签、未安装状态用低对比文字与轻边框，仍可读。
- 启用列只有开关；移除逐行「已开启 / 已关闭」文字。保留 `role="switch"`、`aria-checked` 和包含执行端名称的无障碍标签。表头居中对齐开关，不裁切。
- API Key 服务商也使用相同的身份、状态、操作栅格，展示协议与运行方式，配置入口对齐上表主操作列。保留「新增服务商」「配置」能力；不额外添加 API 启用开关。

## 3. 中控：当前轮任务成为主角，验收回到同一流程

> 用户原话：「中控版面还是主从不分，看过去所有信息同样大小，而我主要关注的是当前轮次正在进行的任务，其它信息都是次要的。」

参考：[current-hub.webp](reference/current-hub.webp)。

- 当前轮标题 **25px / 650**，项目标题降低到 17px。首屏的主要面积是当前轮流程，运行节点标题 14.5px，实时步骤 11.5px；运行节点增高到 99px，蓝色左边线、轻底色、进行环与强调耗时共同表达进行态。
- 顶部四格大数字卡全部移除。当前轮状态、耗时和本轮用量合成一行 10.5–11px 读数；累计用量、缓存、累计耗时、master id、默认队列并入项目副行，使用 9.5–10px 弱文字。
- 已完成、待确认、排队节点保留名称与必要状态，视觉弱于运行节点。排队节点直接写出「等待 B2、B3」，完整队列与依赖信息仍可进入节点更多菜单。
- 历史轮次使用低对比的 32px 折叠摘要，默认不展开，不与当前轮争面积。

> 用户原话：「关联图为什么把最后一步验收拆分出去了，他们不是一个整体吗。」

- **只有一份连续流程**：主会话起点 → 方案设计 → 方案审核 → 分发 → B1…Bn 并行任务 → 汇聚 → 验收与整合。
- 设计与审核在主会话小节点内依次呈现，连线由审核节点离开，再分发到任务；不再在图上方另放重复的四阶段步骤条。
- 所有任务的右端汇聚到同一个验收节点。执行中验收显示「等待全部结果 / 未开始」；全部完成且主会话验收完成时，最后节点显示「已验收 / 查看记录」。图下方不再放独立的「主会话验收」横栏。
- 本组样例中设计、审核、验收都由主会话完成，轻节点明确写「主会话完成」，没有伪造 B 编号或执行端子会话。实施时真实存在的阶段子会话仍用实际会话入口，验收状态以阶段记录为依据。
- 多任务完成态使用全部 1104px 工作区宽度；单任务态保留起点、执行任务、终点，将流程高度降为 **306px**，任务卡加宽到约 520px，避免用五任务高度装一个节点。

> 用户原话：「右侧『问题已结案』为什么还要单独展示，都已经结束不关注了。」

- 右侧只承载当前需要确认的问题，保留 v4 的选项、其它输入、按需求继续入口。
- 只要没有待确认问题，问题区就不渲染，流程自动变成单列满宽。完成态没有「问题已结案」「已处理」「暂无待处理」占位卡。
- 已解决问题的回执只在对应子会话中保留；中控不再选取最近一条已解决问题作为侧栏内容。当前轮不再堆积历史问题。
- 保留一键分屏、查看 diff、工作区更多菜单；每个任务常显「查看 / + 分屏 / ⋯」。依赖、worktree、队列、嵌套记录进入 ⋯，B3 菜单展示可展开的嵌套记录示例。验收节点内保留执行记录入口。

## 尺寸与字号规范

| 元素 | v5 规格 | 颜色 / 排版约束 |
| --- | --- | --- |
| 导出画布 | 1440 × 1000，1× | 所有八张一致 |
| 侧栏 | 280px / 240px | 窄版不缩字号 |
| 侧栏会话行 | 42px，18px + 2px + 14px，垂直各 4px | 当前、历史共用 |
| 会话标题 | 13.5px / 600 | `--fg-2`，选中时 `--fg` |
| 会话元信息 | 10.5px / 400 | `--fg-faint` |
| 分组标题 / 状态标签 | 10px / 9px | 延续 v4 主次 |
| 选中线 | 2px，距上下各 5px | `--primary` 与轻底色 |
| 设置页内容间距 | 左右 28px，顶部 23px | 工作区可用宽度 1104px |
| CLI 栅格 | `252px minmax(0,1fr) 148px 28px 48px` | 列间 16px，左右内距 18px |
| 设置表头 / CLI 行 / API 行 | 33px / 72px / 64px | 两张深浅稿共用 |
| CLI 名称 / 状态 / 版本 | 14px / 11.5px / 10.5px | 名称 600，次行低对比 |
| 主操作按钮 | 11px，最小宽 125px，高 31px | 相同描边与强调色 |
| 开关 | 32 × 19px | 居中于 48px 启用列 |
| 中控项目标题 / 副行 | 17px / 9.5–10px | 累计数据只出现在副行 |
| 当前轮标题 | 25px / 650 / 32px 行高 | 页面最高的内容层级 |
| 当前轮读数 | 10.5–11px | 一行，无统计卡 |
| 中控问题列 | 264px，间隔 16px | 没有问题时移除整列 |
| 多任务流程 / 单任务流程 | 590px / 306px 高 | 验收始终在图内 |
| 任务卡 | 通常 88px，运行 99px，单任务完成 116px 高 | 运行节点为主 |
| 任务标题 / 实时步骤 | 14.5px / 11.5px | 单任务标题 16px |
| 任务元信息 / 操作 | 9.5–10px | 耗时用等宽数字，动作常显 |
| 历史轮次 | 32px 行高，9.5–10.5px | 默认折叠，低对比 |

`mockups/design.css` **直接导入 `monitor/styles.css`**。深浅两套界面共用产品的背景、前景、边框、强调色、系统字体变量；本稿只追加层级、几何尺寸和少量状态色，不建立另一套产品主题。

## 与 v4 的差异

| 项目 | v4 | v5 |
| --- | --- | --- |
| 侧栏行与文字 | 36px；12px 标题、10px 元信息 | 42px；13.5px 标题、10.5px 弱元信息 |
| 悬停操作 | 绝对定位，可能盖住时间 | 与元信息右段互斥显示，参与行布局 |
| 设置操作列 | 多个动作混排、右对齐 | 一个主操作 + 固定 ⋯ + 固定开关 |
| 启用状态 | 开关与「已开启 / 已关闭」重复 | 仅开关及无障碍语义 |
| 顶部统计 | 四张 20px 数字卡 | 一行读数与项目副行 |
| 当前轮标题与任务 | 12px 标题、61px 任务卡 | 25px 标题、88–99px 任务卡 |
| 流程与验收 | 阶段条、调度图、图下验收横栏 | 一张含验收终点的连续流程图 |
| 无待确认问题 | 右侧回执或已结案卡 | 无侧栏，图自动满宽 |
| 单任务完成 | 大画布仍按多任务布置 | 横向紧凑流程，306px 高 |

## 确认后实施清单

以下为后续实施定位，**本次没有改动这些函数、选择器或行为**。函数名与选择器均来自当前工作区源码。

| 范围 | `monitor/app.js` 定位 | `monitor/styles.css` 定位 | 预期实施 |
| --- | --- | --- | --- |
| 侧栏几何与主次 | `compactSessionRow()`、`renderSessionRow()`、`renderSessionGroup()` | `.session-row.compact-session-row`、`.row-top`、`.row-bottom`、`.row-title`、`.chain-title`、`.row-meta-line`、`.row-provider`、`.row-meta-text` | 所有列表入口使用同一 42px 几何与字号；执行端文本变淡 |
| 悬停替换 | `compactSessionRow()` 中元信息与 actions 的结构 | `.row-hover-actions`、`.row-mini-btn`、`.row-meta-text` 及 hover / focus-within 规则 | 右段改为互斥的读数/图标布局，移除覆盖文字的绝对定位；保留现有 data-action 与复制内容 |
| 设置固定列 | `renderCliOverview()`、既有 `cliButton()` 与 `renderCliPanel()` | `#settings-pane-providers .cli-grid`、`.cli-columns`、`.cli-row`、`.cli-actions`、`.cli-enable`、`.cli-switch` | 表头与各行同列；至多一个主操作，其余移入同一菜单；开关去重复文本 |
| 设置状态与 API | `renderCliOverview()` 内状态、版本与 `settings-custom-list` 渲染 | `.cli-identity`、`.cli-name`、`.cli-status`、`.cli-version`、`.cli-pill.preview`、`.cli-custom-card`、`.cli-custom-meta` | 分清名称/状态/版本，API 区块沿用相同列与配置入口 |
| 中控主次 | `renderHubBoard()`、`hubCounts()`、`hubUsage()`、`hubRunDuration()` | `#hub-board`、`.hub-summary`、`.hub-summary-context`、`.hub-global-stats`、`.hub-current-run`、`.hub-run-heading` | 压缩统计，放大当前轮标题；累计数据并入副行 |
| 连续流程与验收 | `renderHubRun()` | `.hub-stage-progress`、`.hub-dispatch-map`、`.hub-flow-lines`、`.hub-master-node`、`.hub-flow-tasks`、`.hub-result-summary`、`.hub-acceptance` | 移除重复步骤条和图外验收条；将阶段、并行任务、汇聚和验收连接在同一图内 |
| 节点进行态与入口 | `hubTaskCard()`、`hubSessionActions()`、`hubNestedSessions()`、`sessionTime()` | `.hub-task-card.hub-dispatch-node`、`.hub-card-title`、`.hub-card-foot`、`.hub-card-time`、`.hub-node-dependency`、`.hub-more` | 放大运行节点、实时摘要与耗时；保留查看、分屏、队列、依赖、worktree 与嵌套入口 |
| 待处理条件 | `renderHubAttention()`、`renderHubRun()`、沿用 `renderQuestionChoices()` | `.hub-command-grid`、`.hub-attention`、`.question-choices`、`.question-other-form` | 只渲染未解决且有关联问题的会话；集合为空时不渲染问题栏，切为满宽 |
| 问题回执 | `renderDecisionReceipt()` 及其中控调用处 | `.question-decision-receipt`、`.detail-alert` | 去掉中控的历史回执分支，保留子会话中的回执 |
| 完成 / 单任务 / 历史 | `renderHubRun()`、`renderHubBoard()` 中历史渲染 | `.hub-command-grid`、`.hub-dispatch-map`、`.hub-history-run`、`.hub-history-content` | 满宽完成态；按任务数量收紧图高；历史默认折叠 |

不需要修改 `core/` 或 `monitor/index.html` 的应用壳层；是否需要为菜单增加最小 DOM 容器，以后续实施时现有事件委托方式为准。本稿不引入新配置项或数据接口。

## 本地生成、导出与自检

零 npm 依赖；只使用 Node 内置模块。静态数据与全部图片、脚本、样式均来自本地，HTML 禁止连接请求，没有 `fetch`、XHR、WebSocket 或远程字体。

```sh
node docs/design/ui-v5/mockups/build.mjs
node docs/design/ui-v5/mockups/render.mjs
```

默认浏览器：

```text
/private/tmp/clef-installation-chrome-umvs1jyz/chrome-headless-shell-mac-arm64/chrome-headless-shell
```

- `--dump-dom` 和 `--screenshot` 使用两个独立进程；设备缩放固定为 1。
- 深色使用 `--force-dark-mode --blink-settings=preferredColorScheme=0`。
- 浏览器启动失败会立即停止整批，不切换浏览器、不重试；清单标记 blocked，交由主会话导出 PNG。
- [exports.json](exports.json) 记录每张的 HTML、主题、目标尺寸与导出状态；[render-report.json](render-report.json) 记录实测尺寸、排版、列对齐、流程状态、问题区、资源与浏览器错误。
- 自检范围：两种侧栏宽度、42px 行高与字号、悬停替换不重叠、六行列对齐、主操作不超过一个、开关无重复文本、五任务状态数量、流程内验收、完成态无问题栏且满宽、单任务紧凑布局、历史初始收起、深浅主题、视口溢出与零网络资源。
- HTML 内可操作悬停、⋯ 菜单、嵌套记录、历史折叠、问题选项与其它输入；安装、更新、删除、发送、开关等均为静态展示，不执行产品动作。

### 本次实测结果

已用指定的 headless shell 集中导出一批，**8 / 8 通过**，`render-report.json` 的总状态为 `passed`，浏览器重试次数为 0。随后逐张查看全部八张 PNG，未发现裁切或文字覆盖。

| 检查 | 结果 |
| --- | --- |
| PNG 尺寸 / 缩放 | 八张均为 1440 × 1000、1× |
| 侧栏 | 实测宽 280 / 240px；行高均 42px；标题 13.5px、元信息 10.5px；悬停操作不重叠执行端 |
| 设置 | 六个 CLI 与 API 行列对齐；每行主操作数量 `1,1,0,1,1,1`；6 个菜单、6 个开关、3 个开启；无重复启用文本 |
| 进行中 | 完成 / 运行 / 待确认 / 排队为 `1 / 2 / 1 / 1`；只有 1 个问题区；验收为图内未开始节点 |
| 多任务完成 | 5 个完成节点；0 个问题区；流程满宽；验收完成 |
| 单任务完成 | 1 个完成节点；0 个问题区；流程满宽；验收完成；306px 紧凑图高 |
| 主次与去重 | 当前轮 25px > 项目 17px；无重复阶段条、图外验收条或中控回执 |
| 主题 / 历史 | 两张深色稿主题正确；所有历史轮次初始收起 |
| 浏览器 | 无运行错误、无视口溢出、无 HTTP(S) 资源请求 |
| 脚本 | 四个 JS / MJS 文件均通过 `node --check` |
| 产品范围 | `git diff --name-only` 为空；`monitor/app.js`、`styles.css`、`index.html` 的 SHA-256 与开始时完全一致 |

## 待确认

没有新增业务分歧。建议按本稿的 **42px 行高、统一操作列、完整流程图与条件问题栏** 一并确认；确认后另行实施产品改动。
