/**
 * Domain entities of an LLM registry: {@link Provider}, {@link Model}, and {@link Role}.
 *
 * Each entity encapsulates its own policy rules (such as interactive vs.
 * non-interactive class admission and gateway reachability) rather than
 * scattering conditionals across scripts and callers.
 */

/** Execution mode of a role resolution request. */
export type ExecutionMode = "interactive" | "non-interactive";

/** Options accepted when constructing a {@link Provider}. */
export interface ProviderInit {
  /** Unique provider name in the registry. */
  name: string;
  /** Transport kind: OpenAI-compatible HTTP endpoint or local CLI subscription. */
  kind: "openai" | "cli";
  /** Base URL for OpenAI-compatible providers. */
  base_url?: string;
  /** Alternative URL used by gateways (e.g. tunnels or container loopback maps). */
  gateway_base_url?: string;
  /** Name of the environment variable holding the provider API key. */
  api_key_env?: string;
  /** LiteLLM routing prefix (defaults to "openai"). */
  litellm_prefix?: string;
  /** Data classes admitted by this provider. */
  data_classes: readonly string[];
  /** Subset of `data_classes` allowed in interactive sessions only (excluded from non-interactive runs). */
  interactive_only_classes?: readonly string[];
  /** Request timeout in seconds, forwarded to gateways when set. */
  timeout?: number;
  /** Optional monthly budget cap in EUR (declarative metadata). */
  budget_eur_month?: number;
  /** Optional name of the harness that runs this provider (`kind = "cli"` only), returned by `resolve`. */
  harness?: string;
}

/** A model provider: an OpenAI-compatible endpoint, or a CLI subscription reached through its own tool. */
export class Provider {
  /** Provider name (key under `[providers.*]`). */
  readonly name: string;
  /** Transport kind: `"openai"` (gateway-servable) or `"cli"` (direct harness only). */
  readonly kind: "openai" | "cli";
  /** OpenAI-compatible base URL. */
  readonly base_url?: string;
  /** URL a gateway uses to reach the provider, when it differs from `base_url`. */
  readonly gateway_base_url?: string;
  /** Name of the environment variable holding the provider key. Absent: no authentication. */
  readonly api_key_env?: string;
  /** Model prefix for the LiteLLM format (LiteLLM routes `"prefix/model"`). */
  readonly litellm_prefix: string;
  /** Data classes admitted by this provider. */
  readonly data_classes: string[];
  /** Data classes admitted only in interactive mode (rejected in non-interactive runs and gateways). */
  readonly interactive_only_classes: readonly string[];
  /** Request timeout in seconds, passed to gateways when set. */
  readonly timeout?: number;
  /** Optional monthly budget metadata in EUR. */
  readonly budget_eur_month?: number;
  /** Optional name of the harness that runs this provider (`kind = "cli"` only). */
  readonly harness?: string;
  readonly #admittedSet: ReadonlySet<string>;
  readonly #interactiveOnlySet: ReadonlySet<string>;

  /** Create a validated provider entity. */
  constructor(init: ProviderInit) {
    this.name = init.name;
    this.kind = init.kind;
    this.base_url = init.base_url;
    this.gateway_base_url = init.gateway_base_url;
    this.api_key_env = init.api_key_env;
    this.litellm_prefix = init.litellm_prefix ?? "openai";
    this.data_classes = [...init.data_classes];
    this.interactive_only_classes = Object.freeze([...(init.interactive_only_classes ?? [])]);
    this.timeout = init.timeout;
    this.budget_eur_month = init.budget_eur_month;
    this.harness = init.harness;
    this.#admittedSet = new Set(this.data_classes);
    this.#interactiveOnlySet = new Set(this.interactive_only_classes);
  }

  /** Effective URL a gateway uses to reach this provider (`gateway_base_url` overrides `base_url`). */
  get gatewayUrl(): string {
    return this.gateway_base_url ?? this.base_url ?? "";
  }

