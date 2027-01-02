import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { ModelCatalogue } from "@/lib/models/queries";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { approvalInboxResponse, SkipApprovalsServer } from "./approvals-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT_ID,
  box,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { catalogueBody, catalogueView } from "./models-api";
import { serveOnboarding } from "./onboarding-api";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * A BRAND-NEW PERSON'S FIRST TASK AND FIRST HOME SEND GO TO THE BOT THEY SEE, NEVER THE COORDINATOR,
 * IN A REAL BROWSER.
 *
 * Found on staging (first run, 31 Dec 2026): Start task, with General Assistant shown on every row,
 * opened "Chat with Chief of Staff" and sent the task there; Home's pill then defaulted to the Chief
 * of Staff too, and its questions came back labelled so. The step handed home only the words, and home
 * worked out its own default from the whole roster before it knew which Bot the coordinator is: the
 * Chief of Staff, made last, came first.
 *
 * Here a new account's server lists its General Assistant, a Bot of its own and the coordinator (made
 * last), and answers who the coordinator is only after a moment, as a busy server does. Through the
 * real onboarding step, the real Home and the real frame: the picked row's Bot gets the task in its
 * main chat, Home's pill starts on a Bot the design shows, a Home send goes there, and no coordinator
 * is drawn anywhere (the rail, the step, Home, the chat). A device that remembers sending to the
 * coordinator (an account from before) starts on a shown Bot too.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/first-task-picked-bot-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves the step, the first chat and Home, light and dark, 1440 and 390.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const CHIEF_ID = "chief";

const LEAD = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  avatarSeed: "general",
  finish: null,
  roleDescription: "Plans, drafts and looks things up",
  mine: true,
  canManage: true,
  systemOwned: false,
  builtIn: true,
  hidden: false,
  pinned: false,
  assignedToMe: false,
  packageBotId: "general-assistant" as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
  createdAt: "2026-12-31T09:00:00.000Z",
  lastConversationAt: null,
  lastTalkedToAt: undefined,
};
const SALES = {
  ...LEAD,
  id: "sales",
  name: "Sales",
  avatarSeed: "sales",
  roleDescription: "Drafts renewal notes",
  packageBotId: null,
  builtIn: false,
  createdAt: "2026-12-31T09:00:01.000Z",
};
/** The coordinator, made by the server once the person used a Bot: the newest of their Bots. */
const CHIEF = {
  ...LEAD,
  id: CHIEF_ID,
  name: "Chief of Staff",
  avatarSeed: "chief",
  roleDescription: "Checks across your Bots",
  packageBotId: "chief-of-staff",
  createdAt: "2026-12-31T09:05:00.000Z",
};

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

type Wire = Record<string, unknown> & { id: string };
const conversations = new Map<string, Wire>();
/** Each main chat opened, by the Bot it was opened for. */
const opened: string[] = [];
/** Each message sent into a conversation: its address and body. */
const sent: { path: string; body: Record<string, unknown> }[] = [];

/** The main chat of each Bot (the lead's is the scene's conversation), made on first open. */
function mainOf(botId: string): Wire {
  const id = botId === BOT_ID ? CONVERSATION : `main-${botId}`;
  return {
    id,
    name: "Chat",
    botIds: [botId],
    threadId: botId === BOT_ID ? "launch-thread" : `thread-${id}`,
    active: true,
    lastMessageAt: null,
    main: true,
    originConversationId: null,
    work: [],
  };
}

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
const skip = new SkipApprovalsServer(() => BOT_ID);

const original = globalThis.fetch;
/** Onboarding's fake server, as `serveOnboarding` answers in this process. */
let onboarding: typeof fetch = original;

function serve(completed: boolean) {
  serveOnboarding("company-member", {
    organizationName: "Northwind",
    bots: [LEAD, SALES, CHIEF],
    ...(completed
      ? { user: { step: 15, completedAt: "2026-12-31T09:10:00Z" } }
      : {}),
  });
  onboarding = globalThis.fetch;
  globalThis.fetch = original;
}

