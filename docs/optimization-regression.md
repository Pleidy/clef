**P0 + P1 + 选定 P2 实现与回归记录（2026-12-07）**

按已审核的最终优化方案实现。继续使用 Node.js ESM、原生前端 JS/CSS，package.json 没有新增依赖。工作区改动未提交、未推送。所有测试写入隔离的临时目录，监听测试使用随机端口。

| 项目 | 实现与文件 |
| --- | --- |
| 中断与进程树 | `core/process-tree.mjs` 提供 worker PID 身份校验、一次进程树快照、BFS 后代收集、安全 PGID 筛选及 2.5 秒后的最多三次定点清理。`core/runner.mjs` 仅向经校验的 worker PID 发 SIGTERM，写 interrupting，并保留 6 秒非阻塞兜底。`core/worker-exec.mjs` 向 agy 发 SIGINT、向其他 CLI 发 SIGTERM，清理后从 close 路径写终态。 |
| 轮次竞态 | `core/store.mjs` 的 live/meta 写入支持 turnId 守卫；starting/running 的迟到写入保留 interrupting。runner、worker、wait 与监听服务都将 interrupting 视为活跃状态。目录锁异常不会重复执行回调，也不会无锁继续写入。 |
| agy 能力与环境 | `adapters/antigravity.mjs` 按二进制路径和版本缓存 help 能力，兼容 help 输出到 stderr，按能力启用 disable-slash-commands。`core/launch-context.mjs`、`core/cli-auth.mjs`、`core/models.mjs`、`core/integrations.mjs` 注入禁自更新环境变量。Claude 不接收该斜杠禁用标志。agy 的 interrupted 结果保留 conversation ID，并正常收口。 |
| 统一额度 | 新增 `core/quota.mjs`。完整解析 agy 两家族四列 TSV，统一为已用百分比，epoch 重置时间转 null；复用 `core/codex-lock.mjs` 的 home 列表，增量读取近期 rollout 与归档，按 window_minutes 区分窗口；Claude 从 rate_limit_event 及近期 Clef 日志被动回填。三个适配器/授权探测将观察结果落盘共享，5 分钟缓存并标记过期。通过 `/api/cli-auth`、`/api/quota` 与设置页进度条展示。不读取 Claude 凭据文件或钥匙串。 |
| 失败原因 | 新增纯函数模块 `core/stop-cause.mjs`：额度耗尽、登录失效、外部写入占用、上下文满、网络、拒绝请求六类，解析相对时长、ISO 日期、英文日期/时钟及 Claude 时区重置提示。worker 将 stopCause 写入事件/live/meta；登录失效通过共享失效标记通知其他授权缓存实例。`core/wait.mjs` 同时返回 cause 字段与文本，前端提供中文建议。 |
| Worktree | 创建超时放宽至 600000 ms，启用 checkout.workers=8 并关闭 hooks/fsmonitor。wait 和监听服务的内部 git 读取关闭 hooks/fsmonitor，移除原有 intent-to-add 索引写入。新增清理 API、批次按钮、变更摘要与二次确认；干净任务正常 remove 和 branch -d；新提交分支保留，detached HEAD 的新提交先创建恢复分支。运行中任务拒绝清理，不使用 branch -D。 |
| stdin | Claude 文本 prompt 经 stdin 写入并立即结束，假 CLI 端到端验证 argv 不含完整 prompt。agy 已实现专用 event=user NDJSON 输入构造及旧版 -p 回退；默认选择见下方实机记录。 |
| 排队交互 | 队列写入 `state/queue`，目录锁保护，最多 20 条，发送认领先持久化、启动成功再移除。新增入队、撤回、详情与 ETag 支持。completed/waiting_input 自动合并文本续接；immediate 入队后中断，清理完成再发；失败和手动中断保留队列。仅独立会话与平台 Master 可运行中排队，外部主会话控制的 worker 在 API/UI 均被拒绝。前端支持 ⌘↩。 |
| 会话内搜索 | `monitor/index.html`、`app.js`、`styles.css` 增加 ⌘F 工具条、大小写不敏感高亮、Enter/Shift-Enter 跳转及 Esc 清理，展开匹配的轮次、步骤组、提示词与命令输出后定位。 |
| 轮转与控制序列 | 日志和事件按 10 MiB 轮转，保留一份 .old。清除 OSC 52、OSC 7701 与其他 OSC 控制序列，保留普通文本及 SGR。detached worker 按路径追加日志，轮转后继续写新文件。 |
| 静默徽标 | 前端仅根据活跃会话 updatedAtMs 计算并显示“已静默 N 分钟”，不额外请求模型或发送进程信号。 |

**新增和扩展的测试**

