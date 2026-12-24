import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * A search box clears with one press of its ×, and with Escape, in a real browser: the × shows only
 * once something is typed, empties the box, leaves the cursor in it and brings the whole list back;
 * Escape does the same, and in a dialog or a picker clears before it closes. The × is the only one:
 * Safari and Chrome draw their own in a `type="search"` field, and it is hidden.
 *
 * FOUND BY A PERSON ASKING TWICE: OpenBot's search boxes had no × at all. They are now drawn with
 * `SearchInput` and `ComboboxInput`'s `search` (components/ui/search-input.tsx), which
 * search-clear-guard.test.ts holds every search box in the app to. This test holds what those do,
 * drawn in search-clear.fixture.tsx from the app's own primitives.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/search-clear-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI's WebKit job runs it.
 * With OPENBOT_APP_SHOTS=<dir> the box empty and with something typed is saved as
 * search-clear-<engine>-<theme>.png.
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "search-clear.fixture.tsx")],
    target: "browser",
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

/**
 * Every class the primitives draw a search box, a dialog and a picker with, read from their source:
 * the dialog's and the picker's parts are drawn only once open, so the screen alone doesn't show
 * them all.
 */
function primitiveClasses(): string[] {
  const ui = join(APP, "src", "components", "ui");
  return [
    "search-input.tsx",
    "input-group.tsx",
    "input.tsx",
    "button.tsx",
    "dialog.tsx",
    "combobox.tsx",
  ].flatMap((file) =>
    [...readFileSync(join(ui, file), "utf8").matchAll(/"([^"\n]*)"/g)].flatMap(
      (match) => (match[1] ?? "").split(/\s+/),
    ),
  );
}

const browsers = new Map<string, Browser>();
let script: string;
let css: string;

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

