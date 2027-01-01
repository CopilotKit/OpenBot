import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";

/**
 * A Bot with nothing yet, in a real Chromium and WebKit, light and dark, on a computer's screen and
 * a phone's:
 * - every empty state in Bot settings sits inside the panel's column, in from each side as far as
 *   its section's title (Skills and Memory). Found on the staging walk: they ran 20px past the edge,
 *   shadcn's `w-full` Empty with the panel's 10px beside it;
 * - every subhead starts where the rows under it start their icons and words, a group's own
 *   ("Every Bot", "Continue a conversation") included: it once sat 10px further in;
 * - Notifications draws each way as a row under Continue a conversation, with no empty box;
 * - New Bot's Connectors & computer with no accounts links the Connectors page inside the dialog.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-settings-empty-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each page in each case.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(fixture: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, fixture)],
    target: "browser",
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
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

const scripts: Record<string, string> = {};
const browsers: Browser[] = [];
const launched = new Map<string, Promise<Browser>>();

// Bundled as the file loads, as the other layout tests do: a hook's 5 s limit is too short for two
// bundles on a busy machine.
if (asked) {
  scripts.panel = await bundle("bot-settings-empty.fixture.tsx");
  scripts.maker = await bundle("bot-maker-layout.fixture.tsx");
}

afterAll(async () => {
  await Promise.all(browsers.map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

/** Style the page for every class it has drawn so far. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

type Engine = "chromium" | "webkit";
type Theme = "light" | "dark";

async function open(
  engine: Engine,
  theme: Theme,
  viewport: { width: number; height: number },
  script: string,
  at = "/",
): Promise<Page> {
  const playwright = await import("playwright-core");
  let browser = launched.get(engine);
  if (!browser) {
    browser = (
      engine === "chromium"
        ? playwright.chromium.launch({ channel: "chromium" })
        : playwright.webkit.launch()
    ).then((one) => {
      browsers.push(one);
      return one;
    });
    launched.set(engine, browser);
  }
  const page = await (await browser).newPage({
    viewport,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${at}`, { waitUntil: "domcontentloaded" });
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** What runs past the panel's body, by its text. The panel scrolls down, never sideways. */
async function overflowing(page: Page): Promise<string[]> {
  return page.locator("#side-panel-body").evaluate((body) => {
    const edge = body.getBoundingClientRect().right + 0.5;
    return [...body.querySelectorAll<HTMLElement>("*")]
      .filter((element) => element.getBoundingClientRect().right > edge)
      .map(
        (element) =>
          `${element.tagName.toLowerCase()}.${element.className}: ${element.textContent?.slice(0, 40)}`,
      );
  });
}

/**
 * Each empty state on the page: how far in it sits from the page's column (`.bot-settings`) on the
 * left and on the right, and how far in its section's title starts (`words`).
 */
async function emptyInsets(
  page: Page,
): Promise<{ left: number; right: number; words: number }[]> {
  return page.locator(".bot-settings").evaluate((column) => {
    const edge = column.getBoundingClientRect();
    return [...column.querySelectorAll<HTMLElement>('[data-slot="empty"]')].map(
      (empty) => {
        const box = empty.getBoundingClientRect();
        const title = empty
          .closest('[data-slot="page-section"]')
          ?.querySelector('[data-slot="page-section-title"]')
          ?.getBoundingClientRect();
        return {
          left: Math.round(box.left - edge.left),
          right: Math.round(edge.right - box.right),
          words: Math.round((title?.left ?? Number.NaN) - edge.left),
        };
      },
    );
  });
}

/**
 * Each subhead on the page with where its words start and where the next row's icon and words
 * start (the row's edge plus its padding), in px from the page's column.
 */
async function subheadEdges(
  page: Page,
): Promise<{ subhead: string; at: number; rows: number }[]> {
  return page.locator(".bot-settings").evaluate((column) => {
    const edge = column.getBoundingClientRect().left;
    const rows = [...column.querySelectorAll<HTMLElement>(".bot-settings-row")];
    return [
      ...column.querySelectorAll<HTMLElement>(".bot-settings-subhead"),
    ].flatMap((subhead) => {
      const row = rows.find(
        (one) =>
          subhead.compareDocumentPosition(one) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      );
      if (!row) return [];
      return [
        {
          subhead: subhead.textContent ?? "",
          at: Math.round(subhead.getBoundingClientRect().left - edge),
          rows: Math.round(
            row.getBoundingClientRect().left -
              edge +
              Number.parseFloat(getComputedStyle(row).paddingLeft),
          ),
        },
      ];
    });
  });
}

/** Every subhead starts where the rows under it start their icons and words. */
async function expectSubheadsOnTheRowsEdge(page: Page) {
  const edges = await subheadEdges(page);
  expect(edges.map((one) => ({ ...one, at: one.rows }))).toEqual(edges);
}

