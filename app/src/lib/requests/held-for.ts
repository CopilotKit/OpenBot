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
 */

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
  if (!problem || problem.code !== "REQUEST_WAITING") return null;
  return heldForSent(problem);
}
