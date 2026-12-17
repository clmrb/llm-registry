import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseRegistry,
  renderTarget,
  resolveRole,
  servableLinks,
  publishedAliases,
  syncErrors,
  MARK_BEGIN,
  MARK_END,
  type Registry,
} from "./llm-registry.ts";

const here = dirname(fileURLToPath(import.meta.url));
const exampleSrc = readFileSync(join(here, "..", "registry.example.toml"), "utf8");

// Fixture registry: a self-hosted provider serving every class, a cloud provider
// for public only, and a "cli" subscription provider no gateway ever serves.
const FIXTURE = `
data_classes = ["public", "internal", "private"]

[providers.self-hosted]
kind = "openai"
base_url = "http://llm.internal.example/v1"
api_key_env = "SELF_HOSTED_API_KEY"
data_classes = ["public", "internal", "private"]
timeout = 1200

[providers.cloud]
kind = "openai"
base_url = "https://api.cloud.example/v1"
api_key_env = "CLOUD_API_KEY"
data_classes = ["public"]

[providers.subscription]
kind = "cli"
data_classes = ["public", "internal"]

[models.local-small]
provider = "self-hosted"
id = "small-model"
capabilities = ["quick"]
family = "example"
reasoning = true

[models.local-big]
provider = "self-hosted"
id = "big-model"
capabilities = ["code-agent"]
family = "other"

[models.cloud-big]
provider = "cloud"
id = "big-cloud-model"
capabilities = ["code-agent"]
family = "cloud"

[models.sub-big]
provider = "subscription"
id = "sub-big-1"
capabilities = ["code-agent"]
family = "sub"

[roles.executor]
chain = ["local-small", "cloud-big"]

[roles.reviewer]
chain = ["local-big"]
differ_from = "executor"

[roles.quick]
chain = ["cloud-big", "local-small", "sub-big"]
`;

test("example registry parses, targets validate", () => {
  const reg = parseRegistry(exampleSrc);
  assert.deepEqual(reg.dataClasses, ["public", "internal", "private"]);
  assert.equal(reg.targets.length, 10);
});

test("fixture registry parses with expected roles", () => {
  const reg = parseRegistry(FIXTURE);
  assert.deepEqual(Object.keys(reg.roles), ["executor", "reviewer", "quick"]);
});

test("class rules: a class gateway serves only links whose provider admits it", () => {
  const reg = parseRegistry(FIXTURE);
  // private: only the self-hosted provider admits it.
  assert.deepEqual(servableLinks(reg, reg.roles.executor, "private"), ["local-small"]);
  // public: the cloud link of executor is servable too.
  assert.deepEqual(servableLinks(reg, reg.roles.executor, "public"), ["local-small", "cloud-big"]);
});

test("a cli provider is never served by a gateway", () => {
  const reg = parseRegistry(FIXTURE);
  const publicAliases = publishedAliases(reg, "public").map(({ alias }) => alias);
  assert.deepEqual(publicAliases, ["executor", "reviewer", "quick", "local-small", "local-big", "cloud-big"]);
  // sub-big never appears: its provider is kind = "cli".
  for (const { alias, backing } of publishedAliases(reg, "public")) {
    assert.notEqual(reg.providers[reg.models[backing].provider].kind, "cli", `${alias} must not be cli-backed`);
  }
});

test("differ_from: a shared head family is rejected, a different one is accepted", () => {
  const sameFamily = FIXTURE + `
[models.local-clone]
provider = "self-hosted"
id = "clone-model"
capabilities = ["review"]
family = "example"

[roles.second]
chain = ["local-clone"]
differ_from = "executor"
`;
  assert.throws(() => parseRegistry(sameFamily), /differ_from/);
  // The fixture reviewer (family "other") already proves the accepted case.
  assert.doesNotThrow(() => parseRegistry(FIXTURE));
});

