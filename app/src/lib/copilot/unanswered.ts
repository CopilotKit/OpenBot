import type { DecisionAnswer } from "@/components/decisions/decision-card";
import { asText, notRunReason } from "@/lib/plugins/tool-result";

/**
 * HOW A CARD THAT WAITS ON THE PERSON SAYS ITS WAIT ENDED WITHOUT THEIR ANSWER, for every such card.
 *
 * A call can end with a result the person never gave: the Bot refused or cancelled it, its run
 * failed, the turn was stopped, or the person wrote a message instead. A card that only knew its own
 * answers read any other result as one still on its way, and said "Sending…" (or, on a form,
 * "Submitted") for good, after a reload too. So a finished call whose result isn't an answer the card
 * can read is over, unanswered, and every card says it in these words.
 */

/** The badge: the wait is over and nothing was chosen. */
export const NOT_ANSWERED = "Not answered";
/** Its line, where an answer's would be. */
export const NOT_ANSWERED_LINE = "The conversation went on without an answer.";
/** Its line when the person did answer here, and the Bot kept a result of its own instead. */
export const NOT_TAKEN_LINE = "The Bot didn't take your answer.";
/** Why an answer didn't go: its call no longer waits for one. */
export const NOTHING_WAITING_LINE =
  "Couldn't send your answer, because the Bot is no longer waiting for it. Send it as a message instead.";

/** The line for a wait that ended unanswered; `sent`: the person had answered it on this card. */
export const unansweredLine = (sent = false): string =>
  sent ? NOT_TAKEN_LINE : NOT_ANSWERED_LINE;

/** The same, as `DecisionCard` draws an answer. */
export function unanswered(sent = false): DecisionAnswer {
  return {
    label: NOT_ANSWERED,
    choice: unansweredLine(sent),
    tone: "neutral",
    unchosen: true,
    ended: "not-answered",
  };
}

/**
 * The badge for a call turned away before it ran: nobody was asked, so nobody left it unanswered.
 *
 * FOUND ON STAGING: a task's Bot called `askApproval`, which a run nobody watches doesn't hold. The
 * server answered "nothing ran", and the card said "Not answered", which put on the person a question
 * they were never shown. Leaders draw a call that didn't run as its own end, never as a question left
 * waiting: the AI SDK's tool parts end `output-denied` or `output-error`, and Claude Code shows a call
 * to a tool it doesn't have as the tool's error.
 */
export const NOT_RUN = "Didn't run";

/**
 * How a finished call that isn't the person's answer ended, for every card that waits on them: turned
 * away before it ran, with why in their words (`notRunReason`, the one reading of that), or over
 * without their answer.
 */
export type EndedWithout =
  | { ended: "not-run"; reason: string }
  | { ended: "not-answered"; line: string };

export function endedWithout(result: unknown, sent = false): EndedWithout {
  const reason = notRunReason(result);
  return reason !== undefined
    ? { ended: "not-run", reason }
    : { ended: "not-answered", line: unansweredLine(sent) };
}

/** The same, as `DecisionCard` draws an answer. */
export function endedAnswer(result: unknown, sent = false): DecisionAnswer {
  const how = endedWithout(result, sent);
  return how.ended === "not-run"
    ? {
        label: NOT_RUN,
        choice: how.reason,
        tone: "neutral",
        unchosen: true,
        ended: "not-run",
      }
    : unanswered(sent);
}

/**
 * A finished call's result as the object the person's answer is, or undefined when it isn't one: read
 * whatever form it arrived in (a list of parts, or encoded twice, as a connected Bot can send it).
 */
export function answerObject(
  result: unknown,
): Record<string, unknown> | undefined {
  if (result === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(asText(result));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
