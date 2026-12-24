import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { getListBotRoutinesAndTriggersResponseMock } from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers.msw";
import type {
  BotRoutineOrTrigger,
  BotRoutineOrTriggerRun,
} from "@/lib/api/generated/model";
import { personBody } from "./accounts-api";
import { deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import {
  bundle,
  ORIGIN,
  PHONE,
  packageDir,
  stylesheet,
  THEMES,
  WIDE,
} from "./artifacts-screens.harness";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import {
  CALLS,
  waitingRequests,
} from "./settings-tool-cards-bot-routines.calls";

/**
 * Bot Admin's Routines & triggers list, and `manage_bot_routines`'s cards in a conversation, hold
 * their layout in light and dark, wide and at a phone's width, in Chromium and WebKit: nothing
 * scrolls sideways, no control is cut off, no row's words run under its switch, and every card stays
 * inside the conversation's column. The list holds every kind of item, a long name, a failed run and
 * a skipped one, a completed goal, and two rows opened to their details and run history.
 *
 * Drawn in a real browser (bot-admin-routines.fixture.tsx).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-admin-routines-layout.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each screen is saved as <name>-<engine>-<theme>-<width>.png.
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

const ORGANIZATION = "/api/v2/organizations/default";
const BOTS = `${ORGANIZATION}/bots`;

const [ROUTINE, GOAL, WEBHOOK] =
  getListBotRoutinesAndTriggersResponseMock().items;

const DANA = { id: "dana", name: "Dana Whitfield" };
const later = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString();
const earlier = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();

/** Every kind of item a Bot can have, as the server answers them. */
const ITEMS: BotRoutineOrTrigger[] = [
  ROUTINE as BotRoutineOrTrigger,
  {
    ...(ROUTINE as BotRoutineOrTrigger),
    id: "routine-forecast",
    name: "Friday forecast for the regional sales leads and their managers, with the pipeline by stage",
    when: "Every Friday at 4:00 PM",
    does: "Write the forecast for the week ahead, by region, with what changed since last Friday.",
    createdBy: { id: "user_raj", name: "Raj Patel" },
    lastRun: {
      status: "failed",
      at: earlier(4),
      why: "Gmail needs reconnecting.",
    },
    nextRunAt: later(3),
  },
  GOAL as BotRoutineOrTrigger,
  WEBHOOK as BotRoutineOrTrigger,
  {
    id: "trigger-github",
    kind: "trigger",
    name: "GitHub",
    state: "on",
    source: { id: "github", name: "GitHub" },
    when: "A pull request is opened in acme/storefront",
    onlyIf: "It touches the checkout",
    does: null,
    partOf: {
      kind: "goal",
      id: GOAL?.id ?? "goal",
      name: GOAL?.name ?? "Goal",
    },
    createdBy: { id: "user_7b2c", name: "Maya Chen" },
    postsIn: { conversationId: null, title: null, newEachRun: false },
    lastRun: {
      status: "skipped",
      at: earlier(5),
      why: "The condition was no.",
    },
    nextRunAt: null,
    canResume: true,
  },
  {
    id: "check-in-inbox",
    kind: "check_in",
    name: "Inbox watch",
    state: "on",
    source: null,
    when: "Every 2 hours on weekdays",
    onlyIf: null,
    does: "Look for customer emails that need an answer today.",
    partOf: null,
    createdBy: DANA,
    postsIn: {
      conversationId: "conversation-dana",
      title: "Dana and Sales desk",
      newEachRun: false,
    },
    lastRun: { status: "succeeded", at: earlier(1), why: null },
    nextRunAt: later(1),
    canResume: true,
  },
  {
    id: "wake-gmail",
    kind: "event_wake_up",
    name: "A new email arrives in Gmail",
    state: "on",
    source: { id: "gmail", name: "Gmail" },
    when: "A new email arrives in Gmail",
    onlyIf: "It's from a customer",
    does: null,
    partOf: { kind: "check_in", id: "check-in-inbox", name: "Inbox watch" },
    createdBy: DANA,
    postsIn: {
      conversationId: "conversation-dana",
      title: "Dana and Sales desk",
      newEachRun: false,
    },
    lastRun: null,
    nextRunAt: null,
    canResume: true,
  },
  {
    ...(GOAL as BotRoutineOrTrigger),
    id: "goal-renewals",
    name: "Close the Q4 renewals",
    state: "completed",
    canResume: false,
    lastRun: { status: "succeeded", at: earlier(9), why: null },
  },
];

/**
 * Each item's own history, by the id in the address it is read at, so the screenshot shows two open
 * rows with two different histories: between them every way a run can end.
 */
const RUNS: Record<string, BotRoutineOrTriggerRun[]> = {
  "routine-forecast": [
    {
      id: "run-waiting",
      status: "waiting",
      startedAt: earlier(0.1),
      finishedAt: null,
      why: "Waiting for Raj Patel to approve sending the forecast.",
      source: "schedule",
    },
    {
      id: "run-failed",
      status: "failed",
      startedAt: earlier(4),
      finishedAt: earlier(4),
      why: "Gmail needs reconnecting.",
      source: "schedule",
    },
    {
      id: "run-forecast-done",
      status: "succeeded",
      startedAt: earlier(11),
      finishedAt: earlier(11),
      why: null,
      source: "schedule",
    },
  ],
  "trigger-github": [
    {
      id: "run-skipped",
      status: "skipped",
      startedAt: earlier(5),
      finishedAt: earlier(5),
      why: "The pull request didn't touch the checkout.",
      source: "event",
    },
    {
      id: "run-stopped",
      status: "stopped",
      startedAt: earlier(6),
      finishedAt: earlier(6),
      why: "Maya Chen stopped it.",
      source: "event",
    },
    {
      id: "run-github-done",
      status: "succeeded",
      startedAt: earlier(8),
      finishedAt: earlier(8),
      why: null,
      source: "event",
    },
  ],
};

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string): unknown {
  if (path === `${ORGANIZATION}/deployment`)
    return deploymentBody({ generativeUi: true });
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({
        ...DANA,
        email: "dana.whitfield@northwind.example",
        role: "admin" as never,
      }),
      openbotVersion: "v1.4.0",
    };
  if (path === `${BOTS}/sales-desk/routines-and-triggers`)
    return { items: ITEMS, nextCursor: null };
  if (path === `${BOTS}/quiet/routines-and-triggers`)
    return { items: [], nextCursor: null };
  // `.../routines-and-triggers/<kind>/<id>/runs`: an item with no history here has none.
  const runs = path.match(
    new RegExp(`^${BOTS}/sales-desk/routines-and-triggers/[^/]+/([^/]+)/runs$`),
  );
  if (runs) return { runs: RUNS[runs[1] as string] ?? [], nextCursor: null };
  return undefined;
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("bot-admin-routines.fixture.tsx");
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

