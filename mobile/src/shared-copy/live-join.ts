/**
 * Written by scripts/generate-mobile-shared.ts from shared/live-join.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * When to ask for a join token, said once for every app: the web app's shared conversations
 * (app/src/lib/groups.ts) and OpenBot Mobile's one-Bot and shared conversations (its copy,
 * mobile/src/shared-copy/live-join.ts, written by scripts/generate-mobile-shared.ts). It imports only
 * ./retry-wait, which is copied beside it, so the phone's copy is this file word for word.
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
 *
 * WAITING FOR THE RUN IS A POLL OF OUR OWN SERVER, NOT A RETRY. "No run yet" is asked again a few
 * times, under ceilings that double and are drawn at random (shared/retry-wait.ts), then given up on.
 * A refusal of the read is never asked again: that is the one retry policy's to decide
 * (shared/model-retry.ts), and it isn't a model, tool or Bot call. The first version waited a fixed
 * table of its own, the same for every page and phone, in a loop the retry scan flagged.
 */
import { equalJitter } from "./retry-wait";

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

/** The first wait's ceiling while a Bot's first run hasn't begun, doubling after each read. */
const FIRST_RUN_FIRST_MS = 300;
/** The longest a wait's ceiling grows to. */
const FIRST_RUN_LONGEST_MS = 4_000;
/** How many waits there are, at most, before the turn is given up on. */
const FIRST_RUN_READS = 6;

/**
 * The ceiling of each wait before the status is read again while a Bot's first run in a conversation
 * has not begun (it starts a moment after its message is taken): doubling from 300 ms, held at 4 s,
 * six of them, so about ten seconds in all at most. Each wait is drawn under its ceiling
 * ({@link firstRunWaitMs}), never waited as it stands. After the last, the turn is given up on and
 * left to the transcript's own reads.
 */
export const FIRST_RUN_WAITS_MS: readonly number[] = Array.from(
  { length: FIRST_RUN_READS },
  (_, at) => Math.min(FIRST_RUN_LONGEST_MS, FIRST_RUN_FIRST_MS * 2 ** at),
);

/**
 * The wait after the status said "no run yet" for the `after`th time (from 0), drawn with equal
 * jitter under its ceiling (shared/retry-wait.ts: a wait where none at all would be wrong, as asking
 * again for what the server said isn't ready yet), so pages and phones that sent together don't ask
 * together. Undefined once every wait has passed: give up.
 */
export function firstRunWaitMs(
  after: number,
  ceilings: readonly number[] = FIRST_RUN_WAITS_MS,
  random: number = Math.random(),
): number | undefined {
  const ceiling = ceilings[after];
  return ceiling === undefined ? undefined : equalJitter(ceiling, random);
}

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
 * Whether a running line's Bot has a thread to join, read again under `ceilings` while its first run
 * hasn't begun: true once it has (or the server doesn't serve the read), false when every wait has
 * passed without it. A refusal of the read is never asked again: it is thrown, as the join's own
 * would have been.
 */
export async function threadReady(
  read: () => Promise<RunStatusForJoin>,
  ceilings: readonly number[] = FIRST_RUN_WAITS_MS,
): Promise<boolean> {
  // retry-policy: polls our own server's run status until the run begins; refusals are never asked again
  for (let after = 0; ; after++) {
    try {
      if (threadToJoin(await read())) return true;
    } catch (error) {
      const { status, code } = refusalOf(error);
      if (runStatusUnserved(status, code)) return true;
      throw error;
    }
    const wait = firstRunWaitMs(after, ceilings);
    if (wait === undefined) return false;
    await pause(wait);
  }
}
