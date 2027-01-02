import { afterAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * Only an owner removes another owner, as the server holds. Organization settings' Members list, in
 * a real browser, in light and dark, wide and on a phone, for an organization with two owners: an
 * admin is offered Remove on a member's row and on no owner's, and an owner is offered it on both.
 * Drawn from organization-members-remove.fixture.tsx, styled by the app's stylesheet, and the page
 * never scrolls sideways.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/organization-members-remove.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each screen is saved as members-<viewer>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const VIEWERS = ["admin", "owner"] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "organization-members-remove.fixture.tsx"),
    ],
    target: "browser",
    external: ["maplibre-gl"],
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

async function open(
  name: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  viewer: (typeof VIEWERS)[number],
): Promise<Page> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?viewer=${viewer}`, {
    waitUntil: "domcontentloaded",
  });
  // Every row is drawn once the member who can be removed by anybody who manages is.
  await page.getByRole("button", { name: "Remove Sam Ortiz" }).waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

describe.skipIf(!asked)("removing an owner from the Members list", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        for (const viewer of VIEWERS) {
          test(`${viewer === "owner" ? "an owner is" : "an admin is not"} offered Remove on an owner's row, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window, viewer);
            const removes = await page
              .getByRole("button", { name: /^Remove / })
              .evaluateAll((buttons) =>
                buttons.map((button) => button.getAttribute("aria-label")),
              );
            const sideways = await page.evaluate(
              () =>
                document.documentElement.scrollWidth > innerWidth ||
                document.body.scrollWidth > innerWidth,
            );
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `members-${viewer}-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            expect(removes).toEqual(
              viewer === "owner"
                ? [
                    "Remove Ona Lindqvist",
                    "Remove Priya Raman",
                    "Remove Sam Ortiz",
                  ]
                : ["Remove Sam Ortiz"],
            );
            // Dana's own row offers to leave, whatever her role.
            await page
              .getByRole("button", { name: "Leave organization" })
              .waitFor();
            expect(sideways).toBe(false);
            await page.close();
          }, 60_000);
        }
});
