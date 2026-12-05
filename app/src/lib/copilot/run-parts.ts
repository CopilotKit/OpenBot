import type { AbstractAgent } from "@copilotkit/react-core/v2";
import {
  byReference,
  RUN_PARTS_NEEDED,
  sentByReference,
} from "@openbot/shared/run-parts";
import type { QueryClient } from "@tanstack/react-query";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";

/**
 * A run's tools, context and generative UI catalog, sent once and then by their hashes.
 *
 * WHY. Every run carried the same three parts, about 145 KB for a Bot holding every component and
 * its computer, for a few hundred bytes of conversation: on every message, and again on every step
 * of a turn, since each answered tool call starts a run of its own. Joining a conversation sent them
 * too. Where the server takes them by reference (`runPartsByReference`), a run names each part by
 * its hash and carries it only until the server holds it; the server puts every part back before
 * the run goes anywhere, so every Bot, built in or connected over AG-UI, is sent exactly the run it
 * was sent before. See `shared/run-parts.ts` for the form.
 *
 * ON THE REQUEST, NOT THE RUN. The SDK checks a run against AG-UI's schema as it sends it, and the
 * form's `context` is deliberately not one AG-UI takes (so an older server refuses it rather than
 * running it without its parts). So the run is left whole all the way through the SDK, which is
 * also what every subscriber and middleware on the page sees, and only the request's body is
 * changed, by the agent's own `fetch`. It is the body of a run or a join of a conversation
 * (`agent/<id>/run`, `agent/<id>/connect`), on the address the SDK posts each to, whether the run's
 * events come back on the request or over the realtime socket.
 *
 * WHAT THIS PAGE KNOWS. A part counts as held once a request that carried it is answered: the server
 * keeps every part it is given before anything runs. Kept for the page's life, in memory: the first
 * request of a page carries each part, and every one after it the hashes.
 *
 * THE STATE. A run also carries the Bot's state as the last run left it, and a stock LangGraph Bot
 * keeps the run's tools and context there twice: about 520 KB a message. Where the server says
 * `runStateByReference`, the state's large pieces go by hash too, from the first run after the one
 * that left them: this page never changes a Bot's state itself, so the state it holds is the state
 * a run ended on, which the server kept as that run ended. A piece the server doesn't hold after all
 * (a run from before it kept states, a piece gone after 30 days) is refused like any part, and the
 * run goes again carrying it, so it is held from then on.
 *
 * WHEN THE SERVER DISAGREES. A part the server no longer holds is refused before anything runs
 * (409 `RUN_PARTS_NEEDED`), and the request goes again once, carrying every part. Any other 409 (a
 * conversation already answering) goes back to the SDK as it came. A server that refuses the form
 * itself (400: one from before this, behind an answer from a newer one, as in a rolling upgrade) is
 * sent that request whole, and every one after it for the rest of the page.
 */

/** The hashes of the parts the server holds, as far as this page knows. */
const held = new Set<string>();

/** Set once a server refused the by-reference form: from then on, every request goes whole. */
let formRefused = false;

/** The requests whose body is a run: a run, or a join of a conversation. */
const RUN_REQUEST = /\/agent\/[^/]+\/(run|connect)$/;

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Each fetch sending parts by reference, by the fetch it sends with, so wrapping one again gives the
 * same function, and a wrapper is never wrapped again.
 */
const wrappers = new WeakMap<Fetch, Fetch>();
const wrapped = new WeakSet<Fetch>();

/** Why the server refused a request before anything ran, or undefined. */
async function refusalOf(
  response: Response,
): Promise<"needed" | "form" | undefined> {
  if (response.status === 400) return "form";
  if (response.status !== 409) return undefined;
  try {
    const problem = (await response.clone().json()) as { code?: unknown };
    return problem?.code === RUN_PARTS_NEEDED ? "needed" : undefined;
  } catch {
    return undefined;
  }
}

/** The run a request carries, when it is one this can send by reference. */
function runOf(
  url: unknown,
  init: RequestInit | undefined,
): Record<string, unknown> | undefined {
  if (typeof url !== "string" || typeof init?.body !== "string") return;
  if ((init.method ?? "GET").toUpperCase() !== "POST") return;
  if (!RUN_REQUEST.test(new URL(url, "http://openbot.invalid").pathname))
    return;
  try {
    const body = JSON.parse(init.body) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) return;
    return sentByReference(body as Record<string, unknown>)
      ? undefined
      : (body as Record<string, unknown>);
  } catch {
    return;
  }
}

/** `send`, with the runs it posts sent by reference wherever the server says it takes them. */
export function partsByReference(send: Fetch, queries: QueryClient): Fetch {
  if (wrapped.has(send)) return send;
  const existing = wrappers.get(send);
  if (existing) return existing;
  const sending: Fetch = async (url, init) => {
    const run = runOf(url, init);
    const capabilities = queries.getQueryData<DeploymentCapabilities>(
      deploymentKeys.capabilities(),
    );
    const offered = capabilities?.runPartsByReference === true;
    if (!run || !offered || formRefused) return send(url, init);
    // The state this page holds is the state a run ended on, which the server kept as it ended.
    const stateHeld =
      capabilities?.runStateByReference === true ? () => true : undefined;
    const post = async (whole: boolean) => {
      const { body, carried } = await byReference(
        run,
        (hash) => held.has(hash),
        { whole, ...(stateHeld ? { stateHeld } : {}) },
      );
      const response = await send(url, { ...init, body: JSON.stringify(body) });
      if (response.ok) for (const hash of carried) held.add(hash);
      return response;
    };
    const response = await post(false);
    if (response.ok) return response;
    const refusal = await refusalOf(response);
    if (refusal === "needed") {
      held.clear();
      return post(true);
    }
    if (refusal === "form") {
      formRefused = true;
      return send(url, init);
    }
    return response;
  };
  wrapped.add(sending);
  wrappers.set(send, sending);
  return sending;
}

/** The agents already given this. */
const given = new WeakSet<AbstractAgent>();

/**
 * Send this agent's runs with their parts by reference, wherever the server says it takes them.
 * Given once per agent, beside its offer (`offerItsOwnTools`).
 *
 * AS THE AGENT'S `fetch`, HOWEVER OFTEN IT IS SET. The SDK sets an agent's `fetch` to its own
 * runtime fetch whenever it registers the agent again, so wrapping the value once was undone at the
 * next registration. Whatever `fetch` the agent is given is wrapped as it is set. A copy of the
 * agent is made with the agent's `fetch`, so it starts wrapped too, and is given this itself as its
 * turn starts (`BotOffers`).
 */
export function sendPartsByReference(
  agent: AbstractAgent,
  queries: QueryClient,
): void {
  if (given.has(agent)) return;
  given.add(agent);
  const wrap = (send: unknown) =>
    typeof send === "function"
      ? partsByReference(send as Fetch, queries)
      : send;
  let current = wrap((agent as unknown as { fetch?: unknown }).fetch);
  Object.defineProperty(agent, "fetch", {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (send: unknown) => {
      current = wrap(send);
    },
  });
}

/** For tests: forget what this page knows, as a fresh page would. */
export function forgetHeldRunParts(): void {
  held.clear();
  formRefused = false;
}
