import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { promisify } from "node:util";
import { readSettings, SETTINGS_FILE } from "./store.mjs";
import { checkClaudeProxyGuard } from "./proxy-guard.mjs";
import { CLAUDE_OAUTH_SETTINGS } from "../adapters/claude.mjs";

const runAsync = promisify(execFile);
const AUTH_ENV = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR", "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

export async function prepareWorkerCommand(adapter, job, { settingsReader = readSettings, parentEnv = process.env,
  proxyCheck = checkClaudeProxyGuard, run = runAsync,
  checkSettingsMode = () => { if ((statSync(SETTINGS_FILE).mode & 0o777) !== 0o600) throw new Error("含密钥的 settings.json 必须为 0600 权限"); },
} = {}) {
  const settings = settingsReader();
  const custom = job.customProviderId ? settings.customProviders.find((p) => p.id === job.customProviderId) : null;
  if (job.customProviderId && !custom) throw new Error("自定义服务商已删除，请重新选择已保存的服务商");
  if (custom && (custom.protocol === "openai" ? "codex" : "claude") !== job.provider) throw new Error("自定义服务商与执行端不匹配");
  const childEnv = { ...parentEnv };
  const inheritedCustomKey = childEnv.AGENT_BRIDGE_CUSTOM_API_KEY;
  delete childEnv.AGENT_BRIDGE_CUSTOM_API_KEY;
  // A custom-provider Master may launch MCP children. Returning to local/native
  // mode must not accidentally reuse that Master's bridge-injected credentials.
  if (inheritedCustomKey) {
    for (const key of ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) {
      if (childEnv[key] === inheritedCustomKey) delete childEnv[key];
    }
    delete childEnv.ANTHROPIC_BASE_URL;
  }
  if (custom) {
    checkSettingsMode();
    if (!custom.apiKey) throw new Error("自定义服务商尚未保存 API Key");
    childEnv.AGENT_BRIDGE_CUSTOM_API_KEY = custom.apiKey;
    if (job.provider === "codex") for (const key of ["OPENAI_API_KEY", "OPENAI_BASE_URL"]) delete childEnv[key];
  }
  const profile = settings.providers.claude;
  let proxyEnv = {};
  const oauth = job.provider === "claude" && !custom && profile.authMode === "oauth";
  if (job.provider === "claude") {
    if (custom || oauth) for (const key of AUTH_ENV) delete childEnv[key];
    if (custom) {
      childEnv.ANTHROPIC_BASE_URL = custom.baseUrl;
      childEnv.ANTHROPIC_AUTH_TOKEN = custom.apiKey;
      childEnv.ANTHROPIC_API_KEY = "";
    } else if (oauth) childEnv.ANTHROPIC_BASE_URL = "https://api.anthropic.com";
    const guard = await proxyCheck(profile.proxyGuard);
    proxyEnv = guard.env;
    Object.assign(childEnv, proxyEnv);
  }
  // Only non-secret provider metadata is allowed into command builders/argv.
  const cmdSpec = adapter.buildCommand({ ...job, prompt: job.effectivePrompt || job.prompt,
    proxyEnv, role: job.role, authMode: oauth ? "oauth" : "native_env",
    customProvider: custom ? { id: custom.id, protocol: custom.protocol, baseUrl: custom.baseUrl } : undefined,
  });
  Object.assign(childEnv, cmdSpec.env || {});
  if (oauth) {
    let status;
    try {
      const { stdout } = await run(cmdSpec.bin, ["--settings", cmdSpec.args[cmdSpec.args.indexOf("--settings") + 1] || CLAUDE_OAUTH_SETTINGS, "auth", "status"],
        { cwd: cmdSpec.cwd, env: childEnv, timeout: 6000, maxBuffer: 128 * 1024, encoding: "utf8" });
      status = JSON.parse(stdout);
    } catch {}
    const validOAuthMethod = !status?.authMethod || ["claude.ai", "oauth_token", "oauth"].includes(status.authMethod);
    if (status?.loggedIn !== true || status?.apiKeySource || !validOAuthMethod) {
      throw new Error("本机尚未登录官方 Claude OAuth，请先在终端运行 claude auth login 后重试");
    }
  }
  return { cmdSpec, childEnv, secrets: [...new Set([custom?.apiKey, inheritedCustomKey].filter(Boolean))] };
}
