import { requireBrowserGuest } from "../../scripts/local-browser/policy";
import { describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import {
  closedWithItsTest,
  setDefaultTimeout,
  test,
} from "../../tests/support/browser-test";
import { sharedChromium } from "../../tests/support/shared-browser";

/**
 * Tests for renderer-crash.test.ts to run in a process of their own, before
 * renderer-crash-ends.fixture.ts in the same process: a browser test file as OpenBot Desktop's setup
 * window's are, on tests/support/browser-test.ts's `test` with no crash retry, its browser shared
 * (sharedChromium) and never patched by renderer-crash.ts, its limit set for the file with
 * `setDefaultTimeout`, and its tests side by side. A test that runs past that limit while a page
 * wait of Playwright's is still out fails for its time, its page is closed, and nothing it left
 * fails the file. The other fixture, after it in the same process and with no `setDefaultTimeout`,
 * keeps the run's (TEST_TIMEOUT_MS): a file's default is its own.
 */
const FILE_LIMIT_MS = 1_200;
const WAIT_MS = 4_000;

setDefaultTimeout(FILE_LIMIT_MS);

const goes = new Map<string, number>();

function go(name: string): number {
  const count = (goes.get(name) ?? 0) + 1;
  goes.set(name, count);
  console.log(`[go] ${name} ${count}`);
  return count;
}

const browser = () =>
  sharedChromium(async (): Promise<Browser> => {
    requireBrowserGuest();
    const playwright = await import("playwright-core");
    return closedWithItsTest(
      await playwright.chromium.launch({ channel: "chromium" }),
    );
  }, "browser-test-ends");

/** The page the test that ran out of time had open, kept to see that it was closed. */
let leftOpen: Page | undefined;

describe.concurrent("on the file's limit, side by side", () => {
  test("runs out of its time with a wait out", async () => {
    go(
      "on the file's limit, side by side runs out of its time with a wait out",
    );
    leftOpen = await (await browser()).newPage();
    // clock: longer than the file's limit on purpose, as Playwright's 30 s was inside that test's 30 s.
    await leftOpen.waitForFunction(() => false, undefined, {
      timeout: WAIT_MS,
    });
  });
});

// Keeps the file running past the wait left above, so one that failed late would land here.
test("the pages of a test that ran out of time are closed", async () => {
  go("the pages of a test that ran out of time are closed");
  await Bun.sleep(WAIT_MS + 1_000);
  expect(leftOpen?.isClosed()).toBe(true);
}, 20_000);
