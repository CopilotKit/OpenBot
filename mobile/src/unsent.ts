import { ApiError } from "./api/request";
import {
  NOT_DONE,
  NOT_SENT,
  pressSentence,
  unsentSentence,
} from "./shared-copy/unsent-words";

/**
 * A MESSAGE THAT WASN'T SENT, SAID AS THE WEB APP SAYS IT (shared/unsent-words.ts), on every send the phone makes:
 * a chat's message, Home's, a new subthread's first, a reply in the dock and a shared conversation's.
 *
 * - OpenBot refused it with its own sentence for the person: that sentence (a hold's too, with its wait, which the
 *   phone keeps to itself until it is over, src/api/hold.ts);
 * - nothing answered (the platform's fetch failed: "Network request failed"): OpenBot not reached;
 * - OpenBot answered with nothing to say: not sent. Never "Request failed (503).";
 * - anything the app threw itself keeps its own words, else `own`.
 */
export function unsentSaid(failure: unknown, own: string = NOT_SENT): string {
  if (failure instanceof ApiError)
    return unsentSentence(
      {
        reached: true,
        status: failure.status,
        ...(failure.said ? { said: failure.said } : {}),
      },
      "phone",
    );
  // OpenBot Mobile has nothing to quit for it: the connection is the thing to check.
  if (failure instanceof TypeError)
    return unsentSentence({ reached: false }, "phone");
  return failure instanceof Error && failure.message ? failure.message : own;
}

/**
 * A PRESS OR A READ THAT FAILED, SAID AS THE WEB APP SAYS IT (`pressSentence`, shared/unsent-words.ts), on every
 * button and screen of the phone: the server's sentence for a refusal it wrote one for (4xx, or 503); the press's
 * `own` sentence, else "Something went wrong.", for OpenBot failing itself (a 500, a gateway's 502 or 504), whatever
 * text came with it; the connection, for a press nothing answered. Anything the app threw itself keeps its own words.
 * mobile/tests/press-said.test.ts holds every screen to it.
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
