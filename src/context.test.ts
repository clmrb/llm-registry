import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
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

test("ProjectContext parses worktree_dir and ephemeral_worktree_dir, defaults, and resolves paths", () => {
  const empty = ProjectContext.empty();
  assert.equal(empty.worktreeDir, undefined);
  assert.equal(empty.ephemeralWorktreeDir, undefined);
  assert.equal(empty.worktreeDirOrDefault(), "..");
  assert.equal(empty.ephemeralWorktreeDirOrDefault(), "../.agent-runs");
  assert.equal(empty.resolveWorktreeDir("/srv/repos/app"), resolve("/srv/repos/app", ".."));
  assert.equal(
    empty.resolveEphemeralWorktreeDir("/srv/repos/app"),
    resolve("/srv/repos/app", "../.agent-runs"),
  );
  assert.equal(
    empty.resolveWorktreeDir("/srv/repos/app", "../custom-fallback"),
    resolve("/srv/repos/app", "../custom-fallback"),
  );

  const configured = ProjectContext.fromToml(`
worktree_dir = "../.worktrees"
ephemeral_worktree_dir = "../.runs"
`);
  assert.equal(configured.worktreeDir, "../.worktrees");
  assert.equal(configured.ephemeralWorktreeDir, "../.runs");
  assert.equal(configured.worktreeDirOrDefault(), "../.worktrees");
  assert.equal(configured.ephemeralWorktreeDirOrDefault(), "../.runs");
  assert.equal(
    configured.resolveWorktreeDir("/srv/repos/app"),
    resolve("/srv/repos/app", "../.worktrees"),
  );
  assert.equal(
    configured.resolveEphemeralWorktreeDir("/srv/repos/app"),
    resolve("/srv/repos/app", "../.runs"),
  );

  assert.throws(() => ProjectContext.fromToml(`worktree_dir = ""`), /worktree_dir/);
  assert.throws(() => ProjectContext.fromToml(`worktree_dir = "   "`), /worktree_dir/);
  assert.throws(
    () => ProjectContext.fromToml(`worktree_dir = "../bad\\npath"`),
    /worktree_dir/,
  );
  assert.throws(
    () => ProjectContext.fromToml(`ephemeral_worktree_dir = "../bad\\u0000path"`),
    /ephemeral_worktree_dir/,
  );
  assert.throws(() => ProjectContext.fromToml(`ephemeral_worktree_dir = 42`), /ephemeral_worktree_dir/);
});
