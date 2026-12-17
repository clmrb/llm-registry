/**
 * Neutral .env output, one file per role: the base URL, the model and the NAME
 * of the environment variable holding the key — never the key itself. Any tool
 * or script can consume these three facts without knowing a gateway or harness.
 *
 * Target options:
 *   role   required: the role to make runnable (its head link resolves the values)
 */
import type { Registry, TargetSpec } from "../llm-registry.ts";
import { GENERATED, gatewayUrl, resolveRole } from "../llm-registry.ts";

export function validate(reg: Registry, spec: TargetSpec, errors: string[]): void {
  const o = spec.options;
  if (typeof o.role !== "string" || !(o.role in reg.roles)) {
    errors.push(`${spec.path}: role: role declared in the registry expected`);
  }
}

export function render(reg: Registry, spec: TargetSpec): string {
  const res = resolveRole(reg, spec.options.role as string, spec.klass);
  const provider = reg.providers[res.provider];
  const lines = [`# ${GENERATED}.`];
  lines.push(`LLM_BASE_URL=${gatewayUrl(provider)}`, `LLM_MODEL=${res.model}`);
  if (provider.api_key_env !== undefined) lines.push(`LLM_API_KEY_VAR=${provider.api_key_env}`);
  return lines.join("\n") + "\n";
}
