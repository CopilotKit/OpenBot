import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Admin, Managed updates in a real browser, light and dark, at a laptop's width and a phone's, in the
 * app's real Admin frame (admin-management-layout.fixture.tsx): on a trial licence, which says what is
 * and is never shared and offers no way to stop, and on a paid one, which does.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/admin-management-layout.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each page is saved as management-<licence>-<state>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = [...selectedEngines(process.env.OPENBOT_APP_ENGINES)];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [1280, 390];
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "admin-management-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [marksPlugin],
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

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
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

const browsers: [string, Browser][] = [];
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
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

async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  // Until nothing that ends is moving and no read is on its way: the app frame's orb pulses for
  // ever, and a conversation starts new animations as it settles, which still() leaves out.
  await still(page);
}

async function openIn(
  engine: string,
  width: number,
  theme: "light" | "dark",
  at: string,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 1500 },
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/management.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/management.js"></script></body></html>`,
    });
  });
  const join_ = at.includes("?") ? "&" : "?";
  await page.goto(`${ORIGIN}${at}${join_}theme=${theme}`);
  return page;
}

async function shoot(page: Page, name: string) {
  await style(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `management-${name}.png`),
    fullPage: true,
  });
}

/** Whether everything in `box` sits inside it, and nothing on the page scrolls sideways. */
function fits(box: Locator) {
  return box.evaluate((element) => {
    const outer = element.getBoundingClientRect();
    const inside = [
      ...element.querySelectorAll("p, button, a, input, li"),
    ].every((child) => {
      const inner = child.getBoundingClientRect();
      // A control's own hidden input (a radio's) is drawn 1px and out of the way, as Base UI hides it.
      return (
        inner.width <= 1 ||
        (inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5)
      );
    });
    return {
      inside,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

/** Each state the server can be in, and what its page says. */
const STATES = {
  connected: "Install ID",
  connecting: "Connecting",
  "waiting-for-approval": "WDJB-MJHT",
  "not-connected": "Not connected",
};

describe.skipIf(!asked)("Managed updates in a browser", () => {
  for (const engine of engines)
    for (const width of WIDTHS)
      for (const theme of ["light", "dark"] as const)
        for (const licence of ["trial", "turned-paid", "paid"])
          test(`${licence}, in ${engine}-${theme}-${width}`, async () => {
            for (const [state, says] of Object.entries(STATES)) {
              const page = await openIn(
                engine,
                width,
                theme,
                `/admin/management?licence=${licence}&state=${state}`,
              );
              try {
                await page
                  .getByText(says, { exact: true })
                  .first()
                  .waitFor({ timeout: 15_000 });
                await shoot(
                  page,
                  `${licence}-${state}-${engine}-${theme}-${width}`,
                );
                await expectSettled(() =>
                  page.getByText("Required on a trial").count(),
                ).toBe(licence === "trial" ? 1 : 0);
                await expectSettled(() =>
                  page.getByText("Shared until OpenBot restarts").count(),
                ).toBe(licence === "turned-paid" ? 1 : 0);
                await expectSettled(() =>
                  page
                    .getByRole("button", { name: /^(Stop|Cancel|Disconnect)$/ })
                    .count(),
                ).toBe(licence === "paid" && state !== "not-connected" ? 1 : 0);
                expect(await fits(page.locator("main").first())).toEqual({
                  inside: true,
                  sideways: false,
                });
              } finally {
                await page.close();
              }
            }
          }, 120_000);
});
