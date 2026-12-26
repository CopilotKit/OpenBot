/**
 * HOW EACH MODEL PROVIDER IS CALLED: ONE TABLE, READ BY THE GATEWAY, THE BUILT-IN AGENT AND EVERY
 * ENGINE.
 *
 * Every provider caches a prompt, carries a model's reasoning between steps, loads tools on demand
 * and clears a long history its own way. Until this table each place that called a model decided
 * those for itself, from a host name it recognised: the gateway's cache policy, the built-in
 * agent's own cache marks, the LangGraph engine's request shape, and the five copies of trimming.
 * They disagreed, and a Claude or Gemini model behind a router got no caching at all, because the
 * router's address named neither. The parity runs of 11 Dec 2026 read 79.6% of their input from
 * cache against the leaders' 90%+ (OpenAI's guide, Manus, Claude Code at 89%, Cursor at 95%).
 *
 * THE VALUES LIVE IN `model-call-policy.json`, beside this file: one row per route (the OpenAI API,
 * a ChatGPT plan, Anthropic's API, a Claude plan, Claude and other models on Bedrock, Gemini, xAI,
 * and any other OpenAI-compatible address, with Claude and Gemini behind one each given their own
 * row). Every fact in it was read from the provider's own docs, with the source beside it. This
 * module adds types and validation, the same as `model-providers.ts` does for its file, and picks a
 * route: a sign-in first, then the address, then, at an address no row names, the family of the
 * model behind it. `shared/model_call_policy.py` is its Python twin, held to the same cases
 * (`fixtures/model-call-routes.json`).
 *
 * A row may name another it `extends`: objects merge key by key, anything else (a list, a value,
 * an explicit null) replaces. A route whose rows the file gets wrong stops the process at startup
 * with the path of the key, never at the first model call.
 *
 * Facts only, as `model-providers.ts` is: which of these a caller acts on is the caller's decision,
 * beside the code that builds its request.
 */

import policyJson from "./model-call-policy.json";

const WHERE = "shared/model-call-policy.json";

export const WIRES = [
  "openai.responses",
  "openai.chat",
  "anthropic.messages",
  "bedrock.invoke_anthropic",
  "bedrock.converse",
  "gemini.generate_content",
] as const;
export type Wire = (typeof WIRES)[number];

export const CACHE_MODES = ["automatic", "explicit_marks"] as const;
export type CacheMode = (typeof CACHE_MODES)[number];

export const REASONING_CARRIES = [
  "encrypted_item",
  "signed_block",
  "signed_block_where_returned",
  "thought_signature",
  "where_returned",
  "none",
] as const;
export type ReasoningCarry = (typeof REASONING_CARRIES)[number];

export const ON_DEMAND_TOOLS = [
  "native_tool_search",
  "native_tool_retrieval",
  "additional_tools_item",
  "call_found_tool",
] as const;
export type OnDemandTools = (typeof ON_DEMAND_TOOLS)[number];

/** Where a cache mark goes: the tool list, the system prompt, the step before, the moving end. */
export type MarkPlace = "tools" | "system" | "previous_step" | "moving_end";

/** A rule picked per model: the first whose `model` pattern matches the model's id wins. */
export type PerModel<T> = ReadonlyArray<{ readonly model: string } & T>;

export type CacheMarks = {
  readonly max: number;
  readonly field: "cache_control" | "cachePoint";
  readonly places: readonly MarkPlace[];
  /** Whether one top-level mark that follows the conversation is taken here. */
  readonly automatic_top_level: boolean;
  readonly automatic_top_level_verified?: boolean;
  readonly lookback_blocks?: number;
  /** Models these marks apply to, where only some take them. */
  readonly only_models?: string;
  /** Whether an endpoint here may refuse the marks: dropped once and remembered per connection. */
  readonly refusable?: boolean;
};

export type CachePolicy = {
  readonly mode: CacheMode;
  /** The body field a per-thread key goes in, or null where the provider reads none. */
  readonly key_field: string | null;
  /** Whether an endpoint on this route may refuse the key: dropped once, remembered per connection. */
  readonly key_refusable: boolean;
  /** Headers that carry the same per-thread value for routing to the machine that holds the cache. */
  readonly session_headers: readonly string[];
  /**
   * A body field that carries the same per-thread value as the key, where the provider routes by one
   * of its own ahead of the key (OpenRouter's `session_id`, read before `x-session-id` and the key).
   */
  readonly session_body_field?: string | null;
  /**
   * Request fields OpenBot never adds on this route: Azure's models before GPT-5.6 answer 400 to
   * `prompt_cache_options` and `prompt_cache_breakpoint`. A caller's own request is passed on as it
   * came, as a gateway must (code.claude.com/docs/en/llm-gateway: forward cache fields unchanged).
   */
  readonly never_send?: readonly string[];
  readonly marks: CacheMarks | null;
  readonly instructions_placement: string;
  /** How long an entry lives unread, in seconds; null where the provider names no number. */
  readonly lifetime_seconds: number | null;
  readonly long_lifetime_seconds: number | null;
  readonly long_lifetime_when?: string;
  /** A longer life tried on these marks, against the default, until a live check settles it. */
  readonly long_lifetime_trial?: {
    readonly places: readonly MarkPlace[];
    readonly verified: boolean;
  };
  readonly lifetime_field?: string;
  readonly explicit_cache?: {
    readonly field: string;
    readonly only_models: string;
    readonly default_on: boolean;
  } | null;
  /** Tokens at the end of each request a provider leaves uncached even on a hit, per model. */
  readonly uncached_tail_tokens?: PerModel<{ readonly tokens: number }>;
  /**
   * What must stay the same from call to call of one conversation, or the provider's cache starts
   * over (Gemini's thinking level, tools, system instruction, generation config and response format;
   * Groq's tools, tool choice and images). Facts for every caller to keep; the gateway pins only what
   * it can pin without changing what a call asks for (`reasoning.pin_per_conversation`).
   */
  readonly fixed_per_conversation?: readonly string[];
  /**
   * The fewest tokens a prefix must hold before this route caches it, per model. `tokens: null` with
   * `verified: false` where the provider publishes none: read as unknown ({@link minCacheableTokens}).
   */
  readonly min_cacheable_tokens: PerModel<{
    readonly tokens: number | null;
    readonly verified?: boolean;
  }>;
  /** The most tokens of prefix a mark can cache, per model (Nova: 20,000); none past it is placed. */
  readonly max_cacheable_tokens?: PerModel<{ readonly tokens: number }>;
};

/**
 * A dated change to what a route's cache costs, for the cost side as `price_cliffs` is: from `from`
 * (YYYY-MM-DD), writes for the matching models cost `write_multiplier` times base input, and an
 * entry is kept at least `min_lifetime_seconds` (Gemini 4 from 2027-01-12). Nothing about how a
 * call is sent changes with it.
 */
export type CacheCharge = {
  readonly model: string;
  readonly from: string;
  readonly write_multiplier: number;
  readonly min_lifetime_seconds?: number;
};

export type ReasoningPolicy = {
  readonly carry: ReasoningCarry;
  readonly field: string | null;
  readonly include?: readonly string[];
  readonly store: boolean | null;
  /** Whether the provider refuses or drops a reasoning artefact sent back changed. */
  readonly must_be_unmodified: boolean;
  /** Whether a change to the history before a reasoning artefact drops it or is refused. */
  readonly history_before_must_be_unchanged: boolean;
  readonly pin_per_conversation?: string;
  /** The thinking levels each model accepts, where the route names levels. */
  readonly thinking_levels?: PerModel<{ readonly levels: readonly string[] }>;
  /**
   * Whether the model gateway asks the provider to stream the model's thinking notes on every call
   * (Gemini's `includeThoughts`, which Gemini CLI sets on every chat model), so its stream is never
   * silent while the model thinks, and a caller reads them as reasoning. A caller that asks for none
   * gets none.
   */
  readonly stream_thoughts?: boolean;
};

/**
 * How a step with tools off (the last step of a turn the run guard wound up, a helper at its
 * budget, the person's Stop here) is sent, so it reads the cache the step before wrote:
 * - `tool_choice_none`: the tool list as the step before, `tool_choice: "none"` (OpenAI's caching
 *   guide: preserve tool definitions; set tool_choice "none" instead of removing them);
 * - `keep_and_refuse`: the tool list and the tool choice as the step before, and any call the
 *   step makes refused, not run (Anthropic: changing tools invalidates the whole cache, changing
 *   tool_choice the messages cache; and wherever a provider publishes no guarantee).
 * Never with the tool list dropped: that rewrites the whole prompt and reads nothing from cache.
 */
export const OFF_STEPS = ["tool_choice_none", "keep_and_refuse"] as const;
export type OffStep = (typeof OFF_STEPS)[number];

export type ToolsPolicy = {
  readonly on_demand: OnDemandTools;
  readonly defer_field: string | null;
  readonly search_tool?: string;
  readonly add_mid_thread: string | null;
  readonly narrow_without_change: string | null;
  readonly off_step: OffStep;
};

export type NativeClearing = {
  readonly kind: string;
  readonly edit: string;
  readonly beta: string;
  readonly trigger_tokens: number;
  readonly keep: number;
  readonly clear_at_least: boolean;
};

export type NativeCompaction = {
  readonly kind: string;
  readonly edit?: string;
  readonly beta?: string;
  readonly threshold_field?: string;
  readonly trigger_item?: string;
  readonly trigger_tokens?: number;
  readonly min_trigger_tokens?: number;
  readonly keeps_reasoning: boolean;
};

export type Continuation = {
  readonly mode: "websocket";
  readonly max_connection_seconds: number;
  readonly max_in_flight: number;
  readonly on_miss: "full_request";
  readonly verified: boolean;
};

/**
 * The API a model call goes to the provider on, which decides when its first byte comes: the
 * Responses API's `response.created` and Anthropic's `message_start` come as soon as the request is
 * taken, before the model reasons; a Chat Completions chunk and a Gemini `streamGenerateContent`
 * chunk (with its HTTP headers) come only once the model has thought (measured 25 Dec 2026, see the
 * rows' sources).
 */
export const STALL_APIS = [
  "responses",
  "chat_completions",
  "messages",
  "generate_content",
  "converse",
] as const;
export type StallApi = (typeof STALL_APIS)[number];

/**
 * A first-event window for some of a route's calls: the first rule whose `model` pattern matches the
 * call's model, whose `apis` (any, where unset) name the API it goes on, and whose `efforts` (any,
 * where unset) name the reasoning effort it asks for (`default` for a call that names none) wins.
 */
export type FirstEventRule = {
  readonly model: string;
  readonly apis?: readonly StallApi[];
  readonly efforts?: readonly string[];
  readonly seconds: number;
  /** The tries it allows, where they differ from the rule's `retries`: a long window, fewer tries. */
  readonly retries?: number;
};

/**
 * A model request that never starts answering, or whose stream goes quiet part way. Every route has
 * one (`stall` on its row, or on the row it extends):
 * - `first_event_seconds`: how long the gateway waits for the first byte of a streamed answer before
 *   it abandons the request and sends it again on a fresh connection, plus
 *   `first_event_seconds_per_32kb` for each 32 KB of request (Claude Code's allowance for sending it);
 *   `first_event`, where a row has it, sets the window per API, model and effort, measured, first
 *   match wins, before `first_event_seconds`;
 * - `idle_seconds`: how long a stream may then send nothing before it counts as stalled;
 * - `retries`: how many times a request that never started is sent again, with full-jitter backoff;
 * - `retry_first_event_seconds`, where a row has it: the window for each try after the first, never
 *   shorter than the first try's. A provider that holds requests in a queue while it is busy sends
 *   nothing until the model starts, so a try sent again goes to the back of the same queue; it gets
 *   longer, as Claude Code's retry after its first-byte deadline waits longer than the first attempt;
 * - `retry_wait_seconds`, where a row has it: the wait before a try after a stall, jittered, in place
 *   of the gateway's half-second first backoff, so a busy provider's queue is not asked again at once;
 * - `fresh_connection`: each try after a stall goes out on a new connection, over HTTP, never the
 *   socket or pooled connection that went quiet.
 */
