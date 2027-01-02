/**
 * Written by scripts/generate-mobile-shared.ts from shared/request-ending.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
import { type ApprovalChoice, answeredWords } from "./approval-choices";

/*
 * HOW A REQUEST THAT NO LONGER WAITS ENDED, IN THE PERSON'S WORDS: ONE STATE, SAID ONE WAY, WHEREVER IT
 * IS DRAWN.
 *
 * A request a Bot raised (a question, an approval) can be drawn in several places: the card in the
 * conversation, the decision dock, Inbox, the phone. Each used to say how it ended from what it held
 * itself: the card from its tool call's result, the dock and Inbox from the server's receipt. So one
 * question closed by a message read "Not answered" in the chat and "Answered" in the dock at the same
 * time (staging 347, 1 Jan 2027). Mike's design: a request is "a single focusable card in the dock, with
 * the same decision represented in eligible source views and Inbox"; "a task, timeline reference, Inbox
 * item and tool card can be projections of one decision" (HANDOFF.md, The Bot conversation and The
 * decision dock).
 *
 * So the server's receipt is the one state, and this is the one way it is said: every place that draws a
 * request that ended reads its words here, the web app and the phone (its copy, written by
 * scripts/generate-mobile-shared.ts). A card drawn where the server keeps no request for it (an older
 * server) says its wait ended unanswered in the same words (`NOT_ANSWERED`).
 *
 * A value this doesn't know reads as the spec says: an outcome as unknown, a place as elsewhere, a reason
 * as closed. An allowed action is never said to have happened unless the outcome is done.
 */

/** What came of it, as the receipt's `outcome` says. */
export type EndingOutcome =
  | "pending"
  | "done"
  | "not_done"
  | "declined"
  | "unknown";

/** Where it was answered; none when nobody answered. */
export type EndingVia =
  | "app"
  | "slack"
  | "teams"
  | "rule"
  | "elsewhere"
  | "none";

/** The fields of a request and its receipt that say how it ended. */
export type EndedRequest = {
  /** answered, expired, withdrawn, or one this doesn't know. */
  state: string;
  /** Who it waited on. */
  askedFor: string;
  receipt: {
    outcome: string;
    via?: string | null;
    reason?: string | null;
    answeredBy?: string | null;
    answer?: { decision?: string | null; choice?: string | null } | null;
  };
};

export type EndingWords = {
  /** What was answered, or why it closed unanswered: "Allowed once", "Answered", "Ran out of time". */
  headline: string;
  /** Who and where: "By you in Slack", "By a standing rule"; empty when nobody answered. */
  by: string;
  /** What came of it: "Done", "Not done", "Outcome unknown"; empty when nobody answered and nothing is known. */
  outcome: string;
  outcomeKind: EndingOutcome;
  via: EndingVia;
  /** Someone answered it (the person, someone else, a rule), as against it closing unanswered. */
  answered: boolean;
};

/** The badge on a card whose wait is over with nothing chosen, where no request says more. */
export const NOT_ANSWERED = "Not answered";
/** Its line, where an answer's would be. */
export const NOT_ANSWERED_LINE = "The conversation went on without an answer.";

const OUTCOMES: readonly EndingOutcome[] = [
  "pending",
  "done",
  "not_done",
  "declined",
  "unknown",
];

const OUTCOME_WORDS: Record<EndingOutcome, string> = {
  pending: "Still in progress",
  done: "Done",
  not_done: "Not done",
  declined: "Nothing was done",
  unknown: "Outcome unknown",
};

const WHERE_WORDS: Record<Exclude<EndingVia, "none" | "rule">, string> = {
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

/** Why a request stopped waiting unanswered, as its headline says it. */
const REASON_WORDS: Record<string, string> = {
  stopped: "Closed when its work was stopped",
  moved_on: "Closed when the conversation went on",
  deleted: "Closed when it was deleted",
  dismissed: "Dismissed",
  access_lost: "Closed when you lost access",
};

export function endingOutcome(outcome: string): EndingOutcome {
  return (OUTCOMES as readonly string[]).includes(outcome)
    ? (outcome as EndingOutcome)
    : "unknown";
}

export function endingVia(via: string | null | undefined): EndingVia {
  if (via === null || via === undefined) return "none";
  return via === "app" || via === "slack" || via === "teams" || via === "rule"
    ? via
    : "elsewhere";
}

/** How a request ended, from the request and the receipt the server wrote when it stopped waiting. */
export function requestEnding(request: EndedRequest): EndingWords {
  const { receipt } = request;
  const via = endingVia(receipt.via);
  const outcomeKind = endingOutcome(receipt.outcome);
  const answer = receipt.answer;
  let headline: string;
  let answered = false;
  if (request.state === "expired") headline = "Ran out of time";
  else if (request.state === "withdrawn")
    headline = REASON_WORDS[receipt.reason ?? ""] ?? "Closed";
  else if (
    answer?.decision &&
    (CHOICES as readonly string[]).includes(answer.decision)
  ) {
    headline = answeredWords(answer.decision as ApprovalChoice);
    answered = true;
  } else if (answer?.choice) {
    headline = RUN_CHOICE_WORDS[answer.choice] ?? "Answered";
    answered = true;
  } else if (
    request.state === "answered" ||
    receipt.answeredBy ||
    via !== "none"
  ) {
    headline = "Answered";
    answered = true;
  } else headline = "Closed";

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
    /*
     * Nothing to come of a request nobody answered: its headline is the whole of how it ended. Never
     * "Outcome unknown" under "Closed when the conversation went on" (staging 345's dock).
     */
    outcome:
      answered || outcomeKind !== "unknown" ? OUTCOME_WORDS[outcomeKind] : "",
    outcomeKind,
    via,
    answered,
  };
}
