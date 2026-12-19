/**
 * Run by scripts/date-bomb.test.ts on a time-of-day leg: loads a second copy of
 * scripts/date-bomb-time-of-day.ts (DATE_BOMB_SECOND_COPY, a copy at another path), as a suite does
 * that imports its helpers from a copy of its own beside the leg's preload. The file's clock must
 * still move once.
 */
import { expect, test } from "bun:test";

const copy = process.env.DATE_BOMB_SECOND_COPY;
if (copy) await import(copy);

test("loads with a second copy of the time-of-day preload", () => {
  expect(copy).toBeTruthy();
});
