/**
 * The words that open a check-in a person is watching, declared once and read from both sides.
 *
 * Most check-ins run in a thread of their own that nobody reads. One runs where the person is
 * watching: the first look a Bot takes right after the person set it up, such as a Chief of Staff's
 * first sweep across their Bots, which runs live in their conversation with it. The server writes
 * this frame at the head of that turn's message to the Bot. Any Bot's check-in can run this way;
 * nothing in it is a Chief of Staff's own.
 *
 * That message is the Bot's instruction and is never stored now (David, 2026-12-08: nothing in a
 * person's name they didn't type), so the conversation shows only what the Bot says and the cards it
 * draws. Conversations from before kept it as a user message: `readLiveCheckIn` is how the transcript
 * still draws those as the check-in they were ("Looking across your apps and Bots") rather than as
 * something the person typed.
 */
export const LIVE_CHECK_IN_FRAME = [
  "This is a check-in your person just asked for, and they are watching this conversation now.",
  "Do the check-in in this turn. What you raise with suggest_next_step appears here as cards they can start with one press.",
] as const;

/** The frame and the blank line under it, which is what `readLiveCheckIn` strips. */
const PREFIX = [...LIVE_CHECK_IN_FRAME, "", ""].join("\n");

/** The check-in's instruction, under the sentences that say the person is watching. */
export function frameLiveCheckIn(instruction: string): string {
  return [...LIVE_CHECK_IN_FRAME, "", instruction].join("\n");
}

/**
 * The instruction back out of a framed message, or null when this is not a live check-in. Null
 * means only that: a person quoting one of the sentences is not redrawn, because the match is on the
 * whole frame and the blank line under it.
 */
export function readLiveCheckIn(text: string): string | null {
  if (!text.startsWith(PREFIX)) return null;
  return text.slice(PREFIX.length);
}
