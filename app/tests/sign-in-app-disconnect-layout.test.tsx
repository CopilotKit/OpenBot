import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { myConnectionPath } from "./connections-api";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Disconnect on Fireflies.ai's page on OpenBot Desktop, in a real browser, beside Google Sheets'.
 *
 * Fireflies, added as its own MCP server that signs each person in, read "Connected" under "Your
 * account" with nothing to press; Google Sheets, from the directory, has Disconnect and Connect
 * another account under the same row. Now Fireflies has the same Disconnect in the same place, and
 * pressing it ends the account and puts Connect back. sign-in-app-page-disconnect.test.tsx holds the
 * behaviour; this drives it with a real mouse in the app's stylesheet, at a desktop window's width
 * and a phone's, and measures the two rows against each other.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/sign-in-app-disconnect-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as sign-in-app-disconnect-<step>-<engine>-<theme>-<width>.png.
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
  desktop: { width: 1000, height: 900 },
  phone: { width: 390, height: 844 },
} as const;

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "sign-in-app-disconnect-layout.fixture.tsx"),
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
  await page.evaluate(() => {
    // Every motion to its end at once, as Playwright's `animations: "disabled"` does: one that
    // ends is finished, an endless one (a spinner, a scroll-driven fade) cancelled to its start.
    for (const motion of document.getAnimations()) {
      if (Number.isFinite(Number(motion.effect?.getComputedTiming().endTime)))
        motion.finish();
      else motion.cancel();
    }
  });
}

/** The fixture at `path`, in a window `width` wide. */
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
    const at = new URL(route.request().url()).pathname;
    if (at === "/sign-in-app-disconnect.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The fixture answers the API itself; anything that reaches the network has nowhere to go.
    if (at.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/sign-in-app-disconnect.js"></script></body></html>`,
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
    path: join(shots, `sign-in-app-disconnect-${step}-${name}.png`),
    fullPage: true,
  });
}

/** The "Your account" row. */
function accountRow(page: Page): Locator {
  return page
    .locator("[data-slot=item]")
    .filter({ has: page.getByText("Your account", { exact: true }) });
}

/** Where Disconnect sits in its row, and how big it is, in CSS pixels. */
async function disconnectPlace(page: Page) {
  const row = accountRow(page);
  return row.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const button = [...element.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Disconnect",
    );
    if (!button) return null;
    const place = button.getBoundingClientRect();
    const title = element.querySelector("[data-slot=item-title]");
    const titleBox = title?.getBoundingClientRect();
    const footer = button.closest("[data-slot=item-footer]");
    const first = footer?.querySelector("button")?.getBoundingClientRect();
    return {
      inFooter: footer !== null,
      // Where the footer's buttons start, from the row's left edge.
      footerLeft: first ? Math.round(first.left - box.left) : null,
      belowTitle: titleBox ? place.top >= titleBox.bottom : false,
      height: Math.round(place.height),
      fontSize: getComputedStyle(button).fontSize,
      borderRadius: getComputedStyle(button).borderRadius,
    };
  });
}

/** Whether anything runs off the side of the window. */
const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > innerWidth);

/** What the page wrote, in order. */
const events = (page: Page) =>
  page.evaluate(() => (window as unknown as { __events: string[] }).__events);

describe.skipIf(!asked)(
  "Disconnect on an app's page, for an app that signs in",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const width of ["desktop", "phone"] as const) {
          const name = `${engine}-${theme}-${width}`;

          test(`Fireflies.ai has Disconnect where Google Sheets has it, and pressing it puts Connect back, in ${name}`, async () => {
            // Google Sheets first: the row Fireflies has to match.
            const sheetsPage = await open(
              engine,
              theme,
              width,
              "/connections/composio-googlesheets",
            );
            let sheets: Awaited<ReturnType<typeof disconnectPlace>>;
            try {
              await accountRow(sheetsPage)
                .getByRole("button", { name: "Disconnect" })
                .waitFor({ timeout: 15_000 });
              await style(sheetsPage);
              await shoot(sheetsPage, "google-sheets", name);
              sheets = await disconnectPlace(sheetsPage);
              await expectSettled(() =>
                accountRow(sheetsPage)
                  .getByRole("button", { name: /Connect another account/ })
                  .count(),
              ).toBe(1);
            } finally {
              await sheetsPage.close();
            }

            const page = await open(
              engine,
              theme,
              width,
              "/connections/fireflies",
            );
            try {
              // Connected, as the row's Disconnect says, the way Google Sheets' was waited for.
              await accountRow(page)
                .getByRole("button", { name: "Disconnect" })
                .waitFor({ timeout: 15_000 });
              await style(page);
              // Taken before anything is asked of the row, so it shows the page as it is.
              await shoot(page, "fireflies", name);
              expect(await sideways(page)).toBe(false);
              const fireflies = await disconnectPlace(page);
              expect(fireflies).not.toBeNull();
              // The same control, in the same place, at the same size, as Google Sheets'.
              expect(fireflies).toEqual(sheets);

              await accountRow(page)
                .getByRole("button", { name: "Disconnect" })
                .click();
              // Disconnect asks first; its confirm lays out in the column too.
              const asked = page.getByRole("dialog");
              await asked.getByRole("button", { name: "Disconnect" }).waitFor();
              await style(page);
              await shoot(page, "fireflies-asks", name);
              expect(await sideways(page)).toBe(false);
              expect(await events(page)).toEqual([]);
              await asked.getByRole("button", { name: "Disconnect" }).click();
              await accountRow(page)
                .getByRole("button", { name: /^Connect/ })
                .waitFor({ timeout: 15_000 });
              await style(page);
              await shoot(page, "fireflies-disconnected", name);
              expect(await sideways(page)).toBe(false);
              await expectSettled(() =>
                accountRow(page)
                  .getByRole("button", { name: "Disconnect" })
                  .count(),
              ).toBe(0);
              await expectSettled(() => accountRow(page).innerText()).toContain(
                "Connect your Fireflies.ai account so your Bots can use it.",
              );
              expect(await events(page)).toEqual([
                `POST ${myConnectionPath("fireflies", "disconnect")}`,
              ]);
            } finally {
              await page.close();
            }
          }, 90_000);

          test(`Fireflies.ai says what is left to do where it couldn't be asked to end the access, in ${name}`, async () => {
            const page = await open(
              engine,
              theme,
              width,
              "/connections/fireflies?answer=not-asked",
            );
            try {
              const disconnect = accountRow(page).getByRole("button", {
                name: "Disconnect",
              });
              await disconnect.waitFor({ timeout: 15_000 });
              await disconnect.click();
              const asked = page.getByRole("dialog");
              await asked.getByRole("button", { name: "Disconnect" }).waitFor();
              // Styled for the confirm's classes too, which weren't on the page when it was first styled.
              await style(page);
              await asked.getByRole("button", { name: "Disconnect" }).click();
              await page
                .getByText("To remove OpenBot from it too", { exact: false })
                .waitFor({ timeout: 15_000 });
              await style(page);
              await shoot(page, "fireflies-not-asked", name);
              expect(await sideways(page)).toBe(false);
              // Said whole: the step left is the end of the sentence.
              const sentence = accountRow(page).locator(
                "[data-slot=item-description]",
              );
              const clipped = await sentence.evaluate(
                (element) => element.scrollHeight > element.clientHeight + 1,
              );
              expect(clipped).toBe(false);
            } finally {
              await page.close();
            }
          }, 90_000);
        }
  },
);
