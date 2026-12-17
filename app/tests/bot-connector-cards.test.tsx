import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Bot admin's connector cards in a real browser: `set_bot_connector_levels` and `add_bot_connector`,
 * done, running, refused and failed, and waiting on the person as their approval cards, beside the
 * Connectors tab they change. Drawn by the call's name and result as the transcript draws them.
 *
 * Each card draws the app as the tab's row draws it (its mark, name, count and account) and each
 * action's level before and after as the tab's own level badges, so a person reads the card as the
 * tab. In the app's stylesheet, light and dark, at a laptop's width and a phone's: nothing scrolls
 * sideways and every card is whole inside the window.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-connector-cards.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as connector-cards-<engine>-<theme>-<width>.png.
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
    entrypoints: [join(import.meta.dir, "bot-connector-cards.fixture.tsx")],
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
  });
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
    .locator('[data-part="approval-add"] [data-slot="decision-card"]')
    .waitFor({ timeout: 15_000 });
  await page
    .locator('[data-side="screen"] [data-action="GMAIL_SEND_EMAIL"]')
    .waitFor({ timeout: 15_000 });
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

type Drawn = {
  state: string;
  title: string;
  app: string | null;
  /** Each level row: the action, and its level before and after. */
  levels: { action: string; before: string | null; after: string | null }[];
  link: string | null;
  /** The card's reason line (why it was refused or failed), where it has one. */
  reason: string | null;
  inside: boolean;
};

function read(page: Page): Promise<Record<string, Drawn>> {
  return page.evaluate(() => {
    const out: Record<string, Drawn> = {};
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
        levels: [
          ...card.querySelectorAll('[data-slot="level-change-rows"] li'),
        ].map((row) => ({
          action: row.getAttribute("data-action") ?? "",
          before: row.getAttribute("data-before"),
          after: row.getAttribute("data-after"),
        })),
        link:
          card.querySelector("a[data-screen-link]")?.getAttribute("href") ??
          null,
        reason:
          card
            .querySelector('[role="status"], [role="alert"]')
            ?.textContent?.trim() || null,
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

describe.skipIf(!asked)("Bot admin's connector cards", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`draw each level as the Connectors tab does, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `connector-cards-${engine}-${theme}-${window.width}.png`,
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
            for (const card of Object.values(cards))
              expect(card.inside).toBe(true);

            const levels = [
              {
                action: "composio-gmail/GMAIL_SEND_EMAIL",
                before: "ask",
                after: "off",
              },
              {
                action: "composio-gmail/GMAIL_CREATE_EMAIL_DRAFT",
                before: "allowed",
                after: "ask",
              },
            ];
            expect(cards["levels-done"]).toMatchObject({
              state: "done",
              app: "composio-gmail",
              levels,
              link: "/bots/deal-desk/connectors?open=composio-gmail",
            });
            // Still running: the app the call names, no rows yet, nothing to open.
            expect(cards["levels-running"]).toMatchObject({
              state: "running",
              levels: [],
              link: null,
            });
            // Refused before any change was worked out (the server checks first): the card says
            // so, with the server's reason, and offers nothing to open.
            for (const part of ["levels-refused", "add-refused"]) {
              expect(cards[part]).toMatchObject({
                state: "refused",
                levels: [],
                link: null,
              });
              expect(cards[part]?.reason).toBeTruthy();
            }
            expect(cards["levels-failed"]).toMatchObject({
              state: "failed",
              link: null,
            });
            // Added: each action at its default, with nothing before it.
            expect(cards["add-done"]).toMatchObject({
              state: "done",
              app: "composio-slack",
              link: "/bots/deal-desk/connectors?open=composio-slack",
            });
            expect(
              cards["add-done"]?.levels.map((row) => [row.before, row.after]),
            ).toEqual([
              [null, "ask"],
              [null, "allowed"],
              [null, "off"],
            ]);
            // Waiting on the person: the same rows, before and after.
            expect(cards["approval-levels"]?.levels).toEqual(levels);
            expect(cards["approval-add"]?.levels).toHaveLength(3);
            // Asked in words a person would use, never the tool's name. Found in the first look
            // (16 Dec 2026): the cards read "Set bot connector levels on OpenBot settings".
            expect(cards["approval-levels"]?.title).toBe(
              "Change what Deal Desk can do in Gmail",
            );
            expect(cards["approval-add"]?.title).toBe("Add Slack to Deal Desk");

            // The tab beside it shows what the done card says.
            const tab = await page.evaluate(() =>
              Object.fromEntries(
                [
                  ...document.querySelectorAll(
                    '[data-side="screen"] [data-action]',
                  ),
                ].map((row) => [
                  row.getAttribute("data-action"),
                  row.getAttribute("data-level"),
                ]),
              ),
            );
            expect(tab.GMAIL_SEND_EMAIL).toBe("off");
            expect(tab.GMAIL_CREATE_EMAIL_DRAFT).toBe("ask");
          } finally {
            await page.close();
          }
        }, 90_000);
});
