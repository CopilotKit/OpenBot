import { expect, test } from "bun:test";
import { existsSync } from "node:fs";

// A group that ends only once its first test's result is in the runner's log, for
// scripts/ci-run-tests.test.ts, which copies it into a checkout of its own as a test file and makes
// FIXTURE_LATCH when it reads that result. Named *.fixture.ts, it is in no test glob.

test("says it passed", () => {
  expect(1 + 1).toBe(2);
});

test("waits to be let go", async () => {
  const latch = process.env.FIXTURE_LATCH ?? "";
  while (!existsSync(latch)) await Bun.sleep(20);
}, 0);
