import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { CARD_CALLS } from "./card-bot-finish.calls";
import { test } from "./renderer-crash";

/**
 * Settings cards that name a Bot, in a real browser, in the new design, light and dark, at the chat
 * column's width: each Bot's orb on a card is drawn in the same finish and colour as that Bot's own
 * orb on its page (the orb colour picker), whether the answer carried the Bot's seed and finish or
 * is an older one the card looked the Bot up for. A Bot not in the person's list is a neutral disc.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/card-bot-finish-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each is saved as card-bot-finish-<theme>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<{ script: string; css: string }> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "card-bot-finish.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  // The components' own stylesheets (the orb colour picker's), as the app's build serves them.
  const css = await Promise.all(
    built.outputs
      .filter((output) => output.path.endsWith(".css"))
      .map((output) => output.text()),
  );
  return { script: await script.text(), css: css.join("\n") };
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
  const dir = packageDir(name ?? id);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? id).length)}`;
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
let built: { script: string; css: string };

beforeAll(async () => {
  if (!asked) return;
  built = await bundle();
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

async function open(theme: "light" | "dark"): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width: 480, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/cards.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: built.script,
      });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    // The new design, in OpenBot's own look: where a Bot is drawn in its finish.
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" data-redesign style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  for (const call of CARD_CALLS)
    await page
      .locator(`[data-part="${call.id}"] [data-bot-orb]`)
      .nth(call.orbs.length - 1)
      .waitFor({ state: "attached", timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.addStyleTag({ content: built.css });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((motion) => motion.finished)),
  );
  return page;
}

type Orb = { bot: string; palette: string | null; color: string | null };

/** Each Bot's orb: on its page (by Bot), and on each card (in order). */
function read(page: Page) {
  return page.evaluate(() => {
    const orbOf = (scope: Element | null) => {
      const orb = scope?.querySelector(".bot-orb");
      return {
        palette: orb?.getAttribute("data-palette") ?? null,
        color: orb
          ? getComputedStyle(orb).getPropertyValue("--bot-orb-color").trim()
          : null,
      };
    };
    const pageOrbs: Record<
      string,
      { palette: string | null; color: string | null }
    > = {};
    for (const bot of document.querySelectorAll("[data-page-bot]"))
      pageOrbs[bot.getAttribute("data-page-bot") ?? ""] = orbOf(bot);
    const cards: Record<string, Orb[]> = {};
    for (const part of document.querySelectorAll("[data-part]"))
      cards[part.getAttribute("data-part") ?? ""] = [
        ...part.querySelectorAll("[data-bot-orb]"),
      ].map((orb) => ({
        bot: orb.getAttribute("data-bot-orb") ?? "",
        ...orbOf(orb),
      }));
    return {
      pageOrbs,
      cards,
      sideways: document.documentElement.scrollWidth > innerWidth,
    };
  });
}

describe.skipIf(!asked)("A Bot on a settings card", () => {
  for (const theme of ["light", "dark"] as const)
    test(`is drawn as its own page draws it, ${theme}`, async () => {
      const page = await open(theme);
      try {
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({
            path: join(shots, `card-bot-finish-${theme}.png`),
            fullPage: true,
          });
        }
        const drawn = await read(page);
        expect(drawn.sideways).toBe(false);
        for (const call of CARD_CALLS) {
          const orbs = drawn.cards[call.id] ?? [];
          expect(orbs.map((orb) => orb.bot)).toEqual(call.orbs);
          for (const orb of orbs) {
            if (orb.bot === "unknown") {
              // Neither the Bot's colour nor one made up: a plain disc.
              expect(orb.palette).toBeNull();
              continue;
            }
            const own = drawn.pageOrbs[orb.bot];
            expect(own?.palette).toBeTruthy();
            expect({
              bot: orb.bot,
              palette: orb.palette,
              color: orb.color,
            }).toEqual({
              bot: orb.bot,
              palette: own?.palette ?? null,
              color: own?.color ?? null,
            });
          }
        }
      } finally {
        await page.close();
      }
    }, 90_000);
});
