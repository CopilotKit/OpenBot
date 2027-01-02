import {
  NOT_SENT,
  saysServerSentence,
  UNREACHED_NOT_SENT,
  unsentSentence,
} from "@openbot/shared/unsent-words";
import { CANT_SEND_HERE, sendRefused } from "@/lib/channels/send-refused";
import { ClientError, NoAnswerError } from "@/lib/client";
import { FAILURE_WORDS } from "@/lib/copilot/failure-words";
import type { RunFailure } from "@/lib/copilot/stopped-turn";
import { pageSurface } from "@/lib/desktop/shell";
import { type Failure, isHeld } from "@/lib/load-failure";

export { NOT_SENT, UNREACHED_NOT_SENT };

/**
 * A MESSAGE THAT WASN'T SENT, SAID ONE WAY ON EVERY SCREEN THAT SENDS ONE.
 *
 * Every send of a person's message, whichever way it goes (a conversation with one Bot's run, a
 * group's or a shared conversation's message, a subthread that adds a Bot, the first message that
 * starts a conversation), says its failure through here: the sentence the notice under the
 * conversation draws, whether it offers Try again, and the way on for a refusal that has one. The
 * screen draws it as the app's notice ("How the turn ended", `TurnEndedNotice`), with the words back
 * in the box and Try again sending them once under the message's first id, as Claude and ChatGPT keep
 * a failed message to send again.
 *
 * FOUND ON STAGING E2E (build 317): a group's send that failed said "Couldn't reach OpenBot..." in red
 * text over the box, with no notice and no Try again, while a conversation with one Bot said it as a
 * notice with Try again. Each screen had its own way of saying it. Now there is one, and
 * app/tests/send-fails-one-way.test.ts fails on a screen that sends a message and says its failure
 * any other way.
 *
 * The sentences themselves, and the rule that picks one, are shared with OpenBot Mobile
 * (shared/unsent-words.ts), and a Bot's run refused before it began is read through here too
 * (`runUnsent` in lib/copilot/stopped-turn.ts), so a main chat, a subthread and a dock reply say what
 * a group and Home say. The chat's map of failure words (lib/copilot/failure-words.ts) names the same
 * two sentences.
 */

/**
 * Said when a message sent again as itself (Try again, Send again) was turned away: the server says
 * a run already took it (another tab's, a moment ago), or this Bot is still working in the
 * conversation. Said, never swallowed: a press that does nothing and says nothing reads as broken.
 */
export const NOT_SENT_AGAIN = FAILURE_WORDS.notSentAgain.words;

export type Unsent = {
  /** What the notice says, with the server's code where it refused. */
  readonly ending: RunFailure;
  /** Whether Try again is offered: not where the same words sent again can only be refused again. */
  readonly sendsAgain: boolean;
  /** The way on that helps a refusal, in Try again's place: a new conversation carrying the words. */
  readonly way?: "new-conversation";
  /**
   * Nothing answered the send ({@link UNREACHED_NOT_SENT}): said in these words on every screen,
   * never a screen's own (useUnsentNotice).
   */
  readonly unreached?: true;
};

/**
 * What a send that failed says:
 * - a refusal for good, by its code (send-refused.ts), with its way on and no Try again;
 * - OpenBot holding off for now (too many requests, or a 503 that says when to come back): the
 *   refusal itself, which the notice says calmly with its wait, as every screen says a hold;
 * - any other refusal the server wrote a sentence for: that sentence, with Try again;
 * - no answer at all: OpenBot not reached, with Try again;
 * - anything else (a server error with nothing to say): not sent, with Try again.
 *
 * FOUND ON #4793 (send-paints-at-once-browser.test.tsx): a group's send the server refused with 503
 * "Messages can't be sent right now." said only "Your message wasn't sent. Try again.": the server's
 * reason was kept only for a refusal for good, and a 429 lost its calm words and its wait the same way.
 */
