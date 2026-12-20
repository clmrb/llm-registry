#!/usr/bin/env node
/**
 * llm-registry: a single registry of data classification, LLM providers,
 * models, roles and project context that generates and verifies the configs
 * of gateways and agent harnesses.
 *
 * The registry file (default: registry.toml next to the invocation, override
 * with --registry; base directory for linked files and targets defaults to the
 * registry directory, override with --root) declares, in one place:
 *   - data classification (inline or referenced `classification.toml`):
 *     ordered sensitivity classes, mandatory blocked class(es), path glob
 *     rules, and text/keyword matchers;
 *   - providers (OpenAI-compatible endpoints or "cli" subscriptions that no
 *     gateway ever serves), the name of the environment variable holding their
 *     key — never the key itself — and the data classes they admit (including
 *     optional `interactive_only_classes`);
 *   - models, with their family (a reviewer must not share the head model's
 *     family, `differ_from`), capabilities, and declarative metadata
 *     (`context_window`, `warnings`, `thinking`, `harness_notes`);
 *   - roles: ordered fallback chains of model aliases;
 *   - optional project context (inline `[context]` or referenced `context.toml`):
 *     delegation preambles, default prompts, instructions file, worktree
 *     directories and labels;
 *   - `[[target]]` entries: which files to generate, in which format, for which
 *     data class.
 *
 * Usage:
 *   llm-registry [--registry <file>] [--root <dir>] regen
 *   llm-registry [--registry <file>] [--root <dir>] check
 *   llm-registry [--registry <file>] [--root <dir>] resolve <role> [--class <name>] [--mode interactive|non-interactive] [--kind openai|cli] [--skip-provider <name>[,<name>]]
 *   llm-registry [--registry <file>] [--root <dir>] classify (--path <p>... | --text <t>)
 *   llm-registry [--registry <file>] [--root <dir>] context (preamble <role> [--class <name>] [--mode ...] [--kind ...] [--skip-provider ...] | default-prompt | instructions-file | worktree-dir [--base <dir>] | ephemeral-worktree-dir [--base <dir>] | label <key>)
 *   llm-registry [--registry <file>] [--root <dir>] classes [--usable]
 *
 * Never edit a generated target: change the registry, then regen.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type ClassificationParseOptions,
  compileGlob,
  DataClassDef,
  type DataClassDefInit,
  DataClassification,
  normalizeText,
  PathRule,
} from "./classification.ts";
import { ProjectContext, type ProjectContextInit, type RelativeFileReader } from "./context.ts";
import {
  type ExecutionMode,
  Model,
  type ModelInit,
  Provider,
  type ProviderInit,
  Role,
  type RoleInit,
} from "./entities.ts";
import { render as renderAider, validate as validateAider } from "./formats/aider.ts";
import { render as renderBifrost, validate as validateBifrost } from "./formats/bifrost.ts";
import { render as renderCodex, validate as validateCodex } from "./formats/codex.ts";
import { render as renderEnv, validate as validateEnv } from "./formats/env.ts";
import { render as renderJson, validate as validateJson } from "./formats/json.ts";
import { render as renderLitellm, validate as validateLitellm } from "./formats/litellm.ts";
import { render as renderOpencode, validate as validateOpencode } from "./formats/opencode.ts";
import { render as renderPi, validate as validatePi } from "./formats/pi.ts";
import { render as renderVibe, validate as validateVibe } from "./formats/vibe.ts";
import { parseToml } from "./toml.ts";

export {
  type ClassificationParseOptions,
  compileGlob,
  DataClassDef,
  type DataClassDefInit,
  DataClassification,
  type ExecutionMode,
  Model,
  type ModelInit,
  normalizeText,
  PathRule,
  ProjectContext,
  type ProjectContextInit,
  Provider,
  type ProviderInit,
  type RelativeFileReader,
  Role,
  type RoleInit,
};

/** Name of an output format a target can be generated in. */
export type FormatName =
  "litellm" | "bifrost" | "opencode" | "codex" | "aider" | "env" | "json" | "vibe" | "pi";

/** One generated file: where it goes, its format, the data class it serves and its format options. */
export interface TargetSpec {
  /** Output path relative to the registry's base directory. */
  path: string;
  /** Output format name. */
  format: FormatName;
  /** Data class this target is generated for. */
  klass: string;
  /** true: the target is a marker-delimited block inside an otherwise manual file. */
  block: boolean;
  /** Format-specific options, validated by the format. */
  options: Record<string, unknown>;
  /**
   * Base URL of the OpenAI-compatible API the generated gateway serves (e.g. `http://host:4000/v1`);
   * clients append the route (`/chat/completions`, `/responses`, …).
   */
  endpoint?: string;
  /** Path to a key file (never the key itself). */
  keyFile?: string;
}

/** One alias published by a gateway of a given class, with the backing model alias. */
export interface PublishedAlias {
  /** Public alias exposed by the gateway (role name or direct model alias). */
  alias: string;
  /** Registry alias of the backing model. */
  backing: string;
}

/** Structural contract of a parsed registry, implemented by {@link LlmRegistry}. */
export interface Registry {
  /** Ordered data class names, from least to most sensitive. */
  dataClasses: string[];
  /** Providers indexed by registry name. */
  providers: Record<string, Provider>;
  /** Models indexed by registry alias. */
  models: Record<string, Model>;
  /** Roles indexed by role name. */
  roles: Record<string, Role>;
  /** Generated targets declared in the registry. */
  targets: TargetSpec[];
}

