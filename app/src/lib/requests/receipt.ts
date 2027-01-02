import {
  type EndingOutcome,
  type EndingVia,
  requestEnding,
} from "@openbot/shared/request-ending";
import { formatDateTime } from "@openbot/shared/time-text";
import type { BotRequest, BotRequestReceipt } from "@/lib/api/generated/model";

/*
 * HOW A CLOSED REQUEST CLOSED, IN THE PERSON'S WORDS.
 *
 * The server writes a receipt on every request when it stops waiting (`BotRequest.receipt`): who
 * answered, where, when, what they answered, and what came of it. It is the one state of a request that
 * ended, and its words come from one place for every surface, the phone's included
 * (`shared/request-ending.ts`): the card in the conversation, Inbox and the phone say the same thing.
 * This adds only what the web draws beside them: the moments, on this person's clock.
 */

/** What came of it, as the receipt's `data-outcome` carries it. */
export type ReceiptOutcome = EndingOutcome;

/** Where it was answered, as the receipt's `data-via` carries it; none when nobody answered. */
export type ReceiptVia = EndingVia;

/** The moment, as a receipt says it: "Jan 1, 3:04 PM". */
export function receiptWhen(at: string): string {
  const moment = Date.parse(at);
  if (Number.isNaN(moment)) return "";
  return formatDateTime(moment, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export type ReceiptWords = {
  /** What was answered, or why it closed unanswered: "Allowed once", "Ran out of time". */
  headline: string;
  /** Who and where: "By you in Slack", "By a standing rule"; empty when nobody answered. */
  by: string;
  /** When it closed, for its `<time>`. */
  when: string;
  /** What came of it: "Done", "Not done". */
  outcome: string;
  outcomeKind: ReceiptOutcome;
  via: ReceiptVia;
  /** Someone answered it, as against it closing unanswered. */
  answered: boolean;
  /** When a later answer from the app changed the outcome, for its `<time>`; empty otherwise. */
  correctedWhen: string;
};

/** What a receipt says, from the request it closed and the receipt the server wrote. */
export function receiptWords(
  request: Pick<BotRequest, "state" | "askedFor">,
  receipt: BotRequestReceipt,
): ReceiptWords {
  const ending = requestEnding({
    state: request.state,
    askedFor: request.askedFor,
    receipt,
  });
  return {
    ...ending,
    when: receiptWhen(receipt.closedAt),
    correctedWhen: receipt.correctedAt ? receiptWhen(receipt.correctedAt) : "",
  };
}
