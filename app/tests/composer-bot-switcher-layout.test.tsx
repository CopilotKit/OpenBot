import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * The composer's Bot switcher: which Bot carries a conversation on, beside the model, as Claude,
 * Cursor, Gemini and Open WebUI put their pickers in the box a person types in.
 *
 * Drawn in a real browser, because whether the row fits is the browser's layout to decide. Closed,
 * the Bot's name sits in the controls row with the plus, the model and the send button, all inside
 * the message box and none over another; a long name is cut with an ellipsis rather than pushing the
 * send button out. Open, the search of the person's Bots fits the window with the page's 16px gutter,
 * the Bot it has now marked Current. Choosing another sends updateConversation's botId, closes, and
 * the switcher names the new Bot. In light and dark, at 390 and at 1440, with a short and a long name.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/composer-bot-switcher-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as composer-bot-<engine>-<theme>-<width>[-long]-<state>.png.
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
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "composer-bot-switcher.fixture.tsx")],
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

/** The controls row as drawn: each control inside the message box, and none over another. */
async function row(page: Page) {
  return page.evaluate(() => {
    const box = document
      .querySelector("[data-slot=composer]")
      ?.getBoundingClientRect();
    const bot = document.querySelector(
      "[aria-label^='Bot:']",
    ) as HTMLElement | null;
    const name = bot?.querySelector(".truncate") as HTMLElement | null;
    const controls = [
      document.querySelector("[aria-label='Attach a file']"),
      bot,
      document.querySelector("[data-slot=composer-model]"),
      document.querySelector("[data-slot=composer-send]"),
    ].map((one) => one?.getBoundingClientRect());
    const within = (rect: DOMRect | undefined) =>
      rect !== undefined &&
      box !== undefined &&
      rect.width > 0 &&
      rect.left >= box.left - 0.5 &&
      rect.right <= box.right + 0.5;
    const apart = controls.every((rect, index) => {
      const next = controls[index + 1];
      return !rect || !next || rect.right <= next.left + 0.5;
    });
    return {
      inside: controls.every(within),
      apart,
      // The Bot's name whole, or cut with an ellipsis where the row has no room for it.
      nameWhole: name ? name.scrollWidth <= name.clientWidth + 0.5 : false,
      // How much of the name shows: enough to tell one Bot from another, never just "…".
      nameShown: name ? Math.round(name.clientWidth) : 0,
      ellipsis: name
        ? getComputedStyle(name).textOverflow === "ellipsis"
        : false,
      height: Math.round(controls[1]?.height ?? 0),
      // The Bot's orb at its own 16px, never squeezed to a dot by a long name.
      orb: Math.round(
        bot
          ?.querySelector("svg, img, [data-slot=avatar]")
          ?.getBoundingClientRect().width ?? 0,
      ),
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

describe.skipIf(!asked)("the composer's Bot switcher", () => {
  for (const long of [false, true])
    for (const engine of engines)
      for (const theme of THEMES)
        for (const window of WINDOWS)
          test(`keeps the row whole, opens in the window and changes the Bot${long ? ", with a long name," : ""} in ${engine}, ${theme}, ${window.width}px`, async () => {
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
            const shot = async (state: string) => {
              if (!shots) return;
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `composer-bot-${engine}-${theme}-${window.width}${long ? "-long" : ""}-${state}.png`,
                ),
              });
            };
            try {
              await page.goto(`${ORIGIN}/${long ? "?long=1" : ""}`);
              const trigger = page.getByRole("button", { name: /^Bot: / });
              await trigger.and(page.locator(":enabled")).waitFor();
              await restyle(page);
              await page.evaluate(() => document.fonts.ready);
              await shot("closed");

              const closed = await row(page);
              expect(closed.inside).toBe(true);
              expect(closed.apart).toBe(true);
              expect(closed.sideways).toBe(false);
              // The composer's small ghost buttons are 32px tall, as the model picker's is.
              expect(closed.height).toBe(32);
              expect(closed.orb).toBe(16);
              expect(closed.ellipsis).toBe(true);
              /*
               * On a laptop a Bot's usual name is read whole. A long one, or any but the shortest on a
               * phone, where the model keeps its room, is cut with an ellipsis rather than pushing the
               * send button out, and still shows enough of itself to tell it apart.
               */
              if (!long && window.width > 390)
                expect(closed.nameWhole).toBe(true);
              if (long) expect(closed.nameWhole).toBe(false);
              expect(closed.nameShown).toBeGreaterThanOrEqual(48);

              await trigger.click();
              const list = page.getByRole("listbox", {
                name: "Bots to continue with",
              });
              await list.waitFor();
              await page
                .getByRole("option", { name: /Trip Planner/ })
                .waitFor();
              await page.mouse.move(0, 0);
              await restyle(page);
              await shot("open");
              const open = await page.evaluate(() => {
                const rect = document
                  .querySelector("[data-slot=popover-content]")
                  ?.getBoundingClientRect();
                const current = [
                  ...document.querySelectorAll("[role=option]"),
                ].find((one) => one.getAttribute("aria-disabled") === "true");
                return {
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
                  current: current?.textContent ?? "",
                  sideways: document.documentElement.scrollWidth > innerWidth,
                };
              });
              expect(open.inside).toBe(true);
              expect(open.gutter).toBe(true);
              expect(open.sideways).toBe(false);
              // The Bot it has now can't be chosen again: it is marked as the current one.
              expect(open.current).toContain("Current");

              await page.getByRole("option", { name: /Trip Planner/ }).click();
              await page
                .getByRole("button", { name: /^Bot: Trip Planner\./ })
                .waitFor();
              await list.waitFor({ state: "detached" });
              expect(
                await page.evaluate(
                  () => (window as unknown as { sent: unknown[] }).sent,
                ),
              ).toEqual([{ botId: "stock-agent" }]);
              await restyle(page);
              await shot("changed");
              const changed = await row(page);
              expect(changed.inside).toBe(true);
              expect(changed.apart).toBe(true);
              if (window.width > 390) expect(changed.nameWhole).toBe(true);
              expect(changed.nameShown).toBeGreaterThanOrEqual(48);
            } finally {
              await page.close();
            }
          }, 60_000);
});