/** Contract implemented by each target output format. */
export interface TargetFormatter {
  /** Validate format-specific options on `spec`, appending any error messages to `errors`. */
  validate(reg: Registry, spec: TargetSpec, errors: string[]): void;
  /** Render the target file (or marker block) content from a validated registry. */
  render(reg: Registry, spec: TargetSpec): string;
}

/** The output formats, each with its validation (appends errors) and its renderer (returns the file content). */
export const FORMATS: Record<FormatName, TargetFormatter> = {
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

/** Options accepted by {@link LlmRegistry.parse} and {@link parseRegistry}. */
export interface ParseRegistryOptions {
  /**
   * Relative file reader used when the registry references external files
   * (`classification = "..."`, `context = "..."`, `preamble_file = "..."`).
   */
  readFile?: RelativeFileReader;
}

/** Options accepted by {@link LlmRegistry.resolve} and {@link resolveRole}. */
export interface ResolveOptions {
  /** Execution mode: `"interactive"` (default) or `"non-interactive"` (excludes `interactive_only_classes`). */
  mode?: ExecutionMode;
  /** Optional provider transport filter (`"openai"` or `"cli"`). */
  providerKind?: "openai" | "cli";
  /** Optional provider names to skip (e.g. exhausted quota). */
  skipProviders?: ReadonlySet<string>;
}

/** Result of resolving a role for one data class. */
export interface ResolvedRole {
  /** Role name resolved. */
  role: string;
  /** Data class resolved for. */
  klass: string;
  /** Registry alias of the head link actually run. */
  head: string;
  /** The model id the provider or gateway answers to. */
  model: string;
  /** Provider name of the head link. */
  provider: string;
  /** Transport kind of the head link's provider. */
  provider_kind: "openai" | "cli";
  /** Full role chain as declared in the registry. */
  chain: string[];
  /** Links of the chain admissible for `klass` (and `mode`), in chain order. */
  admitted: string[];
  /** Admissible links skipped because their provider was in `skipProviders`. */
  skipped?: string[];
  /** Declared context window (tokens) of the head model, when present. */
  context_window?: number;
  /** Declarative warnings attached to the head model, when present. */
  warnings?: string[];
  /** Optional thinking level hint declared on the head model. */
  thinking?: string;
  /** Optional harness note declared on the head model. */
  harness_notes?: string;
  /** Harness of the head link's provider, else the registry `default_harness`, when present. */
  harness?: string;
  /** Base URL of the gateway API declared by the resolved class's target, when present. */
  endpoint?: string;
  /** Key file path declared by the resolved class's target, when present. */
  key_file?: string;
}

/** File I/O callbacks used by {@link LlmRegistry.regen}. */
export interface TargetIO {
  /** Read an existing target by relative path, or return null when absent. */
  read(relPath: string): string | null;
  /** Write a target by relative path, creating parent directories if needed. */
  write(relPath: string, content: string): void;
}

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

function optionalStrArray(v: unknown, where: string, errors: string[]): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x === "")) {
    errors.push(`${where}: array of non-empty strings expected`);
    return undefined;
  }
  return v as string[];
}

