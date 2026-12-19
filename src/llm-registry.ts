#!/usr/bin/env node
/**
 * llm-registry: a single registry of LLM providers, models and roles that
 * generates and verifies the configs of gateways and agent harnesses.
 *
 * The registry file (default: registry.toml next to the invocation, override
 * with --registry) declares, in one place:
 *   - the ordered list of data classes, from least to most sensitive;
 *   - providers (OpenAI-compatible endpoints or "cli" subscriptions that no
 *     gateway ever serves), the name of the environment variable holding their
 *     key — never the key itself — and the data classes they admit;
 *   - models, with their family (a reviewer must not share the head model's
 *     family, differ_from) and capabilities;
 *   - roles: ordered fallback chains of model aliases;
 *   - [[target]] entries: which files to generate, in which format, for which
 *     data class.
 *
 * Usage:
 *   llm-registry [--registry <file>] regen     rewrite every generated target
 *   llm-registry [--registry <file>] check      verify targets are in sync with
 *                                               the registry; exit code 1 when
 *                                               a target is stale or the
 *                                               registry is invalid
 *   llm-registry [--registry <file>] resolve <role> [--class <name>]
 *                                               resolve a role for a data
 *                                               class as key=value lines
 *
 * Rules enforced everywhere:
 *   - a gateway of class N only serves links whose provider is kind = "openai"
 *     and admits N;
 *   - a provider of kind = "cli" is never served by a gateway;
 *   - a role's head never shares a family with the head of the role it must
 *     differ from (differ_from);
 *   - no secret value ever enters a generated file: providers name the
 *     environment variable that holds the key, gateways read it themselves.
 *
 * Never edit a generated target: change the registry, then regen.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseToml } from "./toml.ts";
import { validate as validateLitellm, render as renderLitellm } from "./formats/litellm.ts";
import { validate as validateBifrost, render as renderBifrost } from "./formats/bifrost.ts";
import { validate as validateOpencode, render as renderOpencode } from "./formats/opencode.ts";
import { validate as validateCodex, render as renderCodex } from "./formats/codex.ts";
import { validate as validateAider, render as renderAider } from "./formats/aider.ts";
import { validate as validateEnv, render as renderEnv } from "./formats/env.ts";
import { validate as validateJson, render as renderJson } from "./formats/json.ts";
import { validate as validateVibe, render as renderVibe } from "./formats/vibe.ts";
import { validate as validatePi, render as renderPi } from "./formats/pi.ts";

/** A model provider: an OpenAI-compatible endpoint, or a CLI subscription reached through its own tool. */
export interface Provider {
  kind: "openai" | "cli";
  /** OpenAI-compatible providers only. */
  base_url?: string;
  /** URL a gateway uses to reach the provider, when it differs from base_url (tunnels, container views). */
  gateway_base_url?: string;
  /** Name of the environment variable holding the provider key. Absent: no authentication. */
  api_key_env?: string;
  /** Model prefix for the LiteLLM format (LiteLLM routes "prefix/model"). */
  litellm_prefix: string;
  data_classes: string[];
  /** Request timeout in seconds, passed to gateways when set. */
  timeout?: number;
}

/** A model served by a provider, addressed by its registry alias (the key under `models`). */
export interface Model {
  provider: string;
  id: string;
  capabilities: string[];
  family: string;
  reasoning?: boolean;
}

/** A role (executor, reviewer…): an ordered chain of model aliases, the first admissible one runs. */
export interface Role {
  chain: string[];
  differ_from?: string;
}

/** Name of an output format a target can be generated in. */
export type FormatName = "litellm" | "bifrost" | "opencode" | "codex" | "aider" | "env" | "json" | "vibe" | "pi";

/** One generated file: where it goes, its format, the data class it serves and its format options. */
export interface TargetSpec {
  path: string;
  format: FormatName;
  /** Data class this target is generated for. */
  klass: string;
  /** true: the target is a marker-delimited block inside an otherwise manual file. */
  block: boolean;
  /** Format-specific options, validated by the format. */
  options: Record<string, unknown>;
}

/** A parsed and validated registry: providers, models, roles and the targets to generate. */
export interface Registry {
  /** Ordered data class names, from least to most sensitive. */
  dataClasses: string[];
  providers: Record<string, Provider>;
  models: Record<string, Model>;
  roles: Record<string, Role>;
  targets: TargetSpec[];
}

