#!/usr/bin/env node
/**
 * Unified Multi-CLI MCP Server (`clef`).
 * Dispatch identities come from the executing session, never tool arguments.
 *  - All spawned workers run detached via `core/worker-exec.mjs` so tasks survive
 *    MCP restarts or host disconnects.
 */

import { createInterface } from "node:readline";
import {
  interruptSession,
  listSessions,
  startBatch,
  startWorkerSession,
  checkDispatchActor,
  checkDispatchTarget,
  setDispatchWaiting,
  mergeSessionWorktree,
  cleanupSessionWorktree,
  resolveWaitingSession,
} from "../core/runner.mjs";
import { getDescriptor, PROVIDER_IDS } from "../adapters/index.mjs";
import { readSettings, getSessionMeta, findSessionByNativeId, upsertSessionMeta, batchPath, readJsonSafe } from "../core/store.mjs";
import { viewSession } from "../core/view.mjs";
import { waitForTargets } from "../core/wait.mjs";
import { updater, readCurrentVersion } from "../core/updater.mjs";
import { loginShellEnv } from "../core/shell.mjs";

void loginShellEnv().catch(() => {});
const CALLER = process.env.AGENT_BRIDGE_CALLER || "cli";
const PINNED_MASTER_SESSION =
  process.env.AGENT_BRIDGE_ROLE === "master" ? String(process.env.AGENT_BRIDGE_MASTER_SESSION || "").trim() : "";
const ACTOR_ID = process.env.CLEF_SESSION_ID || "";
const ACTOR_META = ACTOR_ID ? getSessionMeta(ACTOR_ID) : null;
const ACTOR = ACTOR_ID ? { sessionId: ACTOR_ID, rootSessionId: process.env.CLEF_ROOT_ID || ACTOR_META?.rootSessionId,
  turnId: process.env.CLEF_TURN_ID || ACTOR_META?.activeTurnId } : null;
const READ_ONLY = Boolean(ACTOR_META?.readOnly || ACTOR_META?.permissionMode === "read-only");
let externalMasterSessionId = "";
const resolveMasterSessionId = (raw) => ACTOR_META?.masterSessionId || ACTOR?.sessionId || PINNED_MASTER_SESSION || raw || "";

function checkPinnedOwnership(targetSessionId) {
  return ACTOR && targetSessionId ? checkDispatchTarget(ACTOR, targetSessionId) : null;
}

const ONE_SESSION_HELP =
  "默认原则：每个需求只开 1 个子会话，不要擅自拆成多个并行子会话。若任务明显可拆分为独立部分，先向用户提议拆分方案（子任务清单、冲突时自动使用独立 git worktree、独立额度消耗），征得同意后再调 agent_batch。";

const WAIT_STRATEGY = process.env.AGENT_BRIDGE_ROLE ? "blocking" : getDescriptor(CALLER)?.callerWaitStrategy || "background-generic";
const WAIT_HELP =
  WAIT_STRATEGY === "blocking"
    ? "0-token 等待（阻塞等待）：先用右侧内置浏览器打开返回的 monitorUrl 并展示直链，再调用单个 MCP 工具 agent_wait(session_id) 静默阻塞等待（已配 12 小时超时，等待期间 0 token）；严禁短间隔循环 exec_command/write_stdin 或 agent_view 轮询。"
    : WAIT_STRATEGY === "background-bash"
      ? "0-token 等待（后台 Bash）：用 Bash 工具加 run_in_background: true 与 timeout: 7200000 执行返回的 wait.mjs 命令（附带 --timeout 7000），然后结束当前轮次；完成或到达 7000s 分段窗口时系统自动唤醒（若仍在运行再重挂一次），严禁循环调 agent_view 轮询。"
      : "0-token 等待：后台运行返回的 wait.mjs 命令并结束当前轮次；任务完成时系统自动唤醒，等待期间 0 token。不要循环调 agent_view 轮询（每次都会耗 token），除非用户明确要求在对话中展示步骤。";

const MASTER_IDENTITY_HELP =
  "请显式传入当前主会话信息：master_session_id、master_title、master_cwd（Claude 桌面端通过 mcp__ccd_session_mgmt__get_session {session_id:\"self\"} 获取；取不到则可省略，自动兜底）。";

const RUN_HELP = "同一用户需求的派发与续接始终传同一个 run_id，新需求传新 ID；同一子会话可跨需求复用，每次 turn 独立归轮。";

const CONFIRM_HELP =
  "两级询问处理：若返回 status=waiting_input，用 agent_reply 续接；若已自行处理请调用 agent_resolve_waiting 结案。riskLevel=normal 时由主会话直接代答，最终汇报时逐条列出「已代答确认：…」；riskLevel=high（或未知风险/被拒绝操作）时必须先向用户确认。用户已在 Clef 中选择时以用户选择为准，不重复续接该问题。";

