import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  LlmRegistry,
  MARK_BEGIN,
  MARK_END,
  main,
  parseRegistry,
  publishedAliases,
  type Registry,
  renderTarget,
  resolveRole,
  servableLinks,
  syncErrors,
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
  assert.deepEqual(publicAliases, [
    "executor",
    "reviewer",
    "quick",
    "local-small",
    "local-big",
    "cloud-big",
  ]);
  // sub-big never appears: its provider is kind = "cli".
  for (const { alias, backing } of publishedAliases(reg, "public")) {
    assert.notEqual(
      reg.providers[reg.models[backing].provider].kind,
      "cli",
      `${alias} must not be cli-backed`,
    );
  }
});

test("differ_from: a shared head family is rejected, a different one is accepted", () => {
  const sameFamily =
    FIXTURE +
    `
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
  assert.throws(
    () => parseRegistry(FIXTURE.replace('provider = "cloud"', 'provider = "ghost"')),
    /unknown provider/,
  );
  assert.throws(
    () => parseRegistry(FIXTURE.replace('chain = ["local-big"]', 'chain = ["ghost"]')),
    /unknown model alias/,
  );
  assert.throws(
    () => parseRegistry(FIXTURE.replace('differ_from = "executor"', 'differ_from = "ghost"')),
    /unknown role/,
  );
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
  assert.deepEqual(resolveRole(reg, "quick", "public").admitted, [
    "cloud-big",
    "local-small",
    "sub-big",
  ]);
});

test("resolve: no link for the class fails cleanly", () => {
  const reg = parseRegistry(`${FIXTURE}\n[roles.cloud-only]\nchain = ["cloud-big"]\n`);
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
  const reg = parseRegistry(
    `${FIXTURE}\n[[target]]\npath = "out/litellm.yaml"\nformat = "litellm"\nclass = "private"\n`,
  );
  const outputs = new Map<string, string>();
  writeAll(reg, outputs);
  const read = (path: string): string | null => outputs.get(path) ?? null;
  assert.deepEqual(syncErrors(reg, read), []);
  // Same store, a chain changed without regen: check fails (quick has no differ_from, so the
  // change stays valid and only the rendered target goes stale).
  const modified = parseRegistry(
    FIXTURE.replace('chain = ["cloud-big", "local-small", "sub-big"]', 'chain = ["local-small"]') +
      '\n[[target]]\npath = "out/litellm.yaml"\nformat = "litellm"\nclass = "private"\n',
  );
  const errors = syncErrors(modified, read);
  assert.ok(errors.length > 0, "check must fail after a registry change without regen");
  assert.ok(
    errors.every((e) => e.includes("not in sync")),
    errors.join("\n"),
  );
  // Regen from the modified registry: back in sync (idempotent).
  writeAll(modified, outputs);
  assert.deepEqual(syncErrors(modified, read), []);
});

test("check: missing target and broken markers are reported", () => {
  const reg = parseRegistry(
    `${FIXTURE}\n[[target]]\npath = "out/missing.yaml"\nformat = "litellm"\nclass = "private"\n`,
  );
  assert.ok(syncErrors(reg, () => null).every((e) => e.includes("missing")));
  const blocky = parseRegistry(
    FIXTURE +
      '\n[[target]]\npath = "out/block.txt"\nformat = "litellm"\nclass = "private"\nblock = true\n',
  );
  const broken = new Map([["out/block.txt", "no markers here\n"]]);
  assert.ok(syncErrors(blocky, (p) => broken.get(p) ?? null).some((e) => e.includes("markers")));
});

test("regen is deterministic: two renders produce identical bytes", () => {
  const reg = parseRegistry(exampleSrc);
  for (const spec of reg.targets) {
    assert.equal(renderTarget(reg, spec), renderTarget(parseRegistry(exampleSrc), spec));
  }
});

test("OO LlmRegistry loads external classification.toml + context.toml, enforces blocked class and interactive_only_classes", () => {
  const files = new Map<string, string>([
    [
      "policy/classification.toml",
      `
default = "restricted"
default_message = "standard"

[[class]]
name = "open"

[[class]]
name = "standard"

[[class]]
name = "restricted"
keywords = ["salary"]

[[class]]
name = "vault"
blocked = true

[[rule]]
path = "**/*.key"
class = "vault"

[[rule]]
path = "docs/**"
class = "standard"
`,
    ],
    [
      "policy/context.toml",
      `
instructions_file = "AGENTS.md"
preamble = "Run {role} on {model} ({class}); read {instructions_file}."
default_prompt = "Read the spec in this worktree."

[labels]
relay_name = "Dispatcher"
`,
    ],
  ]);

  const regSrc = `
classification = "policy/classification.toml"
context = "policy/context.toml"

[providers.local]
kind = "openai"
base_url = "http://llm.internal.example/v1"
data_classes = ["open", "standard", "restricted"]

[providers.sub]
kind = "cli"
data_classes = ["open", "standard", "restricted"]
interactive_only_classes = ["restricted"]

[models.local-coder]
provider = "local"
id = "coder-32k"
capabilities = ["code-agent"]
family = "alpha"
context_window = 32768
thinking = "low"
warnings = ["Context limited to 32k tokens; prefer small units."]
harness_notes = "Disable extended thinking for large code generation."

[models.sub-coder]
provider = "sub"
id = "sub-coder-1"
capabilities = ["code-agent"]
family = "beta"

[roles.executor]
chain = ["sub-coder", "local-coder"]
`;

  const reg = LlmRegistry.parse(regSrc, { readFile: (p) => files.get(p) ?? null });
  assert.deepEqual(reg.dataClasses, ["open", "standard", "restricted", "vault"]);
  assert.equal(reg.classifyPath("certs/tls.key").name, "vault");
  assert.equal(reg.classifyText("monthly salary update").name, "restricted");

  // Interactive mode allows sub-coder for restricted; non-interactive mode falls back to local-coder.
  const interactive = reg.resolve("executor", "restricted", { mode: "interactive" });
  assert.equal(interactive.head, "sub-coder");

  const unattended = reg.resolve("executor", "restricted", { mode: "non-interactive" });
  assert.equal(unattended.head, "local-coder");
  assert.equal(unattended.context_window, 32768);
  assert.equal(unattended.thinking, "low");
  assert.deepEqual(unattended.warnings, ["Context limited to 32k tokens; prefer small units."]);
  assert.equal(unattended.harness_notes, "Disable extended thinking for large code generation.");

  // Context renders from the resolved role.
  assert.equal(
    reg.context.renderPreamble({
      role: unattended.role,
      model: unattended.model,
      class: unattended.klass,
    }),
    "Run executor on coder-32k (restricted); read AGENTS.md.",
  );

  // Blocked class can never be resolved.
  assert.throws(() => reg.resolve("executor", "vault"), /blocked/);

  // Provider or target admitting a blocked class is rejected at parse time.
  assert.throws(
    () =>
      LlmRegistry.parse(regSrc.replace('["open", "standard", "restricted"]', '["open", "vault"]'), {
        readFile: (p) => files.get(p) ?? null,
      }),
    /blocked class "vault"/,
  );
  assert.throws(
    () =>
      LlmRegistry.parse(
        `${regSrc}\n[[target]]\npath = "out/litellm.yaml"\nformat = "litellm"\nclass = "vault"\n`,
        { readFile: (p) => files.get(p) ?? null },
      ),
    /blocked class "vault"/,
  );

  // skipProviders skips exhausted links and surfaces them in skipped.
  const skipped = reg.resolve("executor", "standard", { skipProviders: new Set(["sub"]) });
  assert.equal(skipped.head, "local-coder");
  assert.deepEqual(skipped.skipped, ["sub-coder"]);
});

test("CLI supports --root, resolve warnings, classify, context, and classes", () => {
  const dir = mkdtempSync(join(tmpdir(), "llm-registry-cli."));
  try {
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(
      join(dir, "config/classification.toml"),
      `default = "private"
default_message = "internal"
[[class]]
name = "public"
[[class]]
name = "internal"
[[class]]
name = "private"
keywords = ["medical"]
[[class]]
name = "secret"
blocked = true
[[rule]]
path = "**/*.env"
class = "secret"
`,
    );
    writeFileSync(
      join(dir, "config/context.toml"),
      `instructions_file = "AGENTS.md"
preamble = "Task {role} ({model}, {class}) — {instructions_file}"
default_prompt = "Follow the spec."
[labels]
relay = "Pilot"
`,
    );
    writeFileSync(
      join(dir, "config/llm.toml"),
      `classification = "config/classification.toml"
context = "config/context.toml"

[providers.local]
kind = "openai"
base_url = "http://llm.internal.example/v1"
data_classes = ["public", "internal", "private"]

[models.small]
provider = "local"
id = "small-1"
capabilities = ["quick"]
family = "f1"
context_window = 32768
thinking = "low"
warnings = ["Small context window"]

[roles.quick]
chain = ["small"]
`,
    );

    const capture = (argv: string[]): { code: number; out: string } => {
      const lines: string[] = [];
      const orig = console.log;
      console.log = (...args: unknown[]) => lines.push(args.join(" "));
      try {
        const code = main(argv, join(dir, "config/llm.toml"));
        return { code, out: lines.join("\n") };
      } finally {
        console.log = orig;
      }
    };

    const base = ["--root", dir, "--registry", join(dir, "config/llm.toml")];
    const resolved = capture([...base, "resolve", "quick", "--class", "private"]);
    assert.equal(resolved.code, 0);
    assert.match(resolved.out, /context_window=32768/);
    assert.match(resolved.out, /thinking=low/);
    assert.match(resolved.out, /warning=Small context window/);

    const clsPath = capture([...base, "classify", "--path", "app/.env"]);
    assert.equal(clsPath.code, 0);
    assert.match(clsPath.out, /class=secret\nblocked=true/);

    const clsText = capture([...base, "classify", "--text", "medical appointment"]);
    assert.equal(clsText.code, 0);
    assert.match(clsText.out, /class=private\nblocked=false/);

    const preamble = capture([...base, "context", "preamble", "quick", "--class", "internal"]);
    assert.equal(preamble.code, 0);
    assert.equal(preamble.out, "Task quick (small-1, internal) — AGENTS.md");

    const prompt = capture([...base, "context", "default-prompt"]);
    assert.equal(prompt.code, 0);
    assert.equal(prompt.out, "Follow the spec.");

    const usable = capture([...base, "classes", "--usable"]);
    assert.equal(usable.code, 0);
    assert.equal(usable.out, "public\ninternal\nprivate");

    // Default worktree directories when not configured in context.toml
    const wtDefault = capture([...base, "context", "worktree-dir"]);
    assert.equal(wtDefault.code, 0);
    assert.equal(wtDefault.out, "..");

    const wtDefaultBase = capture([...base, "context", "worktree-dir", "--base", "/srv/repos/app"]);
    assert.equal(wtDefaultBase.code, 0);
    assert.equal(wtDefaultBase.out, resolve("/srv/repos/app", ".."));

    const ephDefault = capture([...base, "context", "ephemeral-worktree-dir"]);
    assert.equal(ephDefault.code, 0);
    assert.equal(ephDefault.out, "../.agent-runs");

    const ephDefaultBase = capture([
      ...base,
      "context",
      "ephemeral-worktree-dir",
      "--base=/srv/repos/app",
    ]);
    assert.equal(ephDefaultBase.code, 0);
    assert.equal(ephDefaultBase.out, resolve("/srv/repos/app", "../.agent-runs"));

    // Configured worktree directories in context.toml
    writeFileSync(
      join(dir, "config/context.toml"),
      `instructions_file = "AGENTS.md"
preamble = "Task {role} ({model}, {class}) — {instructions_file}"
default_prompt = "Follow the spec."
worktree_dir = "../.worktrees"
ephemeral_worktree_dir = "../.runs"
[labels]
relay = "Pilot"
`,
    );

    const wtConfigured = capture([...base, "context", "worktree-dir"]);
    assert.equal(wtConfigured.code, 0);
    assert.equal(wtConfigured.out, "../.worktrees");

    const wtConfiguredBase = capture([
      ...base,
      "context",
      "worktree-dir",
      "--base",
      "/srv/repos/app",
    ]);
    assert.equal(wtConfiguredBase.code, 0);
    assert.equal(wtConfiguredBase.out, resolve("/srv/repos/app", "../.worktrees"));

    const ephConfigured = capture([...base, "context", "ephemeral-worktree-dir"]);
    assert.equal(ephConfigured.code, 0);
    assert.equal(ephConfigured.out, "../.runs");

    const ephConfiguredBase = capture([
      ...base,
      "context",
      "ephemeral-worktree-dir",
      "--base",
      "/srv/repos/app",
    ]);
    assert.equal(ephConfiguredBase.code, 0);
    assert.equal(ephConfiguredBase.out, resolve("/srv/repos/app", "../.runs"));

    const badUsage = capture([...base, "context", "worktree-dir", "--base"]);
    assert.equal(badUsage.code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- provider harness and --skip-provider ----

const HARNESS_REG = `
data_classes = ["public", "private"]

[providers.sub]
kind = "cli"
harness = "agent-cli"
data_classes = ["public", "private"]
interactive_only_classes = ["private"]

[providers.api]
kind = "openai"
base_url = "http://llm.example.test/v1"
api_key_env = "API_KEY"
data_classes = ["public"]

[models.sub-coder]
provider = "sub"
id = "sub-coder-1"
capabilities = ["code-agent"]
family = "a"

[models.api-coder]
provider = "api"
id = "api-coder-1"
capabilities = ["code-agent"]
family = "b"

[roles.executor]
chain = ["sub-coder", "api-coder"]
`;

test("a provider declares an optional harness that resolve returns", () => {
  const reg = LlmRegistry.parse(HARNESS_REG);
  assert.equal(reg.providers.sub.harness, "agent-cli");
  assert.equal(reg.providers.api.harness, undefined);
  assert.equal(reg.resolve("executor", "public").harness, "agent-cli");
  // Head moved to a provider without harness: the field is absent.
  const viaApi = reg.resolve("executor", "public", { skipProviders: new Set(["sub"]) });
  assert.equal(viaApi.head, "api-coder");
  assert.equal(viaApi.harness, undefined);
});

test("harness must be a non-empty string", () => {
  assert.throws(
    () => LlmRegistry.parse(HARNESS_REG.replace('harness = "agent-cli"', 'harness = ""')),
    /providers\.sub\.harness: non-empty string expected/,
  );
  assert.throws(
    () => LlmRegistry.parse(HARNESS_REG.replace('harness = "agent-cli"', "harness = 3")),
    /providers\.sub\.harness: non-empty string expected/,
  );
});

test("resolve rejects a skipped provider the registry does not declare", () => {
  const reg = LlmRegistry.parse(HARNESS_REG);
  assert.throws(
    () => reg.resolve("executor", "public", { skipProviders: new Set(["typo"]) }),
    /unknown provider "typo"/,
  );
});

test("CLI resolve accepts --skip-provider (repeated or comma-separated) and prints skipped and harness", () => {
  const dir = mkdtempSync(join(tmpdir(), "llm-registry-skip."));
  try {
    writeFileSync(join(dir, "registry.toml"), HARNESS_REG);
    const run = (args: string[]): { code: number; out: string; err: string } => {
      const out: string[] = [];
      const err: string[] = [];
      const log = console.log;
      const error = console.error;
      console.log = (...a: unknown[]) => out.push(a.join(" "));
      console.error = (...a: unknown[]) => err.push(a.join(" "));
      try {
        const code = main(["--root", dir, ...args], join(dir, "registry.toml"));
        return { code, out: out.join("\n"), err: err.join("\n") };
      } finally {
        console.log = log;
        console.error = error;
      }
    };

    const plain = run(["resolve", "executor", "--class", "public"]);
    assert.equal(plain.code, 0);
    assert.match(plain.out, /^head=sub-coder$/m);
    assert.match(plain.out, /^harness=agent-cli$/m);
    assert.doesNotMatch(plain.out, /^skipped=/m);

    for (const flags of [
      ["--skip-provider", "sub"],
      ["--skip-provider=sub"],
      ["--skip-provider", "sub,sub"],
    ]) {
      const skip = run(["resolve", "executor", "--class", "public", ...flags]);
      assert.equal(skip.code, 0, skip.err);
      assert.match(skip.out, /^head=api-coder$/m);
      assert.match(skip.out, /^skipped=sub-coder$/m);
      assert.doesNotMatch(skip.out, /^harness=/m);
    }

    // Every admissible link skipped: failure, no silent fallback.
    const all = run(["resolve", "executor", "--class", "public", "--skip-provider", "sub,api"]);
    assert.equal(all.code, 1);
    assert.match(all.err, /every admissible link/);

    // A typo in the provider name is an error, never a silent no-op.
    const typo = run(["resolve", "executor", "--class", "public", "--skip-provider", "sbu"]);
    assert.equal(typo.code, 1);
    assert.match(typo.err, /unknown provider "sbu"/);

    // Missing value: usage error.
    assert.equal(run(["resolve", "executor", "--skip-provider"]).code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("usage text documents --skip-provider for resolve and context preamble", () => {
  const err: string[] = [];
  const error = console.error;
  console.error = (...a: unknown[]) => err.push(a.join(" "));
  try {
    assert.equal(main([], "unused.toml"), 2);
  } finally {
    console.error = error;
  }
  const usage = err.join("\n");
  assert.match(usage, /resolve <role>.*\[--skip-provider <name>\[,<name>\]\]/);
  assert.match(usage, /preamble <role>.*\[--skip-provider \.\.\.\]/);
});

test("data class names are free: a c0..c3 scale resolves, lists and rejects undeclared names", () => {
  const reg = parseRegistry(`
data_classes = ["c0", "c1", "c2", "c3"]

[providers.sub]
kind = "cli"
data_classes = ["c0", "c1"]

[providers.gw]
kind = "openai"
base_url = "http://llm.example.test/v1"
data_classes = ["c0", "c1", "c2"]

[models.a]
provider = "sub"
id = "a-1"
capabilities = ["chat"]
family = "f"

[models.b]
provider = "gw"
id = "b-1"
capabilities = ["chat"]
family = "g"

[roles.executor]
chain = ["a", "b"]
`);
  assert.equal(reg.resolve("executor", "c0").head, "a");
  assert.equal(reg.resolve("executor", "c2").head, "b");
  assert.throws(() => reg.resolve("executor", "c3"), /admits c3/);
  assert.throws(() => reg.resolve("executor", "other"), /unknown class "other"/);
});

// ---- default_harness ----

test("default_harness is parsed and exposed", () => {
  const reg = LlmRegistry.parse(`default_harness = "global-h"\n${HARNESS_REG}`);
  assert.equal(reg.defaultHarness, "global-h");
});

test("default_harness absent yields undefined", () => {
  const reg = LlmRegistry.parse(HARNESS_REG);
  assert.equal(reg.defaultHarness, undefined);
});

test("default_harness rejects empty string and non-string", () => {
  assert.throws(
    () => LlmRegistry.parse(`default_harness = ""\n${HARNESS_REG}`),
    /default_harness: non-empty string expected/,
  );
  assert.throws(
    () => LlmRegistry.parse(`default_harness = 3\n${HARNESS_REG}`),
    /default_harness: non-empty string expected/,
  );
});

// ---- harness on openai providers ----

test('harness = "api" is accepted on an openai provider', () => {
  const reg = LlmRegistry.parse(
    HARNESS_REG.replace('api_key_env = "API_KEY"', 'api_key_env = "API_KEY"\nharness = "api"'),
  );
  assert.equal(reg.providers.api.harness, "api");
});

// ---- target endpoint and key_file ----

const ENDPOINT_REG =
  HARNESS_REG +
  `
[[target]]
path = "gw/public.json"
format = "json"
role = "executor"
class = "public"
endpoint = "http://127.0.0.1:4100/v1/chat/completions"
key_file = "~/.config/gw-public/key"

[[target]]
path = "gw/private.json"
format = "json"
role = "executor"
class = "private"
`;

test("target endpoint and key_file are parsed", () => {
  const reg = LlmRegistry.parse(ENDPOINT_REG);
  assert.equal(reg.targets[0].endpoint, "http://127.0.0.1:4100/v1/chat/completions");
  assert.equal(reg.targets[0].keyFile, "~/.config/gw-public/key");
  assert.equal(reg.targets[1].endpoint, undefined);
});

test("target endpoint rejects non-http(s) URL", () => {
  assert.throws(
    () =>
      LlmRegistry.parse(
        ENDPOINT_REG.replace(
          'endpoint = "http://127.0.0.1:4100/v1/chat/completions"',
          'endpoint = "ftp://x"',
        ),
      ),
    /endpoint: http\(s\) URL expected/,
  );
});

test("target key_file rejects empty string", () => {
  assert.throws(
    () =>
      LlmRegistry.parse(
        ENDPOINT_REG.replace('key_file = "~/.config/gw-public/key"', 'key_file = ""'),
      ),
    /key_file: non-empty string expected/,
  );
});

test("target key_file requires endpoint", () => {
  assert.throws(
    () =>
      LlmRegistry.parse(
        ENDPOINT_REG.replace('endpoint = "http://127.0.0.1:4100/v1/chat/completions"\n', ""),
      ),
    /key_file: requires endpoint/,
  );
});

test("two endpoint targets for the same class error", () => {
  assert.throws(
    () =>
      LlmRegistry.parse(
        ENDPOINT_REG +
          `
[[target]]
path = "gw/dup.json"
format = "json"
role = "executor"
class = "public"
endpoint = "http://127.0.0.1:4200/v1/chat/completions"
`,
      ),
    /endpoint: class "public" already has an endpoint \(target\[0\]\)/,
  );
});

test("default_harness used when head provider declares none", () => {
  const reg = LlmRegistry.parse(`default_harness = "dflt"\n${HARNESS_REG}`);
  const res = reg.resolve("executor", "public", {
    skipProviders: new Set(["sub"]),
  });
  assert.equal(res.head, "api-coder");
  assert.equal(res.harness, "dflt");
});

test("provider harness wins over default_harness", () => {
  const reg = LlmRegistry.parse(`default_harness = "dflt"\n${HARNESS_REG}`);
  const res = reg.resolve("executor", "public");
  assert.equal(res.head, "sub-coder");
  assert.equal(res.harness, "agent-cli");
});

test('a provider harness = "api" wins over default_harness', () => {
  const reg = LlmRegistry.parse(
    `default_harness = "dflt"\n${HARNESS_REG.replace(
      'api_key_env = "API_KEY"',
      'api_key_env = "API_KEY"\nharness = "api"',
    )}`,
  );
  const res = reg.resolve("executor", "public", { skipProviders: new Set(["sub"]) });
  assert.equal(res.head, "api-coder");
  assert.equal(res.harness, "api");
});

test("resolve sets endpoint and key_file for class with target", () => {
  const reg = LlmRegistry.parse(
    ENDPOINT_REG.replace('api_key_env = "API_KEY"', 'api_key_env = "API_KEY"\nharness = "api"'),
  );
  const res = reg.resolve("executor", "public", {
    skipProviders: new Set(["sub"]),
  });
  assert.equal(res.harness, "api");
  assert.equal(res.endpoint, "http://127.0.0.1:4100/v1/chat/completions");
  assert.equal(res.key_file, "~/.config/gw-public/key");
});

test("resolve leaves endpoint and key_file undefined for class without target", () => {
  const reg = LlmRegistry.parse(
    ENDPOINT_REG.replace('api_key_env = "API_KEY"', 'api_key_env = "API_KEY"\nharness = "api"'),
  );
  const res = reg.resolve("executor", "private");
  assert.equal(res.endpoint, undefined);
  assert.equal(res.key_file, undefined);
});

test("changing the endpoint string changes resolve output", () => {
  const reg = LlmRegistry.parse(
    ENDPOINT_REG.replace("http://127.0.0.1:4100", "http://127.0.0.1:9999"),
  );
  const res = reg.resolve("executor", "public", {
    skipProviders: new Set(["sub"]),
  });
  assert.equal(res.endpoint, "http://127.0.0.1:9999/v1/chat/completions");
});

test("CLI resolve prints endpoint and key_file when present", () => {
  const dir = mkdtempSync(join(tmpdir(), "llm-registry-ep."));
  try {
    writeFileSync(join(dir, "registry.toml"), ENDPOINT_REG);
    const run = (args: string[]): { code: number; out: string } => {
      const out: string[] = [];
      const log = console.log;
      const error = console.error;
      console.log = (...a: unknown[]) => out.push(a.join(" "));
      console.error = () => {};
      try {
        const code = main(["--root", dir, ...args], join(dir, "registry.toml"));
        return { code, out: out.join("\n") };
      } finally {
        console.log = log;
        console.error = error;
      }
    };

    const pub = run(["resolve", "executor", "--class", "public"]);
    assert.equal(pub.code, 0);
    assert.match(pub.out, /^harness=agent-cli$/m);
    assert.match(pub.out, /^endpoint=http:\/\/127\.0\.0\.1:4100\/v1\/chat\/completions$/m);
    assert.match(pub.out, /^key_file=~\/\.config\/gw-public\/key$/m);

    const priv = run(["resolve", "executor", "--class", "private"]);
    assert.equal(priv.code, 0);
    assert.doesNotMatch(priv.out, /^endpoint=/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
