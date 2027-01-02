import type { AbstractAgent } from "@copilotkit/react-core/v2";
import {
  byReference,
  RUN_PARTS_NEEDED,
  sentByReference,
} from "@openbot/shared/run-parts";
import type { QueryClient } from "@tanstack/react-query";
import { runLeaving } from "@/lib/channels/unsent-record";
import { takeFirstRunAnswer } from "@/lib/copilot/first-run";
import { afterCutResults, hasSettled } from "@/lib/copilot/live-window";
import {
  HISTORY_READ_CEILING_MS,
  readEveryPage,
  readThreadMessages,
} from "@/lib/copilot/thread-messages";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { keptByThePage } from "@/lib/page-memory";

/**
 * THE HISTORY. A conversation read a page at a time (`thread-messages.ts`) holds only its newest
 * messages, and the older pages the person scrolled back to. Its runs carry only those, and say so
 * (`openbotRunParts.history`, `{ before: <the first message's id> }`), so the server puts every stored
 * message before it back in front and each Bot is sent the whole conversation, as before. Only a
 * conversation that says it holds part of its history ({@link holdPartOfHistory}) is sent that way,
 * and only where the server says `runHistoryByReference`.
 *
 * A RUN THAT CARRIES PART OF ITS CONVERSATION NEVER GOES ANYWHERE AS THOUGH THAT WERE ALL OF IT. A
 * server that can't put the rest back (one that doesn't hold the first message, or one from before
 * this, which refuses the form) is sent the run again only once this page has read the whole history
 * and put it in front: a Bot sent the newest page alone would answer without the rest of the
 * conversation, and one that ends its run with a snapshot of the conversation would leave the store
 * holding only that page.
 */
/**
 * By thread, whoever on this page holds only part of that conversation's history: one per screen,
 * so a screen closing as another opens on the same conversation never speaks for the other.
 */
const partOfHistory = new Map<string, Set<object>>();

/**
 * Say whether the conversation in `threadId`, as the screen `holder` holds it, is only part of its
 * history (its newest messages, not back to the first), so its runs leave the rest for the server to
 * put back.
 */
export function holdPartOfHistory(
  threadId: string,
  partial: boolean,
  holder: object,
): void {
  const holders = partOfHistory.get(threadId) ?? new Set<object>();
  if (partial) holders.add(holder);
  else holders.delete(holder);
  if (holders.size > 0) partOfHistory.set(threadId, holders);
  else partOfHistory.delete(threadId);
}

/** The run's own requests, never a join: a join's messages are not run, and nothing fills them. */
const RUN_ONLY = /\/agent\/([^/]+)\/run$/;

/**
 * The run with every message of its conversation: the stored messages before the first one it
 * carries, then the ones it carries. Undefined when the history can't be read.
 *
 * `paged`: the server reads a conversation a page at a time (`runHistoryByReference`), so the
 * history is read that way too ({@link readEveryPage}), and the server never reads and parses the
 * whole thread for one answer. A server that doesn't page is asked for it whole, as before.
 */
async function withWholeHistory(
  url: string,
  run: Record<string, unknown>,
  paged: boolean,
): Promise<Record<string, unknown> | undefined> {
  const agentId = RUN_ONLY.exec(
    new URL(url, "http://openbot.invalid").pathname,
  )?.[1];
  const messages = run.messages;
  if (
    agentId === undefined ||
    typeof run.threadId !== "string" ||
    !Array.isArray(messages)
  )
    return undefined;
  const stored = paged
    ? await readEveryPage(run.threadId, decodeURIComponent(agentId))
    : await readThreadMessages(
        run.threadId,
        decodeURIComponent(agentId),
        // whole conversation: a server that doesn't page answers all of it to any read, and a run it can't put the history back for must carry every message.
        { deadlineMs: HISTORY_READ_CEILING_MS },
      );
  if (stored.availability !== "ready") return undefined;
  const carried = new Set(
    messages.map((message) => (message as { id?: unknown })?.id),
  );
  const first = (messages[0] as { id?: unknown } | undefined)?.id;
  const at = stored.messages.findIndex((message) => message.id === first);
  const older = (
    at === -1 ? stored.messages : stored.messages.slice(0, at)
  ).filter((message) => !carried.has(message.id));
  return { ...run, messages: [...older, ...messages] };
}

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

