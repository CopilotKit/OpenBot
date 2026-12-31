import { afterAll, describe, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { finishNamed } from "@openbot/tokens/finishes";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { buttonVariants } from "@/components/ui/button";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * The new design is drawn only where the server offers it, and exactly (docs/design-system.md, "The
 * new design, and the one it replaces"). Read from what a real browser computes from the app's own
 * stylesheet, built by Tailwind as the app's build does:
 *
 * - with `data-redesign` on the page, the canvas is the design's white or near-black, every control
 *   has the 3px corner, the message box 28px, and Allow once is painted in the finish of the Bot it
 *   belongs to (Coral beside Gold on one page), light and dark;
 * - without it, or under a skin, the corner and the fills are today's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/redesign-paint.test.ts
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each page is saved as redesign-<engine>-<theme>-<mode>.png.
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
type Theme = (typeof THEMES)[number];
type Mode = "today" | "redesign" | "skin";

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name as string),
    join(APP, "..", "node_modules", name as string),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice((name as string).length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes. */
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

const PLAIN = buttonVariants();
const ALLOW = buttonVariants({ variant: "bot" });
const CHOICE = buttonVariants({ variant: "choice" });
const COMPOSER = "rounded-composer h-12 w-64 bg-composer-face";

function page(theme: Theme, mode: Mode): string {
  const marks = [
    mode !== "today" ? "data-redesign" : "",
    mode === "skin" ? 'data-skin="openduet"' : "",
  ].join(" ");
  return `<!doctype html><html lang="en" class="${theme}" ${marks}><head><meta charset="utf-8"></head><body>
<button data-probe="plain" class="${PLAIN}">Save</button>
<div data-finish="red"><button data-probe="coral" class="${ALLOW}">Allow once</button> <button class="${CHOICE}">Yes, book it</button></div>
<div data-finish="gold"><button data-probe="gold" class="${ALLOW}">Allow once</button></div>
<div data-probe="composer" class="${COMPOSER}"></div>
</body></html>`;
}

const css = asked
  ? await stylesheet(
      [PLAIN, ALLOW, CHOICE, COMPOSER].flatMap((classes) =>
        classes.split(/\s+/),
      ),
    )
  : "";
const browsers: Browser[] = [];

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

async function open(
  name: "chromium" | "webkit",
  theme: Theme,
  mode: Mode,
): Promise<Page> {
  const playwright = await import("playwright-core");
  const browser =
    name === "chromium"
      ? // The CI job installs full Chromium without the headless shell.
        await playwright.chromium.launch({ channel: "chromium" })
      : await playwright.webkit.launch();
  browsers.push(browser);
  const tab = await browser.newPage({ viewport: { width: 600, height: 400 } });
  await tab.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: "text/html", body: page(theme, mode) }),
  );
  await tab.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await tab.addStyleTag({ content: css });
  await still(tab);
  if (shots)
    await tab.screenshot({
      path: join(shots, `redesign-${name}-${theme}-${mode}.png`),
    });
  return tab;
}

/** What the browser computes: colors as #rrggbb, read back through its own canvas. */
async function computed(tab: Page) {
  return tab.evaluate(() => {
    const hex = (color: string) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2d context");
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      return `#${[r, g, b].map((n) => (n ?? 0).toString(16).padStart(2, "0")).join("")}`;
    };
    const probe = (name: string) => {
      const element = document.querySelector(`[data-probe="${name}"]`);
      if (!element) throw new Error(`no ${name}`);
      return getComputedStyle(element);
    };
    return {
      canvas: hex(getComputedStyle(document.body).backgroundColor),
      corner: probe("plain").borderTopLeftRadius,
      composer: probe("composer").borderTopLeftRadius,
      coral: hex(probe("coral").backgroundColor),
      gold: hex(probe("gold").backgroundColor),
      plainFill: hex(probe("plain").backgroundColor),
    };
  });
}

const lower = (color: string | undefined) => color?.toLowerCase();

describe.skipIf(!asked)("the new design, as the browser draws it", () => {
  for (const engine of engines) {
    for (const theme of THEMES) {
      test(`${engine}, ${theme}: under the switch`, async () => {
        const tab = await open(engine, theme, "redesign");
        const seen = await computed(tab);
        expect(seen).toEqual({
          canvas: theme === "light" ? "#ffffff" : "#171719",
          corner: "3px",
          composer: "28px",
          coral: lower(finishNamed("red")?.[theme].textFill) as string,
          gold: lower(finishNamed("gold")?.[theme].textFill) as string,
          plainFill: theme === "light" ? "#101116" : "#f2f2f4",
        });
      });

      for (const mode of ["today", "skin"] as const) {
        test(`${engine}, ${theme}: ${mode === "today" ? "without the switch" : "under a skin"}, today's look`, async () => {
          const tab = await open(engine, theme, mode);
          const seen = await computed(tab);
          // Today's corner is --radius (12px) times 0.8, and Allow once falls back to the main
          // action's fill, whatever the finish.
          expect(seen.corner).toBe("9.6px");
          expect(seen.coral).toBe(seen.plainFill);
          expect(seen.gold).toBe(seen.plainFill);
          if (mode === "today")
            expect(seen.canvas).not.toBe(
              theme === "light" ? "#ffffff" : "#171719",
            );
        });
      }
    }
  }
});