export function unsentSaid(
  error: unknown,
  /**
   * The screen's own sentence for a refusal the table doesn't know, where it has one: a shared
   * conversation's, for a person it can't take (`sharedRefusalSaid`).
   */
  own?: (error: unknown) => string | undefined,
): Unsent {
  const refused = sendRefused(error);
  if (refused) {
    const message =
      refused.message === CANT_SEND_HERE
        ? (own?.(error) ?? refused.message)
        : refused.message;
    return {
      ending: { message, code: refused.code, retryable: false },
      sendsAgain: false,
      ...(refused.way ? { way: refused.way } : {}),
    };
  }
  if (error instanceof Error && isHeld(error))
    return { ending: error, sendsAgain: true };
  // Never a status, nor a fallback of the caller's, nor a page or a proxy's words in OpenBot's place.
  const reached = !(error instanceof NoAnswerError);
  return {
    ending: {
      message: unsentSentence(
        error instanceof ClientError
          ? {
              reached,
              status: error.status,
              ...(error.said ? { said: error.said } : {}),
            }
          : { reached },
        pageSurface(),
      ),
    },
    sendsAgain: true,
    ...(reached ? {} : { unreached: true as const }),
  };
}

/** Said under a request's answer (an approval, a choice, a file, a reply) that wasn't taken. */
export const ANSWER_NOT_SENT = FAILURE_WORDS.answerNotSent.words;

/**
 * AN ANSWER TO A BOT'S REQUEST OR QUESTION THAT FAILED (approve or deny, a choice, a file, a reply
 * typed in the dock, a group, the Inbox, a Bot's waiting requests, a task), drawn as a line under it: by the same status rule as every send (`saysServerSentence`). A hold
 * keeps its refusal, drawn calmly with its wait; a refusal the server wrote a sentence for says it;
 * anything else, OpenBot failing itself or nothing answering, says {@link ANSWER_NOT_SENT}, never
 * the error's own text. A failure that never was OpenBot's answer keeps its own words.
 *
 * FOUND ON STAGING E2E (build 367), by the same cause as Home's: each request's card drew
 * `failureSaid(answer.error)`, so a 500 said the server's own words.
 */
export function answerLine(error: Failure): Failure {
  if (error instanceof Error && isHeld(error)) return error;
  if (error instanceof ClientError)
    return error.said?.trim() && saysServerSentence(error.status)
      ? { message: error.said.trim() }
      : { message: ANSWER_NOT_SENT };
  if (error instanceof NoAnswerError) return { message: ANSWER_NOT_SENT };
  return error;
}

/**
 * WHAT A SCREEN'S NOTICE SAYS FOR A SEND THAT FAILED (`useUnsentNotice`: Home, New conversation, New
 * subthread), given the screen's own words for it. Whatever OpenBot answered, or nothing answering
 * it, is said by the rule (`unsentSaid`), never in words the screen took from the error: a screen's
 * words are built from the failure itself (`failureOf`), which is the server's own text. The screen's
 * words stay only for a failure that never was OpenBot's answer (the app's own, such as a file it
 * couldn't read), and for a refusal for good the table doesn't name, where the rule lets the
 * server's sentence through (`saysServerSentence`).
 *
 * FOUND ON STAGING E2E (build 367): a send from Home that the server refused 500 said its problem's
 * "Couldn't start the run." with Try again, while the same refusal in a Bot's chat and a group said
 * "Your message wasn't sent. Try again.". The notice took the screen's words for every failure but
 * an unreached one and a refusal for good.
 */
export function unsentNotice(
  error: unknown,
  words: Failure,
): { readonly reason: Failure; readonly sendsAgain: boolean } {
  const said = unsentSaid(error);
  const answered = error instanceof ClientError;
  if (!answered && !(error instanceof NoAnswerError))
    return { reason: words, sendsAgain: said.sendsAgain };
  const unnamed = said.ending.message === CANT_SEND_HERE;
  return {
    reason:
      unnamed && answered && saysServerSentence(error.status)
        ? words
        : said.ending,
    sendsAgain: said.sendsAgain,
  };
}

/**
 * A send whose request went and failed, SETTLED BY THE MESSAGE'S ID: the server may have taken it and
 * its answer been lost on the way back, and said as not sent its Try again would send it twice. So the
 * conversation is asked (`held`): it holds the message, it was sent and nothing is said (null); it
 * doesn't, or can't be read, it wasn't, said as `unsentSaid` says it. A refusal is never asked about:
 * the server said it didn't take it.
 */
export async function settleUnsent(
  error: unknown,
  held: () => Promise<boolean>,
  own?: (error: unknown) => string | undefined,
): Promise<Unsent | null> {
  const said = unsentSaid(error, own);
  if (!said.sendsAgain) return said;
  const sent = await held().catch(() => false);
  return sent ? null : said;
}
