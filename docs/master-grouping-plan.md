# 同一主会话的子会话统一管理：根本方案（已确认，实施中）

> 目标：同一个主会话（无论来自 Claude 桌面端、Claude Code CLI、Codex、Antigravity，还是 Clef 自己的主会话）派发出的所有子会话，一律归到同一组，在侧栏和中控版面里统一管理。
> 已经派发出去、没有归组的会话不处理。

---

## 1. 根因

- **分组依据**：侧栏和中控版面都按 `masterSessionId || rootSessionId` 分组（`monitor/app.js:543`、`:607`）。
- **身份完全靠模型传参**：外部主会话的身份只有一个来源，就是模型调用时自己传 `master_session_id`（`mcp/server.mjs:58`）。
  - 一旦没传，子会话就把自己当作根，各成一组。
  - Clef 自己生成的指引还写着「不知道时省略，不为委派另查环境」。这句在 `f2e4e68` 里取代了原来的「请用 get_session 获取」。
- **结论**：本质问题是把「归属关系」交给模型自觉传参。模型漏传、指引互相矛盾、换了客户端，都会导致分组失效。**归属必须由 Clef 自己确定，不能依赖模型。**

---

## 2. 已核实的事实（本机实测，只读）

| 主会话来源 | Clef MCP 进程能拿到的身份信息 |
| --- | --- |
| Claude 桌面端 | 有三个环境变量：<br>`CLAUDE_CODE_HOST_SESSION_ID=local_…`（桌面端会话 ID）<br>`CLAUDE_CODE_SESSION_ID=<uuid>`（与会话记录文件名一致，本会话就是 `913de66c…`）<br>`CLAUDE_PROJECT_DIR` |
| Claude Code CLI | 同一套 `CLAUDE_CODE_*` 环境变量（`ENTRYPOINT` 不同） |
| Codex、Antigravity | 环境里没有会话 ID。每个对话各起一个 Clef MCP 进程：同一个 Codex 进程下观察到多个 Clef MCP 子进程 |
| Clef 自己的主会话 / 子会话 | `CLEF_SESSION_ID`、`AGENT_BRIDGE_MASTER_SESSION`（已有） |

**顺带发现的问题**：Clef 拉起的 Worker 宿主进程继承了主会话的全部 `CLAUDE_CODE_*` 环境变量，其中包括 `CLAUDE_CODE_SESSION_ID` 和 `CLAUDE_CODE_MESSAGING_TOKEN`。这既会让身份识别出错，又把令牌泄露给了子进程，需要一并清理。

---

## 3. 方案

### 3.1 身份由 Clef 统一解析（新模块 `core/master-identity.mjs`）

所有派发入口（`agent_start`、`agent_run`、`agent_batch`、`agent_review`，以及 `agent_reply` 新开会话的情况）都只调用同一个 `resolveMasterIdentity()`。按以下优先级取第一个可用的：

1. **Clef 托管的主会话**：`CLEF_SESSION_ID` 或 `AGENT_BRIDGE_MASTER_SESSION`，沿用现有逻辑。
2. **宿主注入的原生会话 ID**：
   - Claude 桌面端用 `CLAUDE_CODE_HOST_SESSION_ID`，重启桌面端、MCP 重连都不变；
   - Claude Code CLI 用 `CLAUDE_CODE_SESSION_ID`。
   - 识别键为 `claude:<id>`。
3. **连接身份**：宿主不提供会话 ID 时（目前是 Codex 和 Antigravity），Clef MCP 进程启动时生成一个连接 ID。因为每个对话各有一个 MCP 进程，一个对话就对应一组。
4. **模型显式传入的 `master_session_id`**：只作为覆盖，不再是必需项。

另外记录 MCP `initialize` 里的 `clientInfo` 和 `tools/call` 里 `_meta` 的**字段名**（只记字段名，不记取值），用来以后发现 Codex 等客户端的原生会话 ID。一旦发现，就把它们从第 3 级升到第 2 级。

### 3.2 外部主会话也有一条「主会话记录」

- **何时建、记什么**：第一次派发时，在会话索引里登记一条主会话记录：
  - `role: "master"`，`external: true`；
  - `masterCaller`（claude-desktop / claude-cli / codex …）；
  - `nativeSessionId`；
  - `cwd`：依次取 `master_cwd`、`CLAUDE_PROJECT_DIR`、进程 cwd 中第一个可用的；
  - `title`：依次取 `master_title`、首个 `run_title`、「Claude 桌面端 · <项目名>」中第一个可用的，之后可以重命名。