export type StallPolicy = {
  readonly first_event_seconds: number;
  /** Per API, model and effort, first match wins, before `first_event_seconds`. */
  readonly first_event?: readonly FirstEventRule[];
  /** Added to the first-event window per 32 KB of request, for the time a large body takes to send. */
  readonly first_event_seconds_per_32kb: number;
  /** The window for each try after the first, where it is longer than the first try's. */
  readonly retry_first_event_seconds?: number;
  /** The wait before a try after a stall, jittered, where a busy provider asks for one. */
  readonly retry_wait_seconds?: number;
  readonly idle_seconds: number;
  readonly retries: number;
  readonly fresh_connection: boolean;
  readonly verified: boolean;
  readonly sources: readonly string[];
};

/** What a call is, for its first-event window: the API it goes on, its model, its effort. */
export type StallCall = {
  readonly api: StallApi;
  readonly model?: string | undefined;
  /** The reasoning effort the call asks for, as it names it; unset where it names none. */
  readonly effort?: string | undefined;
};

/**
 * The first-event window, in seconds, a call on a route with this stall rule is held to, before the
 * allowance for its size, and the retries it allows: the first `first_event` rule that matches it,
 * else `first_event_seconds` and `retries`. `retrySeconds` is the window for each try after the
 * first (`retry_first_event_seconds`, never shorter than the first try's), and `retryWaitSeconds`
 * the wait before one, where the row names it.
 */
export function firstEventOf(
  stall: StallPolicy,
  call: StallCall,
): {
  seconds: number;
  retries: number;
  retrySeconds: number;
  retryWaitSeconds?: number | undefined;
} {
  const effort = call.effort?.trim().toLowerCase() || "default";
  const model = call.model ?? "";
  const rule = stall.first_event?.find(
    (each) =>
      new RegExp(each.model).test(model) &&
      (!each.apis || each.apis.includes(call.api)) &&
      (!each.efforts || each.efforts.includes(effort)),
  );
  const seconds = rule?.seconds ?? stall.first_event_seconds;
  return {
    seconds,
    retries: rule?.retries ?? stall.retries,
    retrySeconds: Math.max(seconds, stall.retry_first_event_seconds ?? 0),
    retryWaitSeconds: stall.retry_wait_seconds,
  };
}

export type PriceCliff = {
  readonly model: string;
  readonly above_input_tokens: number;
  readonly applies_to: "whole_request";
};

export type RoutePolicy = {
  readonly id: RouteId;
  readonly label: string;
  readonly provider: string;
  /** Host patterns (anchored regular expressions) this route answers at. */
  readonly hosts: readonly string[];
  /** The model family a route at a shared address is for. */
  readonly family?: string;
  /**
   * Whether this address also serves other makers' models (Microsoft Foundry, a router): a model whose
   * family has its own row behind an OpenAI-compatible address, and none at this address, takes that
   * family row here too ({@link routeFor}), so Claude on Foundry keeps Claude's marks.
   */
  readonly shared_address?: boolean;
  /** The sign-in this route serves. */
  readonly sign_in?: string;
  readonly wire: Wire;
  readonly cache: CachePolicy;
  readonly reasoning: ReasoningPolicy;
  readonly tools: ToolsPolicy;
  readonly context: {
    /** The rule in `room_rules` this route keeps a long run's history by; absent: `clear`. */
    readonly room_rule?: string;
    readonly native_clearing: NativeClearing | null;
    readonly native_compaction: NativeCompaction | null;
  };
  readonly continuation: Continuation | null;
  /** How a request that never starts answering, or stalls part way, is abandoned and sent again. */
  readonly stall?: StallPolicy | null;
  readonly speed_tier: {
    readonly field: string;
    readonly value: string;
    readonly default_on: boolean;
  } | null;
  readonly price_cliffs: readonly PriceCliff[];
  /** Dated changes to what the route's cache costs ({@link CacheCharge}). */
  readonly cache_charges?: readonly CacheCharge[];
  readonly step_budget: { readonly default_max_output_tokens: number | null };
  /** Where a beta flag goes, where it is not the `anthropic-beta` header. */
  readonly betas_in?: string;
  /**
   * The betas this route takes: key = the beta a caller sent, value = what the provider takes for
   * it. A beta not listed is dropped rather than sent, where a route has this map.
   */
  readonly betas_accepted?: Readonly<Record<string, string>>;
  readonly betas_accepted_verified?: boolean;
  readonly always_send_max_tokens?: boolean;
  /** On a route that serves many vendors' models (Bedrock), how each family is called. */
  readonly model_families?: PerModel<ModelFamily>;
  /** How the provider says its model declined, in an answer or as an error (`refusalIn`). */
  readonly refusals?: RouteRefusals;
  /** Where the provider counts the tokens a call used, and what a missing cache count means. */
  readonly usage: UsagePolicy;
  readonly sources: readonly string[];
};

/** The answer shapes a route's `usage` names: the provider's own, on the route's wire. */
export const USAGE_SHAPES = [
  "anthropic",
  "openai_chat",
  "openai_responses",
  "gemini",
  "converse",
] as const;
export type UsageShape = (typeof USAGE_SHAPES)[number];

/** Every shape `usage_shapes` describes: each route's, and AG-UI's own `TokenUsage` entry. */
export const READ_SHAPES = [...USAGE_SHAPES, "agui"] as const;
export type ReadShape = (typeof READ_SHAPES)[number];

/**
 * What a cache-read count the provider left out of a usage block means:
 * - `zero`: nothing was read. The provider drops a zero (Gemini's JSON drops every zero count) or a
 *   router drops the details on a miss, so the call is a miss and is counted as one.
 * - `unknown`: the provider may not count at all (vLLM without its flag), so it stays unreported.
 * An answer with no usage block at all, or one whose block carries no input count (a stream's
 * output-only delta), is never read as zero, whatever the row says.
 */
export const ABSENT_CACHE_READS = ["zero", "unknown"] as const;
export type AbsentCacheRead = (typeof ABSENT_CACHE_READS)[number];

/**
 * A route's `usage` section. Paths are dotted, relative to the usage object the provider sends, and
 * tried in order: the first that holds a count wins.
 */
export type UsagePolicy = {
  readonly shape: UsageShape;
  readonly input: string;
  /** Whether the input count includes the cache's reads and writes (OpenAI, Gemini) or not (Anthropic, Converse). */
  readonly input_includes_cached: boolean;
  readonly cache_read: readonly string[];
  readonly cache_write: readonly string[];
  readonly absent_cache_read: AbsentCacheRead;
  /** False where the provider can't measure what it caches: its share is reported unmeasured. */
  readonly reports_cache: boolean;
  readonly sources: readonly string[];
};

/** Where one answer shape keeps its counts (`usage_shapes` in the file). */
export type UsageShapePaths = {
  readonly input: string;
  readonly input_includes_cached: boolean;
  readonly cache_read: readonly string[];
  readonly cache_write: readonly string[];
  /** Added together: the whole output (Gemini counts thoughts apart from the answer). */
  readonly output_parts: readonly string[];
  /** The part of the output that was reasoning, where the shape counts it. */
  readonly reasoning: string | null;
  readonly sources: readonly string[];
};

/**
 * One call's counts, disjoint as Anthropic counts them (and as OpenBot stores them): `inputTokens`
 * is the input neither read from nor written to a cache; `reasoningTokens` is part of
 * `outputTokens`. A count nobody reported is absent, never 0.
 */
export type UsageCounts = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
  reasoningTokens?: number;
};

/**
 * One shape a provider's refusal takes.
 * - In an answer: the value at `path` (`a.b`, `a[].b` for any item of a list) is one of `values`.
 *   The category is `category`, or the value at `category_path`; the provider's own sentence for it is
 *   at `explanation_path`.
 * - As an error: the answer's status is one of `status` (any, where unset), and its body names
 *   `code` (as any `code` field) or matches `message` (a pattern, any case), or both where both are
 *   set. The category is `category`.
 * A shape `verified: false` is a third party's report, read as unknown: never matched.
 * An error shape may name `retry`: the request sent again, in order, before the refusal stands
 * (`RefusalRetry`). With none, the refusal stands at once.
 */
export type RefusalShape = {
  readonly path?: string;
  readonly values?: readonly string[];
  readonly status?: readonly number[];
  readonly code?: string;
  readonly message?: string;
  readonly category?: string;
  readonly category_path?: string;
  readonly explanation_path?: string;
  readonly verified?: boolean;
  readonly retry?: readonly RefusalRetry[];
};

/**
 * One more try at a request the provider refused, as the provider's own advice allows:
 * - `as_sent`: the same request again (a classifier that flags by chance passes it the next time);
 * - `without_reasoning`: the same request with the reasoning carried from earlier steps taken out, a
 *   request that stands on its own. Tried only where the request carried some.
 */
export type RefusalRetry = "as_sent" | "without_reasoning";

export const REFUSAL_RETRIES: readonly RefusalRetry[] = [
  "as_sent",
  "without_reasoning",
];

export type RouteRefusals = {
  readonly answers: readonly RefusalShape[];
  readonly errors: readonly RefusalShape[];
  readonly sources: readonly string[];
};

/** How one family of models behind a shared route caches, reasons and picks tools. */
export type ModelFamily = {
  readonly family: string;
  /** A cache point it takes, caching it does by itself, or none (a mark is refused). */
  readonly cache: "cachePoint" | "automatic" | "none";
  /** What its card says beside that, where it matters (explicit caching only off Converse). */
  readonly note?: string;
  readonly reasoning: "signed" | "unsigned" | "none";
  /** Whether its reasoning must be sent back for the next step to work. */
  readonly reasoning_needed_back: boolean;
  readonly tool_choice: readonly string[];
  /** Probed against the provider ("live"), or read from its docs only ("docs"). */
  readonly checked: "live" | "docs";
  /** Where this family's usage reads apart from the route's (`usageCounts`), merged over it. */
  readonly usage?: Partial<
    Pick<UsagePolicy, "absent_cache_read" | "reports_cache">
  >;
};

export const ROUTE_IDS = [
  "openai-api",
  "chatgpt-plan",
  "chatgpt-sign-in",
  "anthropic-api",
  "claude-plan",
  "bedrock-claude",
  "bedrock-other",
  "gemini-api",
  "xai-api",
  "openai-compatible",
  "compat-claude",
  "compat-gemini",
  "azure-openai",
  "openrouter",
  "openrouter-claude",
  "openrouter-gemini",
  "deepseek",
  "groq",
] as const;
export type RouteId = (typeof ROUTE_IDS)[number];

/** Where anything no row names goes: the OpenAI way. */
export const DEFAULT_ROUTE: RouteId = "openai-compatible";

export type ContextRoom = {
  /** How many of the newest tool results Anthropic's own clearing is told to keep (it counts uses). */
  readonly keep_recent_results: number;
  /** How many tokens of the newest tool results every engine's room keeps whole, by size. */
  readonly keep_recent_tokens: number;
  /** How much of an older result stays in the conversation, beside the handle to read it back. */
  readonly preview_chars: number;
  /** Whether what was cleared stays cleared, so the next step reads the same prefix from cache. */
  readonly hold_boundary: boolean;
  /** After a clearing, the share of the trigger the room drops to and then holds. */
  readonly low_share: number;
  /** A clearing runs only if it frees at least this many tokens, so the miss it causes pays. */
  readonly clear_at_least_tokens: number;
  /** Characters per token of the table's own rule, where no route's rule is known. */
  readonly chars_per_token_fallback: number;
  /** Characters per token where a request is bounded with no provider count to correct it. */
  readonly chars_per_token_worst: number;
  /** Past this many characters a token, a provider's count is not of the request it is read against. */
  readonly chars_per_token_most: number;
  readonly chars_per_token_summary_piece: number;
};

/** The kinds of rule a route keeps a long run's history by (`room_rules` in the file). */
export const ROOM_RULE_KINDS = ["clear", "compact"] as const;
export type RoomRuleKind = (typeof ROOM_RULE_KINDS)[number];

/**
 * The rule where no route is known at all (a caller that asks with none). Every route in the table
 * names its own (`readPolicy` refuses one that doesn't), Claude Code's or, on the GPT routes, Codex's.
 */
export const DEFAULT_ROOM_RULE = "clear";

/** A rule a route keeps a long run's history by. */
export type RoomRulePolicy =
  | {
      readonly kind: "clear";
      readonly sources: readonly string[];
    }
  | CompactRulePolicy;

/** How a `compact` rule's compaction is asked for: the model gateway sends it ({@link CompactRulePolicy}). */
export const COMPACTIONS = ["same_prefix_summary", "openai_server"] as const;
export type Compaction = (typeof COMPACTIONS)[number];

