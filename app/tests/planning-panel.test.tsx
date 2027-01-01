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
 * A Bot's plan in the side panel, in a real browser, on the real frame, against a stand-in server
 * (planning-panel.fixture.tsx): its Tasks, Routines and Goals tabs, a routine's own view and Routines
 * for all Bots, opened the way the conversation's heading opens them.
 *
 * - Layout, held to the design's measurements (geometry.js, scene `taskList`, desktop-light): a task's
 *   row (`#work .pTask .wRow`) 13px in from the panel's edge, 60.3px tall with its title over its
 *   line, 13.5px type, 10px padding and gap; the task (`#work .pTask`) 2px above it with 9px under.
 * - What a press asks the server: Mark done resolves the task, a reply answers the question.
 * - Tabs are one panel: switching adds no Back. A routine's view adds Back, which returns focus to
 *   the row it was opened from.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/planning-panel.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each view, light and dark, desktop and phone.
 */
const engines = selectedEngines(process.env.OPENBOT_APP_ENGINES);
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
/** The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why). */
const DRAWN_AT = "2026-12-10T12:00:00Z";

/** geometry.js, scene `taskList`, desktop-light. */
const TASK_LIST = {
  // #work 1071.4,68 345.6x640.8; #work .wRow 1084.4,212: 13px in from the panel's edge.
  rowFromPanel: 1084.4 - 1071.4,
  row: { h: 60.3, size: 13.5, weight: 400, pad: 10, gap: 10, radius: 3 },
  // #work .pTask 1084.4,210 pad 2px 0 9px.
  task: { padTop: 2, padBottom: 9, aboveRow: 212 - 210 },
};

/**
 * Routines for all Bots' sentence box, scene `routines` (geometry.js measures only the frame, so
 * prototype.html's CSS): `.pRoutineBox` 1px edge and 5px padding round a 34px row (`.pPage
 * .pRoutineBox textarea` min-height 34px, Send `.pPage .iconBtn` min-height 34px), 46px; on a phone
 * (`#chatApp`) the words are 16px with 10px above and below, a 44px row, 56px, and Send 44px.
 * `margin: 4px 10px 20px` puts it 10px in from the rows under it. Its example (`.pExample`) is one
 * line, `white-space: nowrap; text-overflow: ellipsis`.
 */
const ROUTINE_BOX = {
  desktop: { h: 46, send: 34 },
  phone: { h: 56, send: 44 },
  inset: 10,
};

/** geometry.js, scene `goals`, desktop-light: a goal's row with its progress strip, 75.3px tall. */
const GOALS_ROW_H = 75.3;

/**
 * prototype.html's Inbox bar (geometry.js measures no Back): `.inboxBar` padding 0 … 0 16px on a
 * desktop; on a phone (max-width 820px) the bar sits at left max(4px, …) with 44px buttons, and
 * scene `inbox` phone-light puts #workTitle at x 53 (4 + 49).
 */
