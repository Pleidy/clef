# Clef 中控界面 · v3 流程图评审稿

2026-12-07，按 `docs/ui-redesign-plan.md` §2.6 修订。本轮仅修改本目录的设计交付文件，没有修改产品源码、安装 npm 依赖或提交 Git。

## 本轮交付

| PNG | 内容 | 逻辑视口 | PNG 实际尺寸 |
| --- | --- | --- | --- |
| [01-hub-attention.png](01-hub-attention.png) | 跨轮用户确认置顶；方案 → 审核 → 三任务执行组 → 待开始验收 | 1440 × 1100 | 2880 × 2200 |
| [02-hub-running.png](02-hub-running.png) | 三任务运行、一任务排队；B2 展开两个子会话 | 1440 × 1000 | 2880 × 2000 |
| [03b-hub-history-expanded.png](03b-hub-history-expanded.png) | 当前轮单会话退化；历史轮按 85% 缩放展开 | 1440 × 900 | 2880 × 1800 |
| [03c-hub-narrow.png](03c-hub-narrow.png) | 920px 主区内纵向阶段、两列执行组；使用 02 的数据 | 1180 × 1100 | 2360 × 2200 |

以下三张已通过的设计稿及对应 HTML 原文件保持字节不变，未重新导出：

| PNG | PNG 实际尺寸 |
| --- | --- |
| [03-split-empty.png](03-split-empty.png) | 2880 × 1800 |
| [04-sidebar-compact.png](04-sidebar-compact.png) | 2880 × 2000 |
| [05-settings-general.png](05-settings-general.png) | 2880 × 2000 |

七份静态 HTML 位于 [mockups/](mockups/)，名称与 PNG 一一对应，共用 [design.css](mockups/design.css)。新增样式限定到 v3 中控相关元素，保留原有通过页面的样式。CSS 仍直接引用 `monitor/styles.css`，Logo 仍引用 `monitor/favicon.png`，没有外部字体或图片请求。

## 设计落实

- 摘要条保留原有标题、主控、队列、master ID、状态胶囊和操作结构。01 显示 3 项待你确认；02 显示指定的「运行 3 · 排队 1 · 派发 5/16」。
- 01 顶部汇总主会话高风险问题、第 2 轮 B2 高风险问题，以及历史第 1 轮 Claude 尚未处理的用户确认。普通「待主会话确认」不进入顶部，03b 仅在历史会话卡片上展示琥珀胶囊。
- 横向流程按实际阶段排列，使用 1.5px、`#c9d2df` 细线箭头。执行组有左侧扇出、右侧汇合，容器采用 `1px dashed #d4dbe6` 和 `#fafbfd` 极浅底色。
- 会话卡片为白底、8px 圆角，左侧执行端色条为 3px。按 §2.6 使用 Codex 蓝、Claude 橙、Antigravity 绿，仅用于新流程卡片；既有侧栏配色保持不变。待开始卡片为灰色虚线并降低不透明度。
- 卡片采用编号、执行端与任务名、状态及耗时、当前动作、右下「查看 / + 分屏」的紧凑层级。排队卡片直接展示「排队中 · 等 B1」及「切 worktree 并行 / 取消」。运行时长统一为「2分18秒 · 进行中」一类格式。
- B2 的「↳ 派发 2 · 1 运行」胶囊默认展开，子会话使用缩进迷你行，未增加一层流程箭头。pi 显示运行中，OpenCode 显示已完成。
- 主区宽度低于 1100px 时，通过容器查询将阶段改为纵向、执行组改为两列。03c 主区实测为 920px。03b 上方当前轮只有一个执行会话，直接显示单卡和后续待开始阶段，没有空并行容器和空方案／审核列。
- 03b 历史流程只包含②审核、③两个执行任务及完成终点，整个历史流程以 CSS `zoom: .85` 缩放，未重复显示轮次胶囊或拆分入口。

1440px 宽视口中，阶段卡片宽约 243px，执行组卡片宽 276px，通过弹性阶段列容纳四阶段，无需横向滚动。数字使用 `tabular-nums`。

## 出图和验证

本轮沿用本机 Chrome Headless Shell 158.0.8127.107，以 `--force-device-scale-factor=2` 截图。本执行环境采用 `--single-process --in-process-gpu --no-sandbox` 启动静态出图进程。临时浏览器包和 `.chrome-tmp` 用户目录已在完成后删除。

```sh
python3 docs/design/ui-v2/mockups/build.py
node docs/design/ui-v2/mockups/render.mjs /absolute/path/to/chrome-headless-shell
```

出图脚本默认只导出本轮四张；可在可执行文件路径之后指定单张或多张文件名，避免重新导出已通过的稿：

```sh
node docs/design/ui-v2/mockups/render.mjs /absolute/path/to/chrome-headless-shell 02-hub-running
```

[flow.js](mockups/flow.js) 绘制确定性的 SVG 连线，并实现三项设计预览交互：点击待确认卡片定位顶部问题、点击「等 B1」定位并高亮 B1、展开或收起 B2 子会话。回答、真实分屏和 worktree 操作没有接入产品逻辑。

[review.mjs](mockups/review.mjs) 使用 Chrome 调试管道集中核对，结果见 [layout-review.json](layout-review.json)：四张稿均无关键内容越出视口、标题和动作文字无横向溢出；卡片均为白底，执行端色条均为 3px；跨轮确认计数、历史 85% 缩放、窄屏两列、单会话退化和三项预览交互均通过。已通过文件的 SHA-256 一致性记录也保存在该文件。最终截图已查看。

[exports.json](exports.json) 保留全部七张 PNG 的实际尺寸、倍率和文件大小。

## 示例文案说明

主会话问题沿用原始全文。任务未提供 B2 和历史 Claude 的完整提问，设计稿分别用「是否继续应用中控与分屏 UI 的本轮变更？」及「是否采纳本轮架构升级方案审查结论？」表达问题全文的位置和层级。全局用量、缓存和派发预算按说明使用静态示例，不代表实时账单。

03b 是独立状态示例：历史用户确认已处理，保留一项由主会话代答的普通确认，并用两个执行任务展示分叉与汇合；上方用单执行会话覆盖退化样式。02 和 03c 使用完全相同的数据。

本轮无需用户补充决策，无待确认事项。