type Screen = {
  name: string;
  path: string;
  ready: (page: Page) => Promise<unknown>;
};

const SCREENS: Screen[] = [
  {
    name: "bot-admin-routines",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: async (page) => {
      await page.getByText("Monday pipeline review").waitFor();
      // Two rows opened, a routine whose last run failed and a trigger whose last run was skipped, each
      // showing its own history and not the other's.
      for (const [name, own, other] of [
        [
          "Friday forecast for the regional sales leads and their managers, with the pipeline by stage",
          "Gmail needs reconnecting.",
          "The pull request didn't touch the checkout.",
        ],
        [
          "GitHub",
          "The pull request didn't touch the checkout.",
          "Gmail needs reconnecting.",
        ],
      ] as const) {
        await page
          .getByRole("button", { name: `Show details for ${name}` })
          .click();
        const history = page.getByRole("region", {
          name: `Run history of ${name}`,
        });
        await history.getByText(own).waitFor();
        await expectSettled(() => history.getByText(other).count()).toBe(0);
      }
    },
  },
  {
    name: "bot-admin-routines-empty",
    path: "/bots/quiet/routines-and-triggers",
    ready: (page) => page.getByText("Nothing yet").waitFor(),
  },
  {
    name: "bot-admin-routines-cards",
    path: "/conversation/bot-routines",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .first()
        .waitFor();
      await page.getByText("Run history").first().waitFor();
    },
  },
];

