# llm-registry

**Declare your LLM models once. Generate the config of every gateway and agent tool from it.**

[![CI](https://github.com/clmrb/llm-registry/actions/workflows/ci.yml/badge.svg)](https://github.com/clmrb/llm-registry/actions/workflows/ci.yml)

LiteLLM, opencode, Codex, Aider, Mistral Vibe... each wants its own list of models,
URLs and keys. The copies drift apart. With llm-registry you edit one TOML file;
it writes the others and fails in CI when one is stale.

## What it gives you

- **Roles** (`executor`, `reviewer`...): a fallback chain of models. Clients ask for
  the role, never for the model behind it.
- **Data classes** (e.g. `public` < `internal` < `private`): a gateway only serves
  models whose provider is allowed to see its class.
- **No secrets**: only the *name* of the key variable is written (`api_key_env`).

## Use it

Node.js 22 or later, no dependency. From npm (also on [JSR](https://jsr.io/@clmrb/llm-registry)):

```sh
npm i -D @clmrb/llm-registry
cp node_modules/@clmrb/llm-registry/registry.example.toml registry.toml
npx llm-registry regen      # write every generated file
npx llm-registry check      # exit 1 if one is stale: run it in CI
npx llm-registry resolve executor --class internal   # which model runs this role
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
LiteLLM configs set `disable_model_info_refresh`): [docs/formats.md](docs/formats.md).

## Develop

```sh
pnpm install && pnpm test && pnpm run typecheck
```

Sibling project: [agent-perms](https://github.com/clmrb/agent-perms), the same idea
for permissions. MIT license.
