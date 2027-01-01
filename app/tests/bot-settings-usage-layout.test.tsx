import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { setDefaultTimeout, test } from "./renderer-crash";

// Each test opens three pages of a Bot in a real browser, as the panel layout test does: its time.
setDefaultTimeout(120_000);

/**
 * Activity's Changes and Usage, the Usage page and a run's Agent trace in Bot settings, in a real
 * Chromium and WebKit, light and dark, on a computer's screen and a phone's: nothing in the panel
 * runs wider than it, every row keeps the panel's row height, and the day bars and the Most active
 * bars are drawn.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-settings-usage-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each page in each case.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-settings-usage.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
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

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

let script: string;
const browsers: Browser[] = [];
const launched = new Map<string, Promise<Browser>>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

/** Style the page for every class it has drawn so far. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

type Engine = "chromium" | "webkit";
type Theme = "light" | "dark";

async function open(
  engine: Engine,
  theme: Theme,
  viewport: { width: number; height: number },
): Promise<Page> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser = (
      engine === "chromium"
        ? playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch()
    ).then((one) => {
      browsers.push(one);
      return one;
    });
    launched.set(engine, browser);
  }
  const page = await (await browser).newPage({
    viewport,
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
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/**
 * What runs past the panel's body: each element wider than the body it is in, by its text. The
 * panel scrolls down, never sideways.
 */
async function overflowing(page: Page): Promise<string[]> {
  return page.locator("#side-panel-body").evaluate((body) => {
    const edge = body.getBoundingClientRect().right + 0.5;
    return [...body.querySelectorAll<HTMLElement>("*")]
      .filter((element) => element.getBoundingClientRect().right > edge)
      .map(
        (element) =>
          `${element.tagName.toLowerCase()}.${element.className}: ${element.textContent?.slice(0, 40)}`,
      );
  });
}

describe.skipIf(!asked)("Usage, Changes and a trace in Bot settings", () => {
  for (const engine of ["chromium", "webkit"] as const)
    for (const theme of ["light", "dark"] as const)
      for (const [device, viewport] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const) {
        test(`${device}: Activity, Usage and Agent trace sit inside the panel, in ${engine}, ${theme}`, async () => {
          const page = await open(engine, theme, viewport);
          const name = (what: string) => `${what}-${device}-${theme}-${engine}`;
          try {
            await page.locator("#open-bot-settings").waitFor();
            await style(page);
            await page.locator("#open-bot-settings").click();
            await page.getByRole("button", { name: /^Activity/ }).click();
            const changes = page.getByRole("region", { name: "Changes" });
            await changes.getByRole("listitem").first().waitFor();
            await page.getByRole("button", { name: /^Usage/ }).waitFor();
            await style(page);
            expect(await overflowing(page)).toEqual([]);
            // Changes' tabs: the pressed pill lifts off its track, as the design's settings tabs
            // draw it in a Bot's settings (prototype line 1767, `--elevation-set-tabs`).
            expect(
              await changes
                .locator("[data-slot=segmented]")
                .evaluate((tabs) => {
                  const lift = getComputedStyle(tabs).getPropertyValue(
                    "--elevation-set-tabs",
                  );
                  return {
                    token: lift.trim() !== "",
                    drawn: getComputedStyle(tabs, "::before").boxShadow,
                  };
                }),
            ).toEqual({
              token: true,
              drawn: expect.stringContaining("1px 4px"),
            });
            await save(page, name("activity"));
            // Changes and Usage, further down the page.
            await page
              .getByRole("button", { name: /^Usage/ })
              .scrollIntoViewIfNeeded();
            await still(page);
            await save(page, name("activity-changes"));

            await page.getByRole("button", { name: /^Usage/ }).click();
            await page.getByRole("list", { name: "Most active" }).waitFor();
            await style(page);
            expect(await overflowing(page)).toEqual([]);
            // A bar for each day the period has, and one for each of the most active.
            await expectSettled(() =>
              page.locator(".org-days .org-day").count(),
            ).toBeGreaterThan(0);
            const bar = await page
              .locator(".org-tiny-bar > span")
              .first()
              .evaluate((one) => one.getBoundingClientRect().width);
            expect(bar).toBeGreaterThan(0);
            await save(page, name("usage"));
            await page
              .getByRole("list", { name: "Most active" })
              .scrollIntoViewIfNeeded();
            await still(page);
            await save(page, name("usage-most-active"));

            await page.getByRole("button", { name: "Back" }).click();
            await page
              .getByRole("region", { name: "Changes" })
              .getByRole("button", { name: "Conversations" })
              .click();
            await page.getByRole("button", { name: /^View trace: / }).click();
            await page.getByRole("list", { name: "Steps" }).waitFor();
            await style(page);
            await page
              .getByRole("list", { name: "Steps" })
              .getByRole("button")
              .nth(1)
              .click();
            await page.locator('[data-payload="input"]').waitFor();
            await style(page);
            expect(await overflowing(page)).toEqual([]);
            await save(page, name("trace"));
          } finally {
            await page.close();
          }
        });
      }
});