interface Format {
  validate(reg: Registry, spec: TargetSpec, errors: string[]): void;
  render(reg: Registry, spec: TargetSpec): string;
}

/** The output formats, each with its validation (appends errors) and its renderer (returns the file content). */
export const FORMATS: Record<FormatName, Format> = {
  litellm: { validate: validateLitellm, render: renderLitellm },
  bifrost: { validate: validateBifrost, render: renderBifrost },
  opencode: { validate: validateOpencode, render: renderOpencode },
  codex: { validate: validateCodex, render: renderCodex },
  aider: { validate: validateAider, render: renderAider },
  env: { validate: validateEnv, render: renderEnv },
  json: { validate: validateJson, render: renderJson },
  vibe: { validate: validateVibe, render: renderVibe },
  pi: { validate: validatePi, render: renderPi },
};

/** The command shown in generated files to regenerate them. */
export const REGEN_CMD = "llm-registry regen";
/** First line of a generated block inside a file that is otherwise written by hand. */
export const MARK_BEGIN = `# >>> llm-registry: generated block — do not edit, regenerate with ${REGEN_CMD}`;
/** Last line of a generated block inside a file that is otherwise written by hand. */
export const MARK_END = "# <<< llm-registry: end of generated block";
/** Header comment written at the top of fully generated files. */
export const GENERATED = `generated by llm-registry — do not edit, regenerate with ${REGEN_CMD}`;

function str(v: unknown, where: string, errors: string[]): string | null {
  if (typeof v !== "string" || v === "") {
    errors.push(`${where}: string expected`);
    return null;
  }
  return v;
}

function strArray(v: unknown, where: string, errors: string[]): string[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== "string" || x === "")) {
    errors.push(`${where}: non-empty array of strings expected`);
    return null;
  }
  return v as string[];
}

