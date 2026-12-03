import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import {
  BOOKINGS,
  KPI,
  MONTH_CHART_TITLE,
  REGION_CHART_TITLE,
} from "./a2ui-bi-answer.data";

/**
 * A Business Intelligence Bot's answer draws in the conversation from what a Bot sends today.
 *
 * The Bot draws its answer from the standard components alone (a2ui-bi-answer.data.ts): a Card with
 * the headline figure, how it changed and where it came from, and a bar chart of the regions. This
 * proves that payload draws in OpenBot's own transcript, every operation accepted; that a follow-up
 * redraws the same answer in place rather than drawing a second one under it; and that a
 * conversation opened again, read back from what its thread stores, draws the same.
 *
 * Rendered in a real Chromium, because the chart is SVG that Recharts lays out from the size it is
 * given, and the card's look is the cascade of CopilotKit's stylesheet, the app's and the catalog's
 * inline styles. The transcript is the real component, the answer arrives as the runtime's activity
 * and CopilotKit's renderer draws it; the stylesheets are CopilotKit's and the app's own, in the
 * order main.tsx imports them.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/a2ui-bi-answer.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves the answer, the follow-up and the gallery's own bar
 * chart, for comparison, at a chat column's width and a phone's, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "a2ui-bi-answer.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    // The catalog's Map loads it on demand; OpenBot omits Map and does not ship it.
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

/**
 * The page's script and the browser, ready before any test starts. This waits for the bundle to be
 * built and for Chromium to say it has started (Playwright's own launch timeout bounds that), not
 * on a hook's clock: a `beforeAll` gets 5 s, and on a cold runner the two can take longer.
 */
async function ready(): Promise<{ script: string; browser: Browser }> {
  const script = await bundle();
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  const browser = await chromium.launch({ channel: "chromium" });
  return { script, browser };
}

let browser: Browser;
let script: string;
if (asked) ({ script, browser } = await ready());

afterAll(async () => {
  await browser?.close();
});

/** A chat column's width, as a conversation beside the sidebar has it, and a phone's. */
const CHAT = 720;
const PHONE = 420;

const SURFACE = "[data-generative-ui-chat-surface]";

/** The conversation at a width, styled once its chart has drawn. */
async function open(
  query: string,
  { width = CHAT, theme = "light" as "light" | "dark" } = {},
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: 1600 },
    deviceScaleFactor: 2,
  });
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/answer.js"></script></body></html>`,
      });
    if (path === "/answer.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    // Figtree, which the app's stylesheet asks for at ./files/.
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/${query}${query ? "&" : "?"}theme=${theme}`);
  await drawn(page);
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
  // Recharts measures its box: let it lay out again at the styled width.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(resolve)),
  );
  return page;
}

/** Until the chart's bars, or the gallery's, are drawn. */
async function drawn(page: Page) {
  await page
    .locator(`${SURFACE} .recharts-bar-rectangle, [data-bar]`)
    .first()
    // Attached, not visible: until the app's stylesheet is added, a gallery bar has no size.
    .waitFor({ state: "attached", timeout: 10_000 });
}

/** What the answer shows: its text, and its chart as Recharts drew it. */
function answer(page: Page) {
  return page.$eval(SURFACE, (frame) => {
    const series = [...frame.querySelectorAll(".recharts-bar")].map((layer) =>
      [...layer.querySelectorAll(".recharts-bar-rectangle path")].map((bar) => {
        const box = bar.getBoundingClientRect();
        return {
          width: Math.round(box.width),
          height: Math.round(box.height),
          fill: getComputedStyle(bar).fill,
        };
      }),
    );
    // An axis's labels, each a line (`tspan`) per word group when Recharts wraps it.
    const labels = (axis: string) =>
      [
        ...frame.querySelectorAll(
          `.recharts-${axis}-tick-labels .recharts-cartesian-axis-tick-value`,
        ),
      ].map((tick) =>
        [...tick.querySelectorAll("tspan")].map((line) => line.textContent),
      );
    const ticks = (axis: string) =>
      labels(axis).map((lines) => lines.join(" "));
    const chart = frame.querySelector("[data-a2ui-chart]");
    return {
      text: (frame as HTMLElement).innerText,
      caption: frame.querySelector("figcaption")?.textContent,
      series,
      xTicks: ticks("xAxis"),
      yTicks: ticks("yAxis"),
      wrapped: [...labels("xAxis"), ...labels("yAxis")].some(
        (lines) => lines.length > 1,
      ),
      legend: [...frame.querySelectorAll(".recharts-legend-item-text")].map(
        (item) => item.textContent,
      ),
      overflows:
        chart !== null &&
        (chart.scrollWidth > chart.clientWidth ||
          frame.scrollWidth > frame.clientWidth),
    };
  });
}

/** The scheme's chart colours, as the browser resolves them. */
function chartColours(page: Page) {
  return page.evaluate(() =>
    ["--chart-1", "--chart-2"].map((token) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${token})`;
      document.body.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    }),
  );
}

