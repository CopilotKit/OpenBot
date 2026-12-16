import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { usageResultOf } from "@/components/settings-tools/usage-tool-results";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * The card `get_usage` draws in a conversation, in a real browser: a person's own token usage and
 * the organization's, as the Usage screens draw them, from the screens' own pieces. The four tiles
 * two by two, the bars stacked by the five largest groups with the rest as Other, the groups largest
 * first with their share, Export CSV and a link to the screen on the same view. A page with more
 * after it says so; the page after it is rows only; none yet, still running, refused and failed
 * each say so in words.
 *
 * In the app's stylesheet, light and dark, at a laptop's width and a phone's: nothing scrolls
 * sideways, every card is whole inside the window, and a row's words never run under its numbers.
 * Export CSV asks the export the Usage screen asks, for the same days and person.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-usage-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as settings-usage-cards-<engine>-<theme>-<width>.png.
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

describe("the answer the card reads", () => {
  test("is get_usage's, read leniently", () => {
    expect(usageResultOf({ kind: "activity" })).toBeUndefined();
    expect(usageResultOf("not json")).toBeUndefined();
    const read = usageResultOf({
      kind: "usage",
      action: "organization",
      range: "forever",
      from: "2026-11-10",
      to: "2026-12-09",
      interval: "fortnight",
      groupBy: "person",
      totals: { totalTokens: 12, requests: "many" },
      groups: [{ key: "p1", name: "Dana", totalTokens: 12 }, { key: "p2" }],
    });
    expect(read).toMatchObject({
      action: "organization",
      range: null,
      interval: "day",
      groupBy: "person",
      periods: null,
      totals: { totalTokens: 12, requests: 0 },
      groups: [{ key: "p1", name: "Dana", totalTokens: 12, email: null }],
    });
  });
});

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-usage.fixture.tsx"),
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

const CSV = "periodStart,personId\r\n2026-12-09,me\r\n";

