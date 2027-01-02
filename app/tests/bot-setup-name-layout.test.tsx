import { afterAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { styler } from "./page-style";
import { test } from "./renderer-crash";

const styled = styler({ settle: "still" });

/**
 * A Bot's name on its Setup page, in a real browser, light and dark, wide and on a phone.
 *
 * Emptied, the name shows the same example the New Bot sheet does, "Like Expense Review", so the two
 * read the same and neither looks like a name already typed in. Save with the name empty says
 * "Name is required." where it can be seen, with the name focused.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-setup-name-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each state is saved as <state>-<engine>-<theme>-<width>.png.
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    // The Bot's Setup page with 5000 characters of instructions, so Save sits far below the name.
    entrypoints: [
      join(import.meta.dir, "bot-long-instructions-layout.fixture.tsx"),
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
}, 30_000);

async function launch(name: "chromium" | "webkit"): Promise<Browser> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
  return browser;
}

async function open(
  browser: Browser,
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
  screen: "setup" | "new-bot",
): Promise<Page> {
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
  await page.goto(`${ORIGIN}/?screen=${screen}`, {
    waitUntil: "domcontentloaded",
  });
  return page;
}

async function shoot(page: Page, file: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, file) });
}

/**
 * Whether the whole of an element can be seen: inside the window and inside every box around it
 * that clips what overflows it, as the page's scrolling frame does.
 */
function seen(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return false;
    if (
      box.top < 0 ||
      box.left < 0 ||
      box.bottom > innerHeight ||
      box.right > innerWidth
    )
      return false;
    for (
      let parent = element.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      const style = getComputedStyle(parent);
      if (style.overflowY === "visible" && style.overflowX === "visible")
        continue;
      const clip = parent.getBoundingClientRect();
      if (
        box.top < clip.top - 0.5 ||
        box.bottom > clip.bottom + 0.5 ||
        box.left < clip.left - 0.5 ||
        box.right > clip.right + 0.5
      )
        return false;
    }
    return true;
  });
}

describe.skipIf(!asked)("a Bot's name on its Setup page", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS) {
        const at = `${engine}-${theme}-${window.width}`;

        test(`emptied, it shows New Bot's example, and Save says it is needed where it can be seen, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const browser = await launch(engine);

          // The example New Bot's name shows, to hold Setup's to.
          const sheet = await open(browser, theme, window, "new-bot");
          const newBotName = sheet.getByLabel("Name", { exact: true });
          await newBotName.waitFor();
          const newBotExample = await newBotName.getAttribute("placeholder");
          await sheet.close();

          const page = await open(browser, theme, window, "setup");
          const name = page.getByRole("textbox", { name: "Name", exact: true });
          await name.waitFor();
          await expectSettled(() => name.inputValue()).toBe("Expense Review");
          await name.fill("");
          await styled(page);
          await shoot(page, `setup-name-emptied-${at}.png`);
          const example = await name.getAttribute("placeholder");

          // Save pressed with the name still focused, as Safari and OpenBot Desktop press.
          const save = page.getByRole("button", { name: "Save" });
          await save.scrollIntoViewIfNeeded();
          await save.dispatchEvent("click");
          const error = page.getByText("Name is required.", { exact: true });
          await error.waitFor();
          // Styled again for the error's own classes, which weren't on the page before.
          await styled(page);
          await shoot(page, `setup-name-required-${at}.png`);
          expect(await seen(error)).toBe(true);
          expect(await seen(name)).toBe(true);
          expect(
            await name.evaluate((el) => el === document.activeElement),
          ).toBe(true);

          // The two read the same, and as an example, not as a name already typed in.
          expect(example).toBe("Like Expense Review");
          expect(example).toBe(newBotExample);
          await page.close();
        }, 90_000);
      }
});
