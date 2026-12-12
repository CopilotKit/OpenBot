import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";

/**
 * The composer's model picker names every model whole, on a phone as on a laptop.
 *
 * At a phone's width the popup shares the window between the models and the "Thinking" column,
 * and OpenBot's own model carries its Default tag: the model's name was cut to "GPT-6…." there.
 * Drawn in a real browser, because whether a name fits its row is the browser's layout to decide:
 * each model's name is read whole (nothing clipped across or down), the Default tag and the check
 * stay clear of it, and the popup fits the window, the page's 16px gutter from either side. In
 * light and dark, at 390 and at 1440.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/model-picker-phone-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as model-picker-<engine>-<theme>-<width>.png.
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
const WINDOWS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

/** The vendored marks as data URIs, as Vite's `import.meta.glob` hands them to `@/lib/marks`. */
function marksModule(): string {
  const dir = join(APP, "..", "shared", "marks");
  const marks = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(dir, file)).toString("base64")}`,
      ]),
  );
  return `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`;
}

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "model-picker-phone.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "marks" }, () => ({
            contents: marksModule(),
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

/** Styles what the page draws now: opening the popup drew classes the last sheet was not built for. */
async function restyle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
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

/** Each model row as drawn: its name whole or not, and whether the tag and check stay clear of it. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const popup = document.querySelector("[data-slot=combobox-content]");
    const models = document.querySelector("[role=group][aria-label=Models]");
    const rows = [...(models?.querySelectorAll("[role=option]") ?? [])].map(
      (row) => {
        const name = row.querySelector("[data-slot=model-name]") as HTMLElement;
        const box = name.getBoundingClientRect();
        // Everything else drawn in the row: the Default tag, and the check of the model in use.
        const others = [...row.querySelectorAll("span, svg")]
          .filter((other) => other !== name && !name.contains(other))
          .filter((other) => !other.contains(name))
          .map((other) => other.getBoundingClientRect())
          .filter((rect) => rect.width > 0 && rect.left > box.left);
        return {
          name: name.textContent,
          // How many lines the name takes: a short one fits one, never "GPT-" over "6.1".
          lines: Math.round(
            box.height / Number.parseFloat(getComputedStyle(name).lineHeight),
          ),
          whole:
            name.scrollWidth <= name.clientWidth + 0.5 &&
            name.scrollHeight <= name.clientHeight + 0.5,
          // Beside the name or on a line under it, never over it.
          clear: others.every(
            (rect) =>
              rect.left >= box.right - 0.5 || rect.top >= box.bottom - 0.5,
          ),
        };
      },
    );
    const rect = popup?.getBoundingClientRect();
    // The composer's box the picker's button sits in.
    const box = document
      .querySelector(".rounded-2xl.border")
      ?.getBoundingClientRect();
    return {
      rows,
      // Within the message box's sides, as the app's other popups keep to what opened them.
      alongTheBox:
        rect && box
          ? rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5
          : false,
      inside: rect
        ? rect.left >= -0.5 &&
          rect.right <= innerWidth + 0.5 &&
          rect.top >= -0.5 &&
          rect.bottom <= innerHeight + 0.5
        : false,
      // The page's 16px gutter between the popup and each side of the window.
      gutter: rect
        ? Math.round(Math.min(rect.left, innerWidth - rect.right)) >= 16
        : false,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

describe.skipIf(!asked)("the composer's model picker", () => {
  /*
   * With a model that thinks, the popup is two columns (the models and the thinking levels); with
   * none, the models alone, a narrow column, which is where it hung past the message box.
   */
  /*
   * "alone": no model thinks. "fast": the model in use offers Fast mode, so its Speed rows sit under
   * its thinking levels in the same column.
   */
  for (const variant of ["", "alone", "fast"] as const)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS)
          test(`names every model whole${variant === "alone" ? ", the models alone," : variant === "fast" ? ", with Fast mode offered," : ""} in ${engine}, ${theme}, ${window.width}px`, async () => {
            const alone = variant === "alone";
            const browser = browsers.get(engine);
            if (!browser) throw new Error(`no ${engine}`);
            const page = await browser.newPage({
              viewport: window,
              colorScheme: theme,
              reducedMotion: "reduce",
            });
            page.on("pageerror", (error) => console.error(error));
            const inter = join(
              packageDir("@fontsource-variable/inter"),
              "files",
            );
            await page.route(`${ORIGIN}/**`, (route) => {
              const path = new URL(route.request().url()).pathname;
              if (path === "/screens.js")
                return route.fulfill({
                  contentType: "text/javascript",
                  body: script,
                });
              const font = join(inter, path.split("/").pop() ?? "");
              if (path.startsWith("/files/") && existsSync(font))
                return route.fulfill({ path: font });
              return route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
              });
            });
            try {
              await page.goto(
                `${ORIGIN}/${alone ? "?thinking=none" : variant === "fast" ? "?fast=1" : ""}`,
              );
              const trigger = page.getByRole("combobox", { name: /^Model:/ });
              await trigger.waitFor();
              await restyle(page);
              await page.evaluate(() => document.fonts.ready);
              await trigger.click();
              await page
                .getByRole("option", { name: /GPT-4\.1 Mini/ })
                .waitFor();
              // Off the trigger, so its tooltip isn't drawn over the popup's corner.
              await page.mouse.move(0, 0);
              await restyle(page);
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `model-picker${variant ? `-${variant}` : ""}-${engine}-${theme}-${window.width}.png`,
                  ),
                });
              }
              const drawn = await measured(page);
              expect(drawn.rows.map((row) => row.name)).toEqual([
                "GPT-6.1 Terra",
                "GPT-4.1 Mini",
                "GPT-4.1",
                "Claude Sonnet 4.5 (September 2025)",
              ]);
              expect(drawn.rows.filter((row) => !row.whole)).toEqual([]);
              // A short name keeps one line; the Default tag goes under it where both don't fit.
              expect(drawn.rows.slice(0, 3).map((row) => row.lines)).toEqual([
                1, 1, 1,
              ]);
              expect(drawn.rows.filter((row) => !row.clear)).toEqual([]);
              expect(drawn.inside).toBe(true);
              // Never nearer a side of the window than the page's own gutter: at 5px it was.
              expect(drawn.gutter).toBe(true);
              // Never hanging past the message box: started from the button's left, it did by 150px.
              expect(drawn.alongTheBox).toBe(true);
              expect(drawn.sideways).toBe(false);
              if (variant === "fast") {
                // Standard and Fast, under the levels, each inside the popup and reachable.
                const popup = await page
                  .locator("[data-slot=combobox-content]")
                  .boundingBox();
                for (const name of ["Speed: Standard", "Speed: Fast"]) {
                  const option = page.getByRole("option", { name });
                  await option.scrollIntoViewIfNeeded();
                  const box = await option.boundingBox();
                  expect(
                    box !== null &&
                      popup !== null &&
                      box.x >= popup.x - 0.5 &&
                      box.x + box.width <= popup.x + popup.width + 0.5,
                  ).toBe(true);
                }
              }
            } finally {
              await page.close();
            }
          }, 60_000);
});

/*
 * On a phone the "Thinking" levels go under the models, and both share the window's height. With
 * several providers on a rail and a model that thinks at five levels, the levels took all the room
 * they wanted and left the models one row, the rows above the pick scrolled away under the search.
 * At an iPhone's whole window, and at a shorter one that leaves the popup about the 425 points it
 * had in the report, under Safari's bars and over the composer: on first open
 * the models show several rows, and every model and every level can be scrolled to and pressed.
 */