const CALLER_SUB_HELP =
  WAIT_STRATEGY === "background-bash"
    ? `注意：当前主会话已是 ${getDescriptor(CALLER)?.label || CALLER}，默认只调 ${PROVIDER_IDS.filter((id) => id !== CALLER).join(" 或 ")}，不要调 provider=${CALLER}（除非用户明确点名）。`
    : "";

const PROVIDER_ENUM = PROVIDER_IDS;
const enabledProviderIds = () => PROVIDER_IDS.filter((id) => readSettings().providers[id].enabled);
const PROVIDER_NAMES = enabledProviderIds().join(" / ");
const FORK_NAMES = enabledProviderIds().filter((id) => getDescriptor(id).capabilities.fork).map((id) => getDescriptor(id).label).join(" / ");
const CODEX_SANDBOXES = ["read-only", "workspace-write", "danger-full-access"];

const masterProps = {
  master_session_id: { type: "string", description: "当前主会话 ID，用于监听页「当前会话」归组与标题连续编号。" },
  master_title: { type: "string", description: "当前主会话标题，用于构造 {prefix}<MMDD>｜项目｜标题（n）。" },
  master_cwd: { type: "string", description: "当前主会话工作目录（用于推导项目名）。" },
  project: { type: "string", description: "可选项目名覆盖，通常省略。" },
  title: { type: "string", description: "可选自定义标题，通常省略由系统按规范自动生成。" },
};

const execProps = {
  model_tier: { type: "string", enum: ["deep", "standard"], description: "模型与思考强度预设档位；省略时新建用 standard，续接继承原档位，不改变权限。" },
  isolation: { type: "string", enum: ["auto", "worktree", "shared"], description: "工作区隔离策略。" },
  conflict_policy: { type: "string", enum: ["auto", "queue", "worktree", "shared"], description: "同工作区写入冲突策略，默认遵循设置。" },
  task_intent: { type: "string", enum: ["write", "analysis"], description: "本轮意图；analysis 不参与工作区写锁，提示避免修改业务代码。" },
  label: { type: "string", description: "子任务显示标签。" },
  run_id: { type: "string", description: "需求级轮次 ID。同一用户需求的派发、审核、修改、构建、修复、验收和 agent_reply 始终传同一个 run_id，新需求传新 ID；补充说明不拆轮。未传时沿用现有会话/派发方兜底。" },
  run_title: { type: "string", description: "协作波次标题。" },
  workflow_stage: { type: "string", enum: ["design", "review", "execute", "verify"], description: "协作流水线阶段。" },
  permission_mode: { type: "string", enum: ["read-only", "accept-edits", "auto", "turbo"], description: "可选权限模式。默认请省略以严格遵循用户在 Clef 设置页为该服务商配置的权限（如 auto / turbo）；仅在用户明确指定时才传。" },
  custom_provider_id: { type: "string", description: "已在桌面设置保存的自定义服务商 ID；空字符串使用本机态。" },
  cwd: { type: "string", description: "子会话工作目录绝对路径（默认当前目录）。" },
  read_only: { type: "boolean", description: "可选只读覆盖。默认请省略（自动沿用用户在 Clef 设置页配置的默认权限）；切勿仅因任务是分析/调研就擅自传 true 覆盖用户配置，仅在用户明确要求只读禁写时传 true。" },
  sandbox: {
    type: "string",
    enum: CODEX_SANDBOXES,
    description: "仅 Codex 生效的沙箱级别：默认 workspace-write（可写工作区且联网开启），只读用 read-only，按需升级 danger-full-access。",
  },
  model: { type: "string", description: "可选模型名（省略使用构建/方案默认；空字符串跟随 CLI 默认）。" },
  effort: { type: "string", description: "可选推理强度（省略使用构建/方案默认；空字符串跟随 CLI 默认）。" },
  allow_mcp: {
    type: "array",
    items: { type: "string" },
    description: "可选：仅 Codex 生效，按名称显式放行特定 config.toml MCP（默认全部禁载，严禁放行 clef）。",
  },
};

