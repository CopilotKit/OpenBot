import { ClientError } from "@/lib/client";
import type { RunFailure } from "@/lib/copilot/stopped-turn";
import { isHeld } from "@/lib/load-failure";

/**
 * A MESSAGE THAT WASN'T SENT, SAID ONE WAY ON EVERY SCREEN THAT SENDS ONE.
 *
 * Every send of a person's message, whichever way it goes (a conversation with one Bot's run, a
 * group's or a shared conversation's message, the first message that starts a conversation), says its
 * failure through here: the sentence the notice under the conversation draws, and whether it offers
 * Try again. The screen draws it as the app's notice ("How the turn ended", `TurnEndedNotice`), with
 * the words back in the box and Try again sending them once under the message's first id, as Claude
 * and ChatGPT keep a failed message to send again.
 *
 * FOUND ON STAGING E2E (build 317): a group's send that failed said "Couldn't reach OpenBot..." in red
 * text over the box, with no notice and no Try again, while a conversation with one Bot said it as a
 * notice with Try again. Each screen had its own way of saying it. Now there is one, and
 * app/tests/send-fails-one-way.test.ts fails on a screen that sends a message and says its failure
 * any other way.
 */
export const NOT_SENT = "Your message wasn't sent. Try again.";

/**
 * Said when a message sent again as itself (Try again, Send again) was turned away: the server says
 * a run already took it (another tab's, a moment ago), or this Bot is still working in the
 * conversation. Said, never swallowed: a press that does nothing and says nothing reads as broken.
 */
export const NOT_SENT_AGAIN =
  "This message didn't go again. It's already been sent, or this Bot is still working on it.";

export type Unsent = {
  /** What the notice says. */
  readonly ending: RunFailure;
  /** Whether Try again is offered: not where the same words sent again can only be refused again. */
  readonly sendsAgain: boolean;
};

/**
 * Whether the server refused `error` for good (`retryable: false`, the problem document every refusal
 * carries): the same words sent again can only be refused again. Signing in again has its own way.
 */
function refusedForGood(error: unknown): error is ClientError {
  return (
    error instanceof ClientError &&
    error.status !== 401 &&
    error.body?.retryable === false
  );
}

/**
 * The sentence the server wrote for the person, where it refused with one (`said`: a problem's
 * `detail`). Never a status, nor a fallback of the caller's, nor the words of a page or a proxy in
 * OpenBot's place, which carry no problem. Not a sign-in's, which has its own way on.
 */
function serverSentence(error: unknown): string | undefined {
  if (!(error instanceof ClientError) || error.status === 401) return undefined;
  return error.said?.trim() ? error.said : undefined;
}

/**
 * What a send that failed says:
 * - a refusal for good, in the screen's words for it (`own`), else the server's, with no Try again;
 * - OpenBot holding off for now (too many requests, or a 503 that says when to come back): the
 *   refusal itself, which the notice says calmly with its wait, as every screen says a hold;
 * - any other refusal the server wrote a sentence for: that sentence, with Try again;
 * - anything else (no answer, a server error with nothing to say): not sent, with Try again.
 *
 * FOUND ON #4793 (send-paints-at-once-browser.test.tsx): a group's send the server refused with 503
 * "Messages can't be sent right now." said only "Your message wasn't sent. Try again.": the server's
 * reason was kept only for a refusal for good, and a 429 lost its calm words and its wait the same way.
 */
export function unsentSaid(
  error: unknown,
  /** The screen's own sentence for a refusal of its own: a shared conversation's (`sharedRefusalSaid`). */
  own?: (error: unknown) => string | undefined,
): Unsent {
  if (refusedForGood(error)) {
    const message = own?.(error) ?? error.said;
    if (message)
      return {
        ending: {
          message,
          ...(error.code ? { code: error.code } : {}),
          retryable: false,
        },
        sendsAgain: false,
      };
  }
  if (error instanceof Error && isHeld(error))
    return { ending: error, sendsAgain: true };
  return {
    ending: { message: serverSentence(error) ?? NOT_SENT },
    sendsAgain: true,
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
