import * as codex from "./codex.mjs";
import * as claude from "./claude.mjs";
import * as antigravity from "./antigravity.mjs";

export const ADAPTERS = {
  codex,
  claude,
  antigravity,
  agy: antigravity,
};

export const PROVIDER_CATALOG = {
  codex: {
    label: "Codex",
    models: ["gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6-astra"],
    efforts: ["low", "medium", "high", "xhigh", "ultra", "max"],
    defaultModel: "gpt-6.1-sol",
    defaultEffort: "max",
  },
  claude: {
    label: "Claude Code",
    models: ["", "opus", "sonnet", "haiku", "claude-opus-5-5"],
    efforts: ["", "low", "medium", "high", "xhigh", "max"],
    defaultModel: "",
    defaultEffort: "",
  },
  antigravity: {
    label: "Antigravity",
    models: [""],
    efforts: ["", "low", "medium", "high", "xhigh", "max"],
    defaultModel: "",
    defaultEffort: "",
  },
};

export function normalizeProvider(name) {
  const key = String(name || "").trim().toLowerCase();
  if (key === "agy" || key === "antigravity") return "antigravity";
  if (key === "codex" || key === "claude") return key;
  return "";
}

export function getAdapter(provider) {
  const norm = normalizeProvider(provider);
  return norm ? ADAPTERS[norm] : null;
}
