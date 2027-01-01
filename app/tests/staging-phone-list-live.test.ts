import { afterAll, beforeAll, describe } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, sep } from "node:path";
import type { Browser, BrowserContext, Page, Route } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { appVite } from "./app-vite";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * LIVE, ON STAGING: A PHONE LISTS THE SAME SUBTHREADS AS A COMPUTER, FOR ONE REAL ACCOUNT.
 *
 * FOUND ON STAGING (1.5, 293): the phone's All Bots showed For review and nothing under Subthreads,
 * no rows and no empty state, while a computer listed five subthreads for the same account. Both had
 * read the same 13 rows with the same filter; the phone's rows never drew, because they looked for
 * their scroller before the list had one (app/src/hooks/use-scroll-parent.ts). A fixture read its
 * rows only once the list opened and never showed it, so this runs against the real thing.
 *
 * The account is our own Clerk test account on staging, already signed in (its saved browser state).
 * The staging test header goes to my-staging.open.bot only, through `context.route`, and is never
 * printed. The front end is this checkout's `vite build`, served in place of staging's own, against
 * staging's real server; with OPENBOT_APP_DIST=staging it is staging's own front end instead (red on
 * 293). Headless, Chromium, at 1280 and 390:
 *
 *   OPENBOT_STAGING_LIVE=1 OPENBOT_STAGING_STATE=<signed-in state.json> \
 *   OPENBOT_STAGING_HEADER_FILE=<file holding the test header> \
 *     bun test app/tests/staging-phone-list-live.test.ts
 *
 * OPENBOT_APP_DIST=<dir> uses a build already made. With OPENBOT_APP_SHOTS=<dir> each surface is
 * saved as staging-list-<surface>.png. Skipped unless asked: it needs the account and the header.
 */
const asked =
  process.env.OPENBOT_STAGING_LIVE === "1" &&
  Boolean(process.env.OPENBOT_STAGING_STATE) &&
  Boolean(process.env.OPENBOT_STAGING_HEADER_FILE);
const shots = process.env.OPENBOT_APP_SHOTS;
const BASE = "https://my-staging.open.bot";
const STAGING = /^https:\/\/my-staging\.open\.bot\//;

const TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
};

let browser: Browser | undefined;
let dist = "";
let made: string | undefined;
let header = "";

beforeAll(async () => {
  if (!asked) return;
  header = readFileSync(
    process.env.OPENBOT_STAGING_HEADER_FILE as string,
    "utf8",
  ).trim();
  dist = process.env.OPENBOT_APP_DIST ?? "";
  if (!dist) {
    made = mkdtempSync(join(tmpdir(), "openbot-staging-list-"));
    dist = made;
    const build = appVite(
      ["build", "--outDir", dist, "--emptyOutDir", "--logLevel", "error"],
      { stdout: "inherit", stderr: "inherit" },
    );
    if ((await build.exited) !== 0) throw new Error("vite build failed");
  }
  const playwright = await import("playwright-core");
  browser = await playwright.chromium.launch({ channel: "chromium" });
}, 600_000);

afterAll(async () => {
  await browser?.close();
  if (made) rmSync(made, { recursive: true, force: true });
}, BROWSER_TEARDOWN_MS);

/** Staging's server, with the test header; the page and its files from this checkout's build. */
async function route(route: Route) {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const withHeader = () =>
    route.continue({
      headers: { ...request.headers(), "x-openbot-staging-test": header },
    });
  if (dist === "staging" || path.startsWith("/api/")) return withHeader();
  const file = normalize(join(dist, path));
  if (
    file.startsWith(`${dist}${sep}`) &&
    !path.endsWith("/") &&
    existsSync(file)
  )
    return route.fulfill({
      contentType:
        TYPES[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream",
      body: readFileSync(file),
    });
  if (request.resourceType() === "document")
    return route.fulfill({
      contentType: "text/html",
      body: readFileSync(join(dist, "index.html")),
    });
  return withHeader();
}

async function surface(phone: boolean): Promise<{
  context: BrowserContext;
  page: Page;
}> {
  if (!browser) throw new Error("no browser");
  const context = await browser.newContext({
    storageState: process.env.OPENBOT_STAGING_STATE,
    viewport: phone
      ? { width: 390, height: 844 }
      : { width: 1280, height: 800 },
    ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
    reducedMotion: "reduce",
  });
  await context.route(STAGING, route);
  const page = await context.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "networkidle", timeout: 60_000 });
  return { context, page };
}

/** Each section's rows as the list draws them: Pinned, For review, Subthreads. */
const drawn = (page: Page, list: string) =>
  page.evaluate((selector) => {
    const root = document.querySelector(selector);
    const rows = (section: string) =>
      [
        ...(root?.querySelectorAll(
          `[data-section="${section}"] [data-chat-key]`,
        ) ?? []),
      ].map((row) => row.getAttribute("data-chat-key"));
    return {
      pinned: rows("pinned"),
      review: rows("review"),
      recent: rows("recent"),
      // Nothing under Subthreads: its empty words, if any.
      empty:
        root
          ?.querySelector('[data-section="recent"] :is(.noHits, .phoneEmpty)')
          ?.textContent?.trim() ?? null,
    };
  }, list);

describe.skipIf(!asked)(
  "a phone lists what a computer lists, live on staging",
  () => {
    test("All Bots on a phone and on a computer: the same subthreads in each section", async () => {
      const desk = await surface(false);
      let computer: Awaited<ReturnType<typeof drawn>>;
      try {
        // The rows the list has read, drawn (a long list draws the first screenful). A real account
        // with subthreads: a list with nothing proves nothing.
        await expectSettled(async () => {
          const now = await drawn(desk.page, "#topicList");
          return now.recent.length + now.review.length;
        }).toBeGreaterThan(0);
        computer = await drawn(desk.page, "#topicList");
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await desk.page.screenshot({
            path: join(shots, "staging-list-computer.png"),
          });
        }
      } finally {
        await desk.context.close();
      }
      const phone = await surface(true);
      try {
        // The Subthreads tab, as a person opens it once Home has read the list.
        await phone.page
          .getByRole("button", { name: "Subthreads", exact: true })
          .last()
          .click();
        /*
         * The same in each section. Of Subthreads, the computer's first few: a phone's rows are
         * taller, so of a long list it may draw fewer, but never none where the computer has some.
         */
        const few = Math.min(computer.recent.length, 4);
        await expectSettled(async () => {
          const onPhone = await drawn(phone.page, "#phoneTopics");
          return {
            pinned: onPhone.pinned,
            review: onPhone.review,
            recent: onPhone.recent.slice(0, few),
            empty: onPhone.empty,
          };
        }).toEqual({
          pinned: computer.pinned,
          review: computer.review,
          recent: computer.recent.slice(0, few),
          empty: computer.empty,
        });
        if (shots)
          await phone.page.screenshot({
            path: join(shots, "staging-list-phone.png"),
          });
      } finally {
        await phone.context.close();
      }
    }, 180_000);
  },
);