function table(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Parse and validate a registry. Every error is fatal: check and regen refuse an invalid registry. */
export function parseRegistry(src: string): Registry {
  const raw = parseToml(src) as Record<string, unknown>;
  const errors: string[] = [];
  const dataClasses = strArray(raw.data_classes, "data_classes", errors);
  if (dataClasses !== null && new Set(dataClasses).size !== dataClasses.length) {
    errors.push("data_classes: duplicate class name");
  }

  const providers: Record<string, Provider> = {};
  for (const [name, p0] of Object.entries(table(raw.providers))) {
    const p = table(p0);
    const where = `providers.${name}`;
    const kind = p.kind;
    if (kind !== "openai" && kind !== "cli") {
      errors.push(`${where}.kind: "openai" or "cli" expected`);
      continue;
    }
    const classes = strArray(p.data_classes, `${where}.data_classes`, errors)?.filter((c) => {
      if (dataClasses !== null && !dataClasses.includes(c)) {
        errors.push(`${where}.data_classes: unknown class "${c}"`);
        return false;
      }
      return true;
    });
    if (classes === undefined || classes === null) continue;
    const provider: Provider = { kind, data_classes: classes, litellm_prefix: "openai" };
    if (typeof p.timeout === "number") {
      if (p.timeout <= 0) errors.push(`${where}.timeout: positive number expected`);
      else provider.timeout = p.timeout;
    }
    if (p.api_key_env !== undefined) {
      const keyEnv = str(p.api_key_env, `${where}.api_key_env`, errors);
      if (keyEnv !== null) provider.api_key_env = keyEnv;
    }
    if (kind === "openai") {
      const baseUrl = str(p.base_url, `${where}.base_url`, errors);
      if (baseUrl !== null) {
        if (!/^https?:\/\//.test(baseUrl)) errors.push(`${where}.base_url: http(s) URL expected`);
        provider.base_url = baseUrl;
      }
      if (p.gateway_base_url !== undefined) {
        const gwUrl = str(p.gateway_base_url, `${where}.gateway_base_url`, errors);
        if (gwUrl !== null) {
          if (!/^https?:\/\//.test(gwUrl)) errors.push(`${where}.gateway_base_url: http(s) URL expected`);
          provider.gateway_base_url = gwUrl;
        }
      }
      if (p.litellm_prefix !== undefined) {
        const prefix = str(p.litellm_prefix, `${where}.litellm_prefix`, errors);
        if (prefix !== null) provider.litellm_prefix = prefix;
      }
    }
    providers[name] = provider;
  }

  const models: Record<string, Model> = {};
  for (const [alias, m0] of Object.entries(table(raw.models))) {
    const m = table(m0);
    const where = `models.${alias}`;
    const providerName = str(m.provider, `${where}.provider`, errors);
    if (providerName !== null && !(providerName in providers)) {
      errors.push(`${where}.provider: unknown provider "${providerName}"`);
    }
    const id = str(m.id, `${where}.id`, errors);
    const capabilities = strArray(m.capabilities, `${where}.capabilities`, errors);
    const family = str(m.family, `${where}.family`, errors);
    if (providerName === null || id === null || capabilities === null || family === null) continue;
    const model: Model = { provider: providerName, id, capabilities, family };
    if (m.reasoning !== undefined) {
      if (typeof m.reasoning !== "boolean") errors.push(`${where}.reasoning: boolean expected`);
      else model.reasoning = m.reasoning;
    }
    models[alias] = model;
  }

  const roles: Record<string, Role> = {};
  for (const [name, r0] of Object.entries(table(raw.roles))) {
    const r = table(r0);
    const where = `roles.${name}`;
    const chain = strArray(r.chain, `${where}.chain`, errors);
    if (chain === null) continue;
    for (const link of chain) {
      if (!(link in models)) errors.push(`${where}.chain: unknown model alias "${link}"`);
    }
    const role: Role = { chain };
    if (r.differ_from !== undefined) {
      const other = str(r.differ_from, `${where}.differ_from`, errors);
      if (other !== null) {
        if (!(other in table(raw.roles))) errors.push(`${where}.differ_from: unknown role "${other}"`);
        role.differ_from = other;
      }
    }
    roles[name] = role;
  }

  // A reviewer that shares the head model's family is no independent reviewer.
  for (const [name, role] of Object.entries(roles)) {
    if (role.differ_from === undefined) continue;
    const other = roles[role.differ_from];
    if (other === undefined) continue; // already reported above
    const head = models[role.chain[0]];
    const otherHead = models[other.chain[0]];
    if (head !== undefined && otherHead !== undefined && head.family === otherHead.family) {
      errors.push(
        `roles.${name}: head "${role.chain[0]}" (family ${head.family}) shares a family with the head of ` +
          `roles.${role.differ_from} "${other.chain[0]}" (differ_from)`,
      );
    }
  }

  const targets: TargetSpec[] = [];
  const rawTargets = raw.target;
  if (rawTargets !== undefined && !Array.isArray(rawTargets)) {
    errors.push("target: array of tables expected");
  } else if (Array.isArray(rawTargets)) {
    rawTargets.forEach((t0, i) => {
      const t = table(t0);
      const where = `target[${i}]`;
      const path = str(t.path, `${where}.path`, errors);
      if (path !== null && (isAbsolute(path) || path.includes(".."))) {
        errors.push(`${where}.path: relative path inside the registry directory expected`);
      }
      const format = str(t.format, `${where}.format`, errors);
      if (format !== null && !(format in FORMATS)) {
        errors.push(`${where}.format: unknown format "${format}" (known: ${Object.keys(FORMATS).join(", ")})`);
      }
      const klass = str(t.class, `${where}.class`, errors);
      if (klass !== null && dataClasses !== null && !dataClasses.includes(klass)) {
        errors.push(`${where}.class: unknown class "${klass}"`);
      }
      if (path === null || format === null || klass === null) return;
      const spec: TargetSpec = {
        path,
        format: format as FormatName,
        klass,
        block: t.block === true,
        // Format options live flat on the [[target]] table (class, block and the
        // core keys above are simply not format options).
        options: t,
      };
      targets.push(spec);
      if (format in FORMATS) FORMATS[format as FormatName].validate({ dataClasses: dataClasses ?? [], providers, models, roles, targets }, spec, errors);
    });
  }

  if (errors.length > 0) throw new Error(`invalid registry:\n- ${errors.join("\n- ")}`);
  return { dataClasses: dataClasses ?? [], providers, models, roles, targets };
}

/** Chain links a gateway of class klass can serve (provider kind "openai" admitting klass). */
export function servableLinks(reg: Registry, role: Role, klass: string): string[] {
  return role.chain.filter((alias) => {
    const m = reg.models[alias];
    const p = reg.providers[m?.provider];
    return p !== undefined && p.kind === "openai" && p.data_classes.includes(klass);
  });
}

/** Direct model aliases served by a gateway of class klass, in registry order. */
export function admittedModels(reg: Registry, klass: string): string[] {
  return Object.keys(reg.models).filter((alias) => {
    const p = reg.providers[reg.models[alias].provider];
    return p.kind === "openai" && p.data_classes.includes(klass);
  });
}

/** Aliases published by a gateway of class klass: roles first, then direct model aliases. */
export function publishedAliases(reg: Registry, klass: string): { alias: string; backing: string }[] {
  const out: { alias: string; backing: string }[] = [];
  for (const [name, role] of Object.entries(reg.roles)) {
    const links = servableLinks(reg, role, klass);
    if (links.length > 0) out.push({ alias: name, backing: links[0] });
  }
  for (const alias of admittedModels(reg, klass)) out.push({ alias, backing: alias });
  return out;
}

/** The URL a gateway uses to reach a provider (gateway_base_url overrides base_url, e.g. tunnels). */
export function gatewayUrl(p: Provider): string {
  return p.gateway_base_url ?? p.base_url ?? "";
}

/** The outcome of resolving a role for a data class: the head link, the model id and the admissible links. */
export interface ResolvedRole {
  role: string;
  klass: string;
  /** Registry alias of the head link actually run. */
  head: string;
  /** The model id the provider or gateway answers to. */
  model: string;
  provider: string;
  provider_kind: "openai" | "cli";
  chain: string[];
  /** Links of the chain admissible for klass, in chain order. */
  admitted: string[];
}

/** Resolve a role for a data class: the first chain link whose provider admits the class. */
export function resolveRole(reg: Registry, role: string, klass: string): ResolvedRole {
  const r = reg.roles[role];
  if (r === undefined) {
    throw new Error(`unknown role "${role}" (known roles: ${Object.keys(reg.roles).join(", ")})`);
  }
  if (!reg.dataClasses.includes(klass)) {
    throw new Error(`unknown class "${klass}" (declared: ${reg.dataClasses.join(", ")})`);
  }
  const admitted = r.chain.filter((alias) => reg.providers[reg.models[alias]?.provider]?.data_classes.includes(klass));
  if (admitted.length === 0) {
    throw new Error(`roles.${role}: no link of chain ${r.chain.join(" -> ")} admits ${klass}`);
  }
  const head = admitted[0];
  const provider = reg.models[head].provider;
  return {
    role,
    klass,
    head,
    model: reg.models[head].id,
    provider,
    provider_kind: reg.providers[provider].kind,
    chain: r.chain,
    admitted,
  };
}

/** Render one target from the registry (the registry is expected to be valid). */
export function renderTarget(reg: Registry, spec: TargetSpec): string {
  return FORMATS[spec.format].render(reg, spec);
}

/** Stale targets: compare every target on disk with the content expected from the registry. */
export function syncErrors(reg: Registry, read: (path: string) => string | null): string[] {
  const errors: string[] = [];
  for (const spec of reg.targets) {
    const current = read(spec.path);
    if (current === null) {
      errors.push(`${spec.path}: target missing — run "${REGEN_CMD}"`);
      continue;
    }
    const expected = renderTarget(reg, spec);
    if (spec.block) {
      const begin = current.indexOf(MARK_BEGIN);
      const end = current.indexOf(MARK_END);
      if (begin < 0 || end < 0 || end < begin) {
        errors.push(`${spec.path}: llm-registry markers missing or reversed`);
        continue;
      }
      if (current.slice(begin + MARK_BEGIN.length, end) !== `\n${expected}\n`) {
        errors.push(`${spec.path}: block not in sync with the registry — run "${REGEN_CMD}"`);
      }
    } else if (current !== expected) {
      errors.push(`${spec.path}: not in sync with the registry — run "${REGEN_CMD}"`);
    }
  }
  return errors;
}

/** Rewrite the generated block of a marker-delimited file, leaving the rest untouched. */
export function spliceBlock(current: string, content: string, path: string): string {
  const begin = current.indexOf(MARK_BEGIN);
  const end = current.indexOf(MARK_END);
  if (begin < 0 || end < 0 || end < begin) {
    throw new Error(`${path}: llm-registry markers missing — regen cannot insert the block`);
  }
  return current.slice(0, begin + MARK_BEGIN.length) + `\n${content}\n` + current.slice(end);
}

/** First regen of a marker-block target: the file itself starts as markers plus content. */
export function bootstrapBlock(content: string): string {
  return `${MARK_BEGIN}\n${content}\n${MARK_END}\n`;
}

const USAGE = `Usage:
  llm-registry [--registry <file>] regen    rewrite every generated target
  llm-registry [--registry <file>] check   verify targets are in sync (exit code 1 when not)
  llm-registry [--registry <file>] resolve <role> [--class <name>]
                                           resolve a role for a data class (key=value lines:
                                           role, class, head, model, provider, provider_kind,
                                           chain, admitted); default class: the first declared`;

/** Entry point: regen writes, check compares, resolve makes a role runnable.
 * Invalid registry: exit code 1 in every case. Bad usage: exit code 2. */
export function main(argv: string[], registryPath: string): number {
  if (argv.length === 0) {
    console.error(USAGE);
    return 2;
  }
  let registryFile = registryPath;
  let rest = argv;
  if (argv[0] === "--registry") {
    if (argv.length < 2) {
      console.error(USAGE);
      return 2;
    }
    registryFile = argv[1];
    rest = argv.slice(2);
  }
  if (rest.length === 0 || !["regen", "check", "resolve"].includes(rest[0])) {
    console.error(USAGE);
    return 2;
  }
  const root = dirname(realpathSync(registryFile));
  let reg: Registry;
  try {
    reg = parseRegistry(readFileSync(registryFile, "utf8"));
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
  if (rest[0] === "resolve") {
    let role = "";
    let klass = reg.dataClasses[0];
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === "--class" && rest[i + 1] !== undefined) {
        klass = rest[++i];
      } else if (rest[i].includes("=")) {
        const [k, v] = rest[i].split("=", 2);
        if (k === "--class" && v !== undefined) klass = v;
        else {
          console.error(USAGE);
          return 2;
        }
      } else if (role === "" && !rest[i].startsWith("--")) {
        role = rest[i];
      } else {
        console.error(USAGE);
        return 2;
      }
    }
    if (role === "") {
      console.error(USAGE);
      return 2;
    }
    try {
      const res = resolveRole(reg, role, klass);
      console.log(
        [
          `role=${res.role}`,
          `class=${res.klass}`,
          `head=${res.head}`,
          `model=${res.model}`,
          `provider=${res.provider}`,
          `provider_kind=${res.provider_kind}`,
          `chain=${res.chain.join(",")}`,
          `admitted=${res.admitted.join(",")}`,
        ].join("\n"),
      );
    } catch (e) {
      console.error((e as Error).message);
      return 1;
    }
    return 0;
  }
  if (rest.length !== 1) {
    console.error(USAGE);
    return 2;
  }
  const read = (path: string): string | null => {
    const p = join(root, path);
    if (!existsSync(p)) return null;
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  };
  if (rest[0] === "check") {
    const errors = syncErrors(reg, read);
    for (const e of errors) console.log(e);
    console.log(
      errors.length === 0
        ? `in sync: ${reg.targets.length} target(s) up to date with the registry`
        : `${errors.length} target(s) stale`,
    );
    return errors.length === 0 ? 0 : 1;
  }
  for (const spec of reg.targets) {
    const p = join(root, spec.path);
    const content = renderTarget(reg, spec);
    // Target files may sit in a directory that does not exist yet on a fresh checkout.
    mkdirSync(dirname(p), { recursive: true });
    const existing = read(spec.path);
    if (spec.block && existing !== null) {
      writeFileSync(p, spliceBlock(existing, content, spec.path));
    } else if (spec.block) {
      writeFileSync(p, bootstrapBlock(content));
    } else {
      writeFileSync(p, content);
    }
    console.log(`${spec.block ? "block generated" : "generated"}: ${spec.path}`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const file = process.argv[2] === "--registry" ? process.argv[3] : "registry.toml";
  if (file === undefined) {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    process.exitCode = main(process.argv.slice(2), file);
  }
}
