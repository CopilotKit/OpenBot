import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { approvalInboxResponse, SkipApprovalsServer } from "./approvals-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  box,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
  typed,
} from "./conversation-browser-scene";
import { CONVERSATIONS_PATH, ORGANIZATION_PATH } from "./conversations-api";
import {
  catalogueBody,
  catalogueView,
  modelChoiceConversation,
} from "./models-api";
import { test } from "./renderer-crash";

/**
 * WHAT IS PICKED FOR AN UNSENT MESSAGE COMES BACK WITH ITS WORDS, IN A REAL BROWSER.
 *
 * Reported from dogfooding: back from the page that takes a card, which is a full page load away and
 * a full page load back, the message box had its words and not the model picked for them. The words
 * were kept in the browser; the model, its effort and its AI connection, Skip approvals, and every
 * Bot in To: after the first lived only in the page.
 *
 * Home, a new conversation and the conversation are the app's own routes
 * (first-message-thinking.fixture.tsx). The person picks, types, leaves for another page by a full
 * page load, comes back and sends, and the server says what the conversation was given before its
 * run.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/composer-keeps-picks-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> the box is saved before leaving and after coming back.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const QUESTION = "Plan the launch week.";
const ANSWERED = "Planned.";
const THREAD = "launch-thread";
const GENERAL = {
  ...getGetBotResponseMock().bot,
  id: "general-assistant",
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  packageBotId: "general-assistant" as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};
const BUDGET = {
  ...GENERAL,
  id: "budget",
  name: "Budget Buddy",
  packageBotId: null,
};

const MARCUS = "marcus.lee@northwind.example";

const SOL = {
  id: "gpt-6.2-sol",
  label: "GPT-6.2 Sol",
  vendor: "openai",
  efforts: ["low", "medium", "high"],
  defaultEffort: "low",
};
const OPUS = {
  id: "claude-opus-5-5",
  label: "Claude Opus 5.5",
  vendor: "anthropic",
  efforts: ["low", "medium", "high", "xhigh"],
  defaultEffort: "high",
};
const SONNET = {
  id: "claude-sonnet-5-5",
  label: "Claude Sonnet 5.5",
  vendor: "anthropic",
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
};
const CHATGPT_PLAN = {
  id: "openai",
  owner: "personal",
  provider: "openai",
  login: "plan",
  source: "chatgpt",
  isDefault: true,
  ready: true,
  problem: null,
  default: SOL.id,
  models: [SOL],
  listed: true,
};
const CLAUDE_PLAN = {
  ...CHATGPT_PLAN,
  id: "anthropic",
  provider: "anthropic",
  source: "claude",
  isDefault: false,
  default: OPUS.id,
  models: [OPUS, SONNET],
};
const DEFAULT = "Model: GPT-6.2 Sol, thinking: Low";
const PICKED = "Model: Claude Sonnet 5.5, thinking: High";
const PICK = { model: SONNET.id, effort: "high", connection: "anthropic" };

type Pick = {
  model: string | null;
  effort: string | null;
  connection?: string | null;
};

let server: ConversationServer;
const browsers: [string, Browser][] = [];
let skip = new SkipApprovalsServer(() => GENERAL.id);
/** The models the Claude plan still lists. */
let claudeLists = CLAUDE_PLAN.models;
/** The pick each conversation was given. */
let saved = new Map<string, Pick>();
/** What the server was asked for, in order. */
let trail: string[] = [];
/** While set, the model list waits for it. */
let listHeld: Promise<void> | undefined;

/** Who a conversation was made with, as the app asked for it. */
const created = (body: { botIds: string[]; people?: string[] }) =>
  `create ${[...body.botIds, ...(body.people ?? [])].join("+")}`;