/**
 * THE ONE RULE KIND OF THE LEADERS' HARNESSES (Claude Code's, and Codex's): nothing cleared mid-run,
 * the history only grows, and near the window's edge the model gateway compacts it. Every field is
 * the route's own, so any route names its own numbers and its own way of compacting:
 * - the window it counts in: the model's own (its listing's, else `fallback_window_tokens`), held to
 *   `windows` where one names the model (Claude Code's 400,000 `auto` window on a native-1M Claude);
 * - the compaction point: `compact_at_share` of that window, or that window less
 *   `compact_below_tokens` (exactly one);
 * - the hard cap, where an engine's room makes room as a last resort if nothing compacted:
 *   `hard_cap_share` of the model's own window, or that window less `hard_cap_below_tokens` (exactly
 *   one);
 * - how the gateway compacts: `same_prefix_summary` (OpenBot's summary asked on the request's own
 *   prefix, Claude Code's way, keeping the newest `keep_recent_tokens` word for word) or
 *   `openai_server` (OpenAI's own compaction item).
 */
export type CompactRulePolicy = {
  readonly kind: "compact";
  readonly windows: PerModel<{ readonly tokens: number }>;
  readonly fallback_window_tokens: number;
  readonly compact_at_share?: number;
  readonly compact_below_tokens?: number;
  readonly hard_cap_share?: number;
  readonly hard_cap_below_tokens?: number;
  readonly compaction: Compaction;
  /**
   * For `same_prefix_summary`, and for `openai_server` where OpenAI refuses its compaction: the
   * most of the newest messages kept word for word, in tokens (the latest step is kept whole
   * whatever its size).
   */
  readonly keep_recent_tokens?: number;
  /**
   * The least of the newest messages kept word for word, in tokens, where `keep_recent_tokens`
   * allows: Claude Code widens what it keeps until this and `keep_recent_min_text_messages` are met.
   */
  readonly keep_recent_min_tokens?: number;
  /** The fewest messages with words in them (not only calls and results) kept word for word. */
  readonly keep_recent_min_text_messages?: number;
  /** For `openai_server`: the person's messages its compaction keeps, newest first, in tokens. */
  readonly keep_user_tokens?: number;
  /**
   * For `same_prefix_summary`: the share of the compaction point from which the gateway prepares the
   * summary in the background, so the request that crosses the point swaps it in without a wait
   * (Claude Code's `precompute_reuse`). Unset: the summary is made when the point is reached.
   */
  readonly prepare_at_share?: number;
  /**
   * The provider's context edits every request on the rule carries, identical step to step, where
   * the route's row offers its context editing and the request thinks: Claude Code's one edit,
   * `clear_thinking_20251015` keep `"all"` (shared/thinking-edit.ts).
   */
  readonly context_edits?: readonly ContextEdit[];
  /**
   * Characters a token where the conversation's own rate isn't measured yet: the provider family's
   * documented ratio. Never a floor: a measured rate counts both ways.
   */
  readonly chars_per_token: number;
  /** Whether the Bot is offered tools that read a summarized or cut result back. */
  readonly read_back: boolean;
  readonly sources: readonly string[];
};

/** One of the provider's context edits a rule sends on every request (`context_edits`). */
export type ContextEdit = {
  readonly type: "clear_thinking_20251015";
  readonly keep: "all";
};

/** A rule with the name a route gives it. */
export type NamedRoomRule = RoomRulePolicy & { readonly name: string };

/**
 * How many input tokens one family of models takes (`windows.models` in the file), matched on the
 * lowercased id, first match wins. Read only where a provider's listing names no window.
 */
export type ModelWindow = {
  readonly model: string;
  readonly tokens: number;
  /** The family in `families`, or the Bedrock family in `model_families`, it answers for. */
  readonly family: string;
  readonly source: string;
  /** False where the number was not read on the provider's own page: read as unknown. */
  readonly verified?: boolean;
};

/** The fewest and the most tokens a window in the table may name. */
const WINDOW_TOKENS_RANGE = [1_000, 100_000_000] as const;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

function fail(problem: string): never {
  throw new Error(`${WHERE}: ${problem}`);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `over` on top of `base`: objects merge key by key; a list, a value or a null replaces. */
function merged(base: JsonObject, over: JsonObject): JsonObject {
  const out: JsonObject = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const below = out[key];
    out[key] =
      isObject(value) && isObject(below) ? merged(below, value) : value;
  }
  return out;
}