const PHONES = [
  { width: 390, height: 844 },
  { width: 390, height: 600 },
];

describe.skipIf(!asked)("the composer's model picker on a phone", () => {
  for (const engine of engines)
    for (const window of PHONES)
      test(`keeps the models usable beside the thinking levels, several providers, in ${engine}, ${window.width}x${window.height}`, async () => {
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: window,
          colorScheme: "light",
          reducedMotion: "reduce",
        });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const inter = join(packageDir("@fontsource-variable/inter"), "files");
        await page.route(`${ORIGIN}/**`, (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path === "/screens.js")
            return route.fulfill({
              contentType: "text/javascript",
              body: script,
            });
          const font = join(inter, path.split("/").pop() ?? "");
          if (path.startsWith("/files/") && existsSync(font))
            return route.fulfill({ path: font });
          if (path.startsWith("/api/"))
            return route.fulfill({ status: 404, body: "" });
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
          });
        });
        try {
          await page.goto(`${ORIGIN}/?providers=several`);
          const trigger = page.getByRole("combobox", { name: /^Model:/ });
          await trigger.waitFor();
          await restyle(page);
          await page.evaluate(() => document.fonts.ready);
          await trigger.click();
          const models = page.getByRole("group", { name: "Models" });
          const thinking = page.getByRole("group", { name: "Thinking" });
          await models.getByRole("option").first().waitFor();
          await page.mouse.move(0, 0);
          await restyle(page);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `model-picker-phone-several-${engine}-${window.width}x${window.height}.png`,
              ),
            });
          }
          /** The options of a group drawn whole where the person can see them, as it stands. */
          const shownWhole = (group: typeof models) =>
            group.evaluate((element) => {
              const within = (rect: DOMRect, outer?: DOMRect) =>
                outer !== undefined &&
                rect.top >= outer.top - 0.5 &&
                rect.bottom <= outer.bottom + 0.5;
              const popup = element
                .closest("[data-slot=combobox-content]")
                ?.getBoundingClientRect();
              const box = element.getBoundingClientRect();
              return [...element.querySelectorAll("[role=option]")]
                .map((option) => option.getBoundingClientRect())
                .filter(
                  (rect) =>
                    rect.height > 0 &&
                    within(rect, box) &&
                    within(rect, popup) &&
                    rect.top >= 0 &&
                    rect.bottom <= innerHeight,
                ).length;
            });
          // On first open, the models are a list, not one row.
          expect(await shownWhole(models)).toBeGreaterThanOrEqual(3);
          // And the levels show too, at least the first, so the person sees they are there.
          expect(await shownWhole(thinking)).toBeGreaterThanOrEqual(1);
          // Where the window has room for all of it, all of it shows and nothing scrolls.
          if (window.height === 844) {
            const scrolls = (group: typeof models) =>
              group.evaluate(
                (element) => element.scrollHeight > element.clientHeight + 1,
              );
            expect([await scrolls(models), await scrolls(thinking)]).toEqual([
              false,
              false,
            ]);
            expect(await shownWhole(models)).toBe(7);
            expect(await shownWhole(thinking)).toBe(5);
          }
          /** Scrolled to, the option is what a press at its middle lands on. */
          const reachable = async (
            option: ReturnType<typeof page.getByRole>,
          ) => {
            await option.scrollIntoViewIfNeeded();
            return option.evaluate((element) => {
              const rect = element.getBoundingClientRect();
              const hit = document.elementFromPoint(
                rect.left + rect.width / 2,
                rect.top + rect.height / 2,
              );
              return hit !== null && element.contains(hit);
            });
          };
          const modelOptions = await models.getByRole("option").all();
          expect(modelOptions.length).toBe(7);
          for (const option of modelOptions)
            expect(await reachable(option)).toBe(true);
          const levels = await thinking.getByRole("option").all();
          expect(levels.length).toBe(5);
          for (const option of levels)
            expect(await reachable(option)).toBe(true);
          // A search that leaves one model gives the levels the room the models gave up.
          const before = await shownWhole(thinking);
          await page
            .getByRole("combobox", { name: /Search models/ })
            .fill("Opus 5.5");
          await models.getByRole("option").first().waitFor();
          await expectSettled(() => models.getByRole("option").count()).toBe(1);
          await still(page);
          // Counted scrolled to the last level, as `before` was: the search leaves the column
          // where it was, and where that is depends on the font's line heights.
          await levels[levels.length - 1]?.scrollIntoViewIfNeeded();
          await still(page);
          if (shots)
            await page.screenshot({
              path: join(
                shots,
                `model-picker-phone-several-searched-${engine}-${window.width}x${window.height}.png`,
              ),
            });
          expect(await shownWhole(thinking)).toBeGreaterThanOrEqual(
            Math.min(5, before + 1),
          );
          // The popup still keeps to the window.
          const rect = await steadyBox(
            page.locator("[data-slot=combobox-content]"),
          );
          expect(rect).not.toBeNull();
          if (rect) {
            expect(rect.y).toBeGreaterThanOrEqual(-0.5);
            expect(rect.y + rect.height).toBeLessThanOrEqual(
              window.height + 0.5,
            );
          }
          // Sharing the height reports no error ("ResizeObserver loop completed", once).
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);
});

