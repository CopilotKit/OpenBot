/**
 * Written by scripts/generate-mobile-shared.ts from shared/live-join.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * When to ask for a join token, said once for every app: the web app's shared conversations
 * (app/src/lib/groups.ts) and OpenBot Mobile's one-Bot and shared conversations (its copy,
 * mobile/src/shared-copy/live-join.ts, written by scripts/generate-mobile-shared.ts). It imports
 * nothing, so the phone's copy is this file word for word.
 *
 * NOTHING TO JOIN YET IS NOT AN ERROR. A join token (createConversationJoinToken) exists only for a
 * thread a Bot has run in. Asked for before that, it is refused with 409 CONVERSATION_NOT_STARTED,
 * and the browser logs the refusal as an error. FOUND ON STAGING (1.5, 351 and 358): the first
 * message in a shared conversation asked for its Bot's token before the Bot's first run had begun,
 * and every first turn logged a 409 and was then never followed live. The phone asked on opening
 * every conversation nobody had written in yet.
 *
 * So an app reads the run status first (getConversationRunStatus, with the Bot named in a shared
 * conversation), which answers "no run yet" as an ordinary answer, and joins only once there is a
 * thread: a run going now, or one that ran before. It is what a chat client does before resuming a
 * reply: the AI SDK asks whether a stream is going, and "none" is a plain answer (204), not a
 * failure. An older server that doesn't serve the read (404 or 405, without the conversation's own
 * not-found code) is asked for the token as before.
 */

/** What a run-status read says, as far as joining needs it. */
export type RunStatusForJoin = {
  runId?: string | null;
  lastRun?: { id: string } | null;
};

/** Whether there is a thread to join: a run going now, or one that ran before. */
export function threadToJoin(status: RunStatusForJoin): boolean {
  return Boolean(status.runId) || Boolean(status.lastRun);
}

/** The API's code for a conversation that isn't there for this person. */
const NOT_FOUND = "CONVERSATION_NOT_FOUND";

/**
 * Whether a refused run-status read means only that this server doesn't serve it yet (404 or 405,
 * without the conversation's own not-found code): the token is then asked for as before.
 */
export function runStatusUnserved(
  status: number | undefined,
  code: string | undefined,
): boolean {
  return (status === 404 || status === 405) && code !== NOT_FOUND;
}

/**
 * How long to wait before reading the status again while a Bot's first run in a conversation has
 * not begun: it starts a moment after its message is taken. After the last, the turn is left to the
 * transcript's own reads.
 */
export const FIRST_RUN_WAITS_MS: readonly number[] = [
  300, 600, 1_000, 1_500, 2_500, 4_000,
];

/** A refusal's HTTP status and API code, from either app's client error (both carry them). */
export function refusalOf(error: unknown): {
  status: number | undefined;
  code: string | undefined;
} {
  const { status, code } = (error ?? {}) as {
    status?: unknown;
    code?: unknown;
  };
  return {
    status: typeof status === "number" ? status : undefined,
    code: typeof code === "string" ? code : undefined,
  };
}

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Whether a running line's Bot has a thread to join, read again over `waits` while its first run
 * hasn't begun: true once it has (or the server doesn't serve the read), false when every wait has
 * passed without it. Any other refusal of the read is thrown, as the join's own would have been.
 */
export async function threadReady(
  read: () => Promise<RunStatusForJoin>,
  waits: readonly number[] = FIRST_RUN_WAITS_MS,
): Promise<boolean> {
  for (let tries = 0; ; tries++) {
    try {
      if (threadToJoin(await read())) return true;
    } catch (error) {
      const { status, code } = refusalOf(error);
      if (runStatusUnserved(status, code)) return true;
      throw error;
    }
    const wait = waits[tries];
    if (wait === undefined) return false;
    await pause(wait);
  }
}
