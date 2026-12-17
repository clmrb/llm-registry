/**
 * pi models.json: the models list of the pi agent harness (and its forks).
 * The harness reaches every alias the class publishes through one provider or
 * gateway, with the reasoning flag carried from the backing model.
 *
 * Target options:
 *   provider      id of the provider entry in the generated file
 *   base_url      base URL of the provider or gateway
 *   api_key_env   name of the environment variable holding the key (apiKey)
 */
import type { Registry, TargetSpec } from "../llm-registry.ts";
import { GENERATED, publishedAliases } from "../llm-registry.ts";

export function validate(_reg: Registry, spec: TargetSpec, errors: string[]): void {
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
}

export function render(reg: Registry, spec: TargetSpec): string {
  const o = spec.options;
  const models = publishedAliases(reg, spec.klass).map(({ alias, backing }) => ({
    id: alias,
    name: alias,
    reasoning: reg.models[backing].reasoning === true,
  }));
  return (
    JSON.stringify(
      {
        _generated: GENERATED,
        providers: {
          [o.provider as string]: {
            baseUrl: o.base_url,
            api: "openai-completions",
            apiKey: o.api_key_env,
            models,
          },
        },
      },
      null,
      2,
    ) + "\n"
  );
}
