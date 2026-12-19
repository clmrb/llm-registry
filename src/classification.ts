/**
 * Configurable data classification policy: ordered sensitivity levels,
 * mandatory blocked classes, path glob rules, and text/keyword matching.
 *
 * A classification policy may be loaded from a dedicated TOML file referenced
 * by the registry (`classification = "classification.toml"`), declared inline
 * under `[classification]` / `[[data_class]]`, or derived from the shorthand
 * `data_classes = [...]` array.
 */
import { parseToml } from "./toml.ts";

/** Strip Unicode combining diacritics and lowercase text for accent-insensitive matching. */
export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Compile a git-style pathspec glob (`**`, `*`, `?`) into a RegExp matching
 * repository-relative forward-slash paths.
 */
export function compileGlob(pattern: string): RegExp {
  const norm = pattern.replace(/\\/g, "/").replace(/^\/+/, "");
  let out = "^";
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += escapeRegex(ch);
    }
  }
  out += "$";
  return new RegExp(out);
}

/** Options accepted when constructing a {@link DataClassDef}. */
export interface DataClassDefInit {
  /** Unique class name (e.g. "public", "internal", "private", "secret"). */
  name: string;
  /** True when data of this class must never be sent to any provider or target. */
  blocked?: boolean;
  /** Word-start stems matched against normalized message text. */
  keywords?: readonly string[];
  /** Regular expression sources matched against normalized message text. */
  patterns?: readonly string[];
}

/** Definition of one data class in an ordered classification scale. */
export class DataClassDef {
  /** Unique class name. */
  readonly name: string;
  /** True when this class is forbidden to every provider and generated target. */
  readonly blocked: boolean;
  /** Normalized word-start keyword stems associated with this class. */
  readonly keywords: readonly string[];
  /** Raw regex sources associated with this class. */
  readonly patterns: readonly string[];
  readonly #keywordMatchers: readonly RegExp[];
  readonly #patternMatchers: readonly RegExp[];