describe.skipIf(!asked)(
  "A Bot with nothing yet, in Bot settings and New Bot",
  () => {
    for (const engine of ["chromium", "webkit"] as const)
      for (const theme of ["light", "dark"] as const)
        for (const [device, viewport] of [
          ["desktop", DESKTOP],
          ["phone", PHONE],
        ] as const) {
          const name = (what: string) => `${what}-${device}-${theme}-${engine}`;

          test(`${device}: empty states sit inside the panel and Notifications draws rows, in ${engine}, ${theme}`, async () => {
            const page = await open(
              engine,
              theme,
              viewport,
              scripts.panel ?? "",
            );
            try {
              await page.locator("#open-bot-settings").waitFor();
              await style(page);
              await page.locator("#open-bot-settings").click();
              await page
                .getByRole("button", { name: /^Explore Bots/ })
                .waitFor();

              for (const [row, page_] of [
                [/^Skills/, "skills"],
                [/^Memory/, "memory"],
              ] as const) {
                await page.getByRole("button", { name: row }).click();
                await page
                  .locator(
                    `.bot-settings[data-page="${page_}"] [data-slot="empty"]`,
                  )
                  .first()
                  .waitFor();
                await style(page);
                await save(page, name(`bot-${page_}-empty`));
                expect(await overflowing(page)).toEqual([]);
                await expectSubheadsOnTheRowsEdge(page);
                // In from each side as far as its section's title starts, never at the edge.
                const insets = await emptyInsets(page);
                expect(insets.length).toBeGreaterThan(0);
                for (const inset of insets) {
                  expect(inset.left).toBeGreaterThanOrEqual(10);
                  expect(inset).toEqual({
                    left: inset.words,
                    right: inset.words,
                    words: inset.words,
                  });
                }
                await page.getByRole("button", { name: "Back" }).click();
              }

              await page
                .getByRole("button", { name: /^Notifications/ })
                .click();
              const ways = page.getByRole("region", {
                name: "Continue a conversation",
              });
              await ways.getByRole("button", { name: /^SMS/ }).waitFor();
              await style(page);
              expect(await overflowing(page)).toEqual([]);
              expect(await emptyInsets(page)).toEqual([]);
              // Every way a row of the panel's size, Microsoft Teams among them, said as not offered.
              await save(page, name("bot-notifications-rows"));
              await expectSubheadsOnTheRowsEdge(page);
              // Whether a way not offered can be pressed depends on who is looking (whoever runs
              // OpenBot sees Set it up); either way it says so on its row.
              const rows = await ways
                .locator(".bot-settings-row")
                .evaluateAll((all) =>
                  all.map((row) => ({
                    name: row.querySelector("b")?.textContent,
                    tall: row.getBoundingClientRect().height >= 59.5,
                    unavailable: /isn't available on this OpenBot/.test(
                      row.textContent ?? "",
                    ),
                  })),
                );
              expect(rows).toEqual([
                { name: "Slack", tall: true, unavailable: false },
                { name: "Microsoft Teams", tall: true, unavailable: true },
                { name: "SMS", tall: true, unavailable: false },
              ]);
            } finally {
              await page.close();
            }
          });

          test(`${device}: New Bot's Connectors & computer with no accounts links the Connectors page, in ${engine}, ${theme}`, async () => {
            const page = await open(
              engine,
              theme,
              viewport,
              scripts.maker ?? "",
              "/?none",
            );
            try {
              const row = page.getByRole("button", {
                name: /^Connectors & computer/,
              });
              await row.waitFor();
              await style(page);
              await row.click();
              // The link, named Connectors, to the Connectors page: waited for, not read once.
              await page
                .locator('#botBuilder .mk-explanation a[href="/connections"]')
                .filter({ hasText: /^Connectors$/ })
                .waitFor();
              await style(page);
              // The line and its link inside the dialog, never past it.
              const inside = await page.evaluate(() => {
                const dialog = document
                  .getElementById("botBuilder")
                  ?.getBoundingClientRect();
                const line = document
                  .querySelector("#botBuilder .mk-explanation")
                  ?.getBoundingClientRect();
                return (
                  !!dialog &&
                  !!line &&
                  line.left >= dialog.left &&
                  line.right <= dialog.right + 0.5
                );
              });
              expect(inside).toBe(true);
              // Isolated computer's switch keeps its 32px: its root is a span, and the row's
              // rule for its words once stretched it across the row.
              const isolated = await page
                .locator("#botBuilder .mk-switch-control")
                .evaluate((one) =>
                  Math.round(one.getBoundingClientRect().width),
                );
              // The design's 32px, give or take its 1px edge; stretched, it measured ~190px.
              expect(isolated).toBeGreaterThanOrEqual(32);
              expect(isolated).toBeLessThanOrEqual(34);
              await save(page, name("new-bot-connectors-none"));
            } finally {
              await page.close();
            }
          });
        }
  },
);
