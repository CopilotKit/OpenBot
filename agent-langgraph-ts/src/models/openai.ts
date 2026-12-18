/**
 * The OpenAI wire's model setup: GPT, and every model the engine reaches on the OpenAI wire (Gemini
 * and Grok behind the gateway or a compatible endpoint, any other model). Owned by the GPT builder.
 *
 * It serves more than GPT, so a GPT-only change is made for `run.profile === "gpt"` only (the run's
 * harness profile, shared/harness-profile): Gemini, Grok and every other model keep the shared setup.
 */
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatOpenAI } from "@langchain/openai";
import { gptTextVerbosity } from "../../../shared/harness-profile/gpt-verbosity.ts";
import { requiresResponsesApi } from "../../../shared/model-providers.ts";
import {
  openAIApiOn,
  responsesByRoute,
  statelessFields,
} from "../../../shared/openai-api.ts";
import { reasoningTagsFetch } from "../../../shared/reasoning-tags.ts";
import { callArgumentsFetch } from "../call-arguments.ts";
import { failedStreamFetch } from "../failed-stream.ts";
import { onRoute } from "../reasoning.ts";
import { ChatCompletionsWithSignatures } from "../thought-signatures.ts";
import {
  type Env,
  openAIRouteOf,
  type RunModel,
  sessionHeadersFetch,
} from "./shared.ts";

/**
 * GPT's verbosity on a Responses call of GPT's profile (shared/harness-profile/gpt-verbosity.ts:
 * `low`, measured live, and why), as a model field. LangChain's Responses client reads verbosity only
 * from a call's own options, never from the model's (@langchain/openai 1.8.4), so it goes in
 * `modelKwargs`, which replaces `text` whole: right while the engine asks for no structured output,
 * which it never does.
 */
function verbosityKwargs(
  model: string,
  run: Pick<RunModel, "profile">,
): { text?: { verbosity: string } } {
  const verbosity = gptTextVerbosity(run.profile, model);
  return verbosity ? { text: { verbosity } } : {};
}

export function openAIModel(
  model: string,
  run: RunModel,
  env: Env,
  given?: typeof globalThis.fetch,
): BaseChatModel {
  // A stream that fails part way always throws, never ends quietly (failed-stream.ts), and each of
  // its calls carries its own arguments, however the provider sent them (call-arguments.ts).
  const fetch = callArgumentsFetch(
    failedStreamFetch(given ?? globalThis.fetch),
  );
  const baseURL = env.OPENAI_BASE_URL?.trim() || undefined;
  // An endpoint that needs no key still needs a string for the SDK (Ollama, vLLM, LM Studio).
  const apiKey =
    env.OPENAI_API_KEY?.trim() || (baseURL ? "no-key-needed" : undefined);
  const chatOnly = env.COPILOTKIT_OPENAI_API?.trim() === "chat";
  const fields = {
    model,
    apiKey,
    maxRetries: 0,
    configuration: { ...(baseURL ? { baseURL } : {}), fetch },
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
          fetch: sessionHeadersFetch(route, fetch),
        },
        useResponsesApi: true,
        zdrEnabled: stateless.store === false,
        // Sent as they are: LangChain keeps `reasoning` for the models it knows as OpenAI's alone, and
        // the Bot's own effort is kept on every provider (never lowered here).
        modelKwargs: {
          ...(stateless.include ? { include: [...stateless.include] } : {}),
          ...(run.effort ? { reasoning: { effort: run.effort } } : {}),
          ...verbosityKwargs(model, run),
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
    const modelKwargs = {
      ...(carried && include.length ? { include: [...include] } : {}),
      ...verbosityKwargs(model, run),
    };
    return onRoute(
      new ChatOpenAI({
        ...fields,
        useResponsesApi: true,
        ...(carried && route.reasoning.store === false
          ? { zdrEnabled: true }
          : {}),
        ...(Object.keys(modelKwargs).length ? { modelKwargs } : {}),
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
  //
  // GPT's verbosity rides here too, as Chat Completions' own top-level `verbosity` (LangChain's own
  // field, which it writes last), for a GPT model OpenAI serves there (GPT-5.2 and before on a key).
  const verbosity = gptTextVerbosity(run.profile, model);
  return onRoute(
    new ChatCompletionsWithSignatures({
      ...fields,
      configuration: {
        ...(baseURL ? { baseURL } : {}),
        fetch: reasoningTagsFetch(fetch),
      },
      ...(run.effort ? { modelKwargs: { reasoning_effort: run.effort } } : {}),
      ...(verbosity ? { verbosity } : {}),
    }),
    route,
  );
}
