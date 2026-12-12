import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
} from "bun:test";
import type { Browser, Page, Route } from "playwright-core";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { bundle, ORIGIN } from "./artifacts-screens.harness";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

// A page, a read and a retry's second, in a real browser: well inside this on a loaded runner.
setDefaultTimeout(30_000);

/**
 * `still(page)` WAITS FOR THE PAGE'S READS, NOT ONLY FOR ITS MOVES.
 *
 * The layout tests measure a screen once `still` says it is done. It used to mean only that nothing
 * moved for three frames, and nothing moves while a read is out: the app-access card's layout tests
 * (issues #3740, #3742, #3745, and PR #3699's run) measured the card while its unanswered read was
 * waiting the second TanStack Query waits before asking again, and the card was swapped for the
 * Connect card it falls back to under the test's hands ("Element is not attached to the DOM").
 *
 * Here one card is drawn from one read, through the app's own query client and its retry rule
 * (query-client.ts), and `still` must return only once the read has settled: failed after its retry
 * (the card swapped), or answered late (the answer drawn). A test that holds a read on purpose says
 * so (`heldReads`), and `still` waits only for the moving.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/page-still-reads.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=webkit in Safari's engine, as CI's WebKit job does.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engine =
  (process.env.OPENBOT_APP_ENGINES ?? "chromium").split(",")[0]?.trim() ===
  "webkit"
    ? "webkit"
    : "chromium";

/** How late the slow server answers: many frames, so three quiet ones pass while it is out. */
const LATE_MS = 600;

let browser: Browser | undefined;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("page-still-reads.fixture.tsx");
  const playwright = await import("playwright-core");
  browser = await playwright[engine].launch(
    engine === "chromium" ? { channel: "chromium" } : {},
  );
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

/** The page, with `/api/probe` answered by `probe`. */
async function open(probe: (route: Route) => Promise<void>): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage();
  await page.route(`${ORIGIN}/**`, async (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/probe.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (at === "/api/probe") return probe(route);
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/probe.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "commit" });
  await page.locator("[data-probe]").waitFor({ state: "attached" });
  return page;
}

const drawn = (page: Page) =>
  page.locator("[data-probe]").getAttribute("data-probe");

describe.concurrent.skipIf(!asked)("still waits for the page's reads", () => {
  // still() waits through the shared wait, which a concurrent block ends with itself.
  endWaitsAfterAll();
  test(`a read that fails is waited for through its retry, until the card it falls back to is drawn, in ${engine}`, async () => {
    const page = await open((route) =>
      route.fulfill({ status: 404, json: { detail: "Not found." } }),
    );
    try {
      await still(page);
      // at once: still has returned, so the screen it calls done is the one to read.
      expect(await drawn(page)).toBe("failed");
    } finally {
      await page.close();
    }
  });

  test(`a read answered late is waited for, until its answer is drawn, in ${engine}`, async () => {
    const page = await open(async (route) => {
      await new Promise((resolve) => setTimeout(resolve, LATE_MS));
      await route.fulfill({ json: { said: "Answered late" } });
    });
    try {
      await still(page);
      // at once: still has returned, so the screen it calls done is the one to read.
      expect(await drawn(page)).toBe("answered");
    } finally {
      await page.close();
    }
  });

  test(`a read held on purpose leaves the screen to be looked at while it waits, in ${engine}`, async () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const page = await open(async (route) => {
      await held;
      await route.fulfill({ json: { said: "Answered" } }).catch(() => {});
    });
    try {
      await still(page, { heldReads: true });
      // at once: the read is held, so the screen is the one that waits for it.
      expect(await drawn(page)).toBe("pending");
    } finally {
      answer();
      await page.close();
    }
  });
});
