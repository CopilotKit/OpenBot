import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
// A WebKit renderer crash under CI's load runs the test again (renderer-crash.ts).
import { test } from "./renderer-crash";

/**
 * A Bot's work panels beside its main chat, in a real browser, on the real frame, against a stand-in
 * server (work-panels.fixture.tsx).
 *
 * - Layout, held to the design's measurements (geometry.js, scene `panes`, desktop-light at 1440 by
 *   900): the lane 323px wide against the window's right edge, 12px in and 23px from the edge, the
 *   summaries 27px apart; each summary 10px by 12px inside, its corner the design's 3px.
 * - Hidden at first, with the head's Tasks, Routines and Goals; shown, those step aside.
 * - A conversation under 790px wide, and a phone, draw no toggle and no panels.
 * - A press on a task that waits on the person opens the Bot's Tasks with that row brought forward
 *   and its answer open, in the panels' place.
 * - A routine whose run waits on the person says so on Routines, with its skipped times and Review
 *   run, which opens the question's conversation, on a laptop and a phone.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/work-panels-browser.test.ts
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each view, light and dark, desktop, narrow and phone.
 */
const engines = selectedEngines(process.env.OPENBOT_APP_ENGINES);
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const CHAT = "/channel/main_growth";

/** geometry.js, scene `panes`, desktop-light: `#floatPlans` x 1117, w 323, padding 4px 23.04px 26px 12px, gap 27px. */
const PANES = { w: 323, right: 1440, padLeft: 12, padRight: 23.04, gap: 27 };
/** prototype.html's `.floatTile`: padding 10px 12px 11px, the design's 3px corner. */
const TILE = { padTop: 10, padLeft: 12, padBottom: 11, radius: 3 };

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "work-panels.fixture.tsx")],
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

let script: string;
const browsers: Browser[] = [];
const launched = new Map<string, Promise<Browser>>();

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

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

/** The Bot's main chat, with the panels shown or hidden as this browser last left them. */
async function open(
  engine: Engine,
  theme: Theme,
  viewport: { width: number; height: number },
  shown: boolean,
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
  // A stated moment: the fixture dates its tasks and routines from Date.now(), and the cards print
  // relative times, so every run draws the same words (browser-clock-pinned.test.ts).
  await page.clock.setFixedTime(new Date("2027-01-01T12:00:00"));
  page.on("pageerror", (error) => console.error(error));
  if (shown)
    await page.addInitScript(() =>
      localStorage.setItem("openbot-work-panels", "shown"),
    );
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
  await page.goto(`${ORIGIN}${CHAT}`, { waitUntil: "domcontentloaded" });
  await page.locator('[data-slot="conversation-header"]').waitFor();
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const NARROW = { width: 1024, height: 768 };
const PHONE = { width: 390, height: 844 };

async function box(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const css = getComputedStyle(element);
      return {
        x: rect.x,
        w: rect.width,
        right: rect.right,
        padTop: Number.parseFloat(css.paddingTop),
        padLeft: Number.parseFloat(css.paddingLeft),
        padRight: Number.parseFloat(css.paddingRight),
        padBottom: Number.parseFloat(css.paddingBottom),
        gap: Number.parseFloat(css.rowGap),
        radius: Number.parseFloat(css.borderTopLeftRadius),
      };
    });
}

const near = (actual: number, expected: number) =>
  expect(Math.abs(actual - expected)).toBeLessThan(1);

