import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * The business-intelligence answer a Bot draws with OpenBot's catalog reads right: the headline
 * figure and its change, ranked bars, the exact values, the filters and the source. And the
 * catalog's Chart no longer draws the display bugs seen on staging on 2026-12-03, each checked here
 * where a person would see it:
 *
 * 1. Compact money dropped its decimal: $1.5M read "$2M", $4.58M read "$5M".
 * 2. A bar's value axis started where its data did, so a 23% rise looked fivefold.
 * 3. The key of a horizontal bar chart listed its series the other way round (Q2 before Q3).
 * 4. A Card in the conversation had no card behind it: a border round the panel's colour.
 * And the smaller ones: bars as wide as the panel, "North America" broken over two lines in the
 * category column, and dashed grid lines where the app draws solid hairlines.
 *
 * Rendered in a real browser, from the real transcript, catalog and CopilotKit renderer, with
 * CopilotKit's stylesheet and the app's in the order main.tsx imports them.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/a2ui-bi.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each answer is saved as bi-<answer>-<engine>-<theme>.png, beside the
 * gallery's own bar chart and metrics card.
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

/** The fixture and what it imports, built for a browser. */
async function bundle(): Promise<Map<string, { type: string; body: Blob }>> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "a2ui-bi.fixture.tsx")],
    target: "browser",
    naming: { entry: "fixture.[ext]", asset: "[name].[ext]" },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The catalog's Map loads it on demand; OpenBot omits Map and does not ship it.
    external: ["maplibre-gl"],
    plugins: [marksPlugin],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const files = new Map<string, { type: string; body: Blob }>();
  for (const output of built.outputs)
    files.set(`/${basename(output.path)}`, {
      type: output.type,
      body: output,
    });
  return files;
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

let files: Map<string, { type: string; body: Blob }>;
const browsers = new Map<string, Browser>();

async function browserFor(name: "chromium" | "webkit"): Promise<Browser> {
  let browser = browsers.get(name);
  if (!browser) {
    const playwright = await import("playwright-core");
    browser =
      name === "chromium"
        ? // The CI job installs full Chromium without the headless shell.
          await playwright.chromium.launch({ channel: "chromium" })
        : await playwright.webkit.launch();
    browsers.set(name, browser);
  }
  return browser;
}

if (asked) files = await bundle();

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** What the page sent the runtime: a filter picked is an event the Bot is sent. */
type Sent = { body: string }[];

