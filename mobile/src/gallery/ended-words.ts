import type { BotRequest } from "../api/generated/model";
import {
  type EndingWords,
  requestEnding,
} from "../shared-copy/request-ending";

/**
 * HOW THE REQUEST BEHIND A CARD ENDED, AS THE SERVER SAYS IT, in the words the web app's card, dock and Inbox use
 * (shared/request-ending.ts, copied). A question a Bot asks with a card is one request the server keeps, joined to the
 * card by its tool call; once it no longer waits, its receipt is the one state, so the phone never says "Not
 * answered" of a question the web app calls answered (staging 347, 1 Jan 2027). Undefined while it waits, and for a
 * request older than the newest hundred closed. Kept free of the app's packages, so its rule is tested on its own.
 */
export function endedRequestOf(
  closed: readonly BotRequest[] | undefined,
  toolCallId: string,
): EndingWords | undefined {
  const request = closed?.find(
    (candidate) =>
      candidate.toolCallId === toolCallId &&
      candidate.state !== "open" &&
      Boolean(candidate.receipt),
  );
  return request?.receipt
    ? requestEnding({
        state: request.state,
        askedFor: request.askedFor,
        receipt: request.receipt,
      })
    : undefined;
}