const css = new Map<string, string>();

async function open(
  screen: Screen,
  engine: string,
  theme: (typeof THEMES)[number],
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
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const approvals = approvalInboxResponse(path, {
        requests: waitingRequests(),
      });
      if (approvals)
        return route.fulfill({
          contentType: "application/json",
          body: await approvals.text(),
        });
      const body = answer(path);
      return body === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json: body });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${screen.path}`);
  await screen.ready(page);
  const key = `${screen.name}-${window.width}`;
  let sheet = css.get(key);
  if (!sheet) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    sheet = await stylesheet([...new Set(classes)]);
    css.set(key, sheet);
  }
  await page.addStyleTag({ content: sheet });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What a person would see wrong: sideways scroll, a control cut off, words under a row's controls, or a card spilling out of the conversation's column. */
async function measured(page: Page) {
  return page.evaluate(() => {
    const inside = (rect: DOMRect) =>
      rect.left >= -0.5 && rect.right <= innerWidth + 0.5;
    const shown = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const cut = [...document.querySelectorAll("button, a, input")]
      .filter(shown)
      .filter((control) => !control.matches("input[aria-hidden=true]"))
      .filter((control) => !inside(control.getBoundingClientRect()))
      .map((control) => control.textContent?.trim() || control.tagName);
    const overlapping: string[] = [];
    for (const row of document.querySelectorAll("[data-slot=item]")) {
      if (!shown(row)) continue;
      const title = row.querySelector("[data-slot=item-title]");
      const actions = row.querySelector("[data-slot=item-actions]");
      if (!title || !actions) continue;
      const words = title.getBoundingClientRect();
      const buttons = actions.getBoundingClientRect();
      if (buttons.width === 0) continue;
      const apart =
        words.right <= buttons.left + 0.5 ||
        buttons.right <= words.left + 0.5 ||
        words.bottom <= buttons.top + 0.5 ||
        buttons.bottom <= words.top + 0.5;
      if (!apart) overlapping.push(title.textContent?.trim() ?? "");
    }
    const outside = [
      ...document.querySelectorAll("[data-settings-card]"),
    ].flatMap((card) => {
      const column = card.closest("[data-transcript-column]");
      if (!column) return [card.textContent?.trim().slice(0, 40) ?? "card"];
      const box = column.getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      return rect.left < box.left - 0.5 || rect.right > box.right + 0.5
        ? [card.textContent?.trim().slice(0, 40) ?? "card"]
        : [];
    });
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      outside,
    };
  });
}

describe.skipIf(!asked)("Bot Admin's Routines & triggers, and its card", () => {
  for (const screen of SCREENS)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${screen.name} in ${engine}, ${theme}, ${size.width}px`, async () => {
            const page = await open(screen, engine, theme, {
              ...size,
              height: 3200,
            });
            try {
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await page.screenshot({
                  fullPage: true,
                  path: join(
                    shots,
                    `${screen.name}-${engine}-${theme}-${size.width}.png`,
                  ),
                });
              }
              expect(await measured(page)).toEqual({
                sideways: false,
                cut: [],
                overlapping: [],
                outside: [],
              });
              if (screen.name === "bot-admin-routines-cards")
                await expectSettled(() =>
                  page.locator("[data-settings-card]").count(),
                ).toBe(CALLS.filter((call) => call.state !== "waiting").length);
            } finally {
              await page.close();
            }
          }, 60_000);
});
