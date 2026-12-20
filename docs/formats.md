# Formats: details and limits

| Format | Output | Documented against |
| --- | --- | --- |
| `litellm` | gateway YAML (`model_list`, fallbacks from role chains) | LiteLLM 1.114.0 ([docs](https://docs.litellm.ai/docs/proxy/configs)) |
| `bifrost` | gateway `config.json` (custom OpenAI-compatible providers, key aliases map role to model) | Bifrost ([docs](https://docs.getbifrost.ai/deployment-guides/config-json), [aliasing](https://docs.getbifrost.ai/providers/aliasing-models)) |
| `opencode` | `opencode.json` custom provider | opencode ([docs](https://opencode.ai/docs/providers/)) |
| `codex` | `~/.codex/config.toml` `[model_providers.<id>]` block | Codex CLI ([docs](https://developers.openai.com/codex/config-advanced)) |
| `aider` | `.aider.conf.yml` fragment (model and `openai-api-base`) | Aider ([docs](https://aider.chat/docs/llms/openai.html)) |
| `env` / `json` | neutral per-role file: base URL, model, key variable **name** | none |
| `vibe` | `[[providers]]` / `[[models]]` block for Mistral Vibe | Mistral Vibe |
| `pi` | `models.json` for the pi agent harness | pi |

## Rules the registry enforces

- Providers of kind `cli` (subscriptions a harness runs directly) are never served by a gateway.
- `differ_from` rejects two roles whose head models come from the same family, so a reviewer is not a clone of the executor.
- A gateway of class N only includes models whose provider admits N.
- No secret enters a generated file. Each format translates the variable name the way its tool expects (`os.environ/MY_KEY`, `env.MY_KEY`, `env_key = "MY_KEY"`).
- A `[[target]]` may declare `endpoint` (http(s) base URL of the OpenAI-compatible API the
  generated gateway serves, like a provider `base_url`, e.g. `http://127.0.0.1:4000/v1`;
  clients append the route: `/chat/completions`, `/responses`…) and `key_file` (path of the
  file holding the gateway key, never the key itself; requires `endpoint`). At most one target
  per class may declare `endpoint`; otherwise the registry fails to load, so every command
  fails, `check` included.

## LiteLLM model info refresh is off by default

Out of the box, the LiteLLM proxy calls `GET <api_base>/v1/models` on every OpenAI-compatible deployment at startup, then every 300 seconds, only to learn token limits. That wakes servers that start on demand (socket activation, scale-to-zero, serverless GPUs) and sends regular authenticated calls to cloud APIs. Generated configs set `general_settings.disable_model_info_refresh: true`. The cost: LiteLLM no longer discovers context limits for models it does not already know, so `enable_pre_call_checks` and `context_window_fallbacks` cannot use them. Set `model_info_refresh = true` on the target to keep LiteLLM's default.

## Notes

- Keyless endpoints are emitted as `api_key: "none"` (LiteLLM) and `"value": "none"` (Bifrost).
- `vibe` targets are usually `block = true`: only the marker-delimited part of the file is rewritten.
- The generated files say nothing about where the variables are filled: that belongs to your secret manager.
