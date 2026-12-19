/**
 * Bifrost gateway config (config.json). A class N gateway serves only providers
 * of kind "openai" that admit N; a kind "cli" provider never appears here.
 *
 * Target options:
 *   class              (from the target) data class of the gateway
 *   exclude_providers  optional: providers this gateway never serves
 *
 * Keys never appear: each provider key names the environment variable
 * (value "env.<VAR>"), Bifrost reads it itself. Keyless endpoints get the
 * literal "none". Role aliases resolve to their head model through the
 * per-key "aliases" map (docs.getbifrost.ai, Aliasing Models).
 */
import type { Registry, TargetSpec } from "../llm-registry.ts";
import { admittedModels, gatewayUrl, publishedAliases } from "../llm-registry.ts";

export function validate(_reg: Registry, spec: TargetSpec, errors: string[]): void {
  const o = spec.options;
  if (o.exclude_providers !== undefined && !Array.isArray(o.exclude_providers)) {
    errors.push(`${spec.path}: exclude_providers: array of provider names expected`);
  }
  if (Array.isArray(o.exclude_providers)) {
    for (const name of o.exclude_providers) {
      if (typeof name !== "string" || !(name in _reg.providers)) {
        errors.push(`${spec.path}: exclude_providers: unknown provider "${String(name)}"`);
      }
    }
  }
}

export function render(reg: Registry, spec: TargetSpec): string {
  const excluded = new Set(
    Array.isArray(spec.options.exclude_providers)
      ? (spec.options.exclude_providers as unknown[]).filter(
          (x): x is string => typeof x === "string",
        )
      : [],
  );
  const klassProviders: Record<string, unknown> = {};
  for (const alias of admittedModels(reg, spec.klass)) {
    const providerName = reg.models[alias].provider;
    if (excluded.has(providerName) || providerName in klassProviders) continue;
    const p = reg.providers[providerName];
    const provider: Record<string, unknown> = {
      network_config: { base_url: gatewayUrl(p) },
      custom_provider_config: {
        base_provider_type: "openai",
        allowed_requests: { chat_completion: true, chat_completion_stream: true },
      },
    };
    const aliases: Record<string, string> = {};
    for (const { alias, backing } of publishedAliases(reg, spec.klass)) {
      if (reg.models[backing].provider !== providerName) continue;
      aliases[alias] = reg.models[backing].id;
    }
    provider.keys = [
      {
        name: "default",
        value: p.api_key_env === undefined ? "none" : `env.${p.api_key_env}`,
        models: ["*"],
        aliases,
      },
    ];
    if (p.timeout !== undefined)
      (provider.network_config as Record<string, unknown>).default_request_timeout_in_seconds =
        p.timeout;
    klassProviders[providerName] = provider;
  }
  return JSON.stringify({ providers: klassProviders }, null, 2) + "\n";
}
