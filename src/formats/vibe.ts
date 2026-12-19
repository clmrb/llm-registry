/**
 * Mistral Vibe config block ([[providers]]/[[models]] of vibe-config.toml).
 * The harness calls aliases, never a raw model id: every alias the class
 * publishes becomes a [[models]] entry behind one provider.
 *
 * Target options:
 *   provider       id of the provider entry in the generated block
 *   base_url      base URL of the provider or gateway
 *   api_key_env   name of the environment variable holding the key (api_key_env_var)
 *   active_model  required: the default model, an alias published for the class
 *
 * Usually a block target (block = true): llm-registry rewrites only the marker
 * delimited part of an otherwise manual file.
 */
import type { Registry, TargetSpec } from "../llm-registry.ts";
import { publishedAliases } from "../llm-registry.ts";

export function validate(reg: Registry, spec: TargetSpec, errors: string[]): void {
  const o = spec.options;
  if (typeof o.provider !== "string" || o.provider === "") {
    errors.push(`${spec.path}: provider: string expected`);
  }
  if (typeof o.base_url !== "string" || !/^https?:\/\//.test(o.base_url)) {
    errors.push(`${spec.path}: base_url: http(s) URL expected`);
  }
  if (typeof o.api_key_env !== "string" || o.api_key_env === "") {
    errors.push(`${spec.path}: api_key_env: non-empty string expected (the key variable name)`);
  }
  if (
    typeof o.active_model !== "string" ||
    !publishedAliases(reg, spec.klass).some(({ alias }) => alias === o.active_model)
  ) {
    errors.push(`${spec.path}: active_model: alias published for class ${spec.klass} expected`);
  }
}

export function render(reg: Registry, spec: TargetSpec): string {
  const o = spec.options;
  const published = publishedAliases(reg, spec.klass);
  const lines = [
    `active_model = "${o.active_model}"`,
    "",
    "[[providers]]",
    `name = "${o.provider}"`,
    `api_base = "${o.base_url}"`,
    `api_key_env_var = "${o.api_key_env}"`,
    `backend = "generic"`,
  ];
  for (const { alias } of published) {
    lines.push(
      "",
      "[[models]]",
      `name = "${alias}"`,
      `provider = "${o.provider}"`,
      `alias = "${alias}"`,
    );
  }
  return lines.join("\n");
}
