import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { ModelCatalogue } from "@/lib/models/queries";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  APPROVAL_SETTINGS_PATH,
  approvalInboxResponse,
  approvalWriteResponse,
  SkipApprovalsServer,
  type TestInbox,
} from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  box,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { answerGroupRead } from "./conversations-api";
import {
  catalogueBody,
  catalogueView,
  modelChoiceConversation,
} from "./models-api";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * SKIP APPROVALS, ON EVERY SCREEN IT IS ON, IN A REAL BROWSER.
 *
 * A person asked for a way to let Bots work without stopping for each approval. It is chosen in a
 * conversation's message box or for one Bot, and an admin can turn it off for everybody. What must
 * hold on the screen:
 *
 * - while a Bot acts without asking, the conversation says so, with one press to turn it off, and
 *   nothing hides it;
 * - the screen never says it is off while the server still has it on, nor on while it is off;
 * - picked on Home, it is saved before the first message runs, and not at all when nobody picked it;
 * - where an admin turned it off, or the server doesn't have it, nobody is offered it.
 *
 * Home, the conversation, the group, the Bot's page, Settings and Admin are the app's own; the
 * server answers as the API, the runtime and the thread's gateway do.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/skip-approvals-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved, before (a server without it) and after, in light
 * and in dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const BOT_ID = "general-assistant";
const THREAD = "launch-thread";
const GROUP = "group-1";
const CONVERSATION_PATH = "/channel/launch-conversation";
const QUESTION = "Send the renewal notes to the launch channel.";
const ANSWERED = "Sent.";
const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  packageBotId: BOT_ID,
  runsOnOpenBotModel: true,
  visibility: "private" as const,
};

/** The models on offer, so the choice sits beside the model picker as it does in the app. */
const CATALOGUE: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-6.1-terra",
  choosable: true,
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
  ],
};

let skip = new SkipApprovalsServer(() => BOT_ID);
let inbox: TestInbox = {};
/** Each change and run, in the order the server had them. */
let trail: string[] = [];
let server: ConversationServer;
const browsers: [string, Browser][] = [];

/** What this test's server answers beside the conversation's own. */
async function also(request: Request): Promise<Response | undefined> {
  const { method, url } = request;
  const path = new URL(url).pathname;
  const sent = method === "GET" ? null : await request.text();
  if (path.endsWith("/run")) trail.push("run");
  if (path.endsWith("/conversations") && method === "POST")
    trail.push(sent?.includes('"run"') ? "create with run" : "create");
  const mode = skip.answer(method, url, sent);
  if (mode) {
    if (method === "PATCH") trail.push("skip approvals");
    return mode;
  }
  const now = { ...inbox, team: { ...inbox.team, ...skip.team() } };
  if (method === "GET") {
    if (path === ME_PATH)
      return meResponse({
        user: {
          id: "sam",
          name: "Sam Rivera",
          email: "sam.rivera@northwind.example",
          role: "admin",
        },
      });
    if (catalogueView(new URL(url)) === "offered")
      return Response.json(catalogueBody(CATALOGUE));
    if (modelChoiceConversation(path))
      return Response.json({ model: "gpt-6.1-terra", effort: "medium" });
    return (
      answerGroupRead(new URL(url), { method }, GROUP, {
        bots: [
          { id: BOT_ID, name: "General Assistant" },
          { id: "budget", name: "Budget Buddy" },
        ],
        people: [
          {
            userId: "sam",
            email: "sam.rivera@northwind.example",
            name: "Sam",
            creator: true,
          },
        ],
        messages: [],
      }) ??
      approvalInboxResponse(url, now) ??
      answerBotsList(url, { method }, { visible: [BOT] })
    );
  }
  const answer = approvalWriteResponse(
    url,
    { method, body: sent || undefined },
    now,
  );
  if (answer && path === APPROVAL_SETTINGS_PATH) {
    const { skipApprovalsAvailable } = JSON.parse(sent ?? "{}");
    if (typeof skipApprovalsAvailable === "boolean")
      skip.available = skipApprovalsAvailable;
  }
  return answer;
}

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: ANSWERED,
    fixture: "skip-approvals.fixture.tsx",
    also,
  });
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