const INBOX_BACK = {
  desktopInset: 16,
  phoneLeft: 4,
  phoneTarget: 44,
  phoneTitleX: 53,
};

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "planning-panel.fixture.tsx")],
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
async function open(
  engine: Engine,
  theme: Theme,
  viewport: { width: number; height: number },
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
  // The fixture's times are made off the page's clock, so the page's Date says one stated moment
  // (a weekday's midday), never the real one; its timers run as usual.
  await page.clock.setFixedTime(DRAWN_AT);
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
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  await page.locator("#open-tasks").waitFor();
  return page;
}

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function measure(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      const css = getComputedStyle(element);
      return {
        x: box.x,
        y: box.y,
        w: box.width,
        h: box.height,
        size: Number.parseFloat(css.fontSize),
        weight: Number(css.fontWeight),
        padTop: Number.parseFloat(css.paddingTop),
        padBottom: Number.parseFloat(css.paddingBottom),
        padLeft: Number.parseFloat(css.paddingLeft),
        gap: Number.parseFloat(css.columnGap),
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

/** Wait until the stand-in server was sent a write that matches, within the test's own limit. */
async function sentOne(page: Page, write: RegExp) {
  await page.waitForFunction(
    (source) =>
      (window as unknown as { sent: string[] }).sent.some((one) =>
        new RegExp(source).test(one),
      ),
    write.source,
  );
  const sent = await page.evaluate(
    () => (window as unknown as { sent: string[] }).sent,
  );
  expect(sent).toContainEqual(expect.stringMatching(write));
}

/** How many writes the stand-in server was sent that match. */
async function sentCount(page: Page, write: RegExp): Promise<number> {
  const sent = await page.evaluate(
    () => (window as unknown as { sent: string[] }).sent,
  );
  return sent.filter((one) => write.test(one)).length;
}

const MAIN_OPENED = /^POST \/bots\/growth\/main-conversation/;
const TASK_SENT =
  /^POST \/conversations\/main_growth\/messages .*Compare the last two campaigns/;

describe.skipIf(!asked)("a Bot's plan in the side panel", () => {
  for (const engine of engines)
    test(`Give a task: Start task opens the Bot's chat and sends the words there once, and a refusal keeps them, in ${engine}`, async () => {
      for (const refused of [false, true]) {
        const page = await open(engine, "light", DESKTOP);
        try {
          if (refused)
            await page.evaluate(() => {
              window.refuseSend = true;
            });
          await page.locator("#open-tasks").click();
          const panel = page.getByRole("complementary", {
            name: "Growth Analyst",
          });
          await panel.locator("#plan-entry-task\\:task_report").waitFor();
          await panel
            .getByRole("button", { name: "Give a task to Growth Analyst" })
            .click();
          const give = page.getByRole("dialog", { name: "Give a task" });
          await give.waitFor();
          await style(page);
          await give
            .getByRole("textbox", { name: "Ask Growth Analyst" })
            .fill("Compare the last two campaigns and draft a follow-up.");
          await give.getByRole("button", { name: "Start task" }).click();
          // The Bot's main chat opens, and its own box sends the words as the person's message.
          await page.waitForURL(/\/channel\/main_growth$/);
          await sentOne(page, MAIN_OPENED);
          await sentOne(page, TASK_SENT);
          await still(page);
          // Once: no second open, no second message.
          // at once: both writes were seen above, and the page has gone still since
          expect(await sentCount(page, MAIN_OPENED)).toBe(1);
          // at once: as above
          expect(await sentCount(page, TASK_SENT)).toBe(1);
          if (refused)
            // The server refused it: the words are back in the box, to send again.
            await expectSettled(() =>
              page.locator("[contenteditable]").first().textContent(),
            ).toContain("Compare the last two campaigns");
          else
            await expectSettled(() =>
              page.locator("[contenteditable]").first().textContent(),
            ).toBe("");
        } finally {
          await page.close();
        }
      }
    });

  for (const engine of engines)
    test(`Tasks: grouped rows at the design's measurements, Mark done and a reply sent, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP);
      try {
        await page.locator("#open-tasks").click();
        const panel = page.getByRole("complementary", {
          name: "Growth Analyst",
        });
        await panel.waitFor();
        const tasksTab = panel.getByRole("tab", { name: "Tasks" });
        await expectSettled(() => tasksTab.getAttribute("aria-selected")).toBe(
          "true",
        );
        await panel.locator("#plan-entry-task\\:task_report").waitFor();
        await style(page);

        // Only what this Bot holds, in its groups: Sales's task is not here.
        await expectSettled(() => panel.locator("[data-entry]").count()).toBe(
          4,
        );
        await expectSettled(() =>
          panel.locator("[data-entry='task:task_sales']").count(),
        ).toBe(0);
        await expectSettled(() =>
          panel.getByRole("region", { name: "For review" }).count(),
        ).toBe(1);
        await expectSettled(() =>
          panel.getByRole("region", { name: "In progress" }).count(),
        ).toBe(1);
        // Done is folded.
        expect(
          await panel
            .locator(".plan-past")
            .evaluate((d) => (d as HTMLDetailsElement).open),
        ).toBe(false);

        const box = await measure(page, "#side-panel");
        const row = await measure(page, "#plan-entry-task\\:task_report");
        const task = await measure(page, "[data-entry='task:task_report']");
        near(row.x - box.x, TASK_LIST.rowFromPanel);
        // #work .wRow fills the panel's body (319.6 of 345.6, 13px in from each side); the panel's
        // own width and its body's padding are the frame's, so the row is held to the body it fills.
        const body = await page
          .locator("#side-panel-body")
          .evaluate((element) => {
            const css = getComputedStyle(element);
            return (
              element.clientWidth -
              Number.parseFloat(css.paddingLeft) -
              Number.parseFloat(css.paddingRight)
            );
          });
        near(row.w, body);
        near(row.h, TASK_LIST.row.h);
        near(row.size, TASK_LIST.row.size);
        expect(row.weight).toBe(TASK_LIST.row.weight);
        near(row.padTop, TASK_LIST.row.pad);
        near(row.padLeft, TASK_LIST.row.pad);
        near(row.gap, TASK_LIST.row.gap);
        near(row.radius, TASK_LIST.row.radius);
        near(task.padTop, TASK_LIST.task.padTop);
        near(task.padBottom, TASK_LIST.task.padBottom);
        near(row.y - task.y, TASK_LIST.task.aboveRow);
        await save(page, `tasks-desktop-light-${engine}`);

        // Mark done resolves the task the row stands for.
        await panel
          .getByRole("button", { name: "Mark done: Weekly signup report" })
          .click();
        await sentOne(page, /^POST \/tasks\/task_report\/resolve/);

        // Answer, from the keyboard, opens a box with focus in it; Enter sends the reply.
        await panel
          .getByRole("button", {
            name: "Answer: Which budget should the campaign use?",
          })
          .focus();
        await page.keyboard.press("Enter");
        // Open, it is the same button, named Close.
        const close = panel.getByRole("button", {
          name: "Close: Which budget should the campaign use?",
        });
        await expectSettled(() => close.getAttribute("aria-expanded")).toBe(
          "true",
        );
        const box2 = panel.getByRole("textbox", {
          name: "Reply to Which budget should the campaign use?",
        });
        await box2.waitFor();
        await expectSettled(() =>
          box2.evaluate((element) => element === document.activeElement),
        ).toBe(true);
        await page.keyboard.type("Use the Q1 budget.");
        await page.keyboard.press("Enter");
        await sentOne(
          page,
          /^POST \/people\/me\/questions\/q_budget.*Use the Q1 budget\./,
        );
      } finally {
        await page.close();
      }
    });

  for (const engine of engines)
    test(`Routines and Goals: one panel, and a routine's view whose Back returns to its row, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP);
      try {
        await page.locator("#open-tasks").click();
        const panel = page.getByRole("complementary", {
          name: "Growth Analyst",
        });
        await panel.waitFor();
        await panel.getByRole("tab", { name: "Routines" }).click();
        // Switching tabs is the same panel: nowhere to go back to.
        const row = panel.locator("#plan-routine-rt_funnel");
        await row.waitFor();
        // at once: the tab has drawn its rows, and the panel it switched in shows no Back
        expect(await page.getByRole("button", { name: "Back" }).count()).toBe(
          0,
        );
        await style(page);
        // A routine that runs a goal is the goal's schedule, not a row of its own; the goal is a row.
        await expectSettled(() =>
          panel.locator("#plan-goal-goal_signups").count(),
        ).toBe(1);
        // at once: the goal's row is drawn, and the list draws its rows together
        expect(await panel.locator("#plan-routine-rt_signups").count()).toBe(0);
        // Another Bot's routine is not on this Bot's tab.
        // at once: drawn with the rows above
        expect(await panel.locator("#plan-routine-rt_pipeline").count()).toBe(
          0,
        );
        await save(page, `routines-tab-desktop-light-${engine}`);

        // The head's About follows the tab, and points at the docs' passage and New routine.
        await panel.getByRole("button", { name: "About routines" }).click();
        const about = page.getByRole("dialog", { name: "Routines" });
        await about.waitFor();
        await style(page);
        await expectSettled(() =>
          about
            .getByRole("link", { name: /tasks, routines and goals/ })
            .getAttribute("href"),
        ).toMatch(/docs\/using-openbot\.md#a-bots-tasks-routines-and-goals$/);
        // Its New routine takes About's place with the New routine form, over the panel.
        await about.getByRole("button", { name: "New routine" }).click();
        await about.waitFor({ state: "hidden" });
        const form = page.getByRole("dialog", { name: "New routine" });
        await form.waitFor();
        // Escape closes the dialog alone: the panel it was opened from stays open.
        await page.keyboard.press("Escape");
        await form.waitFor({ state: "hidden" });
        await expectSettled(() => panel.isVisible()).toBe(true);
        // at once: the panel stayed where it was, under the dialog
        expect(new URL(page.url()).pathname).toBe("/");

        await row.click();
        const view = page.getByRole("complementary", { name: "Routine" });
        await view.waitFor();
        await view
          .getByRole("heading", { name: "Weekly funnel report" })
          .waitFor();
        await style(page);
        await expectSettled(() =>
          view
            .getByRole("switch", { name: "Routine on" })
            .getAttribute("aria-checked"),
        ).toBe("true");
        await save(page, `routine-desktop-light-${engine}`);
        await view.getByRole("button", { name: "Back" }).click();
        await panel.locator("#plan-routine-rt_funnel").waitFor();
        await expectSettled(() =>
          page.evaluate(() => document.activeElement?.id),
        ).toBe("plan-routine-rt_funnel");

        // The heading's Goals opens the same panel on its Goals tab.
        await page.locator("#open-goals").click();
        const goals = panel.getByRole("tab", { name: "Goals" });
        await expectSettled(() => goals.getAttribute("aria-selected")).toBe(
          "true",
        );
        await panel.locator("#plan-goal-goal_signups").waitFor();
        await style(page);
        // A goal with numbers draws the design's progress strip under them, filled as far as it is:
        // 4,400 of 5,000 is 88%, and the row is the design's 75.3px (scene `goals`).
        await expectSettled(() =>
          panel
            .locator("#plan-goal-goal_signups .plan-meter")
            .getAttribute("data-filled"),
        ).toBe("88");
        const goalRow = await measure(page, "#plan-goal-goal_signups");
        near(goalRow.h, GOALS_ROW_H);
        // A goal an older server sends without numbers keeps the Bot's words and draws no bar.
        const wordsOnly = panel.locator("#plan-goal-goal_posts");
        await wordsOnly.waitFor();
        await expectSettled(() => wordsOnly.textContent()).toContain(
          "Two of four posts drafted",
        );
        // at once: the row is drawn whole, its bar or none with it
        expect(await wordsOnly.locator(".plan-meter").count()).toBe(0);
        await save(page, `goals-desktop-light-${engine}`);

        // The heading's own buttons open the panel in place, on their tab, and say which is open.
        const heading = page.locator("[data-slot=plan-heading]");
        await expectSettled(() =>
          heading
            .getByRole("button", { name: "Goals" })
            .getAttribute("aria-expanded"),
        ).toBe("true");
        await heading.getByRole("button", { name: "Tasks" }).click();
        await expectSettled(() =>
          panel
            .getByRole("tab", { name: "Tasks" })
            .getAttribute("aria-selected"),
        ).toBe("true");
        await expectSettled(() =>
          heading
            .getByRole("button", { name: "Tasks" })
            .getAttribute("aria-expanded"),
        ).toBe("true");
        // at once: the Tasks button above says so, and the three are drawn together
        expect(
          await heading
            .getByRole("button", { name: "Goals" })
            .getAttribute("aria-expanded"),
        ).toBe("false");
        // The page stayed where it was: the panel opened beside it.
        // at once: read after the tab above settled
        expect(new URL(page.url()).pathname).toBe("/");
        // Inbox, under the list, goes to the new design's Inbox, carrying where it came from.
        await expectSettled(async () => {
          const href = await panel
            .getByRole("link", { name: "Inbox" })
            .getAttribute("href");
          const url = new URL(href ?? "", ORIGIN);
          return [
            url.pathname,
            url.searchParams.get("fromChat"),
            url.searchParams.get("fromBot"),
          ];
        }).toEqual(["/inbox", "conv_home", "growth"]);
      } finally {
        await page.close();
      }
    });

  for (const engine of engines)
    test(`New routine opens over the panel with every field, and Create makes it and shows the Bot's Routines, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP);
      try {
        await page.locator("#open-routines").click();
        const panel = page.getByRole("complementary", {
          name: "Growth Analyst",
        });
        await panel.locator("#plan-routine-rt_funnel").waitFor();
        await panel.getByRole("button", { name: "New routine" }).click();
        const form = page.getByRole("dialog", { name: "New routine" });
        await form.waitFor();
        await style(page);
        // Every field the New routine page has: the Bot (this one), what to do, when it starts, and
        // behind Advanced settings when it's done, where it posts and its name.
        await expectSettled(() =>
          form.getByRole("combobox", { name: "Bot" }).textContent(),
        ).toContain("Growth Analyst");
        await form.getByRole("combobox", { name: "Starts" }).waitFor();
        await form
          .getByRole("textbox", { name: "What to do" })
          .fill("Check the pricing page's signups every morning.");
        await form.getByRole("button", { name: "Advanced settings" }).click();
        await form.getByRole("textbox", { name: /^Done when/ }).waitFor();
        await form.getByRole("combobox", { name: "Posts in" }).waitFor();
        await form
          .getByRole("textbox", { name: "Name" })
          .fill("Pricing page watch");
        // The panel stays where it was, behind the dialog.
        // at once: the dialog is open over the page the panel is on
        expect(new URL(page.url()).pathname).toBe("/");

        await form.getByRole("button", { name: "Create" }).click();
        await sentOne(
          page,
          /^POST \/routines .*"instruction":"Check the pricing page's signups every morning\."/,
        );
        await form.waitFor({ state: "hidden" });
        // The panel shows the Bot's Routines, with the new one on it.
        await expectSettled(() =>
          panel
            .getByRole("tab", { name: "Routines" })
            .getAttribute("aria-selected"),
        ).toBe("true");
        await panel.locator("#plan-routine-rt_made").waitFor();
        await expectSettled(() =>
          panel.locator("#plan-routine-rt_made").textContent(),
        ).toContain("Pricing page watch");
        // at once: the Create above was answered once
        expect(await sentCount(page, /^POST \/routines /)).toBe(1);
      } finally {
        await page.close();
      }
    });

  for (const engine of engines)
    test(`New routine's Cancel and Escape keep nothing and give focus back to New routine, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP);
      try {
        await page.locator("#open-routines").click();
        const panel = page.getByRole("complementary", {
          name: "Growth Analyst",
        });
        const opener = panel.getByRole("button", { name: "New routine" });
        for (const way of ["Cancel", "Escape"]) {
          await opener.click();
          const form = page.getByRole("dialog", { name: "New routine" });
          await form.waitFor();
          if (way === "Cancel") await style(page);
          await form
            .getByRole("textbox", { name: "What to do" })
            .fill("Something to throw away.");
          // Focus stays inside while it is open.
          await page.keyboard.press("Shift+Tab");
          await expectSettled(() =>
            form.evaluate((dialog) => dialog.contains(document.activeElement)),
          ).toBe(true);
          if (way === "Cancel")
            await form.getByRole("button", { name: "Cancel" }).click();
          else await page.keyboard.press("Escape");
          await form.waitFor({ state: "hidden" });
          await expectSettled(() =>
            opener.evaluate((button) => button === document.activeElement),
          ).toBe(true);
        }
        // at once: both closes were seen above, and nothing is written on a close
        expect(await sentCount(page, /^POST /)).toBe(0);
      } finally {
        await page.close();
      }
    });

  for (const engine of engines)
    test(`Edit routine opens over the routine's view, and Save sends only what changed, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP);
      try {
        await page.locator("#open-routines").click();
        const panel = page.getByRole("complementary", {
          name: "Growth Analyst",
        });
        await panel.locator("#plan-routine-rt_organic").click();
        const view = page.getByRole("complementary", { name: "Routine" });
        await view
          .getByRole("heading", { name: "Organic traffic check" })
          .waitFor();
        const edit = view.getByRole("button", { name: "Edit" });
        await edit.click();
        const form = page.getByRole("dialog", { name: "Edit routine" });
        await form.waitFor();
        await style(page);
        // Every field the Edit routine page has, filled with what it is now.
        await expectSettled(() =>
          form.getByRole("textbox", { name: "Name" }).inputValue(),
        ).toBe("Organic traffic check");
        await expectSettled(() =>
          form.getByRole("textbox", { name: "What to do" }).inputValue(),
        ).toContain("Check organic traffic");
        await form.getByRole("combobox", { name: "Time zone" }).waitFor();
        await form
          .getByRole("textbox", { name: "Name" })
          .fill("Organic search check");
        await form.getByRole("button", { name: "Save" }).click();
        await sentOne(
          page,
          /^PATCH \/routines\/rt_organic \{"title":"Organic search check"\}$/,
        );
        await form.waitFor({ state: "hidden" });
        // The view stays, and says the new name; focus is back on Edit.
        await view
          .getByRole("heading", { name: "Organic search check" })
          .waitFor();
        await expectSettled(() =>
          edit.evaluate((button) => button === document.activeElement),
        ).toBe(true);
      } finally {
        await page.close();
      }
    });

  for (const engine of engines)
    test(`Set a goal refuses an empty Done when in its own field, then makes the goal, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP);
      try {
        await page.locator("#open-goals").click();
        const panel = page.getByRole("complementary", {
          name: "Growth Analyst",
        });
        await panel.locator("#plan-goal-goal_signups").waitFor();
        await panel.getByRole("button", { name: "Set a goal" }).click();
        const form = page.getByRole("dialog", { name: "New routine" });
        await form.waitFor();
        await style(page);
        await form
          .getByRole("textbox", { name: "What to do" })
          .fill("Convert 16% of trials.");
        const doneWhen = form.getByRole("textbox", { name: "Done when" });
        await form.getByRole("button", { name: "Create" }).click();
        // Refused in the field's own place: marked, said under it, and focus taken there.
        await expectSettled(() => doneWhen.getAttribute("aria-invalid")).toBe(
          "true",
        );
        await expectSettled(async () => {
          const said = await doneWhen.getAttribute("aria-describedby");
          return said ? page.locator(`#${said}`).isVisible() : false;
        }).toBe(true);
        await expectSettled(() =>
          doneWhen.evaluate((field) => field === document.activeElement),
        ).toBe(true);
        // at once: the refusal above was drawn after Create was pressed, and it sends nothing
        expect(await sentCount(page, /^POST /)).toBe(0);

        await doneWhen.fill("16% of this month's trials convert.");
        await expectSettled(() => doneWhen.getAttribute("aria-invalid")).toBe(
          "false",
        );
        await form.getByRole("button", { name: "Create" }).click();
        await sentOne(
          page,
          /^POST \/goals .*"successCriteria":"16% of this month's trials convert\."/,
        );
        await form.waitFor({ state: "hidden" });
        // A goal made from Goals is shown on Goals.
        await expectSettled(() =>
          panel
            .getByRole("tab", { name: "Goals" })
            .getAttribute("aria-selected"),
        ).toBe("true");
        await panel.locator("#plan-goal-goal_made").waitFor();
      } finally {
        await page.close();
      }
    });

  for (const engine of engines)
    test(`Edit goal opens over the goal's view with every field, and Save stays on the view, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP);
      try {
        await page.locator("#open-goals").click();
        const panel = page.getByRole("complementary", {
          name: "Growth Analyst",
        });
        await panel.locator("#plan-goal-goal_posts").click();
        const view = page.getByRole("complementary", { name: "Goal" });
        await view
          .getByRole("heading", { name: "Publish four launch posts" })
          .waitFor();
        await style(page);
        const edit = view.getByRole("button", { name: "Edit" });

        // Escape closes it and writes nothing; focus is back on Edit.
        await edit.click();
        const form = page.getByRole("dialog", { name: "Edit goal" });
        await form.waitFor();
        await page.keyboard.press("Escape");
        await form.waitFor({ state: "hidden" });
        // The goal's view stays under it: Escape is the dialog's, not the panel's.
        await view
          .getByRole("heading", { name: "Publish four launch posts" })
          .waitFor();
        await expectSettled(() =>
          edit.evaluate((button) => button === document.activeElement),
        ).toBe(true);

        await edit.click();
        await form.waitFor();
        await style(page);
        // The goal page's Details, filled with what it is now.
        await expectSettled(() =>
          form.getByRole("textbox", { name: "Name" }).inputValue(),
        ).toBe("Publish four launch posts");
        await expectSettled(() =>
          form.getByRole("textbox", { name: "What to do" }).inputValue(),
        ).toBe("Draft and publish four posts for the launch.");
        await expectSettled(() =>
          form.getByRole("textbox", { name: "Done when" }).inputValue(),
        ).toBe("Four posts published.");
        // Focus stays inside while it is open.
        await page.keyboard.press("Shift+Tab");
        await expectSettled(() =>
          form.evaluate((dialog) => dialog.contains(document.activeElement)),
        ).toBe(true);
        await form
          .getByRole("textbox", { name: "Name" })
          .fill("Publish five launch posts");
        await form.getByRole("button", { name: "Save" }).click();
        await sentOne(
          page,
          /^PATCH \/goals\/goal_posts \{"title":"Publish five launch posts"\}$/,
        );
        await form.waitFor({ state: "hidden" });
        // The goal's view stays, with its new name, and focus is back on Edit.
        await view
          .getByRole("heading", { name: "Publish five launch posts" })
          .waitFor();
        await expectSettled(() =>
          edit.evaluate((button) => button === document.activeElement),
        ).toBe(true);
        // at once: the Save above was answered once, and Escape wrote nothing
        expect(await sentCount(page, /^PATCH \/goals/)).toBe(1);
      } finally {
        await page.close();
      }
    });

  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const [name, viewport] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const)
        test(`Edit goal over the panel is the design's dialog at 1440 and a full-height sheet at 390: ${name}, ${theme}, in ${engine}`, async () => {
          const page = await open(engine, theme, viewport);
          try {
            await page.locator("#open-goals").click();
            const panel = page.locator("#side-panel");
            await panel.locator("#plan-goal-goal_signups").waitFor();
            await style(page);
            await panel.locator("#plan-goal-goal_signups").click();
            await panel.locator("[data-run-status]").first().waitFor();
            await style(page);
            await panel.getByRole("button", { name: "Edit" }).click();
            const form = page.getByRole("dialog", { name: "Edit goal" });
            await form.getByRole("textbox", { name: "Done when" }).waitFor();
            await style(page);
            const box = await measure(page, "[data-slot=dialog-content]");
            if (name === "desktop") {
              // #desk: 490px wide, centred over the page (scene newGoal; Edit goal is the same desk).
              near(box.w, 490);
              near(box.x, 475);
              near(box.y, (DESKTOP.height - box.h) / 2);
            } else {
              // #desk 0,20 390x824 (scene newGoal, phone-light).
              near(box.x, 0);
              near(box.w, 390);
              near(box.y, 20);
              near(box.h, 824);
            }
            const buttons = await measure(page, "[data-slot=dialog-footer]");
            expect(buttons.y + buttons.h).toBeLessThanOrEqual(
              box.y + box.h + 0.5,
            );
            await save(page, `edit-goal-${name}-${theme}-${engine}`);
          } finally {
            await page.close();
          }
        });

  for (const engine of engines)
    test(`A goal's view lists its schedule with its switch and its runs, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP);
      try {
        await page.locator("#open-goals").click();
        const panel = page.getByRole("complementary", {
          name: "Growth Analyst",
        });
        await panel.locator("#plan-goal-goal_signups").click();
        const view = page.getByRole("complementary", { name: "Goal" });
        await view
          .getByRole("heading", { name: "Reach 5,000 monthly signups" })
          .waitFor();
        await view.locator("[data-run-status]").first().waitFor();
        await style(page);
        // Starts: the routine that runs it, by when, with its switch.
        const schedule = view.getByRole("switch", {
          name: "Every Monday at 9:00 AM",
        });
        await expectSettled(() => schedule.getAttribute("aria-checked")).toBe(
          "true",
        );
        // Runs: newest first, each with how it went, and a link to the goal's conversation.
        const runs = view.locator("[data-run-status]");
        await expectSettled(() =>
          runs.evaluateAll((rows) =>
            rows.map((row) => row.getAttribute("data-run-status")),
          ),
        ).toEqual(["failed", "succeeded"]);
        await expectSettled(() => runs.first().getAttribute("href")).toBe(
          "/channel/conv_goal",
        );
        await expectSettled(() => runs.first().textContent()).toContain(
          "The analytics connector needs signing in again.",
        );
        // Its switch is the same write the goal's page makes.
        await schedule.click();
        await sentOne(page, /^POST \/routines\/rt_signups\/pause/);
        await expectSettled(() => schedule.getAttribute("aria-checked")).toBe(
          "false",
        );
        // A goal that hasn't run says so.
        await view.getByRole("button", { name: "Back" }).click();
        await panel.locator("#plan-goal-goal_posts").click();
        await view
          .getByRole("heading", { name: "Publish four launch posts" })
          .waitFor();
        await expectSettled(() =>
          view.locator("[data-run-status]").count(),
        ).toBe(0);
        await expectSettled(() => view.locator(".plan-empty").count()).toBe(1);
      } finally {
        await page.close();
      }
    });

  for (const engine of engines)
    test(`A goal's Starts says it runs when asked only when nothing starts it, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP);
      try {
        await page.locator("#open-goals").click();
        const panel = page.getByRole("complementary", {
          name: "Growth Analyst",
        });
        const view = page.getByRole("complementary", { name: "Goal" });
        // The wording is what's under test: the design's note for a goal with no start.
        const whenAsked = view.getByText(
          "Run this goal when you ask, or add a start.",
          { exact: true },
        );

        // Nothing starts it: no schedule, app event or trigger.
        await panel.locator("#plan-goal-goal_posts").click();
        await view
          .getByRole("heading", { name: "Publish four launch posts" })
          .waitFor();
        await whenAsked.waitFor();

        // A schedule starts it: no note.
        await view.getByRole("button", { name: "Back" }).click();
        await panel.locator("#plan-goal-goal_signups").click();
        await view
          .getByRole("switch", { name: "Every Monday at 9:00 AM" })
          .waitFor({ state: "attached" });
        await expectSettled(() => whenAsked.count()).toBe(0);

        // A trigger alone starts it: its row, and no note.
        await view.getByRole("button", { name: "Back" }).click();
        await panel.locator("#plan-goal-goal_desk").click();
        await view
          .getByRole("heading", { name: "Clear the deal desk queue" })
          .waitFor();
        await view
          .locator("[data-trigger-id=trg_webhook]")
          .waitFor({ state: "attached" });
        await expectSettled(() => whenAsked.count()).toBe(0);
      } finally {
        await page.close();
      }
    });

  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const [name, viewport] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const)
        test(`New routine over the panel is the design's dialog at 1440 and a full-height sheet at 390: ${name}, ${theme}, in ${engine}`, async () => {
          const page = await open(engine, theme, viewport);
          try {
            await page.locator("#open-goals").click();
            // Beside the page on a desktop, a dialog over it on a phone: the same panel.
            const panel = page.locator("#side-panel");
            await panel.locator("#plan-goal-goal_signups").waitFor();
            await style(page);
            // Set a goal opens New routine with Advanced settings open, as the design's does.
            await panel.getByRole("button", { name: "Set a goal" }).click();
            const form = page.getByRole("dialog", { name: "New routine" });
            await form.waitFor();
            await form.getByRole("textbox", { name: /^Done when/ }).waitFor();
            await style(page);
            const box = await measure(page, "[data-slot=dialog-content]");
            if (name === "desktop") {
              // #desk 475,55 490x790 (scene newGoal, desktop-light), centred over the page.
              near(box.w, 490);
              near(box.x, 475);
              expect(box.h).toBeLessThanOrEqual(790.5);
              near(box.y, (DESKTOP.height - box.h) / 2);
            } else {
              // #desk 0,20 390x824 (scene newGoal, phone-light): the screen's height but 20px.
              near(box.x, 0);
              near(box.w, 390);
              near(box.y, 20);
              near(box.h, 824);
            }
            // Create stays on screen: the fields scroll between the head and the buttons.
            const create = await measure(page, "[data-slot=dialog-footer]");
            expect(create.y + create.h).toBeLessThanOrEqual(
              box.y + box.h + 0.5,
            );
            await save(page, `new-routine-${name}-${theme}-${engine}`);

            // A goal's view, with its starts and runs, in the same window and theme.
            await page.keyboard.press("Escape");
            await form.waitFor({ state: "hidden" });
            await panel.locator("#plan-goal-goal_signups").click();
            await panel.locator("[data-run-status]").first().waitFor();
            await style(page);
            await save(page, `goal-view-${name}-${theme}-${engine}`);
          } finally {
            await page.close();
          }
        });

  for (const engine of engines)
    for (const way of ["back", "escape"] as const)
      test(`Inbox from a Bot's Tasks takes the page, and ${way} returns to the chat with Tasks open and its draft, in ${engine}`, async () => {
        const page = await open(engine, "light", DESKTOP);
        try {
          await page.goto(`${ORIGIN}/channel/conv_home`, {
            waitUntil: "domcontentloaded",
          });
          await page.locator("#chat-tasks").waitFor();
          // Something half written in the chat.
          const box = page.locator("[contenteditable]").first();
          await box.click();
          await page.keyboard.type("Half a thought about pricing");
          await page.locator("#chat-tasks").click();
          const panel = page.getByRole("complementary", {
            name: "Growth Analyst",
          });
          await panel.locator("#plan-entry-task\\:task_report").waitFor();
          await panel.getByRole("link", { name: "Inbox" }).click();

          // Inbox takes the page; the panel is gone, and the address says where it came from.
          await page.waitForURL(/\/inbox\?/);
          await page
            .getByRole("heading", { level: 1, name: "Inbox" })
            .waitFor();
          await expectSettled(() => panel.count()).toBe(0);
          const back = page.getByRole("link", {
            name: "Back to Growth Analyst tasks",
          });
          await back.waitFor();
          // A tab keeps it.
          await page
            .getByRole("group", { name: "Inbox status" })
            .getByRole("button", { name: /^In progress/ })
            .click();
          await expectSettled(() => {
            const url = new URL(page.url());
            return [
              url.searchParams.get("tab"),
              url.searchParams.get("fromChat"),
              url.searchParams.get("fromBot"),
            ];
          }).toEqual(["progress", "conv_home", "growth"]);

          if (way === "back") await back.click();
          else await page.keyboard.press("Escape");

          // Back in the chat, with the Bot's Tasks open again and the words still in the box.
          await page.waitForURL(/\/channel\/conv_home$/);
          await panel.waitFor();
          await expectSettled(() =>
            panel
              .getByRole("tab", { name: "Tasks" })
              .getAttribute("aria-selected"),
          ).toBe("true");
          await expectSettled(() =>
            page.locator("[contenteditable]").first().textContent(),
          ).toContain("Half a thought about pricing");
        } finally {
          await page.close();
        }
      });

  for (const engine of engines)
    test(`Inbox opened any other way has no Back; its address alone brings Back after a reload, in ${engine}`, async () => {
      const page = await open(engine, "light", DESKTOP);
      try {
        await page.goto(`${ORIGIN}/inbox`, { waitUntil: "domcontentloaded" });
        await page.getByRole("heading", { level: 1, name: "Inbox" }).waitFor();
        await still(page);
        await expectSettled(() =>
          page.locator("[data-inbox-origin]").count(),
        ).toBe(0);

        // As a reload of Inbox opened from the Tasks tab: no history before it, and Back still goes.
        await page.goto(`${ORIGIN}/inbox?fromChat=conv_home&fromBot=growth`, {
          waitUntil: "domcontentloaded",
        });
        await page
          .getByRole("link", { name: "Back to Growth Analyst tasks" })
          .click();
        await page.waitForURL(/\/channel\/conv_home$/);
        await page
          .getByRole("complementary", { name: "Growth Analyst" })
          .getByRole("tab", { name: "Tasks" })
          .waitFor();
      } finally {
        await page.close();
      }
    });

  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const [size, viewport] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const)
        test.skipIf(!shots)(
          `Inbox from a Bot's Tasks: Back in the design's bar, ${size}, ${theme}, in ${engine}`,
          async () => {
            const page = await open(engine, theme, viewport);
            try {
              await page.goto(
                `${ORIGIN}/inbox?fromChat=conv_home&fromBot=growth`,
                { waitUntil: "domcontentloaded" },
              );
              const back = page.getByRole("link", {
                name: "Back to Growth Analyst tasks",
              });
              await back.waitFor();
              await page.locator("[data-entry-key]").first().waitFor();
              await style(page);
              const arrow = await measure(page, "[data-inbox-origin]");
              const title = await measure(page, "#inbox-title");
              if (size === "desktop") {
                // inbox: the bar's Back sits 16px in (.inboxBar padding 0 … 0 16px), above the title
                // (#workTitle 356,85.9); the same glyph as Check now.
                const bar = await measure(page, ".inbox-bar");
                near(arrow.x - bar.x, INBOX_BACK.desktopInset);
                expect(arrow.y + arrow.h).toBeLessThan(title.y);
              } else {
                // inbox phone: 44px targets in the bar over the title's row (.inboxBar left 4px; the
                // title starts at 53 = 4 + 49), on the title's line.
                near(arrow.x, INBOX_BACK.phoneLeft);
                near(arrow.w, INBOX_BACK.phoneTarget);
                near(arrow.h, INBOX_BACK.phoneTarget);
                near(title.x, INBOX_BACK.phoneTitleX);
              }
              await save(page, `inbox-from-tasks-${size}-${theme}-${engine}`);
            } finally {
              await page.close();
            }
          },
        );

  for (const engine of engines)
    for (const [size, viewport] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const)
      test(`Routines for all Bots: the sentence box is one row and its example one line, cut with an ellipsis, on a ${size}, in ${engine}`, async () => {
        const page = await open(engine, "light", viewport);
        try {
          await page.locator("#open-all").click();
          const view = page.locator('[data-plan-view="all-routines"]');
          await view.locator("#plan-all-growth").waitFor();
          await style(page);
          const box = await measure(
            page,
            '[data-plan-view="all-routines"] [data-slot="composer"]',
          );
          const send = await measure(
            page,
            '[data-plan-view="all-routines"] [data-slot="composer-send"]',
          );
          const group = await measure(page, "#plan-all-growth");
          const example = await view
            .locator(
              '[data-slot="composer-input"] .prompt-area-editor ~ div[aria-hidden="true"]',
            )
            .last()
            .evaluate((element) => {
              const row = element.parentElement
                ?.querySelector(".prompt-area-editor")
                ?.getBoundingClientRect();
              const drawn = element.getBoundingClientRect();
              const words = document.createRange();
              words.selectNodeContents(element);
              const lines = new Set(
                [...words.getClientRects()].map((line) => Math.round(line.top)),
              );
              return {
                text: element.textContent ?? "",
                lines: lines.size,
                inside: row ? drawn.right <= row.right + 0.5 : false,
                cut: element.scrollWidth > element.clientWidth + 0.5,
                ellipsis: getComputedStyle(element).textOverflow,
              };
            });
          const spec =
            size === "desktop" ? ROUTINE_BOX.desktop : ROUTINE_BOX.phone;
          near(box.h, spec.h);
          near(send.w, spec.send);
          near(send.h, spec.send);
          // 10px in from the rows under it: .pRoutineBox's margin inside .pPage.
          near(box.x - group.x, ROUTINE_BOX.inset);
          // The example names the Bot and is longer than the row: one line, cut, inside the box.
          expect(example.text).toContain("@Growth Analyst");
          expect(example.lines).toBe(1);
          expect(example.inside).toBe(true);
          expect(example.cut).toBe(true);
          expect(example.ellipsis).toBe("ellipsis");
          await save(page, `all-routines-box-${size}-light-${engine}`);
        } finally {
          await page.close();
        }
      });

  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const [size, viewport] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const)
        test.skipIf(!shots)(
          `screenshots: ${size}, ${theme}, ${engine}`,
          async () => {
            const page = await open(engine, theme, viewport);
            try {
              await page.locator("#open-tasks").click();
              // Beside the page on a desktop, a dialog over it on a phone: the same panel.
              const panel = page.locator("#side-panel");
              await panel.locator("#plan-entry-task\\:task_report").waitFor();
              await style(page);
              await save(page, `tasks-${size}-${theme}-${engine}`);
              await panel.getByRole("tab", { name: "Goals" }).click();
              await panel.locator("#plan-goal-goal_signups").waitFor();
              await style(page);
              await save(page, `goals-${size}-${theme}-${engine}`);
              await panel.locator("#plan-all-routines-growth").click();
              await panel.locator("#plan-all-growth").waitFor();
              await style(page);
              await save(page, `all-routines-${size}-${theme}-${engine}`);
            } finally {
              await page.close();
            }
          },
        );
});