function at(row: JsonObject, path: string): Json | undefined {
  let value: Json | undefined = row;
  for (const part of path.split(".")) {
    if (!isObject(value) || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

function requireOneOf<T extends string>(
  row: JsonObject,
  path: string,
  where: string,
  allowed: readonly T[],
): T {
  const value = at(row, path);
  if (
    typeof value !== "string" ||
    !(allowed as readonly string[]).includes(value)
  )
    fail(`${where}.${path} must be one of ${allowed.join(", ")}.`);
  return value as T;
}

function requirePresent(row: JsonObject, path: string, where: string): void {
  if (at(row, path) === undefined) fail(`${where}.${path} is missing.`);
}

function requirePattern(value: unknown, where: string): void {
  if (typeof value !== "string" || !value) fail(`${where} must be a pattern.`);
  try {
    new RegExp(value);
  } catch {
    fail(`${where} is not a regular expression: ${value}`);
  }
}

function requirePerModel(row: JsonObject, path: string, where: string): void {
  const rules = at(row, path);
  if (!Array.isArray(rules)) fail(`${where}.${path} must be a list.`);
  rules.forEach((rule, index) => {
    if (!isObject(rule)) fail(`${where}.${path}[${index}] must be an object.`);
    requirePattern(rule.model, `${where}.${path}[${index}].model`);
  });
}

function isNames(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every((one) => typeof one === "string" && one.trim() !== "")
  );
}

/**
 * A route's cache facts beyond the ones every row names: each minimum a number of tokens, or null
 * where it says it isn't verified; the most a mark can cache; the body field and the fields never
 * sent; what must stay fixed per conversation.
 */
function requireCacheFacts(row: JsonObject, where: string): void {
  const cache = row.cache;
  if (!isObject(cache)) fail(`${where}.cache must be an object.`);
  for (const [index, rule] of (
    cache.min_cacheable_tokens as JsonObject[]
  ).entries()) {
    const at = `${where}.cache.min_cacheable_tokens[${index}]`;
    const tokens = rule.tokens;
    if (tokens === null) {
      if (rule.verified !== false)
        fail(
          `${at}.tokens is null, so it must say verified false: the provider publishes none.`,
        );
    } else if (
      typeof tokens !== "number" ||
      !Number.isInteger(tokens) ||
      tokens < 0
    )
      fail(`${at}.tokens must be a whole number of tokens, or null.`);
  }
  if (cache.max_cacheable_tokens !== undefined) {
    requirePerModel(row, "cache.max_cacheable_tokens", where);
    for (const [index, rule] of (
      cache.max_cacheable_tokens as JsonObject[]
    ).entries())
      requirePositive(
        rule.tokens,
        `${where}.cache.max_cacheable_tokens[${index}].tokens`,
      );
  }
  const body = cache.session_body_field;
  if (body !== undefined && body !== null) {
    if (typeof body !== "string" || !body.trim())
      fail(`${where}.cache.session_body_field must name a field, or be null.`);
    if (!cache.key_field)
      fail(
        `${where}.cache.session_body_field carries the key's value: the row must name a key_field.`,
      );
    if (body === cache.key_field)
      fail(`${where}.cache.session_body_field must not be the key_field.`);
  }
  for (const list of ["never_send", "fixed_per_conversation"] as const)
    if (cache[list] !== undefined && !isNames(cache[list]))
      fail(`${where}.cache.${list} must list names.`);
  if (
    isNames(cache.never_send) &&
    typeof cache.key_field === "string" &&
    (cache.never_send as string[]).includes(cache.key_field)
  )
    fail(`${where}.cache.never_send must not name the key_field it sends.`);
}

const CHARGE_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A route's dated cache charges: per model, from a date, a write multiplier above zero. */
function requireCacheCharges(row: JsonObject, where: string): void {
  requirePerModel(row, "cache_charges", where);
  for (const [index, charge] of (row.cache_charges as JsonObject[]).entries()) {
    const at = `${where}.cache_charges[${index}]`;
    if (typeof charge.from !== "string" || !CHARGE_DATE.test(charge.from))
      fail(`${at}.from must be a date, YYYY-MM-DD.`);
    requirePositive(charge.write_multiplier, `${at}.write_multiplier`);
    if (charge.min_lifetime_seconds !== undefined)
      requirePositive(
        charge.min_lifetime_seconds,
        `${at}.min_lifetime_seconds`,
      );
  }
}

/**
 * A route's stall rule: windows in whole seconds, the first well under the idle one (a first event
 * that may take as long as the silence it guards against guards nothing), a bounded number of tries.
 */
function requireStall(value: Json, where: string): void {
  const at = `${where}.stall`;
  if (!isObject(value)) fail(`${at} must be an object, or null.`);
  for (const key of ["first_event_seconds", "idle_seconds"] as const) {
    const seconds = value[key];
    if (
      typeof seconds !== "number" ||
      !Number.isInteger(seconds) ||
      seconds < 1
    )
      fail(`${at}.${key} must be a whole number of seconds, at least 1.`);
  }
  if ((value.first_event_seconds as number) >= (value.idle_seconds as number))
    fail(`${at}.first_event_seconds must be shorter than idle_seconds.`);
  if (value.first_event !== undefined) {
    if (!Array.isArray(value.first_event))
      fail(`${at}.first_event must be a list.`);
    value.first_event.forEach((rule, index) => {
      const where = `${at}.first_event[${index}]`;
      if (!isObject(rule)) fail(`${where} must be an object.`);
      requirePattern(rule.model, `${where}.model`);
      if (
        rule.apis !== undefined &&
        (!Array.isArray(rule.apis) ||
          rule.apis.length === 0 ||
          !rule.apis.every((api) =>
            (STALL_APIS as readonly unknown[]).includes(api),
          ))
      )
        fail(`${where}.apis must list APIs from ${STALL_APIS.join(", ")}.`);
      if (rule.efforts !== undefined && !isNames(rule.efforts))
        fail(`${where}.efforts must list efforts.`);
      const seconds = rule.seconds;
      if (
        typeof seconds !== "number" ||
        !Number.isInteger(seconds) ||
        seconds < 1 ||
        seconds >= (value.idle_seconds as number)
      )
        fail(
          `${where}.seconds must be a whole number of seconds, at least 1 and shorter than idle_seconds.`,
        );
      if (
        rule.retries !== undefined &&
        (typeof rule.retries !== "number" ||
          !Number.isInteger(rule.retries) ||
          rule.retries < 0 ||
          rule.retries > 10)
      )
        fail(`${where}.retries must be a whole number from 0 to 10.`);
    });
  }
  const retryWindow = value.retry_first_event_seconds;
  if (
    retryWindow !== undefined &&
    (typeof retryWindow !== "number" ||
      !Number.isInteger(retryWindow) ||
      retryWindow < (value.first_event_seconds as number) ||
      retryWindow >= (value.idle_seconds as number))
  )
    fail(
      `${at}.retry_first_event_seconds must be a whole number of seconds, no shorter than first_event_seconds and shorter than idle_seconds.`,
    );
  const retryWait = value.retry_wait_seconds;
  if (
    retryWait !== undefined &&
    (typeof retryWait !== "number" || !(retryWait >= 0) || retryWait > 60)
  )
    fail(`${at}.retry_wait_seconds must be a number of seconds from 0 to 60.`);
  const per32kb = value.first_event_seconds_per_32kb;
  if (typeof per32kb !== "number" || !(per32kb >= 0))
    fail(
      `${at}.first_event_seconds_per_32kb must be a number of seconds, 0 or more.`,
    );
  const retries = value.retries;
  if (
    typeof retries !== "number" ||
    !Number.isInteger(retries) ||
    retries < 0 ||
    retries > 10
  )
    fail(`${at}.retries must be a whole number from 0 to 10.`);
  for (const key of ["fresh_connection", "verified"] as const)
    if (typeof value[key] !== "boolean")
      fail(`${at}.${key} must be true or false.`);
  if (!isNames(value.sources)) fail(`${at}.sources must list its sources.`);
}

/** A route's stall rule, or undefined where the row takes none or it is not verified. */
export function stallPolicyOf(route: RoutePolicy): StallPolicy | undefined {
  return route.stall?.verified ? route.stall : undefined;
}

/** A route's refusal shapes, each one a shape `refusalIn` can read. */
function requireRefusals(value: Json, where: string): void {
  if (!isObject(value)) fail(`${where}.refusals must be an object.`);
  for (const list of ["answers", "errors"] as const) {
    const shapes = value[list];
    if (!Array.isArray(shapes))
      fail(`${where}.refusals.${list} must be a list.`);
    for (const [index, shape] of shapes.entries()) {
      const at = `${where}.refusals.${list}[${index}]`;
      if (!isObject(shape)) fail(`${at} must be an object.`);
      if (list === "answers") {
        if (typeof shape.path !== "string" || !shape.path)
          fail(`${at}.path must name where the provider says it.`);
        if (
          !Array.isArray(shape.values) ||
          !shape.values.every((one) => typeof one === "string")
        )
          fail(`${at}.values must list what it says there.`);
      } else {
        if (shape.code === undefined && shape.message === undefined)
          fail(`${at} must name a code or a message.`);
        if (shape.message !== undefined)
          requirePattern(shape.message, `${at}.message`);
        if (
          shape.status !== undefined &&
          (!Array.isArray(shape.status) ||
            !shape.status.every((one) => typeof one === "number"))
        )
          fail(`${at}.status must be a list of statuses.`);
        if (
          shape.retry !== undefined &&
          (!Array.isArray(shape.retry) ||
            !shape.retry.every((one) =>
              REFUSAL_RETRIES.includes(one as RefusalRetry),
            ))
        )
          fail(`${at}.retry must list ${REFUSAL_RETRIES.join(" or ")}.`);
      }
      if (shape.category === undefined && shape.category_path === undefined)
        fail(`${at} must say its category, or where the provider says it.`);
    }
  }
  if (!Array.isArray(value.sources))
    fail(`${where}.refusals.sources must be a list.`);
}

/** A dotted path into a usage object: `prompt_tokens_details.cached_tokens`. */
const USAGE_PATH = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;

function requireUsagePath(value: unknown, where: string): void {
  if (typeof value !== "string" || !USAGE_PATH.test(value))
    fail(`${where} must be a dotted path into the usage object.`);
}

function requireUsagePaths(value: unknown, where: string): void {
  if (!Array.isArray(value)) fail(`${where} must be a list of paths.`);
  for (const [index, path] of value.entries())
    requireUsagePath(path, `${where}[${index}]`);
}

function requireSources(value: unknown, where: string): void {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((one) => typeof one === "string" && one)
  )
    fail(`${where} must say where each fact was read.`);
}

/** The rule for a missing cache count and whether the cache is measured, where either is given. */
function requireUsageRule(value: JsonObject, where: string): void {
  if (value.absent_cache_read !== undefined)
    requireOneOf(value, "absent_cache_read", where, ABSENT_CACHE_READS);
  if (
    value.reports_cache !== undefined &&
    typeof value.reports_cache !== "boolean"
  )
    fail(`${where}.reports_cache must be true or false.`);
}

/** A route's `usage` section, its `extends` merged in. */
function requireUsage(value: Json | undefined, where: string): void {
  const at = `${where}.usage`;
  if (!isObject(value))
    fail(`${at} must say where the provider counts the tokens a call used.`);
  requireOneOf(value, "shape", at, USAGE_SHAPES);
  requireUsagePath(value.input, `${at}.input`);
  if (typeof value.input_includes_cached !== "boolean")
    fail(`${at}.input_includes_cached must be true or false.`);
  requireUsagePaths(value.cache_read, `${at}.cache_read`);
  requireUsagePaths(value.cache_write, `${at}.cache_write`);
  requireOneOf(value, "absent_cache_read", at, ABSENT_CACHE_READS);
  if (typeof value.reports_cache !== "boolean")
    fail(`${at}.reports_cache must be true or false.`);
  requireSources(value.sources, `${at}.sources`);
}

/** `usage_shapes`: where each answer shape keeps its counts, every shape described. */
function readUsageShapes(
  raw: Json | undefined,
): Readonly<Record<ReadShape, UsageShapePaths>> {
  if (!isObject(raw)) fail("usage_shapes must be an object.");
  for (const name of Object.keys(raw))
    if (
      !name.startsWith("_") &&
      !(READ_SHAPES as readonly string[]).includes(name)
    )
      fail(`usage_shapes has a ${name} shape this module has never heard of.`);
  const shapes = {} as Record<ReadShape, UsageShapePaths>;
  for (const name of READ_SHAPES) {
    const where = `usage_shapes.${name}`;
    const shape = raw[name];
    if (!isObject(shape)) fail(`${where} is missing.`);
    requireUsagePath(shape.input, `${where}.input`);
    if (typeof shape.input_includes_cached !== "boolean")
      fail(`${where}.input_includes_cached must be true or false.`);
    requireUsagePaths(shape.cache_read, `${where}.cache_read`);
    requireUsagePaths(shape.cache_write, `${where}.cache_write`);
    requireUsagePaths(shape.output_parts, `${where}.output_parts`);
    if (!Array.isArray(shape.output_parts) || shape.output_parts.length === 0)
      fail(`${where}.output_parts must name where the output is counted.`);
    if (shape.reasoning !== null)
      requireUsagePath(shape.reasoning, `${where}.reasoning`);
    requireSources(shape.sources, `${where}.sources`);
    shapes[name] = shape as unknown as UsageShapePaths;
  }
  return shapes;
}

/** Every row as the callers read it: its `extends` chain merged in, then checked. */
function readPolicy(): {
  routes: Record<RouteId, RoutePolicy>;
  families: ReadonlyArray<readonly [string, RegExp]>;
  room: ContextRoom;
  windows: readonly ModelWindow[];
  roomRules: Map<string, NamedRoomRule>;
  familyRoomRules: ReadonlyMap<string, string>;
  usageShapes: Readonly<Record<ReadShape, UsageShapePaths>>;
} {
  const file = policyJson as unknown as JsonObject;
  const rawRoutes = file.routes;
  if (!isObject(rawRoutes)) fail("routes must be an object.");
  for (const id of Object.keys(rawRoutes))
    if (!(ROUTE_IDS as readonly string[]).includes(id))
      fail(`routes has a ${id} row this module has never heard of.`);

  const resolve = (id: string, seen: readonly string[]): JsonObject => {
    const row = rawRoutes[id];
    if (!isObject(row)) fail(`routes is missing its ${id} row.`);
    const parent = row.extends;
    if (parent === undefined) return row;
    if (typeof parent !== "string" || !Object.hasOwn(rawRoutes, parent))
      fail(`routes.${id}.extends names no route: ${JSON.stringify(parent)}.`);
    if (seen.includes(parent))
      fail(
        `routes.${id}.extends goes round: ${[...seen, parent].join(" -> ")}.`,
      );
    const { extends: _parent, ...own } = row;
    return merged(resolve(parent, [...seen, parent]), own);
  };

  const routes = {} as Record<RouteId, RoutePolicy>;
  for (const id of ROUTE_IDS) {
    const row = resolve(id, [id]);
    const where = `routes.${id}`;
    for (const path of [
      "label",
      "provider",
      "hosts",
      "cache.key_field",
      "cache.key_refusable",
      "cache.session_headers",
      "cache.marks",
      "cache.instructions_placement",
      "cache.lifetime_seconds",
      "reasoning.field",
      "tools.defer_field",
      "context.native_clearing",
      "context.native_compaction",
      "continuation",
      "speed_tier",
      "price_cliffs",
      "step_budget.default_max_output_tokens",
      "sources",
    ])
      requirePresent(row, path, where);
    requireOneOf(row, "wire", where, WIRES);
    requireOneOf(row, "cache.mode", where, CACHE_MODES);
    requireOneOf(row, "reasoning.carry", where, REASONING_CARRIES);
    requireOneOf(row, "tools.on_demand", where, ON_DEMAND_TOOLS);
    requireOneOf(row, "tools.off_step", where, OFF_STEPS);
    if (row.cache && isObject(row.cache)) {
      if (row.cache.mode === "explicit_marks" && !isObject(row.cache.marks))
        fail(
          `${where}.cache.marks must say where the marks go: the mode is explicit_marks.`,
        );
    }
    const betas = row.betas_accepted;
    if (
      betas !== undefined &&
      (!isObject(betas) ||
        !Object.values(betas).every(
          (taken) => typeof taken === "string" && taken,
        ))
    )
      fail(
        `${where}.betas_accepted must map each beta to the beta the route takes.`,
      );
    requirePerModel(row, "cache.min_cacheable_tokens", where);
    requireCacheFacts(row, where);
    requirePerModel(row, "price_cliffs", where);
    if (row.cache_charges !== undefined) requireCacheCharges(row, where);
    if (
      row.shared_address !== undefined &&
      typeof row.shared_address !== "boolean"
    )
      fail(`${where}.shared_address must be true or false.`);
    if (row.model_families !== undefined) {
      requirePerModel(row, "model_families", where);
      (row.model_families as Json[]).forEach((family, index) => {
        const usage = (family as JsonObject).usage;
        if (usage === undefined) return;
        const at = `${where}.model_families[${index}].usage`;
        if (!isObject(usage)) fail(`${at} must be an object.`);
        for (const key of Object.keys(usage))
          if (key !== "absent_cache_read" && key !== "reports_cache")
            fail(
              `${at}.${key} is not something a family may read apart: absent_cache_read or reports_cache.`,
            );
        requireUsageRule(usage, at);
      });
    }
    requireUsage(row.usage, where);
    const hosts = row.hosts;
    if (!Array.isArray(hosts)) fail(`${where}.hosts must be a list.`);
    for (const [index, host] of hosts.entries())
      requirePattern(host, `${where}.hosts[${index}]`);
    if (row.refusals !== undefined) requireRefusals(row.refusals, where);
    if (row.stall !== undefined && row.stall !== null)
      requireStall(row.stall, where);
    const thoughts = (row.reasoning as JsonObject | undefined)?.stream_thoughts;
    if (thoughts !== undefined && typeof thoughts !== "boolean")
      fail(`${where}.reasoning.stream_thoughts must be true or false.`);
    routes[id] = { ...(row as unknown as RoutePolicy), id };
  }

  const rawFamilies = file.families;
  if (!isObject(rawFamilies)) fail("families must be an object.");
  const families: Array<readonly [string, RegExp]> = [];
  for (const [family, pattern] of Object.entries(rawFamilies)) {
    if (family.startsWith("_")) continue;
    requirePattern(pattern, `families.${family}`);
    families.push([family, new RegExp(pattern as string)]);
  }
  for (const id of ROUTE_IDS) {
    const family = routes[id].family;
    if (family !== undefined && !families.some(([name]) => name === family))
      fail(`routes.${id}.family names no family: ${family}.`);
  }

  const room = file.context_room;
  if (!isObject(room)) fail("context_room must be an object.");
  for (const key of [
    "keep_recent_results",
    "keep_recent_tokens",
    "preview_chars",
    "clear_at_least_tokens",
    "chars_per_token_fallback",
    "chars_per_token_worst",
    "chars_per_token_most",
    "chars_per_token_summary_piece",
  ] as const) {
    const value = room[key];
    if (typeof value !== "number" || !(value > 0))
      fail(`context_room.${key} must be a number above zero.`);
  }
  const lowShare = room.low_share;
  if (typeof lowShare !== "number" || !(lowShare > 0 && lowShare < 1))
    fail("context_room.low_share must be a share between 0 and 1.");
  if (typeof room.hold_boundary !== "boolean")
    fail("context_room.hold_boundary must be true or false.");

  const roomRules = readRoomRules(file.room_rules);
  for (const id of ROUTE_IDS) {
    const name = routes[id].context.room_rule;
    /*
     * EVERY ROUTE NAMES ITS RULE. FOUND IN THE HARNESS ROUND, 14 Dec 2026: the Claude and OpenAI rows
     * had moved to the leaders' rules, and every row that named none (Gemini, Grok, Bedrock's other
     * models, every OpenAI-compatible address) still fell back to clearing old results mid-run. A new
     * row is refused until it says how it keeps a long run's history.
     */
    if (name === undefined)
      fail(
        `routes.${id}.context.room_rule must name a rule in room_rules (Claude Code's, "claude_code", unless the route serves GPT models: "codex").`,
      );
    if (!roomRules.has(name))
      fail(
        `routes.${id}.context.room_rule names no rule in room_rules: ${name}.`,
      );
  }
  const familyRoomRules = readFamilyRoomRules(
    file.family_room_rules,
    families,
    roomRules,
  );

  const rawWindows = file.windows;
  if (!isObject(rawWindows) || !Array.isArray(rawWindows.models))
    fail("windows.models must be a list.");
  const windows: ModelWindow[] = rawWindows.models.map((entry, index) => {
    const where = `windows.models[${index}]`;
    if (!isObject(entry)) fail(`${where} must be an object.`);
    requirePattern(entry.model, `${where}.model`);
    const tokens = entry.tokens;
    if (
      typeof tokens !== "number" ||
      !Number.isInteger(tokens) ||
      tokens < WINDOW_TOKENS_RANGE[0] ||
      tokens > WINDOW_TOKENS_RANGE[1]
    )
      fail(
        `${where}.tokens must be a whole number of tokens from ${WINDOW_TOKENS_RANGE[0]} to ${WINDOW_TOKENS_RANGE[1]}.`,
      );
    for (const key of ["family", "source"] as const)
      if (typeof entry[key] !== "string" || !entry[key])
        fail(`${where}.${key} must be said.`);
    if (entry.verified !== undefined && typeof entry.verified !== "boolean")
      fail(`${where}.verified must be true or false.`);
    return entry as unknown as ModelWindow;
  });

  return {
    routes,
    families,
    room: room as unknown as ContextRoom,
    windows,
    roomRules,
    familyRoomRules,
    usageShapes: readUsageShapes(file.usage_shapes),
  };
}

/** The rule each named family keeps on any host (`family_room_rules`), each a family and a rule. */
function readFamilyRoomRules(
  raw: Json | undefined,
  families: ReadonlyArray<readonly [string, RegExp]>,
  roomRules: ReadonlyMap<string, NamedRoomRule>,
): ReadonlyMap<string, string> {
  if (!isObject(raw)) fail("family_room_rules must be an object.");
  const byFamily = new Map<string, string>();
  for (const [family, name] of Object.entries(raw)) {
    if (family.startsWith("_")) continue;
    if (!families.some(([known]) => known === family))
      fail(`family_room_rules.${family} names no family in families.`);
    if (typeof name !== "string" || !roomRules.has(name))
      fail(`family_room_rules.${family} must name a rule in room_rules.`);
    byFamily.set(family, name);
  }
  return byFamily;
}

function requireShare(value: unknown, where: string): void {
  if (typeof value !== "number" || !(value > 0 && value <= 1))
    fail(`${where} must be a share above 0, at most 1.`);
}

function requirePositive(value: unknown, where: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || !(value > 0))
    fail(`${where} must be a number above zero.`);
}