beforeEach(() => {
  server?.reset();
  server?.firstRunInCreate(true);
  trail = [];
  skip = new SkipApprovalsServer((thread) =>
    thread === THREAD ? BOT_ID : undefined,
  );
  inbox = {
    enabled: true,
    preferences: { enabled: true, mode: "auto" },
    team: { defaultMode: "auto" },
  };
});

const themed = (path: string, theme: string) =>
  `${server.origin}${path}${path.includes("?") ? "&" : "?"}theme=${theme}`;

async function open(
  engine: string,
  path: string,
  { theme = "light", width = 1280 } = {},
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 800 },
    colorScheme: theme as "light" | "dark",
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(themed(path, theme));
  return page;
}

/** A switch pressed as a person presses it: on a page with the app's styles, so it has its size. */
async function press(page: Page, name: string) {
  const control = page.getByRole("switch", { name });
  await control.waitFor({ state: "attached" });
  await styleConversation(page);
  await control.click();
}

const picker = (page: Page) =>
  page.locator('[data-slot="composer"]').getByRole("button", {
    name: /^Approvals: /,
  });
const on = (page: Page) => page.getByRole("region", { name: "Skip approvals" });
const turnOff = (page: Page) =>
  page.getByRole("button", { name: "Turn off Skip approvals" });
const choose = async (page: Page, name: RegExp) => {
  await picker(page).click();
  await page.getByRole("menuitemradio", { name }).click();
};
const SKIP = /^Skip approvals/;

