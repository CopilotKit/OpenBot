import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ADDED } from "@openbot/tokens/redesign";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { hexToRgb } from "../../tokens/src/color";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { CALLS } from "./settings-tool-cards-org-usage.calls";

/**
 * get_run_usage's and get_plan_price's cards, in a real browser at the chat column's width, light and
 * dark: drawn from the Usage and Estimate your bill pages' own parts, they read as the pages do. In
 * the new design each part of a card is laid out exactly as the same part on its page (the total, the
 * day chart, a Bot's row, the price breakdown); in today's design the card is laid out the same, so
 * it never falls back to bare text. Nothing scrolls sideways, and a Bot nobody here knows is the
 * neutral orb.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/org-usage-cards-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each is saved as org-usage-cards-<design>-<theme>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<{ script: string; css: string }> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "org-usage-cards.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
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

type Design = "redesign" | "today";

async function open(theme: "light" | "dark", design: Design): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width: 480, height: 1400 },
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
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" ${design === "redesign" ? "data-redesign" : ""} style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .locator("[data-settings-card]")
    .nth(CALLS.length - 1)
    .waitFor({ state: "attached", timeout: 15_000 });
  await page
    .locator('[data-part="call-runs-organization"] [data-bot-orb]')
    .nth(1)
    .waitFor({ state: "attached", timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.addStyleTag({ content: built.css });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** What lays out each part, read off a scope: the page's parts, or a card. */
function partsOf(page: Page, scope: string) {
  return page.evaluate((scope) => {
    const at = document.querySelector(scope);
    const style = (
      selector: string,
      props: string[],
    ): Record<string, string | number> | null => {
      const element = at?.querySelector(selector);
      if (!element) return null;
      const computed = getComputedStyle(element);
      return {
        height: Math.round(element.getBoundingClientRect().height),
        ...Object.fromEntries(
          props.map((prop) => [prop, computed.getPropertyValue(prop)]),
        ),
      };
    };
    return {
      total: style(".org-usage-top strong", ["font-size", "font-weight"]),
      days: style(".org-days", ["display"]),
      day_bar: style(".org-day:not([data-picked]) > span", [
        "background-image",
      ]),
      picked_bar: style(".org-day[data-picked] > span", ["background-image"]),
      row: style(".org-use-row", ["display", "font-size", "gap"]),
      bar: style(".org-tiny-bar", ["border-radius"]),
      price: style(".org-price", [
        "padding-top",
        "padding-left",
        "background-color",
        "border-radius",
      ]),
      total_line: style(".org-price > div[data-total]", [
        "border-top-width",
        "font-size",
      ]),
    };
  }, scope);
}

function read(page: Page) {
  return page.evaluate(() => {
    const cards: Record<
      string,
      { state: string; right: number; orbs: string[] }
    > = {};
    for (const part of document.querySelectorAll("[data-part]")) {
      const card = part.querySelector("[data-settings-card]");
      cards[part.getAttribute("data-part") ?? ""] = {
        state: card?.getAttribute("data-state") ?? "",
        right: Math.round(card?.getBoundingClientRect().right ?? 0),
        orbs: [...part.querySelectorAll("[data-bot-orb]")]
          .map((orb) => orb.getAttribute("data-bot-orb") ?? "")
          // The card's header mark names no Bot here; only the rows' orbs.
          .filter(Boolean),
      };
    }
    return {
      cards,
      sideways: document.documentElement.scrollWidth > innerWidth,
      width: innerWidth,
    };
  });
}

/** A day bar's gradient as the browser gives it back, from the design's own values. */
function gradient(angle: number, from: string, to: string): string {
  const rgb = (token: string) => {
    const { r, g, b } = hexToRgb(ADDED[token]?.light ?? "");
    return `rgb(${r}, ${g}, ${b})`;
  };
  return `linear-gradient(${angle}deg, ${rgb(from)}, ${rgb(to)})`;
}

/** The layout of the pages' parts in the new design, which each card is held to. */
const onThePage: Record<string, Awaited<ReturnType<typeof partsOf>>> = {};

describe.skipIf(!asked)("get_run_usage's and get_plan_price's cards", () => {
  for (const design of ["redesign", "today"] as const)
    for (const theme of ["light", "dark"] as const)
      test(`read as their pages do, ${design}, ${theme}`, async () => {
        const page = await open(theme, design);
        try {
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, `org-usage-cards-${design}-${theme}.png`),
              fullPage: true,
            });
          }
          const drawn = await read(page);
          expect(drawn.sideways).toBe(false);
          expect(
            Object.fromEntries(
              Object.entries(drawn.cards).map(([id, card]) => [id, card.state]),
            ),
          ).toEqual({
            "call-runs-organization": "done",
            "call-runs-own": "done",
            "call-price": "done",
            "call-no-price": "done",
            "call-price-refused": "refused",
          });
          for (const card of Object.values(drawn.cards))
            expect(card.right).toBeLessThanOrEqual(drawn.width);
          // A Bot with its look in its finish; one nobody here knows neutral, never its id's colour.
          expect(drawn.cards["call-runs-organization"]?.orbs).toEqual([
            "bot-ruby",
            "unknown",
          ]);
          expect(drawn.cards["call-runs-own"]?.orbs).toEqual(["bot-auto"]);

          const runs = await partsOf(
            page,
            '[data-part="call-runs-organization"]',
          );
          const price = await partsOf(page, '[data-part="call-price"]');
          const card = {
            total: runs.total,
            days: runs.days,
            day_bar: runs.day_bar,
            picked_bar: runs.picked_bar,
            row: runs.row,
            bar: runs.bar,
            price: price.price,
            total_line: price.total_line,
          };
          for (const part of Object.values(card)) expect(part).not.toBeNull();
          // The day bars are the design's violet in either design, light and dark: with the switch
          // off too, never the scheme's stand-in for the day-column tokens.
          expect(card.day_bar?.["background-image"]).toBe(
            gradient(163, "day-column", "day-column-end"),
          );
          expect(card.picked_bar?.["background-image"]).toBe(
            gradient(170, "day-column-picked", "day-column-picked-end"),
          );
          if (design === "redesign") {
            const usage = await partsOf(page, '[data-page-part="usage"]');
            const estimate = await partsOf(page, '[data-page-part="estimate"]');
            const pagePart = {
              total: usage.total,
              days: usage.days,
              day_bar: usage.day_bar,
              picked_bar: usage.picked_bar,
              row: usage.row,
              bar: usage.bar,
              price: estimate.price,
              total_line: estimate.total_line,
            };
            expect(card).toEqual(pagePart);
            onThePage[theme] = pagePart as never;
          } else {
            // Today's design: the same layout, never bare text. Its fill and corners are today's
            // own tokens (--page-pale, --radius), as the rest of the app draws them there.
            const held = onThePage[theme] as unknown as typeof card | undefined;
            const tokensAside = (price: typeof card.price) => ({
              ...price,
              "background-color": null,
              "border-radius": null,
            });
            if (held)
              expect({
                ...card,
                price: tokensAside(card.price),
              }).toEqual({
                ...held,
                price: tokensAside(held.price),
              });
          }
        } finally {
          await page.close();
        }
      }, 90_000);
});
