/**
 * The model a run thinks with, chosen the way agent-langgraph-agui chooses it (`_model` in main.py).
 *
 * THE SERVER CHOOSES FIRST. A run carrying `forwardedProps.openbotModel` answers on that model at
 * that effort, on whichever credential the deployment has. A run without one answers on the
 * deployment's configuration: `BOT_PROVIDER` and `BOT_MODEL`, then shared/model-providers.json.
 *
 * WHICH CREDENTIAL, BY SIGN-IN:
 *  - An API key (Anthropic, OpenAI, Google, any OpenAI-compatible endpoint): the provider directly.
 *  - An xAI sign-in: `BOT_PROVIDER=openai`, `OPENAI_BASE_URL` = the server's provider OAuth proxy
 *    (`/api/model-provider/v1`) and `OPENAI_API_KEY` = its local bearer. Ordinary Chat Completions,
 *    which the server sends to xAI with the person's token, exactly as for the Python harness.
 *    Nothing here knows it is xAI. Gemini takes an API key only.
 *  - A ChatGPT plan: `CHATGPT_PLAN_HARNESS_URL` names agent-langgraph-agui, which holds the Codex
 *    transport, and every model call goes there (`plan-model.ts`). Selected by its presence.
 *
 * THE LIVE AI CONNECTION, PER RUN. Where the deployment names its model gateway
 * (`OPENBOT_MODEL_GATEWAY_URL`), the server says how each run's model is reached
 * (`forwardedProps.openbotModelRoute`), and that is all that decides it: `openai` or `anthropic`
 * through the gateway with the run's own token (the gateway adds the connection's key), or
 * `chatgpt-plan` / `claude-plan` to that plan's engine. This engine holds no provider key, so the
 * person changing the connection changes the next run, with nothing restarted. See `routedModel`.
 */
import { readFileSync } from "node:fs";
import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatGoogle } from "@langchain/google";
import { ChatOpenAI } from "@langchain/openai";
import {
  type ForwardedRoom,
  type RoomRule,
  readForwardedRoom,
  roomRuleFor,
} from "../../shared/context-room.ts";
import {
  contextWindowFor,
  priceCliffTokens,
} from "../../shared/context-window.ts";
import {
  gatewayCompactsOn,
  providerBehind,
  ROUTE_IDS,
  type RouteId,
  type RoutePolicy,
  type RouteQuestion,
  routeFor,
  routePolicy,
} from "../../shared/model-call-policy.ts";
import { passFetch, RunPass } from "../../shared/model-pass.ts";
import {
  openAIApiOn,
  responsesByRoute,
  statelessFields,
} from "../../shared/openai-api.ts";
// The one rule every Bot in the box decides by, imported rather than copied, so a model OpenAI
// moves to the Responses API moves here in the same change. Node loads it through the JSON hook in
// json-modules.ts (see there for why and how).
import { requiresResponsesApi } from "../../shared/model-providers.ts";
import { startingOutputCap } from "../../shared/output-limit.ts";
import { reasoningTagsFetch } from "../../shared/reasoning-tags.ts";
import {
  anthropicRoute,
  withContextEditing,
  withKeptThinking,
} from "./context-room.ts";
import { deferringFetch } from "./deferred-tools.ts";
import { HarnessRunError, MODEL_UNREACHABLE } from "./errors.ts";
import { PlanHarnessChatModel } from "./plan-model.ts";
import { withProgressUpdates } from "./progress-updates.ts";
import { withPromptCache } from "./prompt-cache.ts";
import { onRoute } from "./reasoning.ts";
import { withThinkingBinding } from "./thinking-binding.ts";
import { ChatCompletionsWithSignatures } from "./thought-signatures.ts";

export type Env = Record<string, string | undefined>;

/** This engine's row in shared/model-providers.json, when it has one. */
export const BOT_ID = "agent-langgraph-ts";