describe.skipIf(!asked)("Skip approvals", () => {
  for (const engine of engines) {
    test(`is turned on in the message box, stays on screen, and one press turns it off, in ${engine}`, async () => {
      const page = await open(engine, CONVERSATION_PATH);
      await picker(page).waitFor();
      await expectSettled(() => on(page).count()).toBe(0);
      await expectSettled(() => picker(page).getAttribute("aria-label")).toBe(
        "Approvals: Auto",
      );
      await choose(page, SKIP);
      await on(page).waitFor();
      expect(skip.conversations.get(THREAD)).toBe(true);
      await expectSettled(() => picker(page).getAttribute("aria-label")).toBe(
        "Approvals: Skip approvals",
      );
      // Only one way out of it, which turns it off: nothing hides it and leaves it on.
      await expectSettled(() => on(page).getByRole("button").count()).toBe(1);

      // Still there after a reload.
      await page.reload();
      await on(page).waitFor();

      // Refused: it is still on, so the screen still says so, with why.
      skip.refuse = "Try that again in a moment.";
      await turnOff(page).click();
      await page.getByRole("alert").getByText(skip.refuse).waitFor();
      await expectSettled(() => turnOff(page).isEnabled()).toBe(true);
      skip.refuse = null;
      await turnOff(page).click();
      await on(page).waitFor({ state: "detached" });
      expect(skip.conversations.get(THREAD)).toBe(false);
      await expectSettled(() => picker(page).getAttribute("aria-label")).toBe(
        "Approvals: Auto",
      );
    }, 60_000);

    test(`fits beside the model and the microphone on a phone's width, in ${engine}`, async () => {
      // FOUND IN A SCREENSHOT: the words ran under the microphone.
      skip.conversations.set(THREAD, true);
      for (const path of ["/", CONVERSATION_PATH]) {
        const page = await open(engine, path, { width: 390 });
        await page
          .locator('[data-slot="composer"]')
          .getByText("Medium")
          .waitFor();
        if (path === "/") await choose(page, SKIP);
        await page
          .getByRole("button", { name: "Approvals: Skip approvals" })
          .waitFor();
        await styleConversation(page);
        const overlaps = await page.evaluate(() => {
          const composer = document.querySelector('[data-slot="composer"]');
          const buttons = [
            ...(composer?.querySelectorAll("button, [role=combobox]") ?? []),
          ].map((button) => ({
            name: button.getAttribute("aria-label") ?? button.textContent,
            box: button.getBoundingClientRect(),
          }));
          return buttons.flatMap((a, i) =>
            buttons
              .slice(i + 1)
              .filter(
                (b) =>
                  a.box.left < b.box.right - 0.5 &&
                  b.box.left < a.box.right - 0.5 &&
                  a.box.top < b.box.bottom &&
                  b.box.top < a.box.bottom,
              )
              .map((b) => `${a.name} / ${b.name}`),
          );
        });
        expect(overlaps).toEqual([]);
        await page.close();
      }
    }, 60_000);

    test(`turned on for the Bot, shows in its conversation, and turning it off there leaves the Bot's setting, in ${engine}`, async () => {
      const settings = await open(engine, `/bots/${BOT_ID}/approvals`);
      await press(settings, "Skip approvals");
      await settings
        .getByRole("switch", { name: "Skip approvals", checked: true })
        .waitFor();
      expect(skip.bots.get(BOT_ID)).toBe(true);

      const page = await open(engine, CONVERSATION_PATH);
      await on(page).getByText("for this Bot").waitFor();
      await turnOff(page).click();
      await on(page).waitFor({ state: "detached" });
      expect(skip.conversations.get(THREAD)).toBe(false);
      expect(skip.bots.get(BOT_ID)).toBe(true);
    }, 60_000);

    test(`picked on Home, is saved before the first message runs, in ${engine}`, async () => {
      const page = await open(engine, "/");
      await choose(page, SKIP);
      await expectSettled(() => picker(page).getAttribute("aria-label")).toBe(
        "Approvals: Skip approvals",
      );
      // Nothing to save it to yet.
      expect(trail).toEqual([]);
      await box(page).click();
      await page.keyboard.type(QUESTION);
      await page.keyboard.press("Enter");
      await page.getByText(ANSWERED).waitFor({ timeout: 15_000 });
      expect(trail).toEqual(["create", "skip approvals", "run"]);
      expect(skip.conversations.get(THREAD)).toBe(true);
      await on(page).waitFor();
    }, 60_000);

    test(`not picked on Home, saves nothing and starts as it did, in ${engine}`, async () => {
      const page = await open(engine, "/");
      await picker(page).waitFor();
      await box(page).click();
      await page.keyboard.type(QUESTION);
      await page.keyboard.press("Enter");
      await page.getByText(ANSWERED).waitFor({ timeout: 15_000 });
      expect(trail).toEqual(["create with run"]);
      await expectSettled(() => on(page).count()).toBe(0);
    }, 60_000);

    test(`a conversation with several Bots has the same choice and the same line, in ${engine}`, async () => {
      const page = await open(engine, `/group/${GROUP}`);
      await choose(page, SKIP);
      await on(page).waitFor();
      expect(skip.conversations.get("group-thread")).toBe(true);
      await turnOff(page).click();
      await on(page).waitFor({ state: "detached" });
    }, 60_000);

    test(`turned off by an admin, is nowhere to pick and no longer on, in ${engine}`, async () => {
      skip.conversations.set(THREAD, true);
      const admin = await open(engine, "/admin/approvals");
      await press(admin, "Let members use Skip approvals");
      await admin
        .getByRole("switch", {
          name: "Let members use Skip approvals",
          checked: false,
        })
        .waitFor();
      expect(skip.available).toBe(false);

      const page = await open(engine, CONVERSATION_PATH);
      await box(page).waitFor();
      await page.waitForLoadState("networkidle");
      await expectSettled(() => on(page).count()).toBe(0);
      await expectSettled(() => picker(page).count()).toBe(0);

      const bot = await open(engine, `/bots/${BOT_ID}/approvals`);
      const control = bot.getByRole("switch", { name: "Skip approvals" });
      await control.waitFor({ state: "attached" });
      await expectSettled(() => control.getAttribute("aria-checked")).toBe(
        "false",
      );
      await expectSettled(() => control.isDisabled()).toBe(true);
    }, 60_000);

    test(`off for a team until its admin turns it on, and says so, in ${engine}`, async () => {
      skip.available = false;
      skip.chosen = false;
      const admin = await open(engine, "/admin/approvals");
      await admin.getByText("It's off until you turn it on.").waitFor();
      const bot = await open(engine, `/bots/${BOT_ID}/approvals`);
      const control = bot.getByRole("switch", { name: "Skip approvals" });
      await control.waitFor({ state: "attached" });
      await expectSettled(() => control.isDisabled()).toBe(true);
      // Nobody turned it off, so no admin is said to have.
      await expectSettled(() => bot.getByText(/has turned off/).count()).toBe(
        0,
      );
    }, 60_000);

    test(`a Bot somebody else owns has no switch and no word of an admin, and a conversation with it still has the choice, in ${engine}`, async () => {
      skip.others.add(BOT_ID);
      const bot = await open(engine, `/bots/${BOT_ID}/approvals`);
      await bot.getByRole("heading", { name: "Rules" }).waitFor();
      await bot.waitForLoadState("networkidle");
      await expectSettled(() => bot.getByText(/skip approvals/i).count()).toBe(
        0,
      );
      await expectSettled(() =>
        bot.getByRole("switch", { name: "Skip approvals" }).count(),
      ).toBe(0);
      const page = await open(engine, CONVERSATION_PATH);
      await choose(page, SKIP);
      await on(page).waitFor();
      expect(skip.conversations.get(THREAD)).toBe(true);
    }, 60_000);

    test(`a server without it offers it nowhere, in ${engine}`, async () => {
      skip.available = undefined;
      for (const path of [
        "/",
        CONVERSATION_PATH,
        `/bots/${BOT_ID}/approvals`,
        "/settings/approvals",
        "/admin/approvals",
      ]) {
        const page = await open(engine, path);
        await page.waitForLoadState("networkidle");
        await expectSettled(() =>
          page.getByText(/skip approvals/i).count(),
        ).toBe(0);
        await expectSettled(() => picker(page).count()).toBe(0);
        await page.close();
      }
    }, 60_000);

    test.skipIf(!shots)(
      `screenshots, in ${engine}`,
      async () => {
        for (const theme of ["light", "dark"])
          for (const [name, path, width] of [
            ["home", "/", 1280],
            ["home-narrow", "/", 390],
            ["conversation", CONVERSATION_PATH, 1280],
            ["conversation-narrow", CONVERSATION_PATH, 390],
            ["group", `/group/${GROUP}`, 1280],
            ["bot-approvals", `/bots/${BOT_ID}/approvals`, 1280],
            ["bot-approvals-narrow", `/bots/${BOT_ID}/approvals`, 390],
            ["settings", "/settings/approvals", 1280],
            ["admin", "/admin/approvals", 1280],
          ] as const) {
            const save = async (page: Page, state: string) => {
              await page.waitForLoadState("networkidle");
              await shoot(page, shots, `${name}-${state}-${theme}-${engine}`);
            };
            skip.available = undefined;
            skip.conversations.clear();
            skip.bots.clear();
            const before = await open(engine, path, { theme, width });
            await save(before, "before");
            await before.close();
            skip.available = true;
            const after = await open(engine, path, { theme, width });
            await save(after, "after");
            if (name === "admin" || name.startsWith("bot-approvals")) {
              skip.available = false;
              skip.chosen = false;
              const off = await open(engine, path, { theme, width });
              await save(off, "off-by-default");
              await off.close();
              skip.available = true;
              skip.chosen = true;
            }
            if (name.startsWith("bot-approvals")) {
              skip.others.add(BOT_ID);
              const theirs = await open(engine, path, { theme, width });
              await save(theirs, "somebody-elses");
              await theirs.close();
              skip.others.clear();
            }
            if (name.startsWith("conversation") || name.startsWith("home")) {
              await picker(after).click();
              await after.getByRole("menuitemradio", { name: SKIP }).waitFor();
              // Styled once it is there, then placed again at the size its styles give it.
              await styleConversation(after);
              await after.setViewportSize({ width, height: 801 });
              await still(after);
              await save(after, "menu");
              await after.getByRole("menuitemradio", { name: SKIP }).click();
              await after
                .getByRole("button", { name: "Approvals: Skip approvals" })
                .waitFor();
              await still(after);
              await save(after, "on");
            }
            await after.close();
          }
      },
      240_000,
    );
  }
});
