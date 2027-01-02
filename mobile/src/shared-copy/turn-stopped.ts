/**
 * Written by scripts/generate-mobile-shared.ts from shared/turn-stopped.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A TURN THAT WAS STOPPED, said the same way in the web app and on the phone (its copy,
 * mobile/src/shared-copy/turn-stopped.ts, written by scripts/generate-mobile-shared.ts): live, the
 * moment the run ends, and once the conversation is opened again, from what the server keeps.
 *
 * A stop is not a failure. The person pressed Stop, or the run was stopped on the server, and what
 * the Bot saved stands: it is said quietly under the turn, as AI Studio says "You stopped this
 * response" and Claude Code "Interrupted by user", never in red and with no Try again. The person
 * carries on by typing, and their next message puts the line away.
 *
 * The web app said this under a stopped turn, and the phone said nothing, live or opened again, so
 * the same turn read two ways. The words and the reading of a stop are kept here once for both.
 */

/** Said under a turn that was stopped before the Bot finished. */
export const TURN_STOPPED =
  "The Bot was stopped before it finished. What it saved is shown here.";

/**
 * Whether a RUN_FINISHED says its run was stopped: AG-UI's `cancelled` outcome, as the runtime ends
 * a run stopped by the person or on the server, whichever Bot ran it.
 */
export function runCancelled(event: unknown): boolean {
  const outcome =
    event && typeof event === "object"
      ? (event as { outcome?: unknown }).outcome
      : undefined;
  return (
    !!outcome &&
    typeof outcome === "object" &&
    (outcome as { type?: unknown }).type === "cancelled"
  );
}

/** Whether the run the server keeps as the thread's last (`lastRun.outcome`) was stopped. */
export function lastRunStopped(
  lastRun: { outcome?: string | null } | null | undefined,
): boolean {
  return lastRun?.outcome === "cancelled";
}
