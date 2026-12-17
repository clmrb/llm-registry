import { test } from "node:test";
import assert from "node:assert/strict";
import { parseToml } from "./toml.ts";

test("toml: comments, scalars, arrays and tables", () => {
  const t = parseToml(`
# comment
name = "value"          # trailing comment
count = 3
flag = true
list = ["a", "b"]

[table]
key = 'literal'

[table.nested]
n = -1.5
`);
  assert.equal(t.name, "value");
  assert.equal(t.count, 3);
  assert.equal(t.flag, true);
  assert.deepEqual(t.list, ["a", "b"]);
  assert.equal((t.table as Record<string, unknown>).key, "literal");
  assert.equal(((t.table as Record<string, unknown>).nested as Record<string, number>).n, -1.5);
});

test("toml: multi-line arrays", () => {
  const t = parseToml("list = [\n  \"a\",\n  \"b\", # comment\n]\n");
  assert.deepEqual(t.list, ["a", "b"]);
});

test("toml: arrays of tables, with dotted paths", () => {
  const t = parseToml(`
[[target]]
path = "a.yaml"

[[target]]
path = "b.yaml"

[[target.options]]
x = 1
`);
  const targets = t.target as Record<string, unknown>[];
  assert.equal(targets.length, 2);
  assert.equal((targets[1] as Record<string, unknown>).path, "b.yaml");
  // [[target.options]] is itself an array of tables, nested in the last [[target]].
  assert.deepEqual((targets[1] as Record<string, unknown>).options, [{ x: 1 }]);
});

test("toml: inline tables and escapes", () => {
  const t = parseToml('pair = { a = "x", b = 2 }\nq = "tab\\there"\n');
  assert.deepEqual(t.pair, { a: "x", b: 2 });
  assert.equal(t.q, "tab\there");
});

test("toml: invalid input fails loudly", () => {
  assert.throws(() => parseToml("no equals sign"), /=/);
  assert.throws(() => parseToml("x = @"), /unsupported value/);
  assert.throws(() => parseToml("x = [1, 2"), /incomplete entry/);
});
