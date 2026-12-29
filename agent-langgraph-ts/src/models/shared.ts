/**
 * What every provider's model setup reads alike: the run's model as the server chose it, and the
 * provider-table route a call goes on. Shared by models/anthropic.ts, models/openai.ts and
 * models/google.ts, and frozen for both the Claude and GPT builders: a change here changes every
 * family, so it is its own reviewed change, never part of a profile's.
 */
import type { ForwardedRoom } from "../../../shared/context-room.ts";
import type { HarnessProfileName } from "../../../shared/harness-profile/index.ts";
import {
  type RouteId,
  type RoutePolicy,
  routeFor,
  routePolicy,
} from "../../../shared/model-call-policy.ts";

export type Env = Record<string, string | undefined>;

export type RunModel = {
  /** The model the server chose for this run, or "" for the deployment's own. */
  model: string;
  /** The effort the server chose, or "" for the model's own default. */
  effort: string;
  /** The server retries this run itself (`openbotSendOnce`): ask once and hand a failure back. */
  sendOnce: boolean;
  /** The Bot the run is for, sent on to a plan's harness. */
  botId?: string;
  /** How the server said this run's model is reached, when it said. */
  route?: ModelRoute;
  /** The run's thread, which a Claude plan's query is kept under. */
  threadId?: string;
  /** The run's organization, when the server names one, which joins that query's name. */
  organization?: string;
  /** The run's own stop, which cancels a Claude plan's query. */
  signal?: AbortSignal;
  /**
   * The context window of the model the server chose, when it says (`openbotContextWindow`): what a
   * provider's refusal teaches is read against it (shared/learned-window.ts).
   */
  contextWindow?: number;
  /**
   * The room the host made in what it sent this run (`forwardedProps.openbotContextRoom`), when it
   * made one: whether it edited what it sent, for Claude's thinking binding (run.ts).
   */
  room?: ForwardedRoom;
  /**
   * The harness profile this built-in Bot runs on (shared/harness-profile): the one the server named
   * (`openbotHarnessProfile`), else resolved here from the run's model (`runHarnessProfile`). Each
   * provider's model setup reads it for a choice its profile makes; none does yet.
   */
  profile?: HarnessProfileName;
};

export type ModelRoute = {
  via: "openai" | "anthropic" | "chatgpt-plan" | "claude-plan";
  /** The run's gateway token, for `openai` and `anthropic`. */
  token?: string;
  /** The credential that renews the token when it runs out, when the server sent one. */
  refresh?: string;
  /**
   * The provider row the gateway sends this run's calls on (shared/model-call-policy.json), when
   * the server names it: the gateway's address says nothing of the provider behind it. A server
   * from before it sends none, and the call goes as it always did.
   */
  policy?: RouteId;
};

/** The model gateway's root (`OPENBOT_MODEL_GATEWAY_URL`), or undefined where there is none. */
export function gatewayUrl(env: Env): string | undefined {
  return env.OPENBOT_MODEL_GATEWAY_URL?.trim().replace(/\/+$/, "") || undefined;
}

/**
 * The provider row an OpenAI-wire call of this run takes (shared/model-call-policy.json): the one
 * the server named for the gateway's calls, else the one the address names (xAI's own host for a
 * key on it), else the OpenAI way.
 */
export function openAIRouteOf(
  run: Pick<RunModel, "route">,
  env: Env,
  model: string,
): RoutePolicy {
  if (run.route?.policy) return routePolicy(run.route.policy);
  // The provider's own row behind OpenBot's gateway (openai-api for OpenAI), and the address's row
  // on a key (api.x.ai: xai-api), as `routeAt` reads it.
  return routeAt(
    "openai",
    model,
    env.OPENAI_BASE_URL?.trim() || undefined,
    env,
  );
}

/**
 * Each call with the route's session headers (`cache.session_headers`, xAI's `x-grok-conv-id`) set
 * to the conversation's own key, the request's `prompt_cache_key`, which the provider routes to the
 * machine holding the conversation's cache by. On OpenBot's gateway it adds them itself; on a
 * provider's own address this is the one place they are sent. A call with no key is sent as it was.
 */
export function sessionHeadersFetch(
  route: RoutePolicy,
  inner: typeof globalThis.fetch,
): typeof globalThis.fetch {
  const names = route.cache.session_headers;
  if (names.length === 0) return inner;
  return (input, init) => {
    if (typeof init?.body !== "string") return inner(input, init);
    let key: unknown;
    try {
      key = (JSON.parse(init.body) as { prompt_cache_key?: unknown })
        .prompt_cache_key;
    } catch {
      return inner(input, init);
    }
    if (typeof key !== "string" || !key.trim()) return inner(input, init);
    const headers = new Headers(init.headers);
    for (const name of names) headers.set(name, key.trim());
    return inner(input, { ...init, headers });
  };
}

/**
 * The provider-table route a model is called on (shared/model-call-policy.json): behind OpenBot's
 * gateway, the provider's own row (the gateway sends the call on to that provider's API); with a
 * key, the row for the address it dials, or the provider's own where it names none.
 */
export function routeAt(
  provider: string,
  model: string,
  baseUrl: string | undefined,
  env: Env,
): RoutePolicy {
  const gateway = gatewayUrl(env);
  const viaGateway = !!gateway && !!baseUrl?.startsWith(gateway);
  const route = routeFor({
    provider,
    model,
    ...(baseUrl && !viaGateway ? { baseUrl } : {}),
  });
  // A Claude client speaks Anthropic's Messages API wherever it is pointed (a proxy in front of
  // Claude): Anthropic's own row, not the row for Claude behind an OpenAI-compatible router.
  if (
    provider === "anthropic" &&
    route.wire !== "anthropic.messages" &&
    route.wire !== "bedrock.invoke_anthropic"
  )
    return routePolicy("anthropic-api");
  return route;
}
