import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import {
  BOT_FOLDERS_CALLS,
  FOLDER_INSIDE_ITSELF,
} from "./bot-folders-card.calls";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * `manage_bot_folders`' card holds its layout in a conversation and reads as Bot admin's sidebar
 * beside it, in light and dark, wide and at a phone's width (bot-folders-card.fixture.tsx): a folder
 * made, a Bot moved into the Org library, a rename, a delete that moved its contents up, and a move
 * refused in the server's words.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-folders-card-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=webkit for WebKit. With OPENBOT_APP_SHOTS=<dir> each
 * screen is saved as bot-folders-<engine>-<theme>-<width>.png, and each card on its own.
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
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-folders-card.fixture.tsx")],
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

const css = new Map<number, string>();

async function open(
  engine: string,
  theme: Theme,
  window: { width: number; height: number },
) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page: Page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.getByText(FOLDER_INSIDE_ITSELF).first().waitFor();
  let sheet = css.get(window.width);
  if (!sheet) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    sheet = await stylesheet([...new Set(classes)]);
    css.set(window.width, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What a person would see wrong: sideways scroll, a control cut off, a card's contents spilling. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.top < innerHeight
      );
    };
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter(shown)
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return rect.left < -0.5 || rect.right > innerWidth + 0.5;
      })
      .map((control) => control.textContent?.trim() || control.tagName);
    const spilling: string[] = [];
    for (const card of document.querySelectorAll(
      "[data-slot=admin-change-card]",
    )) {
      const box = card.getBoundingClientRect();
      for (const child of card.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)
          spilling.push(
            child.textContent?.trim().slice(0, 40) ?? child.tagName,
          );
      }
    }
    // Sidebar rows stay inside the sidebar.
    const sidebar = document.querySelector("nav[aria-label='Bot admin']");
    const sideSpill: string[] = [];
    if (sidebar && shown(sidebar)) {
      const box = sidebar.getBoundingClientRect();
      for (const child of sidebar.querySelectorAll("*")) {
        const rect = child.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (rect.right > box.right + 0.5)
          sideSpill.push(child.textContent?.trim().slice(0, 40) ?? "");
      }
    }
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      spilling: [...new Set(spilling)],
      sideSpill: [...new Set(sideSpill)],
    };
  });
}

describe.skipIf(!asked)(
  "manage_bot_folders' card and the sidebar it changes",
  () => {
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`bot folders in ${engine}, ${theme}, ${size.width}px`, async () => {
            const window = { ...size, height: 3200 };
            const page = await open(engine, theme, window);
            try {
              if (shots) {
                mkdirSync(join(shots, "cards"), { recursive: true });
                await page.screenshot({
                  path: join(
                    shots,
                    `bot-folders-${engine}-${theme}-${size.width}.png`,
                  ),
                });
                const cards = page.locator("[data-slot=admin-change-card]");
                const count = await cards.count();
                for (let index = 0; index < count; index += 1)
                  await cards.nth(index).screenshot({
                    path: join(
                      shots,
                      "cards",
                      `bot-folders-${engine}-${theme}-${size.width}-${index + 1}.png`,
                    ),
                  });
              }
              expect(await measured(page)).toEqual({
                sideways: false,
                cut: [],
                spilling: [],
                sideSpill: [],
              });
              // Each call is its own card in the transcript, the refusal in the server's words.
              await expectSettled(() =>
                page.locator("[data-slot=admin-change-card]").count(),
              ).toBe(BOT_FOLDERS_CALLS.length);
              // The paths read as breadcrumbs, and a delete says what moved up.
              await page
                .getByRole("img", { name: "Org library / Company / Sales" })
                .first()
                .waitFor();
              await page
                .getByText("2 Bots and 1 folder moved up to", { exact: true })
                .waitFor();
            } finally {
              await page.close();
            }
          }, 60_000);
  },
);
