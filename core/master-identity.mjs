import { createHash, randomUUID } from "node:crypto";
import { getDescriptor, normalizeProvider } from "../adapters/index.mjs";
import { projectName } from "./store.mjs";

const connectionId = `external-${randomUUID()}`;
const clientLabels = { "claude-desktop": "Claude 桌面端", "claude-cli": "Claude Code CLI", cli: "CLI", desktop: "Desktop" };
export const masterCallerLabel = (caller) => clientLabels[caller] || getDescriptor(caller)?.label || caller;

export function resolveMasterIdentity({ env = process.env, actor = null, caller = env.AGENT_BRIDGE_CALLER || "cli",
  masterSessionId = "", masterTitle = "", masterCwd = "", runTitle = "" } = {}) {
  const managed = actor?.masterSessionId || actor?.sessionId || env.CLEF_SESSION_ID || env.AGENT_BRIDGE_MASTER_SESSION?.trim();
  if (managed) return { masterSessionId: managed, masterCaller: caller, masterTitle, masterCwd };

  const provider = normalizeProvider(caller) || caller;
  const claude = provider === "claude" || provider === "cli";
  const hostId = claude && env.CLAUDE_CODE_HOST_SESSION_ID;
  const nativeSessionId = hostId || (claude && env.CLAUDE_CODE_SESSION_ID) || null;
  const masterCaller = hostId ? "claude-desktop" : nativeSessionId ? "claude-cli" : provider;
  const override = String(masterSessionId || "");
  const identityKey = override ? `override:${override}` : nativeSessionId ? `claude:${nativeSessionId}` : "";
  // Preserve existing explicit IDs when they can be used as Clef session filenames.
  const explicitId = /^[\w-]{1,120}$/.test(override) && !Object.hasOwn(Object.prototype, override) ? override : "";
  const id = explicitId || (identityKey ? `external-${createHash("sha256").update(identityKey).digest("hex")}` : connectionId);
  const cwd = masterCwd || env.CLAUDE_PROJECT_DIR || process.cwd();
  const externalMaster = {
    sessionId: id, masterSessionId: id, rootSessionId: id, parentSessionId: null, depth: 0,
    role: "master", sessionRole: "master", external: true, status: "completed",
    provider: nativeSessionId ? "claude" : provider, masterCaller, nativeSessionId, cwd,
    title: masterTitle || runTitle || `${masterCallerLabel(masterCaller)} · ${projectName(cwd)}`,
  };
  return { masterSessionId: id, masterCaller, masterTitle, masterCwd, externalMaster };
}
