import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { localGatewayGrant } from "./local-gateway-grant.mjs";
import { parse as parseToml } from "../adapters/vendor/smol-toml-1.9.1/parse.js";

export const subscriptionProviders = ["codex", "claude", "antigravity", "opencode"];
const valid = value => typeof value === "string" && /^[\w./:+@\[\]-]{1,160}$/.test(value);
function json(file) {
  try { const value = JSON.parse(readFileSync(file, "utf8")); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; }
}
const ids = entries => [...new Set(entries.filter(valid))];
function endpoint(value) {
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) return url.href.replace(/\/+$/, "");
  } catch {}
  return "";
}

function usableGatewayKey(value) {
  if (typeof value !== "string") return "";
  const key = value.trim();
  return key && !key.startsWith("__sealed__:") && !/[\r\n]/.test(key) ? key : "";
}

function pairedClaudeKey(sources, baseUrl, field) {
  if (!baseUrl) return "";
  // A CLI credential can only be reused with the endpoint from the same
  // user-owned configuration. Another route on the same host is a different client.
  for (const source of sources) {
    if (endpoint(source?.ANTHROPIC_BASE_URL) !== baseUrl) continue;
    const key = usableGatewayKey(source[field]);
    if (key) return key;
  }
  return "";
}

// Desktop is the consumer. Its applied profile is authoritative even when a
// switcher retains an unrelated "current" upstream in its provider database.
export function desktopClaude(home, env) {
  const support = join(home, "Library", "Application Support");
  const desktop = json(join(support, "Claude", "claude_desktop_config.json"));
  if (desktop.deploymentMode !== "3p") return null;
  const library = join(support, "Claude-3p", "configLibrary");
  const { appliedId } = json(join(library, "_meta.json"));
  if (typeof appliedId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(appliedId)) return null;
  const config = json(join(library, appliedId + ".json"));
  if (config.inferenceProvider !== "gateway") return null;
  const baseUrl = endpoint(config.inferenceGatewayBaseUrl);
  const scheme = String(config.inferenceGatewayAuthScheme || "bearer").toLowerCase();
  if (!baseUrl || !["bearer", "x-api-key"].includes(scheme)) return null;
  const entries = Array.isArray(config.inferenceModels) ? config.inferenceModels : [];
  const models = ids(entries.map(m => typeof m === "string" ? m : m?.name));
  const labels = Object.fromEntries(entries.filter(m => valid(m?.name) && typeof m.labelOverride === "string" && m.labelOverride.trim() && m.labelOverride !== m.name)
    .map(m => [m.name, m.labelOverride.trim().slice(0, 160) + " · " + m.name]));
  const settings = json(join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json"));
  const managed = process.platform === "darwin" ? json("/Library/Application Support/ClaudeCode/managed-settings.json") : {};
  const staticAuth = !config.inferenceCredentialKind || config.inferenceCredentialKind === "static";
  const grant = localGatewayGrant(home, baseUrl);
  const apiKey = grant || (staticAuth ? usableGatewayKey(config.inferenceGatewayApiKey) ||
    pairedClaudeKey([managed.env, settings.env, env], baseUrl, scheme === "bearer" ? "ANTHROPIC_AUTH_TOKEN" : "ANTHROPIC_API_KEY") : "");
  return { baseUrl, apiKey, delegated: Boolean(grant),
    unavailableReason: apiKey ? "" : "已识别 Claude Desktop 网关及模型，当前未检测到可供 Claude Code 使用的同网关凭据。",
    credentialType: grant || scheme === "bearer" ? "bearer" : "api-key", models, labels,
    defaultModel: models[0] || "", restricted: Boolean(models.length) || config.modelDiscoveryEnabled === false };
}

function claudeConfig(home, env, cwd) {
  const userDir = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const user = json(join(userDir, "settings.json"));
  const files = [user];
  if (cwd && isAbsolute(cwd)) files.push(json(join(cwd, ".claude/settings.json")), json(join(cwd, ".claude/settings.local.json")));
  const managed = process.platform === "darwin" ? json("/Library/Application Support/ClaudeCode/managed-settings.json") : {};
  files.push(managed);
  const effective = Object.assign({}, ...files);
  const vars = Object.assign({}, env, ...files.map(file => file.env));
  const baseUrl = endpoint(vars.ANTHROPIC_BASE_URL);
  const aliases = { opus: vars.ANTHROPIC_DEFAULT_OPUS_MODEL, sonnet: vars.ANTHROPIC_DEFAULT_SONNET_MODEL, haiku: vars.ANTHROPIC_DEFAULT_HAIKU_MODEL };
  const chosen = vars.ANTHROPIC_MODEL || effective.model || "";
  const defaultModel = aliases[chosen] || chosen;
  const models = Array.isArray(effective.availableModels) ? ids(effective.availableModels.map(m => aliases[m] || m)) : ids([defaultModel, ...Object.values(aliases)]);
  // A project URL must never cause Clef to transmit a user-level credential
  // during discovery. Let the CLI handle helpers and project authentication.
  const trusted = [managed.env, user.env, env];
  const token = pairedClaudeKey(trusted, baseUrl, "ANTHROPIC_AUTH_TOKEN");
  const key = pairedClaudeKey(trusted, baseUrl, "ANTHROPIC_API_KEY");
  const auth = token ? { Authorization: "Bearer " + token } : key ? { "x-api-key": key } : null;
  const cloud = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"].some(k => /^(1|true)$/i.test(vars[k] || ""));
  return { models, defaultModel: models.includes(defaultModel) ? defaultModel : "", baseUrl, headers: auth && { ...auth, "anthropic-version": "2023-06-01" },
    credential: Boolean(cloud || vars.ANTHROPIC_API_KEY || vars.ANTHROPIC_AUTH_TOKEN || vars.ANTHROPIC_CUSTOM_HEADERS || vars.CLAUDE_CODE_OAUTH_TOKEN ||
      vars.CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR || vars.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR || effective.apiKeyHelper), restricted: Array.isArray(effective.availableModels) };
}

// Gateway fields are resolved independently: managed settings, exported
// variables, then the user's Antigravity configuration.
export function agyGateway(home, env) {
  const user = json(join(home, ".antigravity/settings.json"));
  const legacy = json(join(env.GEMINI_HOME || join(home, ".gemini"), "config/config.json"));
  const managed = json(process.platform === "darwin" ? "/Library/Application Support/Antigravity/admin_settings.json" : "/etc/antigravity/admin_settings.json");
  const file = { ...legacy.gateway, ...user.gateway };
  const address = managed.gateway?.enabled === false ? "" : managed.gateway?.url || env.AGY_LLM_GATEWAY_URL || (file.enabled && file.url) || "";
  const options = managed.models?.list ?? env.AGY_LLM_GATEWAY_MODELS ?? user.models?.list ?? legacy.models?.list ?? file.models;
  const list = typeof options === "string" ? options.split(",") : Array.isArray(options) ? options : [];
  const models = ids(list.map(m => typeof m === "string" ? m.trim() : m?.modelId || m?.id));
  const defaultModel = managed.models?.defaultModelId ?? user.models?.defaultModelId ?? legacy.models?.defaultModelId;
  return { baseUrl: endpoint(address), invalid: Boolean(address && !endpoint(address)), models,
    defaultModel: valid(defaultModel) && (!models.length || models.includes(defaultModel)) ? defaultModel : "",
    fileGateway: Boolean((managed.gateway?.enabled !== false && managed.gateway?.url) || (file.enabled && file.url)) };
}

export function nativeProfile(provider, { profile = {}, env = process.env, home = env.HOME || homedir(), cwd = "" } = {}) {
  const mode = subscriptionProviders.includes(provider) && profile.authMode === "oauth" ? "oauth" : "native_env";
  const route = { provider, mode, origin: "cli", models: [], defaultModel: "" };
  if (provider === "claude") {
    if (mode === "oauth") route.cliCatalog = true;
    else {
      const cli = claudeConfig(home, env, cwd);
      const source = profile.environmentSource || "auto";
      const desktop = source === "cli" ? null : desktopClaude(home, env);
      // A grant issued specifically to Clef selects the applied gateway in
      // automatic mode. An explicit CLI source continues to use its own route.
      const preferDesktop = desktop && (desktop.delegated || (!cli.baseUrl && !cli.credential) ||
        (desktop.baseUrl === cli.baseUrl && (desktop.apiKey || !cli.credential)));
      if (source === "cc-switch-desktop" || preferDesktop) {
        Object.assign(route, { origin: "cc-switch-desktop", missing: !desktop?.apiKey, ...desktop,
          headers: desktop?.apiKey && { ...(desktop.credentialType === "bearer" ? { Authorization: "Bearer " + desktop.apiKey } : { "x-api-key": desktop.apiKey }), "anthropic-version": "2023-06-01" } });
      } else Object.assign(route, cli);
    }
  } else if (provider === "codex") {
    if (mode === "oauth") route.cliCatalog = true;
    else {
      let cfg = {};
      try { cfg = parseToml(readFileSync(join(env.CODEX_HOME || join(home, ".codex"), "config.toml"), "utf8")); } catch {}
      const active = { ...cfg, ...cfg.profiles?.[cfg.profile] };
      const selection = active.model_provider || "openai", config = cfg.model_providers?.[selection] || {};
      const baseUrl = endpoint(config.base_url || (selection === "openai" && (env.OPENAI_BASE_URL || active.openai_base_url)));
      const key = config.env_key ? env[config.env_key] : null;
      Object.assign(route, { models: ids([active.model]), defaultModel: valid(active.model) ? active.model : "", baseUrl,
        headers: key && baseUrl ? { Authorization: "Bearer " + key } : null, selection });
    }
  } else if (provider === "antigravity") {
    const gateway = agyGateway(home, env);
    Object.assign(route, gateway, { cliCatalog: mode === "oauth" || (!gateway.baseUrl && !gateway.invalid) });
    if (mode === "oauth") Object.assign(route, { baseUrl: "", models: [], defaultModel: "" });
    else route.models = ids([...route.models, route.defaultModel]);
  } else if (provider === "opencode") {
    const configDir = env.XDG_CONFIG_HOME || join(home, ".config");
    const auth = json(join(env.XDG_DATA_HOME || join(home, ".local/share"), "opencode/auth.json"));
    const configs = [json(join(configDir, "opencode/opencode.json"))];
    if (env.OPENCODE_CONFIG_DIR) configs.push(json(join(env.OPENCODE_CONFIG_DIR, "opencode.json")));
    if (env.OPENCODE_CONFIG) configs.push(json(env.OPENCODE_CONFIG));
    if (cwd) configs.push(json(join(cwd, "opencode.json")));
    try { configs.push(JSON.parse(env.OPENCODE_CONFIG_CONTENT || "{}")); } catch {}
    const cfg = Object.assign({}, ...configs), providers = Object.assign({}, ...configs.map(c => c.provider || c.providers));
    const official = ["opencode-go", "opencode"].filter(id => ["api","oauth"].includes(auth[id]?.type));
    const activeId = valid(cfg.model) && cfg.model.includes("/") ? cfg.model.split("/")[0] : "";
    const configured = activeId ? [activeId] : ids([...(Array.isArray(cfg.enabled_providers) ? cfg.enabled_providers : []), ...Object.keys(auth), ...Object.keys(providers)]);
    const selected = mode === "oauth" ? official : configured
      .filter(id => !cfg.disabled_providers?.includes(id) && (!cfg.enabled_providers || cfg.enabled_providers.includes(id)));
    const models = ids(selected.flatMap(id => Object.keys(providers[id]?.models || {}).map(model => id + "/" + model)));
    if (valid(cfg.model) && selected.includes(cfg.model.split("/")[0]) && !models.includes(cfg.model)) models.push(cfg.model);
    Object.assign(route, { models, defaultModel: models.includes(cfg.model) ? cfg.model : "", providerIds: selected,
      official, officialOAuth: official.some(id => auth[id]?.type === "oauth"), cliCatalog: selected.length > 0 && !models.length });
  } else if (provider === "pi") {
    const dir = env.PI_CODING_AGENT_DIR || join(home, ".pi/agent");
    const settings = json(join(dir, "settings.json")), providers = json(join(dir, "models.json")).providers || {};
    const selected = settings.defaultProvider ? [settings.defaultProvider] : Object.keys({ ...json(join(dir, "auth.json")), ...providers });
    if (settings.defaultProvider && valid(settings.defaultModel)) route.defaultModel = settings.defaultProvider + "/" + settings.defaultModel;
    Object.assign(route, { models: ids([route.defaultModel, ...selected.flatMap(id => (Array.isArray(providers[id]?.models) ? providers[id].models : []).filter(m => valid(m?.id)).map(m => id + "/" + m.id))]), cliCatalog: true, providerIds: selected });
  } else if (provider === "dsh") {
    route.cliCatalog = true;
  } else route.cliCatalog = true;
  // This key is internal only. Invalidate even when a credential rotates on the same URL.
  route.identity = createHash("sha256").update(JSON.stringify([route, cwd, env.CLAUDE_CONFIG_DIR, env.CODEX_HOME, env.PI_CODING_AGENT_DIR, env.DSH_HOME, env.AGY_LLM_GATEWAY_API_KEY])).digest("hex");
  return route;
}
