import { test } from "node:test";
import assert from "node:assert/strict";
import { ProjectContext } from "./context.ts";

test("ProjectContext renders placeholders, role overrides, and labels", () => {
  const ctx = ProjectContext.fromToml(`
instructions_file = "AGENTS.md"
preamble = "Role {role} using {model} ({class}). Read {instructions_file} first."
default_prompt = "Read the task spec and work only in this worktree."

[roles.reviewer]
preamble = "Review diff for {role} via {provider} ({model})."

[labels]
relay_name = "Relay"
escalate_title = "Relay — decision needed"
`);
  assert.equal(ctx.instructionsFile, "AGENTS.md");
  assert.equal(
    ctx.renderPreamble({ role: "executor", model: "big-model", class: "internal" }, "executor"),
    "Role executor using big-model (internal). Read AGENTS.md first.",
  );
  assert.equal(
    ctx.renderPreamble({ role: "reviewer", model: "rev-1", provider: "cloud" }, "reviewer"),
    "Review diff for reviewer via cloud (rev-1).",
  );
  assert.equal(ctx.defaultPrompt, "Read the task spec and work only in this worktree.");
  assert.equal(ctx.label("relay_name"), "Relay");
  assert.equal(ctx.label("missing", "fallback"), "fallback");
});

test("ProjectContext loads preamble_file and default_prompt_file via reader and rejects traversal", () => {
  const files = new Map<string, string>([
    ["prompts/preamble.md", "Delegated {role} on {model}\n"],
    ["prompts/default.md", "Default worktree prompt\n"],
  ]);
  const ctx = ProjectContext.fromToml(
    `
preamble_file = "prompts/preamble.md"
default_prompt_file = "prompts/default.md"
`,
    (p) => files.get(p) ?? null,
  );
  assert.equal(ctx.renderPreamble({ role: "quick", model: "small" }), "Delegated quick on small");
  assert.equal(ctx.defaultPrompt, "Default worktree prompt");

  assert.throws(
    () => ProjectContext.fromToml(`preamble_file = "../escape.md"`, () => "x"),
    /relative path/,
  );
  assert.throws(
    () => ProjectContext.fromToml(`preamble = "a"\npreamble_file = "b.md"`, () => "x"),
    /not both/,
  );
});
