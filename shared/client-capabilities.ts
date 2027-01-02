/**
 * What an app says it understands, so the server answers it in shapes it can read.
 *
 * A newer server can answer in a shape an older app doesn't know. Gated on the app's version, that
 * depends on releases going out in order, and on a constant nobody forgets to move. So an app says,
 * on every request, which answers it understands: `OpenBot-Capabilities: <token> <token>`, lowercase
 * tokens separated by spaces. A server sends a newer shape only to a request naming its token, and
 * the shape before it to everything else. A token a server doesn't know means nothing to it.
 *
 * A browser can't set a header on a WebSocket, so the conversation events socket takes the same list
 * in its `capabilities` query parameter.
 *
 * The web app and the server read this file. Documented in api/openapi/common.yaml.
 */

/** The request header an app lists what it understands in. */
export const CAPABILITIES_HEADER = "OpenBot-Capabilities";

/** The conversation events socket's query parameter for the same list. */
export const CAPABILITIES_QUERY = "capabilities";

/**
 * A computer step the server has already run, or is running, is answered as such: `taken` from
 * runComputerStep, and COMPUTER_STEP_RUNNING or COMPUTER_STEP_OUTCOME_UNKNOWN from a direct computer
 * call that names its step. Without it, a request is answered as it was before these existed.
 */
export const COMPUTER_STEP_TAKEN = "computer-step-taken";

/**
 * A conversation's work can name the person's own turn, which the server is carrying on with no
 * page open (`turn`). Without it, a request or socket is sent work without it.
 */
export const CONVERSATION_WORK_TURN = "conversation-work-turn";

/**
 * The conversation events socket may send `dataChanged`: a hint that something the person sees
 * outside their conversations changed. Without it, a socket is sent no `dataChanged`, because
 * releases up to v0.0.7 read every message on that socket as a conversation's activity. The socket's
 * alone: no REST answer reads it.
 */
export const DATA_CHANGED = "data-changed";

/**
 * The conversation events socket may send `artifactActivity`: what changed on an artifact the person
 * has open (its comments, who else has it open, a page's shared data). Without it, a socket is sent
 * none, since an older app would read one as a conversation's activity. The socket's alone.
 */
export const ARTIFACT_ACTIVITY = "artifact-activity";

/**
 * Shared conversations may be sent: a list holds them marked shared, one is read by its id as shared,
 * and the conversation events socket says when one changes. Without it, one with two or more Bots is
 * answered as the group conversation it would be and one with a single Bot is not listed or found,
 * because releases before it tell a group from a one-to-one conversation by counting its Bots and run
 * a one-to-one turn from the browser as the person. An app names it only once it draws them.
 */
export const SHARED_CONVERSATIONS = "shared-conversations";

/**
 * OpenBot Mobile can open an address in the system browser with a request header, so connecting an app
 * may be answered with a `browserTicket` for it to open. Without it, only the app's sign-in address is
 * answered: Android and older iPhones can't send the header.
 */
export const BROWSER_TICKET = "browser-ticket";

/**
 * A message that only agrees ("yes", shared/affirmation-words.ts), sent where a request waits on the
 * person, is held: not posted, no run started, nothing closed, and the send is answered with the
 * request's id (sendConversationMessage's `heldFor`; a run, with the problem REQUEST_WAITING), so the
 * app brings that request's card forward and keeps the words in the box. Without it, such a message
 * is sent as any other, since an app with no card to bring forward would lose the words.
 */
export const REQUEST_HELD = "request-held";

/**
 * The conversation events socket's messages carry a `cursor`, it is sent `conversationCursor`, and it
 * may be opened with `resumeFrom` to be sent again what the app missed while it was closed. Without
 * it, a socket is sent what it was before and never resumes. The socket's alone.
 */
export const RESUME_CURSOR = "resume-cursor";

/** The conversation events socket's query parameter naming the cursor to pick up from. */
export const RESUME_FROM_QUERY = "resumeFrom";

/** Every token this release knows, for a server reading a request. */
export const KNOWN_CAPABILITIES: readonly string[] = [
  COMPUTER_STEP_TAKEN,
  CONVERSATION_WORK_TURN,
  DATA_CHANGED,
  ARTIFACT_ACTIVITY,
  SHARED_CONVERSATIONS,
  BROWSER_TICKET,
  REQUEST_HELD,
  RESUME_CURSOR,
];

/** The most tokens read from one value: a list longer than this is cut, never refused. */
const MOST = 32;

/** The tokens a header or query value names, lowercased, each once, in the order written. */
export function parseCapabilities(
  value: string | null | undefined,
): ReadonlySet<string> {
  const tokens = new Set<string>();
  if (!value?.trim()) return tokens;
  for (const token of value.trim().split(/\s+/).slice(0, MOST)) {
    const lower = token.toLowerCase();
    if (/^[a-z0-9][a-z0-9-]{0,63}$/.test(lower)) tokens.add(lower);
  }
  return tokens;
}

/** Whether a header or query value names `token`. */
export function hasCapability(
  value: string | null | undefined,
  token: string,
): boolean {
  return parseCapabilities(value).has(token.toLowerCase());
}

/** A list of tokens as a header or query value. */
export function capabilitiesValue(tokens: readonly string[]): string {
  return tokens.join(" ");
}