async function server(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (method === "GET" && catalogueView(url) === "offered")
    return json(catalogueBody(CATALOGUE));
  const approvals =
    skip.answer(method, request.url, null) ??
    (method === "GET"
      ? approvalInboxResponse(request.url, { team: skip.team() })
      : undefined);
  if (approvals) return approvals;
  // Who the coordinator is, answered after a moment, as a busy server does.
  if (path === `${ORGANIZATION}/people/me/chief-of-staff`) {
    await Bun.sleep(600);
    return json({
      chiefOfStaff: {
        botId: CHIEF_ID,
        name: "Chief of Staff",
        conversationId: "chief-conversation",
        checkInId: "chief-check-in",
        createdAt: "2026-12-31T09:05:00.000Z",
        lastRun: null,
        nextSweepAt: null,
        covered: 2,
      },
      off: null,
    });
  }
  for (const bot of [LEAD, SALES, CHIEF])
    if (path === `${ORGANIZATION}/bots/${bot.id}`) return json({ bot });
  const main = path.match(/\/bots\/([^/]+)\/main-conversation$/);
  if (main && method === "POST") {
    const chat = mainOf(main[1] ?? "");
    opened.push(main[1] ?? "");
    const created = !conversations.has(chat.id);
    conversations.set(chat.id, chat);
    return json({ conversation: chat, created });
  }
  const message = path.match(/\/conversations\/([^/]+)\/messages$/);
  if (message && method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    sent.push({ path, body });
    return json({ id: body.id, queued: true }, 202);
  }
  if (path === `${ORGANIZATION}/conversations` && method === "GET")
    return json({ conversations: [], nextCursor: null });
  const one = path.match(/\/conversations\/([^/]+)$/);
  if (one && method === "GET") {
    const chat = conversations.get(one[1] ?? "");
    return chat
      ? json({ conversation: { ...chat, members: [] } })
      : json({ detail: "No such conversation." }, 404);
  }
  if (path === `${ORGANIZATION}/people/me/requests`)
    return json({
      requests: [],
      counts: { open: 0, later: 0 },
      nextCursor: null,
    });
  // Runs, threads and the like are the scene's.
  if (
    path.startsWith("/api/copilotkit") ||
    /\/(join-tokens|runs|threads|activity|signal-busy|voice-sessions|refused-turns)(\/|$)/.test(
      path,
    )
  )
    return undefined;
  const body =
    method === "GET" || method === "HEAD" ? undefined : await request.text();
  const answered = await onboarding(`${path}${url.search}`, {
    method,
    headers: request.headers,
    body,
  });
  /*
   * Onboarding's fake answers what it doesn't know with an empty object, which no list of the app's
   * reads as a list; left to the scene, such an address is answered as the server answers an
   * address it doesn't have.
   */
  if (
    path !== DEPLOYMENT_PATH &&
    (await answered.clone().text()).trim() === "{}"
  )
    return undefined;
  if (path !== DEPLOYMENT_PATH) return answered;
  // The new design, with main chats, offered to the person signed in.
  return json({
    ...(await answered.json()),
    redesign: true,
    mainConversations: true,
  });
}

let scene: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  scene = await startConversationServer({
    answer: "On it.",
    fixture: "first-task-picked-bot.fixture.tsx",
    also: server,
  });
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await scene?.stop();
  globalThis.fetch = original;
}, BROWSER_TEARDOWN_MS);

beforeEach(() => {
  conversations.clear();
  opened.length = 0;
  sent.length = 0;
  scene?.reset();
});

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function open(
  engine: string,
  path: string,
  theme: "light" | "dark" = "light",
  remembered?: string,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: DESKTOP,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  if (remembered)
    await page.addInitScript((id) => {
      localStorage.setItem(
        "openbot-sidebar:default:home-recipient",
        JSON.stringify(id),
      );
    }, remembered);
  const joiner = path.includes("?") ? "&" : "?";
  await page.goto(`${scene.origin}${path}${joiner}theme=${theme}`);
  return page;
}

/** Whether the coordinator is drawn anywhere on the page: a rail row, a pill, a heading, a label. */
const coordinatorShown = (page: Page) =>
  page.evaluate(
    (id) =>
      document.querySelector(`[data-bot-row="${id}"]`) !== null ||
      document.body.innerText.includes("Chief of Staff"),
    CHIEF_ID,
  );

async function bothSizes(page: Page, name: string) {
  await styleConversation(page);
  await shoot(page, shots, `${name}-1440`);
  await page.setViewportSize(PHONE);
  await shoot(page, shots, `${name}-390`);
  await page.setViewportSize(DESKTOP);
}