- **子会话怎么挂**：`masterSessionId` 和 `rootSessionId` 都指向这条记录。**前端分组逻辑一行不用改**，侧栏和中控版面自然会把它们归到同一组。
- **怎么显示**：中控版面的主会话主线使用这条记录（颜色按客户端区分）。点击时显示来源客户端、项目、开始时间等信息；它不是 Clef 能操作的会话，所以不提供输入框。

### 3.3 不变量：不存在没有主会话的子会话

- **一处兜底**：`core/runner.mjs` 在登记 `role: "worker"` 的会话时，如果没有主会话身份，就由 3.1 的第 3 级兜底。不会再出现「自己当根」的子会话。
- **嵌套派发**：子会话再派发孙会话时，沿用它自己的主会话（现有逻辑，保留）。
- **续接**：`agent_reply` 续接时保持子会话原来的归属，不会因为换了主会话就被搬走。

### 3.4 Worker 环境清理

Clef 拉起 Worker 宿主和执行端时，去掉以下环境变量：
- `CLAUDE_CODE_SESSION_ID`
- `CLAUDE_CODE_HOST_SESSION_ID`
- `CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS`
- `CLAUDE_CODE_MESSAGING_*`
- 其他「宿主会话专属」变量

这样做有两个目的：Worker 里的 Clef MCP 不会把自己误认成外部主会话（虽然有第 1 级 `CLEF_SESSION_ID` 优先，也要从源头上杜绝）；令牌也不会再传到子进程。

### 3.5 顺带修复

- **批量派发的标题**：中文 label 不再被转成 `task1`、`git` 这类英文代号。会话标题和 `roleLabel` 用原始 label，英文代号只在内部使用（`core/runner.mjs:848`、`:1024`）。
- **指引精简**：Clef MCP 指引删掉「外部会话可传 master_session_id…不知道时省略」这句，因为身份已自动解析，模型不用再操心。
  - 你自己写的 `~/.claude/skills/agent/SKILL.md` 第 2 节（调用 get_session 获取身份）因此可以删掉。那是你的文件，我不会自动改，需要的话再说。

---

## 4. 不做的事

- 不迁移已经派发出去的会话，按你的要求不处理。
- 不按 `run_id` 合并分组。`run_id` 继续表示同一组内的「轮次」，归属由主会话身份决定，避免两套规则打架。

---

## 5. 验证

- **新增 `tests/master-identity-selftest.mjs`**：
  - 模拟 Claude 桌面端环境变量：两个 MCP 进程（模拟重连）派发的子会话应在同一组；
  - 模拟 CLI 环境变量；
  - 模拟 Codex（无环境变量）：同一个连接内的子会话在同一组，不同连接分属不同组；
  - 显式传入的 `master_session_id` 能覆盖自动识别；
  - `agent_start`、`agent_batch`、`agent_review`、`agent_reply` 和嵌套派发，都满足「每个 worker 都有主会话」；
  - Worker 环境里已经没有 `CLAUDE_CODE_SESSION_ID` 和 `MESSAGING_TOKEN`；
  - 中文 label 的批量派发标题正确。
- **UI 测试**：外部主会话的子会话在侧栏归为一组，中控版面能显示主会话主线。
- **实测**：Claude 桌面端重连 MCP 之后，从同一个会话派发两个子会话，确认它们在中控版面的同一组里。

---

## 6. 实施时机与影响

- **何时开始**：会改动 `mcp/server.mjs`、`core/runner.mjs`、`core/store.mjs`、`monitor/app.js`（只改外部主会话卡片）以及 Worker 环境构建。正在构建的 5 个子会话也在改 `app.js` 和 `server.mjs`，所以等它们完成、我审核通过后再开始。
- **何时生效**：Clef MCP 是在客户端连接时启动的，客户端重新连接 Clef 后新逻辑才生效。正在运行的会话不受影响。

## 7. 已确认（2026-12-11）

1. 同意整体方案。
2. Claude 桌面端用 `CLAUDE_CODE_HOST_SESSION_ID` 作为分组依据，CLI 用 `CLAUDE_CODE_SESSION_ID`。
3. Codex 和 Antigravity 暂时按「一个连接一组」处理。
4. 实施方式：由 Codex 子会话在独立工作树里实现，5 个构建会话完成并审核后，再合并回主目录。
