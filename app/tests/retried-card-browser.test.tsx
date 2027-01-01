import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { style } from "./page-style";
import { test } from "./renderer-crash";
import {
  ANSWER,
  CARD_TITLE,
  FAILURES,
  type Failure,
} from "./retried-card.data";

/**
 * A settings call the Bot got wrong and then made again, in a real browser.
 *
 * FOUND IN THE HARNESS ROUND'S LIVE PROOFS (15 Dec 2026): the first call's "Couldn't be read" card
 * stood above the card that worked. Now the miss is the line of work where it stood, with no issue
 * counted, and opened it lists the step; the card that worked is the only card. A miss the Bot
 * stopped at is still its failed card. Both themes, at a phone's width and a desktop's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/retried-card-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page is saved there.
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

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [390, 1000] as const;
const THEMES = ["light", "dark"] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "retried-card-browser.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: (typeof THEMES)[number],
  width: number,
  query: string,
  lastWords: string | RegExp,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?${query}`);
  // The Bot's last words are drawn, so every step before them is too.
  await page.getByText(lastWords).first().waitFor({ timeout: 15_000 });
  await style(page);
  return page;
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // Styled again for what was drawn since, a line opened.
  await style(page);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

function overflows(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );
}

/** The settings cards in view, by state. */
function cardStates(page: Page): Promise<(string | null)[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-settings-card]")].map((card) =>
      card.getAttribute("data-state"),
    ),
  );
}

describe.skipIf(!asked)(
  "a settings call the Bot got wrong, then made again",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const width of WIDTHS) {
          const name = `${engine}-${theme}-${width}`;

          for (const failure of Object.keys(FAILURES) as Failure[])
            test(`(${failure}) one card, the one that worked, and the miss a line of work above it, in ${engine}, ${theme}, at ${width}px`, async () => {
              const page = await open(
                engine,
                theme,
                width,
                `failure=${failure}`,
                ANSWER,
              );
              try {
                await page.getByText(CARD_TITLE).first().waitFor();
                await shoot(page, `retried-${failure}-${name}`);
                await expectSettled(() => cardStates(page)).toEqual(["done"]);
                await expectSettled(() => page.getByRole("alert").count()).toBe(
                  0,
                );
                expect(await overflows(page)).toBe(false);
                // Opened, the miss is a row of its own, inside the column.
                await page
                  .locator("details:not([open]) > summary")
                  .first()
                  .click();
                const steps = page.getByRole("list", { name: "Tool steps" });
                await steps.first().waitFor();
                await expectSettled(() =>
                  steps.first().locator(":scope > li").count(),
                ).toBe(1);
                await shoot(page, `retried-${failure}-opened-${name}`);
                expect(await overflows(page)).toBe(false);
                await expectSettled(() => cardStates(page)).toEqual(["done"]);
              } finally {
                await page.close();
              }
            }, 60_000);

          test(`a miss the Bot stopped at is still its failed card, in ${engine}, ${theme}, at ${width}px`, async () => {
            const page = await open(
              engine,
              theme,
              width,
              "retried=0",
              "I couldn't open that guide.",
            );
            try {
              await shoot(page, `retried-stopped-${name}`);
              await expectSettled(() => cardStates(page)).toEqual(["failed"]);
              expect(await overflows(page)).toBe(false);
            } finally {
              await page.close();
            }
          }, 60_000);
        }
  },
);
