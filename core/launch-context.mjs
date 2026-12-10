import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { promisify } from "node:util";
import { driversForProtocol } from "../adapters/index.mjs";
import { readSettings, SETTINGS_FILE } from "./store.mjs";
import { checkClaudeProxyGuard } from "./proxy-guard.mjs";
import { loginShellEnv, withEnvProxy } from "./shell.mjs";
import { clefMcpEnv } from "./store-base.mjs";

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
  const childEnv = withEnvProxy(parentEnv);
  childEnv.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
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
  }
  const preparation = await adapter.descriptor.prepareEnv?.({ job, custom, childEnv,
    profile: settings.providers[job.provider], proxyCheck, run }) || {};
  // Only non-secret provider metadata is allowed into command builders/argv.
  const cmdSpec = adapter.buildCommand({ ...job, prompt: job.effectivePrompt || job.prompt,
    ...preparation.commandOptions, fast: custom ? false : job.fast, role: job.role, mcpEnvironment: clefMcpEnv(childEnv),
    customProvider: custom ? { id: custom.id, protocol: custom.protocol, baseUrl: custom.baseUrl } : undefined,
  });
  Object.assign(childEnv, cmdSpec.env || {});
  await preparation.validate?.(cmdSpec);
  return { cmdSpec, childEnv, secrets: [...new Set([custom?.apiKey, inheritedCustomKey].filter(Boolean))] };
}
