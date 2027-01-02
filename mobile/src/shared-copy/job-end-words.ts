/**
 * Written by scripts/generate-mobile-shared.ts from shared/job-end-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * HOW A JOB ENDED, IN A WORD OR TWO, the same in the web app and on the phone: the job's row, its
 * card, its subthread's closing strip, and a Bot's Activity. One name for one state, so no screen
 * says a job is done where another says it stopped.
 */

/** A job that finished with its result. */
export const JOB_DONE_WORD = "Done";

/** A job the person stopped, or OpenBot stopped, in a word. */
export const JOB_STOPPED_WORD = "Stopped";

/** A job that couldn't finish. */
export const JOB_COULD_NOT_FINISH_WORD = "Couldn't finish";

/**
 * A job the person holds (`jobHeld`): they took it over while it was under way. Never an ending and
 * never a Stop, so never one of the words above: the person's own doing, wherever it is listed.
 */
export const JOB_HELD_LABEL = "You took over";
