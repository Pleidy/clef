# Clef v3.0 实施与验收记录

## 实施范围

按最终定稿方案第 1、3 节实施，保留进入本轮前的未提交改动。未新增 npm 依赖，未执行 git commit 或 git push，未改动仓库外规则文件，未创建手工备份。

- 工作区采用 `state/workspaces/<sha256(root).slice(0,24)>.json` 台账及 0600 权限。写入按 FIFO 串行；主会话、只读轮次与 analysis 轮次不占写锁。Git、监听器启动及 Codex 原生锁等待均在工作区锁外。
- 队列与批次使用预分配 sessionId/turnId；出队采用原子 queued → starting 认领。取消排队、启动失败、异常 PID、正常终态及 6 秒中断兜底都接通出队。批次续接独立保存 resumeSessionId，继承原执行端与目录。
- 支持排队新会话提升为独立 worktree，复用清理逻辑并保留 cleanupBatchWorktree 原签名；修复 macOS `/var` 与 `/private/var` 别名下的 worktree 子目录计算。
- 等待器接受 sessionId:turnId，通过已完成事件区分历史完成和未开始轮次；所有工作区阻塞者等待确认时返回问题，多目标高风险提前唤醒。
- deep/standard 替代新配置及公开工具 schema 中的 plan/build，保留旧配置与入参读取兼容。Guardrails 仅首轮注入，自定义服务商默认空文本，显式空串可保存。analysis 是当前轮次的软约束；review 继承用户权限。
- 额度使用注入时钟判断实际窗口重置，空 resetsAt 按 5h/7d 回退；stale 与 windowReset 相同。Claude/Codex 被动同步，Antigravity 主动同步。
- 监听器侧边栏聚合主会话，最高优先级状态覆盖高风险待确认；单会话/中控/分屏三态路由，真实阶段流水线、2×2 并发排队卡片、4 窗格独立 ETag 并发 GET、手动增替/最大化/关闭。新增提升及清理 worktree 鉴权接口，设置页接通档位、冲突策略和 Guardrails。

## 本轮精确写入文件（26 个）

| 范围 | 文件 |
| --- | --- |
| 文档 | `README.md`、`README.zh-CN.md`、`docs/v3-implementation.md` |
| 存储与调度 | `core/store.mjs`、`core/runner.mjs`、`core/worker-exec.mjs`、`core/wait.mjs` |
| 额度及配置读取 | `core/quota.mjs`、`core/models.mjs`、`core/integrations.mjs` |
| 适配器 | `adapters/antigravity.mjs`、`adapters/claude.mjs` |
| 调用入口 | `cli.mjs`、`mcp/server.mjs` |
| 监听界面及服务 | `monitor/server.mjs`、`monitor/app.js`、`monitor/index.html`、`monitor/styles.css` |
| 回归 | `tests/v3-selftest.mjs`、`tests/desktop-selftest.mjs`、`tests/desktop-ui-selftest.mjs`、`tests/optimization-selftest.mjs`、`tests/desktop-ui-smoke.mjs`、`tests/workspace-selftest.mjs` |
| 假 CLI 夹具 | `tests/fixtures/environment.mjs`、`tests/fixtures/fake-cli.mjs` |

其中新增 `tests/workspace-selftest.mjs`、`tests/fixtures/environment.mjs`、本文档。其余文件部分包含进入本轮前已有的未提交改动，以上清单仅标识本轮实际写入范围。

## 集中回归结果

| 检查 | 结果 |
| --- | --- |
| 统一 `node --check` | 38 个 JavaScript 模块通过 |
| `tests/v3-selftest.mjs` | 通过 |
| `tests/desktop-selftest.mjs` | 通过 |
| `tests/desktop-ui-selftest.mjs` | 通过，包含本轮中控与四窗格 DOM 回归 |
| `tests/optimization-selftest.mjs` | 通过 |
| `tests/workspace-selftest.mjs` | 通过 |
| `git diff --check` | 通过 |
| 手工备份文件检查 | 无 `.bak`、`.orig`、`_backup` 文件 |
| `tests/desktop-ui-smoke.mjs` | 环境阻断，尚未完成浏览器视觉验收 |

统一检查后仅针对失败范围修复复验，已通过套件未无故重复执行；移除了桌面与 v3 套件间原有的嵌套执行。所有模型会话测试使用隔离假 CLI 与临时 CLEF_HOME。本轮还将原桌面测试中本机 CLI 版本探测替换为夹具；最初版本探测不包含模型对话，不消耗模型额度。

新增专项覆盖 EPERM、旧档位迁移、空 Guardrails、FIFO、跨进程竞争出队、预分配 ID、排队的 HTTP 保护、waiting_input 占位早醒、主会话/analysis 豁免、按轮意图切换、取消及台账清理、dead-pid reconcile、精确历史轮次、未开始轮次、多目标高风险、批次 maxParallel 与续接、预检/CLI spawn 失败出队、worktree 子目录与权限/清理、只读 diff 不修改 index、注入额度时钟边界。UI DOM 用例覆盖实际前端代码中的四路并发、请求去重、未变化窗格节点及滚动保留、关闭后响应丢弃、替换、最大化与布局切换。

## 浏览器验收阻断

本机 Chrome 未生成 DevToolsActivePort，启动诊断退出为 SIGABRT（-6）；尝试已有 Puppeteer chrome-headless-shell 时，系统返回 `spawn Unknown system error -88`。未下载或安装依赖，未修改浏览器或系统权限，未把浏览器冒烟标记为通过。

主会话可在允许启动浏览器的环境执行：

```bash
CLEF_UPDATER_DISABLED=1 node tests/desktop-ui-smoke.mjs
# 如使用已有可执行 headless shell：
CLEF_UPDATER_DISABLED=1 CLEF_TEST_CHROME_BIN=/path/to/chrome-headless-shell node tests/desktop-ui-smoke.mjs
```

成功后会在忽略的 `desktop/build/` 中生成中控、分屏及设置截图。本次未生成截图。仓库外三端规则同步按用户要求留给主会话验收阶段。
