/**
 * Written by scripts/generate-mobile-shared.ts from shared/unsent-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A MESSAGE THAT WASN'T SENT, SAID THE SAME WAY BY EVERY SEND, in the web app and on the phone.
 *
 * Every way a person's message goes (a Bot's main chat, a subthread, a group, Home, a reply in the
 * dock, OpenBot Mobile's chats) says a send that failed through this one rule, so the same failure
 * reads the same wherever it happened:
 *
 * - nothing answered (no connection, or OpenBot not there, or only something in front of it: a
 *   gateway's page or bare status, {@link openBotAnswered}): {@link UNREACHED_NOT_SENT}, or in
 *   OpenBot Desktop {@link UNREACHED_NOT_SENT_DESKTOP};
 * - OpenBot answered and refused with a sentence of its own for the person (a problem's `detail` on
 *   a refusal of the request, or on one for now, 503): that sentence, never a status;
 * - OpenBot answered with nothing to say, or failed itself (a server error, 500, or a gateway's, 502
 *   and 504, whatever words came with it): {@link NOT_SENT}.
 *
 * An answer to a Bot's request or question (approve or deny, a choice, a file, a reply) is said by
 * the same rule in its own words ({@link ANSWER_NOT_SENT}, {@link ANSWER_UNREACHED}): `what` says
 * which. One sentence for each kind of failure, whichever screen, app or window it happened in.
 *
 * A refusal for good (one the same words can only meet again) and a hold (too many requests, said
 * calmly with its wait) are each app's own to draw around this; the sentence is still the server's.
 *
 * SEEN IN REAL USE: a Bot's main chat said "OpenBot's backend couldn't start this
 * turn..." for a run the server refused 503 with its own sentence, while a group and Home said the
 * sentence. And Home said "Couldn't reach OpenBot. Check your connection and try again." where a
 * chat said "OpenBot couldn't reach its backend, so your message wasn't sent..." for the same
 * failure. Then a server error said "Something went wrong, so your message wasn't sent..." in a
 * Bot's main chat and "Your message wasn't sent. Try again." in Home and a group: the chat's map of
 * failure words kept a sentence of its own for it. Each screen had its own words.
 *
 * Said in the web app (app/src/lib/channels/unsent.ts, and the chat's map of failure words,
 * app/src/lib/copilot/failure-words.ts, which names these and keeps none of its own for them) and on
 * the phone (its copy in mobile/src/shared-copy/, written by `bun run mobile:shared`). It imports
 * nothing, so the phone's copy is this file word for word. app/tests/send-fails-same-words.test.ts
 * reads the words every screen draws for each kind of failure and fails on two that differ.
 */

/**
 * Said when OpenBot answered a send and said nothing the person can use: it failed itself. As
 * ChatGPT ("Something went wrong") and Claude ("Your previous message wasn't sent") say a send the
 * service failed, with the one next step.
 */
export const NOT_SENT =
  "Something went wrong, so your message wasn't sent. Try again, or ask an admin if it keeps happening.";

/** {@link NOT_SENT}, for an answer to a Bot's request or question. */
export const ANSWER_NOT_SENT =
  "Something went wrong, so your answer wasn't sent. Try again, or ask an admin if it keeps happening.";

/**
 * Where the person is sending from: OpenBot Desktop's window, a browser tab (the web app, on a
 * computer or a phone), or OpenBot Mobile. Only what the person can do about a send nothing answered
 * differs between them.
 */
export type SendSurface = "desktop" | "browser" | "phone";

/**
 * Said when nothing answered a send at all, in a browser or on OpenBot Mobile: the connection is the
 * one thing there to check. As ChatGPT ("A network error occurred.") and Claude name the connection
 * for a send that went nowhere, with a retry, and never ask a web user to restart anything.
 *
 * SEEN IN REAL USE: a browser tab said "Try again, or quit and reopen OpenBot.", where
 * there is nothing to quit.
 */
export const UNREACHED_NOT_SENT =
  "Couldn't reach OpenBot, so your message wasn't sent. Check your connection and try again.";

/**
 * Said when nothing answered a send in OpenBot Desktop, whose OpenBot may be the one that stopped:
 * quitting and reopening the app starts it again.
 */
export const UNREACHED_NOT_SENT_DESKTOP =
  "Couldn't reach OpenBot, so your message wasn't sent. Try again, or quit and reopen OpenBot.";

/** {@link UNREACHED_NOT_SENT}, for an answer to a Bot's request or question. */
export const ANSWER_UNREACHED =
  "Couldn't reach OpenBot, so your answer wasn't sent. Check your connection and try again.";

/** {@link UNREACHED_NOT_SENT_DESKTOP}, for an answer to a Bot's request or question. */
export const ANSWER_UNREACHED_DESKTOP =
  "Couldn't reach OpenBot, so your answer wasn't sent. Try again, or quit and reopen OpenBot.";

/** What didn't go: the person's message, or their answer to a Bot's request or question. */
export type Unsendable = "message" | "answer";

/** The sentence for a send nothing answered, where the person is. */
export function unreachedNotSent(
  surface: SendSurface,
  what: Unsendable,
): string {
  if (what === "answer")
    return surface === "desktop" ? ANSWER_UNREACHED_DESKTOP : ANSWER_UNREACHED;
  return surface === "desktop"
    ? UNREACHED_NOT_SENT_DESKTOP
    : UNREACHED_NOT_SENT;
}

/**
 * Whether OpenBot itself answered a request, given the answer's status and its body as parsed JSON
 * (null when it wasn't JSON). OpenBot answers in JSON, its refusals and its faults alike. A server
 * error with no JSON of OpenBot's (a gateway's or proxy's page, a bare status) is something in front
 * of OpenBot answering in its place: OpenBot wasn't reached, as a Bot's main chat has always said it.
 *
 * SEEN IN REAL USE: a gateway's bare 503 said "Couldn't reach OpenBot..." in a Bot's main chat and
 * "Your message wasn't sent..." on the phone and in Home.
 */