const TOOLS = [
  {
    name: "agent_start",
    description:
      `在后台（脱离 MCP 独立运行）启动新子会话或续接已有子会话，立即返回 sessionId、监听页链接与 0-token wait.mjs 命令。${WAIT_HELP} ${ONE_SESSION_HELP} ${MASTER_IDENTITY_HELP} ${RUN_HELP} ${CONFIRM_HELP} ${CALLER_SUB_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: PROVIDER_ENUM, description: `执行端 CLI：${PROVIDER_NAMES}（续接已有 session_id 时可省略）。` },
        prompt: { type: "string", description: "发给子会话的完整自包含指令。" },
        session_id: { type: "string", description: "可选：续接该已有会话（不传则新建）。" },
        fork: { type: "boolean", description: `${FORK_NAMES} 支持：为 true 时从 session_id 分叉出新会话（常用于原会话被锁定且不想释放时）。` },
        wait_lock_sec: { type: "number", description: "仅 Codex 续接生效：遇到写锁时等待对方释放的秒数（如 600）；默认 0 立即返回占用方信息。" },
        ...execProps,
        ...masterProps,
      },
      required: ["prompt"],
    },
  },
  {
    name: "agent_run",
    description:
      `同步启动或续接子会话并等待本轮结束直接返回结果（适合短任务，或无后台唤醒能力的主会话如 Codex）。${ONE_SESSION_HELP} ${MASTER_IDENTITY_HELP} ${RUN_HELP} ${CONFIRM_HELP} ${CALLER_SUB_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: PROVIDER_ENUM, description: `执行端 CLI：${PROVIDER_NAMES}。` },
        prompt: { type: "string", description: "发给子会话的完整自包含指令。" },
        session_id: { type: "string", description: "可选：续接该已有会话。" },
        fork: { type: "boolean", description: `${FORK_NAMES} 支持：从 session_id 分叉。` },
        wait_lock_sec: { type: "number", description: "仅 Codex 续接生效：等待锁释放秒数。" },
        timeout_sec: { type: "number", description: "同步等待超时秒数（默认 1800）。" },
        ...execProps,
        ...masterProps,
      },
      required: ["prompt"],
    },
  },
  {
    name: "agent_reply",
    description:
      `向已有子会话发送追问或代答确认，自动路由到原 provider。background=true（默认）立即返回 0-token wait.mjs 命令；background=false 同步等待结果。${RUN_HELP} ${CONFIRM_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "要续接的 session_id。" },
        prompt: { type: "string", description: "追问内容或对 waiting_input 的明确选择/指令。" },
        background: { type: "boolean", description: "true（默认）后台运行并返回 wait.mjs；false 同步等待。" },
        fork: { type: "boolean", description: `${FORK_NAMES} 支持：分叉出新会话。` },
        wait_lock_sec: { type: "number", description: "仅 Codex 生效：等待写锁释放秒数。" },
        timeout_sec: { type: "number", description: "background=false 时的超时秒数（默认 1800）。" },
        ...execProps,
      },
      required: ["session_id", "prompt"],
    },
  },
  {
    name: "agent_resolve_waiting",
    description: "主会话已自行处理待确认问题或决定不续接时结案，记录决定并解除 waiting_input（reason=master）。只能结案自己主会话下的子会话；用户已在 Clef 中选择并续接时返回提示，以用户选择为准。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "要结案的子会话 ID。" },
        decision: { type: "string", description: "主会话作出的决定。" },
        note: { type: "string", description: "已自行处理的说明或不再续接的原因。" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "agent_review",
    description:
      `审查快捷入口，使用 deep 档位与 analysis 意图，默认继承用户权限；仅显式 permission_mode=read-only 时限制只读。${MASTER_IDENTITY_HELP} ${CALLER_SUB_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: PROVIDER_ENUM, description: `执行端 CLI：${PROVIDER_NAMES}。` },
        prompt: { type: "string", description: "待审查的方案、问题或审查范围说明。" },
        session_id: { type: "string", description: "可选：在已有会话中继续审查。" },
        background: { type: "boolean", description: "true 后台返回 wait.mjs；false（默认）同步等待审查意见。" },
        ...execProps,
        ...masterProps,
      },
      required: ["prompt"],
    },
  },
  {
    name: "agent_batch",
    description:
      `并行执行多个独立任务（必须先征得用户同意拆分！${ONE_SESSION_HELP}）。可写任务默认直接在原目录修改；仅当启动时同一检出已有其他会话在写入（冲突）才自动分配独立 git worktree 与 clef/ 分支，超出 max_parallel 自动排队，返回一条 wait.mjs --batch 命令统一 0-token 等待。合并各分支回主分支前必须先问用户。${WAIT_HELP} ${MASTER_IDENTITY_HELP} ${RUN_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          minItems: 2,
          items: {
            type: "object",
            properties: {
              ...execProps,
              session_id: { type: "string", description: "续接已有会话，继承执行端与目录，不新建 worktree。" },
              prompt: { type: "string", description: "该子任务的完整自包含指令。" },
              label: { type: "string", description: "简短 ASCII 标签（用于分支名和汇总），如 api、web-ui。" },
              provider: { type: "string", enum: PROVIDER_ENUM, description: "该子任务的执行端（默认继承批次 provider）。" },
              cwd: { type: "string", description: "子任务工作目录。" },
              read_only: { type: "boolean", description: "是否只读。" },
              permission_mode: execProps.permission_mode,
              custom_provider_id: execProps.custom_provider_id,
              sandbox: { type: "string", enum: CODEX_SANDBOXES },
              model: { type: "string" },
              effort: { type: "string" },
              isolation: {
                type: "string",
                enum: ["auto", "worktree", "shared"],
                description: "auto（默认）：直接修改原目录，启动时与其他写入会话冲突才自动独立 worktree；worktree：强制独立；shared：共享 cwd 不检测冲突。",
              },
            },
            required: ["prompt"],
          },
        },
        provider: { type: "string", enum: PROVIDER_ENUM, description: "批次默认 provider（默认跟随设置）。" },
        max_parallel: { type: "number", description: "最大并发数（默认 3，上限 6），超出排队。" },
        ...execProps,
        ...masterProps,
      },
      required: ["tasks"],
    },
  },
  {
    name: "agent_wait",
    description:
      "0-token 静默阻塞等待指定子会话或批次完成（或批次触发高风险 waiting_input 提前唤醒）。适合 Codex 主会话在 agent_start 打开右侧监听页后单次调用，最长支持 12-24 小时无轮询零消耗等待；禁止循环调用 agent_view。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "单个待等待的 session_id。" },
        session_ids: { type: "array", items: { type: "string" }, description: "可选：多个待等待的 session_id 列表。" },
        batch_id: { type: "string", description: "可选：等待整个批次完成（遇到高风险待确认会提前返回）。" },
        timeout_sec: { type: "number", description: "最长阻塞秒数（默认 43200=12小时，上限 86400=24小时）。" },
        since_ms: { type: "number", description: "可选：用于续接场景过滤旧 turn 时间戳。" },
      },
    },
  },
  {
    name: "agent_view",
    description:
      "在当前对话里增量查看任意子会话的执行步骤（支持 cursor 与 wait_seconds 长轮询）。每次调用都消耗主会话 token，仅在用户明确要求「在对话里看步骤」时使用；常规等待请用 wait.mjs 或打开监听页。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "会话 ID（bridge sessionId 或原生 Codex session_id）。" },
        cursor: { type: "number", description: "上次返回的 cursor（默认 0 从头读取）。" },
        wait_seconds: { type: "number", description: "最多等待多少秒有新步骤（默认 0，上限 110）。" },
        full: { type: "boolean", description: "是否不截断输出（默认 false）。" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "agent_list_sessions",
    description: "列出 Clef 管理的子会话摘要与实时状态。",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: PROVIDER_ENUM },
        master_caller: { type: "string" },
        master_session_id: { type: "string" },
        status: { type: "string" },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "agent_name_session",
    description: "重命名一个已有的 Clef 会话标题。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string" },
        title: { type: "string" },
      },
      required: ["session_id", "title"],
    },
  },
  {
    name: "agent_interrupt",
    description: "立即终止正在后台运行的子会话进程组（SIGTERM）。",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "要中断的 session_id。" },
      },
      required: ["session_id"],
    },
  },
  {
    name: "agent_merge_worktree",
    description: "合并工作树回创建时的 baseBranch。默认仅返回提交数和 diff 摘要；向用户展示并确认后传 confirm=true。自动提交工作树改动，主检出分支错误或涉及文件有未提交改动时拒绝；冲突时 abort 并报告文件；成功后删除工作树和分支。",
    inputSchema: { type: "object", properties: { session_id: { type: "string" }, confirm: { type: "boolean", description: "用户确认本次合并后传 true。" } }, required: ["session_id"] },
  },
  {
    name: "agent_discard_worktree",
    description: "放弃会话工作树。默认仅返回将丢失的改动与提交；向用户说明并二次确认后传 confirm=true，删除工作树和分支，未合并提交与未提交改动将丢失。",
    inputSchema: { type: "object", properties: { session_id: { type: "string" }, confirm: { type: "boolean", description: "用户明确确认丢失列出的改动与提交后传 true。" } }, required: ["session_id"] },
  },
  {
    name: "agent_check_update",
    description: "检查 Clef 当前版本与远端 GitHub Releases 更新状态；默认只读检查，仅当明确传入 apply=true（且用户确认）时才触发安装更新并重启。",
    inputSchema: {
      type: "object",
      properties: {
        force: { type: "boolean", description: "是否绕过缓存实时查询 GitHub Releases（默认 true）。" },
        apply: { type: "boolean", description: "是否立即安装新版本并重启（默认 false，仅做只读检查）。" },
      },
    },
  },
];

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
function visibleTools() {
  const ids = enabledProviderIds();
  const copy = (value) => value === PROVIDER_ENUM ? ids : Array.isArray(value) ? value.map(copy) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)])) : value;
  return copy(TOOLS);
}
const textResult = (id, text, isError = false) =>
  send({ jsonrpc: "2.0", id, result: { isError, content: [{ type: "text", text }] } });

function formatSyncResult(r) {
  if (r.noOp) return `${r.notice}\n${r.message}`;
  const lines = [
    ...(r.notice ? [`⚠ ${r.notice}`] : []),
    `session_id: ${r.sessionId}${r.nativeSessionId ? ` (native: ${r.nativeSessionId})` : ""}`,
    `provider: ${r.provider} | title: ${r.title} | status: ${r.status}${r.durationMs ? ` | duration: ${Math.round(r.durationMs / 1000)}s` : ""}`,
    `[桌面端打开](clef://session/${r.sessionId}) · [浏览器查看](${r.monitorUrl})`,
    ...(r.workspaceWarning ? [r.workspaceWarning] : []),
    ...(r.workspaceNotice ? [r.workspaceNotice] : []),
    ...(r.authNotice ? [r.authNotice] : []),
  ];
  if (r.deniedActions?.length) {
    lines.push(`⚠ 被权限模式拒绝的操作: ${JSON.stringify(r.deniedActions)}`);
  }
  if (r.status === "waiting_input" && r.questionInfo) {
    lines.push(
      `❓ waiting_input | riskLevel=${r.questionInfo.riskLevel} | recommendedAction=${r.questionInfo.recommendedAction}`
    );
    if (r.questionInfo.impact) lines.push(`影响: ${r.questionInfo.impact}`);
    if (r.questionInfo.question) lines.push(`询问: ${r.questionInfo.question}`);
    if (r.questionInfo.options?.length) lines.push(`选项: ${r.questionInfo.options.join(" / ")}`);
    lines.push(CONFIRM_HELP);
  }
  if (r.error) lines.push(`错误: ${r.error}`);
  if (r.finalMessage) lines.push(`\n${r.finalMessage}`);
  return lines.join("\n");
}

