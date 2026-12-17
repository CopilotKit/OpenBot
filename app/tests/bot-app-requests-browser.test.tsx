import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A Bot's app requests (Bot admin) in a real browser: the Requests section on the Connectors tab with
 * requests waiting and decided, the same with none waiting, Bot admin's home across Bots, and the
 * `list_bot_app_requests`, `approve_bot_app_request` and `decline_bot_app_request` chat cards, done,
 * refused, running and waiting on the person. In the app's stylesheet, light and dark, at a laptop's
 * width and a phone's: nothing scrolls sideways, every card is whole inside the window, and each
 * request is one row with its two buttons.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-app-requests-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> the page and each screen are saved as app-requests-<what>-<engine>-<theme>-<width>.png.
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
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";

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
let script = "";

beforeAll(async () => {
  if (!asked) return;
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-app-requests.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // An app's mark is drawn from the vendored marks, which Vite loads by glob.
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
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  script = await entry.text();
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
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/cards.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .locator('[data-part="approval-decline"] [data-slot="decision-card"]')
    .waitFor({ timeout: 15_000 });
  for (const ready of [
    '[data-screen="deal-desk"] [data-request]',
    '[data-screen="ledger"] [data-row="requests-empty"]',
    '[data-screen="home"] [data-bot="ledger"]',
  ])
    await page.locator(ready).first().waitFor({ timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

type Card = {
  state: string;
  title: string;
  app: string | null;
  decision: string | null;
  link: string | null;
  inside: boolean;
};

function readCards(page: Page): Promise<Record<string, Card>> {
  return page.evaluate(() => {
    const out: Record<string, Card> = {};
    for (const part of document.querySelectorAll("[data-part]")) {
      const card =
        part.querySelector("[data-settings-card]") ??
        part.querySelector('[data-slot="decision-card"]');
      if (!card) continue;
      const box = card.getBoundingClientRect();
      out[part.getAttribute("data-part") ?? ""] = {
        state: card.getAttribute("data-state") ?? "",
        title: (card.querySelector("figcaption p")?.textContent ?? "").trim(),
        app: card.querySelector("[data-app]")?.getAttribute("data-app") ?? null,
        decision:
          card.querySelector('[data-slot="decision"]')?.textContent ?? null,
        link:
          card.querySelector("a[data-screen-link]")?.getAttribute("href") ??
          null,
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
      };
    }
    return out;
  }) as Promise<Record<string, Card>>;
}

type Row = {
  request: string;
  bot: string | null;
  buttons: { name: string; disabled: boolean; described: string | null }[];
  /** The two buttons sit inside the row, never past its right edge. */
  inside: boolean;
};

function readRows(page: Page, screen: string): Promise<Row[]> {
  return page.evaluate(
    (screen) =>
      [
        ...document.querySelectorAll(
          `[data-screen="${screen}"] [data-request]`,
        ),
      ].map((row) => {
        const box = row.getBoundingClientRect();
        const buttons = [...row.querySelectorAll("button")];
        return {
          request: row.getAttribute("data-request") ?? "",
          bot:
            row.querySelector("[data-bot]")?.getAttribute("data-bot") ?? null,
          buttons: buttons.map((button) => {
            const id = button.getAttribute("aria-describedby");
            return {
              name: (button.textContent ?? "").trim(),
              disabled:
                button.disabled ||
                button.getAttribute("aria-disabled") === "true",
              described: id
                ? (document.getElementById(id)?.textContent ?? null)
                : null,
            };
          }),
          inside: buttons.every((button) => {
            const own = button.getBoundingClientRect();
            return own.right <= box.right + 0.5 && own.left >= box.left - 0.5;
          }),
        };
      }),
    screen,
  ) as Promise<Row[]>;
}

describe.skipIf(!asked)("Bot admin's app requests", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`draw the Requests section, home and chat cards in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              const name = (what: string) =>
                join(
                  shots,
                  `app-requests-${what}-${engine}-${theme}-${window.width}.png`,
                );
              await page.screenshot({ path: name("page"), fullPage: true });
              for (const screen of ["deal-desk", "ledger", "home"])
                await page
                  .locator(`[data-screen="${screen}"]`)
                  .screenshot({ path: name(screen) });
              await page
                .locator('section[aria-label="Conversation"]')
                .screenshot({ path: name("cards") });
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);

            // Deal Desk, seen by an organization admin: two rows, Decline and Approve each.
            const dealDesk = await readRows(page, "deal-desk");
            expect(dealDesk.map((row) => row.request)).toEqual([
              "deal-desk:salesforce:enable",
              "deal-desk:github:enable",
            ]);
            for (const row of dealDesk) {
              expect(row.inside).toBe(true);
              expect(row.bot).toBeNull();
              expect(row.buttons.map((button) => button.name)).toEqual([
                "Decline",
                "Approve",
              ]);
              expect(row.buttons.some((button) => button.disabled)).toBe(false);
            }
            // Decided lately: one line each, below the rows.
            const handled = await page.evaluate(() =>
              [
                ...document.querySelectorAll(
                  '[data-screen="deal-desk"] [data-slot="requests-handled"] li',
                ),
              ].map((line) => line.getAttribute("data-status")),
            );
            expect(handled).toEqual(["approved", "declined"]);

            // Ledger: nothing waiting, the empty row, and its decided line.
            expect(await readRows(page, "ledger")).toEqual([]);

            // Home: every Bot's, each row naming its Bot; Ledger's Approve can't be pressed, and says why.
            const home = await readRows(page, "home");
            expect(home.map((row) => row.bot)).toEqual([
              "deal-desk",
              "deal-desk",
              "ledger",
            ]);
            const jira = home[2]?.buttons.find(
              (button) => button.name === "Approve",
            );
            expect(jira?.disabled).toBe(true);
            expect(jira?.described).toContain("organization admin");
            for (const row of home) expect(row.inside).toBe(true);

            // The chat cards, each whole inside the column.
            const cards = await readCards(page);
            for (const card of Object.values(cards))
              expect(card.inside).toBe(true);
            expect(cards["list-done"]).toMatchObject({
              state: "done",
              link: "/bots/deal-desk/connectors#requests",
            });
            expect(cards["approve-done"]).toMatchObject({
              state: "done",
              app: "salesforce",
              link: "/bots/deal-desk/connectors?open=salesforce",
            });
            expect(cards["approve-done"]?.decision).toContain(
              "Omar and 2 others were told",
            );
            expect(cards["approve-refused"]).toMatchObject({
              state: "refused",
              decision: null,
              link: null,
            });
            expect(cards["decline-done"]).toMatchObject({
              state: "done",
              app: "notion",
            });
            expect(cards["decline-done"]?.decision).toContain("Dev was told");
            expect(cards["decline-running"]).toMatchObject({
              state: "running",
              decision: null,
              link: null,
            });
            // Asked in words a person would use, never the tool's name.
            expect(cards["approval-decline"]?.title).not.toMatch(/_|bot app/i);
            expect(cards["approval-decline"]?.title).toContain("Deal Desk");
            // Asks every time: Allow once and Deny, never a rule that stands.
            await expectSettled(() =>
              page
                .locator('[data-part="approval-decline"] input[type="radio"]')
                .count(),
            ).toBe(2);
          } finally {
            await page.close();
          }
        }, 90_000);
});
