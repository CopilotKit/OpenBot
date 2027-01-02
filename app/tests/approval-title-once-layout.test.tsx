import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import {
  bundle,
  ORIGIN,
  PHONE,
  packageDir,
  restyle,
  THEMES,
  type Theme,
  WIDE,
  type Window,
} from "./artifacts-screens.harness";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(30_000);

/**
 * An approval's card in the decision dock says its title once, drawn in a real browser: stopping two
 * jobs at once, and setting up checks across Bots, in light and dark, at a laptop's width and a
 * phone's. Its body opens with what the summary adds, never the title again (shared/title-once.ts).
 *
 * From the app's own components (approval-title-once-layout.fixture.tsx), with the fixture's server
 * answering as the API does.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/approval-title-once-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each card
 * is saved as title-once-<kind>-<engine>-<theme>-<width>.png.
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

/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2027-01-01T12:00:00Z";

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("approval-title-once-layout.fixture.tsx");
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      await playwright[engine].launch(
        engine === "chromium" ? { channel: "chromium" } : {},
      ),
    );
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(engine: string, theme: Theme, window: Window, at: string) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.clock.setFixedTime(DRAWN_AT);
  await page.goto(`${ORIGIN}${at}`);
  return page;
}

const KINDS = [
  {
    kind: "stop-all",
    at: "/channel/conv-stop",
    title: "Stop 2 jobs in this conversation",
    adds: "Work they already finished stays done",
  },
  {
    kind: "checks-set-up",
    at: "/channel/conv-checks",
    title: "Set up your checks across Bots",
    adds: "A new Bot of yours that hears from 2 of your Bots",
  },
];

describe.skipIf(!asked)("an approval's card says its title once", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of [WIDE, PHONE])
        for (const { kind, at, title, adds } of KINDS) {
          const name = `${kind}-${engine}-${theme}-${size.width}`;
          test(`the dock's ${kind} card, in ${engine} ${theme} at ${size.width}`, async () => {
            const page = await open(engine, theme, size, at);
            try {
              const dock = page.getByRole("region", {
                name: "Pending requests",
              });
              await dock
                .getByRole("heading", { name: title })
                .waitFor({ timeout: 15_000 });
              const body = dock.locator("[data-approval-body]");
              await body.getByText(adds).first().waitFor({ timeout: 15_000 });
              const read = (await body.innerText()).toLowerCase();
              await restyle(page);
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(shots, `title-once-${name}.png`),
                });
              }
              expect(read).not.toContain(title.toLowerCase());
            } finally {
              await page.close();
            }
          }, 90_000);
        }
});
