import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";

/**
 * Bot Admin's Routines & triggers and a goal's Starts, in the new design's plan panel, in a real
 * browser on the real frame against a stand-in server (plan-admin-routines.fixture.tsx):
 *
 * - The Bot's Routines lead to Routines & triggers, whose items sit inside the panel at every width,
 *   each with its switch beside it, and open to their own view with Back.
 * - A goal's Starts shows its triggers with their switches and options, and an app event that never
 *   starts it says so.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/plan-admin-routines-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each view, light and dark, desktop and phone.
 */
const engines = selectedEngines(process.env.OPENBOT_APP_ENGINES);
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "plan-admin-routines.fixture.tsx")],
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

/**
 * The moment the page's clock is pinned to, in the page's UTC: midday, so every time the fixture
 * makes is today's.
 */
const MIDDAY = new Date("2026-12-16T12:00:00Z");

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
    timezoneId: "UTC",
  });
  page.on("pageerror", (error) => console.error(error));
  // The fixture makes its runs' times off the page's clock ("minutes ago"), so the page draws them
  // at a stated moment (browser-clock-pinned.test.ts), not whatever hour the test happens to run.
  await page.clock.setFixedTime(MIDDAY);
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
  await page.locator("#open-routines").waitFor();
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Every row of the panel inside the panel: nothing runs off its right edge. */
async function expectInside(page: Page, rows: string) {
  const over = await page.evaluate((selector) => {
    const panel = document.querySelector("#side-panel");
    if (!panel) return ["no panel"];
    const edge = panel.getBoundingClientRect().right;
    return [...panel.querySelectorAll<HTMLElement>(selector)]
      .filter((row) => row.getBoundingClientRect().right > edge + 0.5)
      .map((row) => row.outerHTML.slice(0, 80));
  }, rows);
  expect(over).toEqual([]);
}

describe.skipIf(!asked)(
  "Routines & triggers and a goal's Starts in the plan panel",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const [size, viewport] of [
          ["desktop", DESKTOP],
          ["phone", PHONE],
        ] as const)
          test(`${size}, ${theme}, ${engine}`, async () => {
            const page = await open(engine, theme, viewport);
            try {
              await page.locator("#open-routines").click();
              const panel = page.locator("#side-panel");
              // The Bot's Routines, with Routines & triggers under them.
              await panel.locator("[data-plan-admin-routines]").waitFor();
              await style(page);
              await save(page, `routines-${size}-${theme}-${engine}`);
              await panel.locator("[data-plan-admin-routines]").click();
              await panel.locator("[data-plan-admin-item]").first().waitFor();
              await style(page);
              await expectInside(
                page,
                "[data-item-kind], [data-plan-admin-draft]",
              );
              // The box and More triggers sit together: no empty band between them.
              const band = await page.evaluate(() => {
                const box = document.querySelector("[data-routine-composer]");
                const next = box?.nextElementSibling;
                if (!box || !next) return Number.POSITIVE_INFINITY;
                return (
                  next.getBoundingClientRect().top -
                  box.getBoundingClientRect().bottom
                );
              });
              expect(band).toBeLessThan(16);
              // Each item has its switch beside it.
              await expectSettled(() =>
                page.evaluate(
                  () =>
                    [...document.querySelectorAll("[data-item-kind]")].filter(
                      (item) => !item.querySelector("[role=switch]"),
                    ).length,
                ),
              ).toBe(0);
              await save(page, `admin-routines-${size}-${theme}-${engine}`);

              await panel.locator("[data-plan-admin-item]").first().click();
              await panel
                .locator("[data-plan-view=bot-admin-routine]")
                .waitFor();
              // Styled once its details and run history are drawn.
              await panel.locator("[data-run-status]").first().waitFor();
              await panel.getByText("Posts in").first().waitFor();
              await style(page);
              await save(page, `admin-routine-${size}-${theme}-${engine}`);

              await page.keyboard.press("Escape");
              await page.locator("#open-goals").click();
              await panel.locator("#plan-goal-goal_queue").click();
              await panel.locator("[data-goal-starts]").waitFor();
              await panel.locator("[data-trigger-id]").first().waitFor();
              await panel
                .locator("[data-starts=never]")
                .waitFor({ timeout: 5_000 });
              await panel
                .locator("[data-goal-starts]")
                .scrollIntoViewIfNeeded();
              await style(page);
              await expectInside(page, "[data-trigger-id], [data-event]");
              // The warning stands out from the quiet line above it.
              const colours = await page.evaluate(() => {
                const row = document.querySelector("[data-starts=never]");
                const quiet = row?.querySelector(".plan-row-words > em");
                const warning = row?.querySelector("[data-never-starts] span");
                return [quiet, warning].map((one) =>
                  one ? getComputedStyle(one).color : null,
                );
              });
              expect(colours[1]).not.toBeNull();
              expect(colours[1]).not.toBe(colours[0]);
              await save(page, `goal-starts-${size}-${theme}-${engine}`);

              await panel
                .getByRole("button", { name: /^Trigger options for Webhook/ })
                .click();
              await page.locator("[data-trigger-sheet]").waitFor();
              await style(page);
              await save(page, `trigger-sheet-${size}-${theme}-${engine}`);
            } finally {
              await page.close();
            }
          });
  },
);
