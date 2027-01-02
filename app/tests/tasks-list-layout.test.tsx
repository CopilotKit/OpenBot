import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CHIEF_OF_STAFF_DEFAULT } from "@openbot/shared/chief-of-staff-schedule";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type {
  MorningBrief,
  MorningBriefSettings,
  TaskListEntry,
  TaskListPage,
} from "@/lib/api/generated/model";
import { expectSettled } from "../../tests/support/settled-read";
import { approvalInboxResponse } from "./approvals-api";
import {
  bundle,
  measured,
  ORIGIN,
  packageDir,
  restyle,
  shoot,
  shots,
  THEMES,
  type Theme,
} from "./artifacts-screens.harness";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { answerScheduleLists, pathOf } from "./schedules-api";

/**
 * The Tasks list's screens outside the Chief of Staff's own Tasks tab, read whole at a phone's width,
 * a chat column's and a desktop's (Proactivity 2, slice S4):
 *
 * - the Bots page's Needs you strip: one row that opens the Tasks tab, its count, its Now badge and
 *   the first things by name, never wider than the page;
 * - the Chief of Staff page's Morning brief row: its switch and its time on the row, inside the page;
 * - the morning brief's card in the Chief of Staff's conversation: its read of the day, what needs
 *   the person with the step drafted for them, and what is being handled, stacked in a narrow column
 *   with no title cut and no button outside the card.
 *
 * Drawn in a real browser, in the app's real frame, because where a row wraps is the browser's
 * layout to decide.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/tasks-list-layout.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=webkit draws it in Safari's engine, as CI's WebKit job
 * does. With OPENBOT_APP_SHOTS=<dir> each screen is saved as
 * tasks-list-<screen>-<engine>-<theme>-<width>.png, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engine =
  (process.env.OPENBOT_APP_ENGINES ?? "chromium").split(",")[0]?.trim() ===
  "webkit"
    ? "webkit"
    : "chromium";

const ORGANIZATION = "/api/v2/organizations/default";
const PEOPLE = `${ORGANIZATION}/people/me`;
const WIDTHS = [390, 650, 1440] as const;
/**
 * The moment the page is drawn at, on its own clock (browser-clock-pinned.test.ts says why): the
 * brief's own day (`localDate`), mid-morning where the person keeps it and the same day on the device.
 * Every time below is counted from it, so the page and its data agree on which day each falls on.
 */
const NOW = "2026-12-09T18:00:00.000Z";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "sales",
  name: "Sales",
  mine: true,
  canManage: true,
};
const SALES = { id: "sales", name: "Sales", avatarSeed: null, role: "holder" };
const SUPPORT = {
  id: "support",
  name: "Support",
  avatarSeed: null,
  role: "holder",
};
const CHIEF = { id: "cos", name: "Chief of Staff", avatarSeed: null };

/* Long on purpose: a title that wraps is where a narrow row breaks. */
const RENEWAL =
  "Send the Acme renewal to Dana before her Friday board meeting, with the revised seat count";
const VENUE = "Pick a venue for the twelve-person Seattle offsite next month";
const FORECAST_QUESTION =
  "Which quarter should the board forecast cover, Q3 actuals or the Q4 plan?";
const REFUNDS = "Refund the three duplicate charges on the Fernhill account";
const DRAFT =
  "Hi Dana, the renewal is attached with the seat count we agreed on Tuesday. Can you sign by Friday so it goes to your board?";

function entry(given: Partial<TaskListEntry> & { id: string }): TaskListEntry {
  return {
    kind: "item",
    sourceId: given.id,
    state: "needs_you",
    speed: "today",
    rank: 1,
    title: given.id,
    detail: null,
    ask: "Decision",
    bots: [SALES],
    taskId: null,
    conversationId: null,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: NOW,
    updatedAt: NOW,
    doneAt: null,
    ...given,
  };
}

