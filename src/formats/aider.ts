/**
 * Aider config (.aider.conf.yml fragment). Aider reaches any OpenAI-compatible
 * endpoint with OPENAI_API_BASE and --model openai/<id>; the fragment pins both
 * for one role, resolved at the target's data class.
 *
 * Target options:
 *   role   required: the role to make runnable (its head link resolves the model and URL)
 *
 * The key never appears: the generated comment names the environment variable
 * that must hold it; Aider reads OPENAI_API_KEY.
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
  if (provider.api_key_env === undefined) {
    lines.push("# The endpoint needs no key.");
  } else {
    lines.push(
      `# Set the key first (never commit it): export OPENAI_API_KEY="\${${provider.api_key_env}}"`,
    );
  }
  lines.push(`model: openai/${res.model}`, `openai-api-base: ${gatewayUrl(provider)}`);
  return `${lines.join("\n")}\n`;
}
