import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { promisify } from "node:util";
import { driversForProtocol } from "../adapters/index.mjs";
import { normalizeProviderBaseUrl, readSettings, SETTINGS_FILE } from "./store.mjs";
import { checkClaudeProxyGuard } from "./proxy-guard.mjs";
import { nativeProfile } from "./native-profile.mjs";
import { cliExecutionEnv, loginShellEnv } from "./shell.mjs";
import { clefMcpEnv } from "./store-base.mjs";
import { providerNetworkEnv } from "./provider-network.mjs";

const runAsync = promisify(execFile);
export async function prepareWorkerCommand(adapter, job, { settingsReader = readSettings, parentEnv = process.env,
  proxyCheck = checkClaudeProxyGuard, run = runAsync,
  checkSettingsMode = () => { if ((statSync(SETTINGS_FILE).mode & 0o777) !== 0o600) throw new Error("含密钥的 settings.json 必须为 0600 权限"); },
} = {}) {
  await loginShellEnv().catch(() => {});
  const settings = settingsReader();
  const custom = job.customProviderId ? settings.customProviders.find((p) => p.id === job.customProviderId) : null;
  if (job.customProviderId && !custom) throw new Error("自定义服务商已删除，请重新选择已保存的服务商");
  if (custom && !driversForProtocol(custom.protocol).includes(job.provider)) throw new Error("自定义服务商与执行端不匹配");
  const childEnv = cliExecutionEnv(parentEnv);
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
  const profile = settings.providers[job.provider];
  const native = !custom && nativeProfile(job.provider, { profile, env: childEnv, cwd: job.cwd });
  if (native?.missing) throw Error(native.unavailableReason || "所选 Claude Desktop 中转不可用，请重新选择环境配置来源");
  if (native?.restricted && job.model && !native.models.includes(job.model)) throw Error("模型已不在当前配置中，请重新选择");
  if (native?.mode === "oauth" && job.provider === "antigravity") {
    if (native.fileGateway) throw Error("当前 Antigravity CLI 使用配置文件网关，无法确认独立的官方连接；请选择沿用环境配置或切换 CLI 登录环境");
    for (const key of Object.keys(childEnv)) if (key.startsWith("AGY_LLM_GATEWAY_")) delete childEnv[key];
  }
  const desktop = native?.origin === "cc-switch-desktop" ? { id: "desktop", credentialType: native.credentialType, protocol: "anthropic", apiKey: native.apiKey, baseUrl: native.baseUrl } : null;
  const connection = custom?.protocol === "anthropic"
    ? { ...custom, baseUrl: normalizeProviderBaseUrl(custom.baseUrl, custom.protocol) }
    : custom || desktop;
  if (connection) {
    if (custom) checkSettingsMode();
    if (!connection.apiKey) throw new Error("自定义服务商尚未保存 API Key");
    childEnv.AGENT_BRIDGE_CUSTOM_API_KEY = connection.apiKey;
  }
  const networkEnv = custom ? await providerNetworkEnv(custom.network, childEnv, { run }) : {};
  Object.assign(childEnv, networkEnv);
  const preparation = await adapter.descriptor.prepareEnv?.({ job, custom: connection, childEnv, native, networkEnv,
    profile, proxyCheck, run }) || {};
  // Only non-secret provider metadata is allowed into command builders/argv.
  const cmdSpec = adapter.buildCommand({ ...job, prompt: job.effectivePrompt || job.prompt,
    ...(desktop ? { model: job.model || native.defaultModel } : {}), ...preparation.commandOptions, cliEnv: childEnv, fast: custom ? false : job.fast, role: job.role, mcpEnvironment: clefMcpEnv(childEnv),
    customProvider: connection ? { id: connection.id, protocol: connection.protocol, baseUrl: connection.baseUrl, ...(connection.credentialType && { credentialType: connection.credentialType }) } : undefined,
  });
  if (desktop) cmdSpec.environmentDefaultModel = native.defaultModel;
  Object.assign(childEnv, cmdSpec.env || {});
  await preparation.validate?.(cmdSpec);
  return { cmdSpec, childEnv, secrets: [...new Set([connection?.apiKey, inheritedCustomKey].filter(Boolean))] };
}