/** The conversation at a chat's width, styled once its answers have drawn. */
async function open(
  engine: "chromium" | "webkit",
  {
    query = "",
    theme = "light",
  }: { query?: string; theme?: "light" | "dark" } = {},
): Promise<{ page: Page; sent: Sent }> {
  const browser = await browserFor(engine);
  const context = await browser.newContext({
    viewport: { width: 680, height: 2600 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  const sent: Sent = [];
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  // Nothing leaves the machine.
  await context.route(
    (url) => !url.href.startsWith(ORIGIN),
    (route) => route.fulfill({ status: 404, body: "" }),
  );
  await context.route(`${ORIGIN}/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
      });
    // The stock AG-UI agent: says the run started and finished, and remembers what it was sent.
    if (path === "/agui") {
      const body = request.postData() ?? "";
      sent.push({ body });
      const input = JSON.parse(body || "{}");
      const events = [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
      ];
      return route.fulfill({
        contentType: "text/event-stream",
        body: events
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
      });
    }
    const file = files.get(path);
    if (file)
      return file.body
        .arrayBuffer()
        .then((body) =>
          route.fulfill({ contentType: file.type, body: Buffer.from(body) }),
        );
    // Inter, which the app's stylesheet asks for at ./files/.
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(`${ORIGIN}/${query}`);
  // Every chart has drawn once Recharts has loaded and laid its surfaces out.
  await page
    .locator(
      "[data-generative-ui-chat-surface] .recharts-surface .recharts-yAxis-tick-labels text",
    )
    .first()
    .waitFor({ timeout: 15_000 });
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  // CopilotKit's stylesheet first, then the app's, as main.tsx imports them.
  await page.addStyleTag({
    content: readFileSync(
      packageStylesheet("@copilotkit/react-core/v2/styles.css"),
      "utf8",
    ),
  });
  await page.addStyleTag({ content: await stylesheet(classes) });
  await page.evaluate(() => document.fonts.ready);
  return { page, sent };
}

/** Waits for `done` to hold, checking every 50ms, and fails after `timeout`. */
async function until(done: () => boolean, timeout = 5_000): Promise<void> {
  const end = Date.now() + timeout;
  while (!done()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The answer a Bot drew under this surface id. */
function answer(page: Page, surface: string) {
  return page.locator(`[data-generative-ui-chat-surface="${surface}"]`);
}

/** The words of the value axis' ticks of a chart, in the order drawn. */
function valueTicks(page: Page, surface: string, axis: "x" | "y") {
  return answer(page, surface)
    .locator(`.recharts-${axis}Axis-tick-labels text`)
    .allTextContents();
}

for (const engine of engines) {
  describe.skipIf(!asked)(`a BI answer a Bot draws, in ${engine}`, () => {
    test("compact money keeps its decimal, and the exact figure is read out", async () => {
      const { page } = await open(engine);
      try {
        // The axis of $1.5M to $1.85M columns: half a million steps, each written with its decimal.
        expect(await valueTicks(page, "money", "y")).toContain("$1.5M");
        // A screen reader is read the exact figures, not "$2M".
        const cells = await answer(page, "money")
          .locator("[data-a2ui-chart] ~ table td")
          .allTextContents();
        expect(cells).toEqual(["$1,500,000", "$1,650,000", "$1,845,000"]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test("a bar's value axis starts at zero", async () => {
      const { page } = await open(engine);
      try {
        expect((await valueTicks(page, "money", "y"))[0]).toBe("$0");
        expect((await valueTicks(page, "quarters", "x"))[0]).toBe("0");
        // So the bars keep the proportions of their values: $1.845M is 1.23 times $1.5M, not five.
        const heights = await answer(page, "money")
          .locator(".recharts-bar-rectangle path")
          .evaluateAll((paths) =>
            paths.map((path) => path.getBoundingClientRect().height),
          );
        expect(heights).toHaveLength(3);
        expect(heights[2] / heights[0]).toBeCloseTo(1_845_000 / 1_500_000, 1);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test("the key lists the series in the order the Bot gave them", async () => {
      const { page } = await open(engine);
      try {
        const key = await answer(page, "quarters")
          .locator(".recharts-legend-item-text, [data-slot='chart-legend'] li")
          .allTextContents();
        expect(key.map((entry) => entry.trim())).toEqual(["Q3", "Q2"]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test("a Card in the conversation stands on the card surface", async () => {
      const { page } = await open(engine);
      try {
        const colours = await answer(page, "card")
          .locator('[data-a2ui-card="top"]')
          .evaluate((card) => {
            const probe = document.createElement("div");
            probe.style.background = "var(--card)";
            document.body.append(probe);
            const surface = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return { card: getComputedStyle(card).backgroundColor, surface };
          });
        expect(colours.card).not.toBe("rgba(0, 0, 0, 0)");
        expect(colours.card).toBe(colours.surface);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test("bars keep a sensible width, labels stay on one line, the grid is solid hairlines", async () => {
      const { page } = await open(engine);
      try {
        // Three columns across a chat's width: each no wider than the gallery's widest column.
        const widths = await answer(page, "money")
          .locator(".recharts-bar-rectangle path")
          .evaluateAll((paths) =>
            paths.map((path) => path.getBoundingClientRect().width),
          );
        for (const width of widths) expect(width).toBeLessThanOrEqual(48.5);
        const heights = await answer(page, "quarters")
          .locator(".recharts-bar-rectangle path")
          .evaluateAll((paths) =>
            paths.map((path) => path.getBoundingClientRect().height),
          );
        for (const height of heights) expect(height).toBeLessThanOrEqual(20.5);

        // "North America" whole, on one line, beside its bars, once the app's type has loaded: the
        // column is measured in Inter, not in the face drawn before it loaded (cut to "North
        // Ameri…" in WebKit on Linux when the column kept the fallback's width).
        const ticks =
          '[data-generative-ui-chat-surface="quarters"] .recharts-yAxis-tick-labels text';
        // clock: a look for something that may not come, so it stops looking after this long.
        await page
          .waitForFunction(
            (selector) =>
              [...document.querySelectorAll(selector)].some(
                (text) => text.textContent === "North America",
              ),
            ticks,
            { timeout: 5_000 },
          )
          // Not drawn whole: the assertion below says what was drawn instead.
          .catch(() => undefined);
        const labels = await answer(page, "quarters")
          .locator(".recharts-yAxis-tick-labels text")
          .evaluateAll((texts) =>
            texts.map((text) => ({
              words: text.textContent,
              lines: Math.max(1, text.querySelectorAll("tspan").length),
            })),
          );
        expect(labels).toContainEqual({ words: "North America", lines: 1 });

        const dashes = await answer(page, "money")
          .locator(".recharts-cartesian-grid line")
          .evaluateAll((lines) =>
            lines.map((line) => getComputedStyle(line).strokeDasharray),
          );
        expect(dashes.length).toBeGreaterThan(0);
        for (const dash of dashes) expect(dash).toBe("none");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test("the KPI, the filters and the source read as the answer says", async () => {
      const { page, sent } = await open(engine);
      try {
        const bookings = answer(page, "bookings");
        const kpis = await bookings
          .locator("[data-slot='kpi-card']")
          .evaluateAll((cards) =>
            cards.map((card) => ({
              label: card.querySelector("[data-slot='kpi-label']")?.textContent,
              period: card.querySelector("[data-slot='kpi-period']")
                ?.textContent,
              value: card.querySelector(
                "[data-slot='kpi-value'] > span:first-child",
              )?.textContent,
              exact: card.querySelector("[data-slot='kpi-value'] .sr-only")
                ?.textContent,
              change: card
                .querySelector("[data-slot='kpi-change']")
                ?.textContent?.replace(/\s+/g, " ")
                .trim(),
            })),
          );
        // The change and the rate are worked out by the card from raw numbers.
        expect(kpis).toEqual([
          {
            label: "Bookings",
            period: "Q3 2026",
            value: "$10.2M",
            exact: "$10,200,000",
            change: "+9.8% (good)vs Q2 2026 · +$910.4K",
          },
          {
            label: "Win rate",
            period: "Q3 2026",
            // 312 / 1,150 is 27.13%: one decimal, so it agrees with "+2.6 pts" from 24.5%.
            value: "27.1%",
            exact: undefined,
            change: "+2.6 pts (good)vs Q2 2026",
          },
        ]);

        await expectSettled(async () =>
          (await bookings.locator("[data-slot='source-note']").textContent())
            ?.replace(/\s+/g, " ")
            .trim(),
        ).toBe(
          "Source: revops.bookings· 1 Jul – 30 Sep 2026· USD· Segment: AllSample data",
        );

        // Each filter says what it is set to, and picking another sends the Bot the new filters.
        const segment = bookings.getByRole("combobox", { name: "Segment" });
        await expectSettled(async () =>
          (await segment.textContent())?.trim(),
        ).toBe("SegmentAll");
        await segment.click();
        await page.getByRole("option", { name: "Enterprise" }).click();
        await expectSettled(async () =>
          (await segment.textContent())?.trim(),
        ).toBe("SegmentEnterprise");
        await until(() =>
          sent.some((request) =>
            request.body.includes("Apply the new filters"),
          ),
        );
        const event = sent
          .map((request) => request.body)
          .find((body) => body.includes("Apply the new filters"));
        expect(event).toContain('"filter":"segment"');
        expect(event).toContain('"value":"enterprise"');
        expect(event).toContain('"period":"2026-q3"');
      } finally {
        await page.context().close();
      }
    }, 60_000);

    /*
     * Found in the end-to-end run on staging, 2026-12-07, on the answer to "which pipeline sources
     * are growing and which are shrinking?" (the `pipeline` surface holds its figures).
     */

    test("a change and a percent keep one decimal, as the table beside them does", async () => {
      const { page } = await open(engine, { query: "?only=pipeline" });
      try {
        const pipeline = answer(page, "pipeline");
        // −34.59% read "−35%" on the card while the table under it read "−34.6%".
        await expectSettled(async () =>
          (await pipeline.locator("[data-slot='kpi-change']").textContent())
            ?.replace(/\s+/g, " ")
            .trim(),
        ).toBe("−34.6% (bad)vs Jul–Nov 2025 · −$12.3M");
        // And a chart of percents read 34% and −35% for the same figures.
        const shares = await pipeline
          .locator("[data-slot='a2ui-chart']")
          .nth(1)
          .locator("[data-a2ui-chart] ~ table td")
          .allTextContents();
        expect(shares).toEqual(["34.2%", "6.5%", "-34.6%"]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test("a bar below zero keeps its figure clear of the category labels", async () => {
      const { page } = await open(engine, { query: "?only=pipeline" });
      try {
        const chart = answer(page, "pipeline")
          .locator("[data-slot='a2ui-chart']")
          .first();
        await chart.locator(".recharts-label-list text").first().waitFor();
        const boxes = await chart.evaluate((figure) => {
          const box = (element: Element) => {
            const rect = element.getBoundingClientRect();
            return {
              text: element.textContent ?? "",
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
            };
          };
          return {
            figures: [
              ...figure.querySelectorAll(".recharts-label-list text"),
            ].map(box),
            categories: [
              ...figure.querySelectorAll("[data-category-tick]"),
            ].map(box),
          };
        });
        // "-$12.3M" was drawn over "Outbound SDR": the bar ran to the plot's edge and its figure
        // was drawn past it, into the column of names.
        expect(boxes.figures.map((figure) => figure.text)).toContain("-$12.3M");
        const overlaps = boxes.figures.flatMap((figure) =>
          boxes.categories
            .filter(
              (name) =>
                figure.left < name.right &&
                name.left < figure.right &&
                figure.top < name.bottom &&
                name.top < figure.bottom,
            )
            .map((name) => `${figure.text} over ${name.text}`),
        );
        expect(overlaps).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test("a table's raw numbers are written with their thousands grouped", async () => {
      const { page } = await open(engine, { query: "?only=pipeline" });
      try {
        const cells = await answer(page, "pipeline")
          .locator(".a2ui-std-table tbody td")
          .allTextContents();
        // 29625000 read as eight digits in a row; a year stays a year.
        expect(cells).toEqual([
          "Partner",
          "29,625,000",
          "39,769,000",
          "10,144,000",
          "2026",
          "Outbound SDR",
          "35,701,500",
          "23,353,500",
          "-12,348,000",
          "2026",
        ]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test("the source line never starts a line with a separator", async () => {
      const { page } = await open(engine, { query: "?only=pipeline" });
      try {
        const starts = await answer(page, "pipeline")
          .locator("[data-slot='source-note']")
          .evaluate((note) => {
            const shown = note.getBoundingClientRect();
            const separators = [
              ...note.querySelectorAll("span[aria-hidden='true']"),
            ].filter((separator) => separator.textContent?.trim() === "·");
            const lines = new Set<number>();
            const leading: string[] = [];
            for (const separator of separators) {
              const rect = separator.getBoundingClientRect();
              lines.add(Math.round(rect.top));
              // Out of sight, left of the line: not drawn.
              if (rect.right <= shown.left + 0.5) continue;
              const before = [...note.querySelectorAll("*")].some((other) => {
                if (other === separator || other.contains(separator))
                  return false;
                const box = other.getBoundingClientRect();
                return (
                  box.width > 0 &&
                  box.right > shown.left + 0.5 &&
                  box.right <= rect.left + 1 &&
                  box.top < rect.bottom &&
                  rect.top < box.bottom
                );
              });
              if (!before)
                leading.push(
                  (separator.parentElement?.textContent ?? "").trim(),
                );
            }
            return { leading, lines: lines.size };
          });
        // The line wraps: its later lines began "· USD …", "· Opportunity status …".
        expect(starts.lines).toBeGreaterThan(1);
        expect(starts.leading).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test.skipIf(!shots)(
      "screenshots at a chat's width, beside the gallery's own",
      async () => {
        if (!shots) return;
        mkdirSync(shots, { recursive: true });
        for (const theme of ["light", "dark"] as const) {
          for (const only of [
            "bookings",
            "money",
            "quarters",
            "card",
            "pipeline",
          ]) {
            const { page } = await open(engine, {
              query: `?only=${only}${only === "bookings" ? "&gallery=1" : ""}`,
              theme,
            });
            try {
              // Once the turns have faded in.
              await page.evaluate(() =>
                Promise.all(
                  document
                    .getAnimations()
                    .map((animation) =>
                      animation.effect?.getComputedTiming().endTime === Infinity
                        ? animation.cancel()
                        : animation.finish(),
                    ),
                ),
              );
              const bottom = await page.evaluate(() =>
                Math.max(
                  ...[
                    ...document.querySelectorAll(
                      "[data-generative-ui-chat-surface], [data-gallery]",
                    ),
                  ].map((element) => element.getBoundingClientRect().bottom),
                ),
              );
              await page.screenshot({
                path: join(shots, `bi-${only}-${engine}-${theme}.png`),
                clip: {
                  x: 0,
                  y: 0,
                  width: 680,
                  height: Math.ceil(bottom) + 32,
                },
              });
            } finally {
              await page.context().close();
            }
          }
        }
      },
      180_000,
    );
  });
}
