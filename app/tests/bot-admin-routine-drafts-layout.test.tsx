import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import {
  getDraftBotRoutineResponseMock,
  getGetBotRoutineTestResponseMock,
  getTestBotRoutineResponseMock,
  getUpdateBotRoutineResponseMock,
} from "@/lib/api/generated/bot-routine-drafts/bot-routine-drafts.msw";
import {
  getCreateBotRoutineTriggerResponseMock,
  getListBotRoutineEventsResponseMock,
} from "@/lib/api/generated/bot-routine-events/bot-routine-events.msw";
import { getListBotRoutinesAndTriggersResponseMock } from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers.msw";
import type { BotRoutineDetail } from "@/lib/api/generated/model";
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
  EVENT_CALLS,
  ONLY_IF_CALLS,
  WITH_ONLY_IF,
  waitingRequests,
} from "./settings-tool-cards-build-bot-routine.calls";

/**
 * Bot Admin's routine drafts on Routines & triggers, and `build_bot_routine`'s cards in a
 * conversation, hold their layout in light and dark, wide and at a phone's width, in Chromium and
 * WebKit: a routine drafted from the box (open, with its draft note, Test and Posts in's Change), the
 * warning before a test, the test's result, the Posts in menu with one conversation per event picked,
 * More triggers with the Bot's apps and their events (and an app not connected yet), a routine made
 * from Gmail's new email and its test, its Only if being set and then saved, and the cards (an
 * Only if change among them). Nothing scrolls sideways, no control is cut off, no row's words run under its
 * controls, and every card stays inside the conversation's column.
 *
 * Drawn in a real browser (bot-admin-routine-drafts.fixture.tsx).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-admin-routine-drafts-layout.test.tsx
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
const READING = getDraftBotRoutineResponseMock();
const DRAFTED = READING.routine as BotRoutineDetail;
const NAME = DRAFTED.item.name;
const FROM_EVENT = getCreateBotRoutineTriggerResponseMock()
  .routine as BotRoutineDetail;

/** What the API answers, as a server that keeps what it was told: once drafted, it's listed. */
function server() {
  let drafted = false;
  let triggered = false;
  let onlyIf = false;
  return (method: string, path: string): unknown => {
    if (path === `${BOTS}/sales-desk/routine-events`)
      return getListBotRoutineEventsResponseMock();
    if (path === `${BOTS}/sales-desk/routine-triggers` && method === "POST") {
      triggered = true;
      return { routine: FROM_EVENT };
    }
    if (path === `${BOTS}/sales-desk/routines/${FROM_EVENT.item.id}`) {
      if (method === "PATCH") onlyIf = true;
      return { routine: onlyIf ? WITH_ONLY_IF : FROM_EVENT };
    }
    if (triggered && path === `${BOTS}/sales-desk/routines-and-triggers`) {
      const page = getListBotRoutinesAndTriggersResponseMock();
      return { ...page, items: [FROM_EVENT.item, ...page.items] };
    }
    if (path === `${ORGANIZATION}/deployment`)
      return { ...deploymentBody({ generativeUi: true }), botAdmin: true };
    if (path === `${ORGANIZATION}/people/me`)
      return {
        person: personBody({
          id: "user_7b2c",
          name: "Maya Chen",
          email: "maya.chen@northwind.example",
          role: "admin" as never,
        }),
        openbotVersion: "v1.4.0",
      };
    if (path === `${BOTS}/sales-desk/routines-and-triggers`) {
      const page = getListBotRoutinesAndTriggersResponseMock();
      return {
        ...page,
        items: drafted ? [DRAFTED.item, ...page.items] : page.items,
      };
    }
    if (path === `${BOTS}/sales-desk/routines/drafts` && method === "POST") {
      drafted = true;
      return READING;
    }
    if (path.match(/\/routines-and-triggers\/[^/]+\/[^/]+\/runs$/))
      return { runs: [], nextCursor: null };
    if (path.endsWith("/tests") && method === "POST")
      return getTestBotRoutineResponseMock();
    if (path.match(/\/routines\/[^/]+\/tests\/[^/]+$/)) {
      const ended = getGetBotRoutineTestResponseMock().test;
      return {
        test: {
          ...ended,
          finishedAt: new Date().toISOString(),
          ...(triggered
            ? {
                input:
                  "Used your newest Gmail item: Email from Jane Doe: Q3 pricing.",
              }
            : {}),
        },
      };
    }
    if (path === `${BOTS}/sales-desk/routines/${DRAFTED.item.id}`)
      return method === "PATCH"
        ? getUpdateBotRoutineResponseMock()
        : { routine: DRAFTED };
    return undefined;
  };
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("bot-admin-routine-drafts.fixture.tsx");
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

/** Describe a routine in the box and press Create; resolves once it is listed, open. */
async function draft(page: Page) {
  await page
    .getByRole("textbox", { name: "Describe a routine or trigger" })
    .fill("Every weekday at 9, summarize deals that changed overnight");
  await page.getByRole("button", { name: "Create" }).click();
  await page.locator("[data-draft-note]").first().waitFor();
  await page
    .getByRole("button", { name: `Change where ${NAME} posts` })
    .waitFor();
}

/** The drafted routine's own Test: every routine on the list has one. */
const testOf = (page: Page) =>
  page
    .locator("[data-item-draft]")
    .getByRole("button", { name: "Test", exact: true });

/** Opens More triggers; resolves once the Bot's apps are listed. */
async function openPicker(page: Page) {
  await page.getByRole("button", { name: "More triggers" }).click();
  await page.getByRole("tablist", { name: "Connected services" }).waitFor();
}

/** Picks Gmail's new email from More triggers; resolves once the routine is listed, open. */
async function pickNewEmail(page: Page) {
  await openPicker(page);
  // Pressed in the page: the popup's stylesheet is added once the screen is ready.
  await page
    .locator("[data-event-type=GMAIL_NEW_GMAIL_MESSAGE]")
    .dispatchEvent("click");
  await page.locator("[data-starts=app-event]").waitFor();
}

const SCREENS: Screen[] = [
  {
    name: "routine-drafts-drafted",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: draft,
  },
  {
    name: "routine-drafts-test-warning",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: async (page) => {
      await draft(page);
      await testOf(page).click();
      await page.getByRole("dialog").waitFor();
    },
  },
  {
    name: "routine-drafts-test-result",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: async (page) => {
      await draft(page);
      await testOf(page).click();
      // Pressed in the page: unstyled until it is ready, the dialog's backdrop has no size to step around.
      await page.locator("[data-writes=simulated]").dispatchEvent("click");
      await page.locator("[data-test-status=succeeded]").waitFor();
    },
  },
  {
    name: "routine-drafts-posts-in",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: async (page) => {
      await draft(page);
      await page
        .getByRole("button", { name: `Change where ${NAME} posts` })
        .click();
      // By its words, as a person presses it: the page's stylesheet is added once it is ready.
      await page.getByText("One conversation per event").click();
      await page.getByRole("textbox", { name: "Event key" }).fill("{deal.id}");
    },
  },
  {
    name: "routine-triggers-picker",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: openPicker,
  },
  {
    name: "routine-triggers-picker-not-connected",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: async (page) => {
      await openPicker(page);
      await page.locator("[role=tab][data-app-id=hubspot]").click();
      await page.locator("[data-events-note]").waitFor();
    },
  },
  {
    name: "routine-triggers-drafted",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: pickNewEmail,
  },
  {
    name: "routine-triggers-test-result",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: async (page) => {
      await pickNewEmail(page);
      await testOf(page).click();
      await page.locator("[data-writes=simulated]").dispatchEvent("click");
      await page.locator("[data-test-status=succeeded]").waitFor();
    },
  },
  {
    name: "routine-triggers-only-if",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: async (page) => {
      await pickNewEmail(page);
      await page.locator("[data-only-if-change]").dispatchEvent("click");
      await page.locator("[data-only-if-form]").waitFor();
      await page
        .getByRole("textbox", { name: "Field of rule 1" })
        .fill("sender.email");
      await page
        .getByRole("textbox", { name: "Value of rule 1" })
        .fill("legal@acme.example");
      await page.getByRole("button", { name: "Add rule" }).click();
    },
  },
  {
    name: "routine-triggers-only-if-saved",
    path: "/bots/sales-desk/routines-and-triggers",
    ready: async (page) => {
      await pickNewEmail(page);
      await page.locator("[data-only-if-change]").dispatchEvent("click");
      await page.locator("[data-only-if-form]").waitFor();
      await page
        .getByRole("textbox", { name: "Field of rule 1" })
        .fill("subject");
      await page
        .getByRole("textbox", { name: "Value of rule 1" })
        .fill("redline");
      await page
        .locator("[data-only-if-form] button[type=submit]")
        .dispatchEvent("click");
      await page.locator("[data-checked-by=rule]").waitFor();
    },
  },
  {
    name: "routine-triggers-cards",
    path: "/conversation/build-bot-routine-events",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .first()
        .waitFor();
      await page.locator("[data-row=built-bot-routine]").first().waitFor();
      await page.locator("[data-row=routine-event-app]").first().waitFor();
    },
  },
  {
    name: "routine-only-if-cards",
    path: "/conversation/build-bot-routine-only-if",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .first()
        .waitFor();
      await page.locator("[data-only-if]").first().waitFor();
    },
  },
  {
    name: "routine-drafts-cards",
    path: "/conversation/build-bot-routine",
    ready: async (page) => {
      await page
        .getByRole("region", { name: "Waiting for your approval" })
        .first()
        .waitFor();
      await page.locator("[data-test-status=succeeded]").first().waitFor();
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
  const answer = server();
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
      const body = answer(route.request().method(), path);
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
  // The stylesheet first, built from every class the screen can draw, so each step is styled.
  const key = `${screen.name}-${window.width}`;
  await screen.ready(page);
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
    /*
     * A badge holds the server's words, of any length, and clips what doesn't fit: found at 390px,
     * "A new conversation for each event, titled from the event" was cut off at the card's edge.
     */
    const clipped = [...document.querySelectorAll("[data-slot=badge]")]
      .filter(shown)
      .filter((badge) => {
        if (badge.scrollWidth > badge.clientWidth + 1) return true;
        // Or wider than the row it sits in, which cuts it off at its edge.
        const row = badge.parentElement?.closest("[data-slot=item]");
        if (!row) return false;
        return (
          badge.getBoundingClientRect().right >
          row.getBoundingClientRect().right + 0.5
        );
      })
      .map((badge) => badge.textContent?.trim() ?? "badge");
    return {
      sideways:
        document.documentElement.scrollWidth > innerWidth ||
        document.body.scrollWidth > innerWidth,
      cut,
      overlapping,
      outside,
      clipped,
    };
  });
}

describe.skipIf(!asked)("Bot Admin's routine drafts, and their card", () => {
  for (const screen of SCREENS)
    for (const engine of engines)
      for (const theme of THEMES)
        for (const size of [WIDE, PHONE])
          test(`${screen.name} in ${engine}, ${theme}, ${size.width}px`, async () => {
            const page = await open(screen, engine, theme, {
              ...size,
              // The conversation scrolls inside its own column, so it gets a window tall enough for every card.
              height: screen.name.endsWith("-cards") ? 4200 : 1800,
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
                clipped: [],
              });
              const drawn = {
                "routine-drafts-cards": CALLS,
                "routine-triggers-cards": EVENT_CALLS,
                "routine-only-if-cards": ONLY_IF_CALLS,
              }[screen.name];
              if (drawn)
                await expectSettled(() =>
                  page.locator("[data-settings-card]").count(),
                ).toBe(drawn.filter((call) => call.state !== "waiting").length);
            } finally {
              await page.close();
            }
          }, 60_000);
});