const LIST: TaskListPage = {
  entries: [
    entry({
      id: "approval:1",
      title: RENEWAL,
      speed: "now",
      bots: [
        { ...CHIEF, role: "holder" },
        { ...SALES, role: "origin" },
      ],
    }),
    entry({ id: "item:2", title: VENUE, rank: 2 }),
    // Task 5's run asked the person a question since the brief: the question stands in its place.
    entry({
      id: "question:6",
      kind: "question",
      ask: "question",
      title: FORECAST_QUESTION,
      taskId: "5",
      conversationId: "conv_forecast",
      rank: 3,
    }),
    entry({
      id: "task:4",
      title: REFUNDS,
      state: "being_handled",
      rank: 4,
      bots: [SUPPORT],
    }),
    // Read since the brief named it: it waits on nobody, on the list as in the brief's card.
    entry({
      id: "item:3",
      title: "Read the Q4 numbers",
      state: "done",
      doneAt: NOW,
      rank: 5,
    }),
  ],
  counts: { needsYou: 3, beingHandled: 1, done: 1, now: 1 },
  nextCursor: null,
};

const BRIEF: MorningBrief = {
  id: "brief_1",
  botId: "cos",
  conversationId: "conv_cos",
  localDate: "2026-12-09",
  summary:
    "A busy morning: one decision on Acme can't wait, the offsite needs a venue, and Support is working through the duplicate refunds.",
  // It names 3 of the 12 that needed them: the card says how many more.
  counts: { needsYou: 12, beingHandled: 1, done: 0, now: 1 },
  needsYou: [
    {
      entryId: "approval:1",
      title: RENEWAL,
      speed: "now",
      bots: [
        { ...CHIEF, role: "holder" },
        { ...SALES, role: "origin" },
      ],
      firstStep: DRAFT,
      current: entry({
        id: "approval:1",
        title: RENEWAL,
        speed: "now",
        conversationId: "conv_sales",
        bots: [
          { ...CHIEF, role: "holder" },
          { ...SALES, role: "origin" },
        ],
      }),
    },
    {
      entryId: "item:2",
      title: VENUE,
      speed: "today",
      bots: [SALES],
      firstStep:
        "Two venues fit twelve: the Hall on the 14th or the Loft on the 15th.",
      current: entry({ id: "item:2", title: VENUE, conversationId: "conv_s" }),
    },
    {
      // Named as a task; its Bot now waits on the person's answer, so the question stands for it.
      entryId: "task:5",
      title: "Draft the Q3 forecast for the board",
      speed: "today",
      bots: [SALES],
      firstStep: null,
      current: LIST.entries.find((one) => one.id === "question:6") ?? null,
    },
    {
      entryId: "item:3",
      title: "Read the Q4 numbers",
      speed: "today",
      bots: [SALES],
      firstStep: null,
      // Done since the brief.
      current: entry({
        id: "item:3",
        title: "Read the Q4 numbers",
        state: "done",
        doneAt: NOW,
      }),
    },
  ],
  beingHandled: [
    {
      entryId: "task:4",
      title: REFUNDS,
      speed: "today",
      bots: [SUPPORT],
      firstStep: null,
      current: entry({
        id: "task:4",
        title: REFUNDS,
        state: "being_handled",
        bots: [SUPPORT],
      }),
    },
  ],
  createdAt: NOW,
};

/** The zone the browser is set to: a cloud desktop's, not the person's. */
const DEVICE = "UTC";

const SETTINGS: MorningBriefSettings = {
  enabled: true,
  time: CHIEF_OF_STAFF_DEFAULT.briefTime,
  // Kept in California, opened on a device set to UTC (`DEVICE`): the row's notice shows.
  timeZone: "America/Los_Angeles",
  weekdays: [...CHIEF_OF_STAFF_DEFAULT.briefWeekdays],
  nextAt: new Date(Date.parse(NOW) + 20 * 3_600_000).toISOString(),
  lastAt: null,
  lastBriefId: null,
};

