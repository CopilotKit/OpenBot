import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";

/**
 * A paused run's card, laid out in a conversation's column beside the app's approval card: waiting for
 * each verdict, sending, answered (kept going, stopped, closed with no choice), drawn outside the
 * conversation with Look at it, and while its call arrives. Each sits inside the column at its
 * narrowest, its text wraps rather than running past the card, and its buttons stay on it.
 *
 * Rendered in a real Chromium, because where text wraps is the browser's layout to decide. The cards
 * are the real components with the app's stylesheet, at 340px (the narrowest column) and 640px.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/run-paused-card-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each row (approval card left, paused run right) in
 * Chromium and WebKit, light and dark, at each width, as run-paused-<row>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [340, 640] as const;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "run-paused-card-layout.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

let browser: Browser;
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
}, BROWSER_TEARDOWN_MS);

/** Two columns `width` wide, styled, every state drawn. */
async function open(
  width: number,
  theme: "light" | "dark" = "light",
  on: Browser = browser,
): Promise<Page> {
  const page = await on.newPage({
    viewport: { width: width * 2 + 80, height: 1400 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
      });
    if (path === "/cards.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?width=${width}`);
  await page.locator('[data-row="arriving"]').waitFor();
  await page.getByRole("button", { name: "Look at it" }).waitFor();
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  // The button's and the badge's every variant, read from source, as a press or hover draws them.
  const primitives = ["button.tsx", "badge.tsx"].flatMap((file) =>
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

/** Each paused card's box, and whether its text and controls stay on it and in its column. */
async function laidOut(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>('[data-side="paused"] figure'),
    ].map((card) => {
      const column = card.closest('[data-slot="column"]') as HTMLElement;
      const edge = column.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      const within = (element: Element) => {
        const own = element.getBoundingClientRect();
        return (
          own.left >= box.left - 0.5 &&
          own.right <= box.right + 0.5 &&
          own.bottom <= box.bottom + 0.5
        );
      };
      return {
        row: card.closest("[data-row]")?.getAttribute("data-row") ?? "",
        insideColumn:
          box.left >= edge.left - 0.5 && box.right <= edge.right + 0.5,
        overflows: card.scrollWidth > card.clientWidth,
        controlsOnCard: [...card.querySelectorAll("button, a")].every(within),
        textOnCard: [...card.querySelectorAll("p, dd, li")].every(within),
      };
    }),
  );
}

describe.skipIf(!asked)("the paused run's card", () => {
  for (const width of WIDTHS)
    test(`at ${width}px, every state sits in the column, its text wraps and its buttons stay on it`, async () => {
      const page = await open(width);
      try {
        const cards = await laidOut(page);
        expect(cards.map((card) => card.row)).toEqual([
          "waiting-progressing",
          "waiting-found",
          "waiting-looping",
          "answered-kept-going",
          "answered-stopped",
          "answered-elsewhere-or-not",
          "sending",
          "outside-conversation",
          "arriving",
        ]);
        for (const card of cards)
          expect(card).toMatchObject({
            insideColumn: true,
            overflows: false,
            controlsOnCard: true,
            textOnCard: true,
          });
      } finally {
        await page.close();
      }
    }, 60_000);

  test.skipIf(!shots)(
    "screenshots beside the approval card in Chromium and WebKit, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      const { webkit } = await import("playwright-core");
      const engines: [string, Browser][] = [
        ["chromium", browser],
        ["webkit", await (webkit as BrowserType).launch()],
      ];
      try {
        for (const [engine, on] of engines)
          for (const theme of ["light", "dark"] as const)
            for (const width of WIDTHS) {
              const page = await open(width, theme, on);
              try {
                await page
                  .locator('[data-slot="run-paused-cards"]')
                  .screenshot({
                    path: join(
                      shots,
                      `run-paused-all-${engine}-${theme}-${width}.png`,
                    ),
                    animations: "disabled",
                  });
                for (const row of await page
                  .locator("[data-row]")
                  .evaluateAll((rows) =>
                    rows.map((row) => row.getAttribute("data-row") ?? ""),
                  ))
                  await page.locator(`[data-row="${row}"]`).screenshot({
                    path: join(
                      shots,
                      `run-paused-${row}-${engine}-${theme}-${width}.png`,
                    ),
                    animations: "disabled",
                  });
              } finally {
                await page.close();
              }
            }
      } finally {
        await engines[1]?.[1].close();
      }
    },
    300_000,
  );
});
