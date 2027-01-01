/**
 * WHICH DESIGN TO DRAW, AS ONE RULE FOR EVERY PLACE THAT ASKS: the server's answer; before it, the
 * one this browser kept for the person in this organization (remembered-design.ts); with neither,
 * not known. Only the server's explicit "no" (or a kept "no") draws today's design. Not knowing is
 * never "no": while the answer is on its way the app draws neither design's frame, and when the read
 * failed it says OpenBot isn't answering and keeps asking (`DesignUnknownError`).
 *
 * FOUND ON STAGING, 1 JAN 2027. Build 305, every answer held 5 s: a returning person in the new
 * design saw today's frame for the whole wait. Build 311, the deployment read answered 503: the app
 * stayed blank through its retries, then drew the whole of today's design (its rail, Chats, Bots,
 * Routines, Plugins, Artifacts, and today's Admin settings) and stayed there. Both because an answer
 * not in yet, or a read that failed, counted as "no".
 *
 * The leaders start the same way: a feature switch service draws from the flags it cached for the
 * person and reads them again behind it (LaunchDarkly, launchdarkly.com/docs/sdk/features/local-storage;
 * Statsig, docs.statsig.com/client/concepts/initialize), and with nothing cached and no answer it
 * waits or says it can't reach the service (LaunchDarkly's `useInitializationStatus`), rather than
 * drawing the switch off for somebody it is on for.
 */
import { equalJitter } from "@openbot/shared/retry-wait";

/**
 * What the person reads while the design can't be read, on the page that says OpenBot is holding off
 * ("Back in a moment", `UnavailablePage`), which asks again by itself. The server's own sentence,
 * when its 503 sent one, is said instead (lib/load-failure.tsx).
 */
export const DESIGN_UNKNOWN_SAID =
  "OpenBot isn't answering right now. It will keep trying by itself.";

/** The first wait before asking again, then twice as long each time, up to a minute. */
const FIRST_WAIT_MS = 2_000;
const LONGEST_WAIT_MS = 60_000;

/** How many times in a row the design couldn't be read: the next wait doubles with it. */
let failedInARow = 0;
/** When the last failure counted happened: the same failure, thrown again, counts once. */
let lastFailedAt: number | undefined;

/**
 * How long to wait before asking again after `failed` failures in a row: half the doubling wait and
 * the rest at random (`equalJitter`), so every tab a server outage cut off doesn't ask in the same
 * second, as the connection line's checks wait (lib/desktop/connection-lost.ts).
 */
export function designAskAgainMs(
  failed: number,
  random: number = Math.random(),
): number {
  return equalJitter(
    Math.min(FIRST_WAIT_MS * 2 ** Math.max(failed, 0), LONGEST_WAIT_MS),
    random,
  );
}

/**
 * The design couldn't be read, and this browser kept no answer for the person: thrown where a frame
 * would be drawn, so the page says OpenBot isn't answering and asks again (lib/load-failure.tsx reads
 * it as OpenBot holding off), never today's design in its place. `cause` is the read's own failure,
 * and `failedAt` when it failed (the query's `errorUpdatedAt`): a frame drawn again on the same
 * failure throws again, and that is not a second failure.
 */
export class DesignUnknownError extends Error {
  readonly retryAfterMs: number;

  constructor(
    cause: unknown,
    failedAt: number,
    random: number = Math.random(),
  ) {
    super(DESIGN_UNKNOWN_SAID, { cause });
    this.name = "DesignUnknownError";
    if (failedAt !== lastFailedAt) {
      lastFailedAt = failedAt;
      failedInARow += 1;
    }
    this.retryAfterMs = designAskAgainMs(failedInARow - 1, random);
  }
}

/** The server answered: the next failure waits the shortest wait again. */
export function designAnswered(): void {
  failedInARow = 0;
  lastFailedAt = undefined;
}

/** What the reads say about the design, for `designOf`. */
export type DesignReads = {
  /** The server's answer, when it is in. */
  answer?: boolean;
  /** The one this browser kept for the person in this organization. */
  kept?: boolean;
  /** Whether there is anybody to ask for: an organization, and a query client. */
  asked: boolean;
  /** Whether the server's read failed, and isn't being asked again now. */
  failed: boolean;
};

/**
 * THE RULE. True or false to draw that design; "waiting" while the answer is on its way with nothing
 * kept (draw neither design's frame); "failed" when the read failed with nothing kept (say OpenBot
 * isn't answering, and ask again). Nothing to ask (no organization, no query client: the sign-in
 * screen, a component drawn on its own) is false, as it always was: no frame of either design is
 * drawn there.
 */
export function designOf(
  reads: DesignReads,
): boolean | "waiting" | "failed" {
  if (reads.answer !== undefined) return reads.answer;
  if (reads.kept !== undefined) return reads.kept;
  if (!reads.asked) return false;
  return reads.failed ? "failed" : "waiting";
}
