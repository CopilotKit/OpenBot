/**
 * WHICH OPENAI-WIRE API A BOT CALLS A MODEL ON, AND HOW: BY THE MODEL, AND BY THE ROUTE'S OWN WIRE.
 *
 * Two facts decide it, one rule for every engine in TypeScript (this file) and in Python
 * (`openai_api` in `model_providers.py`):
 * - THE MODEL: an OpenAI model that takes tools only on the Responses API (`requiresResponsesApi`),
 *   whatever address serves it, since a gateway in front of OpenAI can't say.
 * - THE ROUTE (`routeFor`, model-call-policy.json): a provider whose own row says its wire is the
 *   Responses API, and that is not OpenAI. Today that is xAI: it lists Chat Completions as
 *   deprecated, "strictly worse performance than the Responses API", and Chat Completions has no
 *   field for a Grok model's encrypted reasoning, so every multi-turn or tool-calling conversation
 *   sent there throws the model's earlier thinking away and returns 200
 *   (docs.grok.com, Chat Completions (legacy) and Troubleshooting reasoning, read 2026-12-11).
 *
 * OpenAI's own rows also say Responses. Which OpenAI models move off Chat Completions is decided
 * with the OpenAI route's own change; until then an OpenAI model follows the model's rule alone.
 *
 * ON A ROUTE THE TABLE MOVED TO RESPONSES, THE CALL IS STATELESS, AS THE ROW SAYS: nothing stored at
 * the provider (`store: false`), the conversation kept here, and the encrypted reasoning asked for
 * on every request (`include`) so it can be given back on the next step and turn. xAI: "Add
 * `include: ["reasoning.encrypted_content"]` to every request of a conversation whose history you
 * keep yourself, starting with the first" (Troubleshooting reasoning, read 2026-12-11). Codex keeps
 * its requests the same way, "fully stateless" (openai.com, Unrolling the Codex agent loop).
 */
import {
  type RoutePolicy,
  type RouteQuestion,
  routeFor,
} from "./model-call-policy";
import { requiresResponsesApi } from "./model-providers";

export type OpenAIApi = "responses" | "chat";

/** Whether the route's own row moved its calls to the Responses API (not OpenAI's, see above). */
export function responsesByRoute(route: RoutePolicy): boolean {
  return route.wire === "openai.responses" && route.provider !== "openai";
}

/**
 * `responses` or `chat` for this model on this route. An operator's `COPILOTKIT_OPENAI_API` (`chat`
 * or `responses`) is the caller's to apply before this, as it decides for every model.
 */
export function openAIApiOn(model: string, route: RoutePolicy): OpenAIApi {
  return requiresResponsesApi(model) || responsesByRoute(route)
    ? "responses"
    : "chat";
}

/** The route a call on an OpenAI-wire address takes, read from the table. */
export function openAIWireRoute(question: RouteQuestion): RoutePolicy {
  return routeFor({ provider: "openai", ...question });
}

/**
 * What a stateless request on this route carries beside its input: `store: false` and the
 * reasoning it asks back, from the row. Empty where the row stores nothing of its own to say.
 */
export function statelessFields(route: RoutePolicy): {
  store?: false;
  include?: readonly string[];
} {
  if (route.reasoning.store !== false) return {};
  return {
    store: false,
    ...(route.reasoning.include?.length
      ? { include: route.reasoning.include }
      : {}),
  };
}
