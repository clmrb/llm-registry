/**
 * Neutral JSON output, one file per role: the base URL, the model and the NAME
 * of the environment variable holding the key — never the key itself. JSON so
 * non-shell tooling can consume a role without parsing a .env file.
 *
 * Target options:
 *   role   required: the role to make runnable (its head link resolves the values)
 */
import type { Registry, TargetSpec } from "../llm-registry.ts";
import { gatewayUrl, resolveRole } from "../llm-registry.ts";

export function validate(reg: Registry, spec: TargetSpec, errors: string[]): void {
  const o = spec.options;
  if (typeof o.role !== "string" || !(o.role in reg.roles)) {
    errors.push(`${spec.path}: role: role declared in the registry expected`);
  }
}

export function render(reg: Registry, spec: TargetSpec): string {
  const res = resolveRole(reg, spec.options.role as string, spec.klass);
  const provider = reg.providers[res.provider];
  const out: Record<string, unknown> = {
    role: res.role,
    class: res.klass,
    base_url: gatewayUrl(provider),
    model: res.model,
  };
  if (provider.api_key_env !== undefined) out.api_key_var = provider.api_key_env;
  return `${JSON.stringify(out, null, 2)}\n`;
}