/*
 * Every mode's popup keeps to the message box, wherever the composer puts the picker: at the row's
 * end (home) or at its start, after the plus (a conversation, a new conversation).
 *
 * Simplified and Auto draw their own popup, a popover, not the list's: it started at Base UI's 5px
 * from a phone's edge, where the list keeps the page's 16px gutter. And every popup lined up with
 * the trigger's far end: once the trigger named its model ("Claude Opus 5.5 · High"), a picker at
 * the row's start opened out past the box's left side on a wide window, by 285px.
 */
const POPUP = {
  all: "[data-slot=combobox-content]",
  simplified: "[data-slot=model-picker-simple]",
  auto: "[data-slot=model-picker-simple]",
} as const;

describe.skipIf(!asked)("the composer's popup, in each mode", () => {
  for (const mode of ["all", "simplified", "auto"] as const)
    for (const at of ["start", "end"] as const)
      for (const engine of engines)
        for (const theme of THEMES)
          for (const window of WINDOWS)
            test(`keep to the message box and the page's gutter, ${mode}, at the row's ${at}, in ${engine}, ${theme}, ${window.width}px`, async () => {
              const browser = browsers.get(engine);
              if (!browser) throw new Error(`no ${engine}`);
              const page = await browser.newPage({
                viewport: window,
                colorScheme: theme,
                reducedMotion: "reduce",
              });
              page.on("pageerror", (error) => console.error(error));
              const inter = join(
                packageDir("@fontsource-variable/inter"),
                "files",
              );
              await page.route(`${ORIGIN}/**`, (route) => {
                const path = new URL(route.request().url()).pathname;
                if (path === "/screens.js")
                  return route.fulfill({
                    contentType: "text/javascript",
                    body: script,
                  });
                const font = join(inter, path.split("/").pop() ?? "");
                if (path.startsWith("/files/") && existsSync(font))
                  return route.fulfill({ path: font });
                return route.fulfill({
                  contentType: "text/html",
                  body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
                });
              });
              try {
                await page.goto(`${ORIGIN}/?mode=${mode}&at=${at}`);
                const trigger = page.locator("[data-slot=composer-model]");
                await trigger.waitFor();
                await restyle(page);
                await page.evaluate(() => document.fonts.ready);
                await trigger.click();
                await page.locator(POPUP[mode]).waitFor({ state: "attached" });
                await page.mouse.move(0, 0);
                await restyle(page);
                if (shots) {
                  mkdirSync(shots, { recursive: true });
                  await page.screenshot({
                    path: join(
                      shots,
                      `model-picker-${mode}-${at}-${engine}-${theme}-${window.width}.png`,
                    ),
                  });
                }
                const drawn = await page.evaluate((popup) => {
                  const rect = document
                    .querySelector(popup)
                    ?.getBoundingClientRect();
                  const box = document
                    .querySelector(".rounded-2xl.border")
                    ?.getBoundingClientRect();
                  return {
                    alongTheBox:
                      rect && box
                        ? rect.left >= box.left - 0.5 &&
                          rect.right <= box.right + 0.5
                        : false,
                    inside: rect
                      ? rect.left >= -0.5 &&
                        rect.right <= innerWidth + 0.5 &&
                        rect.top >= -0.5 &&
                        rect.bottom <= innerHeight + 0.5
                      : false,
                    gutter: rect
                      ? Math.round(
                          Math.min(rect.left, innerWidth - rect.right),
                        ) >= 16
                      : false,
                    sideways: document.documentElement.scrollWidth > innerWidth,
                  };
                }, POPUP[mode]);
                expect(drawn).toEqual({
                  alongTheBox: true,
                  inside: true,
                  gutter: true,
                  sideways: false,
                });
              } finally {
                await page.close();
              }
            }, 60_000);
});