function formatBgResult(r) {
  if (r.noOp) return `${r.notice}\n${r.message}`;
  const backgroundCmd = `${r.waitCommand} --timeout 7000`;
  const waitHint =
    WAIT_STRATEGY === "blocking"
      ? [
          `0-token 等待（先在右侧浏览器打开上方监听链接，再调用单次 MCP 工具，严禁循环轮询）：`,
          `agent_wait({ session_id: "${r.sessionId}:${r.turnId}" })`,
        ]
      : WAIT_STRATEGY === "background-bash"
        ? [
            `0-token 等待命令（用 Bash 工具 run_in_background: true 与 timeout: 7200000 运行，然后结束当前轮次）：`,
            backgroundCmd,
          ]
        : [
            `0-token 等待命令（后台运行后结束当前轮次，等待期间 0 token）：`,
            r.waitCommand,
          ];
  return [
    ...(r.notice ? [`⚠ ${r.notice}`] : []),
    r.queued ? `子会话已排队，等待工作区释放（阻塞者：${(r.blockedBy || []).join(", ") || "前序任务"}）。` : `已后台启动子会话（脱离 MCP 运行，重启不中断）。`,
    ...(r.isolation?.worktree ? [`worktree: ${r.isolation.worktree} · branch: ${r.isolation.branch} · baseBranch: ${r.isolation.baseBranch || "未记录"}`] : []),
    ...(r.workspaceWarning ? [r.workspaceWarning] : []),
    ...(r.workspaceNotice ? [r.workspaceNotice] : []),
    ...(r.authNotice ? [r.authNotice] : []),
    `session_id: ${r.sessionId}`,
    `turn_id: ${r.turnId}`,
    `provider: ${r.provider}`,
    `title: ${r.title}`,
    `cwd: ${r.cwd}`,
    `[桌面端打开](clef://session/${r.sessionId}) · [浏览器查看](${r.monitorUrl})`,
    ...waitHint,
  ].join("\n");
}

