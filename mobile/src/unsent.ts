import { ApiError } from "./api/request";
import { NOT_SENT, unsentSentence } from "./shared-copy/unsent-words";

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
