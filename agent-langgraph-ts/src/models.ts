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
 *
 * ONE FILE PER PROVIDER'S SETUP. Each wire's model is made in its own file: models/anthropic.ts
 * (Claude's builder), models/openai.ts (GPT's builder; it serves Gemini, Grok and every other model on
 * the OpenAI wire too, so a GPT-only change reads `run.profile`), models/google.ts. What they share is
 * in models/shared.ts. This file only chooses between them, and is the same for every profile.
 */
import { readFileSync } from "node:fs";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  type ForwardedRoom,
  readForwardedRoom,
} from "../../shared/context-room.ts";
import {
  type HarnessProfileName,
  harnessProfileFor,
  harnessProfileNamed,
  HARNESS_PROFILE_PROP,
} from "../../shared/harness-profile/index.ts";
import { ROUTE_IDS, type RouteId } from "../../shared/model-call-policy.ts";
import { passFetch, RunPass } from "../../shared/model-pass.ts";
import { HarnessRunError, MODEL_UNREACHABLE } from "./errors.ts";
import { anthropicModel } from "./models/anthropic.ts";
import { googleModel } from "./models/google.ts";
import { openAIModel } from "./models/openai.ts";
import {
  type Env,
  gatewayUrl,
  type ModelRoute,
  type RunModel,
} from "./models/shared.ts";
import { PlanHarnessChatModel } from "./plan-model.ts";

export { ANTHROPIC_EFFORTS } from "./models/anthropic.ts";
export { GOOGLE_EFFORTS } from "./models/google.ts";
export {
  type Env,
  gatewayUrl,
  type ModelRoute,
  openAIRouteOf,
  type RunModel,
  sessionHeadersFetch,
} from "./models/shared.ts";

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
export const ROUTES = new Set([
  "openai",
  "anthropic",
  "chatgpt-plan",
  "claude-plan",
] as const);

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

/**
 * The harness profile this run's built-in Bot runs on (shared/harness-profile): the one the server
 * named (`forwardedProps.openbotHarnessProfile`), else the one the run's model resolves to, so a
 * server from before profiles gets the same answer without sending one. `model` is the model the run
 * answers on: the server's choice, else the deployment's own.
 */
export function runHarnessProfile(
  props: Record<string, unknown>,
  model: string,
): HarnessProfileName {
  return (
    harnessProfileNamed(props[HARNESS_PROFILE_PROP]) ??
    harnessProfileFor(bareModel(model))
  );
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
 * the server retries itself (`openbotSendOnce`) is asked once. So every client here is made with
 * `maxRetries: 0` (scripts/retry-policy-scan.ts holds it there).
 */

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

/** A `provider:model` name, as the server may send it, is the model it names. */
function bareModel(model: string): string {
  const separator = model.indexOf(":");
  return separator > 0 && PROVIDER_ALIASES[model.slice(0, separator)]
    ? model.slice(separator + 1)
    : model;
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
  const fetch = passFetch(
    new RunPass(
      route.token,
      route.refresh ?? "",
      env.MANAGED_AGENT_TOKEN ?? "",
    ),
    ownRetriesFetch,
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