  /**
   * Return true when this provider admits `klass` in the given execution mode.
   * Classes listed in `interactive_only_classes` are denied in `"non-interactive"` mode.
   */
  admits(klass: string, mode: ExecutionMode = "interactive"): boolean {
    if (!this.#admittedSet.has(klass)) return false;
    if (mode === "non-interactive" && this.#interactiveOnlySet.has(klass)) return false;
    return true;
  }

  /** Return true when a gateway of class `klass` may route requests to this provider. */
  isGatewayServable(klass: string): boolean {
    return this.kind === "openai" && this.admits(klass, "non-interactive");
  }
}

/** Options accepted when constructing a {@link Model}. */
export interface ModelInit {
  /** Registry alias (key under `[models.*]`). */
  alias: string;
  /** Name of the provider serving this model. */
  provider: string;
  /** Provider-side model identifier. */
  id: string;
  /** Capability tags (e.g. `"code-agent"`, `"review"`, `"quick"`). */
  capabilities: readonly string[];
  /** Model family used to enforce reviewer independence (`differ_from`). */
  family: string;
  /** Whether the model emits reasoning traces. */
  reasoning?: boolean;
  /** Context window size in tokens, when declared. */
  context_window?: number;
  /** Declarative operator warnings surfaced by `resolve` and calling tools. */
  warnings?: readonly string[];
  /** Default thinking/reasoning level hint for harnesses (e.g. `"low"`, `"high"`). */
  thinking?: string;
  /** Short declarative guidance on how harnesses should invoke this model. */
  harness_notes?: string;
}

/** A model served by a provider, addressed by its registry alias (the key under `[models.*]`). */
export class Model {
  /** Registry alias of the model. */
  readonly alias: string;
  /** Name of the provider serving this model. */
  readonly provider: string;
  /** Provider-side model identifier. */
  readonly id: string;
  /** Declared capability tags. */
  readonly capabilities: string[];
  /** Model family identifier (checked by `Role.differ_from`). */
  readonly family: string;
  /** True when the model uses explicit reasoning mode. */
  readonly reasoning?: boolean;
  /** Declared context window size in tokens. */
  readonly context_window?: number;
  /** Declarative warnings surfaced when this model is selected. */
  readonly warnings: readonly string[];
  /** Optional thinking level hint consumed by harnesses. */
  readonly thinking?: string;
  /** Optional harness guidance note. */
  readonly harness_notes?: string;

  /** Create a validated model entity. */
  constructor(init: ModelInit) {
    this.alias = init.alias;
    this.provider = init.provider;
    this.id = init.id;
    this.capabilities = [...init.capabilities];
    this.family = init.family;
    this.reasoning = init.reasoning;
    this.context_window = init.context_window;
    this.warnings = Object.freeze([...(init.warnings ?? [])]);
    this.thinking = init.thinking;
    this.harness_notes = init.harness_notes;
  }

  /** Return true when this model declares the given capability tag. */
  hasCapability(capability: string): boolean {
    return this.capabilities.includes(capability);
  }
}

/** Options accepted when constructing a {@link Role}. */
export interface RoleInit {
  /** Role name (key under `[roles.*]`). */
  name: string;
  /** Ordered fallback chain of model aliases. */
  chain: readonly string[];
  /** Optional role whose head model must belong to a different family. */
  differ_from?: string;
}

/** A role (`executor`, `reviewer`, …): an ordered chain of model aliases, the first admissible one runs. */
export class Role {
  /** Role name. */
  readonly name: string;
  /** Ordered list of model aliases, from primary choice to fallbacks. */
  readonly chain: string[];
  /** Optional role name whose head model must not share a family with this role's head. */
  readonly differ_from?: string;

  /** Create a validated role entity. */
  constructor(init: RoleInit) {
    this.name = init.name;
    this.chain = [...init.chain];
    this.differ_from = init.differ_from;
  }
}
