import { test } from "bun:test";

/**
 * Run by scripts/date-bomb.test.ts beside one-second.fixture.ts: a hundred short tests, each of which
 * puts a time-of-day leg's clock back as it starts, for about two seconds.
 */
for (let n = 1; n <= 100; n++) {
  test(`short test ${n}`, async () => {
    await Bun.sleep(20);
  });
}
