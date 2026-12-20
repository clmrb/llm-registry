/**
 * Codex CLI config (~/.codex/config.toml). A custom model provider pointing at
 * a base URL (usually a class gateway) plus the default model to use.
 *
 * Target options:
 *   provider     id of the model provider (reserved ids: openai, ollama, lmstudio, amazon-bedrock, gcp)
 *   base_url     base URL of the provider or gateway
 *   api_key_env  optional: name of the environment variable holding the key
 *   model        optional: default model, an alias published for the class
 *
 * The key never appears: env_key names the variable, Codex reads it itself.
 * wire_api is "chat": role aliases are OpenAI chat-completion routes.
 */
import type { Registry, TargetSpec } from "../llm-registry.ts";
import { GENERATED, publishedAliases } from "../llm-registry.ts";

export function validate(reg: Registry, spec: TargetSpec, errors: string[]): void {
  const o = spec.options;
  if (typeof o.provider !== "string" || o.provider === "") {
    errors.push(`${spec.path}: provider: string expected (the model_providers id)`);
  } else if (
    ["openai", "ollama", "lmstudio", "amazon-bedrock", "amazon-bedrock-runtime", "gcp"].includes(
      o.provider,
    )
  ) {
    errors.push(`${spec.path}: provider: "${o.provider}" is reserved by Codex, pick another id`);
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

export function render(_reg: Registry, spec: TargetSpec): string {
  const o = spec.options;
  const provider = o.provider as string;
  const lines = [
    `# ${GENERATED}.`,
    "# Provider keys stay in the environment (env_key names the variable).",
  ];
  if (typeof o.model === "string") {
    lines.push(`model = "${o.model}"`, `model_provider = "${provider}"`, "");
  }
  lines.push(`[model_providers.${provider}]`, `name = "${provider}"`, `base_url = "${o.base_url}"`);
  if (typeof o.api_key_env === "string") lines.push(`env_key = "${o.api_key_env}"`);
  lines.push(`wire_api = "chat"`);
  return `${lines.join("\n")}\n`;
}
