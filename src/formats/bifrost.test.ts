import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRegistry, renderTarget } from "../llm-registry.ts";

const FIXTURE = `
data_classes = ["public", "internal", "private"]

[providers.self-hosted]
kind = "openai"
base_url = "http://llm.internal.example/v1"
gateway_base_url = "http://10.0.2.2:9000/v1"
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
chain = ["cloud-big"]
differ_from = "executor"
`;

function render(regSrc: string, targetSrc: string): string {
  const reg = parseRegistry(regSrc + "\n" + targetSrc);
  assert.equal(reg.targets.length, 1, "fixture must declare exactly one target");
  return renderTarget(reg, reg.targets[0]);
}

test("bifrost: providers, keys by variable name and role aliases", () => {
  const json = JSON.parse(
    render(
      FIXTURE,
      `
[[target]]
path = "out/bifrost.json"
format = "bifrost"
class = "public"
`,
    ),
  ) as Record<string, any>;
  const providers = json.providers;
  assert.deepEqual(Object.keys(providers), ["self-hosted", "cloud"], "providers in registry order");
  const local = providers["self-hosted"];
  assert.equal(local.network_config.base_url, "http://10.0.2.2:9000/v1", "gateway view of the URL");
  assert.equal(local.network_config.default_request_timeout_in_seconds, 1200);
  assert.equal(local.custom_provider_config.base_provider_type, "openai");
  assert.deepEqual(local.custom_provider_config.allowed_requests, {
    chat_completion: true,
    chat_completion_stream: true,
  });
  const key = local.keys[0];
  assert.equal(
    key.value,
    "env.SELF_HOSTED_API_KEY",
    "keys name the environment variable, never the key",
  );
  // Role aliases resolve to their head model id, on the provider that backs them.
  assert.deepEqual(key.aliases, { executor: "small-model", "local-small": "small-model" });
  const cloudKey = providers.cloud.keys[0];
  assert.equal(cloudKey.value, "env.CLOUD_API_KEY");
  assert.deepEqual(cloudKey.aliases, {
    reviewer: "big-cloud-model",
    "cloud-big": "big-cloud-model",
  });
});

test("bifrost: class filtering, cli providers and exclusions never appear", () => {
  const json = JSON.parse(
    render(
      FIXTURE,
      `
[[target]]
path = "out/bifrost.json"
format = "bifrost"
class = "internal"
`,
    ),
  ) as Record<string, any>;
  // internal: the cloud provider does not admit it, the subscription is cli.
  assert.deepEqual(Object.keys(json.providers), ["self-hosted"]);
  const key = json.providers["self-hosted"].keys[0];
  assert.deepEqual(key.aliases, { executor: "small-model", "local-small": "small-model" });
});

test("bifrost: exclude_providers drops a provider and its aliases", () => {
  const json = JSON.parse(
    render(
      FIXTURE,
      `
[[target]]
path = "out/bifrost.json"
format = "bifrost"
class = "public"
exclude_providers = ["self-hosted"]
`,
    ),
  ) as Record<string, any>;
  assert.deepEqual(Object.keys(json.providers), ["cloud"]);
  const key = json.providers.cloud.keys[0];
  assert.ok(!("executor" in key.aliases), "a role without remaining links disappears");
});

test("bifrost: unknown excluded provider fails validation", () => {
  assert.throws(
    () =>
      render(
        FIXTURE,
        `
[[target]]
path = "out/bifrost.json"
format = "bifrost"
class = "public"
exclude_providers = ["ghost"]
`,
      ),
    /unknown provider "ghost"/,
  );
});