describe.skipIf(!asked)(
  "a new person's first task and Home go to the Bot they see",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        test(`${engine} ${theme}: Start task on a picked row opens that Bot's main chat, then Home's pill and send stay on shown Bots`, async () => {
          serve(false);
          const page = await open(engine, "/onboarding?step=task", theme);
          const rows = page.locator("[data-first-task-choice]");
          await rows.nth(1).waitFor();
          // Every row shows a Bot the design lists, and Start task waits for it.
          const start = page.locator("[data-first-next]");
          await expectSettled(() => start.isEnabled()).toBe(true);
          expect(await coordinatorShown(page)).toBe(false);
          // A row other than the first, picked: its Bot is the one the task goes to.
          await rows.nth(1).click();
          await expectSettled(() =>
            rows.nth(1).getAttribute("aria-pressed"),
          ).toBe("true");
          const task = await page.locator("#first-task-message").inputValue();
          await bothSizes(page, `first-task-step-${engine}-${theme}`);
          await start.click();

          // The General Assistant's main chat, at its own address, with the task sent there.
          await page.waitForURL(new RegExp(`/channel/${CONVERSATION}`));
          await page
            .getByRole("heading", { name: /General Assistant/ })
            .or(page.getByText("Chat with General Assistant"))
            .first()
            .waitFor();
          expect(opened).toEqual([BOT_ID]);
          await expectSettled(() =>
            [...scene.scene().runs, ...sent.map((one) => one.body.text)].some(
              (said) => JSON.stringify(said ?? "").includes(task),
            ),
          ).toBe(true);
          // The rail draws the person's Bots, and never the coordinator.
          await page.locator(`[data-bot-row="${BOT_ID}"]`).first().waitFor();
          await expectSettled(() => coordinatorShown(page)).toBe(false);
          await bothSizes(page, `first-task-chat-${engine}-${theme}`);

          // Home: the pill starts on a Bot the design shows, and a send goes there.
          await page.getByLabel("Home", { exact: true }).first().click();
          await page.waitForURL((url) => url.pathname === "/");
          const pill = page.getByRole("combobox", {
            name: /^Send to .*, choose a Bot$/,
          });
          await pill.waitFor();
          await expectSettled(() => pill.getAttribute("aria-label")).toBe(
            "Send to General Assistant, choose a Bot",
          );
          expect(await coordinatorShown(page)).toBe(false);
          await bothSizes(page, `first-home-${engine}-${theme}`);
          await box(page).click();
          await page.keyboard.type("What's on today?");
          await page.getByRole("button", { name: "Send message" }).click();
          // Into the picked Bot's main chat, the conversation only it has: the chat runs it there, or
          // the message is posted to it for that Bot.
          await page.waitForURL(new RegExp(`/channel/${CONVERSATION}`));
          await expectSettled(() =>
            [...scene.scene().runs, ...sent.map((one) => one.body.text)].some(
              (said) => JSON.stringify(said ?? "").includes("What's on today?"),
            ),
          ).toBe(true);
          for (const one of sent.filter(
            (posted) => posted.body.text === "What's on today?",
          ))
            expect(one).toMatchObject({
              path: `${ORGANIZATION}/conversations/${CONVERSATION}/messages`,
              body: { botId: BOT_ID },
            });
          expect(opened.every((id) => id === BOT_ID)).toBe(true);
          await expectSettled(() => coordinatorShown(page)).toBe(false);
        });

    for (const engine of engines)
      test(`${engine}: a device that remembers sending to the coordinator starts Home on a shown Bot`, async () => {
        serve(true);
        const page = await open(engine, "/", "light", CHIEF_ID);
        const pill = page.getByRole("combobox", {
          name: /^Send to .*, choose a Bot$/,
        });
        await pill.waitFor();
        await expectSettled(() => pill.getAttribute("aria-label")).toBe(
          "Send to General Assistant, choose a Bot",
        );
        await page.locator(`[data-bot-row="${BOT_ID}"]`).first().waitFor();
        expect(await coordinatorShown(page)).toBe(false);
        await box(page).click();
        await page.keyboard.type("Draft the renewal note.");
        await page.getByRole("button", { name: "Send message" }).click();
        await page.waitForURL(new RegExp(`/channel/${CONVERSATION}`));
        expect(opened).toEqual([BOT_ID]);
      });
  },
);