function executionOptions(a) {
  return { modelTier: a.model_tier ?? a.task_mode, isolation: a.isolation, conflictPolicy: a.conflict_policy,
    taskIntent: a.task_intent, roleLabel: a.label, runId: a.run_id, runTitle: a.run_title, workflowStage: a.workflow_stage,
    dispatchFrom: ACTOR, masterReply: true };
}

async function callTool(id, name, a = {}, meta = {}) {
  if (["agent_start", "agent_run", "agent_reply", "agent_review", "agent_batch"].includes(name)) {
    const identity = ACTOR ? checkDispatchActor(ACTOR) : null;
    if (identity && !identity.ok) return textResult(id, identity.error, true);
    if (!ACTOR && !PINNED_MASTER_SESSION && !externalMasterSessionId && a.master_session_id) externalMasterSessionId = a.master_session_id;
  }

  switch (name) {
    case "agent_resolve_waiting": {
      if (!a.session_id) return textResult(id, "缺少 session_id。", true);
      const r = await resolveWaitingSession(a.session_id, { reason: "master", masterSessionId: ACTOR?.sessionId || PINNED_MASTER_SESSION || externalMasterSessionId,
        decision: a.decision || "", note: a.note || "" });
      return textResult(id, r.noOp ? `${r.notice}\n${r.message}` : [r.notice, r.ok ? `已结案 ${r.sessionId}（reason=master）${a.decision ? `\n决定：${a.decision}` : ""}${a.note ? `\n说明：${a.note}` : ""}` : r.error].filter(Boolean).join("\n"), !r.ok);
    }
    case "agent_merge_worktree":
    case "agent_discard_worktree": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const result = name === "agent_merge_worktree" ? mergeSessionWorktree({ sessionId: a.session_id, confirm: a.confirm === true }) : cleanupSessionWorktree({ sessionId: a.session_id, force: a.confirm === true });
      const summary = result.summary;
      return textResult(id, result.ok ? result.needsConfirm
        ? `请先征得用户确认：${name === "agent_merge_worktree" ? `合并回 ${summary.baseBranch}` : "放弃工作树，以下改动和未合并提交将丢失"}。\n${JSON.stringify(summary, null, 2)}`
        : result.merged ? "已合并并删除工作树及分支" : "已放弃并删除工作树及分支"
        : result.error, !result.ok);
    }
    case "agent_start": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const r = await startWorkerSession({
        supersedeWaiting: true,
        provider: a.provider,
        sessionId: a.session_id || "",
        prompt: a.prompt,
        ...executionOptions(a),
        cwd: a.cwd || "",
        title: a.title || "",
        project: a.project || "",
        readOnly: typeof a.read_only === "boolean" ? a.read_only : undefined,
        sandbox: a.sandbox || "",
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        allowMcp: a.allow_mcp || [],
        role: "worker",
        fork: Boolean(a.fork),
        waitLockSec: Number(a.wait_lock_sec) || 0,
        masterCaller: CALLER,
        masterSessionId: resolveMasterSessionId(a.master_session_id),
        masterTitle: a.master_title || "",
        masterCwd: a.master_cwd || "",
        waitForCompletion: false,
      });
      return textResult(id, r.exhausted ? r.message : r.ok ? formatBgResult(r) : r.error, !r.ok);
    }

    case "agent_run": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const r = await startWorkerSession({
        supersedeWaiting: true,
        provider: a.provider,
        sessionId: a.session_id || "",
        prompt: a.prompt,
        ...executionOptions(a),
        cwd: a.cwd || "",
        title: a.title || "",
        project: a.project || "",
        readOnly: typeof a.read_only === "boolean" ? a.read_only : undefined,
        sandbox: a.sandbox || "",
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        allowMcp: a.allow_mcp || [],
        role: "worker",
        fork: Boolean(a.fork),
        waitLockSec: Number(a.wait_lock_sec) || 0,
        masterCaller: CALLER,
        masterSessionId: resolveMasterSessionId(a.master_session_id),
        masterTitle: a.master_title || "",
        masterCwd: a.master_cwd || "",
        waitForCompletion: true,
        syncTimeoutSec: Number(a.timeout_sec) || 1800,
      });
      return textResult(id, r.exhausted ? r.message : r.sessionId ? formatSyncResult(r) : r.error, !r.ok);
    }

    case "agent_reply": {
      if (!a.session_id || !a.prompt) return textResult(id, "缺少 session_id 或 prompt。", true);
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const bg = a.background !== false;
      const r = await startWorkerSession({
        sessionId: a.session_id,
        prompt: a.prompt,
        ...executionOptions(a),
        cwd: a.cwd || "",
        readOnly: typeof a.read_only === "boolean" ? a.read_only : undefined,
        sandbox: a.sandbox || "",
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        allowMcp: a.allow_mcp || [],
        role: "worker",
        fork: Boolean(a.fork),
        waitLockSec: Number(a.wait_lock_sec) || 0,
        masterCaller: CALLER,
        masterSessionId: resolveMasterSessionId(a.master_session_id),
        waitForCompletion: !bg,
        syncTimeoutSec: Number(a.timeout_sec) || 1800,
      });
      if (r.noOp) return textResult(id, `${r.notice}\n${r.message}`);
      if (r.exhausted) return textResult(id, r.message);
      if (!r.ok && !r.sessionId) return textResult(id, r.error, true);
      return textResult(id, bg ? formatBgResult(r) : formatSyncResult(r), !r.ok);
    }

    case "agent_review": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const bg = Boolean(a.background);
      const r = await startWorkerSession({
        supersedeWaiting: true,
        provider: a.provider,
        sessionId: a.session_id || "",
        prompt: a.prompt,
        cwd: a.cwd || "",
        title: a.title || "",
        project: a.project || "",
        ...executionOptions(a),
        modelTier: "deep", taskIntent: "analysis", workflowStage: "review",
        sandbox: a.sandbox || "",
        allowMcp: a.allow_mcp || [],
        readOnly: typeof a.read_only === "boolean" ? a.read_only : undefined,
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        role: "worker",
        masterCaller: CALLER,
        masterSessionId: resolveMasterSessionId(a.master_session_id),
        masterTitle: a.master_title || "",
        masterCwd: a.master_cwd || "",
        waitForCompletion: !bg,
        syncTimeoutSec: 1800,
      });
      if (r.exhausted) return textResult(id, r.message);
      if (!r.ok && !r.sessionId) return textResult(id, r.error, true);
      return textResult(id, bg ? formatBgResult(r) : formatSyncResult(r), !r.ok);
    }

    case "agent_batch": {
      for (const task of a.tasks || []) {
        const ownErr = checkPinnedOwnership(task.session_id);
        if (ownErr) return textResult(id, ownErr, true);
      }
      const r = await startBatch({
        tasks: (a.tasks || []).map((t) => ({
          ...t, ...executionOptions(t),
          readOnly: typeof t.read_only === "boolean" ? t.read_only : t.readOnly,
          customProviderId: t.custom_provider_id ?? t.customProviderId,
          permissionMode: t.permission_mode ?? t.permissionMode,
          allowMcp: t.allow_mcp ?? t.allowMcp,
        })),
        ...executionOptions(a),
        provider: a.provider,
        cwd: a.cwd || "",
        sandbox: a.sandbox || "",
        allowMcp: a.allow_mcp || [],
        readOnly: typeof a.read_only === "boolean" ? a.read_only : undefined,
        model: a.model,
        effort: a.effort,
        customProviderId: a.custom_provider_id,
        permissionMode: a.permission_mode,
        maxParallel: a.max_parallel || 3,
        masterCaller: CALLER,
        masterSessionId: resolveMasterSessionId(a.master_session_id),
        masterTitle: a.master_title || "",
        masterCwd: a.master_cwd || "",
        project: a.project || "",
      });
      if (!r.ok) return textResult(id, r.error, true);
      if (r.exhausted) return textResult(id, r.message);
      const b = r.batch;
      const lines = b.tasks.map(
        (t) =>
          `- [${t.provider}] ${t.label} · session_id: ${t.sessionId || t.resumeSessionId} · turn_id: ${t.turnId}: ${
            t.state === "failed"
              ? `未启动（${t.error}）`
              : `${t.state === "queued" ? "排队中" : "启动中"} · ${t.readOnly ? "只读" : "可写"}` +
                (t.worktree ? ` · worktree ${t.worktree}（分支 ${t.branch}，基于 ${t.baseBranch || "HEAD"}）` : ` · ${t.cwd}`) + (t.workspaceWarning ? `\n  ${t.workspaceWarning}` : "")
          }`
      );
      const batchWaitHint =
        WAIT_STRATEGY === "blocking"
          ? `0-token 等待全部完成（先打开上方监听链接，再调用单次 MCP 工具）：\nagent_wait({ batch_id: "${b.id}" })`
          : WAIT_STRATEGY === "background-bash"
            ? `0-token 等待全部完成（Bash run_in_background: true, timeout: 7200000，然后结束当前轮次）：\n${r.waitCommand} --timeout 7000`
            : `0-token 等待全部完成（后台运行后结束当前轮次）：\n${r.waitCommand}`;
      return textResult(
        id,
        `Agent batch ${b.id}: 共 ${b.tasks.length} 个任务（最大并行 ${b.maxParallel}）。\n${lines.join("\n")}\nmonitor: ${r.monitorUrl}\n${r.message || ""}\n${batchWaitHint}`,
        b.tasks.every((task) => task.state === "failed")
      );
    }

    case "agent_wait": {
      const targetIds = [
        ...(typeof a.session_id === "string" && a.session_id.trim() ? [a.session_id.trim()] : []),
        ...(Array.isArray(a.session_ids) ? a.session_ids.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : []),
      ];
      const batchId = typeof a.batch_id === "string" ? a.batch_id.trim() : "";
      if (!targetIds.length && !batchId) {
        return textResult(id, "缺少 session_id、session_ids 或 batch_id。", true);
      }
      for (const sid of targetIds) {
        const ownErr = checkPinnedOwnership(sid.split(":")[0]);
        if (ownErr) return textResult(id, ownErr, true);
      }
      if (ACTOR && batchId) {
        const batch = /^[\w-]+$/.test(batchId) ? readJsonSafe(batchPath(batchId), null) : null;
        const ownsMaster = batch?.masterSessionId && (batch.masterSessionId === ACTOR.sessionId || !checkPinnedOwnership(batch.masterSessionId));
        const ownsTasks = batch?.tasks?.length && batch.tasks.every((task) => {
          const sid = task.sessionId || task.resumeSessionId;
          return sid && !checkPinnedOwnership(sid);
        });
        if (!ownsMaster && !ownsTasks) return textResult(id, "只能等待归属自己子树的批次。", true);
      }
      const timeoutSec = a.timeout_sec !== undefined ? Number(a.timeout_sec) : 43200;
      const progressToken = meta.progressToken;
      let progress = 0;
      const timer = progressToken === undefined ? null : setInterval(() => {
        progress += 30;
        send({ jsonrpc: "2.0", method: "notifications/progress",
          params: { progressToken, progress, message: "正在等待子会话完成" } });
      }, 30_000);
      timer?.unref?.();
      let result;
      try {
        if (ACTOR) await setDispatchWaiting(ACTOR, true);
        result = await waitForTargets({
          ids: targetIds,
          batchId,
          sinceMs: Number.isFinite(Number(a.since_ms)) ? Number(a.since_ms) : Date.now() - 120_000,
          timeoutSec,
          checkParent: false,
        });
      } finally {
        if (timer !== null) clearInterval(timer);
        if (ACTOR) await setDispatchWaiting(ACTOR, false);
      }
      return textResult(id, result.text || "(无返回内容)", !result.ok);
    }

    case "agent_view": {
      if (!a.session_id) return textResult(id, "缺少 session_id。", true);
      const r = await viewSession(a.session_id, Number(a.cursor) || 0, {
        waitSec: Number(a.wait_seconds) || 0,
        full: Boolean(a.full),
      });
      return textResult(id, `${r.text || "(无新步骤)"}\n\n=== cursor=${r.cursor} status=${r.status}`);
    }

    case "agent_list_sessions": {
      const list = listSessions({
        provider: a.provider || "",
        masterCaller: a.master_caller || "",
        masterSessionId: a.master_session_id || "",
        status: a.status || "",
        limit: a.limit || 25,
      });
      return textResult(id, JSON.stringify({ count: list.length, sessions: list }, null, 2));
    }

    case "agent_name_session": {
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const meta = getSessionMeta(a.session_id) || findSessionByNativeId(a.session_id);
      if (!meta) return textResult(id, `找不到会话：${a.session_id}`, true);
      upsertSessionMeta(meta.sessionId, { title: String(a.title).trim() });
      return textResult(id, `已重命名会话 ${meta.sessionId} → ${String(a.title).trim()}`);
    }

    case "agent_interrupt": {
      if (!a.session_id) return textResult(id, "缺少 session_id。", true);
      const ownErr = checkPinnedOwnership(a.session_id);
      if (ownErr) return textResult(id, ownErr, true);
      const r = interruptSession(a.session_id);
      return textResult(id, r.ok ? `已中断会话 ${r.sessionId}（pid=${r.pid}）。` : r.error, !r.ok);
    }

    case "agent_check_update": {
      if (ACTOR && a.apply === true) return textResult(id, "嵌套会话不能安装更新或重启 Clef，请交由宿主主会话处理。", true);
      const force = a.force !== false;
      const u = force ? await updater.checkForUpdates({ force: true }) : updater.getStatus();
      if (a.apply === true) {
        if (!u.hasUpdate) {
          return textResult(id, `Clef 当前已是最新版本 v${u.currentVersion || readCurrentVersion()}（模式：${u.installMode}），无需更新。`);
        }
        const r = await updater.applyUpdate({ relaunchApp: true });
        return textResult(
          id,
          r.ok
            ? `已启动 Clef 更新（v${u.currentVersion} → v${u.latestVersion}）：${r.message || "更新完成后将自动重启。"}`
            : `无法启动更新：${r.error || "未知错误"}`,
          !r.ok
        );
      }
      const lines = [
        `Clef 版本检查（仓库：${u.repo || "Pleidy/clef"}）`,
        `- 当前版本：v${u.currentVersion || readCurrentVersion()}（模式：${u.installMode || "unknown"}，架构：${u.arch || process.arch}）`,
        `- 最新版本：${u.latestVersion ? `v${u.latestVersion}` : "暂无已发布 Release"}`,
        `- 可更新：${u.hasUpdate ? "是" : "否"}${u.hasUpdate ? `（支持自更新：${u.canSelfUpdate ? "是" : "否"}）` : ""}`,
      ];
      if (u.releaseUrl) lines.push(`- 发布页：${u.releaseUrl}`);
      if (u.disabledReason) lines.push(`- 提示：${u.disabledReason}`);
      if (u.error) lines.push(`- 检查异常：${u.error}`);
      if (u.hasUpdate && u.releaseNotes) {
        lines.push(`\n更新说明：\n${String(u.releaseNotes).slice(0, 1200)}`);
      }
      return textResult(id, lines.join("\n"), Boolean(u.error && !u.latestVersion));
    }

    default:
      return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } });
  }
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "clef", version: readCurrentVersion() },
        },
      });
    case "ping":
      return send({ jsonrpc: "2.0", id, result: {} });
    case "tools/list":
      return send({ jsonrpc: "2.0", id, result: { tools: READ_ONLY ? [] : visibleTools() } });
    case "tools/call":
      return callTool(id, params?.name, params?.arguments || {}, params?._meta || {});
    default:
      return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  handle(msg).catch((e) => {
    if (msg.id !== undefined) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(e) } });
    }
  });
});