/** Every rule a route may name (`room_rules`), each checked; `clear` must be one. */
function readRoomRules(raw: Json | undefined): Map<string, NamedRoomRule> {
  if (!isObject(raw)) fail("room_rules must be an object.");
  const rules = new Map<string, NamedRoomRule>();
  for (const [name, rule] of Object.entries(raw)) {
    if (name.startsWith("_")) continue;
    const where = `room_rules.${name}`;
    if (!isObject(rule)) fail(`${where} must be an object.`);
    const kind = requireOneOf(rule, "kind", where, ROOM_RULE_KINDS);
    if (!Array.isArray(rule.sources)) fail(`${where}.sources must be a list.`);
    if (kind === "compact") {
      requirePerModel(rule, "windows", where);
      for (const [index, entry] of (rule.windows as Json[]).entries())
        requirePositive(
          (entry as JsonObject).tokens,
          `${where}.windows[${index}].tokens`,
        );
      requirePositive(
        rule.fallback_window_tokens,
        `${where}.fallback_window_tokens`,
      );
      // Each point exactly one way: a share of the window, or the window less some tokens.
      for (const [share, below] of [
        ["compact_at_share", "compact_below_tokens"],
        ["hard_cap_share", "hard_cap_below_tokens"],
      ] as const) {
        if ((rule[share] === undefined) === (rule[below] === undefined))
          fail(`${where} must set exactly one of ${share} and ${below}.`);
        if (rule[share] !== undefined)
          requireShare(rule[share], `${where}.${share}`);
        else requirePositive(rule[below], `${where}.${below}`);
      }
      const compaction = requireOneOf(rule, "compaction", where, COMPACTIONS);
      if (
        compaction === "same_prefix_summary" ||
        rule.keep_recent_tokens !== undefined
      )
        requirePositive(rule.keep_recent_tokens, `${where}.keep_recent_tokens`);
      for (const floor of [
        "keep_recent_min_tokens",
        "keep_recent_min_text_messages",
      ] as const)
        if (rule[floor] !== undefined) {
          requirePositive(rule[floor], `${where}.${floor}`);
          if (rule.keep_recent_tokens === undefined)
            fail(`${where}.${floor} needs keep_recent_tokens.`);
        }
      if (
        typeof rule.keep_recent_min_tokens === "number" &&
        typeof rule.keep_recent_tokens === "number" &&
        rule.keep_recent_min_tokens > rule.keep_recent_tokens
      )
        fail(
          `${where}.keep_recent_min_tokens must not be more than keep_recent_tokens.`,
        );
      if (compaction === "openai_server" || rule.keep_user_tokens !== undefined)
        requirePositive(rule.keep_user_tokens, `${where}.keep_user_tokens`);
      if (rule.prepare_at_share !== undefined) {
        const share = rule.prepare_at_share;
        if (
          compaction !== "same_prefix_summary" ||
          typeof share !== "number" ||
          !(share > 0 && share < 1)
        )
          fail(
            `${where}.prepare_at_share must be a share between 0 and 1, on a same_prefix_summary rule.`,
          );
      }
      if (rule.context_edits !== undefined) {
        if (!Array.isArray(rule.context_edits))
          fail(`${where}.context_edits must be a list.`);
        for (const [index, edit] of rule.context_edits.entries())
          if (
            !isObject(edit) ||
            edit.type !== "clear_thinking_20251015" ||
            edit.keep !== "all"
          )
            fail(
              `${where}.context_edits[${index}] must be clear_thinking_20251015 with keep "all".`,
            );
      }
      requirePositive(rule.chars_per_token, `${where}.chars_per_token`);
      if (typeof rule.read_back !== "boolean")
        fail(`${where}.read_back must be true or false.`);
    }
    rules.set(name, { ...(rule as unknown as RoomRulePolicy), name });
  }
  if (rules.get(DEFAULT_ROOM_RULE)?.kind !== "clear")
    fail(`room_rules.${DEFAULT_ROOM_RULE} must be a rule of kind clear.`);
  return rules;
}

const {
  routes: ROUTES,
  families: FAMILIES,
  room: ROOM,
  windows: WINDOWS,
  roomRules: ROOM_RULES,
  familyRoomRules: FAMILY_ROOM_RULES,
  usageShapes: USAGE_SHAPE_PATHS,
} = readPolicy();

/** Where each answer shape keeps its counts (`usage_shapes`). */
export const MODEL_USAGE_SHAPES: Readonly<Record<ReadShape, UsageShapePaths>> =
  USAGE_SHAPE_PATHS;

/** Every rule a route may keep a long run's history by, by name. */
export const MODEL_ROOM_RULES: ReadonlyMap<string, NamedRoomRule> = ROOM_RULES;

/**
 * The rule a run keeps a long history by: its model's family's on any host where the table names
 * one (`family_room_rules`: Codex's for GPT, Claude Code's for Claude), else its route's own
 * (`context.room_rule`), else `clear` where there is no route. The one place a rule is picked: every
 * engine asks here, through `roomRuleFor` in shared/context-room.ts, and the model gateway too. Pass
 * the model wherever it is known: without it, a GPT model on a router keeps the router's rule.
 */
export function roomRuleOf(
  route: Pick<RoutePolicy, "context"> | undefined,
  model?: string,
): NamedRoomRule {
  const family = familyOf(model);
  const name =
    (family !== undefined ? FAMILY_ROOM_RULES.get(family) : undefined) ??
    route?.context.room_rule ??
    DEFAULT_ROOM_RULE;
  const rule = ROOM_RULES.get(name) ?? ROOM_RULES.get(DEFAULT_ROOM_RULE);
  if (!rule) fail(`room_rules.${DEFAULT_ROOM_RULE} is missing.`);
  return rule;
}

/**
 * CHARACTERS PER TOKEN, ONE RATE A ROOM: the rule's own (`chars_per_token`, as the table names it, or
 * `charsPerToken`, as shared/context-room.ts carries it), else the table's own rule's
 * (`context_room.chars_per_token_fallback`), where no route's rule is known. Every place that turns
 * characters into tokens or back reads its rate here, so a trigger and what is measured against it are
 * in the same unit. FOUND 15 Dec 2026: a refused request was counted at the table's 3.0 and cleared
 * by Codex's rule at 4, so the harder tries cleared nothing and the run ended too long.
 * shared/one-token-rate.ts holds every file to it.
 */
export function charsPerTokenOf(
  rule?: NamedRoomRule | { readonly charsPerToken?: number },
): number {
  if (rule && "charsPerToken" in rule && rule.charsPerToken !== undefined)
    return rule.charsPerToken;
  if (rule && "chars_per_token" in rule) return rule.chars_per_token;
  return ROOM.chars_per_token_fallback;
}

/**
 * Characters per token where a request is bounded against the model's window with no provider count
 * to correct it (a replayed thread, a conversation sent whole): the worst ratio measured
 * (`context_room.chars_per_token_worst`), so it is never refused as too long for being under-counted.
 */
export const WORST_CHARS_PER_TOKEN: number = ROOM.chars_per_token_worst;

/**
 * Not a rate anything is counted at: past this many characters a token, a provider's count is not of
 * the request it is read against, and the room keeps its own estimate
 * (`context_room.chars_per_token_most`).
 */
export const MOST_CHARS_PER_TOKEN: number = ROOM.chars_per_token_most;

/**
 * The most characters a token the summarizer cuts its pieces at, each piece a request of its own and
 * never measured against a room's trigger (`context_room.chars_per_token_summary_piece`).
 */
export const SUMMARY_PIECE_CHARS_PER_TOKEN: number =
  ROOM.chars_per_token_summary_piece;

/**
 * THE WIRE EACH WAY OF COMPACTING IS ASKED ON IN ITS OWN SHAPE: a summary asked on the same prefix
 * on a Messages API request, OpenAI's own compaction item on a Responses API request. Every wire the
 * model gateway compacts on, and how, is {@link GATEWAY_COMPACTION_ON}.
 */
export const GATEWAY_COMPACTS_ON: Readonly<Record<Compaction, string>> = {
  same_prefix_summary: "anthropic.messages",
  openai_server: "openai.responses",
};

/**
 * EVERY WIRE A CALLER SPEAKS TO OPENBOT'S MODEL GATEWAY ON WHICH IT COMPACTS A `compact` RULE, AND
 * HOW, by the rule's own `compaction`.
 *
 * On OpenAI's Chat Completions (which carries Gemini, Grok, Groq, Mistral, DeepSeek, Bedrock's other
 * models, every OpenAI-compatible address, and any stock AG-UI Bot whose framework speaks it), every
 * `compact` rule compacts with a summary asked on the same prefix, Claude Code's way: the request
 * itself, the summarization instruction its last user message, then the summary and the newest
 * messages word for word. OpenAI's own compaction item exists only on the Responses API, so a GPT
 * model spoken to on Chat Completions is summarized the same way, as Codex itself compacts on a
 * provider that has no remote compaction (the summarization prompt appended to the same history and
 * sent to the same model, codex-rs/core/src/compact.rs). FOUND IN THE HARNESS ROUND, 17 Dec 2026:
 * the gateway compacted only on the Messages and Responses APIs, so a Bot on Chat Completions had no
 * compaction near the window and none on a provider's "too long" refusal.
 *
 * On the Responses API a rule that summarizes compacts with the same summary, in the Responses API's
 * shape: Grok on xAI's Responses API (the `xai-api` row, Claude Code's rule) and any caller speaking
 * it for a model whose rule summarizes. xAI offers a compaction endpoint of its own
 * (`/v1/responses/compact`, docs.grok.com, read 17 Dec 2026), but Codex turns remote compaction on
 * only for OpenAI and Azure and summarizes on every other provider, xAI included
 * (codex-rs/model-provider/src/capabilities.rs, read 17 Dec 2026), and Claude Code and opencode always
 * summarize. FOUND IN THE HARNESS ROUND, 17 Dec 2026: Grok on xAI's Responses API was the last route
 * the gateway didn't compact, so its run kept the room's hard cap.
 *
 * A wire not named here (Gemini's or Bedrock's own) is sent as it came: an engine behind the gateway
 * keeps its room's hard cap there, the last resort that keeps every request under the model's window.
 */
