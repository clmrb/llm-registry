/**
 * opencode config (opencode.json / opencode.jsonc). One custom OpenAI-compatible
 * provider pointing at a base URL (usually a class gateway), with every alias
 * the class publishes: role aliases first, then direct model aliases.
 *
 * Target options:
 *   provider     id of the provider in the generated config (used as "<provider>/<model>" prefix)
 *   base_url     base URL of the provider or gateway
 *   api_key_env  optional: name of the environment variable holding the key
 *   model        optional: default model, an alias published for the class
 *
 * The key never appears: opencode reads the credential from the named variable.
 */
import type { Registry, TargetSpec } from "../llm-registry.ts";
import { publishedAliases } from "../llm-registry.ts";

export function validate(reg: Registry, spec: TargetSpec, errors: string[]): void {
  const o = spec.options;
  if (typeof o.provider !== "string" || o.provider === "") {
    errors.push(
      `${spec.path}: provider: string expected (the provider id in the generated config)`,
    );
  }
  if (typeof o.base_url !== "string" || !/^https?:\/\//.test(o.base_url)) {
    errors.push(`${spec.path}: base_url: http(s) URL expected`);
  }
  if (o.api_key_env !== undefined && (typeof o.api_key_env !== "string" || o.api_key_env === "")) {
    errors.push(`${spec.path}: api_key_env: non-empty string expected`);
  }
  if (o.model !== undefined) {
    if (typeof o.model !== "string") {
      errors.push(`${spec.path}: model: string expected`);
    } else if (!publishedAliases(reg, spec.klass).some(({ alias }) => alias === o.model)) {
      errors.push(
        `${spec.path}: model: "${o.model}" is not an alias published for class ${spec.klass}`,
      );
    }
  }
}

export function render(reg: Registry, spec: TargetSpec): string {
  const o = spec.options;
  const providerId = o.provider as string;
  const config: Record<string, unknown> = { $schema: "https://opencode.ai/config.json" };
  if (typeof o.model === "string") config.model = `${providerId}/${o.model}`;
  const provider: Record<string, unknown> = {
    name: providerId,
    package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL: o.base_url },
  };
  if (typeof o.api_key_env === "string") provider.env = [o.api_key_env];
  const models: Record<string, unknown> = {};
  for (const { alias, backing } of publishedAliases(reg, spec.klass)) {
    models[alias] = { name: alias, modelID: reg.models[backing].id };
  }
  provider.models = models;
  config.providers = { [providerId]: provider };
  return `${JSON.stringify(config, null, 2)}\n`;
}