function table(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function safeRelativePath(v: unknown, where: string, errors: string[]): string | null {
  const s = str(v, where, errors);
  if (s === null) return null;
  if (isAbsolute(s) || s.split(/[\\/]/).includes("..")) {
    errors.push(`${where}: relative path inside the base directory expected`);
    return null;
  }
  return s;
}

function makeDiskReader(baseDir: string): RelativeFileReader {
  return (relPath: string): string | null => {
    const full = join(baseDir, relPath);
    if (!existsSync(full)) return null;
    try {
      return readFileSync(full, "utf8");
    } catch {
      return null;
    }
  };
}

/**
 * Unified root aggregate of data classification, providers, models, roles,
 * project context and generated targets.
 */
export class LlmRegistry implements Registry {
  /** Data classification policy (classes, invariants, path rules, text matchers). */
  readonly classification: DataClassification;
  /** Project-specific delegation context (preambles, default prompts, labels). */
  readonly context: ProjectContext;
  /** Ordered data class names, from least to most sensitive. */
  readonly dataClasses: string[];
  /** Providers indexed by registry name. */
  readonly providers: Record<string, Provider>;
  /** Models indexed by registry alias. */
  readonly models: Record<string, Model>;
  /** Roles indexed by role name. */
  readonly roles: Record<string, Role>;
  /** Generated targets declared in the registry. */
  readonly targets: TargetSpec[];
  /** Default harness applied when a provider does not declare its own. */
  readonly defaultHarness?: string;
  /** Map view of providers. */
  readonly providerMap: ReadonlyMap<string, Provider>;
  /** Map view of models. */
  readonly modelMap: ReadonlyMap<string, Model>;
  /** Map view of roles. */
  readonly roleMap: ReadonlyMap<string, Role>;

  /** Create a validated registry aggregate. Prefer {@link LlmRegistry.parse} or {@link LlmRegistry.fromFile}. */
  constructor(init: {
    classification: DataClassification;
    context?: ProjectContext;
    providers: Record<string, Provider>;
    models: Record<string, Model>;
    roles: Record<string, Role>;
    targets: TargetSpec[];
    defaultHarness?: string;
  }) {
    this.classification = init.classification;
    this.context = init.context ?? ProjectContext.empty();
    this.dataClasses = this.classification.names;
    this.providers = init.providers;
    this.models = init.models;
    this.roles = init.roles;
    this.targets = init.targets;
    this.defaultHarness = init.defaultHarness;
    this.providerMap = new Map(Object.entries(init.providers));
    this.modelMap = new Map(Object.entries(init.models));
    this.roleMap = new Map(Object.entries(init.roles));
  }

  /**
   * Parse and validate a TOML registry document, optionally reading linked
   * `classification` and `context` files through `options.readFile`.
   */
  static parse(src: string, options: ParseRegistryOptions = {}): LlmRegistry {
    const raw = parseToml(src) as Record<string, unknown>;
    const errors: string[] = [];

    // ---- 1. Data classification (external file, inline table, or shorthand data_classes) ----
    let classification: DataClassification | null = null;
    const hasShorthand = raw.data_classes !== undefined;
    const hasClassification = raw.classification !== undefined;
    const hasInlineDataClass = raw.data_class !== undefined;

    if ([hasShorthand, hasClassification, hasInlineDataClass].filter(Boolean).length > 1) {
      errors.push(
        "classification: declare only one of data_classes, classification, or [[data_class]]",
      );
    } else if (typeof raw.classification === "string") {
      const rel = safeRelativePath(raw.classification, "classification", errors);
      if (rel !== null) {
        if (options.readFile === undefined) {
          errors.push(`classification: file reader required to load "${rel}"`);
        } else {
          const content = options.readFile(rel);
          if (content === null) {
            errors.push(`classification: file not found "${rel}"`);
          } else {
            try {
              const parsed = parseToml(content) as Record<string, unknown>;
              classification = DataClassification.fromTable(parsed, errors, {
                requireBlockedDefault: true,
              });
            } catch (e) {
              errors.push(`classification (${rel}): ${(e as Error).message}`);
            }
          }
        }
      }
    } else if (
      hasClassification &&
      typeof raw.classification === "object" &&
      !Array.isArray(raw.classification)
    ) {
      classification = DataClassification.fromTable(
        raw.classification as Record<string, unknown>,
        errors,
        { requireBlockedDefault: true },
      );
    } else if (hasInlineDataClass) {
      classification = DataClassification.fromTable(
        {
          class: raw.data_class,
          rule: raw.rule,
          default: raw.default_class,
          default_message: raw.default_message_class,
          require_blocked: raw.require_blocked,
        },
        errors,
        { requireBlockedDefault: true },
      );
    } else {
      const names = strArray(raw.data_classes, "data_classes", errors);
      if (names !== null) {
        if (new Set(names).size !== names.length) {
          errors.push("data_classes: duplicate class name");
        } else {
          classification = DataClassification.fromNames(names);
        }
      }
    }

    const cls = classification ?? new DataClassification([], "", "", []);

    // ---- 2. Providers ----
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
        if (classification !== null && !cls.has(c)) {
          errors.push(`${where}.data_classes: unknown class "${c}"`);
          return false;
        }
        if (classification !== null && cls.isBlocked(c)) {
          errors.push(
            `${where}.data_classes: blocked class "${c}" can never be admitted by a provider`,
          );
          return false;
        }
        return true;
      });
      if (classes === undefined || classes === null) continue;

      const interactiveOnly = optionalStrArray(
        p.interactive_only_classes,
        `${where}.interactive_only_classes`,
        errors,
      );
      if (interactiveOnly !== undefined) {
        for (const c of interactiveOnly) {
          if (!classes.includes(c)) {
            errors.push(
              `${where}.interactive_only_classes: "${c}" must also be listed in data_classes`,
            );
          }
        }
      }

      let timeout: number | undefined;
      if (p.timeout !== undefined) {
        if (typeof p.timeout !== "number" || p.timeout <= 0) {
          errors.push(`${where}.timeout: positive number expected`);
        } else {
          timeout = p.timeout;
        }
      }

      let budgetEurMonth: number | undefined;
      if (p.budget_eur_month !== undefined) {
        if (typeof p.budget_eur_month !== "number" || p.budget_eur_month < 0) {
          errors.push(`${where}.budget_eur_month: non-negative number expected`);
        } else {
          budgetEurMonth = p.budget_eur_month;
        }
      }

      let apiKeyEnv: string | undefined;
      if (p.api_key_env !== undefined) {
        const keyEnv = str(p.api_key_env, `${where}.api_key_env`, errors);
        if (keyEnv !== null) apiKeyEnv = keyEnv;
      }

      let baseUrl: string | undefined;
      let gatewayBaseUrl: string | undefined;
      let litellmPrefix = "openai";
      if (kind === "openai") {
        const parsedBaseUrl = str(p.base_url, `${where}.base_url`, errors);
        if (parsedBaseUrl !== null) {
          if (!/^https?:\/\//.test(parsedBaseUrl))
            errors.push(`${where}.base_url: http(s) URL expected`);
          baseUrl = parsedBaseUrl;
        }
        if (p.gateway_base_url !== undefined) {
          const gwUrl = str(p.gateway_base_url, `${where}.gateway_base_url`, errors);
          if (gwUrl !== null) {
            if (!/^https?:\/\//.test(gwUrl))
              errors.push(`${where}.gateway_base_url: http(s) URL expected`);
            gatewayBaseUrl = gwUrl;
          }
        }
        if (p.litellm_prefix !== undefined) {
          const prefix = str(p.litellm_prefix, `${where}.litellm_prefix`, errors);
          if (prefix !== null) litellmPrefix = prefix;
        }
      }

      let harness: string | undefined;
      if (p.harness !== undefined) {
        if (typeof p.harness !== "string" || p.harness.trim() === "") {
          errors.push(`${where}.harness: non-empty string expected`);
        } else {
          harness = p.harness;
        }
      }

      providers[name] = new Provider({
        name,
        kind,
        base_url: baseUrl,
        gateway_base_url: gatewayBaseUrl,
        api_key_env: apiKeyEnv,
        litellm_prefix: litellmPrefix,
        data_classes: classes,
        interactive_only_classes: interactiveOnly,
        timeout,
        budget_eur_month: budgetEurMonth,
        harness,
      });
    }

    // ---- 3. Models (including declarative warnings and harness metadata) ----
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
      if (providerName === null || id === null || capabilities === null || family === null)
        continue;

      let reasoning: boolean | undefined;
      if (m.reasoning !== undefined) {
        if (typeof m.reasoning !== "boolean") errors.push(`${where}.reasoning: boolean expected`);
        else reasoning = m.reasoning;
      }

      let contextWindow: number | undefined;
      if (m.context_window !== undefined) {
        if (
          typeof m.context_window !== "number" ||
          !Number.isInteger(m.context_window) ||
          m.context_window <= 0
        ) {
          errors.push(`${where}.context_window: positive integer expected`);
        } else {
          contextWindow = m.context_window;
        }
      }

      const warnings = optionalStrArray(m.warnings, `${where}.warnings`, errors);

      let thinking: string | undefined;
      if (m.thinking !== undefined) {
        const t = str(m.thinking, `${where}.thinking`, errors);
        if (t !== null) thinking = t;
      }

      let harnessNotes: string | undefined;
      if (m.harness_notes !== undefined) {
        const n = str(m.harness_notes, `${where}.harness_notes`, errors);
        if (n !== null) harnessNotes = n;
      }

      models[alias] = new Model({
        alias,
        provider: providerName,
        id,
        capabilities,
        family,
        reasoning,
        context_window: contextWindow,
        warnings,
        thinking,
        harness_notes: harnessNotes,
      });
    }

    // ---- 4. Roles ----
    const roles: Record<string, Role> = {};
    for (const [name, r0] of Object.entries(table(raw.roles))) {
      const r = table(r0);
      const where = `roles.${name}`;
      const chain = strArray(r.chain, `${where}.chain`, errors);
      if (chain === null) continue;
      for (const link of chain) {
        if (!(link in models)) errors.push(`${where}.chain: unknown model alias "${link}"`);
      }
      let differFrom: string | undefined;
      if (r.differ_from !== undefined) {
        const other = str(r.differ_from, `${where}.differ_from`, errors);
        if (other !== null) {
          if (!(other in table(raw.roles)))
            errors.push(`${where}.differ_from: unknown role "${other}"`);
          differFrom = other;
        }
      }
      roles[name] = new Role({ name, chain, differ_from: differFrom });
    }

    // A reviewer that shares the head model's family is no independent reviewer.
    for (const [name, role] of Object.entries(roles)) {
      if (role.differ_from === undefined) continue;
      const other = roles[role.differ_from];
      if (other === undefined) continue;
      const head = models[role.chain[0]];
      const otherHead = models[other.chain[0]];
      if (head !== undefined && otherHead !== undefined && head.family === otherHead.family) {
        errors.push(
          `roles.${name}: head "${role.chain[0]}" (family ${head.family}) shares a family with the head of ` +
            `roles.${role.differ_from} "${other.chain[0]}" (differ_from)`,
        );
      }
    }

    // ---- 5. Project context (optional: external file or inline [context] table) ----
    let context = ProjectContext.empty();
    if (typeof raw.context === "string") {
      const rel = safeRelativePath(raw.context, "context", errors);
      if (rel !== null) {
        if (options.readFile === undefined) {
          errors.push(`context: file reader required to load "${rel}"`);
        } else {
          const content = options.readFile(rel);
          if (content === null) {
            errors.push(`context: file not found "${rel}"`);
          } else {
            try {
              const parsed = parseToml(content) as Record<string, unknown>;
              context = ProjectContext.fromTable(parsed, options.readFile, errors);
            } catch (e) {
              errors.push(`context (${rel}): ${(e as Error).message}`);
            }
          }
        }
      }
    } else if (raw.context !== undefined) {
      if (raw.context === null || typeof raw.context !== "object" || Array.isArray(raw.context)) {
        errors.push("context: relative file path or [context] table expected");
      } else {
        context = ProjectContext.fromTable(
          raw.context as Record<string, unknown>,
          options.readFile,
          errors,
        );
      }
    }
    for (const roleName of context.rolePreambles.keys()) {
      if (!(roleName in roles)) {
        errors.push(`context.roles.${roleName}: unknown role "${roleName}"`);
      }
    }

    // ---- 5b. Default harness ----
    let defaultHarness: string | undefined;
    if (raw.default_harness !== undefined) {
      if (typeof raw.default_harness !== "string" || raw.default_harness.trim() === "") {
        errors.push("default_harness: non-empty string expected");
      } else {
        defaultHarness = raw.default_harness;
      }
    }

    // ---- 6. Generated targets ----
    const targets: TargetSpec[] = [];
    const partialReg = new LlmRegistry({
      classification: cls,
      context,
      providers,
      models,
      roles,
      targets,
      defaultHarness,
    });
    const rawTargets = raw.target;
    if (rawTargets !== undefined && !Array.isArray(rawTargets)) {
      errors.push("target: array of tables expected");
    } else if (Array.isArray(rawTargets)) {
      rawTargets.forEach((t0, i) => {
        const t = table(t0);
        const where = `target[${i}]`;
        const path = safeRelativePath(t.path, `${where}.path`, errors);
        const format = str(t.format, `${where}.format`, errors);
        if (format !== null && !(format in FORMATS)) {
          errors.push(
            `${where}.format: unknown format "${format}" (known: ${Object.keys(FORMATS).join(", ")})`,
          );
        }
        const klass = str(t.class, `${where}.class`, errors);
        if (klass !== null && classification !== null) {
          if (!cls.has(klass)) {
            errors.push(`${where}.class: unknown class "${klass}"`);
          } else if (cls.isBlocked(klass)) {
            errors.push(
              `${where}.class: blocked class "${klass}" cannot be used for a generated target`,
            );
          }
        }
        let endpoint: string | undefined;
        if (t.endpoint !== undefined) {
          const ep = str(t.endpoint, `${where}.endpoint`, errors);
          if (ep !== null && !/^https?:\/\//.test(ep)) {
            errors.push(`${where}.endpoint: http(s) URL expected`);
          } else if (ep !== null) {
            const dup = targets.find((x) => x.klass === klass && x.endpoint !== undefined);
            if (dup !== undefined) {
              const j = targets.indexOf(dup);
              errors.push(
                `${where}.endpoint: class "${klass}" already has an endpoint (target[${j}])`,
              );
            } else {
              endpoint = ep;
            }
          }
        }
        let keyFile: string | undefined;
        if (t.key_file !== undefined) {
          const kf = typeof t.key_file === "string" && t.key_file.trim() !== "" ? t.key_file : null;
          if (kf === null) {
            errors.push(`${where}.key_file: non-empty string expected`);
          } else if (t.endpoint === undefined) {
            errors.push(`${where}.key_file: requires endpoint`);
          } else if (kf !== null) {
            keyFile = kf;
          }
        }
        if (path === null || format === null || klass === null) return;
        const spec: TargetSpec = {
          path,
          format: format as FormatName,
          klass,
          block: t.block === true,
          options: t,
        };
        if (endpoint !== undefined) spec.endpoint = endpoint;
        if (keyFile !== undefined) spec.keyFile = keyFile;
        targets.push(spec);
        if (format in FORMATS) FORMATS[format as FormatName].validate(partialReg, spec, errors);
      });
    }

    if (errors.length > 0) throw new Error(`invalid registry:\n- ${errors.join("\n- ")}`);
    return partialReg;
  }

  /** Load and validate a registry from disk, resolving linked files relative to `baseDir` (defaults to registry dir). */
  static fromFile(filePath: string, baseDir?: string): LlmRegistry {
    const resolvedFile = realpathSync(filePath);
    const root = baseDir !== undefined ? realpathSync(baseDir) : dirname(resolvedFile);
    return LlmRegistry.parse(readFileSync(resolvedFile, "utf8"), {
      readFile: makeDiskReader(root),
    });
  }

  /** Chain links a gateway of class `klass` can serve (provider `kind = "openai"` admitting `klass` non-interactively). */
  servableLinks(role: Role | string, klass: string): string[] {
    const r = typeof role === "string" ? this.roles[role] : role;
    if (r === undefined) return [];
    return r.chain.filter((alias) => {
      const m = this.models[alias];
      const p = m !== undefined ? this.providers[m.provider] : undefined;
      return p !== undefined && p.isGatewayServable(klass);
    });
  }

  /** Direct model aliases served by a gateway of class `klass`, in registry order. */
  admittedModels(klass: string): string[] {
    return Object.keys(this.models).filter((alias) => {
      const p = this.providers[this.models[alias].provider];
      return p !== undefined && p.isGatewayServable(klass);
    });
  }

  /** Aliases published by a gateway of class `klass`: roles first, then direct model aliases. */
  publishedAliases(klass: string): PublishedAlias[] {
    const out: PublishedAlias[] = [];
    for (const [name, role] of Object.entries(this.roles)) {
      const links = this.servableLinks(role, klass);
      if (links.length > 0) out.push({ alias: name, backing: links[0] });
    }
    for (const alias of this.admittedModels(klass)) out.push({ alias, backing: alias });
    return out;
  }

  /**
   * Resolve a role for a data class and execution mode. Enforces classification
   * boundaries, blocked classes, `interactive_only_classes`, optional transport
   * kind filtering, and optional skipped providers (e.g. exhausted quotas).
   */
  resolve(role: string, klass?: string, options: ResolveOptions = {}): ResolvedRole {
    const r = this.roles[role];
    if (r === undefined) {
      throw new Error(
        `unknown role "${role}" (known roles: ${Object.keys(this.roles).join(", ")})`,
      );
    }
    const targetClass = klass ?? this.classification.usableNames[0] ?? this.classification.names[0];
    if (!this.classification.has(targetClass)) {
      throw new Error(
        `unknown class "${targetClass}" (declared: ${this.classification.names.join(", ")})`,
      );
    }
    if (this.classification.isBlocked(targetClass)) {
      throw new Error(`class "${targetClass}" is blocked and can never be sent to any provider`);
    }
    const mode: ExecutionMode = options.mode ?? "interactive";
    const admitted = r.chain.filter((alias) => {
      const m = this.models[alias];
      const p = m !== undefined ? this.providers[m.provider] : undefined;
      if (p === undefined) return false;
      if (!p.admits(targetClass, mode)) return false;
      if (options.providerKind !== undefined && p.kind !== options.providerKind) return false;
      return true;
    });
    if (admitted.length === 0) {
      const qualifier =
        (options.providerKind !== undefined ? ` with kind="${options.providerKind}"` : "") +
        (mode === "non-interactive" ? " in non-interactive mode" : "");
      throw new Error(
        `roles.${role}: no link of chain ${r.chain.join(" -> ")} admits ${targetClass}${qualifier}`,
      );
    }

    const skipSet = options.skipProviders;
    if (skipSet !== undefined) {
      for (const name of skipSet) {
        if (this.providers[name] === undefined) {
          throw new Error(
            `unknown provider "${name}" in skipProviders (known: ${Object.keys(this.providers).join(", ")})`,
          );
        }
      }
    }
    const skipped = skipSet
      ? admitted.filter((alias) => skipSet.has(this.models[alias].provider))
      : [];
    const candidates = skipSet
      ? admitted.filter((alias) => !skipSet.has(this.models[alias].provider))
      : admitted;
    if (candidates.length === 0) {
      throw new Error(
        `roles.${role}: every admissible link for ${targetClass} was skipped (${skipped.join(", ")})`,
      );
    }

    const head = candidates[0];
    const headModel = this.models[head];
    const provider = this.providers[headModel.provider];
    const resolved: ResolvedRole = {
      role,
      klass: targetClass,
      head,
      model: headModel.id,
      provider: headModel.provider,
      provider_kind: provider.kind,
      chain: [...r.chain],
      admitted,
    };
    if (skipped.length > 0) resolved.skipped = skipped;
    const harness = provider.harness ?? this.defaultHarness;
    if (harness !== undefined) resolved.harness = harness;
    if (headModel.context_window !== undefined) resolved.context_window = headModel.context_window;
    if (headModel.warnings.length > 0) resolved.warnings = [...headModel.warnings];
    if (headModel.thinking !== undefined) resolved.thinking = headModel.thinking;
    if (headModel.harness_notes !== undefined) resolved.harness_notes = headModel.harness_notes;
    const tgt = this.targets.find((t) => t.klass === targetClass && t.endpoint !== undefined);
    if (tgt !== undefined) {
      resolved.endpoint = tgt.endpoint;
      if (tgt.keyFile !== undefined) resolved.key_file = tgt.keyFile;
    }
    return resolved;
  }

  /** Classify a repository-relative path using the registry's {@link DataClassification}. */
  classifyPath(relPath: string): DataClassDef {
    return this.classification.classifyPath(relPath);
  }

  /** Classify multiple repository-relative paths by returning their highest class. */
  classifyPaths(relPaths: readonly string[]): DataClassDef {
    return this.classification.classifyPaths(relPaths);
  }

  /** Classify free text using the registry's {@link DataClassification}. */
  classifyText(
    text: string,
    extraKeywords: Readonly<Record<string, readonly string[]>> = {},
  ): DataClassDef {
    return this.classification.classifyText(text, extraKeywords);
  }

  /** Render one declared target from this registry. */
  renderTarget(spec: TargetSpec): string {
    return FORMATS[spec.format].render(this, spec);
  }

  /** Compare every declared target on disk against its expected rendered output. */
  syncErrors(read: (path: string) => string | null): string[] {
    const errors: string[] = [];
    for (const spec of this.targets) {
      const current = read(spec.path);
      if (current === null) {
        errors.push(`${spec.path}: target missing — run "${REGEN_CMD}"`);
        continue;
      }
      const expected = this.renderTarget(spec);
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

  /** Render and write every declared target through `io`, returning human-readable status lines. */
  regen(io: TargetIO): string[] {
    const written: string[] = [];
    for (const spec of this.targets) {
      const content = this.renderTarget(spec);
      const existing = io.read(spec.path);
      if (spec.block && existing !== null) {
        io.write(spec.path, spliceBlock(existing, content, spec.path));
      } else if (spec.block) {
        io.write(spec.path, bootstrapBlock(content));
      } else {
        io.write(spec.path, content);
      }
      written.push(`${spec.block ? "block generated" : "generated"}: ${spec.path}`);
    }
    return written;
  }
}

// ---- Backward-compatible standalone functions delegating to LlmRegistry ----

/** Parse and validate a registry. Every error is fatal: check and regen refuse an invalid registry. */
export function parseRegistry(src: string, options: ParseRegistryOptions = {}): LlmRegistry {
  return LlmRegistry.parse(src, options);
}

function providerGatewayServable(p: Provider | undefined, klass: string): boolean {
  if (p === undefined) return false;
  if (typeof p.isGatewayServable === "function") return p.isGatewayServable(klass);
  const interactiveOnly =
    (p as { interactive_only_classes?: readonly string[] }).interactive_only_classes ?? [];
  return p.kind === "openai" && p.data_classes.includes(klass) && !interactiveOnly.includes(klass);
}

/** Chain links a gateway of class klass can serve (provider kind "openai" admitting klass). */
export function servableLinks(reg: Registry, role: Role, klass: string): string[] {
  if (reg instanceof LlmRegistry) return reg.servableLinks(role, klass);
  return role.chain.filter((alias) => {
    const m = reg.models[alias];
    const p = m !== undefined ? reg.providers[m.provider] : undefined;
    return providerGatewayServable(p, klass);
  });
}

/** Direct model aliases served by a gateway of class klass, in registry order. */
export function admittedModels(reg: Registry, klass: string): string[] {
  if (reg instanceof LlmRegistry) return reg.admittedModels(klass);
  return Object.keys(reg.models).filter((alias) => {
    const p = reg.providers[reg.models[alias].provider];
    return providerGatewayServable(p, klass);
  });
}

/** Aliases published by a gateway of class klass: roles first, then direct model aliases. */
export function publishedAliases(reg: Registry, klass: string): PublishedAlias[] {
  if (reg instanceof LlmRegistry) return reg.publishedAliases(klass);
  const out: PublishedAlias[] = [];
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

/** Resolve a role for a data class: the first chain link whose provider admits the class. */
export function resolveRole(
  reg: Registry,
  role: string,
  klass: string,
  options: ResolveOptions = {},
): ResolvedRole {
  if (reg instanceof LlmRegistry) return reg.resolve(role, klass, options);
  const wrapped = new LlmRegistry({
    classification: DataClassification.fromNames(reg.dataClasses),
    providers: reg.providers,
    models: reg.models,
    roles: reg.roles,
    targets: reg.targets,
  });
  return wrapped.resolve(role, klass, options);
}

/** Render one target from the registry (the registry is expected to be valid). */
export function renderTarget(reg: Registry, spec: TargetSpec): string {
  return FORMATS[spec.format].render(reg, spec);
}

/** Stale targets: compare every target on disk with the content expected from the registry. */
export function syncErrors(reg: Registry, read: (path: string) => string | null): string[] {
  if (reg instanceof LlmRegistry) return reg.syncErrors(read);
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
  return `${current.slice(0, begin + MARK_BEGIN.length)}\n${content}\n${current.slice(end)}`;
}

/** First regen of a marker-block target: the file itself starts as markers plus content. */
export function bootstrapBlock(content: string): string {
  return `${MARK_BEGIN}\n${content}\n${MARK_END}\n`;
}

// ---- CLI ----

const USAGE = `Usage:
  llm-registry [--registry <file>] [--root <dir>] regen
  llm-registry [--registry <file>] [--root <dir>] check
  llm-registry [--registry <file>] [--root <dir>] resolve <role> [--class <name>] [--mode interactive|non-interactive] [--kind openai|cli] [--skip-provider <name>[,<name>]]
  llm-registry [--registry <file>] [--root <dir>] classify (--path <p>... | --text <t>)
  llm-registry [--registry <file>] [--root <dir>] context (preamble <role> [--class <name>] [--mode ...] [--kind ...] [--skip-provider ...] | default-prompt | instructions-file | worktree-dir [--base <dir>] | ephemeral-worktree-dir [--base <dir>] | label <key>)
  llm-registry [--registry <file>] [--root <dir>] classes [--usable]`;

function parseBaseFlag(args: string[]): { base?: string } | null {
  if (args.length === 0) return {};
  if (args.length === 2 && args[0] === "--base" && args[1] !== "") {
    return { base: args[1] };
  }
  if (args.length === 1 && args[0].startsWith("--base=")) {
    const base = args[0].slice("--base=".length);
    if (base !== "") return { base };
  }
  return null;
}

function parseResolveFlags(
  args: string[],
  defaultClass: string,
): {
  role: string;
  klass: string;
  mode: ExecutionMode;
  providerKind?: "openai" | "cli";
  skipProviders?: Set<string>;
} | null {
  let role = "";
  let klass = defaultClass;
  let mode: ExecutionMode = "interactive";
  let providerKind: "openai" | "cli" | undefined;
  let skipProviders: Set<string> | undefined;
  const addSkips = (value: string): boolean => {
    const names = value.split(",").map((n) => n.trim());
    if (names.some((n) => n === "")) return false;
    skipProviders ??= new Set();
    for (const n of names) skipProviders.add(n);
    return true;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--class" && args[i + 1] !== undefined) {
      klass = args[++i];
    } else if (
      a === "--mode" &&
      (args[i + 1] === "interactive" || args[i + 1] === "non-interactive")
    ) {
      mode = args[++i] as ExecutionMode;
    } else if (a === "--kind" && (args[i + 1] === "openai" || args[i + 1] === "cli")) {
      providerKind = args[++i] as "openai" | "cli";
    } else if (
      a === "--skip-provider" &&
      args[i + 1] !== undefined &&
      !args[i + 1].startsWith("--")
    ) {
      if (!addSkips(args[++i])) return null;
    } else if (a.includes("=")) {
      const [k, v] = a.split("=", 2);
      if (k === "--class" && v !== "") klass = v;
      else if (k === "--mode" && (v === "interactive" || v === "non-interactive")) mode = v;
      else if (k === "--kind" && (v === "openai" || v === "cli")) providerKind = v;
      else if (k === "--skip-provider" && addSkips(v)) continue;
      else return null;
    } else if (role === "" && !a.startsWith("--")) {
      role = a;
    } else {
      return null;
    }
  }
  if (role === "") return null;
  return { role, klass, mode, providerKind, skipProviders };
}

/**
 * CLI entry point: `regen`, `check`, `resolve`, `classify`, `context`, and `classes`.
 * Invalid registry or resolution failure: exit code 1. Bad usage: exit code 2.
 */
export function main(argv: string[], registryPath: string): number {
  if (argv.length === 0) {
    console.error(USAGE);
    return 2;
  }
  let registryFile = registryPath;
  let explicitRoot: string | undefined;
  let i = 0;
  while (i < argv.length) {
    if (argv[i] === "--registry") {
      if (i + 1 >= argv.length) {
        console.error(USAGE);
        return 2;
      }
      registryFile = argv[i + 1];
      i += 2;
    } else if (argv[i] === "--root") {
      if (i + 1 >= argv.length) {
        console.error(USAGE);
        return 2;
      }
      explicitRoot = argv[i + 1];
      i += 2;
    } else {
      break;
    }
  }
  const rest = argv.slice(i);
  const cmd = rest[0];
  if (
    cmd === undefined ||
    !["regen", "check", "resolve", "classify", "context", "classes"].includes(cmd)
  ) {
    console.error(USAGE);
    return 2;
  }

  let root: string;
  let reg: LlmRegistry;
  try {
    const resolvedFile = realpathSync(registryFile);
    root = explicitRoot !== undefined ? realpathSync(explicitRoot) : dirname(resolvedFile);
    reg = LlmRegistry.fromFile(resolvedFile, root);
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }

  const defaultUsableClass = reg.classification.usableNames[0] ?? reg.classification.names[0];

  if (cmd === "resolve") {
    const parsed = parseResolveFlags(rest.slice(1), defaultUsableClass);
    if (parsed === null) {
      console.error(USAGE);
      return 2;
    }
    try {
      const res = reg.resolve(parsed.role, parsed.klass, {
        mode: parsed.mode,
        providerKind: parsed.providerKind,
        skipProviders: parsed.skipProviders,
      });
      const lines = [
        `role=${res.role}`,
        `class=${res.klass}`,
        `head=${res.head}`,
        `model=${res.model}`,
        `provider=${res.provider}`,
        `provider_kind=${res.provider_kind}`,
        `chain=${res.chain.join(",")}`,
        `admitted=${res.admitted.join(",")}`,
      ];
      if (res.skipped !== undefined) lines.push(`skipped=${res.skipped.join(",")}`);
      if (res.harness !== undefined) lines.push(`harness=${res.harness}`);
      if (res.endpoint !== undefined) lines.push(`endpoint=${res.endpoint}`);
      if (res.key_file !== undefined) lines.push(`key_file=${res.key_file}`);
      if (res.context_window !== undefined) lines.push(`context_window=${res.context_window}`);
      if (res.thinking !== undefined) lines.push(`thinking=${res.thinking}`);
      if (res.harness_notes !== undefined) lines.push(`harness_notes=${res.harness_notes}`);
      for (const w of res.warnings ?? []) lines.push(`warning=${w}`);
      console.log(lines.join("\n"));
    } catch (e) {
      console.error((e as Error).message);
      return 1;
    }
    return 0;
  }

  if (cmd === "classify") {
    const paths: string[] = [];
    let text: string | undefined;
    for (let j = 1; j < rest.length; j++) {
      if (rest[j] === "--path" && rest[j + 1] !== undefined) {
        paths.push(rest[++j]);
      } else if (rest[j] === "--text" && rest[j + 1] !== undefined) {
        text = rest[++j];
      } else {
        console.error(USAGE);
        return 2;
      }
    }
    if ((paths.length === 0 && text === undefined) || (paths.length > 0 && text !== undefined)) {
      console.error(USAGE);
      return 2;
    }
    const def = text !== undefined ? reg.classifyText(text) : reg.classifyPaths(paths);
    console.log(
      [
        `class=${def.name}`,
        `blocked=${def.blocked}`,
        `default=${reg.classification.defaultClass}`,
      ].join("\n"),
    );
    return 0;
  }

  if (cmd === "context") {
    const sub = rest[1];
    if (sub === "default-prompt" && rest.length === 2) {
      if (reg.context.defaultPrompt !== undefined) console.log(reg.context.defaultPrompt);
      return 0;
    }
    if (sub === "instructions-file" && rest.length === 2) {
      if (reg.context.instructionsFile !== undefined) console.log(reg.context.instructionsFile);
      return 0;
    }
    if (sub === "worktree-dir") {
      const parsed = parseBaseFlag(rest.slice(2));
      if (parsed === null) {
        console.error(USAGE);
        return 2;
      }
      console.log(
        parsed.base !== undefined
          ? reg.context.resolveWorktreeDir(parsed.base)
          : reg.context.worktreeDirOrDefault(),
      );
      return 0;
    }
    if (sub === "ephemeral-worktree-dir") {
      const parsed = parseBaseFlag(rest.slice(2));
      if (parsed === null) {
        console.error(USAGE);
        return 2;
      }
      console.log(
        parsed.base !== undefined
          ? reg.context.resolveEphemeralWorktreeDir(parsed.base)
          : reg.context.ephemeralWorktreeDirOrDefault(),
      );
      return 0;
    }
    if (sub === "label" && rest.length === 3) {
      console.log(reg.context.label(rest[2]));
      return 0;
    }
    if (sub === "preamble") {
      const parsed = parseResolveFlags(rest.slice(2), defaultUsableClass);
      if (parsed === null) {
        console.error(USAGE);
        return 2;
      }
      try {
        const res = reg.resolve(parsed.role, parsed.klass, {
          mode: parsed.mode,
          providerKind: parsed.providerKind,
          skipProviders: parsed.skipProviders,
        });
        const rendered = reg.context.renderPreamble(
          {
            role: res.role,
            model: res.model,
            head: res.head,
            provider: res.provider,
            class: res.klass,
          },
          res.role,
        );
        if (rendered !== "") console.log(rendered);
        return 0;
      } catch (e) {
        console.error((e as Error).message);
        return 1;
      }
    }
    console.error(USAGE);
    return 2;
  }

  if (cmd === "classes") {
    if (rest.length > 2 || (rest.length === 2 && rest[1] !== "--usable")) {
      console.error(USAGE);
      return 2;
    }
    const list = rest[1] === "--usable" ? reg.classification.usableNames : reg.classification.names;
    console.log(list.join("\n"));
    return 0;
  }

  if (rest.length !== 1) {
    console.error(USAGE);
    return 2;
  }

  const read = makeDiskReader(root);
  if (cmd === "check") {
    const errors = reg.syncErrors(read);
    for (const e of errors) console.log(e);
    console.log(
      errors.length === 0
        ? `in sync: ${reg.targets.length} target(s) up to date with the registry`
        : `${errors.length} target(s) stale`,
    );
    return errors.length === 0 ? 0 : 1;
  }

  const written = reg.regen({
    read,
    write(relPath: string, content: string): void {
      const p = join(root, relPath);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, content);
    },
  });
  for (const line of written) console.log(line);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2), "registry.toml");
}
