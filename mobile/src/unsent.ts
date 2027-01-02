import { ApiError } from "./api/api-error";
import {
  ANSWER_NOT_SENT,
  NOT_DONE,
  NOT_SENT,
  pressSentence,
  type Unsendable,
  unsentSentence,
} from "./shared-copy/unsent-words";

/**
 * A MESSAGE THAT WASN'T SENT, SAID AS THE WEB APP SAYS IT (shared/unsent-words.ts), on every send the phone makes:
 * a chat's message, Home's, a new subthread's first, a reply in the dock and a shared conversation's.
 *
 * - OpenBot refused it with its own sentence for the person: that sentence (a hold's too, with its wait, which the
 *   phone keeps to itself until it is over, src/api/hold.ts);
 * - nothing answered (the platform's fetch failed: "Network request failed"), or only a gateway in front of OpenBot
 *   did: OpenBot not reached;
 * - OpenBot answered with nothing to say: not sent. Never "Request failed (503).";
 * - anything the app threw itself keeps its own words, else the rule's not sent.
 */
export function unsentSaid(failure: unknown): string {
  return saidByTheRule(failure, "message") ?? ownWords(failure, NOT_SENT);
}

/**
 * AN ANSWER TO A BOT'S REQUEST OR QUESTION THAT WASN'T SENT (a reply in the dock, a paused task's choice), by the
 * same rule in an answer's words, as the web app's answer boxes say it (`answerLine`).
 *
 * SEEN IN REAL USE: a reply in the phone's dock that the server failed said "Your message wasn't sent...", and a
 * task's choice said "Request failed (500).", where the web app said the answer wasn't sent.
 */
export function answerSaid(failure: unknown): string {
  return saidByTheRule(failure, "answer") ?? ownWords(failure, ANSWER_NOT_SENT);
}

/** The rule's sentence for a failure OpenBot answered or nothing answered; undefined for the app's own. */
function saidByTheRule(failure: unknown, what: Unsendable): string | undefined {
  if (failure instanceof ApiError)
    return unsentSentence(
      {
        reached: failure.fromOpenBot,
        status: failure.status,
        ...(failure.said ? { said: failure.said } : {}),
      },
      "phone",
      what,
    );
  // OpenBot Mobile has nothing to quit for it: the connection is the thing to check.
  if (failure instanceof TypeError)
    return unsentSentence({ reached: false }, "phone", what);
  return undefined;
}

function ownWords(failure: unknown, otherwise: string): string {
  return failure instanceof Error && failure.message
    ? failure.message
    : otherwise;
}

/**
 * A PRESS OR A READ THAT FAILED, SAID AS THE WEB APP SAYS IT (`pressSentence`, shared/unsent-words.ts), on every
 * button and screen of the phone: the server's sentence for a refusal it wrote one for (4xx, 503, or an outside
 * service's refusal passed on as 502); the press's `own` sentence, else "Something went wrong.", for OpenBot failing
 * itself (a 401, a 500, a 504), whatever text came with it; the connection, for a press nothing answered. Anything
 * the app threw itself keeps its own words. mobile/tests/press-said.test.ts holds every screen to it.
 */
export function pressSaid(failure: unknown, own?: string): string {
  if (failure instanceof ApiError)
    return pressSentence(
      {
        reached: true,
        status: failure.status,
        ...(failure.said ? { said: failure.said } : {}),
      },
      "phone",
      own,
    );
  if (failure instanceof TypeError)
    return pressSentence({ reached: false }, "phone");
  return failure instanceof Error && failure.message
    ? failure.message
    : (own ?? NOT_DONE);
}
