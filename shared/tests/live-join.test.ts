import { expect, setDefaultTimeout, test } from "bun:test";
import { scanFile } from "../../scripts/retry-policy-scan";
import {
  FIRST_RUN_WAITS_MS,
  firstRunWaitMs,
  type RunStatusForJoin,
  threadReady,
} from "../live-join";

// Starts a process (scripts/test-timeouts.ts): the retry scan it imports runs git, so the 15-second
// floor rather than bun's 5-second default, for a busy runner.
setDefaultTimeout(15_000);

/**
 * WAITING FOR A BOT'S FIRST RUN IS BOUNDED, BACKS OFF, IS DRAWN AT RANDOM, AND GIVES UP. The first
 * version waited a fixed table of its own (the same 300, 600, 1000 ms for every page and phone) in a
 * loop the retry scan flagged on the 1.5 tip: every page that sent together read the server together.
 */

test("the waits double from 300 ms, hold at 4 s, and stop after six: then the turn is given up on", () => {
  expect(FIRST_RUN_WAITS_MS).toEqual([300, 600, 1_200, 2_400, 4_000, 4_000]);
  expect(firstRunWaitMs(FIRST_RUN_WAITS_MS.length)).toBeUndefined();
});

test("each wait is drawn between half its ceiling and all of it, never on a fixed beat", () => {
  for (const [after, ceiling] of FIRST_RUN_WAITS_MS.entries()) {
    expect(firstRunWaitMs(after, FIRST_RUN_WAITS_MS, 0)).toBe(ceiling / 2);
    expect(firstRunWaitMs(after, FIRST_RUN_WAITS_MS, 0.999_999)).toBe(ceiling);
  }
  const drawn = new Set(Array.from({ length: 20 }, () => firstRunWaitMs(3)));
  expect(drawn.size).toBeGreaterThan(1);
});

/** A run-status read that says "no run yet" until `begunAfter` reads, then that a run is going. */
function statusReads(begunAfter: number) {
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    read: async (): Promise<RunStatusForJoin> => {
      reads += 1;
      return { runId: reads >= begunAfter ? "r1" : null, lastRun: null };
    },
  };
}

test("the status is read again until the run begins, and the Bot's thread is then ready", async () => {
  const status = statusReads(3);
  expect(await threadReady(status.read, [2, 2, 2, 2])).toBe(true);
  expect(status.reads).toBe(3);
});

test("a run that never begins is read once more per wait, then given up on", async () => {
  const status = statusReads(Number.POSITIVE_INFINITY);
  expect(await threadReady(status.read, [2, 2])).toBe(false);
  expect(status.reads).toBe(3);
});

test("a refused read is never asked again; a server without the read is joined as before", async () => {
  let reads = 0;
  const refused = Object.assign(new Error("Server error"), { status: 503 });
  await expect(
    threadReady(async () => {
      reads += 1;
      throw refused;
    }, [2, 2, 2]),
  ).rejects.toBe(refused);
  expect(reads).toBe(1);
  const unserved = Object.assign(new Error("Not found"), { status: 404 });
  expect(
    await threadReady(async () => {
      throw unserved;
    }, [2]),
  ).toBe(true);
});

test("the wait is one the retry scan reads as a poll with its reason, not a retry loop of its own", async () => {
  const text = await Bun.file(
    new URL("../live-join.ts", import.meta.url),
  ).text();
  expect(scanFile("shared/live-join.ts", text)).toEqual([]);
});
