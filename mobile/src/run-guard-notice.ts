/**
 * OpenBot's own note at the end of a run it stopped: at a limit (the cost of one run, its steps), or because the Bot
 * went round in circles. The server keeps it as a Bot message after the Bot's last words and marks it by its id, the
 * web app's `RUN_GUARD_ID_PREFIX` (app/src/lib/channels/run-guard-notice.ts), the same string. An older server's note
 * carries the same mark with no reason in it, and reads the same here.
 *
 * The id says who wrote it, not the words: the note is OpenBot telling the person why the run stopped and how to carry
 * on, so the conversation draws it as the app's notice, never as more of what the Bot said.
 *
 * CONTINUE, AS THE LEADERS OFFER IT AT A LIMIT. Claude's "Claude reached its tool-use limit for this turn." comes with
 * Continue, Cursor's 25-call stop with its resume, ChatGPT's cut-off answer with Continue generating (its iOS app
 * too). The note already says a reply carries the work on; Continue is that reply in one press, sent as the person
 * through the message box's own path, as the web app and OpenBot Desktop send it, so any Bot, built in or connected
 * over plain AG-UI, picks the work up from what it did.
 */
export const RUN_GUARD_ID_PREFIX = "openbot-run-guard:";

/** What Continue sends as the person: the web app's own words for it (`CARRY_ON` in channel-chat.tsx). */
export const CONTINUE_STOPPED = "Please carry on where you stopped.";

/** Whether a message is OpenBot's note on a run it stopped. */
export function isRunGuardNotice(id: string): boolean {
  return id.startsWith(RUN_GUARD_ID_PREFIX);
}

/** A row of the conversation as the list draws it, newest first: a message, or anything else (a day, steps, a card). */
export type DrawnRow =
  | { kind: "message"; message: { id: string } }
  | { kind: string; message?: undefined };

/**
 * The note that offers Continue: only the conversation's last word, and only while the Bot is free and a message can
 * be sent. An older stop has been carried on or answered already, and anything newer (the person's message on its way,
 * a decision waiting, the Bot at work) is the way on instead. Null when none does.
 *
 * `rows` are newest first, as the conversation's inverted list holds them; the day over a message comes after it.
 */
export function continueOn(
  rows: readonly DrawnRow[],
  { busy, canSend }: { busy: boolean; canSend: boolean },
): string | null {
  if (busy || !canSend) return null;
  const last = rows.find((row) => row.kind !== "day");
  if (last?.kind !== "message" || !last.message) return null;
  return isRunGuardNotice(last.message.id) ? last.message.id : null;
}
