import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * Tests for renderer-crash.test.ts to run in a process of their own and read the results of: a test
 * that runs past its limit while a page wait of Playwright's is still out, as new-version-banner's
 * did on CI (main run 49897857435, 16 Dec 2026), and a go given up on after a crash. Each prints one
 * line per go, so the test reading them can count how often each body ran. The wait is longer than
 * the test's limit, as Playwright's 30 s default was inside that test's 30 s: without the harness
 * closing the go's pages, it fails later, between tests, and fails the file.
 *
 * Run with TEST_TIMEOUT_MS=1500, so a test with no limit of its own has the run's 1.5 s.
 */
let browser: Browser;
const goes = new Map<string, number>();

function go(name: string): number {
  const count = (goes.get(name) ?? 0) + 1;
  goes.set(name, count);
  console.log(`[go] ${name} ${count}`);
  return count;
}

/** The test's limit, and how long the wait it leaves out would go on after it. */
const LIMIT_MS = 1_500;
const WAIT_MS = 4_000;

/** A page wait that never holds, of a timeout longer than the test's limit. */
async function waitPastTheTest() {
  const page = await browser.newPage();
  // clock: longer than the test's own limit on purpose, as Playwright's 30 s was inside that test's 30 s.
  await page.waitForFunction(() => false, undefined, { timeout: WAIT_MS });
}

beforeAll(async () => {
  const playwright = await import("playwright-core");
  browser = await playwright.chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser.close();
}, BROWSER_TEARDOWN_MS);

test(
  "runs out of its own time with a wait out",
  async () => {
    go("runs out of its own time with a wait out");
    await waitPastTheTest();
  },
  LIMIT_MS,
);

// No limit of its own: the run's (TEST_TIMEOUT_MS).
test("runs out of the run's time with a wait out", async () => {
  go("runs out of the run's time with a wait out");
  await waitPastTheTest();
});

describe.concurrent("side by side", () => {
  test(
    "runs out of its own time with a wait out",
    async () => {
      go("side by side runs out of its own time with a wait out");
      await waitPastTheTest();
    },
    LIMIT_MS,
  );

  // No limit of its own, and side by side, where bun tells no one its test is over (`atTestEnd`
  // cannot be called there): the run's, kept by the harness.
  test("runs out of the run's time with a wait out", async () => {
    go("side by side runs out of the run's time with a wait out");
    await waitPastTheTest();
  });
});

/** A page the first go opened, kept to see whether it was closed before the second go. */
let leftOpen: Page | undefined;

test("a go given up on after a crash has its pages closed", async () => {
  if (go("a go given up on after a crash has its pages closed") === 1) {
    leftOpen = await browser.newPage();
    const page = await browser.newPage();
    const crashed = page.waitForEvent("crash");
    await page.goto("chrome://crash").catch(() => undefined);
    await crashed;
    await page.evaluate(() => document.title);
  }
  expect(leftOpen?.isClosed()).toBe(true);
}, 60_000);

// Keeps the file running past every wait left above, so one that failed late would land here.
test("runs after the waits would have ended", async () => {
  go("runs after the waits would have ended");
  await Bun.sleep(WAIT_MS + 1_000);
}, 20_000);
