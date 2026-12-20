import { antigravityModel } from "./antigravity-models";

const capitalize = (name: string) => name[0].toUpperCase() + name.slice(1);

const DEFAULT_DEEPSEEK_PROVIDER = "Deploy (DeepSeek)";

/**
 * `deepseek-ai/deepseek-v4.1-flash-1214` -> `V4.1 F · 1214`;
 * `deepseek-ai/deepseek-v3.2-chat` -> `DeepSeek-V3.2-Chat`; undefined for any other model id.
 */
export function deepseekLabel(model: string): string | undefined {
  const match = /^(?:[\w.-]+\/)?deepseek-(v\d+(?:\.\d+)*)-([a-z]+)(?:-(\d{3,8}))?$/i.exec(model);
  if (!match) return undefined;
  const [, version, family, build] = match;
  const suffix = build ? ` · ${build}` : "";
  if (version.toLowerCase() === "v4.1" && family.toLowerCase() === "flash") return `${version.toUpperCase()} F${suffix}`;
  return `DeepSeek-${version.toUpperCase()}-${capitalize(family)}${suffix}`;
}

/** Compact name for lists that show raw ids: shortened when a rule applies, the id itself otherwise. */
export const shortModelName = (model: string) => deepseekLabel(model) ?? model;

/** `Deploy (DeepSeek)` -> `DeepSeek`; any other provider name is kept as is. */
export function providerDisplayLabel(name: string): string {
  return name === DEFAULT_DEEPSEEK_PROVIDER ? "DeepSeek" : name;
}

export function modelDisplayLabel(model: string, provider?: string): string {
  const deepseek = deepseekLabel(model);
  if (deepseek) return deepseek;
  if (provider === "codex_cli") {
    return model.replace(/^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/i, (_, version: string, family: string) => `${capitalize(family)}-${version}`);
  }
  if (provider === "antigravity_cli") {
    model = antigravityModel(model).id;
    const gemini = /^gemini-(\d+(?:\.\d+)*)-([a-z]+)$/i.exec(model);
    if (gemini) return `${capitalize(gemini[2])}-${gemini[1]}`;
  }
  return model.replace(/^claude-([a-z]+)-(\d+(?:-\d{1,2})*)$/i, (_, family: string, version: string) =>
    `${capitalize(family)}-${version.replaceAll("-", ".")}`);
}