async function problems(page: Page) {
  return page.evaluate(() => ({
    errors: window.generativeUiErrors,
    unreadable: window.historyUnreadable,
  }));
}

const REGIONS = BOOKINGS.byRegion.map((row) => row.region);
const MONTHS = BOOKINGS.byMonth.map((row) => row.month);

describe.skipIf(!asked)("a Business Intelligence Bot's answer", () => {
  test("draws its headline figure and a bar per region for each quarter, every operation accepted", async () => {
    for (const width of [CHAT, PHONE]) {
      const page = await open("?only=answer", { width });
      try {
        expect(await problems(page)).toEqual({ errors: [], unreadable: 0 });
        const drawnAnswer = await answer(page);
        for (const line of [
          KPI.label,
          KPI.figure,
          KPI.change,
          KPI.comparison,
          KPI.caption,
        ])
          expect(drawnAnswer.text).toContain(line);
        for (const line of [KPI.label, KPI.figure, KPI.caption])
          expect(await page.getByText(line, { exact: true }).isVisible()).toBe(
            true,
          );
        expect(drawnAnswer.caption).toBe(REGION_CHART_TITLE);

        // Lying down, largest first: one row per region, one bar per quarter in each.
        expect(drawnAnswer.yTicks).toEqual(REGIONS);
        expect(drawnAnswer.wrapped).toBe(false);
        // The bars start at nothing, and every figure on the axis is a different one.
        expect(drawnAnswer.xTicks[0]).toBe("$0");
        expect(new Set(drawnAnswer.xTicks).size).toBe(
          drawnAnswer.xTicks.length,
        );
        // Recharts lists a horizontal chart's series last first; the order is the renderer's.
        expect(drawnAnswer.legend.toSorted()).toEqual(
          [BOOKINGS.quarter, BOOKINGS.previous].toSorted(),
        );
        expect(drawnAnswer.series.map((bars) => bars.length)).toEqual([4, 4]);
        // Each bar as long as its figure: North America's is the longest of this quarter's.
        const [q3, q2] = drawnAnswer.series;
        if (!q3 || !q2) throw new Error("a quarter drew no bars");
        const lengths = q3.map((bar) => bar.width);
        expect(lengths).toEqual([...lengths].sort((a, b) => b - a));
        expect(q2[1]?.width).toBeLessThan(q3[1]?.width ?? 0);
        // Each quarter in its own colour, the scheme's chart colours, first series first.
        expect([q3[0]?.fill, q2[0]?.fill]).toEqual(await chartColours(page));
        // Nothing is cut off or scrolls sideways in the column.
        expect(drawnAnswer.overflows).toBe(false);

        // The sentences follow the answer.
        expect(
          await page.getByText(BOOKINGS.answer, { exact: true }).isVisible(),
        ).toBe(true);
      } finally {
        await page.close();
      }
    }
  }, 90_000);

  test("a follow-up redraws the same answer by month, in place, not a second one under it", async () => {
    const page = await open("?only=live");
    try {
      await page
        .getByText(REGIONS[0] ?? "")
        .first()
        .waitFor();
      await page.evaluate(() => window.followUp?.());
      await page.getByText(MONTH_CHART_TITLE).waitFor({ timeout: 8000 });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(resolve)),
      );

      expect(await problems(page)).toEqual({ errors: [], unreadable: 0 });
      // One answer, still where it was drawn: before the follow-up question.
      expect(await page.locator(SURFACE).count()).toBe(1);
      expect(
        await page.evaluate(
          ([selector, followUp]) => {
            const surface = document.querySelector(selector);
            const question = [...document.querySelectorAll("*")].find(
              (element) =>
                element.childElementCount === 0 &&
                element.textContent === followUp,
            );
            return Boolean(
              surface &&
                question &&
                surface.compareDocumentPosition(question) &
                  Node.DOCUMENT_POSITION_FOLLOWING,
            );
          },
          [SURFACE, BOOKINGS.followUp] as const,
        ),
      ).toBe(true);

      const redrawn = await answer(page);
      expect(redrawn.caption).toBe(MONTH_CHART_TITLE);
      // Standing up, one bar a month, and the regions are gone.
      expect(redrawn.xTicks).toEqual(MONTHS);
      expect(redrawn.series.map((bars) => bars.length)).toEqual([3]);
      // From nothing, with every figure on the axis a different one: months that differ by a
      // quarter of their size must not look fivefold apart.
      expect(redrawn.yTicks[0]).toBe("$0");
      expect(new Set(redrawn.yTicks).size).toBe(redrawn.yTicks.length);
      for (const region of REGIONS) expect(redrawn.text).not.toContain(region);
      expect(redrawn.text).not.toContain(REGION_CHART_TITLE);
      // The headline stays.
      expect(redrawn.text).toContain(KPI.figure);
      expect(redrawn.overflows).toBe(false);
      // A reply that arrives live is revealed as it would stream in.
      await page
        .getByText(BOOKINGS.followUpAnswer, { exact: true })
        .waitFor({ timeout: 8000 });
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a conversation opened again draws the same from what its thread stores", async () => {
    // The follow-up live, as the run's events left it.
    const live = await open("?only=live");
    let shown: Awaited<ReturnType<typeof answer>>;
    try {
      await live.evaluate(() => window.followUp?.());
      await live.getByText(MONTH_CHART_TITLE).waitFor({ timeout: 8000 });
      await live.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(resolve)),
      );
      shown = await answer(live);
    } finally {
      await live.close();
    }

    for (const only of ["answer", "follow-up"]) {
      // Drawn from the stored turns, and from the same turns written out and read back.
      const fresh = await open(`?only=${only}`);
      const reopened = await open(`?only=${only}&replay`);
      try {
        expect(await problems(reopened)).toEqual({ errors: [], unreadable: 0 });
        const stored = await answer(fresh);
        const replayed = await answer(reopened);
        expect(replayed).toEqual(stored);
        if (only === "follow-up") expect(replayed).toEqual(shown);
        else expect(replayed.yTicks).toEqual(REGIONS);
        expect(await reopened.locator(SURFACE).count()).toBe(1);
      } finally {
        await fresh.close();
        await reopened.close();
      }
    }
  }, 90_000);

  test.skipIf(!shots)(
    "screenshots at a chat column's width and a phone's",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      for (const theme of ["light", "dark"] as const) {
        for (const width of [CHAT, PHONE]) {
          for (const only of ["answer", "follow-up", "gallery"]) {
            const page = await open(`?only=${only}`, { width, theme });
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
                      "#root p, #root figure, [data-generative-ui-chat-surface], [data-bar]",
                    ),
                  ].map((element) => element.getBoundingClientRect().bottom),
                ),
              );
              await page.screenshot({
                path: join(shots, `${only}-${theme}-${width}.png`),
                clip: { x: 0, y: 0, width, height: Math.ceil(bottom) + 48 },
              });
            } finally {
              await page.close();
            }
          }
        }
      }
    },
    240_000,
  );
});
