import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRegistry, renderTarget } from "../llm-registry.ts";

// Shared fixture: see llm-registry.test.ts. One line per concern.
const FIXTURE = `
data_classes = ["public", "internal", "private"]

[providers.self-hosted]
kind = "openai"
base_url = "http://llm.internal.example/v1"
api_key_env = "SELF_HOSTED_API_KEY"
gateway_base_url = "http://10.0.2.2:9000/v1"
data_classes = ["public", "internal", "private"]
timeout = 1200

[providers.bare]
kind = "openai"
base_url = "http://bare.internal.example/v1"
data_classes = ["public", "internal"]

[providers.cloud]
kind = "openai"
base_url = "https://api.cloud.example/v1"
api_key_env = "CLOUD_API_KEY"
litellm_prefix = "cloud"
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

[models.bare-small]
provider = "bare"
id = "bare-model"
capabilities = ["quick"]
family = "bare"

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
chain = ["bare-small"]
differ_from = "executor"
`;

function render(regSrc: string, targetSrc: string): string {
  const reg = parseRegistry(`${regSrc}\n${targetSrc}`);
  assert.equal(reg.targets.length, 1, "fixture must declare exactly one target");
  return renderTarget(reg, reg.targets[0]);
}

test("litellm: role aliases route to their head, chains appear as comments", () => {
  const yaml = render(
    FIXTURE,
    `
[[target]]
path = "out/litellm.yaml"
format = "litellm"
class = "internal"
fallbacks = true
`,
  );
  assert.match(yaml, /- model_name: executor\n\s+litellm_params:\n\s+model: openai\/small-model/);
  assert.match(
    yaml,
    /# executor : chain local-small -> cloud-big ; admitted internal: local-small/,
  );
  // Keyless provider: api_base from gateway_base_url, literal "none" key.
  assert.match(
    yaml,
    /model_name: bare-small\n\s+litellm_params:\n\s+model: openai\/bare-model\n\s+api_base: http:\/\/bare\.internal\.example\/v1\n\s+api_key: "none"/,
  );
  // No fallback for executor: only one link is admitted in internal.
  assert.ok(!yaml.includes("fallbacks:"), "no single-link role should emit a fallback");
  // Master key names a variable, never a value.
  assert.match(yaml, /master_key: os\.environ\/LITELLM_MASTER_KEY/);
  assert.match(yaml, /api_key: os\.environ\/SELF_HOSTED_API_KEY/);
  assert.match(yaml, /timeout: 1200/);
});

test("litellm: named prefix providers keep their prefix, cloud models appear in public", () => {
  const yaml = render(
    FIXTURE,
    `
[[target]]
path = "out/litellm.yaml"
format = "litellm"
class = "public"
fallbacks = true
`,
  );
  assert.match(yaml, /model: cloud\/big-cloud-model/);
  // Cloud provider does not use the "openai" prefix: no api_base line for it.
  assert.ok(
    !yaml.includes("api_base: https://api.cloud.example"),
    "named prefixes need no api_base",
  );
  assert.match(yaml, /api_key: os\.environ\/CLOUD_API_KEY/);
  // Fallbacks come from the role chain.
  assert.match(yaml, /fallbacks:\n\s+- executor: \[cloud-big\]/);
  // The gateway URL, not the client URL, is used for self-hosted models.
  assert.match(yaml, /api_base: http:\/\/10\.0\.2\.2:9000\/v1/);
});

test("litellm: exclude_providers removes a provider from models, roles and fallbacks", () => {
  // The reviewer role only has the "bare" provider: excluding it removes the role.
  const yaml = render(
    FIXTURE,
    `
[[target]]
path = "out/litellm.yaml"
format = "litellm"
class = "public"
fallbacks = true
exclude_providers = ["bare"]
`,
  );
  assert.ok(!yaml.includes("bare-model"), "excluded provider's models must not appear");
  assert.ok(!yaml.includes("model_name: reviewer"), "a role without remaining links disappears");
  assert.match(
    yaml,
    /fallbacks:\n\s+- executor: \[cloud-big\]/,
    "other roles keep their fallbacks",
  );
});

test("litellm: cli providers and non-admitted models never appear", () => {
  const yaml = render(
    FIXTURE,
    `
[[target]]
path = "out/litellm.yaml"
format = "litellm"
class = "private"
`,
  );
  assert.ok(!yaml.includes("sub-big"), "a cli provider is never served by a gateway");
  assert.ok(!yaml.includes("big-cloud-model"), "a provider without the class never appears");
  assert.ok(!yaml.includes("CLOUD_API_KEY"), "no key of a non-admitted provider");
});

test("litellm: invalid target options fail validation", () => {
  assert.throws(
    () =>
      render(
        FIXTURE,
        `
[[target]]
path = "out/litellm.yaml"
format = "litellm"
class = "public"
exclude_providers = ["ghost"]
`,
      ),
    /unknown provider "ghost"/,
  );
  assert.throws(
    () =>
      render(
        FIXTURE,
        `
[[target]]
path = "out/litellm.yaml"
format = "litellm"
class = "ghost"
`,
      ),
    /unknown class/,
  );
});

test("litellm: the periodic model info refresh is off by default", () => {
  // LiteLLM polls GET <api_base>/v1/models on every OpenAI-compatible deployment at
  // startup and every 300 s; that wakes on-demand servers (socket-activated, scale-to-zero).
  const yaml = render(
    FIXTURE,
    `
[[target]]
path = "out/litellm.yaml"
format = "litellm"
class = "internal"
`,
  );
  assert.match(yaml, /\ngeneral_settings:\n(?: {2}.*\n)* {2}disable_model_info_refresh: true\n/);
});

test("litellm: model_info_refresh = true keeps the LiteLLM default", () => {
  const yaml = render(
    FIXTURE,
    `
[[target]]
path = "out/litellm.yaml"
format = "litellm"
class = "internal"
model_info_refresh = true
`,
  );
  assert.ok(
    !yaml.includes("disable_model_info_refresh"),
    "the option restores the upstream behaviour",
  );
});

test("litellm: model_info_refresh must be a boolean", () => {
  assert.throws(
    () =>
      render(
        FIXTURE,
        `
[[target]]
path = "out/litellm.yaml"
format = "litellm"
class = "internal"
model_info_refresh = "yes"
`,
      ),
    /model_info_refresh: boolean expected/,
  );
});