/**
 * The id of a run's first message, when the run carries only part of its conversation: a run (not a
 * join) in a conversation that holds part of its history. Undefined otherwise.
 */
function partialHistoryOf(
  url: unknown,
  run: Record<string, unknown> | undefined,
): string | undefined {
  if (!run || typeof url !== "string") return undefined;
  if (!RUN_ONLY.test(new URL(url, "http://openbot.invalid").pathname))
    return undefined;
  // Part of it read a page at a time, or its older steps settled off the agent (`live-window.ts`).
  if (
    typeof run.threadId !== "string" ||
    !(partOfHistory.has(run.threadId) || hasSettled(run.threadId))
  )
    return undefined;
  const first = Array.isArray(run.messages)
    ? (run.messages[0] as { id?: unknown } | undefined)
    : undefined;
  return typeof first?.id === "string" && first.id !== ""
    ? first.id
    : undefined;
}

/**
 * A run of a conversation that holds results this page cut short, from just after the last of them,
 * and the first message it then carries; undefined for a run that carries none, and for a join.
 */
function withoutCutResults(
  url: unknown,
  run: Record<string, unknown> | undefined,
): { run: Record<string, unknown>; historyBefore: string } | undefined {
  if (!run || typeof url !== "string") return undefined;
  if (!RUN_ONLY.test(new URL(url, "http://openbot.invalid").pathname))
    return undefined;
  if (typeof run.threadId !== "string" || !Array.isArray(run.messages))
    return undefined;
  const from = afterCutResults(run.threadId, run.messages);
  if (from === undefined) return undefined;
  const messages = run.messages.slice(from);
  const first = (messages[0] as { id?: unknown } | undefined)?.id;
  if (typeof first !== "string" || first === "") return undefined;
  return { run: { ...run, messages }, historyBefore: first };
}

