import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A press in the New Bot sheet is never answered only by an error the person can't see.
 *
 * With the name left empty, Bring your own agent, Create Bot and Enter in the name each show
 * "Name is required." under the name, scrolled into view inside the sheet, with the name focused.
 * Create Bot is never a dead button: it is pressable with nothing typed, and so is Create Bot on the
 * address step with no address. The name's example reads as an example, not as a name already
 * typed. In a real browser, light and dark, wide and on a phone, as a person scrolls down to the
 * card and presses it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/new-bot-name-required-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, where a press doesn't move
 * focus off the name, so focusing it again scrolled nothing. With OPENBOT_APP_SHOTS=<dir> each
 * state is saved as <state>-<engine>-<theme>-<width>.png.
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
const THEMES = ["light", "dark"] as const;
/** Short enough that the sheet scrolls to reach the card: a laptop, and a phone the size of an SE. */
const WINDOWS = [
  { width: 1440, height: 700 },
  { width: 375, height: 667 },
];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    // The same New Bot sheet the long-instructions test draws, opened with ?screen=new-bot.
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

let script: string;
if (asked) script = await bundle();
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, 30_000);

/** Style what is on the page now, as the app's build would have, and wait until it is still. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

async function open(
  name: "chromium" | "webkit",
  theme: (typeof THEMES)[number],
  window: { width: number; height: number },
): Promise<Page> {
  const playwright = await import("playwright-core");
  const engine = playwright[name];
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await engine.launch({ channel: "chromium" })
      : await engine.launch();
  browsers.push(browser);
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
  await page.goto(`${ORIGIN}/?screen=new-bot`, {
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
 * that clips what overflows it, as the sheet's scrolling body does.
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

/** Scroll the sheet's body to its end, as a person does to reach the card at the bottom. */
async function scrollToEnd(page: Page) {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll("form *")) {
      if (
        element instanceof HTMLElement &&
        getComputedStyle(element).overflowY === "auto" &&
        element.scrollHeight > element.clientHeight
      )
        element.scrollTop = element.scrollHeight;
    }
  });
  await still(page);
}

describe.skipIf(!asked)(
  "New Bot answers every press where it can be seen",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS) {
          const at = `${engine}-${theme}-${window.width}`;

          test(`an empty name is said and shown, and no button is dead, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const page = await open(engine, theme, window);
            const name = page.getByLabel("Name", { exact: true });
            await name.waitFor();
            await styled(page);
            await shoot(page, `new-bot-opened-${at}.png`);
            // The example reads as an example, not as a name already typed in.
            const example = await name.getAttribute("placeholder");

            /*
             * The card is at the bottom: the person scrolls to it, then presses it. The name took
             * focus when the sheet opened, and in Safari and OpenBot Desktop's window a pressed button
             * doesn't take focus from it, so the press is a click with the name still focused.
             * Focusing the name again then scrolled nothing, and the error stayed out of sight.
             */
            const card = page.getByRole("button", {
              name: /^Bring your own agent/,
            });
            expect(
              await name.evaluate((el) => el === document.activeElement),
            ).toBe(true);
            await scrollToEnd(page);
            await card.dispatchEvent("click");
            const error = page.getByText("Name is required.", { exact: true });
            await error.waitFor();
            // Styled again for the error's own classes, which weren't on the page before.
            await styled(page);
            await shoot(page, `new-bot-byo-empty-name-${at}.png`);
            expect(await seen(error)).toBe(true);
            expect(await seen(name)).toBe(true);
            expect(
              await name.evaluate((el) => el === document.activeElement),
            ).toBe(true);
            await expectSettled(() => name.getAttribute("aria-invalid")).toBe(
              "true",
            );
            // Still on the first step: nothing was skipped past.
            await expectSettled(() =>
              page.getByRole("button", { name: /^LangChain/ }).count(),
            ).toBe(0);

            // Create Bot is never a dead button: pressed with no name, it says why, where it shows.
            await scrollToEnd(page);
            const create = page.getByRole("button", { name: "Create Bot" });
            await expectSettled(() => create.isEnabled()).toBe(true);
            // Pressed as Safari presses it, with the name still focused.
            await create.dispatchEvent("click");
            await still(page);
            expect(await seen(error)).toBe(true);
            expect(
              await name.evaluate((el) => el === document.activeElement),
            ).toBe(true);

            // Enter in the empty name says the same.
            await name.press("Enter");
            await still(page);
            expect(await seen(error)).toBe(true);

            // Named, the card goes on to the frameworks.
            await name.fill("Expense Review");
            await expectSettled(() => error.count()).toBe(0);
            await card.scrollIntoViewIfNeeded();
            await card.click();
            const langChain = page.getByRole("button", { name: /^LangChain/ });
            await langChain.waitFor();
            await styled(page);
            await langChain.click();

            // The address step: Create Bot with no address says so under the address, every time.
            const address = page.getByLabel("Agent address");
            await address.waitFor();
            await styled(page);
            for (const press of [1, 2]) {
              const createHere = page.getByRole("button", {
                name: "Create Bot",
              });
              await expectSettled(() => createHere.isEnabled()).toBe(true);
              await createHere.click();
              const said = page.getByText("Enter your agent's address.", {
                exact: true,
              });
              await said.waitFor();
              await styled(page);
              expect(await seen(said)).toBe(true);
              expect(
                await address.evaluate((el) => el === document.activeElement),
              ).toBe(true);
              if (press === 1)
                await shoot(page, `new-bot-no-address-${at}.png`);
            }
            expect(example).toMatch(/^Like /);
            await page.close();
          }, 90_000);
        }
  },
);