/*
 * EVERY CONNECTED PROVIDER CAN BE SEEN AND PRESSED. A tester had a ChatGPT plan, a Claude plan, a
 * Google Gemini key and a Grok sign-in connected, and the rail showed Anthropic and OpenAI alone:
 * Google Gemini, Grok and Amazon Bedrock have no mark we may use (shared/ai-provider-brands.ts), so
 * their buttons drew nothing at all. Each button must draw its provider, a mark or its name, whole
 * and inside the button, in All models' rail and in Simplified's row; and pressing one in the rail
 * shows that provider's models.
 */
const EVERY_PROVIDER = [
  { button: /^Claude plan/, model: /Claude Opus 5\.5/ },
  { button: /^ChatGPT plan/, model: /GPT-6\.2 Sol/ },
  { button: /^Google Gemini API key/, model: /Gemini 3\.8 Flash/ },
  { button: /^Grok sign-in/, model: /Grok 4\.7/ },
  { button: /^Amazon Bedrock API key/, model: /Claude Sonnet 5\.5/ },
  { button: /OpenAI-compatible/, model: /qwen3/ },
];

describe.skipIf(!asked)("every connected provider in the picker", () => {
  for (const mode of ["all", "simplified"] as const)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS)
          test(`draws each provider's button with its mark or name, ${mode}, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const browser = browsers.get(engine);
            if (!browser) throw new Error(`no ${engine}`);
            const page = await browser.newPage({
              viewport: window,
              colorScheme: theme,
              reducedMotion: "reduce",
            });
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message));
            const inter = join(
              packageDir("@fontsource-variable/inter"),
              "files",
            );
            await page.route(`${ORIGIN}/**`, (route) => {
              const path = new URL(route.request().url()).pathname;
              if (path === "/screens.js")
                return route.fulfill({
                  contentType: "text/javascript",
                  body: script,
                });
              const font = join(inter, path.split("/").pop() ?? "");
              if (path.startsWith("/files/") && existsSync(font))
                return route.fulfill({ path: font });
              if (path.startsWith("/api/"))
                return route.fulfill({ status: 404, body: "" });
              return route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
              });
            });
            try {
              await page.goto(`${ORIGIN}/?providers=every&mode=${mode}`);
              const trigger = page.locator("[data-slot=composer-model]");
              await trigger.waitFor();
              await restyle(page);
              await page.evaluate(() => document.fonts.ready);
              await trigger.click();
              const providers = page.getByRole("group", {
                name: "AI providers",
              });
              await providers.waitFor();
              await page.mouse.move(0, 0);
              await restyle(page);
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `model-picker-every-provider-${mode}-${engine}-${theme}-${window.width}.png`,
                  ),
                });
              }
              const buttons = providers.getByRole("button");
              await expectSettled(() => buttons.count()).toBe(
                EVERY_PROVIDER.length,
              );
              /** What each button draws: a mark or a word, seen whole and inside the button. */
              const drawn = await buttons.evaluateAll((all) =>
                all.map((button) => {
                  const box = button.getBoundingClientRect();
                  const inside = (rect: DOMRect) =>
                    rect.left >= box.left - 0.5 &&
                    rect.right <= box.right + 0.5 &&
                    rect.top >= box.top - 0.5 &&
                    rect.bottom <= box.bottom + 0.5;
                  const shown = [...button.querySelectorAll("*")].filter(
                    (element) => {
                      const rect = element.getBoundingClientRect();
                      if (rect.width < 4 || rect.height < 4) return false;
                      const style = getComputedStyle(element);
                      if (
                        style.visibility === "hidden" ||
                        style.opacity === "0"
                      )
                        return false;
                      const picture =
                        element.tagName === "IMG" ||
                        element.tagName.toLowerCase() === "svg";
                      const words =
                        element.children.length === 0 &&
                        (element.textContent ?? "").trim().length > 0;
                      return picture || words;
                    },
                  );
                  return {
                    name: button.getAttribute("aria-label"),
                    draws: shown.length > 0,
                    whole: shown.every(
                      (element) =>
                        inside(element.getBoundingClientRect()) &&
                        element.scrollWidth <= element.clientWidth + 0.5,
                    ),
                  };
                }),
              );
              expect(drawn.filter((one) => !one.draws || !one.whole)).toEqual(
                [],
              );
              // In the rail, each button shows its own provider's models.
              if (mode === "all") {
                const models = page.getByRole("group", { name: "Models" });
                for (const one of EVERY_PROVIDER) {
                  await providers
                    .getByRole("button", { name: one.button })
                    .click();
                  await models
                    .getByRole("option", { name: one.model })
                    .first()
                    .waitFor();
                }
              }
              expect(errors).toEqual([]);
            } finally {
              await page.close();
            }
          }, 60_000);
});
