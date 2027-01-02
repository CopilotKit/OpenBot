/** What the person reads before the earlier OpenBot is removed (`moveLeftOut.ts`). */
import { expect, test } from "bun:test";
import { leftOutSaid } from "./moveLeftOut";

const of = (counts: Record<string, number>) =>
  leftOutSaid(Object.entries(counts).map(([kind, count]) => ({ kind, count })));

test("every number above 0 is said, and nothing when there is none", () => {
  expect(of({ skillsWaiting: 0, skillVersions: 0 })).toEqual([]);
  expect(of({ skillsWaiting: 3, skillsRejected: 1, skillVersions: 5 })).toEqual(
    [
      "Removing your earlier OpenBot also deletes 3 skill suggestions waiting for your review, 1 rejected skill suggestion and 5 old versions of learned skills, including skills that were removed. They don't move here, and this can't be undone.",
    ],
  );
  expect(of({ skillsRejected: 1 })).toEqual([
    "Removing your earlier OpenBot also deletes 1 rejected skill suggestion. It doesn't move here, and this can't be undone.",
  ]);
});

test("recordings and Bot tests in Platform are named only where there are some", () => {
  const recordings =
    "Recordings in Platform don't move. A copy of their records is saved on this computer. Everything else of them is deleted when your earlier OpenBot is removed.";
  const tests =
    "Tests of your Bots in Platform don't move. They're deleted when your earlier OpenBot is removed.";
  expect(of({ platformRecordings: 4, platformBotTests: 1 })).toEqual([
    recordings,
    tests,
  ]);
  expect(of({ platformRecordings: 4, platformBotTests: 0 })).toEqual([
    recordings,
  ]);
  expect(of({ platformBotTests: 2 })).toEqual([tests]);
});

test("a kind this version doesn't know is still said, with its number", () => {
  const [said] = of({ somethingNew: 7 });
  expect(said).toContain("7");
});
