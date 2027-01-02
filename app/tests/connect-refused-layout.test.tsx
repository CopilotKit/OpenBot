import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { styler } from "./page-style";
import { test } from "./renderer-crash";

const style = styler({ settle: "finish" });

/**
 * A sign-in the app refused on its own side, in a real browser: what happened is said where the
 * person is, and Connect again sits beside it, inside the page at a desktop window's width and a
 * phone's.
 *
 * Apps as OpenBot's sign-in callback lands on it when Notion's page said no; Gmail's page as the
 * directory sends it back failed; and a card in a conversation whose sign-in tab was closed without
 * an account. connect-refused-in-place.test.tsx and connect-app-card.test.tsx hold the behaviour;
 * this looks at it in the app's stylesheet.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/connect-refused-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as connect-refused-<step>-<engine>-<theme>-<width>.png.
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
const WIDTHS = {
  desktop: { width: 1000, height: 760 },
  phone: { width: 390, height: 844 },
} as const;

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "connect-refused-layout.fixture.tsx")],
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
  theme: "light" | "dark",
  width: keyof typeof WIDTHS,
  path: string,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: WIDTHS[width],
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/connect-refused.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The fixture answers the API itself; anything that reaches the network has nowhere to go.
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/connect-refused.js"></script></body></html>`,
    });
  });
  const join_ = path.includes("?") ? "&" : "?";
  await page.goto(`${ORIGIN}${path}${join_}theme=${theme}`);
  return page;
}

async function shoot(page: Page, step: string, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `connect-refused-${step}-${name}.png`),
  });
}

/** How `selector` sits: inside the window, its button inside it, nothing running off the side. */
function fits(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      const button = element.querySelector("button") as HTMLElement | null;
      const inner = button?.getBoundingClientRect();
      return {
        inside: box.left >= 0 && box.right <= innerWidth,
        buttonInside:
          inner === undefined ||
          (inner.left >= box.left - 1 && inner.right <= box.right + 1),
        sideways: document.documentElement.scrollWidth > innerWidth,
      };
    });
}

describe.skipIf(!asked)("a refused sign-in, said in place", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const width of ["desktop", "phone"] as const) {
        const name = `${engine}-${theme}-${width}`;

        // The longest sentence (access_denied, with its reference line) and a short one.
        for (const reason of ["access_denied", "server_error"] as const)
          test(`Apps: Notion's page said no (${reason}), in ${name}`, async () => {
            const page = await open(
              engine,
              theme,
              width,
              `/connections?connected=failed&app=notion&reason=refused&code=${reason}&ref=cf_0123456789ab`,
            );
            try {
              await page.getByRole("heading").first().waitFor({
                timeout: 15_000,
              });
              await style(page);
              await shoot(page, `apps-${reason}`, name);
              await page
                .locator("[data-connect-refused]")
                .waitFor({ timeout: 15_000 });
              await style(page);
              await shoot(page, `apps-${reason}`, name);
              await expectSettled(() =>
                page.getByRole("button", { name: "Connect again" }).isVisible(),
              ).toBe(true);
              expect(await fits(page, "[data-connect-refused]")).toEqual({
                inside: true,
                buttonInside: true,
                sideways: false,
              });
            } finally {
              await page.close();
            }
          }, 90_000);

        test(`Gmail's page: the directory sent it back failed, in ${name}`, async () => {
          const page = await open(
            engine,
            theme,
            width,
            "/connections/composio-gmail?status=failed",
          );
          try {
            await page.getByRole("heading").first().waitFor({
              timeout: 15_000,
            });
            await style(page);
            await shoot(page, "gmail-page", name);
            await page
              .locator("[data-connect-refused]")
              .waitFor({ timeout: 15_000 });
            await style(page);
            await shoot(page, "gmail-page", name);
            expect(await fits(page, "[data-connect-refused]")).toEqual({
              inside: true,
              buttonInside: true,
              sideways: false,
            });
          } finally {
            await page.close();
          }
        }, 90_000);

        test(`a Bot's card: the sign-in tab closed without an account, in ${name}`, async () => {
          const page = await open(engine, theme, width, "/");
          try {
            const connect = page.getByRole("button", { name: "Connect Gmail" });
            await connect.waitFor({ timeout: 15_000 });
            await connect.click();
            await page
              .getByText("Finish in the tab that opened.")
              .waitFor({ timeout: 15_000 });
            await page.evaluate(() => {
              (window as unknown as { __closeTabs: () => void }).__closeTabs();
              window.dispatchEvent(new Event("focus"));
            });
            await page
              .getByText("Finish in the tab that opened.")
              .waitFor({ state: "detached", timeout: 15_000 });
            await style(page);
            await shoot(page, "card", name);
            await page
              .locator("[data-sign-in-unfinished]")
              .waitFor({ timeout: 15_000 });
            await style(page);
            await shoot(page, "card", name);
            await expectSettled(() => connect.isVisible()).toBe(true);
            expect(await fits(page, "[data-app-access]")).toEqual({
              inside: true,
              buttonInside: true,
              sideways: false,
            });
          } finally {
            await page.close();
          }
        }, 90_000);
      }
});
