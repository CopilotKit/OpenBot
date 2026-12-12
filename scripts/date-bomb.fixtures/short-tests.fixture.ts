import { test } from "bun:test";

/**
 * Run by scripts/date-bomb.test.ts in a time-of-day leg: a file that puts the leg's clock back as it
 * loads, then runs a hundred short tests, for about two seconds. Beside one-second.fixture.ts, and
 * inside nested-run.fixture.ts.
 */
for (let n = 1; n <= 100; n++) {
  test(`short test ${n}`, async () => {
    await Bun.sleep(20);
  });
}