/** The API's answer to one request, as a real server's routes would give it. */
async function answer(
  url: string,
  method: string,
): Promise<{ status: number; body: string } | undefined> {
  const path = pathOf(url);
  const json = (value: unknown) => ({
    status: 200,
    body: JSON.stringify(value),
  });
  if (method === "POST" && path.endsWith("/bots/read"))
    return json({ bots: [BOT] });
  if (method !== "GET") return json({});
  if (path === `${PEOPLE}/task-list`) return json(LIST);
  if (path === `${PEOPLE}/morning-brief`) return json(SETTINGS);
  if (path === `${PEOPLE}/morning-briefs/brief_1`) return json(BRIEF);
  if (path === `${ORGANIZATION}/tasks`)
    return json({ tasks: [], nextCursor: null });
  if (path === CONVERSATIONS_PATH) return json(conversationPage([]));
  if (path === `${PEOPLE}/chief-of-staff`)
    return json({ chiefOfStaff: null, off: null });
  // What wakes the Chief of Staff sooner, under its morning brief row: nothing yet.
  if (path === `${ORGANIZATION}/check-ins/chk_cos/event-wake-ups`)
    return json({ eventWakeUps: [] });
  const served =
    approvalInboxResponse(url, {}) ??
    answerScheduleLists(url, { method }, {}) ??
    answerBotsList(url, { method }, { visible: [BOT] }) ??
    answerBotAttention(
      url,
      { method },
      { bots: [attentionOf("sales", "Sales")] },
    );
  return served
    ? { status: served.status, body: await served.text() }
    : undefined;
}

let browser: Browser | undefined;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("tasks-list.fixture.tsx");
  const playwright = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await playwright[engine].launch(
    engine === "chromium" ? { channel: "chromium" } : {},
  );
}, 120_000);

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

async function open(
  path: string,
  theme: Theme,
  width: number,
  ready: (page: Page) => Promise<unknown>,
): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width, height: 1000 },
    colorScheme: theme,
    reducedMotion: "reduce",
    timezoneId: DEVICE,
  });
  // The fixture's and these answers' times are made off one stated moment, so the page's Date says
  // that moment, never the real one; its timers run as usual.
  await page.clock.setFixedTime(NOW);
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = route.request().url();
    const at = new URL(url).pathname;
    if (at === "/tasks-list.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, at.split("/").pop() ?? "");
    if (at.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (at.startsWith("/api/")) {
      const served = await answer(url, route.request().method());
      return served
        ? route.fulfill({
            status: served.status,
            contentType: "application/json",
            body: served.body,
          })
        : route.fulfill({ status: 404, json: { detail: "Not found." } });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/tasks-list.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  await ready(page);
  await restyle(page);
  // Styled, the rows lay out again.
  await restyle(page);
  await still(page);
  return page;
}

/** Each element matching `selector` sits inside its `within` ancestor and the window. */
async function outsideOf(page: Page, selector: string, within: string) {
  return page.evaluate(
    ({ selector, within }) =>
      [...document.querySelectorAll(selector)]
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          const box = element.closest(within)?.getBoundingClientRect();
          return (
            rect.right > innerWidth + 0.5 ||
            rect.left < -0.5 ||
            (box
              ? rect.left < box.left - 0.5 || rect.right > box.right + 0.5
              : false)
          );
        })
        .map(
          (element) =>
            element.getAttribute("aria-label") ??
            element.textContent?.trim() ??
            element.tagName,
        ),
    { selector, within },
  );
}

/** Text in `selector` cut short: an ellipsis, or a line hidden. */
async function cut(page: Page, selector: string) {
  return page.evaluate(
    (selector) =>
      [...document.querySelectorAll(selector)]
        .filter(
          (element) =>
            element.scrollWidth > element.clientWidth + 1 ||
            element.scrollHeight > element.clientHeight + 1,
        )
        .map((element) => element.textContent?.trim() ?? ""),
    selector,
  );
}

const themes = shots ? THEMES : (["light"] as const);

