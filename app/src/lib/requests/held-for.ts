/**
 * A MESSAGE THE SERVER HELD FOR A REQUEST, NOT SENT (the design's R50).
 *
 * While a Bot waits on the person here (a question, an approval, a connected Bot's own interrupt), a
 * message that only agrees ("yes", "ok", "yes please": shared/affirmation-words.ts) is held by the
 * server: it posts nothing, starts no run, closes nothing, and names the request. This app names
 * `request-held` (lib/client.ts), so the server answers so, and the app follows the answer: the
 * request comes forward in the dock, the words stay in the box, and a screen reader hears what still
 * waits. Only the card's own control answers or grants.
 *
 * The two ways a message goes answer it differently. Sent through the API (a group's message), the
 * answer is `heldFor` beside `queued: false`. Run through the chat runtime (a one-Bot conversation),
 * the run is refused with the problem `REQUEST_WAITING`, carrying the same `heldFor`, which
 * reaches the page as the runtime's client reports a refused request: the error's `payload` over the
 * plain event stream, or `REST run request failed: <body>` through Intelligence.
 *
 * THE PAGE HOLDS IT TOO, BEFORE ANYTHING IS SENT OR QUEUED (`heldOnThePage`). FOUND ON STAGING (1 Jan
 * 2027): with an approval waiting, the Bot's run is still going, so the message box took its busy way
 * and queued "yes" on the page, where the server never saw it; the approval was decided, the queue
 * drained, and "yes" posted as a message the Bot answered. So the page asks the server's own rule
 * (shared/affirmation-words.ts) of the requests it lists in the conversation, in every way a message
 * leaves: typed and sent, typed while the Bot works, and drained from the queue. The server's hold
 * stays behind it, for a request the page hasn't read yet.
 */
import type { AgentStateMutation } from "@ag-ui/client";
import { isBareAffirmation } from "@openbot/shared/affirmation-words";

/** The request a message was held for: its id and its kind (BotRequestKind). */
export type HeldFor = { requestId: string; kind: string };

/**
 * Thrown by a send the server held, so everything upstream that keeps the words in the box does, and
 * nothing says it failed: it didn't, it waits on the card.
 */
export class HeldForRequestError extends Error {
  readonly held: HeldFor;
  constructor(held: HeldFor) {
    super("Your Bot is waiting on you. Answer on its card.");
    this.name = "HeldForRequestError";
    this.held = held;
  }
}

/** The request the API's answer to a send says the message was held for, or null when it went. */
export function heldForSent(
  answer: { heldFor?: { requestId?: unknown; kind?: unknown } | null } | null,
): HeldFor | null {
  const held = answer?.heldFor;
  if (!held || typeof held.requestId !== "string" || !held.requestId)
    return null;
  return {
    requestId: held.requestId,
    kind: typeof held.kind === "string" ? held.kind : "question",
  };
}

const REST_REQUEST_FAILED = /^REST \w+ request failed\b:?\s*/;
const HTTP_FAILED = /^HTTP \d+:\s*/;

/** The problem a refused runtime request carried, parsed, whichever way it travelled. */
function problemOf(reported: unknown): unknown {
  if (typeof reported === "object" && reported !== null) {
    const { payload, code } = reported as Record<string, unknown>;
    if (typeof payload === "object" && payload !== null) return payload;
    if (code === "REQUEST_WAITING") return reported;
  }
  const said =
    reported instanceof Error
      ? reported.message
      : typeof reported === "string"
        ? reported
        : typeof reported === "object" && reported !== null
          ? String((reported as { message?: unknown }).message ?? "")
          : "";
  const trimmed = said.trim();
  const match = REST_REQUEST_FAILED.exec(trimmed) ?? HTTP_FAILED.exec(trimmed);
  if (!match) return null;
  try {
    return JSON.parse(trimmed.slice(match[0].length));
  } catch {
    return null;
  }
}

/** The request a refused run was held for (the problem `REQUEST_WAITING`), or null for any other. */
export function heldForRun(reported: unknown): HeldFor | null {
  const problem = problemOf(reported) as {
    code?: unknown;
    heldFor?: { requestId?: unknown; kind?: unknown } | null;
  } | null;
  if (problem?.code !== "REQUEST_WAITING") return null;
  return heldForSent(problem);
}

/** A request as the page lists it, as much of it as the hold reads. */
type Listed = {
  id: string;
  kind: string;
  conversationId: string | null;
  state: string;
  later: unknown;
};

/**
 * The request a message about to leave this page is held for, by the server's rule (server:
 * requests/held-send.ts): words that only agree, with nothing else on the message (a file or a `/`
 * skill says more), while a request waits on the person in this conversation. The one the person
 * hasn't saved for Later first, else the first listed, as the server picks. Null: it goes.
 */
export function heldOnThePage(
  message: {
    text: string;
    attachments: readonly unknown[];
    commandIds: readonly string[];
  },
  requests: readonly Listed[],
  conversationId: string,
): HeldFor | null {
  if (message.attachments.length > 0 || message.commandIds.length > 0)
    return null;
  if (!isBareAffirmation(message.text)) return null;
  // Only one still open here: a closed one ("Closed when the conversation went on") waits on nobody.
  const here = requests.filter(
    (request) =>
      request.state === "open" && request.conversationId === conversationId,
  );
  const waiting = here.find((request) => !request.later) ?? here[0];
  return waiting ? { requestId: waiting.id, kind: waiting.kind } : null;
}

/**
 * What a run subscriber's `onRunFailed` answers for a run the server held for a request, so AG-UI's
 * client never logs it as "Agent execution failed": `stopPropagation`, which its `onError` reads
 * (`@ag-ui/client` 1.0.8) though `onRunFailed`'s type leaves it out. It stops that subscriber call
 * alone; the run settles as any failed run does.
 */
export const HELD_QUIETLY: AgentStateMutation = { stopPropagation: true };

/**
 * Whether CopilotKit's report of an error is a run the server held for a request: an expected
 * outcome, which the page answers (the words in the box, the request forward), never an error to log.
 */
export function heldRunReport(report: {
  error?: unknown;
  context?: Record<string, unknown>;
}): boolean {
  return (
    heldForRun(report.error) !== null ||
    heldForRun(report.context?.event) !== null
  );
}