/** `send`, with the runs it posts sent by reference wherever the server says it takes them. */
export function partsByReference(send: Fetch, queries: QueryClient): Fetch {
  if (wrapped.has(send)) return send;
  const existing = wrappers.get(send);
  if (existing) return existing;
  const sending: Fetch = async (url, init) => {
    /*
     * A RUN NEVER CARRIES A RESULT THIS PAGE CUT SHORT (`live-window.ts`): it starts just after the
     * last one, and the server puts every stored message before it back in front, whole.
     */
    const asked = runOf(url, init);
    // The run is built and its request going now: a send watched for a stall stands here.
    if (
      asked &&
      typeof url === "string" &&
      RUN_ONLY.test(pathOf(url)) &&
      typeof asked.threadId === "string"
    )
      runLeaving(asked.threadId);
    /*
     * A CONVERSATION'S FIRST RUN, ALREADY STARTED WITH THE CONVERSATION (`first-run.ts`): answered
     * with what the server answered it, once, so the SDK joins the run going. A part the server
     * didn't hold, or a form it refused, goes on as any run so refused does: sent again, whole.
     */
    const first =
      asked && typeof url === "string" && RUN_ONLY.test(pathOf(url))
        ? takeFirstRunAnswer(asked)
        : undefined;
    if (first) {
      const answered = answerOf(first);
      if (answered.ok) {
        for (const hash of first.carried) held.add(hash);
        return answered;
      }
      const refused = await refusalOf(answered);
      if (refused === "needed") held.clear();
      else if (refused === "form") formRefused = true;
      else return answered;
    }
    const fromCut = withoutCutResults(url, asked);
    const run = fromCut?.run ?? asked;
    const request: RequestInit | undefined = fromCut
      ? { ...init, body: JSON.stringify(fromCut.run) }
      : init;
    const capabilities = queries.getQueryData<DeploymentCapabilities>(
      deploymentKeys.capabilities(),
    );
    const offered = capabilities?.runPartsByReference === true;
    const historyTaken = capabilities?.runHistoryByReference === true;
    // Part of its conversation, and the first message to put the rest back in front of.
    const historyBefore = fromCut?.historyBefore ?? partialHistoryOf(url, run);
    /*
     * A run carrying part of its conversation, to a server that can't put the rest back, goes with
     * the whole history this page reads first, or not at all (see `partOfHistory`).
     */
    const sendWhole = async (): Promise<Response> => {
      if (!run || historyBefore === undefined) return send(url, request);
      const whole = await withWholeHistory(url, run, historyTaken);
      if (!whole)
        throw new Error(
          "This conversation's history couldn't be read. Try again in a moment.",
        );
      return send(url, { ...request, body: JSON.stringify(whole) });
    };
    if (!run || !offered || formRefused) return sendWhole();
    // The state this page holds is the state a run ended on, which the server kept as it ended.
    const stateHeld =
      capabilities?.runStateByReference === true ? () => true : undefined;
    if (historyBefore !== undefined && !historyTaken) return sendWhole();
    const post = async (whole: boolean, input = run) => {
      const { body, carried } = await byReference(
        input,
        (hash) => held.has(hash),
        {
          whole,
          ...(stateHeld ? { stateHeld } : {}),
          ...(input === run && historyBefore !== undefined
            ? { historyBefore }
            : {}),
        },
      );
      const response = await send(url, {
        ...request,
        body: JSON.stringify(body),
      });
      if (response.ok) for (const hash of carried) held.add(hash);
      return response;
    };
    const response = await post(false);
    if (response.ok) return response;
    const refusal = await refusalOf(response);
    if (refusal === "needed") {
      held.clear();
      /*
       * Sent again with every part: the server said it doesn't hold something the run named, and
       * which it was isn't said.
       *
       * THE HISTORY STAYS BY REFERENCE ON THAT FIRST TRY. The server reads a run's older history only
       * once it holds every other part (`fillRunParts`), so a run refused for a part it no longer
       * held (one gone after 30 days, say) goes through once that part is carried. It used to read
       * the conversation's whole history here too, every time: a long conversation read whole,
       * by a server that pages, for a tool list it had let go. Only a run refused again, with every
       * part carried, is refused for its history (the store doesn't hold its first message), and
       * goes with every message.
       */
      const again = await post(true);
      if (historyBefore === undefined || again.ok) return again;
      if ((await refusalOf(again)) !== "needed") return again;
      const whole = await withWholeHistory(url, run, historyTaken);
      if (!whole)
        throw new Error(
          "This conversation's history couldn't be read. Try again in a moment.",
        );
      return post(true, whole);
    }
    if (refusal === "form") {
      formRefused = true;
      return sendWhole();
    }
    return response;
  };
  wrapped.add(sending);
  wrappers.set(send, sending);
  return sending;
}

function pathOf(url: string): string {
  return new URL(url, "http://openbot.invalid").pathname;
}

/** The runtime's answer to a run, as the server handed it back with the conversation. */
function answerOf(first: { status: number; body: unknown }): Response {
  return new Response(JSON.stringify(first.body ?? null), {
    status: first.status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * A conversation's first run in the form its run request would carry it (`first-run.ts`): its parts
 * by reference where the server takes them, and whole otherwise, with the hashes it carries.
 */
export async function firstRunBody(
  run: Record<string, unknown>,
  queries: QueryClient,
): Promise<{ body: Record<string, unknown>; carried: string[] }> {
  const capabilities = queries.getQueryData<DeploymentCapabilities>(
    deploymentKeys.capabilities(),
  );
  if (capabilities?.runPartsByReference !== true || formRefused)
    return { body: run, carried: [] };
  const { body, carried } = await byReference(run, (hash) => held.has(hash), {
    whole: false,
    ...(capabilities.runStateByReference === true
      ? { stateHeld: () => true }
      : {}),
  });
  return { body, carried: [...carried] };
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
  partOfHistory.clear();
}
keptByThePage(forgetHeldRunParts);