/** The reasoning efforts the server sends, in its own spelling. Anything else is not an effort. */
export const RUN_EFFORTS = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
/** `outputConfig.effort` in @langchain/anthropic. */
export const ANTHROPIC_EFFORTS = new Set([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
/** `reasoningEffort` in @langchain/google. */
export const GOOGLE_EFFORTS = new Set(["minimal", "low", "medium", "high"]);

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
   * The context window of the model the server chose, when it says (`openbotContextWindow`): where
   * the run clears its old tool results (context-room.ts).
   */
  contextWindow?: number;
  /**
   * The room the server made in what it sent this run (`forwardedProps.openbotContextRoom`), when
   * it made one: Anthropic's own clearing is then asked for only where the server stepped aside for
   * it (`native: "clearing"`), so a request is not made room in twice (context-room.ts).
   */
  room?: ForwardedRoom;
  /**
   * The tools OpenBot named as waiting behind `search_tools` (deferred-tools.ts): sent through the
   * model gateway marked `defer_loading`, which the gateway loads each provider's own way.
   */
  deferredTools?: ReadonlySet<string>;
};

/**
 * Whether this run's model calls go through OpenBot's model gateway with the run's own pass: only
 * there are tools marked `defer_loading` loaded the provider's way (deferred-tools.ts).
 */
export function throughGateway(run: RunModel, env: Env): boolean {
  return (
    !!gatewayUrl(env) &&
    (run.route?.via === "openai" || run.route?.via === "anthropic")
  );
}

export const ROUTES = new Set([
  "openai",
  "anthropic",
  "chatgpt-plan",
  "claude-plan",
] as const);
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

/** `forwardedProps.openbotModelRoute`, as the server sends it. Anything else is no route. */
export function runRoute(
  props: Record<string, unknown>,
): ModelRoute | undefined {
  const route = props.openbotModelRoute;
  if (!route || typeof route !== "object") return undefined;
  const { via, token, refresh, policy } = route as {
    via?: unknown;
    token?: unknown;
    refresh?: unknown;
    policy?: unknown;
  };
  if (typeof via !== "string" || !ROUTES.has(via as ModelRoute["via"]))
    return undefined;
  return {
    via: via as ModelRoute["via"],
    ...(typeof policy === "string" &&
    (ROUTE_IDS as readonly string[]).includes(policy)
      ? { policy: policy as RouteId }
      : {}),
    ...(typeof token === "string" && token.trim()
      ? { token: token.trim() }
      : {}),
    ...(typeof refresh === "string" && refresh.trim()
      ? { refresh: refresh.trim() }
      : {}),
  };
}

/**
 * The `(model, effort)` the server chose for this run, from `forwardedProps.openbotModel`, and the
 * room it made in what it sent, from `forwardedProps.openbotContextRoom`.
 */
export function runModel(props: Record<string, unknown>): {
  model: string;
  effort: string;
  room?: ForwardedRoom;
} {
  const room = readForwardedRoom(props);
  const chosen = chosenModel(props);
  return room ? { ...chosen, room } : chosen;
}

function chosenModel(props: Record<string, unknown>): {
  model: string;
  effort: string;
} {
  const choice = props.openbotModel;
  if (!choice || typeof choice !== "object") return { model: "", effort: "" };
  const { model, reasoningEffort } = choice as {
    model?: unknown;
    reasoningEffort?: unknown;
  };
  if (typeof model !== "string" || !model.trim())
    return { model: "", effort: "" };
  const effort =
    typeof reasoningEffort === "string" && RUN_EFFORTS.has(reasoningEffort)
      ? reasoningEffort
      : "";
  return { model: model.trim(), effort };
}

type Spec = {
  providers: Record<string, { default_model: string }>;
  bots: Record<string, { provider: string; model: string }>;
};

function specPath(env: Env): URL | string {
  const override = env.BOT_SPEC_PATH?.trim();
  // Beside this engine in the repository, and at /shared in the image (src is /app/src).
  return (
    override || new URL("../../shared/model-providers.json", import.meta.url)
  );
}

let cachedSpec: { path: string; spec: Spec } | undefined;
function spec(env: Env): Spec {
  const path = String(specPath(env));
  if (cachedSpec?.path !== path) {
    cachedSpec = {
      path,
      spec: JSON.parse(readFileSync(specPath(env), "utf8")) as Spec,
    };
  }
  return cachedSpec.spec;
}

/** The provider spellings this engine serves, with LangChain's own as aliases. */
const PROVIDER_ALIASES: Record<string, string> = {
  openai: "openai",
  anthropic: "anthropic",
  google: "google",
  google_genai: "google",
  gemini: "google",
};

/**
 * This Bot's provider and model, environment over spec file over provider default: the lookup of
 * `bot_settings` in shared/model_providers.py. A blank value is not a choice.
 */
export function botSettings(env: Env): { provider: string; model: string } {
  const file = spec(env);
  const row = file.bots[BOT_ID];
  const named = env.BOT_PROVIDER?.trim().toLowerCase();
  const provider =
    (named && (PROVIDER_ALIASES[named] ?? named)) || row?.provider || "openai";
  const model =
    env.BOT_MODEL?.trim() ||
    (row && row.provider === provider ? row.model : undefined) ||
    file.providers[provider]?.default_model ||
    file.providers.openai?.default_model ||
    "";
  return { provider, model };
}

/** Who serves this engine's model, by the name a person knows it by (`provider_name` in Python). */
export function providerName(env: Env): string {
  if (env.CHATGPT_PLAN_HARNESS_URL?.trim()) return "ChatGPT";
  const provider =
    PROVIDER_ALIASES[(env.BOT_PROVIDER ?? "openai").trim().toLowerCase()] ??
    "openai";
  if (provider === "anthropic") return "Anthropic";
  if (provider === "google") return "Google";
  const base = env.OPENAI_BASE_URL?.trim();
  if (!base) return "OpenAI";
  let host = "";
  try {
    host = new URL(base).hostname;
  } catch {
    return "Your model provider";
  }
  if (host === "api.openai.com") return "OpenAI";
  if (host === "api.x.ai") return "xAI";
  if (host === "generativelanguage.googleapis.com") return "Google";
  if (base.includes("/api/model-provider/")) {
    const model = (env.BOT_MODEL ?? "").trim().toLowerCase();
    if (model.startsWith("grok")) return "xAI";
    if (model.startsWith("gemini")) return "Google";
  }
  return "Your model provider";
}

/** Where this engine dials its model, for the unreachable sentence. */
export function modelBaseUrl(env: Env): string | undefined {
  if (env.CHATGPT_PLAN_HARNESS_URL?.trim())
    return env.CHATGPT_PLAN_HARNESS_URL.trim();
  const provider = botSettings(env).provider;
  if (provider === "anthropic")
    return env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com";
  if (provider === "google")
    return (
      env.GOOGLE_GENERATIVE_AI_BASE_URL?.trim() ||
      "https://generativelanguage.googleapis.com"
    );
  return env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1";
}

/**
 * The client's own retries: none. A failed call is asked again in one place, the run's step
 * (`retry.ts`), which also asks again an answer that broke part way, which no client does, and says
 * so to the person while it waits. Left on too, a provider that kept failing was asked thirty times
 * where it should be asked ten, and LangChain JS would otherwise retry six times on its own. A run
 * the server retries itself (`openbotSendOnce`) is asked once.
 */
function retries(_run: RunModel): number {
  return 0;
}

/**
 * Every call to OpenBot's model gateway says this engine retries its own (`x-openbot-retries: own`),
 * so the gateway passes the provider's answer through rather than asking it again too: one owner of
 * retries, `retry.ts`. The gateway asks again for an engine that doesn't say so.
 */
const ownRetriesFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set("x-openbot-retries", "own");
  return fetch(input, { ...init, headers });
};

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

