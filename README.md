# llm-registry

<p align="center">
  <a href="https://www.npmjs.com/package/@clmrb/llm-registry"><img src="https://img.shields.io/npm/v/@clmrb/llm-registry?logo=npm&label=npm" alt="npm version"></a>
  <a href="https://jsr.io/@clmrb/llm-registry"><img src="https://jsr.io/badges/@clmrb/llm-registry" alt="JSR version"></a>
  <a href="https://jsr.io/@clmrb/llm-registry/score"><img src="https://jsr.io/badges/@clmrb/llm-registry/score" alt="JSR score"></a>
  <a href="https://github.com/clmrb/llm-registry/releases/latest"><img src="https://img.shields.io/github/v/release/clmrb/llm-registry?logo=github&label=release" alt="GitHub release"></a>
  <a href="https://github.com/clmrb/llm-registry/actions/workflows/ci.yml"><img src="https://github.com/clmrb/llm-registry/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="https://img.shields.io/node/v/@clmrb/llm-registry?logo=nodedotjs" alt="Node version">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/clmrb/llm-registry" alt="MIT license"></a>
</p>

<p align="center">
  <img src="docs/banner.svg" alt="One registry, every gateway and agent: registry.toml generates litellm.yaml, opencode.json and 7 more formats; the check reports 10/10 in sync." width="880">
</p>

**Declare your LLM models once. Generate the config of every gateway and agent tool from it.**

<p align="center">
  <img src="docs/demo.svg" alt="Demo: after adding a model to the executor role in registry.toml, check reports the LiteLLM files as stale, regen rewrites every generated file, and check reports them in sync." width="960">
</p>

LiteLLM, opencode, Codex, Aider, Mistral Vibe... each wants its own list of models,
URLs and keys. The copies drift apart. With llm-registry you edit one TOML file;
it writes the others and fails in CI when one is stale.

## What it gives you

- **Roles** (`executor`, `reviewer`...): a fallback chain of models. Clients ask for
  the role, never for the model behind it.
- **Configurable data classification** (`public` < `internal` < `private` < `secret`, or
  your own scale): inline or in a dedicated `classification.toml` with mandatory blocked
  classes, path glob rules, and text/keyword classification (`classify` command).
- **Model metadata & warnings**: declare `context_window`, `warnings`, `thinking`, and
  `harness_notes` on models, plus `interactive_only_classes` on providers — surfaced
  automatically by `resolve` without hardcoding model names in scripts.
- **Project context**: optional `context.toml` (or `[context]`) for delegation preambles,
  default prompts, instructions file references, worktree directories (`worktree_dir`,
  `ephemeral_worktree_dir`) and labels (`context` command).
- **No secrets**: only the *name* of the key variable is written (`api_key_env`).

## Use it

Node.js 22 or later, no dependency. From npm (also on [JSR](https://jsr.io/@clmrb/llm-registry)):

```sh
npm i -D @clmrb/llm-registry
cp node_modules/@clmrb/llm-registry/registry.example.toml registry.toml
npx llm-registry regen      # write every generated file
npx llm-registry check      # exit 1 if one is stale: run it in CI
npx llm-registry resolve executor --class internal --mode non-interactive
npx llm-registry classify --path src/app.ts --path .env
npx llm-registry context preamble executor --class internal
```

Or as a global `llm-registry` command (one checksum-verified file in `~/.local/bin`; set
`LLM_REGISTRY_VERSION=<tag>` from [releases](https://github.com/clmrb/llm-registry/releases)
to pin, `LLM_REGISTRY_INSTALL_DIR` to move it):

```sh
curl -fsSL https://raw.githubusercontent.com/clmrb/llm-registry/main/install.sh | sh
```

## A registry in 15 lines

```toml
data_classes = ["public", "internal", "private"]

[providers.self-hosted]
kind = "openai"                      # any OpenAI-compatible endpoint
base_url = "http://llm.internal.example/v1"
api_key_env = "SELF_HOSTED_API_KEY"  # the NAME of the variable, never the key
data_classes = ["public", "internal", "private"]

[models.small]
provider = "self-hosted"
id = "small-model"

[roles.executor]
chain = ["small", "cloud-coder"]     # default, then fallback

[[target]]
path = "generated/litellm-internal.yaml"
format = "litellm"
class = "internal"
```

`regen` writes a LiteLLM config where `executor` points to `small-model`, with
the fallbacks. [`registry.example.toml`](registry.example.toml) is the full example.

## Formats

| `format` | Output |
| --- | --- |
| `litellm`, `bifrost` | gateway config |
| `opencode`, `codex`, `aider` | agent harness config |
| `vibe`, `pi` | harness config, as a marked block in a file you also edit by hand (`block = true`) |
| `env`, `json` | neutral file: URL, model, key variable name per role |

Adding a format does not touch the core. Details and limits (e.g. why generated
LiteLLM configs set `disable_model_info_refresh`): [docs/formats.md](docs/formats.md). Releases: [changelog](docs/changelog.md).

## Programmatic API

```ts
import { LlmRegistry } from "@clmrb/llm-registry";

const reg = LlmRegistry.fromFile("registry.toml", ".");
const res = reg.resolve("executor", "internal", { mode: "non-interactive" });
const klass = reg.classification.classifyPaths(["src/app.ts", ".env"]);
const worktrees = reg.context.resolveWorktreeDir(".");
```

## Develop

```sh
pnpm install && pnpm test && pnpm run typecheck
```

Sibling project: [agent-perms](https://github.com/clmrb/agent-perms), the same idea
for permissions. MIT license.
