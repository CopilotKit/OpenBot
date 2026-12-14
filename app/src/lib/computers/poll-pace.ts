import { pollJitter } from "@openbot/shared/retry-wait";
import type { WindowAttention } from "@/lib/desktop/window-attention";

/*
 * HOW OFTEN TO ASK WHO IS DRIVING.
 *
 * Every open view of a Bot's computer asked the server once a second, for as long as it stayed open: behind other
 * windows, with OpenBot Desktop minimised, and for hours of a wheel nobody touched. Each read is a trip to the Bot's
 * computer on the server, so a few idle windows were a steady load on every server, for an answer that had not moved.
 *
 * Now the read keeps its pace while there is something to see, and slows when there is not:
 *
 * - while the answer keeps coming back the same, the wait between reads grows, step by step, to `SETTLED_MS`, and
 *   goes back to the start at the first change, or at anything the person presses;
 * - while OpenBot Desktop is behind another app, one read every `UNFOCUSED_MS`;
 * - while the window is out of sight, none at all; it reads at once when it is looked at again.
 *
 * Each wait is spread at random, between three quarters of it and all of it (`pollJitter`), so windows that opened
 * together, or came back after the same deploy, don't ask on the same beat.
 *
 * The server answers a client that asks at the old pace exactly as before: this asks less, all told.
 */

/** How many answers in a row may come back the same before the reads slow down. */
export const STEADY_READS = 3;
/** The longest wait between reads while the window is in front and nothing moves. */
export const SETTLED_MS = 10_000;
/** The wait between reads while OpenBot Desktop is on screen but behind another app. */
export const UNFOCUSED_MS = 30_000;

/**
 * How long to wait before the next read, `null` for not until the window is looked at again.
 *
 * `unchanged` is how many reads in a row answered what the one before did; `everyMs` is the pace of a read that has
 * just seen something move. `random` is a draw in [0, 1) for the spread; a test passes its own.
 */
export function nextReadIn(
  attention: WindowAttention,
  unchanged: number,
  everyMs: number,
  random: number = Math.random(),
): number | null {
  if (attention === "hidden") return null;
  if (attention === "unfocused")
    return pollJitter(Math.max(UNFOCUSED_MS, everyMs), random);
  if (unchanged < STEADY_READS) return pollJitter(everyMs, random);
  return pollJitter(
    Math.min(
      Math.max(SETTLED_MS, everyMs),
      everyMs * 2 ** (unchanged - STEADY_READS + 1),
    ),
    random,
  );
}