async function open(engine: string, theme: "light" | "dark"): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 480, height: 720 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, url.pathname.split("/").pop() ?? "");
    if (url.pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8">${css ? `<style>${css}</style>` : ""}</head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  if (!css) {
    await page.goto(`${ORIGIN}/`);
    await page.getByRole("searchbox", { name: "Search Bots" }).waitFor();
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    css = await stylesheet([...new Set([...classes, ...primitiveClasses()])]);
  }
  await page.goto(`${ORIGIN}/`);
  await page.getByRole("searchbox", { name: "Search Bots" }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** The names of the Bots the list shows. */
const listed = (page: Page) =>
  page
    .getByRole("list", { name: "Bots shown" })
    .getByRole("listitem")
    .allTextContents();

/** What `read` gives once it equals `expected`, or what it gave last after five seconds. */
async function settled<T>(read: () => Promise<T>, expected: T): Promise<T> {
  let last = await read();
  for (let tries = 0; tries < 50; tries++) {
    if (JSON.stringify(last) === JSON.stringify(expected)) break;
    await new Promise((done) => setTimeout(done, 100));
    last = await read();
  }
  return last;
}

/** The name of what has the keyboard's focus. */
const focused = (page: Page) =>
  page.evaluate(
    () => document.activeElement?.getAttribute("aria-label") ?? null,
  );

describe.skipIf(!asked)("a search box's clear, in a real browser", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      test(`the × shows once something is typed, and empties the box, keeps the cursor in it and shows the whole list, in ${engine} ${theme}`, async () => {
        const page = await open(engine, theme);
        try {
          const box = page.getByRole("searchbox", { name: "Search Bots" });
          const clear = page
            .getByRole("region", { name: "Bots" })
            .getByRole("button", { name: "Clear search" });
          // Nothing typed: no ×.
          await expectSettled(() => clear.count()).toBe(0);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.getByRole("region", { name: "Bots" }).screenshot({
              path: join(shots, `search-clear-${engine}-${theme}-empty.png`),
            });
          }
          // Key by key: the first draws the ×, and no key is lost to it.
          await box.pressSequentially("at");
          expect(await listed(page)).toEqual(["Atlas"]);
          await clear.waitFor();
          /*
           * One × only: the browser's own, which Safari and Chrome draw in a search field once
           * something is typed, is gone. WebKit doesn't give a pseudo-element's style to a script,
           * so there it is the screenshot that shows it.
           */
          if (engine === "chromium")
            expect(
              await box.evaluate(
                (input) =>
                  getComputedStyle(input, "::-webkit-search-cancel-button")
                    .appearance,
              ),
            ).toBe("none");
          if (shots)
            await page.getByRole("region", { name: "Bots" }).screenshot({
              path: join(shots, `search-clear-${engine}-${theme}-typed.png`),
            });
          await clear.click();
          await expectSettled(() => box.inputValue()).toBe("");
          expect(await listed(page)).toEqual([
            "Ada",
            "Atlas",
            "Bramble",
            "Clio",
            "Dot",
            "Echo",
          ]);
          expect(await focused(page)).toBe("Search Bots");
          await expectSettled(() => clear.isVisible()).toBe(false);
          // Typing again goes on from the empty box, the cursor still in it.
          await page.keyboard.type("cl");
          expect(await listed(page)).toEqual(["Clio"]);
        } finally {
          await page.close();
        }
      }, 120_000);

  for (const engine of engines)
    test(`Escape empties the box and shows the whole list, a field React doesn't hold included, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        const box = page.getByRole("searchbox", { name: "Search Bots" });
        await box.fill("dot");
        expect(await listed(page)).toEqual(["Dot"]);
        await page.keyboard.press("Escape");
        await expectSettled(() => box.inputValue()).toBe("");
        expect(await listed(page)).toHaveLength(6);
        expect(await focused(page)).toBe("Search Bots");

        const notes = page.getByRole("searchbox", { name: "Search notes" });
        await notes.pressSequentially("ferry");
        await expectSettled(() => notes.inputValue()).toBe("ferry");
        const clearNotes = notes
          .locator("xpath=ancestor::*[@data-slot='input-group'][1]")
          .getByRole("button", { name: "Clear search" });
        await clearNotes.waitFor();
        await page.keyboard.press("Escape");
        await expectSettled(() => notes.inputValue()).toBe("");
        await expectSettled(() => clearNotes.isVisible()).toBe(false);
      } finally {
        await page.close();
      }
    }, 120_000);

  for (const engine of engines)
    test(`in a dialog, Escape empties the box first and closes the dialog only once it is empty, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await page.getByRole("button", { name: "Choose a Bot" }).click();
        const dialog = page.getByRole("dialog", { name: "Choose a Bot" });
        await dialog.waitFor();
        const box = dialog.getByRole("searchbox", {
          name: "Search the Bots to choose",
        });
        await box.fill("echo");
        await dialog.getByRole("button", { name: "Clear search" }).waitFor();
        await page.keyboard.press("Escape");
        await expectSettled(() => box.inputValue()).toBe("");
        await expectSettled(() => dialog.isVisible()).toBe(true);
        expect(await focused(page)).toBe("Search the Bots to choose");
        // The box empty, the next Escape closes the dialog, as it did before.
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      } finally {
        await page.close();
      }
    }, 120_000);

  for (const engine of engines)
    test(`a picker's search clears with its × and with Escape and lists every choice again, in ${engine}`, async () => {
      const page = await open(engine, "light");
      try {
        await page.getByText("Pick a Bot").click();
        const box = page.getByRole("combobox", { name: "Search the picker" });
        await box.waitFor();
        await box.pressSequentially("br");
        const options = () => page.getByRole("option").allTextContents();
        expect(await settled(options, ["Bramble"])).toEqual(["Bramble"]);
        const clear = box
          .locator("xpath=ancestor::*[@data-slot='input-group'][1]")
          .getByRole("button", { name: "Clear search" });
        await clear.click();
        await expectSettled(() => box.inputValue()).toBe("");
        expect(await focused(page)).toBe("Search the picker");
        const every = ["Ada", "Atlas", "Bramble", "Clio", "Dot", "Echo"];
        expect(await settled(options, every)).toEqual(every);
        // Escape with something typed empties it; the list stays open.
        await page.keyboard.type("cl");
        expect(await settled(options, ["Clio"])).toEqual(["Clio"]);
        await page.keyboard.press("Escape");
        await expectSettled(() => box.inputValue()).toBe("");
        expect(await settled(options, every)).toEqual(every);
        // The box empty, the next Escape closes the picker, as it did before.
        await page.keyboard.press("Escape");
        await box.waitFor({ state: "hidden" });
      } finally {
        await page.close();
      }
    }, 120_000);
});
