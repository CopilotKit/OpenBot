/**
 * OpenBot's own note at the end of a turn the run guard stopped: the Bot went round in circles, or a
 * run nobody watches reached its step ceiling. The server stores it as an assistant message after
 * the Bot's last words, so it is in the conversation after a reload, and marks it by its id
 * (`RUN_GUARD_ID_PREFIX` in the backend's `toolkit/src/run-guard.ts`, the same string).
 *
 * The id says who wrote it, not the words: the note is OpenBot telling the person why the turn
 * stopped and how to carry on, and the transcript draws it as the app's notice under the Bot's
 * answer, never as more of what the Bot said.
 */
export const RUN_GUARD_ID_PREFIX = "openbot-run-guard:";

/** Whether a message is OpenBot's note on a turn the run guard stopped. */
export function isRunGuardNotice(id: string): boolean {
  return id.startsWith(RUN_GUARD_ID_PREFIX);
}
