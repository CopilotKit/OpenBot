import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { APPROVAL_CHOICES } from "@openbot/shared/approval-choices";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";

/**
 * The cards the Routines app's tools draw when they do what a Routines screen does, in a real
 * browser: Run now (`run_routine`), Delete goal (`delete_goal`), and a check-in's list, change and
 * removal (`list_check_ins`, `update_check_in`, `delete_check_in`). Answered, running, refused and
 * failed, from the result as the server writes it, and the two deletes waiting on the person as their
 * approval cards, each listing what goes and saying it can't be undone.
 *
 * Each reads in its screen's words and opens that screen. In the app's stylesheet, light and dark, at
 * a laptop's width and a phone's: nothing scrolls sideways and every card and value is whole inside
 * the window.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/routines-tool-cards.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as routines-tool-cards-<engine>-<theme>-<width>.png.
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

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "routines-tool-cards.fixture.tsx")],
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
    .locator('[data-part="run-done"] [data-settings-card]')
    .waitFor({ timeout: 15_000 });
  // The deletes still waiting on the person, as their approval cards.
  await page
    .locator(
      '[data-part="approval-delete-check-in"] [data-slot="decision-card"]',
    )
    .waitFor({ timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

type Drawn = {
  state: string;
  title: string;
  badge: string;
  text: string;
  settings: Record<string, string>;
  changes: { label: string; was: string; now: string }[];
  goesWith: string[];
  checkIns: string[];
  links: { text: string; href: string }[];
  inside: boolean;
  valuesInside: boolean;
};

function read(page: Page): Promise<Record<string, Drawn>> {
  return page.evaluate(() => {
    const words = (node: Element | null | undefined) =>
      (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    const out: Record<string, Drawn> = {};
    for (const part of document.querySelectorAll("[data-part]")) {
      const card =
        part.querySelector("[data-settings-card]") ??
        part.querySelector("[data-slot=decision-card]");
      if (!card) continue;
      const box = card.getBoundingClientRect();
      out[part.getAttribute("data-part") ?? ""] = {
        state: card.getAttribute("data-state") ?? "",
        title: words(card.querySelector("figcaption p")),
        badge: words(card.querySelector("figcaption [data-badge]")),
        text: words(card),
        settings: Object.fromEntries(
          [...card.querySelectorAll("[data-setting]")]
            .filter((row) => row.querySelector('[data-value="after"]') === null)
            .map((row) => [
              row.getAttribute("data-setting") ?? "",
              words(row.querySelector("[data-value]")),
            ]),
        ),
        changes: [...card.querySelectorAll("[data-setting]")]
          .filter((row) => row.querySelector('[data-value="after"]') !== null)
          .map((row) => ({
            label: row.getAttribute("data-setting") ?? "",
            was: words(row.querySelector('[data-value="before"]')),
            now: words(row.querySelector('[data-value="after"]')),
          })),
        // Each part of a row by itself, the name then what is said beside it.
        goesWith: [...card.querySelectorAll("li[data-goes-with]")].map((row) =>
          [...row.children].map(words).filter(Boolean).join(" "),
        ),
        checkIns: [...card.querySelectorAll("li[data-check-in]")].map(words),
        links: [...card.querySelectorAll("a")].map((link) => ({
          text: words(link),
          href: link.getAttribute("href") ?? "",
        })),
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
        valuesInside: [...card.querySelectorAll("[data-value], li")].every(
          (value) => {
            const inner = value.getBoundingClientRect();
            return inner.right <= box.right + 0.5 && inner.left >= box.left;
          },
        ),
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

describe.skipIf(!asked)("the Routines cards", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`say what was run, deleted and changed, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `routines-tool-cards-${engine}-${theme}-${window.width}.png`,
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
            expect(Object.keys(cards)).toHaveLength(13);
            for (const card of Object.values(cards)) {
              expect(card.inside).toBe(true);
              expect(card.valuesInside).toBe(true);
              // Never the tool's own name, an id or raw JSON.
              expect(card.text).not.toMatch(
                /run_routine|delete_goal|check_in|[{}]/,
              );
            }

            // Run now: the routine as its page shows it, running for real, and its page to open.
            const run = cards["run-done"];
            expect(run).toMatchObject({
              state: "done",
              title: "Morning brief",
              badge: "Started",
              links: [
                {
                  text: "Open routine",
                  href: "/routines/schedules/routine-brief",
                },
              ],
            });
            expect(run?.settings).toMatchObject({
              When: "Weekdays at 9:00 AM (America/New_York)",
              Bot: "Scout",
            });
            expect(run?.text).toContain(
              "Scout is running it now, for real, and posts what it did in “Morning briefings”.",
            );
            expect(cards["run-running"]).toMatchObject({
              state: "running",
              badge: "Starting",
            });
            const refused = cards["run-refused"];
            expect(refused).toMatchObject({
              state: "refused",
              badge: "Didn't run",
            });
            expect(refused?.text).toContain(
              "one routine or goal can't start another",
            );
            expect(refused?.text).not.toContain("Refused.");

            // Delete goal: what went with it, each with its mark, and Routines to open.
            const goal = cards["goal-done"];
            expect(goal).toMatchObject({
              state: "done",
              title: "Keep the release notes current",
              badge: "Deleted",
              links: [{ text: "Open Routines", href: "/routines" }],
            });
            expect(goal?.goesWith).toEqual([
              "GitHub trigger",
              "Webhook trigger Paused",
              "Release notes sweep Weekdays at 9:00 AM",
            ]);
            expect(cards["goal-refused"]).toMatchObject({
              state: "refused",
              badge: "Not deleted",
            });
            expect(cards["goal-refused"]?.text).toContain(
              "Couldn't find that goal among yours.",
            );

            // The check-ins, as the Routines list shows them, each opening its page.
            const list = cards["check-ins-done"];
            expect(list).toMatchObject({
              state: "done",
              title: "Your proactivity",
            });
            expect(list?.links.map((link) => link.href)).toEqual([
              "/routines/check-ins/check-in-vendor",
              "/routines/check-ins/check-in-inbox",
              "/routines",
            ]);
            expect(list?.checkIns[0]).toContain("Vendor renewal");
            expect(list?.checkIns[0]).toContain("Scout · Once a day");
            expect(list?.checkIns[1]).toContain("Ledger's proactivity");
            expect(list?.checkIns[1]).toContain("Paused");
            expect(list?.checkIns[1]).toContain("Couldn't reach Gmail.");
            expect(cards["check-ins-blocked"]?.text).toContain(
              "Your admin turned off proactivity for you, so none of these runs.",
            );

            // A check-in changed: before and after, in its page's words.
            const changed = cards["check-in-changed"];
            expect(changed).toMatchObject({
              state: "done",
              title: "Vendor renewal",
              badge: "Changed",
              links: [
                {
                  text: "Open proactive check",
                  href: "/routines/check-ins/check-in-vendor",
                },
              ],
            });
            expect(changed?.changes).toEqual([
              { label: "On", was: "On", now: "Paused" },
              { label: "How often", was: "Once a day", now: "Every 4 hours" },
            ]);
            const removed = cards["check-in-removed"];
            expect(removed).toMatchObject({
              state: "done",
              title: "Vendor renewal",
              badge: "Removed",
            });
            expect(removed?.settings).toMatchObject({
              Bot: "Scout",
              "How often": "Once a day",
              "What it looks for": "Tell me when the vendor replies.",
            });
            expect(cards["check-in-failed"]).toMatchObject({
              state: "failed",
              badge: "Didn't work",
            });

            /*
             * Run now waiting on the person: what the run does, as the routine's own values. Found in
             * the end-to-end check (7 Dec 2026): it drew "Not set" over each, as if running the
             * routine made it. A run changes nothing about the routine.
             */
            const askRun = cards["approval-run-routine"];
            expect(askRun?.text).toContain(
              'Run "Morning brief" now, for real. Scout does the work and can post and take actions.',
            );
            expect(askRun?.changes).toEqual([]);
            expect(askRun?.settings).toEqual({
              "What it does":
                "Summarize my unread mail and the meetings on my calendar today, and flag anything that needs an answer before noon.",
              "Where it posts": "Morning briefings",
            });
            expect(askRun?.text).not.toContain("Not set");

            // The deletes waiting on the person: what goes, and that it can't be undone.
            const askGoal = cards["approval-delete-goal"];
            expect(askGoal?.title).toBe(
              "Delete the goal “Keep the release notes current”",
            );
            expect(askGoal?.goesWith).toEqual([
              "GitHub trigger",
              "Webhook trigger Paused",
              "Release notes sweep Weekdays at 9:00 AM",
            ]);
            expect(askGoal?.text).toContain(
              "You can't undo this, so OpenBot asks you every time.",
            );
            // Asked every time: no standing answer is offered.
            expect(askGoal?.text).toContain("Allow once");
            expect(askGoal?.text).not.toContain(
              APPROVAL_CHOICES.allow_always.label,
            );
            expect(askGoal?.text).not.toContain("Allow for this conversation");
            const askCheckIn = cards["approval-delete-check-in"];
            expect(askCheckIn?.title).toBe(
              "Remove the check-in “Vendor renewal”",
            );
            expect(askCheckIn?.settings).toMatchObject({
              Bot: "Scout",
              "How often": "Once a day",
            });
            expect(askCheckIn?.text).toContain(
              "You can't undo this, so OpenBot asks you every time.",
            );
            expect(askCheckIn?.text).not.toContain(
              APPROVAL_CHOICES.allow_always.label,
            );

            // Every card opens its screen with the same link as the settings cards.
            const links = await screenLinkLooks(page);
            for (const link of links)
              expect(link).toMatchObject({
                underlined: false,
                chevron: true,
                primary: true,
                weight: "500",
              });
            expect(new Set(links.map((link) => link.size)).size).toBe(1);
          } finally {
            await page.close();
          }
        }, 90_000);
});
