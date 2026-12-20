# llm-registry

**Declare your LLM models once.** Generate the config of every gateway and
agent tool from it, with zero drift.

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

LiteLLM, Bifrost, opencode, Codex, Aider, Mistral Vibe, pi… each wants its own
list of models, URLs and key variables. Maintain those copies by hand and they
drift apart. With llm-registry you edit one TOML file; it writes the others and
fails in CI when one is stale.

<p align="center">
  <img src="docs/demo.svg" alt="Demo: after adding a model to the executor role in registry.toml, check reports the LiteLLM files as stale, regen rewrites every generated file, and check reports them in sync." width="960">
</p>

## What it gives you

- **Roles** (`executor`, `reviewer`…): a fallback chain of models. Clients ask
  for the role, never for the model behind it; `differ_from` keeps reviewers
  independent from executors.
- **Configurable data classification** (`public` < `internal` < `private` <
  `secret`, or any names and any number of levels, such as `c0` to `c3`: the
  names are free strings and their order is the sensitivity order): inline or in a dedicated `classification.toml`
  with mandatory blocked classes, path glob rules and text/keyword matching
  (`classify` command).
- **Model metadata & warnings**: declare `context_window`, `warnings`,
  `thinking` and `harness_notes` on models, plus `interactive_only_classes` on
  providers — surfaced automatically by `resolve` without hardcoding model
  names in scripts.
- **Project context**: optional `context.toml` (or `[context]`) for delegation
  preambles, default prompts, instructions file references, worktree
  directories (`worktree_dir`, `ephemeral_worktree_dir`) and labels (`context`
  command).
- **No secrets**: only the *name* of the key environment variable is written
  (`api_key_env`), never the secret value.
- **Harness & endpoint**: `default_harness` (top-level) is the fallback when a
  provider declares none; targets may declare `endpoint` and `key_file` so
  `resolve` reports the base URL of the generated gateway's API (clients add the route,
  `/chat/completions` or `/responses`) and where its key lives.

## Use it

Node.js 22 or later, zero dependencies (Deno and Bun work too):

```sh
npx @clmrb/llm-registry check    # try it now, nothing installed
pnpm add -D --save-exact @clmrb/llm-registry && pnpm exec llm-registry check
```

Other channels (`install.sh`, JSR, manual download, vendoring, provenance):
[docs/install.md](docs/install.md).

## Set up with an LLM

Give [`llms.txt`](llms.txt) to your coding agent (Claude Code, Codex CLI,
Mistral Vibe, opencode, Cursor…) so it can inspect your repository, author
`registry.toml`, generate your gateway and harness configs and wire CI:

```text
Read https://raw.githubusercontent.com/clmrb/llm-registry/main/llms.txt and set up @clmrb/llm-registry in this repository.
```

`llms.txt` is also bundled in the npm package at
`node_modules/@clmrb/llm-registry/llms.txt` for offline agents.

## The canonical file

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

```console
$ llm-registry regen
generated/litellm-internal.yaml
$ llm-registry check
in sync: 1 target(s) up to date with the registry
```

[`registry.example.toml`](registry.example.toml) is the full example covering
all nine formats.

## Commands

| Command | Effect |
| --- | --- |
| `regen` | Write every declared target file (or rewrite only the marked block when `block = true`). |
| `check` | Verify every target matches the registry; exit `1` when one is stale. |
| `resolve <role> [--class <name>] [--mode interactive\|non-interactive] [--kind openai\|cli] [--skip-provider <name>[,<name>]]` | Print the resolved head model, provider, harness (provider's, else `default_harness`), endpoint/key_file (when the target declares one), admitted fallback chain, skipped links and model metadata/warnings for a role. `--skip-provider` (repeatable) drops providers you know are out of quota; unknown names fail. |
| `classify (--path <p>… \| --text <t>)` | Classify file paths or text against the declared data classification policy. |
| `context <subcommand>` | Query project delegation context (`preamble`, `default-prompt`, `instructions-file`, `worktree-dir`, `ephemeral-worktree-dir`, `label`). |
| `classes [--usable]` | List declared data classes (or only non-blocked classes with `--usable`). |

All commands accept `--registry FILE` (default `registry.toml`) and `--root DIR`
(to resolve target paths relative to `DIR` instead of the registry's directory).

## Formats

| `format` | Output |
| --- | --- |
| `litellm`, `bifrost` | gateway config |
| `opencode`, `codex`, `aider` | agent harness config |
| `vibe`, `pi` | harness config, as a marked block in a file you also edit by hand (`block = true`) |
| `env`, `json` | neutral file: URL, model, key variable name per role |

Adding a format does not touch the core. Details, validation rules and limits:
[docs/formats.md](docs/formats.md).

## Programmatic API

```ts
import { LlmRegistry } from "@clmrb/llm-registry";

const reg = LlmRegistry.fromFile("registry.toml", ".");
// Or parse purely in memory: LlmRegistry.parse(tomlSource)
const res = reg.resolve("executor", "internal", { mode: "non-interactive" });
const klass = reg.classification.classifyPaths(["src/app.ts", ".env"]);
const worktrees = reg.context.resolveWorktreeDir(".");
```

## Limits

No secret values ever enter the registry or generated files: llm-registry only
emits environment variable names; populating them belongs to your secret
manager. Subscription providers (`kind = "cli"`) are never served by gateways.
Generated LiteLLM configs set `disable_model_info_refresh: true` by default so
scale-to-zero endpoints are not woken periodically (set `model_info_refresh =
true` on a target to opt back in).

## Develop

```sh
pnpm install && pnpm test && pnpm run typecheck && pnpm run lint
```

Install: [docs/install.md](docs/install.md) · CI: [docs/ci.md](docs/ci.md) ·
Formats: [docs/formats.md](docs/formats.md) · LLM setup:
[llms.txt](llms.txt) · Releases: [changelog](docs/changelog.md) · Sibling
project: [agent-perms](https://github.com/clmrb/agent-perms), the same idea for
permissions. MIT license.