export function openBotAnswered(status: number, body: unknown): boolean {
  if (typeof body === "object" && body !== null && !Array.isArray(body))
    return true;
  return status < 500;
}

/** A send that failed, as far as the rule needs to know it. */
export type UnsentFailure = {
  /** Whether OpenBot answered at all ({@link openBotAnswered}). */
  readonly reached: boolean;
  /** The answer's status, when it answered. */
  readonly status?: number;
  /** The sentence the server wrote for the person, when it wrote one (a problem's `detail`). */
  readonly said?: string;
};

/**
 * Whether an answer with this status carries the server's sentence for the person: a refusal of the
 * request (4xx) or a refusal for now (503). Never a sign-in's refusal (401), which has its own way
 * on, and never a server error or a gateway's (any other 5xx): those are OpenBot failing, and their
 * words ("Couldn't start the run.") say nothing of the message, which wasn't sent.
 *
 * FOUND ON THE FUSE (desktop-problems.test.ts): a Bot's first run refused 500 with a problem reading
 * "Couldn't start the run." said that in place of the message not being sent.
 */
export function saysServerSentence(status: number | undefined): boolean {
  if (status === 401) return false;
  return status === undefined || status < 500 || status === 503;
}

/**
 * The sentence a send that failed says. Where the person is, and what didn't go, have no default:
 * every send names them, so no screen can say Desktop's words in a browser, a browser's in Desktop,
 * or a message's for an answer.
 */
export function unsentSentence(
  failure: UnsentFailure,
  surface: SendSurface,
  what: Unsendable,
): string {
  if (!failure.reached) return unreachedNotSent(surface, what);
  const said = failure.said?.trim();
  if (said && saysServerSentence(failure.status)) return said;
  return what === "answer" ? ANSWER_NOT_SENT : NOT_SENT;
}

/**
 * AND THE WORDS GO BACK IN THE BOX, by one rule in the web app and on the phone: ahead of anything
 * typed while the send was out, never over it, and once. Whether `typed` already begins with the
 * failed message's words, which then go in no second time.
 */
export function beginsWithWords(typed: string, failed: string): boolean {
  const words = failed.trim();
  return words !== "" && typed.trimStart().startsWith(words);
}

/** The box's words once a failed send's words are back: `failed` ahead of `typed`, once. */
export function wordsBackAhead(
  failed: string,
  typed: string,
  between = " ",
): string {
  if (!failed.trim()) return typed;
  if (!typed.trim()) return failed;
  if (beginsWithWords(typed, failed)) return typed;
  return `${failed}${between}${typed}`;
}

/**
 * A PRESS THAT FAILED, SAID BY THE SAME RULE AS A SEND. Every button that asks OpenBot to do
 * something (Connect, Give it, Save, Remove, Dismiss, Invite, in the web app, OpenBot Desktop and
 * OpenBot Mobile) says its failure through {@link pressSentence}:
 *
 * - nothing answered: {@link UNREACHED_NOT_DONE}, or in OpenBot Desktop
 *   {@link UNREACHED_NOT_DONE_DESKTOP};
 * - OpenBot refused with a sentence of its own for the person (4xx, or 503), or passed on an outside
 *   service's refusal of the press in its own sentence (502: "Composio would not take this
 *   deployment's key."): that sentence;
 * - OpenBot failed itself (a server error, 500; a timeout, 504; a sign-in's refusal, 401) or said
 *   nothing: the press's own sentence where it has one ("Couldn't save the Bot. Try again."), else
 *   {@link NOT_DONE}. Never the server's text for its own failure, which names its internals.
 *
 * Only 502 differs from a send ({@link saysServerSentence}): a press reaches outside services (a
 * connector's vendor, a directory) that a send never does, and their refusal is the person's to act
 * on. A proxy's own 502 carries no sentence of OpenBot's, so it says the press's own words.
 *
 * As Claude, ChatGPT and Gemini do: a failure of theirs says "Something went wrong" with a way to try
 * again, and a lost connection names the connection, never a server's own error text.
 */

/** Whether a press's failure with this status carries the server's sentence for the person. */
export function pressSaysServerSentence(status: number | undefined): boolean {
  return saysServerSentence(status) || status === 502;
}

/** Said when OpenBot failed a press and the press has no sentence of its own. */
export const NOT_DONE = "Something went wrong. Try again in a moment.";

/** Said when nothing answered a press, in a browser or on OpenBot Mobile. */
export const UNREACHED_NOT_DONE =
  "Couldn't reach OpenBot. Check your connection and try again.";

/** Said when nothing answered a press in OpenBot Desktop, whose OpenBot may be the one that stopped. */
export const UNREACHED_NOT_DONE_DESKTOP =
  "Couldn't reach OpenBot. Try again, or quit and reopen OpenBot.";

/** The sentence for a press nothing answered, where the person is. */
export function unreachedNotDone(surface: SendSurface): string {
  return surface === "desktop"
    ? UNREACHED_NOT_DONE_DESKTOP
    : UNREACHED_NOT_DONE;
}

/**
 * The sentence a press that failed says: the server's own for a refusal it wrote one for, else the
 * press's `own` sentence, else {@link NOT_DONE}.
 */
export function pressSentence(
  failure: UnsentFailure,
  surface: SendSurface,
  own?: string,
): string {
  if (!failure.reached) return unreachedNotDone(surface);
  const said = failure.said?.trim();
  return said && pressSaysServerSentence(failure.status)
    ? said
    : own?.trim() || NOT_DONE;
}
