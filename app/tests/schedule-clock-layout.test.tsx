import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { formatTime } from "@openbot/shared/time-text";
import type { Browser, Page } from "playwright-core";
import {
  bundle,
  measured,
  ORIGIN,
  packageDir,
  restyle,
  shots,
  THEMES,
  type Theme,
} from "./artifacts-screens.harness";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * ONE CLOCK ON EVERY SCREEN. A person keeps their time zone (America/Los_Angeles) and opens OpenBot
 * on a laptop set to another (UTC). Every scheduled time a proactive screen says is said on the
 * person's own clock and names it, so no screen says two clocks:
 *
 * - the Chief of Staff's Settings: the Morning brief row ("At 8:00 AM Pacific Time") and, just under
 *   it, the Schedule row's Next, which once said the laptop's clock with no zone ("Next: Today at
 *   2:23 PM" beside "Pacific Time"); its Schedule screen's Next look; and its status card in a
 *   conversation;
 * - a Bot's Proactivity tab, for a Bot that looks on the Chief of Staff's schedule.
 *
 * Every time of day on them names Pacific Time, and the Next says the person's own hour. Drawn in a
 * real browser whose clock is set to UTC, because the device's zone is the browser's to say.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/schedule-clock-layout.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=webkit draws it in Safari's engine, as CI's WebKit job
 * does. With OPENBOT_APP_SHOTS=<dir> each screen is saved whole as
 * schedule-clock-<view>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engine =
  (process.env.OPENBOT_APP_ENGINES ?? "chromium").split(",")[0]?.trim() ===
  "webkit"
    ? "webkit"
    : "chromium";

/** The laptop's zone, and the person's own. */
const DEVICE = "UTC";
const PERSON = "America/Los_Angeles";
const WIDTHS = [390, 1440] as const;

/**
 * The moments the page is drawn at, on its own clock, never the real one. The fixture's times are
 * made off the page's clock (a look 2 hours ago, the next in about 3), so which day each falls on,
 * and so what the screen writes, turns on the hour: at midday every time is today's ("10:30 AM"); late
 * in the evening the next look is tomorrow's ("Fri 12:45 AM"); just after midnight the last look was
 * yesterday's ("Thu 10:30 PM"). Drawn on the real clock, the test met the evening's words only when CI
 * ran between about 9 PM and 2 AM in California, and went red on 11 Dec 2026 with nothing changed.
 */
const MOMENTS = {
  midday: "2026-12-10T20:30:00Z", // 12:30 PM Pacific Time
  "late evening": "2026-12-11T05:30:00Z", // 9:30 PM Pacific Time, the next look tomorrow
  "just after midnight": "2026-12-11T08:30:00Z", // 12:30 AM Pacific Time, the last look yesterday
} as const;
type Moment = keyof typeof MOMENTS;

type View = "settings" | "bot" | "tasks" | "activity";

/** What each view shows once it has drawn: its times are all on the page by then. */
const DRAWN: Record<View, RegExp> = {
  settings: /^At 8:00\sAM Pacific Time/,
  bot: /On your Chief of Staff's schedule/,
  tasks: /Reply to the Acme renewal/,
  activity: /Held back/,
};

let browser: Browser | undefined;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("schedule-clock.fixture.tsx");
  const playwright = await import("playwright-core");
  browser = await playwright[engine].launch(
    engine === "chromium" ? { channel: "chromium" } : {},
  );
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  view: View,
  theme: Theme,
  width: number,
  moment: Moment = "midday",
): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width, height: 1000 },
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: DEVICE,
    locale: "en-US",
  });
  // The page's Date says this moment, before anything on it reads the clock; its timers run as usual.
  await page.clock.setFixedTime(MOMENTS[moment]);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const at = new URL(route.request().url()).pathname;
    if (at === "/schedule-clock.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/schedule-clock.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/?view=${view}&zone=${PERSON}`);
  return page;
}

/**
 * Every time of day the page says ("2:23 PM"), with the words that follow it, outside the controls a
 * person picks a time with (the morning brief's own picker, whose times the row beside it names).
 */
async function clocks(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const said: string[] = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (
        !parent ||
        parent.closest("[role=combobox], [role=listbox], [role=option]")
      )
        continue;
      const text = parent.textContent ?? "";
      for (const match of text.matchAll(
        /\b\d{1,2}:\d{2}\s?[AP]M\b[^.·,]{0,24}/g,
      ))
        said.push(match[0].trim());
    }
    return [...new Set(said)];
  });
}

/** The time of day `iso` falls at on the person's clock: "2:30 PM", as the app writes it. */
function personTime(iso: string): string {
  return formatTime(
    iso,
    { timeZone: PERSON, hour: "numeric", minute: "2-digit" },
    "en-US",
  );
}

/**
 * Every time and date the page says that a line breaks inside, at any width from a small phone's to a
 * large one's: "10:23" at the end of one line and "AM" at the start of the next, "Dec" over "10", "2
 * hours" over "ago". The page is drawn at each width in turn, 2px apart, and each time is measured
 * where the browser laid it out: one that sits on more than one line is listed with the width.
 */
