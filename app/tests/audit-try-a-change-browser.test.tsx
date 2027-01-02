import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { WhatIfAction } from "@openbot/shared/what-if";
import type { Page, Request } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import {
  asked,
  engines,
  FakeServer,
  open,
  shoot,
  start,
  stop,
  style,
} from "./organization-notices-browser";
import type { ServedOrganization } from "./organizations-served";
import { test } from "./renderer-crash";
import answers from "./what-if.fixture.json";

/**
 * "Try a change" on Admin → Activity's "Why?" opens What would happen started from the action it was
 * opened on, in the real screens in a real browser, Chromium and WebKit.
 *
 * Reported on OpenBot 1.2.12 (2026-12-07): open Why? on one action and
 * close it, open Why? on a second and close it, reopen the first and press Try a change. What would
 * happen opened blank, "Bot: Choose" and "Runs as: Choose". Each Why? kept the action for Try a change
 * in the tab when it first loaded, in one place, so the second row's took the first's place and the
 * first row's link named an action the tab no longer had.
 *
 * This OpenBot pages its Bots: the vocabulary lists none, and the first page of Bots names neither
 * action's Bot, so the page starts from what the hand-over carries or from nothing.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/audit-try-a-change-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each step is saved as audit-try-a-change-<step>-<engine>-1440-light.png.
 */
const LOOK = { width: 1440, height: 900, theme: "light" } as const;

const EMAIL = answers.event;
const EMAIL_ACTION = answers.explained.action as WhatIfAction;

/** A command Research ran on its computer for Casey, which every control let through. */
const COMMAND = {
  id: "5b0e7c52-2f1d-4a8e-9a43-0c6d1e2f3a4b",
  actorUserId: "whatif-casey",
  initiatorKind: "person",
  initiatorId: null,
  eventType: "computer.action_allowed",
  targetType: "agent",
  targetId: "whatif-research",
  payload: {
    bot: "whatif-research",
    actor: "whatif-casey",
    action: "computer_run_command",
    command: "ls /tmp/reports",
  },
  createdAt: "2026-11-10T00:58:12.000Z",
};
const COMMAND_ACTION: WhatIfAction = {
  bot: "whatif-research",
  person: "whatif-casey",
  group: "",
  initiator: "person",
  surface: "computer",
  app: "",
  tool: "",
  intent: "run_command",
  host: "",
  label: "",
  command: "ls /tmp/reports",
  file: "",
};
const ALLOWED = {
  outcome: "allowed",
  decidedBy: null,
  headline: "Allowed. Every control lets it through.",
  layers: [
    {
      id: "capabilities",
      title: "Permissions",
      verdict: "allows",
      summary: '"Use Bots" and "Cloud computer use" are on for Casey Moore.',
      page: "/admin/permissions",
      decides: false,
      unreached: false,
    },
    {
      id: "boundaries",
      title: "Boundaries",
      verdict: "allows",
      summary: "No boundary stops it.",
      page: "/admin/boundaries",
      decides: false,
      unreached: false,
    },
  ],
  notApplicable: ["App grants", "App allowlist"],
  notChecked: ["What the person already answered in that conversation."],
};
const COMMAND_EXPLAINED = {
  action: COMMAND_ACTION,
  labels: { bot: "Research", person: "Casey Moore" },
  result: ALLOWED,
  recorded: {
    outcome: "allowed",
    layer: null,
    summary: "Every control let it through.",
  },
};

/** The Bots on the picker's first page: fifty others, so neither action's Bot is loaded. */
const OTHERS = Array.from({ length: 50 }, (_, index) => ({
  id: `whatif-other-${index}`,
  name: `Helper ${String(index + 1).padStart(2, "0")}`,
  owner: null,
}));
const BOTS = [
  {
    id: "whatif-sales",
    name: "Sales",
    owner: { id: "whatif-sam", name: "Sam Lee", email: "sam@whatif.test" },
  },
  {
    id: "whatif-research",
    name: "Research",
    owner: {
      id: "whatif-casey",
      name: "Casey Moore",
      email: "casey@whatif.test",
    },
  },
];

/** OpenBot's Activity and what-if answers, for an OpenBot that pages its Bots and people. */
class ActivityServer extends FakeServer {
  checked: unknown[] = [];
  missed: string[] = [];
  /** The admin's organization, the one the fixture works in ("default"), as the server lists it. */
  override active = "default";
  override organizations(): ServedOrganization[] {
    return [
      { id: "default", slug: "default", name: "Northwind", role: "admin" },
    ];
  }

  override answer(request: Request) {
    const url = new URL(request.url());
    const rest = url.pathname.match(
      /^\/api\/v2\/organizations\/[^/]+(\/.*)$/,
    )?.[1];
    if (rest === "/audit-events")
      return {
        status: 200,
        json: { auditEvents: [COMMAND, EMAIL], nextCursor: null },
      };
    if (rest === `/what-if/explanations/${EMAIL.id}`)
      return { status: 200, json: answers.explained };
    if (rest === `/what-if/explanations/${COMMAND.id}`)
      return { status: 200, json: COMMAND_EXPLAINED };
    if (rest === "/what-if/vocabulary")
      return {
        status: 200,
        json: { ...answers.vocabulary, bots: [], people: [] },
      };
    if (rest === "/what-if/vocabulary/bots") {
      const id = url.searchParams.get("id");
      return {
        status: 200,
        json: id
          ? { bots: BOTS.filter((bot) => bot.id === id), nextCursor: null }
          : { bots: OTHERS, nextCursor: "page-2" },
      };
    }
    if (rest === "/what-if/check" && request.method() === "POST") {
      const asked = request.postDataJSON() as { action: WhatIfAction };
      this.checked.push(asked);
      return {
        status: 200,
        json:
          asked.action.surface === "computer"
            ? { ...COMMAND_EXPLAINED, recorded: undefined }
            : answers.checked,
      };
    }
    const answered = super.answer(request);
    if (answered.status === 404) this.missed.push(url.pathname);
    return answered;
  }
}

