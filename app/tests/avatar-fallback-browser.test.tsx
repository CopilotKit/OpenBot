import { afterAll, beforeAll, describe, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { engines, shoot, style, THEMES } from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * A person's picture that can't load is their initials, never the browser's broken-image icon.
 *
 * FOUND LIVE (16 Dec 2026, OpenBot Cloud): on an artifact's page, the faces of the people who had it
 * open were each a broken-image icon. The artifact's page is served with its own image policy
 * (`img-src 'self' data: blob:`), which refuses the sign-in's picture host, and PersonAvatar drew
 * the picture's address in a bare `<img>` with nothing to stand in when it failed. The same `<img>`
 * draws every member, teammate, commenter and sharer, so a picture that 404s, has gone stale, or
 * sits on a host a page refuses was a broken image in every list of people.
 *
 * Here, in Chromium and WebKit: one person's picture loads, one's is gone (404), one has none, and
 * every face is either a picture that loaded or the person's initials. Then the same page under the
 * artifact page's image policy, where no outside picture may load: every face is initials.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/avatar-fallback-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir>, each case is saved in light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const ORIGIN = "http://openbot.test";
const PICTURES = "https://pictures.test";
/** The artifact page's own image policy, as the server sends it: its own address, data and blobs. */
const ARTIFACT_PAGE_IMAGES = "img-src 'self' data: blob:";
const PICTURE = readFileSync(
  join(import.meta.dir, "..", "public", "apple-touch-icon.png"),
);

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("avatar-fallback.fixture.tsx");
  const playwright = await import("playwright-core");
  await launchBrowserEngines(
    playwright,
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** The screen, with each picture answered as the test says, under `policy` when one is given. */
async function open(
  engine: string,
  theme: (typeof THEMES)[number],
  policy?: string,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 720, height: 520 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  // Each picture the page's policy refuses, as the browser reports it.
  await page.addInitScript(() => {
    const refused: string[] = [];
    (window as unknown as { refused: string[] }).refused = refused;
    document.addEventListener("securitypolicyviolation", (event) => {
      refused.push(event.blockedURI);
    });
  });
  await page.route(`${PICTURES}/**`, (route) =>
    new URL(route.request().url()).pathname === "/olga.png"
      ? route.fulfill({ contentType: "image/png", body: PICTURE })
      : route.fulfill({ status: 404, contentType: "text/plain", body: "" }),
  );
  await page.route(`${ORIGIN}/**`, (route) =>
    new URL(route.request().url()).pathname === "/screens.js"
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8">${policy ? `<meta http-equiv="Content-Security-Policy" content="${policy}">` : ""}</head><body class="bg-background"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
        }),
  );
  await page.goto(`${ORIGIN}/`);
  await page.getByRole("heading", { name: "Quarterly plan" }).waitFor();
  await style(page);
  return page;
}

/**
 * The addresses of the pictures on the page the browser drew nothing for (the broken-image icon),
 * once every picture has loaded or failed.
 */
async function broken(page: Page): Promise<string[]> {
  await page.waitForFunction(() =>
    [...document.images].every((image) => image.complete),
  );
  await still(page);
  return page.evaluate(() =>
    [...document.images]
      .filter((image) => image.naturalWidth === 0)
      .map((image) => image.src),
  );
}

/** How the face named `name` in the viewer's header is drawn. */
async function headerFace(page: Page, name: string): Promise<string> {
  const face = page.getByRole("img", { name, exact: true });
  await face.waitFor();
  if ((await face.locator("img").count()) > 0)
    return (await face
      .locator("img")
      .evaluate((image: HTMLImageElement) => image.naturalWidth > 0))
      ? "picture"
      : "broken";
  return (await face.locator('[data-slot="avatar-fallback"]').count()) > 0
    ? "initials"
    : "nothing";
}

describe.skipIf(!asked)(
  "a picture that can't load is the person's initials",
  () => {
    for (const engine of engines)
      for (const theme of THEMES) {
        test(`one that loads is drawn, one that's gone or missing is initials, in ${engine}, ${theme}`, async () => {
          const page = await open(engine, theme);
          try {
            // Wait for the picture that loads, so the gone one has failed by then too.
            await page
              .getByRole("img", { name: "Olga Kim", exact: true })
              .locator("img")
              .waitFor();
            const gone = await broken(page);
            await shoot(page, `avatar-fallback-${engine}-${theme}`);
            expect(gone).toEqual([]);
            expect(await headerFace(page, "Olga Kim")).toBe("picture");
            expect(await headerFace(page, "Gus Nolan")).toBe("initials");
            expect(await headerFace(page, "Nia Ode")).toBe("initials");
            const list = page.getByRole("region", { name: "People" });
            await expectSettled(() => list.locator("img").count()).toBe(1);
          } finally {
            await page.close();
          }
        }, 30_000);

        test(`under the artifact page's image policy, every face is initials, in ${engine}, ${theme}`, async () => {
          const page = await open(engine, theme, ARTIFACT_PAGE_IMAGES);
          try {
            // The browser has refused both pictures, the one that loads elsewhere and the gone one.
            await page.waitForFunction(
              () =>
                new Set((window as unknown as { refused: string[] }).refused)
                  .size >= 2,
            );
            const gone = await broken(page);
            await shoot(
              page,
              `avatar-fallback-artifact-policy-${engine}-${theme}`,
            );
            expect(gone).toEqual([]);
            for (const name of ["Olga Kim", "Gus Nolan", "Nia Ode"])
              expect(await headerFace(page, name)).toBe("initials");
            const list = page.getByRole("region", { name: "People" });
            await expectSettled(() => list.locator("img").count()).toBe(0);
          } finally {
            await page.close();
          }
        }, 30_000);
      }
  },
);
