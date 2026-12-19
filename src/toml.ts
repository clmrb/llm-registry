/**
 * Minimal TOML parser for the registry and its options — zero dependencies.
 *
 * Supports the subset used by llm-registry files: `#` comments, `key = value`
 * pairs, `[dotted.table]`, `[[dotted.array_of_tables]]`, basic ("...") and
 * literal ('...') strings, numbers, booleans, inline tables and arrays
 * (single or multi-line). Values of other shapes are rejected, so a config
 * that parses here is a config llm-registry can reason about.
 */

function stripComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inDouble) {
      if (c === "\\") i++;
      else if (c === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (c === "'") inSingle = false;
      continue;
    }
    if (c === '"') inDouble = true;
    else if (c === "'") inSingle = true;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

/** Bracket depth of a buffer, ignoring quoted sections: <= 0 means a complete value. */
function bracketBalance(s: string): number {
  let balance = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inDouble) {
      if (c === "\\") i++;
      else if (c === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (c === "'") inSingle = false;
      continue;
    }
    if (c === '"') inDouble = true;
    else if (c === "'") inSingle = true;
    else if (c === "[" || c === "{") balance++;
    else if (c === "]" || c === "}") balance--;
  }
  return balance;
}

/** Split on a separator at the top level, ignoring quoted sections and nesting. */
function splitTop(s: string, sep: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inDouble) {
      current += c;
      if (c === "\\") current += s[++i] ?? "";
      else if (c === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      current += c;
      if (c === "'") inSingle = false;
      continue;
    }
    if (c === '"') inDouble = true;
    else if (c === "'") inSingle = true;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    if (c === sep && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  parts.push(current);
  return parts;
}

function firstEquals(s: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inDouble) {
      if (c === "\\") i++;
      else if (c === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (c === "'") inSingle = false;
      continue;
    }
    if (c === '"') inDouble = true;
    else if (c === "'") inSingle = true;
    else if (c === "=") return i;
  }
  return -1;
}

function parseValue(raw: string): unknown {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) return JSON.parse(v);
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1);
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return splitTop(inner, ",")
      .map((p) => p.trim())
      .filter((p) => p !== "")
      .map((p) => parseValue(stripComment(p)));
  }
  if (v.startsWith("{") && v.endsWith("}")) {
    const inner = v.slice(1, -1).trim();
    const obj: Record<string, unknown> = {};
    if (inner) {
      for (const part of splitTop(inner, ",")) {
        const p = stripComment(part).trim();
        if (!p) continue;
        const eq = firstEquals(p);
        if (eq < 0) throw new Error(`TOML: invalid inline table entry: ${p}`);
        obj[p.slice(0, eq).trim()] = parseValue(p.slice(eq + 1));
      }
    }
    return obj;
  }
  if (v === "true") return true;
  if (v === "false") return false;
  const num = Number(v);
  if (v !== "" && !Number.isNaN(num)) return num;
  throw new Error(`TOML: unsupported value: ${raw}`);
}

type Table = Record<string, unknown>;

function isTable(v: unknown): v is Table {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Walk a dotted path, entering the last element of arrays of tables on the way. */
function walkPath(root: Table, keys: string[]): Table {
  let obj = root;
  for (const k of keys) {
    if (Array.isArray(obj[k])) {
      obj = obj[k][obj[k].length - 1] as Table;
    } else if (isTable(obj[k])) {
      obj = obj[k] as Table;
    } else {
      obj[k] = {};
      obj = obj[k] as Table;
    }
  }
  return obj;
}

export function parseToml(src: string): Table {
  const root: Table = {};
  let current: Table = root;
  let buf = "";
  const flush = (): void => {
    const t = buf.trim();
    buf = "";
    if (!t) return;
    const eq = firstEquals(t);
    if (eq < 0) throw new Error(`TOML: line without '=': ${t}`);
    const key = t.slice(0, eq).trim();
    if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error(`TOML: invalid key: ${key}`);
    current[key] = parseValue(t.slice(eq + 1));
  };
  for (const rawLine of src.split("\n")) {
    const line = stripComment(rawLine);
    if (buf) {
      buf += " " + line.trim();
      if (bracketBalance(buf) <= 0) {
        flush();
      }
      continue;
    }
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith("[[") && t.endsWith("]]")) {
      const name = t.slice(2, -2).trim();
      const keys = name.split(".");
      const parent = keys.length === 1 ? root : walkPath(root, keys.slice(0, -1));
      const last = keys[keys.length - 1];
      let arr = parent[last];
      if (arr === undefined) {
        arr = [];
        parent[last] = arr;
      }
      if (!Array.isArray(arr)) throw new Error(`TOML: [[${name}]] on a non-array value`);
      const item: Table = {};
      arr.push(item);
      current = item;
      continue;
    }
    if (t.startsWith("[") && t.endsWith("]")) {
      current = walkPath(root, t.slice(1, -1).trim().split("."));
      continue;
    }
    buf = t;
    if (bracketBalance(buf) <= 0) {
      flush();
    }
  }
  if (buf.trim()) throw new Error(`TOML: incomplete entry at end of file: ${buf}`);
  return root;
}