test("validation: unknown class, provider, alias and role are rejected", () => {
  assert.throws(() => parseRegistry(FIXTURE.replace('"private"]', '"secret"]')), /unknown class/);
  assert.throws(() => parseRegistry(FIXTURE.replace('provider = "cloud"', 'provider = "ghost"')), /unknown provider/);
  assert.throws(() => parseRegistry(FIXTURE.replace('chain = ["local-big"]', 'chain = ["ghost"]')), /unknown model alias/);
  assert.throws(() => parseRegistry(FIXTURE.replace('differ_from = "executor"', 'differ_from = "ghost"')), /unknown role/);
});

test("resolve: the head link follows the class", () => {
  const reg = parseRegistry(FIXTURE);
  assert.deepEqual(resolveRole(reg, "executor", "private"), {
    role: "executor",
    klass: "private",
    head: "local-small",
    model: "small-model",
    provider: "self-hosted",
    provider_kind: "openai",
    chain: ["local-small", "cloud-big"],
    admitted: ["local-small"],
  });
  // public: the cloud link is admissible, the local head still wins as the first link.
  assert.equal(resolveRole(reg, "executor", "public").head, "local-small");
  assert.deepEqual(resolveRole(reg, "quick", "public").admitted, ["cloud-big", "local-small", "sub-big"]);
});

test("resolve: no link for the class fails cleanly", () => {
  const reg = parseRegistry(FIXTURE + '\n[roles.cloud-only]\nchain = ["cloud-big"]\n');
  assert.throws(() => resolveRole(reg, "cloud-only", "internal"), /no link/);
  assert.throws(() => resolveRole(reg, "ghost", "public"), /unknown role/);
  assert.throws(() => resolveRole(reg, "executor", "ghost"), /unknown class/);
});

/** In-memory target store, mirroring what regen writes to disk. */
function writeAll(reg: Registry, outputs: Map<string, string>): void {
  const wrap = (inner: string) => `# manual header\n${MARK_BEGIN}\n${inner}\n${MARK_END}\n`;
  for (const spec of reg.targets) {
    const content = renderTarget(reg, spec);
    outputs.set(spec.path, spec.block ? wrap(content) : content);
  }
}

test("check passes right after regen, fails when the registry changes without regen", () => {
  const reg = parseRegistry(FIXTURE + '\n[[target]]\npath = "out/litellm.yaml"\nformat = "litellm"\nclass = "private"\n');
  const outputs = new Map<string, string>();
  writeAll(reg, outputs);
  const read = (path: string): string | null => outputs.get(path) ?? null;
  assert.deepEqual(syncErrors(reg, read), []);
  // Same store, a chain changed without regen: check fails (quick has no differ_from, so the
  // change stays valid and only the rendered target goes stale).
  const modified = parseRegistry(FIXTURE.replace('chain = ["cloud-big", "local-small", "sub-big"]', 'chain = ["local-small"]') + '\n[[target]]\npath = "out/litellm.yaml"\nformat = "litellm"\nclass = "private"\n');
  const errors = syncErrors(modified, read);
  assert.ok(errors.length > 0, "check must fail after a registry change without regen");
  assert.ok(errors.every((e) => e.includes("not in sync")), errors.join("\n"));
  // Regen from the modified registry: back in sync (idempotent).
  writeAll(modified, outputs);
  assert.deepEqual(syncErrors(modified, read), []);
});

test("check: missing target and broken markers are reported", () => {
  const reg = parseRegistry(FIXTURE + '\n[[target]]\npath = "out/missing.yaml"\nformat = "litellm"\nclass = "private"\n');
  assert.ok(syncErrors(reg, () => null).every((e) => e.includes("missing")));
  const blocky = parseRegistry(FIXTURE + '\n[[target]]\npath = "out/block.txt"\nformat = "litellm"\nclass = "private"\nblock = true\n');
  const broken = new Map([["out/block.txt", "no markers here\n"]]);
  assert.ok(syncErrors(blocky, (p) => broken.get(p) ?? null).some((e) => e.includes("markers")));
});

test("regen is deterministic: two renders produce identical bytes", () => {
  const reg = parseRegistry(exampleSrc);
  for (const spec of reg.targets) {
    assert.equal(renderTarget(reg, spec), renderTarget(parseRegistry(exampleSrc), spec));
  }
});