describe.skipIf(!asked)("the Tasks list's screens", () => {
  /*
   * The Bots page's Needs you strip is gone: what needs the person is the Needs you sheet, opened
   * from its row at the top of Conversations, over whatever page is open. Read whole at each width:
   * its count and Now badge, what a Bot is stopped on first, then what the Bots found, and no row
   * wider than the sheet.
   */
  for (const width of WIDTHS)
    test(`the Needs you sheet lists what waits, in two groups, and fits at ${width}px`, async () => {
      for (const theme of themes) {
        const page = await open("/bots", theme, width, (page) =>
          page.getByRole("heading", { level: 1, name: "Bots" }).waitFor(),
        );
        try {
          await page.evaluate(() =>
            (window as unknown as { openNeedsYou: () => void }).openNeedsYou(),
          );
          const sheet = page.locator("[data-needs-you-panel]");
          await sheet.waitFor();
          await expectSettled(() => sheet.getByText("1 now").isVisible()).toBe(
            true,
          );
          await expectSettled(() =>
            sheet
              .locator("section")
              .evaluateAll((groups) =>
                groups.map((group) => group.getAttribute("aria-label")),
              ),
          ).toEqual(["Waiting on you", "Found by your Bots"]);
          await expectSettled(() =>
            sheet.locator("[data-slot=task-list-entry]").count(),
          ).toBe(3);
          // No row runs past the sheet's edge, at a phone's width either.
          expect(
            await sheet.evaluate((panel) => {
              const edge = panel.getBoundingClientRect().right;
              return [
                ...panel.querySelectorAll<HTMLElement>(
                  "[data-slot=task-list-entry]",
                ),
              ]
                .filter((row) => row.getBoundingClientRect().right > edge + 0.5)
                .map((row) => row.textContent?.trim() ?? "");
            }),
          ).toEqual([]);
          expect(
            await page.evaluate(
              () =>
                document.documentElement.scrollWidth <=
                document.documentElement.clientWidth,
            ),
          ).toBe(true);
          await shoot(
            page,
            `tasks-list-needs-you-sheet-${engine}-${theme}-${width}`,
          );
        } finally {
          await page.close();
        }
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`the morning brief's row keeps its switch and time on the row at ${width}px`, async () => {
      for (const theme of themes) {
        const page = await open(
          "/chief-of-staff/settings",
          theme,
          width,
          // Unstyled, a switch has no size yet: it is there before it is seen.
          (page) =>
            page
              .getByRole("switch", { name: "Morning brief" })
              .waitFor({ state: "attached" }),
        );
        try {
          await expectSettled(() =>
            page
              .getByRole("switch", { name: "Morning brief" })
              .getAttribute("aria-checked"),
          ).toBe("true");
          await expectSettled(() =>
            page
              .getByRole("combobox", { name: "Morning brief time" })
              .isVisible(),
          ).toBe(true);
          expect(await measured(page)).toEqual({
            sideways: false,
            cut: [],
            dialogInside: true,
          });
          expect(
            await outsideOf(
              page,
              "[data-morning-brief-row] [role=switch], [data-morning-brief-row] [role=combobox]",
              "[data-morning-brief-row]",
            ),
          ).toEqual([]);
          /*
           * FOUND IN THIS TEST'S SCREENSHOTS at 390: the row's own `data-slot` took it out of
           * PageRows' rows, so it sat indented from the row beside it, and its two
           * clamped lines cut "Next: Tomorrow…". It lines up with its neighbours and says it whole.
           */
          const left = (name: string) =>
            page
              .locator("[data-slot=item-title]", { hasText: name })
              .first()
              .evaluate((element) => element.getBoundingClientRect().left);
          expect(
            Math.abs((await left("Morning brief")) - (await left("Schedule"))),
          ).toBeLessThan(1);
          expect(
            await cut(
              page,
              "[data-morning-brief-row] [data-slot=item-description]",
            ),
          ).toEqual([]);
          /*
           * A device on another zone is told so under the row, its two buttons inside the notice and
           * the window, its words whole (people's zones never move on their own any more).
           */
          const notice = page.locator("[data-slot=time-zone-notice]");
          await expectSettled(() => notice.isVisible()).toBe(true);
          expect(
            await outsideOf(
              page,
              "[data-slot=time-zone-notice] button",
              "[data-slot=time-zone-notice]",
            ),
          ).toEqual([]);
          expect(
            await cut(page, "[data-slot=time-zone-notice] [data-slot]"),
          ).toEqual([]);
          await page
            .locator("[data-morning-brief-row]")
            .scrollIntoViewIfNeeded();
          await still(page);
          await shoot(page, `tasks-list-brief-row-${engine}-${theme}-${width}`);
        } finally {
          await page.close();
        }
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`the morning brief's card stacks in a ${width}px window, nothing cut or outside`, async () => {
      for (const theme of themes) {
        const page = await open("/channel/conv_cos", theme, width, (page) =>
          page
            .locator("[data-slot=morning-brief-card][data-state=posted]")
            .waitFor(),
        );
        try {
          const card = page.locator("[data-slot=morning-brief-card]");
          await expectSettled(() =>
            card.getByRole("region", { name: "Needs you" }).isVisible(),
          ).toBe(true);
          await expectSettled(() =>
            card.getByRole("region", { name: "Being handled" }).isVisible(),
          ).toBe(true);
          await expectSettled(() =>
            card
              .getByRole("link", { name: "Open Tasks" })
              .getAttribute("href"),
          ).toBe("/chief-of-staff/tasks");
          // How many more need them than it names, read whole on the line with Open Tasks.
          const more = card.locator("[data-slot=morning-brief-more]");
          await expectSettled(() => more.textContent()).toBe("8 more need you");
          expect(
            await cut(
              page,
              "[data-slot=morning-brief-card] [data-slot=morning-brief-more]",
            ),
          ).toEqual([]);
          // Done since the brief: under Done, out of the Needs you count, saying so, offering nothing.
          await expectSettled(() =>
            card
              .getByRole("region", { name: "Needs you" })
              .locator("h3 span")
              .textContent(),
          ).toBe("3");
          // The task its Bot waits on the person for: under Needs you, saying what it asks now, and
          // opening where it is answered.
          const asked = card
            .getByRole("region", { name: "Needs you" })
            .locator("[data-entry='task:5']");
          await expectSettled(() => asked.getAttribute("data-current")).toBe(
            "question:6",
          );
          await expectSettled(() =>
            asked.getByRole("link", { name: "Open" }).getAttribute("href"),
          ).toBe("/channel/conv_forecast");
          const done = card
            .getByRole("region", { name: "Done" })
            .locator("[data-entry='item:3']");
          await expectSettled(() => done.getAttribute("data-state")).toBe(
            "done",
          );
          await expectSettled(() =>
            done.locator("a[href], button").count(),
          ).toBe(0);
          expect(await measured(page)).toEqual({
            sideways: false,
            cut: [],
            dialogInside: true,
          });
          expect(
            await outsideOf(
              page,
              "[data-slot=morning-brief-card] a, [data-slot=morning-brief-card] button, [data-slot=morning-brief-card] [data-slot=badge]",
              "[data-slot=morning-brief-card]",
            ),
          ).toEqual([]);
          // Every title and every drafted step is read whole: they wrap, never cut.
          expect(
            await cut(page, "[data-slot=morning-brief-card] [data-entry] p"),
          ).toEqual([]);
          await shoot(
            page,
            `tasks-list-brief-card-${engine}-${theme}-${width}`,
          );
        } finally {
          await page.close();
        }
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`a look's card stacks in a ${width}px window, nothing cut or outside`, async () => {
      for (const theme of themes) {
        const page = await open(
          "/channel/conv_cos_look",
          theme,
          width,
          (page) =>
            page.locator("[data-slot=look-card][data-state=posted]").waitFor(),
        );
        try {
          const card = page.locator("[data-slot=look-card]");
          // What it raised, each as it stands on the list now: one a Bot took on is Being handled.
          const needsYou = card.getByRole("region", { name: "Needs you" });
          await expectSettled(() =>
            needsYou.locator("[data-entry]").count(),
          ).toBe(2);
          await expectSettled(() =>
            card
              .getByRole("region", { name: "Being handled" })
              .locator("[data-entry='task:4']")
              .count(),
          ).toBe(1);
          await expectSettled(() =>
            card
              .getByRole("link", { name: "Open Tasks" })
              .getAttribute("href"),
          ).toBe("/chief-of-staff/tasks");
          expect(await measured(page)).toEqual({
            sideways: false,
            cut: [],
            dialogInside: true,
          });
          expect(
            await outsideOf(
              page,
              "[data-slot=look-card] a, [data-slot=look-card] button, [data-slot=look-card] [data-slot=badge]",
              "[data-slot=look-card]",
            ),
          ).toEqual([]);
          expect(
            await cut(page, "[data-slot=look-card] [data-entry] p"),
          ).toEqual([]);
          await shoot(page, `tasks-list-look-card-${engine}-${theme}-${width}`);
        } finally {
          await page.close();
        }
      }
    }, 60_000);
});
