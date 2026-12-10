/** Delegation approvals share the command journal and existing approval cards. */
import { randomUUID } from "node:crypto";
import { appendEvent, getSessionMeta, readLiveState, readSessionCommands } from "./store.mjs";
import { permissionRank, PERMISSION_LABELS } from "./permissions.mjs";
export async function approveDelegation(options, actor, title = "子会话") {
  if (!actor?.sessionId || !options.permissionExplicit || options.permissionAuthorizedParent === `${actor.sessionId}:${actor.turnId}`) return;
  const parent = getSessionMeta(actor.sessionId);
  if (!parent || permissionRank(options.permissionMode) <= permissionRank(parent.sessionPermissionMode || parent.permissionMode)) return;
  const permissionKey = JSON.stringify([options.provider, options.customProviderId || "", options.permissionMode]);
  const approvalId = `delegate-${randomUUID()}`, turnId = actor.turnId || parent.activeTurnId;
  appendEvent(parent.sessionId, { type: "approval.requested", turnId, approvalId, source: "delegation", permissionKey, tool: "clef.delegate", sessionId: parent.sessionId,
    reason: `主会话为${PERMISSION_LABELS[parent.sessionPermissionMode || parent.permissionMode]}，子会话请求${PERMISSION_LABELS[options.permissionMode]}`,
    input: { title, provider: options.provider, permissionMode: options.permissionMode }, permissionMode: options.permissionMode });
  for (;;) {
    const record = readSessionCommands(parent.sessionId).turns.flatMap(t => t.approvals || []).find(a => a.approvalId === approvalId);
    if (record?.status === "resolved") {
      if (record.decision === "once") { options.permissionAuthorizedParent = `${actor.sessionId}:${actor.turnId}`; return; }
      throw Error("用户拒绝了子会话权限提升");
    }
    const live = readLiveState(parent.sessionId);
    if (live?.turnId !== turnId || !["running","waiting_input","starting"].includes(live?.status)) {
      appendEvent(parent.sessionId, { type: "approval.resolved", turnId, approvalId, decision: "deny", reason: "权限确认已取消或主会话已结束" });
      throw Error("子会话权限确认已取消");
    }
    await new Promise(resolve => setTimeout(resolve,40));
  }
}
