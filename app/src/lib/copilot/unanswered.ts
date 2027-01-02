import {
  NOT_ANSWERED,
  NOT_ANSWERED_LINE,
} from "@openbot/shared/request-ending";
import type { DecisionAnswer } from "@/components/decisions/decision-card";
import { asText } from "@/lib/plugins/tool-result";

/**
 * HOW A CARD THAT WAITS ON THE PERSON SAYS ITS WAIT ENDED WITHOUT THEIR ANSWER, for every such card.
 *
 * A call can end with a result the person never gave: the Bot refused or cancelled it, its run
 * failed, the turn was stopped, or the person wrote a message instead. A card that only knew its own
 * answers read any other result as one still on its way, and said "Sending…" (or, on a form,
 * "Submitted") for good, after a reload too. So a finished call whose result isn't an answer the card
 * can read is over, unanswered, and every card says it in these words.
 */

/**
 * The badge and its line: the wait is over and nothing was chosen. Said as the phone says it, from the
 * one place how a request ended is worded (`shared/request-ending.ts`); where the server keeps a request
 * for the call, its receipt says how it ended instead (`DecisionCard`).
 */
export { NOT_ANSWERED, NOT_ANSWERED_LINE };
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
  };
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
