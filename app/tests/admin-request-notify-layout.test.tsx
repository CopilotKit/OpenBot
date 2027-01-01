import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The screens an admin hears about requests for apps on, in a real browser: Settings,
 * Notifications with its Requests for connectors row, and Admin, Apps opened from a notice, with the
 * request marked and focused, the count on Apps in the sidebar, and the line for a request no longer
 * waiting. Nothing runs off its row or sideways at a desktop app's width or a phone's.
 * admin-request-notify.test.tsx and access-requests.test.tsx hold the behaviour.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/admin-request-notify-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page is saved as admin-request-<screen>-<engine>-<theme>-<width>.png.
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
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";
const WIDTHS = [1280, 390];
const GONE =
  "That request isn't waiting anymore. It was approved, dismissed, or closed.";

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "admin-request-notify-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
}

/** The fixture at `path`, `width` wide. */
async function open(
  engine: string,
  theme: "light" | "dark",
  width: number,
  path: string,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 900 },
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
    const requested = new URL(route.request().url()).pathname;
    if (requested === "/admin-request-notify.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, requested.split("/").pop() ?? "");
    if (requested.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The fixture answers the API itself; anything that reaches the network has nowhere to go.
    if (requested.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/admin-request-notify.js"></script></body></html>`,
    });
  });
  const separator = path.includes("?") ? "&" : "?";
  await page.goto(`${ORIGIN}${path}${separator}theme=${theme}`);
  return page;
}

/** Whether everything in `box` sits inside it, and nothing on the page scrolls sideways. */
function fits(box: Locator) {
  return box.evaluate((element) => {
    const outer = element.getBoundingClientRect();
    const inside = [...element.querySelectorAll("p, span, button, a")].every(
      (child) => {
        const inner = child.getBoundingClientRect();
        return (
          inner.width === 0 ||
          (inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5)
        );
      },
    );
    return {
      inside,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

/** Saved for a person to look at, when asked. */
async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `admin-request-${name}.png`),
    fullPage: true,
  });
}

describe.skipIf(!asked)("telling an admin about requests for apps", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const width of WIDTHS) {
        const where = `${engine}-${theme}-${width}`;

        test(`Settings, Notifications has a row for requests, in ${where}`, async () => {
          const page = await open(
            engine,
            theme,
            width,
            "/settings/notifications",
          );
          try {
            await page.getByText("Where updates go").waitFor();
            const push = page.getByRole("switch", {
              name: "Someone requests a connector by Push",
            });
            // clock: a look for something that may not come, so it stops looking after this long.
            await push.waitFor({ timeout: 5_000 }).catch(() => undefined);
            await style(page);
            await shoot(page, `notifications-${where}`);
            const row = page
              .locator("[data-slot=item]")
              .filter({ hasText: "Someone requests a connector" });
            await expectSettled(() => row.count()).toBe(1);
            await expectSettled(() => push.getAttribute("aria-checked")).toBe(
              "true",
            );
            await expectSettled(() =>
              page
                .getByRole("switch", {
                  name: "Someone requests a connector by Email",
                })
                .getAttribute("aria-checked"),
            ).toBe("false");
            expect(await fits(row)).toEqual({ inside: true, sideways: false });
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`Admin, Apps opened from a notice marks its request, in ${where}`, async () => {
          const page = await open(
            engine,
            theme,
            width,
            "/admin/plugins?request=req_notion",
          );
          try {
            const row = page.locator('[data-request="req_notion"]');
            await row.waitFor({ timeout: 15_000 });
            await page
              .getByRole("heading", { name: "Connectors", level: 1 })
              .waitFor();
            await style(page);
            await shoot(page, `apps-marked-${where}`);
            await expectSettled(() => row.getAttribute("data-marked")).toBe(
              "true",
            );
            expect(
              await row.evaluate(
                (element) => document.activeElement === element,
              ),
            ).toBe(true);
            // Scrolled to: the row is on screen.
            const box = await row.boundingBox();
            expect(box && box.y >= 0 && box.y < 900).toBe(true);
            expect(await fits(row)).toEqual({ inside: true, sideways: false });
            const policy = page.locator("section", {
              has: page.getByRole("heading", {
                name: "Approved connectors",
                exact: true,
              }),
            });
            const allowlist = policy.getByRole("switch", {
              name: "Only approved connectors",
            });
            await allowlist.scrollIntoViewIfNeeded();
            await expectSettled(() =>
              allowlist.getAttribute("aria-checked"),
            ).toBe("false");
            expect(await fits(policy)).toEqual({
              inside: true,
              sideways: false,
            });
            await shoot(page, `approved-connectors-${where}`);
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`Admin, Apps says when a notice's request is no longer waiting, in ${where}`, async () => {
          const page = await open(
            engine,
            theme,
            width,
            "/admin/plugins?request=req_gone",
          );
          try {
            await page.locator('[data-request="req_gmail"]').waitFor({
              timeout: 15_000,
            });
            await style(page);
            await shoot(page, `apps-gone-${where}`);
            await expectSettled(() =>
              page.getByRole("status").first().textContent(),
            ).toBe(GONE);
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
