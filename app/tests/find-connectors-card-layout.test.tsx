import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * `find_connectors`' card holds its layout in the conversation's column, in the new design, in light
 * and dark, wide and at a phone's width: its rows are Add connector's rows, the same mark at the same
 * size, stacked one under another, a long action wrapping inside the card, and nothing spilling out
 * of it or past the column.
 *
 * Drawn in a real browser (find-connectors-card-layout.fixture.tsx): the card for a search that
 * found four of 42, one while it searches, and one that found nothing; beside them, Add connector
 * reading the same directory.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/find-connectors-card-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each
 * scene is saved as <scene>-<engine>-<theme>-<width>.png.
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
const WIDE = { width: 1440, height: 1100 };
const PHONE = { width: 390, height: 1400 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Window = { width: number; height: number };

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "find-connectors-card-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

const browsers = new Map<string, Browser>();
let script: string;
const css = new Map<string, string>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  path: string,
  ready: string,
  engine: string,
  theme: Theme,
  window: Window,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await page.locator(ready).first().waitFor();
  const key = `${path}-${window.width}`;
  let sheet = css.get(key);
  if (!sheet) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    sheet = await stylesheet([...new Set(classes)]);
    css.set(key, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/**
 * What a person would see wrong: sideways scroll, a control cut off, a row's name under its Added,
 * a card's contents spilling out of it, or a card wider than the conversation's column.
 */
async function measured(page: Page) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll("[data-settings-card]")];
    const spilling = cards.flatMap((card) => {
      const box = card.getBoundingClientRect();
      return [...card.querySelectorAll("*")]
        .filter((child) => {
          const rect = child.getBoundingClientRect();
          return (
            rect.width > 0 &&
            (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
          );
        })
        .map(
          (child) => child.textContent?.trim().slice(0, 40) ?? child.tagName,
        );
    });
    const outside = cards.flatMap((card) => {
      const column = card.closest("[data-transcript-column]");
      const box = column?.getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      return !box || rect.left < box.left - 0.5 || rect.right > box.right + 0.5
        ? [card.textContent?.trim().slice(0, 40) ?? "card"]
        : [];
    });
    const overlapping = [
      ...document.querySelectorAll("[data-settings-card] [data-slot=item]"),
    ].flatMap((row) => {
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) return [];
      const words = title.getBoundingClientRect();
      const end = actions.getBoundingClientRect();
      const apart =
        words.right <= end.left + 0.5 ||
        end.right <= words.left + 0.5 ||
        words.bottom <= end.top + 0.5 ||
        end.bottom <= words.top + 0.5;
      return apart ? [] : [title.textContent?.trim() ?? ""];
    });
    return {
      sideways: document.documentElement.scrollWidth > innerWidth,
      cut: [...document.querySelectorAll("button, a")]
        .filter((control) => {
          const rect = control.getBoundingClientRect();
          return (
            rect.width > 0 &&
            (rect.left < -0.5 || rect.right > innerWidth + 0.5)
          );
        })
        .map((control) => control.textContent?.trim() || control.tagName),
      spilling: [...new Set(spilling)],
      outside,
      overlapping,
    };
  });
}

/** Every mark's box in these rows: [width, height]. */
const marks = (page: Page, rows: string) =>
  page.evaluate(
    (selector) =>
      [...document.querySelectorAll(`${selector} [data-slot=item-media]`)].map(
        (mark) => {
          const rect = mark.getBoundingClientRect();
          return [Math.round(rect.width), Math.round(rect.height)];
        },
      ),
    rows,
  );

describe.skipIf(!asked)("find_connectors' card in the new design", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const size of [WIDE, PHONE])
        test(`in ${engine}, ${theme}, ${size.width}px`, async () => {
          const chat = await open("/", "[data-connector]", engine, theme, size);
          const directory = await open(
            "/connections/browse/composio",
            "[data-testid=directory-gmail]",
            engine,
            theme,
            size,
          );
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await chat.screenshot({
                fullPage: true,
                path: join(shots, `card-${engine}-${theme}-${size.width}.png`),
              });
              await directory.screenshot({
                fullPage: true,
                path: join(
                  shots,
                  `add-connector-${engine}-${theme}-${size.width}.png`,
                ),
              });
            }
            expect(await measured(chat)).toEqual({
              sideways: false,
              cut: [],
              spilling: [],
              outside: [],
              overlapping: [],
            });

            // Three cards: the search, the call while it searches, the search that found nothing.
            await expectSettled(() =>
              chat.locator("[data-settings-card]").count(),
            ).toBe(3);
            const rows = chat.locator("[data-connector]");
            await expectSettled(() => rows.count()).toBe(4);

            // Stacked: each row under the one before, the full width of the list.
            const boxes = await rows.evaluateAll((all) =>
              all.map((row) => row.getBoundingClientRect().toJSON()),
            );
            for (let at = 1; at < boxes.length; at++) {
              expect(boxes[at].top).toBeGreaterThanOrEqual(
                boxes[at - 1].bottom - 0.5,
              );
              expect(boxes[at].width).toBe(boxes[0].width);
            }

            // Add connector's mark, at Add connector's size: the logos once the directory answers.
            await expectSettled(() =>
              chat
                .locator(
                  '[data-connector="directory:gmail"] img, [data-connector="directory:outlook"] img',
                )
                .count(),
            ).toBe(2);
            const card = await marks(chat, "[data-connector]");
            const screen = await marks(directory, "[data-testid^=directory-]");
            expect(screen.length).toBeGreaterThan(0);
            // A logo's tile and an initial's, each the size Add connector draws it.
            for (const box of card) expect(screen).toContainEqual(box);
          } finally {
            await chat.close();
            await directory.close();
          }
        }, 60_000);
});