export const GATEWAY_COMPACTION_ON: Readonly<
  Record<Compaction, Readonly<Partial<Record<Wire, Compaction>>>>
> = {
  same_prefix_summary: {
    "anthropic.messages": "same_prefix_summary",
    "openai.chat": "same_prefix_summary",
    "openai.responses": "same_prefix_summary",
  },
  openai_server: {
    "openai.responses": "openai_server",
    "openai.chat": "same_prefix_summary",
  },
};

/**
 * How the model gateway compacts this route's rule for a caller speaking `wire` to it
 * ({@link GATEWAY_COMPACTION_ON}), or undefined where it doesn't.
 */
export function gatewayCompactionOn(
  route: Pick<RoutePolicy, "context"> | undefined,
  wire: string,
  model?: string,
): Compaction | undefined {
  const rule = roomRuleOf(route, model);
  if (rule.kind !== "compact") return undefined;
  const on: Readonly<Record<string, Compaction>> =
    GATEWAY_COMPACTION_ON[rule.compaction];
  return Object.hasOwn(on, wire) ? on[wire] : undefined;
}

/** Whether the model gateway compacts this route's rule for a caller speaking `wire` to it. */
export function gatewayCompactsOn(
  route: Pick<RoutePolicy, "context"> | undefined,
  wire: string,
  model?: string,
): boolean {
  return gatewayCompactionOn(route, wire, model) !== undefined;
}

/**
 * The window a `compact` rule counts in for this model: the model's own window (its listing's, else
 * the rule's fallback), held to the rule's `windows` where one names the model (Claude Code's
 * 400,000 `auto` window on the native-1M Claudes).
 */
export function compactWindow(
  rule: CompactRulePolicy,
  model: string | undefined,
  window: number | undefined,
): number {
  const own = window ?? rule.fallback_window_tokens;
  const held = firstFor(rule.windows, model)?.tokens;
  return held === undefined ? own : Math.min(own, held);
}

/**
 * A `compact` rule's points for this model: the window it counts in ({@link compactWindow}), the
 * compaction point in it, and the hard cap on the model's own window (its listing's, else the rule's
 * fallback), each a share or the window less some tokens, as the rule says.
 */
export function compactPoints(
  rule: CompactRulePolicy,
  model: string | undefined,
  window: number | undefined,
): { window: number; compactAt: number; hardCap: number } {
  const held = compactWindow(rule, model, window);
  const own = window ?? rule.fallback_window_tokens;
  /*
   * ON A SMALL WINDOW, NEVER PAST HALF OF IT, as `clearTriggerFor` holds a small window. FOUND IN THE
   * HARNESS ROUND, 14 Dec 2026, once Claude Code's rule went on every route: a Bedrock model with a
   * 32,768 window less Claude Code's 33,000 put the compaction point below zero, so every request
   * would have been made room for. Claude Code's buffer is sized for windows of 200,000 and more
   * (code.claude.com/docs/en/model-config); on a smaller one the point stays at half the window, and
   * the hard cap halfway from there to the window, which is the window less 16,500 on any window
   * Claude Code itself runs.
   */
  const compactAt =
    rule.compact_at_share !== undefined
      ? Math.floor(held * rule.compact_at_share)
      : Math.max(held - (rule.compact_below_tokens ?? 0), Math.floor(held / 2));
  const hardCap =
    rule.hard_cap_share !== undefined
      ? Math.floor(own * rule.hard_cap_share)
      : Math.max(
          own - (rule.hard_cap_below_tokens ?? 0),
          compactAt + Math.floor((own - compactAt) / 2),
        );
  return { window: held, compactAt, hardCap: Math.max(hardCap, compactAt) };
}

/** Every model window in the table, in the order it is matched. */
export const MODEL_WINDOWS: readonly ModelWindow[] = WINDOWS;

/** Every route, its `extends` merged in. */
export const MODEL_CALL_ROUTES: Readonly<Record<RouteId, RoutePolicy>> = ROUTES;

/** What every engine keeps of a long run, whatever the provider. */
export const CONTEXT_ROOM: ContextRoom = ROOM;

/** One route's policy. */
export function routePolicy(id: RouteId): RoutePolicy {
  return ROUTES[id];
}

/** The family of the model behind an address (`claude`, `gemini`, `grok`, `gpt`), if any. */
export function familyOf(model: string | undefined): string | undefined {
  const id = model?.trim().toLowerCase();
  if (!id) return undefined;
  return FAMILIES.find(([, pattern]) => pattern.test(id))?.[0];
}

/** The provider whose own API serves a family's models, for a call whose address names none. */
const FAMILY_PROVIDERS: Readonly<Record<string, string>> = {
  claude: "anthropic",
  gemini: "google",
  grok: "xai",
  gpt: "openai",
};

/** A gateway's or SDK's `provider:` prefix on a model id (`anthropic:claude-opus-5-5`). */
const PROVIDER_PREFIX =
  /^(openai|anthropic|google|vertex|xai|bedrock|azure|openrouter):/;

/**
 * WHO MADE A MODEL: `anthropic`, `openai`, `google`, `xai`, by the model's family wherever it is
 * served (Claude on Amazon Bedrock is Anthropic's, GPT behind OpenRouter is OpenAI's). Not the wire:
 * xAI and OpenAI both speak the Responses API and never read each other's reasoning. A model of no
 * known family is its own maker, `model:<id>`, its router path, `provider:` prefix and dotted
 * spelling aside. Undefined where no model is named.
 */
export function makerOf(model: string | undefined): string | undefined {
  const id = model?.trim().toLowerCase();
  if (!id) return undefined;
  const family = familyOf(id);
  if (family) return FAMILY_PROVIDERS[family] ?? family;
  const bare = (id.split("/").pop() ?? id)
    .replace(PROVIDER_PREFIX, "")
    .replace(/(\d)\.(\d)/g, "$1-$2");
  return `model:${bare}`;
}

/**
 * THE ONE RULE FOR REASONING ACROSS A MODEL SWITCH, for every engine, the built-in Bot and the
 * model gateway: whether reasoning `writer` wrote (Claude's signed or redacted thinking, OpenAI's or
 * xAI's encrypted reasoning, Gemini's thought signatures) may be sent to a run on `reader`.
 * - Another maker: never. Claude's thinking means nothing to GPT, nor GPT's items to Claude, and
 *   AG-UI says a value "MUST NOT" go to anything but the producer that issued it
 *   (docs.ag-ui.com/spec/draft/events/reasoning).
 * - The same maker, any of its models: yes. Each provider drops what the new model can't read, with
 *   no error, and reads it again on a switch back, so the thread keeps it: Anthropic ("Switch models
 *   and back", platform.claude.com/docs/en/build-with-claude/preserved-thinking), OpenAI ("the API
 *   omits incompatible reasoning", developers.openai.com/api/docs/guides/reasoning), Google
 *   ("omits incompatible thoughts", docs.cloud.google.com/vertex-ai/generative-ai/docs/thought-signatures).
 *   All read 12 Dec 2026.
 * A side whose model is unknown is never the same maker.
 */
export function sameMaker(
  writer: string | undefined,
  reader: string | undefined,
): boolean {
  const made = makerOf(writer);
  return made !== undefined && made === makerOf(reader);
}

