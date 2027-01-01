/**
 * THE PHONE LIST CHECK, RUN BY HAND AGAINST STAGING: A PHONE LISTS THE SAME SUBTHREADS AS A COMPUTER,
 * FOR ONE REAL ACCOUNT.
 *
 * FOUND ON STAGING (1.5, 293): the phone's All Bots showed For review and nothing under Subthreads,
 * no rows and no empty state, while a computer listed five subthreads for the same account. Both had
 * read the same 13 rows with the same filter; the phone's rows never drew, because they looked for
 * their scroller before the list had one (app/src/hooks/use-scroll-parent.ts). A fixture reads its
 * rows only once the list opens and never showed it, so this runs against the real thing. The guard
 * that holds the cause in CI is app/tests/virtual-scroll-parent.test.ts.
 *
 * WHY BY HAND. It signs in as a real account on live staging, with staging's test header: no CI job
 * has either, and none should reach a live server. It refuses to run in CI.
 *
 * The account is our own Clerk test account on staging, already signed in (its saved browser state).
 * The header goes to my-staging.open.bot only, through `context.route`, and is never printed. The
 * front end is this checkout's `vite build`, served in place of staging's own against staging's real
 * server; `--dist staging` keeps staging's own front end instead (red on 293). Headless Chromium, a
 * computer at 1280 and a phone at 390. Prints pass or fail, and exits 1 on a fail.
 *
 *   bun scripts/phone-list-check.ts --state <signed-in state.json> --header-file <file> \
 *     [--dist <built app dir> | --dist staging] [--shots <dir>]
 *
 * With no --dist it runs `vite build` first, into a folder of its own it removes after.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, sep } from "node:path";
import { parseArgs } from "node:util";
import type { Browser, BrowserContext, Page, Route } from "playwright-core";
import { inCi } from "./model-replay";

const BASE = "https://my-staging.open.bot";
const STAGING = /^https:\/\/my-staging\.open\.bot\//;
const APP = join(import.meta.dir, "..", "app");
/** How long the phone has to draw what the computer drew. */
const DRAW_MS = 60_000;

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

type Drawn = {
  pinned: (string | null)[];
  review: (string | null)[];
  recent: (string | null)[];
  empty: string | null;
};

/** Each section's rows as the list draws them: Pinned, For review, Subthreads. */
const drawn = (page: Page, list: string): Promise<Drawn> =>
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

/** Reads `read` until `done` holds of it or `ms` pass, and gives the last read. */
async function readUntil<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  ms: number,
): Promise<T> {
  const until = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < until) {
    await Bun.sleep(250);
    value = await read();
  }
  return value;
}

async function main(): Promise<number> {
  if (inCi()) {
    console.error(
      "phone-list-check: runs by hand against live staging, never in CI.",
    );
    return 2;
  }
  const { values } = parseArgs({
    options: {
      state: { type: "string" },
      "header-file": { type: "string" },
      dist: { type: "string" },
      shots: { type: "string" },
    },
  });
  if (!values.state || !values["header-file"]) {
    console.error(
      "usage: bun scripts/phone-list-check.ts --state <state.json> --header-file <file> [--dist <dir>|staging] [--shots <dir>]",
    );
    return 2;
  }
  const header = readFileSync(values["header-file"], "utf8").trim();
  let dist = values.dist ?? "";
  let made: string | undefined;
  if (!dist) {
    made = mkdtempSync(join(tmpdir(), "openbot-phone-list-"));
    dist = made;
    const build = Bun.spawn(
      [
        process.execPath,
        "--bun",
        "node_modules/vite/bin/vite.js",
        "build",
        "--outDir",
        dist,
        "--emptyOutDir",
        "--logLevel",
        "error",
      ],
      { cwd: APP, stdout: "inherit", stderr: "inherit" },
    );
    if ((await build.exited) !== 0) {
      rmSync(made, { recursive: true, force: true });
      console.error("phone-list-check: vite build failed");
      return 1;
    }
  }

  /** Staging's server, with the test header; the page and its files from the build. */
  const route = async (route: Route) => {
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
          TYPES[file.slice(file.lastIndexOf("."))] ??
          "application/octet-stream",
        body: readFileSync(file),
      });
    if (request.resourceType() === "document")
      return route.fulfill({
        contentType: "text/html",
        body: readFileSync(join(dist, "index.html")),
      });
    return withHeader();
  };

  const playwright = await import("playwright-core");
  let browser: Browser | undefined;
  try {
    browser = await playwright.chromium.launch({ channel: "chromium" });
    const surface = async (
      phone: boolean,
    ): Promise<{ context: BrowserContext; page: Page }> => {
      const context = await (browser as Browser).newContext({
        storageState: values.state,
        viewport: phone
          ? { width: 390, height: 844 }
          : { width: 1280, height: 800 },
        ...(phone
          ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
          : {}),
        reducedMotion: "reduce",
      });
      await context.route(STAGING, route);
      const page = await context.newPage();
      // Home reads the list before the phone's Subthreads tab opens, as a person's Home does.
      await page.goto(`${BASE}/`, {
        waitUntil: "networkidle",
        timeout: 60_000,
      });
      return { context, page };
    };

    const desk = await surface(false);
    let computer: Drawn;
    try {
      computer = await readUntil(
        () => drawn(desk.page, "#topicList"),
        (now) => now.recent.length + now.review.length > 0,
        DRAW_MS,
      );
      if (values.shots) {
        mkdirSync(values.shots, { recursive: true });
        await desk.page.screenshot({
          path: join(values.shots, "phone-list-computer.png"),
        });
      }
    } finally {
      await desk.context.close();
    }
    if (computer.recent.length + computer.review.length === 0) {
      console.log(
        "fail: the computer lists nothing for this account, so nothing is compared",
      );
      return 1;
    }

    /*
     * The same in each section. Of Subthreads, the computer's first few: a phone's rows are taller,
     * so of a long list it may draw fewer, but never none where the computer has some.
     */
    const few = Math.min(computer.recent.length, 4);
    const expected = JSON.stringify({
      pinned: computer.pinned,
      review: computer.review,
      recent: computer.recent.slice(0, few),
      empty: computer.empty,
    });
    const phone = await surface(true);
    try {
      await phone.page
        .getByRole("button", { name: "Subthreads", exact: true })
        .last()
        .click();
      const shown = async () => {
        const onPhone = await drawn(phone.page, "#phoneTopics");
        return JSON.stringify({
          pinned: onPhone.pinned,
          review: onPhone.review,
          recent: onPhone.recent.slice(0, few),
          empty: onPhone.empty,
        });
      };
      const onPhone = await readUntil(
        shown,
        (now) => now === expected,
        DRAW_MS,
      );
      if (values.shots)
        await phone.page.screenshot({
          path: join(values.shots, "phone-list-phone.png"),
        });
      if (onPhone !== expected) {
        console.log(
          `fail: the phone's All Bots differs from the computer's\n  computer ${expected}\n  phone    ${onPhone}`,
        );
        return 1;
      }
      console.log(
        `pass: the phone lists what the computer lists (${computer.pinned.length} pinned, ${computer.review.length} for review, ${computer.recent.length} subthreads)`,
      );
      return 0;
    } finally {
      await phone.context.close();
    }
  } finally {
    await browser?.close();
    if (made) rmSync(made, { recursive: true, force: true });
  }
}

process.exit(await main());