function openAIModel(
  model: string,
  run: RunModel,
  env: Env,
  fetch?: typeof globalThis.fetch,
): BaseChatModel {
  const baseURL = env.OPENAI_BASE_URL?.trim() || undefined;
  // An endpoint that needs no key still needs a string for the SDK (Ollama, vLLM, LM Studio).
  const apiKey =
    env.OPENAI_API_KEY?.trim() || (baseURL ? "no-key-needed" : undefined);
  const chatOnly = env.COPILOTKIT_OPENAI_API?.trim() === "chat";
  const fields = {
    model,
    apiKey,
    maxRetries: retries(run),
    ...(baseURL || fetch
      ? {
          configuration: {
            ...(baseURL ? { baseURL } : {}),
            ...(fetch ? { fetch } : {}),
          },
        }
      : {}),
  };
  // The provider's row: the one the server named for the gateway's calls, else the address's.
  const route = openAIRouteOf(run, env, model);
  // A provider whose own row moved to the Responses API (xAI): stateless, as the row says, with its
  // reasoning asked back on every request so the next step and turn can give it back
  // (shared/openai-api.ts). An operator who set COPILOTKIT_OPENAI_API=chat has decided.
  if (!chatOnly && !requiresResponsesApi(model) && responsesByRoute(route)) {
    const stateless = statelessFields(route);
    // Each step's encrypted reasoning carried to the next run, as on OpenAI's own row (reasoning.ts).
    return onRoute(
      new ChatOpenAI({
        ...fields,
        configuration: {
          ...(baseURL ? { baseURL } : {}),
          fetch: sessionHeadersFetch(route, fetch ?? globalThis.fetch),
        },
        useResponsesApi: true,
        zdrEnabled: stateless.store === false,
        // Sent as they are: LangChain keeps `reasoning` for the models it knows as OpenAI's alone, and
        // the Bot's own effort is kept on every provider (never lowered here).
        modelKwargs: {
          ...(stateless.include ? { include: [...stateless.include] } : {}),
          ...(run.effort ? { reasoning: { effort: run.effort } } : {}),
        },
      }),
      route,
    );
  }
  // THE MODEL DECIDES, NOT THE ADDRESS: a gateway in front of OpenAI cannot say which API a model
  // takes. An operator who set COPILOTKIT_OPENAI_API=chat has decided.
  if (openAIApiOn(model, route) === "responses" && !chatOnly) {
    // STATELESS, WITH THE REASONING HANDED BACK, where the route carries it as an encrypted item
    // (shared/model-call-policy.json): nothing kept at the provider (`store: false`), and each
    // step's reasoning items returned with their encrypted content, which the step's message carries
    // to the next run (reasoning.ts), as Codex does
    // (https://openai.com/index/unrolling-the-codex-agent-loop/). Without them every step after
    // the first planned again from nothing: 2.6x the time on GPT-6.1 Sol, measured live.
    const carried = route.reasoning.carry === "encrypted_item";
    const include =
      route.reasoning.include ??
      (route.reasoning.field === "encrypted_content"
        ? ["reasoning.encrypted_content"]
        : []);
    return onRoute(
      new ChatOpenAI({
        ...fields,
        useResponsesApi: true,
        ...(carried && route.reasoning.store === false
          ? { zdrEnabled: true }
          : {}),
        ...(carried && include.length
          ? { modelKwargs: { include: [...include] } }
          : {}),
        ...(run.effort ? { reasoning: { effort: run.effort as never } } : {}),
      }),
      route,
    );
  }
  // `reasoning_effort` as it is, for any model, as agent-langgraph-agui sends it: LangChain's own
  // `reasoning` is dropped for a model it does not know as OpenAI's (Gemini or Grok behind a
  // compatible endpoint, the Gemini sign-in's proxy), and those endpoints read the field too.
  //
  // LangChain's own Chat Completions client, whatever it prefers for the model name. Not ChatOpenAI
  // told never to use Responses: binding tools rebuilds a ChatOpenAI as a plain one
  // (`ChatOpenAI.withConfig`), and that sent a model LangChain prefers on Responses there. It sends
  // Gemini's thought signatures back too (thought-signatures.ts), which LangChain's own drops.
  //
  // A model that writes its reasoning into its answer text, as Gemma 4 does on Google's endpoint,
  // is answered here without it (shared/reasoning-tags.ts), on a key and through the gateway alike.
  return onRoute(
    new ChatCompletionsWithSignatures({
      ...fields,
      configuration: {
        ...(baseURL ? { baseURL } : {}),
        fetch: reasoningTagsFetch(fetch),
      },
      ...(run.effort ? { modelKwargs: { reasoning_effort: run.effort } } : {}),
    }),
    route,
  );
}

