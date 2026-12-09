import { resolvePermissionMode } from "./permissions.mjs";

export const profileAliasKey = (value) => String(value).replace(/\s/gu, "").toLocaleLowerCase();
export const normalizeModelTier = (value) => value === "plan" ? "deep" : value === "build" ? "standard" : value;
export const supportsFastMode = (provider) => ["codex", "claude"].includes(provider);

/** Legacy empty strings are values, including a proxy's own empty presets/guardrails. */
export function normalizeModelProfiles(source = {}, defaults = {}) {
  const fallback = defaults.modelProfiles?.find((p) => p.id === "default") || defaults;
  const permissionMode = resolvePermissionMode(source, fallback.permissionMode);
  const guardrails = {
    enabled: source.guardrails?.enabled ?? fallback.guardrails?.enabled ?? true,
    text: source.guardrails?.text ?? fallback.guardrails?.text ?? "",
  };
  const profile = (p, id, alias) => ({
    id, alias, model: p.model ?? fallback.model ?? "", effort: p.effort ?? fallback.effort ?? "",
    fast: p.fast ?? false, permissionMode: resolvePermissionMode(p, permissionMode),
    guardrails: { ...guardrails, ...p.guardrails },
  });
  if (Array.isArray(source.modelProfiles)) {
    return source.modelProfiles.map((p) => profile(p, p.id, p.id === "default" ? "默认" : p.alias));
  }
  const legacy = (tier, old) => Object.fromEntries(["model", "effort"].map((field) =>
    [field, source[tier]?.[field] ?? source[old]?.[field] ?? source[field] ?? defaults[tier]?.[field] ?? fallback[field] ?? ""]));
  const standard = legacy("standard", "build"), deep = legacy("deep", "plan");
  return [profile(standard, "default", "默认"),
    ...(standard.model !== deep.model || standard.effort !== deep.effort ? [profile(deep, "deep", "深度")] : [])];
}

export function validateModelProfiles(profiles) {
  if (!Array.isArray(profiles) || !profiles.some((p) => p.id === "default" && p.alias === "默认")) throw new Error("必须保留名称为「默认」的默认模型配置");
  const ids = new Set(), aliases = new Set();
  for (const p of profiles) {
    if (typeof p.id !== "string" || !p.id || ids.has(p.id)) throw new Error("模型配置 id 无效或重复");
    const key = profileAliasKey(p.alias);
    if (typeof p.alias !== "string" || !key || aliases.has(key)) throw new Error("同一执行端的模型配置别名不能为空或重复");
    ids.add(p.id); aliases.add(key);
  }
}

export function normalizeProviderModels(models = []) {
  return models.map((m) => typeof m === "string" ? { id: m, label: m, contextWindow: null, efforts: [] }
    : { id: m.id, label: m.label ?? m.id, contextWindow: m.contextWindow ?? null, efforts: [...(m.efforts || [])] });
}

/** Explicit profile/tier resets configured fields; a plain reply keeps the last resolved snapshot. */
export function resolveProfileOptions(input, config, { existing = null, live = null, customProviders = [] } = {}) {
  const profiles = config.modelProfiles || normalizeModelProfiles(config);
  const profileInput = input.modelProfile ?? input.model_profile;
  const tierInput = input.modelTier ?? input.model_tier ?? input.taskMode;
  const explicit = profileInput !== undefined || tierInput !== undefined;
  const tier = normalizeModelTier(tierInput ?? existing?.modelTier ?? existing?.taskMode ?? live?.modelTier ?? live?.taskMode ?? "standard");
  if (tierInput !== undefined && !["deep", "standard"].includes(tier)) throw new Error("modelTier 必须是 deep 或 standard");
  let selected;
  if (profileInput !== undefined) {
    selected = profiles.find((p) => p.id === profileInput) || profiles.find((p) => profileAliasKey(p.alias) === profileAliasKey(profileInput));
    if (!selected) {
      const proxy = customProviders.find((p) => profileAliasKey(p.name) === profileAliasKey(profileInput));
      throw new Error(`找不到模型配置「${profileInput}」；可用别名：${profiles.map((p) => p.alias).join("、")}${proxy ? `；「${proxy.name}」是代理端名称，请使用 custom_provider_id 或 provider 传该名称` : ""}`);
    }
  } else if (tierInput !== undefined) selected = profiles.find((p) => p.id === (tier === "deep" ? "deep" : "default"));
  else selected = profiles.find((p) => p.id === (existing?.modelProfileId || (existing && tier === "deep" ? "deep" : "default")));
  selected ||= profiles.find((p) => p.id === "default");
  const inherit = existing && !explicit;
  const pick = (field, requested) => input[field] !== undefined ? input[field]
    : inherit && requested && existing[requested] !== undefined ? existing[requested]
    : inherit && existing[field] !== undefined ? existing[field]
    : inherit && live?.[field] !== undefined ? live[field] : selected[field];
  const permission = inherit ? existing.permissionMode || live?.permissionMode ||
    (existing.readOnly || ["read-only", "plan"].includes(existing.sandbox || live?.sandbox) ? "read-only" : selected.permissionMode) : selected.permissionMode;
  return {
    modelProfileId: inherit ? existing.modelProfileId || selected.id : selected.id,
    modelProfileAlias: inherit ? existing.modelProfileAlias || selected.alias : selected.alias,
    modelTier: explicit ? selected.id === "deep" ? "deep" : "standard" : tier,
    model: pick("model", "requestedModel"), effort: pick("effort", "requestedEffort"), fast: pick("fast"),
    permissionMode: resolvePermissionMode({ ...input, permissionMode: input.permissionMode ?? input.permission_mode }, permission),
    guardrails: inherit && existing.guardrails ? existing.guardrails : selected.guardrails,
  };
}
