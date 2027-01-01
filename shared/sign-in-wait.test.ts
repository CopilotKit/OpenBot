import { expect, test } from "bun:test";
import { readUntilOver } from "./sign-in-wait";

/**
 * Waiting for a sign-in to be approved (shared/sign-in-wait.ts), against a server that answers a list
 * of answers in turn. The web app's wait is held in a real browser by app/tests/connect-your-ai.test.tsx.
 */

const LOST = new TypeError("Failed to fetch");
const REFUSED = new Error("No such sign-in.");
const pending = { status: "pending", interval: 5 };

async function waitThrough(
  answers: (Error | { status: string; interval: number })[],
  wanted: () => boolean = () => true,
) {
  const waits: number[] = [];
  let reads = 0;
  const outcome = await readUntilOver({
    interval: 5,
    read: async () => {
      const answer = answers[Math.min(reads, answers.length - 1)];
      reads += 1;
      if (!answer || answer instanceof Error) throw answer;
      return answer;
    },
    wait: async (seconds) => {
      waits.push(seconds);
    },
    wanted,
    mayPass: (error) => error instanceof TypeError,
    random: () => 0,
  }).catch((error: Error) => error);
  return { outcome, waits, reads };
}

test("reads that get no answer are read again, less often, and an approval after them counts", async () => {
  const approved = { status: "approved", interval: 5 };
  const through = await waitThrough([
    pending,
    LOST,
    LOST,
    LOST,
    LOST,
    pending,
    approved,
  ]);
  expect(through.outcome).toEqual(approved);
  // Twice as long each time and never past half a minute; back to the server's pace once it answers.
  expect(through.waits).toEqual([5, 5, 10, 20, 30, 30, 5]);
});

test("the server's own refusal, and a sign-in it says is over, end it at once", async () => {
  expect(await waitThrough([pending, REFUSED])).toMatchObject({
    outcome: REFUSED,
    reads: 2,
  });
  for (const status of ["failed", "expired"])
    expect(await waitThrough([{ status, interval: 5 }])).toMatchObject({
      outcome: { status },
      reads: 1,
    });
});

test("a server that never answers is given up after a quarter of an hour, and one asking for a longer wait keeps it", async () => {
  const lost = await waitThrough([LOST]);
  expect(lost.outcome).toBe(LOST);
  const waited = lost.waits.reduce((sum, seconds) => sum + seconds, 0);
  expect(waited).toBeGreaterThanOrEqual(15 * 60);
  expect(waited).toBeLessThan(16 * 60);

  const slow = await waitThrough([
    { status: "pending", interval: 60 },
    LOST,
    { status: "approved", interval: 60 },
  ]);
  expect(slow.waits).toEqual([5, 60, 60]);
});

test("somebody who left is not read for again", async () => {
  let asked = 0;
  const left = await waitThrough([LOST], () => {
    asked += 1;
    return asked < 2;
  });
  expect(left).toMatchObject({ outcome: null, reads: 1 });
});