function hostOf(baseUrl: string | undefined): string | undefined {
  if (!baseUrl?.trim()) return undefined;
  try {
    return new URL(baseUrl.trim()).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

export type RouteQuestion = {
  /** A person's own sign-in the call is served through (`chatgpt`, `claude`, `xai`). */
  readonly signIn?: string | undefined;
  /** The address the call goes to; unset for a provider's own default address. */
  readonly baseUrl?: string | undefined;
  /** The provider a connection was saved as, read only where no address is set. */
  readonly provider?: string | undefined;
  /** The model's id, as the call names it. */
  readonly model?: string | undefined;
};

/**
 * The route a call takes:
 * 1. A sign-in names its route (a ChatGPT plan, a Claude plan, an xAI sign-in).
 * 2. An address a row names: that row, and where rows share the address (Bedrock), the one for the
 *    model's family, else the one for no family.
 * 3. No address: the provider's own row (OpenAI's API for `openai`, and so on).
 * 4. Any other address: the row for the model's family behind it (Claude or Gemini behind a router
 *    gets the marks its family needs), else the OpenAI way.
 * An address a row names that serves other makers' models too (`shared_address`: Microsoft Foundry,
 * OpenRouter), with no row at that address for the model's family, is read as step 4 for a family
 * that has a row of its own there: Claude on Foundry keeps Claude's marks.
 */
export function routeFor(question: RouteQuestion): RoutePolicy {
  const signIn = question.signIn?.trim().toLowerCase();
  if (signIn) {
    const bySignIn = ROUTE_IDS.find((id) => ROUTES[id].sign_in === signIn);
    if (bySignIn) return ROUTES[bySignIn];
  }
  const family = familyOf(question.model);
  const compat = ROUTE_IDS.find(
    (id) =>
      family !== undefined &&
      ROUTES[id].family === family &&
      ROUTES[id].hosts.length === 0 &&
      ROUTES[id].sign_in === undefined,
  );
  const host = hostOf(question.baseUrl);
  if (host) {
    const atHost = ROUTE_IDS.filter((id) =>
      ROUTES[id].hosts.some((pattern) => new RegExp(pattern).test(host)),
    );
    const forFamily = atHost.find((id) => ROUTES[id].family === family);
    const forAny = atHost.find((id) => ROUTES[id].family === undefined);
    // An address that serves every maker's models (Foundry, a router), with no row of its own for
    // this family: the family's own row behind an OpenAI-compatible address.
    if (
      family &&
      !forFamily &&
      compat &&
      forAny &&
      ROUTES[forAny].shared_address
    )
      return ROUTES[compat];
    const chosen = (family && forFamily) || forAny || atHost[0];
    if (chosen) return ROUTES[chosen];
  } else if (!question.baseUrl?.trim()) {
    const provider = question.provider?.trim().toLowerCase() || "openai";
    const own = ROUTE_IDS.find(
      (id) => ROUTES[id].provider === provider && ROUTES[id].hosts.length > 0,
    );
    if (own) return ROUTES[own];
  }
  return ROUTES[compat ?? DEFAULT_ROUTE];
}

/**
 * OpenBot's own model gateway (`<server>/api/model-provider`: `/v1` for the OpenAI wire, `/anthropic`
 * for Anthropic's, the xAI and Gemini sign-ins' proxy at `/v1` too). Its address names no provider:
 * it sends each call on to the organization's connection.
 */
const MODEL_GATEWAY_PATH = /\/api\/model-provider(\/|$)/;

/** Whether an address is OpenBot's model gateway, by its path. */
export function onModelGateway(baseUrl: string | undefined): boolean {
  if (!baseUrl?.trim()) return false;
  try {
    return MODEL_GATEWAY_PATH.test(new URL(baseUrl.trim()).pathname);
  } catch {
    return false;
  }
}

/**
 * The question as the provider behind the call answers it. A call to OpenBot's model gateway is
 * sent on to the connection's own provider, so the gateway's address says nothing of the route: the
 * call is asked of the provider that serves the model's family (xAI for Grok, Anthropic for Claude,
 * Google for Gemini, OpenAI for GPT), else of the provider it was saved as, with no address. Any
 * other question is asked as it is. For what a route charges or keeps (its price cliffs), not for
 * how a call is sent: the gateway takes that decision itself.
 */
export function providerBehind(
  question: RouteQuestion,
  gateway: boolean = onModelGateway(question.baseUrl),
): RouteQuestion {
  if (!gateway) return question;
  const family = familyOf(question.model);
  return {
    ...(question.signIn ? { signIn: question.signIn } : {}),
    provider: (family && FAMILY_PROVIDERS[family]) || question.provider,
    ...(question.model ? { model: question.model } : {}),
  };
}

function firstFor<T extends { readonly model: string }>(
  rules: ReadonlyArray<T>,
  model: string | undefined,
): T | undefined {
  const id = model?.trim().toLowerCase() ?? "";
  return rules.find((rule) => new RegExp(rule.model).test(id));
}

/**
 * The fewest tokens a prefix must hold before this route caches it, for this model: 0 where the
 * provider publishes none (`tokens: null`, `verified: false`), so nothing is held back on a guess.
 */
export function minCacheableTokens(
  route: RoutePolicy,
  model: string | undefined,
): number {
  return firstFor(route.cache.min_cacheable_tokens, model)?.tokens ?? 0;
}

/**
 * The most tokens of prefix a mark can cache on this route, for this model (Nova: 20,000), or
 * undefined where the provider names no ceiling. A mark past it caches nothing and is not placed.
 */
export function maxCacheableTokens(
  route: RoutePolicy,
  model: string | undefined,
): number | undefined {
  const rules = route.cache.max_cacheable_tokens;
  return rules ? firstFor(rules, model)?.tokens : undefined;
}

/**
 * The input size past which this model on this route is billed at a higher rate for the whole
 * request, if it has one (Grok 4 at 200,000, Claude Haiku 5.5 at 100,000).
 */
export function priceCliff(
  route: RoutePolicy,
  model: string | undefined,
): PriceCliff | undefined {
  return firstFor(route.price_cliffs, model);
}

/**
 * The table's entry for this model: the first whose pattern matches its lowercased id, whether or
 * not its number was verified. Undefined where none does.
 */
export function windowEntry(
  model: string | undefined,
): ModelWindow | undefined {
  return model?.trim() ? firstFor(WINDOWS, model) : undefined;
}

/**
 * How many input tokens this model takes, as the table says (`windows`): a Bedrock profile, a
 * router's namespace and a Vertex path all find their model. Undefined where no entry matches, or
 * where the one that matches was not verified on the provider's own page. Read through
 * `contextWindowFor` (context-window.ts), which asks the provider's listing first.
 */
export function tableWindow(model: string | undefined): number | undefined {
  const entry = windowEntry(model);
  return entry && entry.verified !== false ? entry.tokens : undefined;
}

/** How this model's family is called on a route that serves many vendors, if the route says. */
export function modelFamily(
  route: RoutePolicy,
  model: string | undefined,
): ModelFamily | undefined {
  return route.model_families
    ? firstFor(route.model_families, model)
    : undefined;
}

/** Whether this route's cache marks apply to this model (some Bedrock models take none). */
export function marksApply(
  route: RoutePolicy,
  model: string | undefined,
): boolean {
  const marks = route.cache.marks;
  if (!marks) return false;
  if (!marks.only_models) return true;
  return new RegExp(marks.only_models).test(model?.trim().toLowerCase() ?? "");
}

/* ------------------------------------------------------------------------------------------------
 * THE TOKENS A CALL USED, READ BY THE ROUTE'S OWN RULES
 *
 * Every provider counts a call's tokens in its own fields, and three of them leave a cache-read count
 * out when it is zero: Gemini always (its JSON drops zeros), routers on a miss. Read as "not
 * reported", those misses vanished from the cache share: OpenBot Cloud's Gemini share read 89.6% on
 * the calls that reported against a true 59.6%. The leaders read a missing count as 0 where a usage
 * block came (the AI SDK's Google, Bedrock, Anthropic, OpenAI and xAI providers; OpenAI's Agents
 * SDK). Each route says it here (`absent_cache_read`), with the paths it counts in, so every reader
 * (the model gateway, AG-UI run reports, every engine) reads every provider the same way.
 * --------------------------------------------------------------------------------------------- */

/** A count only where it is one: a whole number, not negative. */
function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function countAt(usage: JsonObject, path: string): number | undefined {
  let value: unknown = usage;
  for (const part of path.split(".")) {
    if (!isObject(value) || !Object.hasOwn(value, part)) return undefined;
    value = value[part];
  }
  return countOf(value);
}

function firstCount(
  usage: JsonObject,
  paths: readonly string[],
): number | undefined {
  for (const path of paths) {
    const found = countAt(usage, path);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * A route's usage rules for one model: the route's `usage`, with the family's own over it where the
 * route serves many vendors' models (Bedrock) and the family reads apart.
 */
export function usagePolicy(
  route: Pick<RoutePolicy, "usage" | "model_families">,
  model?: string | undefined,
): UsagePolicy {
  const family = route.model_families
    ? firstFor(route.model_families, model)
    : undefined;
  return family?.usage ? { ...route.usage, ...family.usage } : route.usage;
}

export type UsageQuestion = {
  /**
   * The shape the usage object came in, where it is not the route's own: the route's other API
   * (Chat Completions on OpenAI's own address), the model gateway's own translation into Chat
   * Completions, or an AG-UI `TokenUsage` entry (`agui`). Read by `usage_shapes`, with the route's
   * own rule for a missing cache count.
   */
  readonly shape?: ReadShape;
  /** The model the call went to, where the route reads some families apart. */
  readonly model?: string | undefined;
};

/**
 * ONE CALL'S COUNTS, DISJOINT, from the usage object the provider sent on this route: the input
 * neither read from nor written to a cache, the cache's reads and writes, the output, and the part
 * of it that was reasoning. A cache read the provider left out is 0 only where the route says so
 * (`absent_cache_read: zero`) and the usage object carries its input count; anything else left out
 * is absent, never 0. No usage object, no counts.
 */
export function usageCounts(
  route: Pick<RoutePolicy, "usage" | "model_families">,
  usage: unknown,
  question: UsageQuestion = {},
): UsageCounts {
  if (!isObject(usage)) return {};
  const rule = usagePolicy(route, question.model);
  const shape = question.shape ?? rule.shape;
  const standard = USAGE_SHAPE_PATHS[shape];
  const paths = shape === rule.shape ? rule : standard;
  const total = countAt(usage, paths.input);
  const write = firstCount(usage, paths.cache_write);
  let read = firstCount(usage, paths.cache_read);
  if (
    read === undefined &&
    total !== undefined &&
    rule.absent_cache_read === "zero"
  )
    read = 0;
  let input = total;
  if (total !== undefined && paths.input_includes_cached) {
    // Where the parts are more than the whole, the producer already counted them apart.
    const rest = total - (read ?? 0) - (write ?? 0);
    input = rest >= 0 ? rest : total;
  }
  const parts = standard.output_parts
    .map((path) => countAt(usage, path))
    .filter((part): part is number => part !== undefined);
  const output = parts.length
    ? parts.reduce((sum, part) => sum + part, 0)
    : undefined;
  const reasoning = standard.reasoning
    ? countAt(usage, standard.reasoning)
    : undefined;
  const counts: UsageCounts = {};
  if (input !== undefined) counts.inputTokens = input;
  if (output !== undefined) counts.outputTokens = output;
  if (read !== undefined) counts.cacheReadInputTokens = read;
  if (write !== undefined) counts.cacheWriteInputTokens = write;
  if (reasoning !== undefined) counts.reasoningTokens = reasoning;
  return counts;
}

/* ------------------------------------------------------------------------------------------------
 * THE SAMPLING SETTINGS A MODEL TAKES
 *
 * Claude 4.7 and later refuse `temperature`, `top_p` and `top_k` with a 400, and a request sent
 * as API version 2026-10-21 or later refuses them on every Claude model. OpenAI's reasoning models
 * (the o-series, GPT-5 and later) refuse `temperature` and `top_p` unless the request sets
 * reasoning effort `none`, and a ChatGPT plan's Codex backend refuses them on every model. A framework that sends a
 * temperature on every call (Agno sends 0.7) and relies on its own list of models to leave it out
 * fails on the first model that list has not heard of. This is the one rule every caller reads,
 * written as a version rule so a model released tomorrow is covered today.
 * --------------------------------------------------------------------------------------------- */

export const SAMPLING_PARAMS = ["temperature", "top_p", "top_k"] as const;
export type SamplingParam = (typeof SAMPLING_PARAMS)[number];

/** What a model takes: all three, not `temperature` with `top_p`, or none at all. */
export type SamplingTaken = {
  readonly takes: "all" | "not_together" | "none";
  /** Why, in a few words a log line can carry. */
  readonly why: string;
};

type Version = readonly [number, number];

type FamilySampling = {
  readonly versionPatterns: readonly RegExp[];
  readonly noneFrom: Version;
  readonly noneModels: RegExp | undefined;
  readonly noneFromApiVersion: string | undefined;
  readonly noneWhenUnread: boolean;
  /** A reasoning effort the request sets itself that lets the model take its sampling. */
  readonly unlessEffort: string | undefined;
  /** Where in a request body its reasoning effort is said (`reasoning.effort` walks objects). */
  readonly effortFields: readonly string[];
  readonly notTogether:
    | {
        readonly from: Version;
        readonly params: readonly SamplingParam[];
        readonly drop: SamplingParam;
      }
    | undefined;
};

function requireVersion(value: unknown, where: string): Version {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !value.every((part) => Number.isInteger(part) && part >= 0)
  )
    fail(`${where} must be [major, minor].`);
  return [value[0] as number, value[1] as number];
}

function requireSamplingParam(value: unknown, where: string): SamplingParam {
  if (!(SAMPLING_PARAMS as readonly unknown[]).includes(value))
    fail(`${where} must be one of ${SAMPLING_PARAMS.join(", ")}.`);
  return value as SamplingParam;
}

const API_VERSION = /^\d{4}-\d{2}-\d{2}$/;

function readSampling(): ReadonlyMap<string, FamilySampling> {
  const sampling = (policyJson as unknown as JsonObject).sampling;
  if (!isObject(sampling)) fail("sampling must be an object.");
  const params = sampling.params;
  if (
    !Array.isArray(params) ||
    params.length !== SAMPLING_PARAMS.length ||
    !SAMPLING_PARAMS.every((param) => params.includes(param))
  )
    fail(`sampling.params must list ${SAMPLING_PARAMS.join(", ")}.`);
  const rawFamilies = sampling.families;
  if (!isObject(rawFamilies)) fail("sampling.families must be an object.");
  const known = new Set(FAMILIES.map(([name]) => name));
  const out = new Map<string, FamilySampling>();
  for (const [family, row] of Object.entries(rawFamilies)) {
    if (family.startsWith("_")) continue;
    const where = `sampling.families.${family}`;
    if (!known.has(family)) fail(`${where} names no family.`);
    if (!isObject(row)) fail(`${where} must be an object.`);
    const patterns = row.version_patterns;
    if (!Array.isArray(patterns) || patterns.length === 0)
      fail(`${where}.version_patterns must list at least one pattern.`);
    for (const [index, pattern] of patterns.entries())
      requirePattern(pattern, `${where}.version_patterns[${index}]`);
    const none = row.takes_none;
    if (!isObject(none)) fail(`${where}.takes_none must be an object.`);
    if (none.models !== undefined)
      requirePattern(none.models, `${where}.takes_none.models`);
    const fromApi = none.from_api_version;
    if (
      fromApi !== undefined &&
      (typeof fromApi !== "string" || !API_VERSION.test(fromApi))
    )
      fail(`${where}.takes_none.from_api_version must be a date, YYYY-MM-DD.`);
    if (typeof none.when_version_unread !== "boolean")
      fail(`${where}.takes_none.when_version_unread must be true or false.`);
    const unlessEffort = none.unless_effort;
    const effortFields = none.effort_fields ?? [];
    if (unlessEffort !== undefined && typeof unlessEffort !== "string")
      fail(`${where}.takes_none.unless_effort must be an effort's name.`);
    if (
      !Array.isArray(effortFields) ||
      !effortFields.every((field) => typeof field === "string" && field) ||
      (unlessEffort !== undefined && effortFields.length === 0)
    )
      fail(
        `${where}.takes_none.effort_fields must list where a request says its effort.`,
      );
    const together = row.not_together;
    let notTogether: FamilySampling["notTogether"];
    if (together !== undefined) {
      if (!isObject(together)) fail(`${where}.not_together must be an object.`);
      const pair = together.params;
      if (!Array.isArray(pair) || pair.length !== 2)
        fail(`${where}.not_together.params must name two settings.`);
      notTogether = {
        from: requireVersion(
          together.from_version,
          `${where}.not_together.from_version`,
        ),
        params: pair.map((param, index) =>
          requireSamplingParam(param, `${where}.not_together.params[${index}]`),
        ),
        drop: requireSamplingParam(together.drop, `${where}.not_together.drop`),
      };
      if (!notTogether.params.includes(notTogether.drop))
        fail(`${where}.not_together.drop must be one of its params.`);
    }
    if (!Array.isArray(row.sources) || row.sources.length === 0)
      fail(`${where}.sources must say where each fact was read.`);
    out.set(family, {
      versionPatterns: patterns.map((pattern) => new RegExp(pattern as string)),
      noneFrom: requireVersion(
        none.from_version,
        `${where}.takes_none.from_version`,
      ),
      noneModels:
        typeof none.models === "string" ? new RegExp(none.models) : undefined,
      noneFromApiVersion: typeof fromApi === "string" ? fromApi : undefined,
      noneWhenUnread: none.when_version_unread,
      unlessEffort: typeof unlessEffort === "string" ? unlessEffort : undefined,
      effortFields: effortFields as string[],
      notTogether,
    });
  }
  return out;
}

/** The routes that take no sampling whatever the model (a ChatGPT plan's Codex backend). */
function readSamplingRoutes(): ReadonlySet<string> {
  const routes = ((policyJson as unknown as JsonObject).sampling as JsonObject)
    .routes;
  if (routes === undefined) return new Set();
  if (!isObject(routes)) fail("sampling.routes must be an object.");
  const out = new Set<string>();
  for (const [id, row] of Object.entries(routes)) {
    if (id.startsWith("_")) continue;
    const where = `sampling.routes.${id}`;
    if (!(ROUTE_IDS as readonly string[]).includes(id))
      fail(`${where} names no route.`);
    if (!isObject(row) || row.takes_none !== true)
      fail(`${where}.takes_none must be true.`);
    if (!Array.isArray(row.sources) || row.sources.length === 0)
      fail(`${where}.sources must say where each fact was read.`);
    out.add(id);
  }
  return out;
}

const SAMPLING = readSampling();
const SAMPLING_ROUTES = readSamplingRoutes();

/** The reasoning effort a request sets itself, at the first of `fields` that holds one. */
function effortIn(
  sent: Readonly<Record<string, unknown>> | undefined,
  fields: readonly string[],
): string | undefined {
  for (const field of fields) {
    let value: unknown = sent;
    for (const part of field.split(".")) {
      value =
        typeof value === "object" && value !== null
          ? (value as Record<string, unknown>)[part]
          : undefined;
    }
    if (typeof value === "string" && value.trim())
      return value.trim().toLowerCase();
  }
  return undefined;
}

function atLeast(version: Version, floor: Version): boolean {
  return (
    version[0] > floor[0] || (version[0] === floor[0] && version[1] >= floor[1])
  );
}

/** The date in an API version (`2026-10-21`, or Bedrock's `bedrock-2023-05-31`), if it has one. */
function apiVersionDate(apiVersion: string | undefined): string | undefined {
  return apiVersion?.match(/\d{4}-\d{2}-\d{2}/)?.[0];
}

/** What else about a call decides its sampling, beside the model and API version. */
export type SamplingCall = {
  /** The request body, read for a reasoning effort it sets itself (OpenAI's `none`). */
  readonly sent?: Readonly<Record<string, unknown>> | undefined;
  /** The route the call takes (`routeFor`), where a route takes no sampling whatever the model. */
  readonly route?: string | undefined;
};

/**
 * The sampling settings `model` takes, when called with `apiVersion` (the request's
 * `anthropic-version` header, or the `anthropic_version` in a Bedrock or Vertex body). A model of
 * a family the table says nothing about takes all three, unless its route takes none.
 */
export function samplingTaken(
  model: string | undefined,
  apiVersion?: string | undefined,
  call: SamplingCall = {},
): SamplingTaken {
  if (call.route && SAMPLING_ROUTES.has(call.route))
    return { takes: "none", why: `route ${call.route}` };
  const family = familyOf(model);
  const rule = family === undefined ? undefined : SAMPLING.get(family);
  if (!rule) return { takes: "all", why: "no rule for this family" };
  const id = model?.trim().toLowerCase() ?? "";
  const date = apiVersionDate(apiVersion);
  if (rule.noneFromApiVersion && date && date >= rule.noneFromApiVersion)
    return { takes: "none", why: `API version ${date}` };
  if (
    rule.unlessEffort &&
    effortIn(call.sent, rule.effortFields) === rule.unlessEffort
  )
    return { takes: "all", why: `reasoning effort ${rule.unlessEffort}` };
  if (rule.noneModels?.test(id)) return { takes: "none", why: "named model" };
  let version: Version | undefined;
  for (const pattern of rule.versionPatterns) {
    const found = pattern.exec(id);
    if (found) {
      version = [
        Number(found[1]),
        found[2] === undefined ? 0 : Number(found[2]),
      ];
      break;
    }
  }
  if (!version)
    return rule.noneWhenUnread
      ? { takes: "none", why: "version not read from the model id" }
      : { takes: "all", why: "version not read from the model id" };
  if (atLeast(version, rule.noneFrom))
    return { takes: "none", why: `${family} ${version[0]}.${version[1]}` };
  if (rule.notTogether && atLeast(version, rule.notTogether.from))
    return {
      takes: "not_together",
      why: `${family} ${version[0]}.${version[1]}`,
    };
  return { takes: "all", why: `${family} ${version[0]}.${version[1]}` };
}

/**
 * Which of the settings a request carries `model` refuses, so the caller leaves them out. `sent`
 * is the request body, or any object keyed by the settings' names; a setting set to null or left
 * out is not sent. Empty when the model takes everything sent.
 */
export function samplingToDrop(
  model: string | undefined,
  sent: Readonly<Record<string, unknown>>,
  apiVersion?: string | undefined,
  route?: string | undefined,
): SamplingParam[] {
  const present = SAMPLING_PARAMS.filter(
    (param) => sent[param] !== undefined && sent[param] !== null,
  );
  if (present.length === 0) return [];
  const { takes } = samplingTaken(model, apiVersion, { sent, route });
  if (takes === "none") return present;
  if (takes === "not_together") {
    const family = familyOf(model);
    const together = family ? SAMPLING.get(family)?.notTogether : undefined;
    if (together?.params.every((param) => present.includes(param)))
      return [together.drop];
  }
  return [];
}

/* ------------------------------------------------------------------------------------------------
 * A MODEL THAT DECLINED, IN ANY PROVIDER'S WORDS
 * --------------------------------------------------------------------------------------------- */

/** What a provider's refusal said about itself, and the route whose shape it matched. */
export type Refused = {
  readonly route: RouteId;
  readonly category?: string;
  readonly explanation?: string;
  /** The tries the shape allows before the refusal stands (an error's only), in order. */
  readonly retry?: readonly RefusalRetry[];
};

/** The values at `path` in `value`: `a.b` walks objects, `a[]` takes every item of a list. */
function valuesAt(value: unknown, path: string): unknown[] {
  let found: unknown[] = [value];
  for (const part of path.split(".")) {
    const list = part.endsWith("[]");
    const name = list ? part.slice(0, -2) : part;
    const next: unknown[] = [];
    for (const item of found) {
      if (!isObject(item) || !Object.hasOwn(item, name)) continue;
      const inner = item[name];
      if (list) {
        if (Array.isArray(inner)) next.push(...inner);
      } else next.push(inner);
    }
    found = next;
  }
  return found;
}

function textAt(value: unknown, path: string | undefined): string | undefined {
  if (!path) return undefined;
  const [first] = valuesAt(value, path);
  return typeof first === "string" && first.trim() ? first.trim() : undefined;
}

/** Every `code` field anywhere in a parsed body, as text. */
function codesIn(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) codesIn(item, into);
  else if (isObject(value))
    for (const [name, inner] of Object.entries(value)) {
      if (
        name === "code" &&
        (typeof inner === "string" || typeof inner === "number")
      )
        into.push(String(inner));
      else codesIn(inner, into);
    }
  return into;
}

/** The routes to read with: the one named, else every route (an engine's text names none). */
function routesFor(route: RoutePolicy | undefined): RoutePolicy[] {
  return route ? [route] : ROUTE_IDS.map((id) => ROUTES[id]);
}

/**
 * The refusal in a provider's answer, a stream's event, or a stop it sent: the table's `answers`
 * shapes (Anthropic's `stop_reason: "refusal"`, OpenAI's `content_filter`, Gemini's safety stops,
 * Bedrock's guardrails). Undefined when the answer was not declined.
 */
export function refusalInAnswer(
  answer: unknown,
  route?: RoutePolicy,
): Refused | undefined {
  if (!isObject(answer)) return undefined;
  for (const policy of routesFor(route))
    for (const shape of policy.refusals?.answers ?? []) {
      if (shape.verified === false || !shape.path || !shape.values) continue;
      const said = valuesAt(answer, shape.path);
      if (
        !said.some(
          (one) => typeof one === "string" && shape.values?.includes(one),
        )
      )
        continue;
      const category = textAt(answer, shape.category_path) ?? shape.category;
      const explanation = textAt(answer, shape.explanation_path);
      return {
        route: policy.id,
        ...(category ? { category } : {}),
        ...(explanation ? { explanation } : {}),
      };
    }
  return undefined;
}

/**
 * The refusal in a provider's error: an HTTP answer's status and body, or an error event inside a
 * stream (`status` unset), by the table's `errors` shapes (OpenAI's 400 `invalid_prompt`, "flagged as
 * potentially violating our usage policy"; Anthropic's "Output blocked by content filtering policy";
 * Azure's `content_filter`). `body` is the error as text: JSON, or the words an SDK wrapped it in.
 */
export function refusalInError(
  status: number | undefined,
  body: string,
  route?: RoutePolicy,
): Refused | undefined {
  if (!body) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = undefined;
  }
  const codes = codesIn(parsed);
  for (const policy of routesFor(route))
    for (const shape of policy.refusals?.errors ?? []) {
      if (shape.verified === false) continue;
      if (
        status !== undefined &&
        shape.status &&
        !shape.status.includes(status)
      )
        continue;
      const byCode = shape.code === undefined || codes.includes(shape.code);
      const byWords =
        shape.message === undefined ||
        new RegExp(shape.message, "i").test(body);
      if (!byCode || !byWords) continue;
      // A code is read only from the provider's JSON; its words, from whatever carries them.
      if (shape.message === undefined && codes.length === 0) continue;
      return {
        route: policy.id,
        ...(shape.category ? { category: shape.category } : {}),
        ...(shape.retry?.length ? { retry: shape.retry } : {}),
      };
    }
  return undefined;
}

/**
 * How many reasoning items a Responses request carries from earlier steps, and how many of them repeat
 * one sent before it in the same request (the same id or the same encrypted content). A repeat is a
 * caller's or the gateway's mistake (found 12 Dec 2026: a step that spoke before its tool call had its
 * reasoning put back a second time), and a likely trigger of OpenAI's "flagged" 400. Zeros for any
 * other request.
 */
export function carriedReasoning(body: unknown): {
  readonly items: number;
  readonly duplicates: number;
} {
  if (!isObject(body) || !Array.isArray(body.input))
    return { items: 0, duplicates: 0 };
  const seen = new Set<string>();
  let items = 0;
  let duplicates = 0;
  for (const item of body.input) {
    if (!isObject(item) || item.type !== "reasoning") continue;
    items += 1;
    const keys = [
      typeof item.id === "string" && item.id ? `id:${item.id}` : undefined,
      typeof item.encrypted_content === "string" && item.encrypted_content
        ? `enc:${item.encrypted_content}`
        : undefined,
    ].filter((key): key is string => key !== undefined);
    if (keys.some((key) => seen.has(key))) duplicates += 1;
    for (const key of keys) seen.add(key);
  }
  return { items, duplicates };
}

/**
 * A Responses request's input with the reasoning items carried from earlier steps taken out, and how
 * many there were: the request as it stands on its own, for `without_reasoning`. Anything that isn't
 * a Responses request with reasoning in its input comes back as it was, with 0.
 */
export function withoutCarriedReasoning(body: unknown): {
  readonly body: unknown;
  readonly removed: number;
} {
  if (!isObject(body) || !Array.isArray(body.input))
    return { body, removed: 0 };
  const input = body.input.filter(
    (item) => !(isObject(item) && item.type === "reasoning"),
  );
  const removed = body.input.length - input.length;
  return removed === 0
    ? { body, removed }
    : { body: { ...body, input }, removed };
}
