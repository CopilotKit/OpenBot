import { expect, test } from "bun:test";

/**
 * Run by scripts/date-bomb.test.ts through a time-of-day leg (`run --at`): a test that starts a test
 * run of its own, as a test runner's own tests do. The inner run is on the same clock, and must not
 * put it back under this test, which has been running for a second and a half by then.
 */
test("a test run inside this test leaves its clock running forward", () => {
  const start = Date.now();
  const real = performance.now();
  Bun.sleepSync(1500);
  const inner = Bun.spawnSync([
    process.execPath,
    "test",
    "./scripts/date-bomb.fixtures/short-tests.fixture.ts",
  ]);
  expect(inner.exitCode).toBe(0);
  const moved = Date.now() - start;
  const elapsed = performance.now() - real;
  console.log(`moved ${moved} elapsed ${Math.round(elapsed)}`);
  expect(moved).toBeGreaterThan(elapsed - 500);
});