  /** Create a validated data class definition. */
  constructor(init: DataClassDefInit) {
    this.name = init.name;
    this.blocked = init.blocked === true;
    const kw = (init.keywords ?? []).map((k) => normalizeText(k).trim()).filter((k) => k !== "");
    this.keywords = Object.freeze([...kw]);
    this.patterns = Object.freeze([...(init.patterns ?? [])]);
    this.#keywordMatchers = this.keywords.map(
      (stem) => new RegExp(`(?:^|[^a-z0-9])${escapeRegex(stem)}`),
    );
    this.#patternMatchers = this.patterns.map((src) => new RegExp(src, "i"));
  }

  /** Return true when normalized text matches any keyword stem or regex pattern of this class. */
  matchesNormalizedText(normalized: string, extraKeywords: readonly string[] = []): boolean {
    if (this.#keywordMatchers.some((re) => re.test(normalized))) return true;
    if (this.#patternMatchers.some((re) => re.test(normalized))) return true;
    for (const raw of extraKeywords) {
      const k = normalizeText(raw).trim();
      if (k !== "" && normalized.includes(k)) return true;
    }
    return false;
  }
}

/** One ordered path rule mapping a glob pattern to a declared data class. */
export class PathRule {
  /** Glob pattern (git pathspec style, forward slashes). */
  readonly path: string;
  /** Name of the declared data class assigned on match. */
  readonly klass: string;
  readonly #regex: RegExp;

  /** Create a compiled path classification rule. */
  constructor(pathPattern: string, klass: string) {
    this.path = pathPattern;
    this.klass = klass;
    this.#regex = compileGlob(pathPattern);
  }

  /** Return true when the given relative path matches this rule's glob. */
  matches(relPath: string): boolean {
    const clean = relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    return this.#regex.test(clean);
  }
}

/** Options controlling {@link DataClassification.fromTable} validation. */
export interface ClassificationParseOptions {
  /** Default value for `require_blocked` when omitted from the config. */
  requireBlockedDefault?: boolean;
}

/**
 * Ordered data classification policy with path-glob and text classification.
 *
 * Invariants enforced at construction:
 * - at least one class is declared, with unique names;
 * - when `requireBlocked` is enabled, at least one class has `blocked = true`;
 * - `defaultClass` and `defaultMessageClass` reference declared classes;
 * - every path rule references a declared class;
 * - blocked path rules always take precedence over non-blocked rules.
 */
export class DataClassification {
  /** Ordered definitions, from least to most sensitive. */
  readonly classes: readonly DataClassDef[];
  /** Class assigned to paths that match no rule. */
  readonly defaultClass: string;
  /** Class assigned to text messages that match no keyword or pattern. */
  readonly defaultMessageClass: string;
  /** Ordered path classification rules (first match wins, blocked rules first). */
  readonly rules: readonly PathRule[];
  readonly #byName: ReadonlyMap<string, DataClassDef>;
  readonly #rankByName: ReadonlyMap<string, number>;
  readonly #blockedRules: readonly PathRule[];
  readonly #regularRules: readonly PathRule[];

  /** Create a validated data classification policy. */
  constructor(
    classes: readonly DataClassDef[],
    defaultClass: string,
    defaultMessageClass: string,
    rules: readonly PathRule[] = [],
  ) {
    this.classes = Object.freeze([...classes]);
    this.defaultClass = defaultClass;
    this.defaultMessageClass = defaultMessageClass;
    this.rules = Object.freeze([...rules]);

    const byName = new Map<string, DataClassDef>();
    const rankByName = new Map<string, number>();
    classes.forEach((c, idx) => {
      byName.set(c.name, c);
      rankByName.set(c.name, idx);
    });
    this.#byName = byName;
    this.#rankByName = rankByName;

    const blockedRules: PathRule[] = [];
    const regularRules: PathRule[] = [];
    for (const rule of rules) {
      if (byName.get(rule.klass)?.blocked === true) blockedRules.push(rule);
      else regularRules.push(rule);
    }
    this.#blockedRules = blockedRules;
    this.#regularRules = regularRules;
  }

  /** All declared class names in order from least to most sensitive. */
  get names(): string[] {
    return this.classes.map((c) => c.name);
  }

  /** Declared non-blocked class names in sensitivity order. */
  get usableNames(): string[] {
    return this.classes.filter((c) => !c.blocked).map((c) => c.name);
  }

  /** Declared blocked class names (never admitted by providers or targets). */
  get blockedNames(): string[] {
    return this.classes.filter((c) => c.blocked).map((c) => c.name);
  }

  /** Return true when `name` is a declared data class. */
  has(name: string): boolean {
    return this.#byName.has(name);
  }

  /** Look up a declared class definition by name. */
  get(name: string): DataClassDef | undefined {
    return this.#byName.get(name);
  }

  /** Return true when `name` is a declared blocked class (never sent to any provider). */
  isBlocked(name: string): boolean {
    return this.#byName.get(name)?.blocked === true;
  }

  /** Return the 0-based sensitivity rank of a declared class name, or throw on unknown class. */
  rankOf(name: string): number {
    const rank = this.#rankByName.get(name);
    if (rank === undefined) {
      throw new Error(`unknown class "${name}" (declared: ${this.names.join(", ")})`);
    }
    return rank;
  }

  /** Compare two declared class names by sensitivity order (< 0 if `a` is less sensitive than `b`). */
  compare(a: string, b: string): number {
    return this.rankOf(a) - this.rankOf(b);
  }

  /** Return the most sensitive class among `names`, or `defaultClass` when empty. */
  highest(names: readonly string[]): string {
    if (names.length === 0) return this.defaultClass;
    let best = names[0];
    let bestRank = this.rankOf(best);
    for (let i = 1; i < names.length; i++) {
      const rank = this.rankOf(names[i]);
      if (rank > bestRank) {
        best = names[i];
        bestRank = rank;
      }
    }
    return best;
  }

  /**
   * Classify one repository-relative path. Blocked rules are always evaluated
   * first so a later downgrade rule can never expose a blocked path.
   */
  classifyPath(relPath: string): DataClassDef {
    for (const rule of this.#blockedRules) {
      if (rule.matches(relPath)) return this.#byName.get(rule.klass)!;
    }
    for (const rule of this.#regularRules) {
      if (rule.matches(relPath)) return this.#byName.get(rule.klass)!;
    }
    return this.#byName.get(this.defaultClass)!;
  }

  /** Classify a set of paths by returning the highest sensitivity class among them. */
  classifyPaths(relPaths: readonly string[]): DataClassDef {
    if (relPaths.length === 0) return this.#byName.get(this.defaultClass)!;
    const matched = relPaths.map((p) => this.classifyPath(p).name);
    return this.#byName.get(this.highest(matched))!;
  }

  /**
   * Classify free text (e.g. a human chat message) against class keywords and
   * regex patterns. Returns the highest matching class, or `defaultMessageClass`
   * when nothing matches.
   */
  classifyText(
    text: string,
    extraKeywords: Readonly<Record<string, readonly string[]>> = {},
  ): DataClassDef {
    const normalized = normalizeText(text);
    let matched: DataClassDef | null = null;
    for (const def of this.classes) {
      const extras = extraKeywords[def.name] ?? [];
      if (def.matchesNormalizedText(normalized, extras)) {
        matched = def;
      }
    }
    return matched ?? this.#byName.get(this.defaultMessageClass)!;
  }

  /** Build a simple policy from an ordered list of non-blocked class names (shorthand form). */
  static fromNames(names: readonly string[]): DataClassification {
    if (names.length === 0) throw new Error("data_classes: non-empty array of strings expected");
    if (new Set(names).size !== names.length) throw new Error("data_classes: duplicate class name");
    const defs = names.map((name) => new DataClassDef({ name }));
    return new DataClassification(defs, names[names.length - 1], names[0], []);
  }

  /** Parse a standalone `classification.toml` document into a validated {@link DataClassification}. */
  static fromToml(src: string, options: ClassificationParseOptions = {}): DataClassification {
    const raw = parseToml(src) as Record<string, unknown>;
    const errors: string[] = [];
    const policy = DataClassification.fromTable(raw, errors, options);
    if (errors.length > 0) {
      throw new Error(`invalid classification:\n- ${errors.join("\n- ")}`);
    }
    return policy;
  }

  /** Parse a TOML table (standalone file or `[classification]` section) and collect validation errors. */
  static fromTable(
    raw: Record<string, unknown>,
    errors: string[],
    options: ClassificationParseOptions = {},
  ): DataClassification {
    const rawClasses = raw.class ?? raw.classes;
    const defs: DataClassDef[] = [];
    const seen = new Set<string>();

    if (!Array.isArray(rawClasses) || rawClasses.length === 0) {
      errors.push("classification.class: non-empty array of [[class]] tables expected");
    } else {
      rawClasses.forEach((entry, idx) => {
        const where = `classification.class[${idx}]`;
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
          errors.push(`${where}: table expected`);
          return;
        }
        const t = entry as Record<string, unknown>;
        const name = typeof t.name === "string" && t.name !== "" ? t.name : null;
        if (name === null) {
          errors.push(`${where}.name: non-empty string expected`);
          return;
        }
        if (seen.has(name)) {
          errors.push(`${where}.name: duplicate class "${name}"`);
          return;
        }
        seen.add(name);
        if (t.blocked !== undefined && typeof t.blocked !== "boolean") {
          errors.push(`${where}.blocked: boolean expected`);
        }
        const keywords: string[] = [];
        if (t.keywords !== undefined) {
          if (
            !Array.isArray(t.keywords) ||
            t.keywords.some((x) => typeof x !== "string" || x === "")
          ) {
            errors.push(`${where}.keywords: array of non-empty strings expected`);
          } else {
            keywords.push(...(t.keywords as string[]));
          }
        }
        const patterns: string[] = [];
        if (t.patterns !== undefined) {
          if (
            !Array.isArray(t.patterns) ||
            t.patterns.some((x) => typeof x !== "string" || x === "")
          ) {
            errors.push(`${where}.patterns: array of regex strings expected`);
          } else {
            for (const p of t.patterns as string[]) {
              try {
                new RegExp(p, "i");
                patterns.push(p);
              } catch {
                errors.push(`${where}.patterns: invalid regular expression "${p}"`);
              }
            }
          }
        }
        defs.push(new DataClassDef({ name, blocked: t.blocked === true, keywords, patterns }));
      });
    }

    const requireBlocked =
      typeof raw.require_blocked === "boolean"
        ? raw.require_blocked
        : (options.requireBlockedDefault ?? true);
    if (raw.require_blocked !== undefined && typeof raw.require_blocked !== "boolean") {
      errors.push("classification.require_blocked: boolean expected");
    }
    if (requireBlocked && defs.length > 0 && !defs.some((d) => d.blocked)) {
      errors.push(
        "classification: at least one class with blocked = true is required (set require_blocked = false to opt out)",
      );
    }

    const usable = defs.filter((d) => !d.blocked);
    const fallbackDefault = usable[usable.length - 1]?.name ?? defs[defs.length - 1]?.name ?? "";
    const fallbackMessage = usable[0]?.name ?? fallbackDefault;

    let defaultClass = fallbackDefault;
    if (raw.default !== undefined) {
      if (typeof raw.default !== "string" || raw.default === "") {
        errors.push("classification.default: non-empty string expected");
      } else if (!seen.has(raw.default)) {
        errors.push(`classification.default: unknown class "${raw.default}"`);
      } else {
        defaultClass = raw.default;
      }
    }

    let defaultMessageClass = fallbackMessage;
    if (raw.default_message !== undefined) {
      if (typeof raw.default_message !== "string" || raw.default_message === "") {
        errors.push("classification.default_message: non-empty string expected");
      } else if (!seen.has(raw.default_message)) {
        errors.push(`classification.default_message: unknown class "${raw.default_message}"`);
      } else {
        defaultMessageClass = raw.default_message;
      }
    }

    const rules: PathRule[] = [];
    const rawRules = raw.rule ?? raw.rules;
    if (rawRules !== undefined) {
      if (!Array.isArray(rawRules)) {
        errors.push("classification.rule: array of [[rule]] tables expected");
      } else {
        rawRules.forEach((entry, idx) => {
          const where = `classification.rule[${idx}]`;
          if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
            errors.push(`${where}: table expected`);
            return;
          }
          const r = entry as Record<string, unknown>;
          const pathPattern = typeof r.path === "string" && r.path !== "" ? r.path : null;
          const klass = typeof r.class === "string" && r.class !== "" ? r.class : null;
          if (pathPattern === null) errors.push(`${where}.path: non-empty glob string expected`);
          if (klass === null) errors.push(`${where}.class: non-empty class name expected`);
          else if (!seen.has(klass)) errors.push(`${where}.class: unknown class "${klass}"`);
          if (pathPattern !== null && klass !== null && seen.has(klass)) {
            rules.push(new PathRule(pathPattern, klass));
          }
        });
      }
    }

    return new DataClassification(defs, defaultClass, defaultMessageClass, rules);
  }
}
