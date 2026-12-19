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
reasoning = true

[models.cloud-big]
provider = "cloud"
id = "big-cloud-model"
capabilities = ["code-agent"]
family = "cloud"
reasoning = false

[roles.executor]
chain = ["local-small"]

[roles.reviewer]
chain = ["cloud-big"]
differ_from = "executor"
`;

function render(targetSrc: string): string {
  const reg = parseRegistry(FIXTURE + "\n" + targetSrc);
  assert.equal(reg.targets.length, 1, "fixture must declare exactly one target");
  return renderTarget(reg, reg.targets[0]);
}

test("vibe: providers/models block with the active model pinned to a published alias", () => {
  const toml = render(`
[[target]]
path = "out/vibe.toml"
format = "vibe"
class = "public"
provider = "gw"
base_url = "http://127.0.0.1:4000/v1"
api_key_env = "GATEWAY_KEY"
active_model = "executor"
`);
  const lines = toml.split("\n");
  assert.deepEqual(lines[0], 'active_model = "executor"');
  assert.ok(lines.includes("[[providers]]"));
  assert.ok(lines.includes('name = "gw"'));
  assert.ok(lines.includes('api_key_env_var = "GATEWAY_KEY"'));
  assert.ok(lines.includes('backend = "generic"'));
  // Both public aliases appear as models behind the same provider.
  assert.ok(toml.includes('name = "executor"') && toml.includes('name = "reviewer"'));
  assert.equal(toml.split("[[models]]").length - 1, 4, "two roles plus two direct aliases");
});

test("vibe: an active model outside the class is rejected at validation", () => {
  // The reviewer role heads with the cloud model, which does not admit "private".
  assert.throws(
    () =>
      render(`
[[target]]
path = "out/vibe.toml"
format = "vibe"
class = "private"
provider = "gw"
base_url = "http://127.0.0.1:4000/v1"
api_key_env = "GATEWAY_KEY"
active_model = "reviewer"
`),
    /active_model: alias published for class private expected/,
  );
});