`tests/optimization-selftest.mjs` 使用假的 agy/Codex/Claude 可执行入口和录制的 NDJSON，实际拉起 detached 孙进程，覆盖中断清理、信号选择、interrupting 串行限制、旧 turnId 写入拒绝、PID 身份拒绝、6 秒兜底、额度格式/offset/TTL、失败原因与跨进程缓存失效、队列持久化/并发/上限/撤回/自动续接/保留策略、Claude stdin、Worktree 清理及 detached HEAD 保留、git 安全配置、日志轮转与 OSC。该测试已接入 `tests/v3-selftest.mjs`，原桌面测试也会运行 V3 回归。

`tests/desktop-ui-selftest.mjs` 扩展真实前端 DOM 夹具，覆盖运行中排队、⌘↩、撤回、外部主会话限制、平台 Master、interrupting、静默、失败建议、额度条、Worktree 二次确认、⌘F、折叠展开、高亮、跳转及 Esc。`tests/desktop-selftest.mjs` 将可写 Clef 状态提前隔离到临时目录，保留真实原生目录的只读校验。

新增夹具为 `tests/fixtures/agy-usage.tsv`、`quota-events.jsonl`、`cli-events.json`、`fake-cli.mjs`、`fake-ps.mjs`。当前执行沙箱禁止调用系统 ps，因此端到端测试使用登记实际子进程 PID 的 ps 夹具；真实进程的创建、信号发送与孙进程消失均实际执行。生产代码仍默认使用系统 ps，夹具通过显式环境配置注入。

**agy 1.5.25 实机冒烟**

使用临时工作目录，模型 `gemini-4-carbon-low`、effort low，参数包含 `--print= --input-format stream-json --output-format stream-json --disable-slash-commands`，写入一条消息后立即关闭 stdin。

- Claude 风格的 type=user 输入被拒绝，错误为缺少 event 字段，模型 usage 为 0。
- 修正为 `{"event":"user","message":{"role":"user","content":[{"type":"text","text":"reply OK"}]}}` 后，新建返回 exit 0、SUCCESS、`OK`、num_turns 1；input_tokens 2096、output_tokens 5、thinking_tokens 0、cache_read_tokens 10683。
- 对返回 ID 执行 `--conversation` 续接，返回 conversation not found，usage 为 0。当前沙箱不允许 CLI 写入原生会话存储，无法验证持久化续接。
- 再以隔离的临时 HOME 运行，CLI 返回 authentication required / authentication failed or timed out，usage 为 0。

因此 agy 默认保留 `-p` 传 prompt；斜杠禁用和禁自更新已启用。未把受限环境的续接失败判定为 CLI 本身的兼容性缺陷。手动冒烟脚本为 `tests/agy-stdin-smoke.mjs`，不会被离线回归自动调用或消耗模型额度。

**验收命令**

```sh
CLEF_UPDATER_DISABLED=1 node tests/desktop-selftest.mjs
CLEF_UPDATER_DISABLED=1 node tests/desktop-ui-selftest.mjs
CLEF_UPDATER_DISABLED=1 node tests/v3-selftest.mjs
```

| 最终校验 | 结果与证据 |
| --- | --- |
| 全目录 node --check | core/adapters/monitor/tests 下 34 个 JS/MJS 文件全部通过，退出码 0 |
| desktop-selftest | 退出码 0；包含原桌面校验、V3 和新增优化回归；日志 `/tmp/clef-desktop-regression.log` |
| desktop-ui-selftest | 退出码 0；含两组新增 optimization UI PASS；日志 `/tmp/clef-ui-regression.log` |
| v3-selftest | 退出码 0；含全部原有 V3 与新增 optimization PASS；日志 `/tmp/clef-v3-regression.log` |
| 约束检查 | package.json 的 dependencies/devDependencies 均为 0；34 个模块未发现个人绝对路径；git diff --check 通过 |

完整文件清单：

- 内核：`core/runner.mjs`、`worker-exec.mjs`、`store.mjs`、`wait.mjs`、`cli-auth.mjs`、`codex-lock.mjs`、`integrations.mjs`、`launch-context.mjs`、`models.mjs`；新增 `process-tree.mjs`、`quota.mjs`、`stop-cause.mjs`。
- 适配器：`adapters/antigravity.mjs`、`claude.mjs`、`codex.mjs`。
- 界面与 API：`monitor/server.mjs`、`app.js`、`index.html`、`styles.css`。
- 测试：`tests/desktop-selftest.mjs`、`desktop-ui-selftest.mjs`、`v3-selftest.mjs`；新增 `optimization-selftest.mjs`、`agy-stdin-smoke.mjs` 与上述五个 fixtures 文件。
- 验收记录：`docs/optimization-regression.md`。
