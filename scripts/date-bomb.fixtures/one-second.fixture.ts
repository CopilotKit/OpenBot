import { expect, test } from "bun:test";

/**
 * Run by scripts/date-bomb.test.ts through a time-of-day leg (`run --at`): beside
 * short-tests.fixture.ts, whose file puts the leg's clock back as it loads, a one-second wait still
 * reads as a second here only when no other test process runs at the same time; and after
 * time-of-day.fixture.ts, it prints when this file started, which is the leg's moment again.
 */
test("a one-second wait reads as a second on the moved clock", async () => {
  const start = Date.now();
  console.log(`start ${start}`);
  await Bun.sleep(1000);
  const waited = Date.now() - start;
  console.log(`waited ${waited}`);
  expect(waited).toBeGreaterThanOrEqual(900);
  expect(waited).toBeLessThan(5000);
});
