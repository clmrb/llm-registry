/**
 * Project-specific delegation context: preambles, default prompts, instruction
 * file references, worktree directories and display labels, declared in
 * configuration instead of hardcoded in runner scripts or daemons.
 */
import { isAbsolute, resolve } from "node:path";
import { parseToml } from "./toml.ts";

const DEFAULT_WORKTREE_DIR = "..";
const DEFAULT_EPHEMERAL_WORKTREE_DIR = "../.agent-runs";

/** Reader resolving a relative file path inside the registry's base directory. */
export type RelativeFileReader = (relPath: string) => string | null;

/** Options accepted when constructing a {@link ProjectContext}. */
export interface ProjectContextInit {
  /** Relative path to the project's agent instructions file (e.g. "AGENTS.md"). */
  instructionsFile?: string;
  /** Default delegation preamble template supporting `{role}`, `{model}`, `{class}`, etc. */
  preamble?: string;
  /** Default prompt template used when a launcher is invoked without an explicit prompt. */
  defaultPrompt?: string;
  /** Base directory for persistent git worktrees (may start with `..`, e.g. `".."` or `"../.worktrees"`). */
  worktreeDir?: string;
  /** Base directory for ephemeral agent run worktrees (may start with `..`, e.g. `"../.agent-runs"`). */
  ephemeralWorktreeDir?: string;
  /** Optional per-role preamble templates overriding the default preamble. */
  rolePreambles?: Readonly<Record<string, string>>;
  /** Arbitrary project labels/names (e.g. relay display names, channel names). */
  labels?: Readonly<Record<string, string>>;
}

function safeRelativePath(value: unknown, where: string, errors: string[]): string | null {
  if (typeof value !== "string" || value === "") {
    errors.push(`${where}: non-empty relative path expected`);
    return null;
  }
  if (isAbsolute(value) || value.split(/[\\/]/).includes("..")) {
    errors.push(`${where}: relative path inside the base directory expected`);
    return null;
  }
  return value;
}

function safeDirPath(value: unknown, where: string, errors: string[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "" || /[\0\r\n]/.test(value)) {
    errors.push(`${where}: non-empty single-line directory path expected`);
    return undefined;
  }
  return value;
}

function loadTextOrFile(
  inlineValue: unknown,
  fileValue: unknown,
  where: string,
  readRelative: RelativeFileReader | undefined,
  errors: string[],
): string | undefined {
  if (inlineValue !== undefined && fileValue !== undefined) {
    errors.push(`${where}: set either inline text or *_file, not both`);
    return undefined;
  }
  if (inlineValue !== undefined) {
    if (typeof inlineValue !== "string" || inlineValue === "") {
      errors.push(`${where}: non-empty string expected`);
      return undefined;
    }
    return inlineValue;
  }
  if (fileValue !== undefined) {
    const rel = safeRelativePath(fileValue, `${where}_file`, errors);
    if (rel === null) return undefined;
    if (readRelative === undefined) {
      errors.push(`${where}_file: file reader required to load "${rel}"`);
      return undefined;
    }
    const content = readRelative(rel);
    if (content === null) {
      errors.push(`${where}_file: file not found "${rel}"`);
      return undefined;
    }
    return content.trimEnd();
  }
  return undefined;
}

/**
 * Project-specific context templates and labels consumed by launchers, runners
 * and daemons so project-specific text never lives hardcoded in scripts.
 */
export class ProjectContext {
  /** Path to the project's agent instructions file (e.g. `"AGENTS.md"`). */
  readonly instructionsFile?: string;
  /** Default preamble template for delegated runs. */
  readonly preamble?: string;
  /** Default prompt used by interactive session launchers when none is supplied. */
  readonly defaultPrompt?: string;
  /** Configured base directory for persistent git worktrees (unset when not declared). */
  readonly worktreeDir?: string;
  /** Configured base directory for ephemeral agent run worktrees (unset when not declared). */
  readonly ephemeralWorktreeDir?: string;
  /** Per-role preamble templates overriding `preamble`. */
  readonly rolePreambles: ReadonlyMap<string, string>;
  /** Free-form string labels consumed by project tooling (relay names, titles, etc.). */
  readonly labels: Readonly<Record<string, string>>;

  /** Create a project context instance. */
  constructor(init: ProjectContextInit = {}) {
    this.instructionsFile = init.instructionsFile;
    this.preamble = init.preamble;
    this.defaultPrompt = init.defaultPrompt;
    this.worktreeDir = init.worktreeDir;
    this.ephemeralWorktreeDir = init.ephemeralWorktreeDir;
    this.rolePreambles = new Map(Object.entries(init.rolePreambles ?? {}));
    this.labels = Object.freeze({ ...(init.labels ?? {}) });
  }

  /** Return an empty context with no templates or labels. */
  static empty(): ProjectContext {
    return new ProjectContext();
  }

  /** Return the configured worktree directory, or `fallback` (`".."`) when unset. */
  worktreeDirOrDefault(fallback: string = DEFAULT_WORKTREE_DIR): string {
    return this.worktreeDir ?? fallback;
  }

