import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";

// A group that never ends, for scripts/ci-run-tests.test.ts, which copies it into a checkout of its
// own as a test file. Named *.fixture.ts, it is in no test glob, so the suite never runs it itself.
// Its first test ends; its second starts a process and never ends.

test("finishes first", () => {
  expect(1 + 1).toBe(2);
});

test("never finishes", async () => {
  // In a session of its own, as Playwright starts a browser (setsid): no process group reaches it.
  // Its timer never fires; it only keeps the process running.
  const browser = Bun.spawn(
    [process.execPath, "-e", "setInterval(() => {}, 2 ** 30)"],
    { detached: true, stdin: "ignore", stdout: "ignore", stderr: "inherit" },
  );
  appendFileSync(
    process.env.FIXTURE_PIDS ?? "",
    `${process.pid}\n${browser.pid}\n`,
  );
  await new Promise(() => {});
}, 0);
