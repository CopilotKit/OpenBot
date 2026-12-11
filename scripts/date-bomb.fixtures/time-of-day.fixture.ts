import { expect, test } from "bun:test";

/**
 * Run by scripts/date-bomb.test.ts through a time-of-day leg (`run --at`): each test prints the
 * clock it starts at, and the second the clock a process it spawns reads. The first takes a second
 * and a half, so the second starting at the same moment again shows the clock was put back.
 */
test("the first test", async () => {
  console.log(`first ${Date.now()}`);
  await Bun.sleep(1500);
});

test("the second test, and a process it spawns", () => {
  console.log(`second ${Date.now()}`);
  const child = Bun.spawnSync([
    process.execPath,
    "-e",
    "console.log(Date.now())",
  ]);
  expect(child.exitCode).toBe(0);
  console.log(`child ${child.stdout.toString().trim()}`);
});
