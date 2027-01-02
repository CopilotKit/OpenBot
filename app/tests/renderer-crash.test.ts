import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ownBrowsersAsked } from "./browser-engines";

/**
 * A real-browser test the browser's renderer crashed in runs again, up to twice, and so does one where
 * WebKit failed a navigation inside itself ("WebKit encountered an internal error"); nothing else does.
 *
 * The real-browser files take `test` from renderer-crash.ts, because WebKit on Linux crashes its own
 * renderer under CI's load and failed tests for nothing they check. This runs tests written that way
 * (renderer-crash.fixture.ts) in a process of their own, in Chromium, whose `chrome://crash` crashes
 * the renderer on purpose, and reads what ran: a test the renderer crashed in once passes on its
 * second go, one it crashed in twice on its third, a test that fails any other way fails on its
 * first, and one that crashes every time fails after three.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/renderer-crash.test.ts
 */
// Opens its own browsers, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();

/*
 * Each of the fixture's tests gets this long, all its goes together. Three crashes and three new
 * pages took over bun's own 5 seconds under CI's load: bun then failed the test for its time, closed
 * the browser it had left running, and every test after it failed too.
 */
const FIXTURE_TEST_MS = 60_000;

describe.skipIf(!asked)("a renderer crash in a real-browser test", () => {
  test("is run again, up to twice; any other failure is not", async () => {
    const run = Bun.spawn(
      [
        "bun",
        "test",
        `--timeout=${FIXTURE_TEST_MS}`,
        join(import.meta.dir, "renderer-crash.fixture.ts"),
      ],
      {
        cwd: join(import.meta.dir, "..", ".."),
        env: { ...process.env, OPENBOT_APP_BROWSER: "1" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const said = `${await new Response(run.stdout).text()}${await new Response(run.stderr).text()}`;
    await run.exited;
    const goes = (name: string) =>
      said.split("\n").filter((line) => line.startsWith(`[go] ${name} `))
        .length;
    // Bun names a failed test in its output, and a passed one only on a terminal: a test that ran
    // and is not named failed is one that passed.
    const result = (name: string) =>
      said.split("\n").some((line) => line.startsWith(`(fail) ${name} [`))
        ? "fail"
        : goes(name) > 0
          ? "pass"
          : "never ran";

    expect(result("crashes once")).toBe("pass");
    expect(goes("crashes once")).toBe(2);
    expect(result("crashes once, through skipIf")).toBe("pass");
    expect(goes("crashes once, through skipIf")).toBe(2);
    // Twice in a row, as WebKit's home tests have on CI: the third go passes.
    expect(result("crashes twice")).toBe("pass");
    expect(goes("crashes twice")).toBe(3);
    // A crash named only in the failure's words is the browser's failure as well.
    expect(result("the crash is only in the error")).toBe("pass");
    expect(goes("the crash is only in the error")).toBe(2);
    // An assertion that fails is the test's, at once.
    expect(result("fails without a crash")).toBe("fail");
    expect(goes("fails without a crash")).toBe(1);
    // A crash on the last go is not run again.
    expect(result("crashes every time")).toBe("fail");
    expect(goes("crashes every time")).toBe(3);
    expect(said).toContain(
      "The browser's renderer crashed during this test, so it runs again (1 of 2).",
    );
    expect(said).toContain(
      "The browser's renderer crashed during this test, so it runs again (2 of 2).",
    );
    // WebKit failing a navigation inside itself gets the same goes, said as what it was.
    expect(result("WebKit fails a reload once")).toBe("pass");
    expect(goes("WebKit fails a reload once")).toBe(2);
    expect(result("WebKit fails a reload every time")).toBe("fail");
    expect(goes("WebKit fails a reload every time")).toBe(3);
    expect(said).toContain(
      "WebKit failed a navigation inside itself during this test, so it runs again (1 of 2).",
    );
    // Any other failure of a navigation is the test's, at once.
    expect(result("a reload fails some other way")).toBe("fail");
    expect(goes("a reload fails some other way")).toBe(1);
    // A crash's words with no crash behind them (a page the test closed itself) are the test's.
    expect(result("a page closed by the test, not a crash")).toBe("fail");
    expect(goes("a page closed by the test, not a crash")).toBe(1);
    // Through `test.each`, as the files that run each engine in turn write their tests.
    expect(result("crashes once, through each (one)")).toBe("pass");
    expect(goes("crashes once, through each (one)")).toBe(2);
    expect(result("fails without a crash, through each (one)")).toBe("fail");
    expect(goes("fails without a crash, through each (one)")).toBe(1);
    // Chained, as `test.skipIf(!asked).each(rows)` is written: every form is the harness's.
    expect(result("crashes once, chained skipIf and each (one)")).toBe("pass");
    expect(goes("crashes once, chained skipIf and each (one)")).toBe(2);
    expect(result("crashes once, chained serial and if")).toBe("pass");
    expect(goes("crashes once, chained serial and if")).toBe(2);
    // A test that took the whole browser down leaves the next test a browser that works, launched
    // again, rather than failing it for nothing it checks (12 Dec 2026: a set-aside Present test
    // took Chromium down and the test after it failed).
    expect(result("takes the browser down")).toBe("pass");
    expect(result("runs after the browser went down")).toBe("pass");
    expect(goes("runs after the browser went down")).toBe(1);
    expect(said).toContain(
      "The browser was closed by an earlier test, so it was launched again for this one.",
    );
    // `test.skip` and the rest are bun's own: the file loads, and a skipped test never runs.
    expect(goes("skipped, through skip")).toBe(0);
    expect(said).not.toContain("ERR_INVALID_THIS");
  }, 300_000);

  /*
   * A test that runs past its limit while a page wait is still out, as new-version-banner's did on
   * CI (main run 49897857435, 16 Dec 2026): bun failed it for its time and ran it again, and the
   * wait it had left out timed out a moment later, "Unhandled error between tests", which failed
   * the whole file. Its limit its own, its file's or the run's, serial or side by side (where bun
   * tells no one a test is over); on renderer-crash.ts's `test` or on tests/support/browser-test.ts's,
   * as OpenBot Desktop's setup window's files are; and a go given up on after a crash, whose other
   * pages were left open behind it.
   */
  test("leaves nothing running to fail after it", async () => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      OPENBOT_APP_BROWSER: "1",
      // Timed on purpose: the fixtures' tests run past this limit, which is what is under test.
      TEST_TIMEOUT_MS: "1500",
    };
    const run = Bun.spawn(
      [
        "bun",
        "test",
        "--timeout=1500",
        // The file that sets its own default first: the one after it must not inherit it.
        join(import.meta.dir, "browser-test-ends.fixture.ts"),
        join(import.meta.dir, "renderer-crash-ends.fixture.ts"),
      ],
      {
        cwd: join(import.meta.dir, "..", ".."),
        env,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const said = `${await new Response(run.stdout).text()}${await new Response(run.stderr).text()}`;
    await run.exited;
    const failed = (name: string) =>
      said.split("\n").some((line) => line.startsWith(`(fail) ${name} [`));
    const goes = (name: string) =>
      said.split("\n").filter((line) => line.startsWith(`[go] ${name} `))
        .length;

    // Each runs out of time and fails for it, once: nothing it left out fails anything after it.
    expect(failed("runs out of its own time with a wait out")).toBe(true);
    expect(failed("runs out of the run's time with a wait out")).toBe(true);
    expect(
      failed("side by side > runs out of its own time with a wait out"),
    ).toBe(true);
    expect(
      failed("side by side > runs out of the run's time with a wait out"),
    ).toBe(true);
    expect(
      failed(
        "on the file's limit, side by side > runs out of its time with a wait out",
      ),
    ).toBe(true);
    // Each on the harness's clock, never bun's: the four in the file with no default of its own on
    // the run's, the one in the file with one on its file's.
    const timedOutAfter = (ms: number) =>
      said.split(`this test timed out after ${ms}ms`).length - 1;
    expect([timedOutAfter(1500), timedOutAfter(1200)]).toEqual([4, 1]);
    expect(said).not.toContain("Unhandled error between tests");
    expect(failed("the pages of a test that ran out of time are closed")).toBe(
      false,
    );
    expect(goes("the pages of a test that ran out of time are closed")).toBe(1);
    expect(failed("runs after the waits would have ended")).toBe(false);
    expect(goes("runs after the waits would have ended")).toBe(1);
    // A go given up on after a crash has the pages it opened closed before the next go.
    expect(failed("a go given up on after a crash has its pages closed")).toBe(
      false,
    );
    expect(goes("a go given up on after a crash has its pages closed")).toBe(2);
  }, 120_000);
});