/**
 * The provider-table route a model is called on (shared/model-call-policy.json): behind OpenBot's
 * gateway, the provider's own row (the gateway sends the call on to that provider's API); with a
 * key, the row for the address it dials, or the provider's own where it names none.
 */
function routeAt(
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

/**
 * Whether a Claude model thinks adaptively when a request leaves `thinking` out: every Claude of
 * the fifth generation on (Opus, Sonnet, Haiku, Fable, Mythos), as Anthropic documents them.
 * Earlier ones (Opus 4.7 and 4.8 included) run without thinking when it is left out.
 */
function thinksByDefault(model: string): boolean {
  const generation = /^claude-[a-z]+-(\d+)/.exec(model.trim().toLowerCase());
  return !!generation && Number(generation[1]) >= 5;
}

function anthropicModel(
  model: string,
  run: RunModel,
  env: Env,
  fetch?: typeof globalThis.fetch,
): BaseChatModel {
  const baseUrl = env.ANTHROPIC_BASE_URL?.trim() || undefined;
  // Anthropic clears old tool results on its side, so a long run stays inside the window
  // (context-room.ts), unless the server made room in what it sent and did not step aside for it; a
  // model that writes progress updates between tool calls is asked for their text, so a long job
  // shows its lines (progress-updates.ts), and each step reads the prefix the step before it wrote
  // from Anthropic's prompt cache (prompt-cache.ts); each unless a proxy at this address has
  // already refused it.
  const clearing = !run.room || run.room.native === "clearing";
  const editing = (claude: ChatAnthropic) =>
    clearing
      ? withContextEditing(
          claude,
          // Late on a large window, as Claude Code compacts, and a step below the model's price
          // cliff (shared/context-window.ts).
          runClearTrigger(run, env, run.contextWindow),
          anthropicRoute(
            claude,
            run.route?.via === "claude-plan" ? "claude" : undefined,
          ),
        )
      : claude;
  // And, on a route whose thinking is bound to the history before it (the provider table's
  // `history_before_must_be_unchanged`), each block sent back whose prefix changed is dropped, not
  // refused (thinking-binding.ts).
  const route = routeAt("anthropic", model, baseUrl, env);
  const bound = route.reasoning.history_before_must_be_unchanged
    ? withThinkingBinding
    : (claude: ChatAnthropic) => claude;
  // Every earlier thought kept, Claude Code's one edit on every request, whether or not Anthropic
  // clears anything (context-room.ts `withKeptThinking`).
  const thinkingKept = (claude: ChatAnthropic) =>
    withKeptThinking(
      claude,
      anthropicRoute(
        claude,
        run.route?.via === "claude-plan" ? "claude" : undefined,
      ),
    );
  return onRoute(
    withPromptCache(
      editing(
        thinkingKept(
          bound(
            withProgressUpdates(
              new ChatAnthropic({
                model,
                apiKey: env.ANTHROPIC_API_KEY?.trim() || undefined,
                maxRetries: retries(run),
                // The model's own largest answer, as Claude Code asks for, not the library's default
                // (16,384 with the model's thinking inside it): shared/output-limit.ts.
                maxTokens: startingOutputCap(model),
                ...(baseUrl ? { anthropicApiUrl: baseUrl } : {}),
                ...(fetch ? { clientOptions: { fetch } } : {}),
                ...(ANTHROPIC_EFFORTS.has(run.effort)
                  ? { outputConfig: { effort: run.effort as never } }
                  : {}),
                // Said outright for a model that thinks adaptively anyway, so the request is the same. Left
                // out, @langchain/anthropic checks its own default (`disabled`, which it never sends) against
                // Opus 5's rule that disabled thinking can't run at xhigh or max, and throws before asking:
                // a person who picked Opus 5.5 at Extra high got "The Bot stopped" and no answer.
                ...(thinksByDefault(model)
                  ? { thinking: { type: "adaptive" } }
                  : {}),
              }),
            ),
          ),
        ),
      ),
    ),
    route,
  );
}

/** `GOOGLE_GENERATIVE_AI_BASE_URL` may end in its API version, as the AI SDK takes it. */
function googleEndpoint(env: Env): { endpoint?: string; apiVersion?: string } {
  const raw = env.GOOGLE_GENERATIVE_AI_BASE_URL?.trim();
  if (!raw) return {};
  const match = /^(.*?)\/(v\d+(?:alpha|beta)?\d*)\/?$/.exec(raw);
  return match
    ? { endpoint: match[1], apiVersion: match[2] }
    : { endpoint: raw.replace(/\/$/, "") };
}

function googleModel(model: string, run: RunModel, env: Env): BaseChatModel {
  return new ChatGoogle({
    model,
    apiKey:
      env.GOOGLE_API_KEY?.trim() || env.GEMINI_API_KEY?.trim() || undefined,
    platformType: "gai",
    maxRetries: retries(run),
    ...googleEndpoint(env),
    ...(GOOGLE_EFFORTS.has(run.effort)
      ? { reasoningEffort: run.effort as never }
      : {}),
  });
}

const MAKERS: Record<
  string,
  (model: string, run: RunModel, env: Env) => BaseChatModel
> = {
  openai: openAIModel,
  anthropic: anthropicModel,
  google: googleModel,
};

/** The chat model for this run. */
export function chatModel(
  run: RunModel,
  env: Env = process.env,
): BaseChatModel {
  const routed = routedModel(run, env);
  if (routed) return routed;
  const planUrl = env.CHATGPT_PLAN_HARNESS_URL?.trim();
  if (planUrl) {
    const token =
      env.CHATGPT_PLAN_HARNESS_TOKEN?.trim() ||
      env.MANAGED_AGENT_TOKEN?.trim() ||
      "";
    return new PlanHarnessChatModel({
      url: planUrl,
      token,
      model: run.model,
      effort: run.effort,
      botId: run.botId,
    });
  }
  const settings = botSettings(env);
  const model = run.model || settings.model;
  // A recognised `provider:model` keeps its provider. Otherwise the model is an opaque id (an
  // Ollama `qwen2.5:1.5b` has a colon too) and the configured provider serves it.
  const separator = model.indexOf(":");
  const prefix =
    separator > 0 ? PROVIDER_ALIASES[model.slice(0, separator)] : undefined;
  const prefixed = prefix ? MAKERS[prefix] : undefined;
  if (prefixed) return prefixed(model.slice(separator + 1), run, env);
  const make = MAKERS[settings.provider];
  if (!make)
    throw new Error(
      `This Bot cannot run on the provider "${settings.provider}".`,
    );
  return make(model, run, env);
}

/** The model gateway's root (`OPENBOT_MODEL_GATEWAY_URL`), or undefined where there is none. */
export function gatewayUrl(env: Env): string | undefined {
  return env.OPENBOT_MODEL_GATEWAY_URL?.trim().replace(/\/+$/, "") || undefined;
}

/** A `provider:model` name, as the server may send it, is the model it names. */
function bareModel(model: string): string {
  const separator = model.indexOf(":");
  return separator > 0 && PROVIDER_ALIASES[model.slice(0, separator)]
    ? model.slice(separator + 1)
    : model;
}

/** The address this engine sends a provider's calls to, where the deployment sets one. */
function baseUrlOf(provider: string, env: Env): string | undefined {
  const url =
    provider === "anthropic"
      ? env.ANTHROPIC_BASE_URL
      : provider === "google"
        ? env.GOOGLE_GENERATIVE_AI_BASE_URL
        : env.OPENAI_BASE_URL;
  return url?.trim() || undefined;
}

/**
 * The route this run's calls take, as the provider behind them answers it (shared/model-call-policy.ts
 * `providerBehind`): what the run's price cliff is read from.
 *
 *  - Routed by the server through OpenBot's gateway: a plan's sign-in names its route; otherwise the
 *    gateway's address names no provider, and the model's family does (Grok on an xAI connection).
 *  - A ChatGPT plan's engine: that plan.
 *  - Otherwise the provider and address this deployment calls, a `provider:model` keeping its
 *    provider: a key on xAI's own address, and the xAI sign-in's proxy at `/api/model-provider/v1`,
 *    which is the gateway too.
 */
export function runRouteQuestion(run: RunModel, env: Env): RouteQuestion {
  const gateway = gatewayUrl(env);
  const route = run.route;
  if (gateway && route) {
    const model = bareModel(run.model);
    if (route.via === "claude-plan" || route.via === "chatgpt-plan")
      return {
        signIn: route.via === "claude-plan" ? "claude" : "chatgpt",
        model,
      };
    return providerBehind(
      {
        provider: route.via,
        model: model || spec(env).providers[route.via]?.default_model,
      },
      true,
    );
  }
  if (env.CHATGPT_PLAN_HARNESS_URL?.trim())
    return { signIn: "chatgpt", model: bareModel(run.model) };
  const settings = botSettings(env);
  const named = run.model || settings.model;
  const separator = named.indexOf(":");
  const prefix =
    separator > 0 ? PROVIDER_ALIASES[named.slice(0, separator)] : undefined;
  const provider = prefix ?? settings.provider;
  return providerBehind({
    provider,
    baseUrl: baseUrlOf(provider, env),
    model: prefix ? named.slice(separator + 1) : named,
  });
}

/**
 * Past how many input tokens this run clears its old tool results: the shared trigger for its
 * window, a step below its model's price cliff on the route it takes (Grok 4 from 200,000 prompt
 * tokens, Claude Haiku 5.5 from 100,000). The one place this engine reads it, for Anthropic's own
 * clearing and for the room it keeps itself. The window is the one the server sent, else the shared
 * table's for the run's model (`contextWindowFor`), so a model whose listing names no window
 * (OpenAI's names none) clears where its real window says, not at the unknown window's 100,000.
 */
export function runClearTrigger(
  run: RunModel,
  env: Env,
  window: unknown,
): number {
  return runRoomRule(run, env, window).trigger;
}

/**
 * The rule this run's route keeps its history by (`roomRuleFor`, shared/context-room.ts): on the
 * OpenAI routes Codex's, every result cut once and nothing cleared below the window's edge; on
 * every other route the table's, past the trigger of {@link runClearTrigger}, as before.
 */
export function runRoomRule(
  run: RunModel,
  env: Env,
  window: unknown,
): RoomRule {
  const question = runRouteQuestion(run, env);
  const rule = roomRuleFor({
    route: routeFor(question),
    ...(question.model ? { model: question.model } : {}),
    window: contextWindowFor(question.model, window),
    priceCliffTokens: priceCliffTokens(question),
  });
  /*
   * BEHIND OPENBOT'S MODEL GATEWAY, ON A ROUTE THAT COMPACTS, NEVER A CLEARING ON THIS SIDE'S OWN
   * ESTIMATE. The gateway compacts at the route's point and holds every request under the hard cap,
   * results that would pass it not added; a clearing here on an estimate past the hard cap rewrites
   * the history the gateway's compaction was made for, so it sent the whole history uncompacted
   * (staging, candidate-20261213-123: a GPT run cleared to 897,000 and refused three times). Claude
   * Code and Codex clear no tool results mid-run. Where the provider still counted a request past
   * the point, or refused one, the room makes room as before; and a run calling its provider itself
   * keeps the hard cap, the only guard it has.
   *
   * ONLY ON THE WIRE THE GATEWAY COMPACTS ON (`gatewayCompactsOn`). FOUND IN THE HARNESS ROUND,
   * 14 Dec 2026, once Claude Code's rule went on every route: the gateway compacts on the Messages
   * and Responses APIs alone, and sends a Chat Completions request (Gemini, Bedrock's other models,
   * any OpenAI-compatible address, a GPT model an operator kept on Chat Completions) as it came. On
   * those the hard cap stays, the only guard between a long run and the model's window.
   */
  const gateway = Boolean(run.route?.token && gatewayUrl(env));
  return rule.kind === "compact" &&
    gateway &&
    gatewayCompactsOn(
      routeFor(question),
      gatewayWireOf(run, env),
      question.model,
    )
    ? { ...rule, hardCap: Number.POSITIVE_INFINITY }
    : rule;
}

/**
 * The wire this run speaks to OpenBot's model gateway, as {@link routedModel} builds its model: the
 * Messages API through the gateway's Anthropic address, else the Responses API where the model or
 * the route's row takes it (and the operator didn't keep Chat Completions), else Chat Completions.
 */
export function gatewayWireOf(
  run: RunModel,
  env: Env,
): "anthropic.messages" | "openai.responses" | "openai.chat" {
  if (run.route?.via === "anthropic") return "anthropic.messages";
  if (env.COPILOTKIT_OPENAI_API?.trim() === "chat") return "openai.chat";
  const via = run.route?.via;
  const model =
    bareModel(run.model) ||
    (via ? spec(env).providers[via]?.default_model : undefined) ||
    "";
  return openAIApiOn(model, openAIRouteOf(run, env, model)) === "responses"
    ? "openai.responses"
    : "openai.chat";
}

/**
 * The model the server's route names for this run, or undefined where there is no route (or no
 * gateway, as on a deployment from before the live connection), which is today's environment.
 *
 *  - `openai`: ChatOpenAI at `${gateway}/v1` with the run token as its key; Responses or Chat
 *    Completions by the model, as for a key.
 *  - `anthropic`: ChatAnthropic at `${gateway}/anthropic` with the run token as its key.
 *  - `chatgpt-plan`: the ChatGPT plan's engine, as `CHATGPT_PLAN_HARNESS_URL` reaches it today.
 *  - `claude-plan`: the Claude engine's `/model` (`CLAUDE_PLAN_HARNESS_URL`), the deployment's
 *    token, one Claude query per Bot and thread, cancelled when the run is stopped.
 */
function routedModel(run: RunModel, env: Env): BaseChatModel | undefined {
  const gateway = gatewayUrl(env);
  const route = run.route;
  if (!gateway || !route) return undefined;
  if (route.via === "chatgpt-plan" || route.via === "claude-plan") {
    const claude = route.via === "claude-plan";
    const url = (
      claude ? env.CLAUDE_PLAN_HARNESS_URL : env.CHATGPT_PLAN_HARNESS_URL
    )?.trim();
    if (!url)
      throw new HarnessRunError(
        `OpenBot can't reach ${claude ? "Claude" : "ChatGPT"} on the plan: its engine isn't set up here.`,
        MODEL_UNREACHABLE,
      );
    const token =
      (claude ? undefined : env.CHATGPT_PLAN_HARNESS_TOKEN?.trim()) ||
      env.MANAGED_AGENT_TOKEN?.trim() ||
      "";
    return new PlanHarnessChatModel({
      plan: claude ? "claude" : "chatgpt",
      url: claude ? `${url.replace(/\/+$/, "")}/model` : url,
      token,
      model: run.model,
      effort: run.effort,
      botId: run.botId,
      ...(claude
        ? {
            threadId: run.threadId ?? "",
            ...(run.organization ? { organization: run.organization } : {}),
            signal: run.signal,
          }
        : {}),
    });
  }
  if (!route.token)
    throw new HarnessRunError(
      "This run came without its pass for OpenBot's model gateway. Try again.",
    );
  const model =
    bareModel(run.model) || spec(env).providers[route.via]?.default_model || "";
  // The run's pass, renewed once and the call sent again inside the client's own fetch when the
  // gateway says it ran out (shared/model-pass.ts). A renewed-and-resent call is one call to the
  // client and to retry.ts. One pass for the run: the model is built once a run. The renewal carries
  // this engine's own secret, and an engine without one does not renew.
  // The run's waiting tools marked `defer_loading` on every call, for the gateway to load each
  // provider's own way (deferred-tools.ts).
  const fetch = deferringFetch(
    passFetch(
      new RunPass(
        route.token,
        route.refresh ?? "",
        env.MANAGED_AGENT_TOKEN ?? "",
      ),
      ownRetriesFetch,
    ),
    run.deferredTools ?? new Set(),
  );
  if (route.via === "anthropic")
    return anthropicModel(
      model,
      run,
      {
        ...env,
        ANTHROPIC_BASE_URL: `${gateway}/anthropic`,
        ANTHROPIC_API_KEY: route.token,
      },
      fetch,
    );
  return openAIModel(
    model,
    run,
    {
      ...env,
      OPENAI_BASE_URL: `${gateway}/v1`,
      OPENAI_API_KEY: route.token,
    },
    fetch,
  );
}
