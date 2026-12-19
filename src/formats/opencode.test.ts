import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRegistry, renderTarget } from "../llm-registry.ts";

const FIXTURE = `
data_classes = ["public", "internal", "private"]

[providers.self-hosted]
kind = "openai"
base_url = "http://llm.internal.example/v1"
data_classes = ["public", "internal", "private"]

[providers.cloud]
kind = "openai"
base_url = "https://api.cloud.example/v1"
data_classes = ["public"]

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

[roles.executor]
chain = ["local-small", "cloud-big"]

[roles.reviewer]
chain = ["cloud-big"]
differ_from = "executor"
`;

function render(targetSrc: string): string {
  const reg = parseRegistry(FIXTURE + "\n" + targetSrc);
  assert.equal(reg.targets.length, 1, "fixture must declare exactly one target");
  return renderTarget(reg, reg.targets[0]);
}

test("opencode: custom provider with published aliases as modelID entries", () => {
  const json = JSON.parse(
    render(`
[[target]]
path = "out/opencode.json"
format = "opencode"
class = "internal"
provider = "internal-gateway"
base_url = "http://127.0.0.1:4000/v1"
api_key_env = "GATEWAY_KEY"
model = "executor"
`),
  ) as Record<string, any>;
  assert.equal(json.model, "internal-gateway/executor");
  const provider = json.providers["internal-gateway"];
  assert.equal(provider.package, "@opencode/ai/providers/openai-compatible");
  assert.equal(provider.settings.baseURL, "http://127.0.0.1:4000/v1");
  assert.deepEqual(provider.env, ["GATEWAY_KEY"], "env names the key variable, never the key");
  // Roles first, then direct aliases; modelID is the id the endpoint answers to.
  assert.deepEqual(provider.models, {
    executor: { name: "executor", modelID: "small-model" },
    "local-small": { name: "local-small", modelID: "small-model" },
  });
});

test("opencode: class filtering keeps non-admitted models out", () => {
  const json = JSON.parse(
    render(`
[[target]]
path = "out/opencode.json"
format = "opencode"
class = "public"
provider = "gw"
base_url = "http://127.0.0.1:4000/v1"
`),
  ) as Record<string, any>;
  const models = json.providers.gw.models;
  assert.ok("executor" in models && "reviewer" in models && "cloud-big" in models);
  assert.equal(models.executor.modelID, "small-model");
  assert.equal(models.reviewer.modelID, "big-cloud-model");
});

test("opencode: an unpublished default model is rejected at validation", () => {
  assert.throws(
    () =>
      render(`
[[target]]
path = "out/opencode.json"
format = "opencode"
class = "internal"
provider = "gw"
base_url = "http://127.0.0.1:4000/v1"
model = "ghost"
`),
    /not an alias published/,
  );
});