async function also(request: Request): Promise<Response | undefined> {
  const { method } = request;
  const url = new URL(request.url);
  const path = url.pathname;
  const sent = method === "GET" ? null : await request.text();
  if (path.endsWith("/run")) trail.push("run");
  if (path === CONVERSATIONS_PATH && method === "POST")
    trail.push(created(JSON.parse(sent ?? "{}")));
  const mode = skip.answer(method, request.url, sent);
  if (mode) {
    if (method === "PATCH") trail.push("skip approvals");
    return mode;
  }
  const chosen = modelChoiceConversation(path);
  if (chosen !== undefined) {
    if (method === "PUT") {
      const pick = JSON.parse(sent ?? "{}") as Pick;
      trail.push(`save ${pick.model} ${pick.effort} ${pick.connection}`);
      saved.set(chosen, pick);
    }
    return Response.json({
      model: null,
      effort: null,
      connection: null,
      stopped: null,
      ...saved.get(chosen),
    });
  }
  if (method !== "GET") return undefined;
  if (catalogueView(url) === "offered") {
    await listHeld;
    return Response.json(
      catalogueBody({
        provider: "openai",
        source: "chatgpt",
        exposure: "all",
        default: SOL.id,
        models: CHATGPT_PLAN.models,
        connections: [CHATGPT_PLAN, { ...CLAUDE_PLAN, models: claudeLists }],
      }),
    );
  }
  if (path === `${ORGANIZATION_PATH}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      firstRunInCreate: true,
      sharedConversations: true,
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  if (path === `${ORGANIZATION_PATH}/members`)
    return Response.json({
      members: [
        {
          userId: "marcus",
          email: MARCUS,
          name: "Marcus Lee",
          role: "member",
          active: true,
        },
      ],
      nextCursor: null,
    });
  if (path === `${ORGANIZATION_PATH}/bots`)
    return Response.json({ bots: [GENERAL, BUDGET], nextCursor: null });
  for (const bot of [GENERAL, BUDGET]) {
    if (path === `${ORGANIZATION_PATH}/bots/${bot.id}`)
      return Response.json({ bot });
    if (path === `${ORGANIZATION_PATH}/bots/${bot.id}/delegation`)
      return Response.json({
        botId: bot.id,
        mode: "self",
        model: null,
        effort: null,
        instructions: "",
        agents: [],
        canManage: true,
      });
  }
  if (path === CONVERSATIONS_PATH)
    return Response.json({ conversations: [], nextCursor: null });
  if (path === `${CONVERSATIONS_PATH}/${CONVERSATION}`)
    return Response.json({
      conversation: {
        id: CONVERSATION,
        name: GENERAL.name,
        botIds: [GENERAL.id],
        threadId: THREAD,
        active: true,
        lastMessageAt: "2026-12-08T18:00:00.000Z",
        work: [],
      },
    });
  return approvalInboxResponse(request.url, {
    enabled: true,
    preferences: { enabled: true, mode: "manual" },
    team: { defaultMode: "manual", ...skip.team() },
  });
}

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: ANSWERED,
    fixture: "first-message-thinking.fixture.tsx",
    also,
  });
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

beforeEach(() => {
  server?.reset();
  server?.firstRunInCreate(true);
  trail = [];
  saved = new Map();
  claudeLists = CLAUDE_PLAN.models;
  listHeld = undefined;
  skip = new SkipApprovalsServer(() => GENERAL.id);
});

const at = (path: string, theme = "light") =>
  `${server.origin}${path}${path.includes("?") ? "&" : "?"}theme=${theme}`;

async function open(
  engine: string,
  path: string,
  { theme = "light", width = 1280 } = {},
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    colorScheme: theme as "light" | "dark",
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  // Another site's page, as the one that takes a card is.
  await page.route("https://pay.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Add a card</h1>" }),
  );
  // Every model and effort by name (lib/models/picker-mode.ts).
  await page.addInitScript(([key]) => window.localStorage.setItem(key, "all"), [
    PICKER_MODE_STORAGE_KEY,
  ] as const);
  await page.goto(at(path, theme));
  await box(page).waitFor();
  return page;
}

const model = (page: Page) => page.locator("[data-slot=composer-model]");
const approvals = (page: Page) =>
  page.locator("[data-slot=composer-approvals]");
const shows = (page: Page, label: string) =>
  expectSettled(() => model(page).getAttribute("aria-label")).toBe(label);
const asks = (page: Page, label: string) =>
  expectSettled(() => approvals(page).getAttribute("aria-label")).toBe(
    `Approvals: ${label}`,
  );

/** Claude Sonnet at High on the Claude plan: another connection, model and effort than the default. */
async function pickModel(page: Page) {
  await shows(page, DEFAULT);
  await model(page).click();
  await page.getByRole("button", { name: /^Claude plan/ }).click();
  await page.getByRole("option", { name: SONNET.label }).click();
  await page.getByRole("option", { name: "High", exact: true }).click();
  await shows(page, PICKED);
  await page.keyboard.press("Escape");
}

async function pickSkip(page: Page) {
  await approvals(page).click();
  await page.getByRole("menuitemradio", { name: /^Skip approvals/ }).click();
  await asks(page, "Skip approvals");
}

async function type(page: Page) {
  // Styled, so the box has its size and a press on it lands beside a locked Bot's chip, not on it.
  await styleConversation(page);
  await box(page).click();
  await page.keyboard.type(QUESTION);
  await expectSettled(() => typed(page)).toContain(QUESTION);
}

/** Away by a full page load, and back by another: to `path` as a link, or with Back. */
async function awayAndBack(page: Page, back: string | null, theme?: string) {
  await page.goto("https://pay.example/card");
  if (back === null) await page.goBack();
  else await page.goto(at(back, theme));
  await box(page).waitFor();
}

async function send(page: Page) {
  await box(page).click();
  await page.keyboard.press("Enter");
  await page.getByText(ANSWERED).first().waitFor({ timeout: 15_000 });
}

/** Every place a message is written before its conversation exists, and how a person comes back. */
const PLACES = [
  { name: "Home", path: "/", back: "/", bot: GENERAL.id },
  {
    name: "a Bot's box on Home",
    path: `/?bot=${BUDGET.id}`,
    back: `/?bot=${BUDGET.id}`,
    bot: BUDGET.id,
  },
  {
    name: "a new conversation",
    path: "/channel/new",
    back: null,
    bot: GENERAL.id,
  },
  {
    name: "a new conversation with a Bot",
    path: `/channel/new?agent=${BUDGET.id}`,
    back: null,
    bot: BUDGET.id,
  },
];

describe.skipIf(!asked)("what is picked for an unsent message", () => {
  for (const engine of engines) {
    for (const { name, path, back, bot } of PLACES)
      test(`comes back with its words and is what the run uses, on ${name}, in ${engine}`, async () => {
        const page = await open(engine, path);
        await pickModel(page);
        await pickSkip(page);
        await type(page);
        await awayAndBack(page, back);
        await expectSettled(() => typed(page)).toContain(QUESTION);
        await shows(page, PICKED);
        await asks(page, "Skip approvals");
        expect(trail).toEqual([]);

        await send(page);
        // Given to the conversation before its first message ran.
        expect(trail).toEqual([
          `create ${bot}`,
          "skip approvals",
          `save ${PICK.model} ${PICK.effort} ${PICK.connection}`,
          "run",
        ]);
        expect(saved.get(CONVERSATION)).toMatchObject(PICK);
        expect(skip.conversations.get(THREAD)).toBe(true);

        // Sent, so the next message starts on the defaults.
        await page.goto(at(path));
        await box(page).waitFor();
        await shows(page, DEFAULT);
        await asks(page, "Manual");
      }, 60_000);

    test(`is used by a message sent before the model list is back, in ${engine}`, async () => {
      const page = await open(engine, "/");
      await pickModel(page);
      await type(page);
      let release = () => {};
      listHeld = new Promise((resolve) => {
        release = resolve;
      });
      await awayAndBack(page, "/");
      await expectSettled(() => typed(page)).toContain(QUESTION);
      await box(page).click();
      await page.keyboard.press("Enter");
      await page.waitForURL(/\/start\//);
      release();
      await page.getByText(ANSWERED).first().waitFor({ timeout: 15_000 });
      expect(saved.get(CONVERSATION)).toMatchObject(PICK);
    }, 60_000);

    test(`falls back to the default without a word when it is no longer offered, in ${engine}`, async () => {
      const page = await open(engine, "/");
      await pickModel(page);
      await type(page);
      claudeLists = [OPUS];
      await awayAndBack(page, "/");
      await expectSettled(() => typed(page)).toContain(QUESTION);
      await shows(page, DEFAULT);
      await expectSettled(() => page.getByRole("alert").count()).toBe(0);
      await send(page);
      expect(saved.size).toBe(0);
    }, 60_000);

    test(`keeps a model with nothing typed, and never Skip approvals, in ${engine}`, async () => {
      const page = await open(engine, "/");
      await pickModel(page);
      await pickSkip(page);
      await awayAndBack(page, "/");
      await shows(page, PICKED);
      await asks(page, "Manual");
      // Nor does it come back later, with words written while the box said it was off.
      await type(page);
      await awayAndBack(page, "/");
      await expectSettled(() => typed(page)).toContain(QUESTION);
      await asks(page, "Manual");
    }, 60_000);

    for (const [who, name, id] of [
      ["every Bot", BUDGET.name, BUDGET.id],
      ["a person", "Marcus Lee", MARCUS],
    ])
      test(`keeps ${who} in To:, in ${engine}`, async () => {
        const page = await open(engine, `/channel/new?agent=${GENERAL.id}`);
        const to = page.locator('[data-slot="conversation-header"]');
        await to.getByRole("combobox").click();
        await page.getByRole("option", { name }).click();
        await page.keyboard.press("Escape");
        await to.getByText(name).waitFor();
        await type(page);
        await awayAndBack(page, null);
        await expectSettled(() => typed(page)).toContain(QUESTION);
        await to.getByText(GENERAL.name).waitFor();
        await to.getByText(name).waitFor();
        await box(page).click();
        await page.keyboard.press("Enter");
        await waitUntil(() => trail.length > 0, "a conversation made");
        expect(trail[0]).toBe(`create ${GENERAL.id}+${id}`);
      }, 60_000);

    test(`keeps the Bot named with @, in ${engine}`, async () => {
      const page = await open(engine, "/");
      await styleConversation(page);
      await box(page).click();
      await page.keyboard.type("@Budget");
      await page.getByRole("option", { name: BUDGET.name }).click();
      await page.keyboard.type(QUESTION);
      await awayAndBack(page, "/");
      await expectSettled(() => typed(page)).toContain(QUESTION);
      await page.locator(`[data-answers="${BUDGET.id}"]`).waitFor();
      await send(page);
      expect(trail[0]).toBe(`create ${BUDGET.id}`);
    }, 60_000);

    test(`in a conversation, a pick made just before leaving is kept, in ${engine}`, async () => {
      const page = await open(engine, `/channel/${CONVERSATION}`);
      await shows(page, DEFAULT);
      await type(page);
      await model(page).click();
      await page.getByRole("button", { name: /^Claude plan/ }).click();
      const option = page.getByRole("option", { name: SONNET.label });
      await option.waitFor();
      // Leaves in the same moment the pick is made: nothing waits for its answer.
      await option.evaluate((element) => {
        element.addEventListener("click", () =>
          setTimeout(() => window.location.assign("https://pay.example/card")),
        );
      });
      await option.click();
      await page.waitForURL("https://pay.example/card");
      await page.goto(at(`/channel/${CONVERSATION}`));
      await box(page).waitFor();
      await expectSettled(() => typed(page)).toContain(QUESTION);
      await shows(page, "Model: Claude Sonnet 5.5, thinking: Medium");
      await send(page);
      expect(saved.get(CONVERSATION)).toMatchObject({
        model: SONNET.id,
        connection: "anthropic",
      });
    }, 60_000);

    test.skipIf(!shots)(
      `screenshots, in ${engine}`,
      async () => {
        for (const theme of ["light", "dark"])
          for (const width of [390, 1280])
            for (const [name, path, back] of [
              ["home", "/", "/"],
              ["new", "/channel/new", null],
            ] as const) {
              const page = await open(engine, path, { theme, width });
              await pickModel(page);
              await type(page);
              const shot = (step: string) =>
                shoot(
                  page,
                  shots,
                  `picks-${name}-${step}-${width}-${theme}-${engine}`,
                );
              await shot("1-left");
              await awayAndBack(page, back, theme);
              await expectSettled(() => typed(page)).toContain(QUESTION);
              await model(page).waitFor();
              await shot("2-back");
              await page.close();
            }
      },
      240_000,
    );
  }
});