async function brokenTimes(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const TIME =
      /\b\d{1,2}:\d{2}\s?[AP]M\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s\d{1,2}\b|\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*\s\d{1,2}:\d{2}\b|\b\d+\s(?:second|minute|hour|day|week)s?\sago\b|\bin\s\d+\s(?:second|minute|hour|day|week)s?\b/g;
    const root = document.documentElement;
    const before = root.style.width;
    const broken = new Set<string>();
    for (let width = 300; width <= 440; width += 2) {
      root.style.width = `${width}px`;
      const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT,
      );
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        for (const match of text.matchAll(TIME)) {
          const range = document.createRange();
          range.setStart(node, match.index ?? 0);
          range.setEnd(node, (match.index ?? 0) + match[0].length);
          const lines = new Set(
            [...range.getClientRects()]
              .filter((rect) => rect.width > 0)
              .map((rect) => Math.round(rect.bottom)),
          );
          if (lines.size > 1)
            broken.add(`${match[0].replace(/\s/g, " ")} at ${width}px`);
        }
      }
    }
    root.style.width = before;
    return [...broken];
  });
}

async function shootWhole(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

const themes = shots ? THEMES : (["light"] as const);

describe.skipIf(!asked)("one clock on every proactive screen", () => {
  for (const width of WIDTHS)
    test(`the Chief of Staff's Settings says every time on the person's clock, named, at ${width}px`, async () => {
      for (const theme of themes) {
        const page = await open("settings", theme, width);
        try {
          const schedule = page.locator("[data-settings-row=schedule]");
          await page.getByText(DRAWN.settings).first().waitFor();
          await schedule.getByText(/Next: /).waitFor();
          await page
            .locator("[data-screen=status-card]")
            .getByText("Next look")
            .waitFor();
          await restyle(page);
          await still(page);
          await shootWhole(
            page,
            `schedule-clock-settings-${engine}-${theme}-${width}`,
          );
          const next = await page.evaluate(
            () => (window as unknown as { nextLook: string }).nextLook,
          );
          // The Schedule row's Next: the person's hour, and their zone, beside the morning brief's.
          await expectSettled(() =>
            schedule.locator("[data-slot=item-description]").textContent(),
          ).toContain(`${personTime(next)} Pacific Time`);
          // Every other time of day on the page says the same clock.
          const said = await clocks(page);
          expect(said.length).toBeGreaterThan(2);
          expect(said.filter((one) => !/ Pacific Time/.test(one))).toEqual([]);
          expect(await measured(page)).toEqual({
            sideways: false,
            cut: [],
            dialogInside: true,
          });
        } finally {
          await page.close();
        }
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`a Bot's Proactivity tab says every time on the person's clock, named, at ${width}px`, async () => {
      for (const theme of themes) {
        const page = await open("bot", theme, width);
        try {
          await page
            .getByText("On your Chief of Staff's schedule")
            .first()
            .waitFor();
          await restyle(page);
          await still(page);
          expect(
            (await clocks(page)).filter((one) => !/ Pacific Time/.test(one)),
          ).toEqual([]);
          expect(await measured(page)).toEqual({
            sideways: false,
            cut: [],
            dialogInside: true,
          });
          await shootWhole(
            page,
            `schedule-clock-bot-${engine}-${theme}-${width}`,
          );
        } finally {
          await page.close();
        }
      }
    }, 60_000);

  /*
   * A TIME NEVER BREAKS ACROSS LINES. On a phone the Chief of Staff's screens wrapped "10:23 AM" into
   * "10:23" over "AM": every browser writes the space before AM as an ordinary one, though Unicode's
   * locale data means it to hold. Every time and date the app writes comes from
   * @openbot/shared/time-text, which keeps them whole, and each screen is measured at every width a
   * phone has, at each moment: a short day with its time ("Fri 12:45 AM") is one piece too, and it
   * shows only when a look falls on another day.
   */
  for (const view of ["settings", "bot", "tasks", "activity"] as const)
    test(`no time or date on the ${view} screen breaks across lines, at any phone width`, async () => {
      for (const moment of Object.keys(MOMENTS) as Moment[]) {
        const page = await open(view, "light", 390, moment);
        try {
          await page.getByText(DRAWN[view]).first().waitFor();
          await restyle(page);
          await still(page);
          expect({ moment, broken: await brokenTimes(page) }).toEqual({
            moment,
            broken: [],
          });
        } finally {
          await page.close();
        }
      }
    }, 120_000);

  test.skipIf(!shots)(
    "the Tasks tab and Activity, light and dark, on a phone and a desktop, late in the evening",
    async () => {
      // Late in the evening the next look is tomorrow's, so its short day is drawn too; and on a
      // small phone's 320px, where a short day and its time once broke apart.
      for (const view of ["tasks", "activity"] as const)
        for (const theme of THEMES)
          for (const width of [320, ...WIDTHS]) {
            const page = await open(view, theme, width, "late evening");
            try {
              await page.getByText(DRAWN[view]).first().waitFor();
              await restyle(page);
              await still(page);
              await shootWhole(
                page,
                `schedule-clock-${view}-${engine}-${theme}-${width}`,
              );
            } finally {
              await page.close();
            }
          }
    },
    120_000,
  );
});