const dialogOf = (page: Page) =>
  page.getByRole("dialog").filter({ hasText: "Why did this happen?" });
const tryLink = (page: Page) =>
  dialogOf(page)
    .locator('a[href^="/admin/what-if"]')
    .filter({ hasText: "Try a change" });

/** "Why?" on the row for `eventId` opened, its answer read, and closed with Done. */
async function whyThenDone(page: Page, eventId: string) {
  await page.locator(`[data-why="${eventId}"]`).click();
  await tryLink(page).waitFor();
  // The dialog's own classes, which the page had not drawn before it opened.
  await style(page);
  await dialogOf(page).getByRole("button", { name: "Done" }).click();
  await dialogOf(page).waitFor({ state: "hidden" });
}

/** "Why?" on the row for `eventId` opened, then Try a change pressed. */
async function tryAChange(page: Page, eventId: string) {
  await page.locator(`[data-why="${eventId}"]`).click();
  await tryLink(page).waitFor();
  await style(page);
  await tryLink(page).click();
  await page.waitForURL("**/admin/what-if?**");
  await page.getByRole("heading", { name: "What would happen" }).waitFor();
}

const chip = (page: Page, name: string) =>
  page.locator(`[data-what-if-chip="${name}"]`);

/** What would happen started from `action`: its Bot and person named, and Check asks about it. */
async function startsFrom(
  page: Page,
  server: ActivityServer,
  action: WhatIfAction,
  bot: string,
  person: string,
) {
  // Given the time to read what it needs; then what the chips say is the answer, whatever it is.
  // clock: a look for something that may not come, so it stops looking after this long.
  await chip(page, "bot")
    .filter({ hasText: bot })
    .waitFor({ timeout: 10_000 })
    .catch(() => undefined);
  await expectSettled(() => chip(page, "bot").innerText()).toContain(bot);
  await expectSettled(() => chip(page, "person").innerText()).toContain(person);
  await expectSettled(() =>
    page.getByText("Something went wrong").count(),
  ).toBe(0);
  await style(page);
  const before = server.checked.length;
  await page.getByRole("button", { name: "Check" }).click();
  await page.getByText("What happens", { exact: true }).waitFor();
  expect(server.checked.slice(before)).toEqual([{ action }]);
}

beforeAll(async () => {
  if (asked) await start("audit-try-a-change.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await stop();
});

describe.skipIf(!asked)("Activity's Try a change", () => {
  for (const engine of engines) {
    test(`starts from the action it was opened on, after Why? on another row, in ${engine}`, async () => {
      for (const [first, second, action, bot, person] of [
        [EMAIL.id, COMMAND.id, EMAIL_ACTION, "Sales", "Sam Lee"],
        [COMMAND.id, EMAIL.id, COMMAND_ACTION, "Research", "Casey Moore"],
      ] as const) {
        const server = new ActivityServer();
        const page = await open(engine, LOOK, server, "/admin/audit");
        try {
          await page.locator(`[data-why="${first}"]`).waitFor();
          await whyThenDone(page, first);
          await whyThenDone(page, second);
          await tryAChange(page, first);
          await startsFrom(page, server, action, bot, person);
          await shoot(page, "audit-try-a-change", `after-${bot}`, engine, LOOK);
        } finally {
          await page.close();
        }
      }
    }, 60_000);

    test(`an earlier Try a change's address, opened again in the tab, starts from its own action, in ${engine}`, async () => {
      const server = new ActivityServer();
      const page = await open(engine, LOOK, server, "/admin/audit");
      try {
        await page.locator(`[data-why="${EMAIL.id}"]`).waitFor();
        await tryAChange(page, EMAIL.id);
        await startsFrom(page, server, EMAIL_ACTION, "Sales", "Sam Lee");
        const earlier = page.url();
        await page.goBack();
        await page.locator(`[data-why="${COMMAND.id}"]`).waitFor();
        await tryAChange(page, COMMAND.id);
        await startsFrom(
          page,
          server,
          COMMAND_ACTION,
          "Research",
          "Casey Moore",
        );
        await page.goto(earlier);
        await page
          .getByRole("heading", { name: "What would happen" })
          .waitFor();
        await startsFrom(page, server, EMAIL_ACTION, "Sales", "Sam Lee");
      } finally {
        await page.close();
      }
    }, 60_000);

    test(`starts from the action on a first open, for an app call and a command, in ${engine}`, async () => {
      for (const [eventId, action, bot, person] of [
        [EMAIL.id, EMAIL_ACTION, "Sales", "Sam Lee"],
        [COMMAND.id, COMMAND_ACTION, "Research", "Casey Moore"],
      ] as const) {
        const server = new ActivityServer();
        const page = await open(engine, LOOK, server, "/admin/audit");
        try {
          await page.locator(`[data-why="${eventId}"]`).waitFor();
          await tryAChange(page, eventId);
          await startsFrom(page, server, action, bot, person);
          await shoot(page, "audit-try-a-change", `first-${bot}`, engine, LOOK);
        } finally {
          await page.close();
        }
      }
    }, 60_000);
  }
});
