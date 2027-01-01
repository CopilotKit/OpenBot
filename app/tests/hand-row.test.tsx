import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  apiTask,
  DONE_WORDS,
  MADE,
  MADE_FILES,
  MADE_RECORD,
  NEEDS_RESULT,
  NEEDS_WORDS,
  TASKS,
  type TaskKey,
  TITLES,
} from "./hand-row.data";
import { still } from "./page-still";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * In the new design, a Bot handing work to another Bot shows as one slim row under its reply, never
 * as a boxed card.
 *
 * FOUND ON STAGING (2026-12-31): after a delegation the chat showed a boxed task card ("Check
 * tonight's doors time · Needs your input · Handed to OpenBot", Stop, Go to thread) and a second
 * "Needs your input" card under it. The design draws the work once, as a short row attached under
 * the reply: both Bots' orbs, the task's title, the working dots while it works, and a ▾ that
 * manages it (prototype `orchestration.link`, `.liveTask`).
 *
 * Drawn in a real browser from the real transcript, the Bot's `delegate` renderer and the app's
 * stylesheet, in the new design, for work that is still going, work that waits on the person and
 * work that came back done; then Stop from the row's menu, through the API.
 *
 * FOUND IN THE END-TO-END RUN (2026-12-31): a task that made a document said so in the main chat,
 * but the document's card showed only inside the task's thread. What a task made shows with its
 * result where the person asked, read from the task thread's Files and links.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/hand-row.test.tsx
 *
 * A row's hint, pointed at, also says the goal the work was handed out with, labelled with the limit
 * OpenBot holds it to (the task's job record), and no run number, which the design doesn't draw.
 *
 * With OPENBOT_APP_SHOTS=<dir> each page is saved as hand-row-<theme>-<width>.png, and with the
 * hint open as hand-row-hint-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = [390, 1440] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const TASK_READ = /^\/api\/v2\/organizations\/[^/]+\/tasks\/task-([a-z]+)$/;
const TASK_STOP =
  /^\/api\/v2\/organizations\/[^/]+\/tasks\/task-([a-z]+)\/stop$/;
const THREAD_FILES =
  /^\/api\/v2\/organizations\/[^/]+\/conversations\/(c-[a-z]+)\/files$/;
const ARTIFACT_READ = new RegExp(
  `^/api/v2/organizations/[^/]+/artifacts/${MADE.id}$`,
);

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "hand-row.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

let browser: Browser;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await playwright.chromium.launch({ channel: "chromium" });
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

async function open(theme: Theme, width: number) {
  const page = await browser.newPage({
    viewport: { width, height: 1400 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const stopped = new Set<TaskKey>();
  const stops: string[] = [];
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    const stop = TASK_STOP.exec(path);
    if (stop && method === "POST") {
      const key = stop[1] as TaskKey;
      stopped.add(key);
      stops.push(key);
      return route.fulfill({ json: { task: apiTask(key, true) } });
    }
    const read = TASK_READ.exec(path);
    if (read && method === "GET") {
      const key = read[1] as TaskKey;
      return route.fulfill({ json: { task: apiTask(key, stopped.has(key)) } });
    }
    // The dock's read: nothing waits in this test; the dock being on is what counts.
    if (path.endsWith("/people/me/requests") && method === "GET")
      return route.fulfill({
        json: { requests: [], counts: { open: 0, later: 0 }, nextCursor: null },
      });
    const files = THREAD_FILES.exec(path);
    if (files && method === "GET")
      return route.fulfill({
        json:
          files[1] === "c-done" ? MADE_FILES : { items: [], nextCursor: null },
      });
    if (ARTIFACT_READ.test(path) && method === "GET")
      return route.fulfill({ json: MADE_RECORD });
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" data-redesign style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.getByText(DONE_WORDS).first().waitFor({ timeout: 15_000 });
  for (const key of TASKS.filter((key) => key !== "done"))
    await page
      .locator(`[data-slot=hand-row][data-state=${STATE[key]}]`)
      .first()
      .waitFor({ timeout: 15_000 });
  // The finished task's link has gone; its result carries Inspect work instead.
  await page
    .locator(
      `a[data-slot=quiet-thread][aria-label="Subthread: Inspect work: ${TITLES.done}"]`,
    )
    .waitFor({ state: "attached", timeout: 15_000 });
  await page
    .locator(`[data-slot=artifact-card][data-artifact-id="${MADE.id}"]`)
    .waitFor({ timeout: 15_000 });
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return { page, stops };
}

const STATE: Record<TaskKey, string> = {
  working: "working",
  needs: "needs",
  done: "done",
};

/** Each hand-off as the page draws it, read once the page is still. */
function rows(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-slot=hand-row]")].map((row) => {
      const box = row.getBoundingClientRect();
      const link = row.querySelector("a[data-slot=hand-row-link]");
      return {
        title: row.getAttribute("data-title"),
        state: row.getAttribute("data-state"),
        live: row.hasAttribute("data-live"),
        orbs: row.querySelectorAll("[data-slot=hand-row-orb]").length,
        dots: row.querySelectorAll("[data-slot=hand-row-working]").length,
        /** The limit OpenBot holds the work to, in sight on the row, beside its title. */
        limit:
          row.querySelector("[data-slot=hand-row-limit]")?.textContent ?? null,
        manage:
          row
            .querySelector("[data-slot=work-item-manage]")
            ?.getAttribute("aria-label") ?? null,
        href: link?.getAttribute("href") ?? null,
        /** One line: never a boxed card. */
        oneLine: box.height <= 48,
        inside: box.left >= -0.5 && box.right <= innerWidth + 0.5,
        /**
         * A hand-off sits just under the reply that handed it out (the design's 5px), not a
         * transcript step away; a report's citation sits under the report's own words instead.
         */
        tucked: row.closest("[data-slot=task-report]")
          ? null
          : (() => {
              const item = row.closest("[data-slot=message-scroller-item]");
              const above = item?.previousElementSibling;
              if (!above) return false;
              const gap = box.top - above.getBoundingClientRect().bottom;
              return gap >= 0 && gap <= 12;
            })(),
      };
    }),
  );
}

describe.skipIf(!asked)("a Bot's hand-off in the new design", () => {
  for (const theme of THEMES)
    for (const width of WIDTHS)
      test(`is one slim row under the reply, in ${theme}, at ${width}px`, async () => {
        const { page, stops } = await open(theme, width);
        try {
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, `hand-row-${theme}-${width}.png`),
              fullPage: true,
            });
          }
          const drawn = await rows(page);
          expect(drawn).toEqual([
            {
              title: TITLES.working,
              state: "working",
              live: true,
              orbs: 2,
              dots: 1,
              limit: null,
              manage: `Manage ${TITLES.working}`,
              href: "/channel/c-working",
              oneLine: true,
              inside: true,
              tucked: true,
            },
            {
              title: TITLES.needs,
              state: "needs",
              live: true,
              orbs: 2,
              dots: 0,
              // Handed out to draft only: the row says so, in sight.
              limit: "Draft only",
              manage: `Manage ${TITLES.needs}`,
              href: "/channel/c-needs",
              oneLine: true,
              inside: true,
              tucked: true,
            },
            /*
             * The finished task's link is gone, under its hand-off and under its result ("After
             * success remove the persistent work link"): the result's reply carries Inspect work in
             * its tools instead, into the same thread.
             */
          ]);
          expect(
            await page
              .locator(`a[data-slot=quiet-thread]`)
              .evaluateAll((links) =>
                links.map((link) => ({
                  name: link.getAttribute("aria-label"),
                  href: link.getAttribute("href"),
                  inResult:
                    link.closest(
                      "[data-slot=task-report][data-kind=result]",
                    ) !== null,
                })),
              ),
          ).toEqual([
            {
              name: `Subthread: Inspect work: ${TITLES.done}`,
              href: "/channel/c-done",
              inResult: true,
            },
          ]);
          // Today's boxed card is gone, and so is the second "Needs your input" card: with the dock
          // on, what the task waits on is the dock's to draw, once (lib/requests/drawn-once.ts).
          const boxes = await page.evaluate(
            ({ needs }) => ({
              cards: document.querySelectorAll("[data-slot=task-card]").length,
              needsCards: document.querySelectorAll(
                "[data-slot=task-report][data-kind=needs]",
              ).length,
              needsWords: [
                ...document.querySelectorAll("[data-slot=conversation] p"),
              ].filter((p) => p.textContent?.includes(needs)).length,
            }),
            { needs: NEEDS_WORDS },
          );
          expect(boxes).toEqual({ cards: 0, needsCards: 0, needsWords: 0 });

          // What the finished task made shows with its result in the chat that asked, once, as the
          // app's artifact card, at the version it stands at now, and opens from there.
          const made = await page.evaluate(
            ({ id }) =>
              [...document.querySelectorAll("[data-slot=artifact-card]")].map(
                (card) => ({
                  id: card.getAttribute("data-artifact-id"),
                  withResult:
                    card.closest(
                      "[data-slot=task-report][data-kind=result]",
                    ) !== null,
                  says: card.textContent?.includes("v2") ?? false,
                  open:
                    card
                      .querySelector("button[aria-label^='Open ']")
                      ?.getAttribute("aria-label") ?? null,
                  ours: card.getAttribute("data-artifact-id") === id,
                }),
              ),
            { id: MADE.id },
          );
          expect(made).toEqual([
            {
              id: MADE.id,
              withResult: true,
              says: true,
              open: `Open ${MADE.title}`,
              ours: true,
            },
          ]);

          /*
           * Pointed at, the row's hint says who is on it and where it stands, and the goal it was
           * handed out with, labelled with the limit OpenBot holds it to.
           */
          await page
            .getByRole("link", { name: TITLES.needs, exact: false })
            .hover();
          const hint = page.locator("[data-slot=tooltip-content]");
          await hint.waitFor();
          await still(page);
          expect(
            await hint.evaluate((box) => {
              const inside = (slot: string) => {
                const line = box.querySelector(`[data-slot=${slot}]`);
                if (!line) return null;
                const at = line.getBoundingClientRect();
                const outer = box.getBoundingClientRect();
                return {
                  text: line.textContent,
                  // Inside the hint, and never cut off at its edge.
                  inside:
                    at.left >= outer.left - 0.5 &&
                    at.right <= outer.right + 0.5 &&
                    at.bottom <= outer.bottom + 0.5,
                };
              };
              const activity = box.querySelector(
                "[data-slot=task-last-activity]",
              );
              const words = box.querySelector("[data-slot=hand-row-goal]");
              return {
                goal: inside("hand-row-goal"),
                // The design draws no run number on the job, even on its second run.
                run: /\bRun \d/.test(box.textContent ?? ""),
                // Its times are drawn in the hint's own colour, never a grey lost on its fill.
                activityInk:
                  activity !== null &&
                  words !== null &&
                  getComputedStyle(activity).color ===
                    getComputedStyle(words).color,
              };
            }),
          ).toEqual({
            goal: {
              text: `Goal: ${NEEDS_RESULT} · Draft only`,
              inside: true,
            },
            run: false,
            activityInk: true,
          });
          if (shots)
            await page.screenshot({
              path: join(shots, `hand-row-hint-${theme}-${width}.png`),
              fullPage: true,
            });
          await page.mouse.move(0, 0);
          await hint.waitFor({ state: "detached" });

          // The title leads into the task's thread.
          await page
            .getByRole("link", { name: TITLES.needs, exact: false })
            .click();
          await page
            .locator("[data-slot=conversation][data-at='/channel/c-needs']")
            .waitFor();

          // The ▾ manages it: Stop goes through the API, and the row turns a quiet citation.
          await page
            .getByRole("button", { name: `Manage ${TITLES.working}` })
            .click();
          await page.getByRole("menuitem", { name: "Stop" }).click();
          await page
            .locator(
              `[data-slot=hand-row][data-title="${TITLES.working}"][data-state=stopped]:not([data-live])`,
            )
            .waitFor();
          expect(stops).toEqual(["working"]);
        } finally {
          await page.close();
        }
      }, 120_000);
});