async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
  exports: string[],
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    acceptDownloads: true,
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/cards.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // The Usage screens' export, as the card's Export CSV asks it.
    if (path === "/api/v2/organizations/default/token-usage/export") {
      exports.push(url.search);
      return route.fulfill({
        status: 200,
        contentType: "text/csv; charset=utf-8",
        body: CSV,
      });
    }
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .locator('[data-part="usage-mine"] [data-slot="usage-chart"]')
    .waitFor({ state: "attached", timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  // The chart takes its size from the stylesheet, so its bars are drawn once it is in.
  await page
    .locator(
      '[data-part="usage-mine"] [data-slot="usage-chart"] .recharts-bar-rectangle',
    )
    .first()
    .waitFor({ timeout: 15_000 });
  return page;
}

type Drawn = {
  state: string;
  title: string;
  caption: string;
  text: string;
  tiles: string[];
  bars: number;
  legend: string[];
  rows: { key: string; swatch: boolean; clear: boolean }[];
  sections: string[];
  more: boolean;
  empty: boolean;
  exportButton: boolean;
  link: { href: string; label: string } | null;
  inside: boolean;
};

function read(page: Page): Promise<Record<string, Drawn>> {
  return page.evaluate(() => {
    const words = (node: Element | null | undefined) =>
      (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    const out: Record<string, Drawn> = {};
    for (const part of document.querySelectorAll("[data-part]")) {
      const card = part.querySelector("[data-settings-card]");
      if (!card) continue;
      const box = card.getBoundingClientRect();
      const header = card.querySelectorAll("figcaption p");
      const link = card.querySelector("a[data-screen-link]");
      out[part.getAttribute("data-part") ?? ""] = {
        state: card.getAttribute("data-state") ?? "",
        title: words(header[0]),
        caption: words(header[1]),
        text: words(card),
        tiles: [...card.querySelectorAll('[data-slot="usage-tile"]')].map(
          (tile) => words(tile.querySelector("span")),
        ),
        bars: card.querySelectorAll(".recharts-bar-rectangle").length,
        legend: [...card.querySelectorAll(".recharts-legend-wrapper div > div")]
          .map((entry) => words(entry))
          .filter(Boolean),
        rows: [...card.querySelectorAll("[data-usage-group]")].map((row) => {
          const content = row
            .querySelector('[data-slot="item-content"]')
            ?.getBoundingClientRect();
          const actions = row
            .querySelector('[data-slot="item-actions"]')
            ?.getBoundingClientRect();
          const rowBox = row.getBoundingClientRect();
          return {
            key: row.getAttribute("data-usage-group") ?? "",
            swatch: row.querySelector("[class*='bg-chart-']") !== null,
            // The words end before the numbers start, and both are inside the row.
            clear:
              !!content &&
              !!actions &&
              content.right <= actions.left + 0.5 &&
              rowBox.left >= box.left - 0.5 &&
              rowBox.right <= box.right + 0.5,
          };
        }),
        sections: [...card.querySelectorAll("section[data-section]")].map(
          (section) => words(section.querySelector("p")),
        ),
        more: card.querySelector("[data-more]") !== null,
        empty: card.querySelector("[data-usage-empty]") !== null,
        exportButton: [...card.querySelectorAll("button")].some(
          (button) => words(button) === "Export CSV",
        ),
        link: link
          ? { href: link.getAttribute("href") ?? "", label: words(link) }
          : null,
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

describe.skipIf(!asked)("the usage card", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`shows token usage as the Usage screen does, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const exports: string[] = [];
          const page = await open(engine, theme, window, exports);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `settings-usage-cards-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            const cards = await read(page);
            for (const card of Object.values(cards)) {
              expect(card.inside).toBe(true);
              for (const row of card.rows) expect(row.clear).toBe(true);
            }

            // A person's own: the screen's tiles, its bars, its rows, Export CSV and the screen.
            const mine = cards["usage-mine"];
            expect(mine).toMatchObject({
              state: "done",
              title: "Your usage",
              caption: "Last 30 days, by day",
              tiles: [
                "Total tokens",
                "Input tokens",
                "Output tokens",
                "Requests",
              ],
              sections: ["Bots"],
              more: false,
              exportButton: true,
              link: {
                href: "/settings/usage?range=30d&interval=day&groupBy=bot",
                label: "Open Usage",
              },
            });
            expect(mine?.bars).toBeGreaterThan(0);
            expect(mine?.legend).toEqual(["Scout", "Ledger", "Writer"]);
            expect(mine?.rows.map((row) => row.key)).toEqual([
              "bot-scout",
              "bot-ledger",
              "bot-writer",
            ]);
            expect(mine?.rows.every((row) => row.swatch)).toBe(true);
            expect(mine?.text).toContain("Days are UTC.");

            // The organization's: people, ten a page, the five largest charted, and more after it.
            const organization = cards["usage-organization"];
            expect(organization).toMatchObject({
              state: "done",
              title: "Everyone's usage",
              tiles: [
                "Total tokens",
                "Input tokens",
                "Output tokens",
                "People",
              ],
              sections: ["People"],
              more: true,
              link: {
                href: "/admin/usage?range=30d&interval=day&groupBy=person",
              },
            });
            expect(organization?.rows).toHaveLength(10);
            expect(organization?.rows.map((row) => row.swatch)).toEqual([
              true,
              true,
              true,
              true,
              true,
              false,
              false,
              false,
              false,
              false,
            ]);
            expect(organization?.legend.at(-1)).toBe("Other");
            expect(organization?.text).toContain("dana@northwind.example");

            const teams = cards["usage-teams"];
            expect(teams).toMatchObject({
              caption: "Last 90 days, by week",
              sections: ["Teams"],
            });
            expect(teams?.text).toContain(
              "A person in two teams counts in both",
            );
            expect(teams?.text).toContain("No team");

            // The page after the first: its rows only, no tiles and no chart, no colors.
            const next = cards["usage-next"];
            expect(next).toMatchObject({
              state: "done",
              tiles: [],
              bars: 0,
              sections: ["More people"],
            });
            expect(next?.rows.map((row) => row.key)).toEqual([
              "person-zoe",
              "",
            ]);
            expect(next?.rows.some((row) => row.swatch)).toBe(false);
            expect(next?.text).toContain("OpenBot");

            expect(cards["usage-empty"]).toMatchObject({
              state: "done",
              caption: "Last 7 days, by day",
              empty: true,
              tiles: [],
              bars: 0,
            });
            expect(cards["usage-empty"]?.text).toContain("No usage yet.");

            expect(cards["usage-running"]).toMatchObject({
              state: "running",
              title: "Everyone's usage",
              caption: "Reading…",
              tiles: [],
            });
            expect(cards["usage-refused"]).toMatchObject({
              state: "refused",
              caption: "Not read",
            });
            expect(cards["usage-refused"]?.text).toContain(
              "Only an admin can see the organization's usage.",
            );
            expect(cards["usage-failed"]).toMatchObject({
              state: "failed",
              caption: "Couldn't be read",
            });

            // Export CSV asks for the same days and the person's own, as their screen's button does.
            const download = page.waitForEvent("download");
            await page
              .locator('[data-part="usage-mine"] button', {
                hasText: "Export CSV",
              })
              .click();
            const file = await download;
            expect(file.suggestedFilename()).toMatch(
              /^token-usage-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
            );
            const asked = new URLSearchParams(exports[0] ?? "");
            expect(Object.fromEntries(asked)).toEqual({
              from: "2026-11-10",
              to: "2026-12-09",
              interval: "day",
              person: "me",
            });
          } finally {
            await page.close();
          }
        }, 90_000);
});
