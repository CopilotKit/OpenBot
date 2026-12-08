import { readLiveCheckIn } from "@openbot/shared/live-check-in";
import { readFiring } from "./routine-firing";

/**
 * The live check-in frame's reader, re-exported from the one place it is declared, as
 * `routine-firing.ts` beside this file does for a routine's.
 *
 * A check-in the person is watching (a Chief of Staff's first look across their Bots, right after
 * they set it up) runs in their conversation, and the server writes this frame at the head of the
 * turn's message. The message wears `role: "user"`, but nobody typed it: every reader that tells the
 * person's own messages apart from a routine firing tells this apart too.
 */
export { readLiveCheckIn };

/**
 * Whether a message is a turn something other than the person started: a routine firing, or a live
 * check-in. Neither is the person speaking.
 */
export function isStartedForThePerson(text: string): boolean {
  return readFiring(text) !== null || readLiveCheckIn(text) !== null;
}
