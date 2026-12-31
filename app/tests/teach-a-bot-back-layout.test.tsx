import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BrowserApiState } from "@openbot/shared/openbot-browser";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Teach a Bot has a Back to Skills, on screen above its title, in every shape the page takes.
 *
 * Reported on a dogfood (Nathan, #openbot-dogfooding): Teach a Bot is opened from Skills, and nothing on it led back;
 * the left rail was the only way out. Its browser takes the pane, so the page is not a `PageShell`, and it now draws
 * the same Back every sub-screen does (`PageBackLink`) above its title. Where it is a `PageShell` (a window on the
 * desktop, or no browser at all), the Back is `PageShell`'s own bar.
 *
 * In a real browser, Chromium and WebKit (the engine OpenBot Desktop's Mac window draws with), in light and in dark,
 * with the app's stylesheet. The server's answers are served as routes.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/teach-a-bot-back-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each as teach-a-bot-<shape>-<scheme>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const OWN_BROWSER = "/api/v2/organizations/default/people/me/browser";
const PERSON_BROWSER = `person-${"ab12".repeat(8)}`;
const WINDOW = { width: 1280, height: 800 } as const;

type Shape = "screen" | "closed" | "native" | "none";
type Scheme = "light" | "dark";

/** Each press of Open browser that reached the server, on the page open now. */
let opens = 0;

/** The person's browser as the server answers for each shape of the page. */
function stateFor(shape: Shape): BrowserApiState {
  // Shown in the page and closed: the page says so, with Open browser, and opens nothing by itself.
  if (shape === "closed")
    return { ...stateFor("screen"), open: false, tabs: [] };
  if (shape === "none")
    return {
      available: false,
      note: "A browser for you isn't available on this OpenBot yet.",
    } as BrowserApiState;
  if (shape === "native")
    return {
      available: true,
      shows: "native",
      computerId: PERSON_BROWSER,
      open: false,
      narration: "own",
      tabs: [],
    } as BrowserApiState;
  return {
    available: true,
    shows: "screen",
    computerId: PERSON_BROWSER,
    open: true,
    browser: "chromium",
    window: "screen",
    narration: "external",
    recorder: {
      connected: true,
      phase: "idle",
      actions: 0,
      narration: "external",
    },
    tabs: [
      {
        id: "tab-1",
        url: "https://example.com/",
        title: "Example Domain",
        active: true,
      },
    ],
  } as BrowserApiState;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "teach-a-bot-back-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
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
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Teach a Bot in a window, in `shape`, drawn in `scheme`. */
async function open(
  browser: Browser,
  shape: Shape,
  scheme: Scheme,
): Promise<Page> {
  const page = await browser.newPage({
    viewport: WINDOW,
    colorScheme: scheme,
  });
  opens = 0;
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  // The live screen's socket connects and sends no frame: the page keeps its shape without one.
  await page.routeWebSocket(/.*/, () => {});
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/view.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path === OWN_BROWSER) return route.fulfill({ json: stateFor(shape) });
    if (path === `${OWN_BROWSER}/open`) {
      opens += 1;
      return route.fulfill({
        json: {
          ok: true,
          computerId: PERSON_BROWSER,
          browser: "chromium",
          window: "screen",
          narration: "external",
        },
      });
    }
    if (path === "/api/v2/organizations/default/people/me/recordings")
      return route.fulfill({
        json: {
          recordings: [
            {
              id: "refund",
              title: "Refund an order",
              recordedAt: "2026-12-02T14:30:00.000Z",
              ended: "succeeded",
              reason: null,
            },
          ],
          nextCursor: null,
        },
      });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { error: "not found" } });
    // Every other address is the app, as the server serves it for any page.
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${scheme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/view.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/browser`);
  await page.getByRole("heading", { name: "Teach a Bot" }).waitFor();
  await page.getByText("Refund an order").waitFor();
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

describe.skipIf(!asked)("Teach a Bot's Back to Skills", () => {
  for (const engine of selectedEngines(process.env.OPENBOT_APP_ENGINES))
    for (const shape of ["screen", "closed", "native", "none"] as const)
      for (const scheme of ["light", "dark"] as const)
        test(`is on screen above the title and returns to Skills: ${shape}, ${scheme}, in ${engine}`, async () => {
          const browser = browsers.find(([name]) => name === engine)?.[1];
          if (!browser) throw new Error(`no ${engine}`);
          const page = await open(browser, shape, scheme);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `teach-a-bot-${shape}-${scheme}-${engine}.png`,
                ),
              });
            }
            // Arriving opens nothing: a closed browser says so, with the press that opens it, in reach.
            expect(opens).toBe(0);
            if (shape === "closed") {
              const press = page.getByRole("button", { name: "Open browser" });
              for (const [size, viewport] of [
                ["390", { width: 390, height: 844 }],
                ["1440", { width: 1440, height: 900 }],
              ] as const) {
                await page.setViewportSize(viewport);
                await still(page);
                await press.waitFor({ state: "visible", timeout: 10_000 });
                expect(
                  await page.evaluate(
                    () => document.documentElement.scrollWidth <= innerWidth,
                  ),
                ).toBe(true);
                if (shots)
                  await page.screenshot({
                    path: join(
                      shots,
                      `teach-a-bot-closed-${size}-${scheme}-${engine}.png`,
                    ),
                  });
              }
              await page.setViewportSize(WINDOW);
              expect(opens).toBe(0);
            }
            const back = page.getByRole("button", { name: "Skills" });
            const backBox = await back.boundingBox();
            const titleBox = await page
              .getByRole("heading", { name: "Teach a Bot" })
              .boundingBox();
            expect(backBox).not.toBeNull();
            expect(titleBox).not.toBeNull();
            if (!backBox || !titleBox) return;
            // In the window without scrolling, and above the title it leads away from.
            expect(backBox.y).toBeGreaterThanOrEqual(0);
            expect(backBox.y + backBox.height).toBeLessThanOrEqual(titleBox.y);
            await back.click();
            await page.getByRole("heading", { name: "Plugins" }).waitFor();
            expect(new URL(page.url()).pathname).toBe("/skills");
          } finally {
            await page.close();
          }
        }, 60_000);
});
