/**
 * LiteLLM gateway config (YAML). A class N gateway serves only providers of
 * kind "openai" that admit N; a kind "cli" provider never appears here.
 *
 * Target options:
 *   class              (from the target) data class of the gateway
 *   fallbacks          optional, default false: emit router fallbacks from role chains
 *   exclude_providers  optional: providers this gateway never serves
 *   router             optional: raw router_settings lines
 *   master_key_env     optional, default LITELLM_MASTER_KEY: env var holding the master key
 *   model_info_refresh optional, default false: keep LiteLLM's periodic GET <api_base>/v1/models
 *                      on every OpenAI-compatible deployment (startup, then every 300 s), which
 *                      learns token limits but wakes on-demand servers
 *   header             optional: extra comment lines under the generated line
 *
 * Keys never appear: providers name their env var, LiteLLM reads os.environ/<VAR>.
 */
import type { Provider, Registry, TargetSpec } from "../llm-registry.ts";
import { admittedModels, GENERATED, gatewayUrl, servableLinks } from "../llm-registry.ts";

interface LitellmOptions {
  fallbacks: boolean;
  excludeProviders: string[];
  router: string[];
  masterKeyEnv: string;
  header: string[];
  modelInfoRefresh: boolean;
}

function options(spec: TargetSpec): LitellmOptions {
  const o = spec.options;
  const exclude = Array.isArray(o.exclude_providers)
    ? (o.exclude_providers as unknown[]).filter((x): x is string => typeof x === "string")
    : [];
  const router = Array.isArray(o.router)
    ? (o.router as unknown[]).filter((x): x is string => typeof x === "string")
    : [];
  const header = Array.isArray(o.header)
    ? (o.header as unknown[]).filter((x): x is string => typeof x === "string")
    : [];
  const masterKeyEnv =
    typeof o.master_key_env === "string" && o.master_key_env !== ""
      ? o.master_key_env
      : "LITELLM_MASTER_KEY";
  return {
    fallbacks: o.fallbacks === true,
    excludeProviders: exclude,
    router,
    masterKeyEnv,
    header,
    modelInfoRefresh: o.model_info_refresh === true,
  };
}

export function validate(reg: Registry, spec: TargetSpec, errors: string[]): void {
  const o = spec.options;
  if (o.exclude_providers !== undefined && !Array.isArray(o.exclude_providers)) {
    errors.push(`${spec.path}: exclude_providers: array of provider names expected`);
  }
  if (o.router !== undefined && !Array.isArray(o.router)) {
    errors.push(`${spec.path}: router: array of strings expected`);
  }
  if (o.header !== undefined && !Array.isArray(o.header)) {
    errors.push(`${spec.path}: header: array of strings expected`);
  }
  if (typeof o.master_key_env !== "undefined" && typeof o.master_key_env !== "string") {
    errors.push(`${spec.path}: master_key_env: string expected`);
  }
  if (o.model_info_refresh !== undefined && typeof o.model_info_refresh !== "boolean") {
    errors.push(`${spec.path}: model_info_refresh: boolean expected`);
  }
  for (const name of options(spec).excludeProviders) {
    if (!(name in reg.providers))
      errors.push(`${spec.path}: exclude_providers: unknown provider "${name}"`);
  }
}

function entry(modelName: string, reg: Registry, backing: string, provider: Provider): string[] {
  const m = reg.models[backing];
  const lines = [
    `  - model_name: ${modelName}`,
    "    litellm_params:",
    `      model: ${provider.litellm_prefix}/${m.id}`,
  ];
  if (provider.api_key_env === undefined) {
    // Keyless endpoint: LiteLLM still requires a value, and the gateway sees the URL the client never sees.
    lines.push(`      api_base: ${gatewayUrl(provider)}`, `      api_key: "none"`);
  } else {
    // Generic OpenAI-compatible prefix: LiteLLM needs the endpoint URL (gateway view when set).
    if (provider.litellm_prefix === "openai") lines.push(`      api_base: ${gatewayUrl(provider)}`);
    lines.push(`      api_key: os.environ/${provider.api_key_env}`);
  }
  if (provider.timeout !== undefined) lines.push(`      timeout: ${provider.timeout}`);
  return lines;
}

export function render(reg: Registry, spec: TargetSpec): string {
  const o = options(spec);
  const lines: string[] = [`# ${GENERATED}.`];
  for (const h of o.header) lines.push(`# ${h}`);
  lines.push("model_list:");
  const excluded = new Set(o.excludeProviders);
  const served = (alias: string): boolean => !excluded.has(reg.models[alias]?.provider ?? "");
  // The full chain appears as a comment on every role: any registry change (even a
  // kind "cli" link, never served here) shows up in targets and fails check.
  for (const [name, role] of Object.entries(reg.roles)) {
    const links = servableLinks(reg, role, spec.klass).filter(served);
    if (links.length === 0) continue;
    lines.push(
      `  # ${name} : chain ${role.chain.join(" -> ")} ; admitted ${spec.klass}: ${links.join(" -> ")}`,
    );
    lines.push(...entry(name, reg, links[0], reg.providers[reg.models[links[0]].provider]));
  }
  for (const alias of admittedModels(reg, spec.klass).filter(served)) {
    lines.push(...entry(alias, reg, alias, reg.providers[reg.models[alias].provider]));
  }
  lines.push("", "router_settings:");
  if (o.fallbacks) {
    const fallbackLines = Object.entries(reg.roles)
      .map(([name, role]) => [name, servableLinks(reg, role, spec.klass).filter(served)] as const)
      .filter(([, links]) => links.length > 1)
      .map(([name, links]) => `    - ${name}: [${links.slice(1).join(", ")}]`);
    if (fallbackLines.length > 0) lines.push("  fallbacks:", ...fallbackLines);
  }
  for (const l of o.router) lines.push(`  ${l}`);
  lines.push("", "litellm_settings:", "  drop_params: true", "  telemetry: false");
  lines.push("", "general_settings:", `  master_key: os.environ/${o.masterKeyEnv}`);
  if (!o.modelInfoRefresh) lines.push("  disable_model_info_refresh: true");
  return `${lines.join("\n")}\n`;
}