  /** Return the configured ephemeral worktree directory, or `fallback` (`"../.agent-runs"`) when unset. */
  ephemeralWorktreeDirOrDefault(fallback: string = DEFAULT_EPHEMERAL_WORKTREE_DIR): string {
    return this.ephemeralWorktreeDir ?? fallback;
  }

  /** Resolve the persistent worktree directory against `mainCheckout`, defaulting to `fallback` (`".."`). */
  resolveWorktreeDir(mainCheckout: string, fallback: string = DEFAULT_WORKTREE_DIR): string {
    return resolve(mainCheckout, this.worktreeDir ?? fallback);
  }

  /** Resolve the ephemeral worktree directory against `mainCheckout`, defaulting to `fallback` (`"../.agent-runs"`). */
  resolveEphemeralWorktreeDir(
    mainCheckout: string,
    fallback: string = DEFAULT_EPHEMERAL_WORKTREE_DIR,
  ): string {
    return resolve(mainCheckout, this.ephemeralWorktreeDir ?? fallback);
  }

  /** Return the raw preamble template for `role` (role-specific override or default). */
  preambleFor(role?: string): string | undefined {
    if (role !== undefined) {
      const specific = this.rolePreambles.get(role);
      if (specific !== undefined) return specific;
    }
    return this.preamble;
  }

  /**
   * Render the preamble template for `role`, replacing `{key}` placeholders with
   * values from `vars` (plus `instructions_file` when configured).
   */
  renderPreamble(vars: Readonly<Record<string, string>>, role?: string): string {
    const template = this.preambleFor(role);
    if (template === undefined) return "";
    const merged: Record<string, string> = {
      ...(this.instructionsFile !== undefined ? { instructions_file: this.instructionsFile } : {}),
      ...vars,
    };
    return template.replace(/\{([a-zA-Z0-9_-]+)\}/g, (full, key: string) =>
      Object.hasOwn(merged, key) ? merged[key] : full,
    );
  }

  /** Return a configured label value, or `fallback` (empty string by default) when unset. */
  label(key: string, fallback = ""): string {
    return Object.hasOwn(this.labels, key) ? this.labels[key] : fallback;
  }

  /** Parse a standalone `context.toml` document into a validated {@link ProjectContext}. */
  static fromToml(src: string, readRelative?: RelativeFileReader): ProjectContext {
    const raw = parseToml(src) as Record<string, unknown>;
    const errors: string[] = [];
    const ctx = ProjectContext.fromTable(raw, readRelative, errors);
    if (errors.length > 0) {
      throw new Error(`invalid context:\n- ${errors.join("\n- ")}`);
    }
    return ctx;
  }

  /** Parse a TOML table (standalone file or `[context]` section) and collect validation errors. */
  static fromTable(
    raw: Record<string, unknown>,
    readRelative: RelativeFileReader | undefined,
    errors: string[],
  ): ProjectContext {
    let instructionsFile: string | undefined;
    if (raw.instructions_file !== undefined) {
      if (typeof raw.instructions_file !== "string" || raw.instructions_file === "") {
        errors.push("context.instructions_file: non-empty string expected");
      } else {
        instructionsFile = raw.instructions_file;
      }
    }

    const preamble = loadTextOrFile(
      raw.preamble,
      raw.preamble_file,
      "context.preamble",
      readRelative,
      errors,
    );
    const defaultPrompt = loadTextOrFile(
      raw.default_prompt,
      raw.default_prompt_file,
      "context.default_prompt",
      readRelative,
      errors,
    );
    const worktreeDir = safeDirPath(raw.worktree_dir, "context.worktree_dir", errors);
    const ephemeralWorktreeDir = safeDirPath(
      raw.ephemeral_worktree_dir,
      "context.ephemeral_worktree_dir",
      errors,
    );

    const rolePreambles: Record<string, string> = {};
    if (raw.roles !== undefined) {
      if (raw.roles === null || typeof raw.roles !== "object" || Array.isArray(raw.roles)) {
        errors.push("context.roles: table expected");
      } else {
        for (const [roleName, entry] of Object.entries(raw.roles as Record<string, unknown>)) {
          const where = `context.roles.${roleName}`;
          if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
            errors.push(`${where}: table expected`);
            continue;
          }
          const t = entry as Record<string, unknown>;
          const rp = loadTextOrFile(
            t.preamble,
            t.preamble_file,
            `${where}.preamble`,
            readRelative,
            errors,
          );
          if (rp !== undefined) rolePreambles[roleName] = rp;
        }
      }
    }

    const labels: Record<string, string> = {};
    if (raw.labels !== undefined) {
      if (raw.labels === null || typeof raw.labels !== "object" || Array.isArray(raw.labels)) {
        errors.push("context.labels: table expected");
      } else {
        for (const [k, v] of Object.entries(raw.labels as Record<string, unknown>)) {
          if (typeof v !== "string") {
            errors.push(`context.labels.${k}: string expected`);
          } else {
            labels[k] = v;
          }
        }
      }
    }

    return new ProjectContext({
      instructionsFile,
      preamble,
      defaultPrompt,
      worktreeDir,
      ephemeralWorktreeDir,
      rolePreambles,
      labels,
    });
  }
}
