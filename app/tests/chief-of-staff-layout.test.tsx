import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { still } from "./page-still";

/**
 * The Chief of Staff's screens and the card `suggest_next_step` draws, laid out in a real Chromium:
 * the card beside the Needs you row it matches, in a conversation column at its narrowest (340px)
 * and wider (640px), and the Settings screens (setup, setup while an admin has Proactivity off, the
 * page, its instructions, the Notifications row). Nothing runs past its column or its card.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/chief-of-staff-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each, light and dark, as chief-of-staff-<view>-<theme>.png
 * (the column as chief-of-staff-column-<theme>-<width>.png).
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [340, 640] as const;
const SCREENS = [
  "setup",
  "setup-off",
  "page",
  "instructions",
  "notifications",
] as const;

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "chief-of-staff-layout.fixture.tsx")],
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

let browser: Browser | undefined;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
});

/** `view` drawn and styled, in a window `windowWidth` wide; `ready` is text that says it has loaded. */
async function open(
  view: string,
  windowWidth: number,
  ready: string,
  theme: "light" | "dark" = "light",
  columnWidth = 420,
): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width: windowWidth, height: 1200 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?view=${view}&width=${columnWidth}`);
  await page.getByText(ready).first().waitFor();
  // Let every read land and the page settle before the classes are gathered.
  await still(page);
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const primitives = [
    "button.tsx",
    "badge.tsx",
    "switch.tsx",
    "select.tsx",
    "alert.tsx",
  ].flatMap((file) =>
    readFileSync(join(APP, "src", "components", "ui", file), "utf8").split(
      /[\s"'`]+/,
    ),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set([...classes, ...primitives])]),
  });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** Whether anything in `selector` runs past its own box or the window. */
async function overflowing(page: Page, selector: string) {
  return page.evaluate((within) => {
    const box = document.querySelector(within) as HTMLElement | null;
    if (!box) return ["missing"];
    const edge = box.getBoundingClientRect();
    return [...box.querySelectorAll<HTMLElement>("*")]
      .filter((element) => {
        const own = element.getBoundingClientRect();
        if (own.width === 0 || own.height === 0) return false;
        return own.right > edge.right + 1 || own.left < edge.left - 1;
      })
      .map(
        (element) =>
          `${element.tagName} ${element.getAttribute("data-slot") ?? ""} ${element.textContent?.slice(0, 40) ?? ""}`,
      );
  }, selector);
}

describe.skipIf(!asked)("the Chief of Staff, laid out", () => {
  for (const width of WIDTHS)
    test(`at ${width}px, the card and the row it matches stay in the column`, async () => {
      const page = await open(
        "column",
        width + 40,
        "Work on it",
        "light",
        width,
      );
      try {
        expect(await overflowing(page, '[data-slot="cos-column"]')).toEqual([]);
        // Every state, each in place of the buttons it replaced.
        for (const said of [
          "Started. Any change asks you first.",
          "Hidden. It won't be raised again for 30 days.",
          "Cleared. This no longer needs you.",
          "You asked it to work on",
        ])
          await page.getByText(said).waitFor();
        /*
         * NOTHING IN THE PERSON'S NAME THEY DIDN'T TYPE (David, 2026-12-08): the first look is the
         * Bot's own message and its cards, and Work on it opens with the item as the app's chip.
         */
        expect(await page.locator('[data-slot="live-check-in"]').count()).toBe(
          0,
        );
        expect(
          await page
            .locator('[data-slot="turn-origin"][data-kind="item"]')
            .count(),
        ).toBe(1);
        // The row, and the two cards raised from the same two Bots.
        expect(await page.getByText("From Sales, Support").count()).toBe(3);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const view of SCREENS)
    test(`the ${view} screen fits a phone's width`, async () => {
      const page = await open(
        view,
        390,
        view === "instructions"
          ? "History"
          : view === "notifications"
            ? "Set up a Chief of Staff"
            : "Chief of Staff",
      );
      try {
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(390);
      } finally {
        await page.close();
      }
    }, 60_000);

  test.skipIf(!shots)(
    "screenshots, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      for (const theme of ["light", "dark"] as const) {
        for (const width of WIDTHS) {
          const page = await open(
            "column",
            width + 40,
            "Work on it",
            theme,
            width,
          );
          try {
            await page.locator('[data-slot="cos-column"]').screenshot({
              path: join(shots, `chief-of-staff-column-${theme}-${width}.png`),
              animations: "disabled",
            });
          } finally {
            await page.close();
          }
        }
        for (const view of SCREENS) {
          const page = await open(
            view,
            900,
            view === "instructions"
              ? "History"
              : view === "notifications"
                ? "Set up a Chief of Staff"
                : "Chief of Staff",
            theme,
          );
          try {
            await page.screenshot({
              path: join(shots, `chief-of-staff-${view}-${theme}.png`),
              fullPage: true,
              animations: "disabled",
            });
          } finally {
            await page.close();
          }
        }
      }
    },
    300_000,
  );
});
