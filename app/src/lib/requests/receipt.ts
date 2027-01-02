import {
  type ApprovalChoice,
  answeredWords,
} from "@openbot/shared/approval-choices";
import { formatDateTime } from "@openbot/shared/time-text";
import type { BotRequest, BotRequestReceipt } from "@/lib/api/generated/model";

/*
 * HOW A CLOSED REQUEST CLOSED, IN THE PERSON'S WORDS.
 *
 * The server writes a receipt on every request when it stops waiting (`BotRequest.receipt`): who
 * answered, where, when, what they answered, and what came of it. It is the same wherever it is read,
 * so the dock, Inbox and the conversation say the same thing from it. A request closed somewhere else
 * (on a phone, in another tab, in Slack, by the server when its work was stopped) says so, never
 * vanishing and never looking open.
 *
 * A value this app doesn't know reads as the spec says: an outcome as unknown, a place as elsewhere,
 * a reason as closed. An allowed action is never said to have happened unless the outcome is done.
 */

/** What came of it, as the receipt's `data-outcome` carries it. */
export type ReceiptOutcome =
  | "pending"
  | "done"
  | "not_done"
  | "declined"
  | "unknown";

/** Where it was answered, as the receipt's `data-via` carries it; none when nobody answered. */
export type ReceiptVia =
  | "app"
  | "slack"
  | "teams"
  | "rule"
  | "elsewhere"
  | "none";

const OUTCOMES: readonly ReceiptOutcome[] = [
  "pending",
  "done",
  "not_done",
  "declined",
  "unknown",
];

export function receiptOutcome(receipt: BotRequestReceipt): ReceiptOutcome {
  return (OUTCOMES as readonly string[]).includes(receipt.outcome)
    ? (receipt.outcome as ReceiptOutcome)
    : "unknown";
}

export function receiptVia(receipt: BotRequestReceipt): ReceiptVia {
  const via = receipt.via;
  if (via === null || via === undefined) return "none";
  return via === "app" || via === "slack" || via === "teams" || via === "rule"
    ? via
    : "elsewhere";
}

const OUTCOME_WORDS: Record<ReceiptOutcome, string> = {
  pending: "Still in progress",
  done: "Done",
  not_done: "Not done",
  declined: "Nothing was done",
  unknown: "Outcome unknown",
};

const WHERE_WORDS: Record<Exclude<ReceiptVia, "none" | "rule">, string> = {
  app: "in OpenBot",
  slack: "in Slack",
  teams: "in Teams",
  elsewhere: "elsewhere",
};

const CHOICES: readonly ApprovalChoice[] = [
  "allow_once",
  "allow_conversation",
  "allow_always",
  "deny",
  "handled",
];

const RUN_CHOICE_WORDS: Record<string, string> = {
  keep_going: "Kept going",
  stop: "Stopped",
};

/**
 * Why a request stopped waiting unanswered, as its headline says it. Every close OpenBot makes has
 * its own reason; "Dismissed" is only the person's own put-down. A question a Take over closed read
 * "Dismissed · Outcome unknown" before the server named the reason (2 Jan 2027).
 */
const REASON_WORDS: Record<string, string> = {
  stopped: "Closed when its work was stopped",
  taken_over: "Closed when you took over",
  run_ended: "Closed when its work ended",
  moved_on: "Closed when the conversation went on",
  changed: "Closed when you changed its work",
  deleted: "Closed when it was deleted",
  dismissed: "Dismissed",
  access_lost: "Closed when you lost access",
};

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
  /**
   * What came of it: "Done", "Not done". Empty for one closed unanswered with nothing known to have
   * come of it: nobody answered it, so there is no outcome to be unsure of.
   */
  outcome: string;
  outcomeKind: ReceiptOutcome;
  via: ReceiptVia;
  /** When a later answer from the app changed the outcome, for its `<time>`; empty otherwise. */
  correctedWhen: string;
};

/** What a receipt says, from the request it closed and the receipt the server wrote. */
export function receiptWords(
  request: Pick<BotRequest, "state" | "askedFor">,
  receipt: BotRequestReceipt,
): ReceiptWords {
  const via = receiptVia(receipt);
  const outcomeKind = receiptOutcome(receipt);
  const answer = receipt.answer;
  let headline: string;
  if (request.state === "expired") headline = "Ran out of time";
  else if (request.state === "withdrawn")
    headline = REASON_WORDS[receipt.reason ?? ""] ?? "Closed";
  else if (
    answer?.decision &&
    (CHOICES as readonly string[]).includes(answer.decision)
  )
    headline = answeredWords(answer.decision as ApprovalChoice);
  else if (answer?.choice)
    headline = RUN_CHOICE_WORDS[answer.choice] ?? "Answered";
  // A question's answer in words, as given: an option's label, or what the person wrote instead.
  else if (typeof answer?.response === "string" && answer.response.trim())
    headline = `Answered “${answer.response.trim()}”`;
  else if (request.state === "answered" || receipt.answeredBy || via !== "none")
    headline = "Answered";
  else headline = "Closed";

  const who = receipt.answeredBy
    ? receipt.answeredBy === request.askedFor
      ? "you"
      : "someone else"
    : "";
  let by = "";
  if (via === "rule") by = "By a standing rule";
  else if (who && via !== "none") by = `By ${who} ${WHERE_WORDS[via]}`;
  else if (who) by = `By ${who}`;
  else if (via !== "none") by = `Answered ${WHERE_WORDS[via]}`;

  return {
    headline,
    by,
    when: receiptWhen(receipt.closedAt),
    outcome:
      request.state === "withdrawn" && outcomeKind === "unknown"
        ? ""
        : OUTCOME_WORDS[outcomeKind],
    outcomeKind,
    via,
    correctedWhen: receipt.correctedAt ? receiptWhen(receipt.correctedAt) : "",
  };
}
