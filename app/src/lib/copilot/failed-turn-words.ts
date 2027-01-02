import { NOT_SENT, NOT_SENT_AGAIN } from "@/lib/channels/unsent";
import { STREAM_BROKE } from "./broken-stream";
import { FAILURE_WORDS } from "./failure-words";
import { RUN_ENDED_UNHEARD, RUN_UNREACHABLE, TURN_STOPPED } from "./quiet-run";
import {
  asksToCarryOn,
  CONNECTION_CUT_OFF,
  MAY_HAVE_STARTED,
  type RunFailure,
  sendsAgain,
  TURN_CUT_OFF,
  TURN_INTERRUPTED,
  withoutSendAgain,
} from "./stopped-turn";

/**
 * WHAT A FAILED TURN SAYS, WHEREVER IT IS SHOWN: ONE RULE. A conversation's notice under the turn
 * (channel-chat.tsx) and the Bot page's bar (routes/_authed/_app/bot.tsx) both say a failed turn with
 * these, so the same run never reads one way in one place and another way in the other.
 *
 * Only a run known to have done nothing offers Try again. One that did work, or one not known either
 * way (its events weren't heard: the join failed, or hadn't answered), says to check before sending
 * again, and never tells the person to send it again: sent again, a task that had started would run
 * twice. FOUND ON STAGING 361: the conversation said so and the Bot page's bar still said the Bot's
 * "Send your message again to try again." for the same run.
 */

/** The notices of a turn cut off part way, which Continue can pick up. */
export const CUT_OFF: ReadonlySet<string> = new Set([
  TURN_CUT_OFF,
  TURN_INTERRUPTED,
  CONNECTION_CUT_OFF,
  RUN_ENDED_UNHEARD,
  RUN_UNREACHABLE,
  STREAM_BROKE,
]);

/** Whether a turn's notice offers Continue: a turn cut off part way, or one the server asks to carry on. */
export function carriesOn(said: string): boolean {
  return CUT_OFF.has(said) || asksToCarryOn(said);
}

/** What a Stop the server didn't take says, under the turn that goes on. */
export const STOP_FAILED = FAILURE_WORDS.stopFailed.words;

/**
 * Whether a failed turn's way on would otherwise be to send it again: not a stop, nor a Stop the
 * server didn't take, nor one cut off or asked to carry on (Continue), one that goes on by itself at a
 * usage limit's reset, one whose failure says sending again can't go until somebody changes
 * something (`sendsAgain`), a message that didn't go or was turned away as sent already, nor OpenBot
 * holding off (an Error, said calmly).
 */
export function invitesSendingAgain(
  ending: RunFailure & { readonly resumesAt?: number },
): boolean {
  return (
    !(ending instanceof Error) &&
    ending.message !== NOT_SENT &&
    ending.message !== TURN_STOPPED &&
    ending.message !== STOP_FAILED &&
    ending.message !== NOT_SENT_AGAIN &&
    ending.resumesAt === undefined &&
    !carriesOn(ending.message) &&
    sendsAgain(ending)
  );
}

/** Whether the run is known to have done nothing: the one failed run that may offer Try again. */
export function knownToHaveDoneNothing(ending: {
  readonly mayHaveStarted?: boolean;
}): boolean {
  return ending.mayHaveStarted === false;
}

/**
 * The words a failed turn is said in. Beside Try again (`triesAgain`), its sentence without its own
 * "send your message again", which the button does. Where sending again would otherwise be the way on
 * (`invites`, `invitesSendingAgain` and whatever the surface knows besides) and the run isn't known
 * to have done nothing, without it and with `MAY_HAVE_STARTED`. Otherwise as it came.
 */
export function failedTurnWords(
  ending: Pick<RunFailure, "message" | "mayHaveStarted">,
  { triesAgain, invites }: { triesAgain: boolean; invites: boolean },
): string {
  if (triesAgain) return withoutSendAgain(ending.message);
  if (invites && !knownToHaveDoneNothing(ending))
    return `${withoutSendAgain(ending.message)} ${MAY_HAVE_STARTED}`;
  return ending.message;
}