async function save(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The rows a summary draws, once the server's answer is in. */
async function drawn(page: Page) {
  const panels = page.getByRole("complementary", { name: "Bot work panels" });
  await panels.locator("#work-goal-goal_signups").waitFor();
  await panels.locator('[data-entry="task:task_report"]').waitFor();
  await panels.locator("#work-routine-rt_funnel").waitFor();
  return panels;
}

describe.skipIf(!asked)("a Bot's work panels", () => {
  for (const engine of engines)
    test(`hidden at first, shown on the toggle beside the chat at the design's measures, in ${engine}`, async () => {
      for (const theme of ["light", "dark"] as const) {
        const page = await open(engine, theme, DESKTOP, false);
        try {
          const toggle = page.getByRole("button", { name: "Show work panels" });
          await toggle.waitFor();
          await expectSettled(() => toggle.getAttribute("aria-expanded")).toBe(
            "false",
          );
          await style(page);
          // Hidden: the head's Tasks, Routines and Goals are the way in.
          await expectSettled(() =>
            page.locator('.plan-heading-button[data-tab="tasks"]').isVisible(),
          ).toBe(true);
          await expectSettled(() =>
            page
              .getByRole("complementary", { name: "Bot work panels" })
              .count(),
          ).toBe(0);
          await save(page, `${engine}-desktop-${theme}-hidden`);

          await toggle.click();
          await drawn(page);
          await style(page);
          const lane = await box(page, ".work-panels");
          near(lane.w, PANES.w);
          near(lane.right, PANES.right);
          near(lane.padLeft, PANES.padLeft);
          near(lane.padRight, PANES.padRight);
          near(lane.gap, PANES.gap);
          const tile = await box(page, ".work-tile");
          near(tile.padTop, TILE.padTop);
          near(tile.padLeft, TILE.padLeft);
          near(tile.padBottom, TILE.padBottom);
          near(tile.radius, TILE.radius);
          // A goal's numbers share its title's line, as the design's do, however long the title.
          const apart = await page
            .locator("#work-goal-goal_signups")
            .evaluate((goal) => {
              const title = goal.querySelector("b")?.getBoundingClientRect();
              const tally = goal
                .querySelector("small")
                ?.getBoundingClientRect();
              return title && tally ? Math.abs(title.top - tally.top) : -1;
            });
          expect(apart).toBeGreaterThanOrEqual(0);
          expect(apart).toBeLessThan(4);
          // Shown: the head's three step aside, and the toggle says it hides them.
          await expectSettled(() =>
            page.locator('.plan-heading-button[data-tab="tasks"]').isVisible(),
          ).toBe(false);
          await expectSettled(() =>
            page
              .getByRole("button", { name: "Hide work panels" })
              .getAttribute("aria-expanded"),
          ).toBe("true");
          await save(page, `${engine}-desktop-${theme}-shown`);
        } finally {
          await page.close();
        }
      }
    });

  for (const engine of engines)
    test(`a task waiting on the person opens the Bot's Tasks with its answer open, in the panels' place, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP, true);
      try {
        const panels = await drawn(page);
        await panels
          .locator('[data-entry="question:q_budget"] .work-row')
          .click();
        const plan = page.getByRole("complementary", {
          name: "Growth Analyst",
        });
        await plan
          .getByRole("tab", { name: "Tasks", selected: true })
          .waitFor();
        // Its reply opens under the row, with focus in it.
        const row = plan.locator('[data-entry="question:q_budget"]');
        await row.locator("textarea").waitFor();
        await page.waitForFunction(() =>
          document.activeElement?.closest('[data-entry="question:q_budget"]'),
        );
        // The panel stands in for the summaries while it is open.
        await expectSettled(() =>
          page.getByRole("complementary", { name: "Bot work panels" }).count(),
        ).toBe(0);
        await style(page);
        await save(page, `${engine}-desktop-light-task-opened`);
      } finally {
        await page.close();
      }
    });

  /*
   * A ROUTINE THAT WAITS ON THE PERSON IS NEVER SILENT. Its run waits on their approval, so its times
   * are skipped until they answer, and its newest run is a skipped one. Before 1 Jan 2027 its row read
   * its schedule, and nothing about the question that was waiting. Now the row says it waits and how
   * many times were skipped, with Review run beside it, and its view has Review run in place of Run
   * now, which opens the conversation the question is in.
   */
  for (const engine of engines)
    test(`a routine whose run waits on the person says so on Routines, and Review run opens its question, on a laptop and a phone, in ${engine}`, async () => {
      for (const [name, viewport] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const) {
        const page = await open(engine, "light", viewport, false);
        try {
          await page.locator(".plan-heading").waitFor();
          await style(page);
          // Routines: from the head on a laptop, from the conversation's menu on a phone.
          if (name === "desktop")
            await page
              .locator('.plan-heading-button[data-tab="routines"]')
              .click();
          else {
            await page
              .getByRole("button", { name: "Conversation options" })
              .click();
            await page.getByRole("menuitem", { name: "Routines" }).click();
          }
          await page.locator('[id^="plan-all-routines-"]').click();
          const all = page.locator('[data-plan-view="all-routines"]');
          const row = all.locator(".plan-record", {
            has: page.locator("#plan-routine-rt_expenses"),
          });
          await row.waitFor();
          await expectSettled(() => row.getAttribute("data-plan-waiting")).toBe(
            "",
          );
          // The skip count is what is under test in its words.
          await expectSettled(() =>
            row.locator("#plan-routine-rt_expenses em").textContent(),
          ).toContain("2 runs skipped");
          const review = row.getByRole("link", {
            name: "Review run: Send the expense report",
          });
          await expectSettled(() => review.getAttribute("href")).toBe(
            "/channel/conv_expenses_asking",
          );
          // A routine nothing waits on has no Review run.
          await expectSettled(() =>
            all
              .locator(".plan-record", {
                has: page.locator("#plan-routine-rt_pipeline"),
              })
              .getByRole("link")
              .count(),
          ).toBe(0);
          await style(page);
          await save(page, `${engine}-${name}-light-routine-waiting`);

          // Its view: Review run in place of Run now, and it opens the question's conversation.
          await page.locator("#plan-routine-rt_expenses").click();
          const view = page.locator('[data-plan-view="routine-detail"]');
          await view.waitFor();
          await expectSettled(() =>
            view.getByRole("button", { name: "Run now" }).count(),
          ).toBe(0);
          await style(page);
          await save(page, `${engine}-${name}-light-routine-waiting-view`);
          await view
            .getByRole("link", { name: "Review run: Send the expense report" })
            .click();
          // The app moves in place, so the address is what says where the press went.
          await expectSettled(() => new URL(page.url()).pathname).toBe(
            "/channel/conv_expenses_asking",
          );
        } finally {
          await page.close();
        }
      }
    });

  for (const engine of engines)
    test(`a narrow conversation and a phone draw neither the toggle nor the panels, in ${engine}`, async () => {
      for (const [name, viewport] of [
        ["narrow", NARROW],
        ["phone", PHONE],
      ] as const)
        for (const theme of ["light", "dark"] as const) {
          const page = await open(engine, theme, viewport, true);
          try {
            await page.locator(".plan-heading").waitFor();
            await style(page);
            await expectSettled(() =>
              page.getByRole("button", { name: /work panels$/ }).isVisible(),
            ).toBe(false);
            await expectSettled(() =>
              page
                .getByRole("complementary", { name: "Bot work panels" })
                .isVisible(),
            ).toBe(false);
            await save(page, `${engine}-${name}-${theme}`);
          } finally {
            await page.close();
          }
        }
    });
});
