import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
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
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * TAKE OVER FROM THE QUESTION DOCK, IN A REAL BROWSER.
 *
 * A Bot's main chat, and work it handed to a subthread that a Bot drives. The Bot there asks the
 * person a question, which waits in the main chat's dock. Beside it, after Later, the dock offers
 * Take over (the design's focus row: Later, Take over, the pager). Take over is the server's one move
 * (`take-over`, naming the run last read), and opens the subthread, where the person now drives: no
 * driver bar, the message box theirs, and nothing left to take over beside the question.
 *
 * The same for a built-in Bot's work and for a Bot connected over AG-UI: the dock reads who drives
 * from the subthread itself, by its id, never from a page of the main chat's subthreads. Here that
 * page is empty, as it is for work older than its first page or handed out since it was read: on
 * staging builds 261 and 262 that lost Take over from the dock. A newer question from a subthread
 * the person drives waits too: the Bot's work still leads, so Take over is on the first card.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/dock-take-over-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the screens, light
 * and dark, at a laptop's width and a phone's, before and after.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const LEAD = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  builtIn: true,
  endpoint: null as string | null,
  framework: undefined as string | undefined,
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};
/**
 * Each page has one Bot at the runtime's BOT_ID, here connected over AG-UI. It asks in its own
 * subthread. A different askingBotId would make it a helper, answered only in the main chat and
 * Inbox (see helper-question-out-of-subthread.test.tsx).
 */
const CONNECTED = {
  ...LEAD,
  name: "Field Agent",
  builtIn: false,
  endpoint: "https://agents.northwind.example/field",
  framework: "langgraph",
  packageBotId: null,
  runsOnOpenBotModel: false,
};

const SUBTHREAD = "sub-doors";
const RUN = 3;
const at = new Date(Date.UTC(2026, 11, 31, 10, 0)).toISOString();

/** The server's state: who drives the subthread, its run, and what was asked of it. */
let driver = "bot";
let run = RUN;
let worker: typeof LEAD | typeof CONNECTED = LEAD;
let takeOvers: unknown[] = [];

const mainChat = () => ({
  id: CONVERSATION,
  name: worker.name,
  botIds: [worker.id],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: at,
  main: true,
  originConversationId: null,
  driver: "person",
  tookOver: false,
  run: 0,
  work: [],
});

const subthread = () => ({
  ...mainChat(),
  id: SUBTHREAD,
  name: "Check tonight's doors time",
  threadId: "doors-thread",
  main: false,
  originConversationId: CONVERSATION,
  driver,
  tookOver: driver === "person",
  run,
});

const question = () => ({
  id: "q-city",
  version: 1,
  kind: "question",
  state: "open",
  botId: worker.id,
  askingBotId: worker.id,
  conversationId: SUBTHREAD,
  askedFor: "sam",
  canAnswer: true,
  answeredIn: "here",
  subject: "Which city should I use for the forecast?",
  message: null,
  options: ["Lisbon", "Porto"],
  raisedAt: at,
  updatedAt: at,
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  source: { kind: "question", id: "q-city" },
  job: {
    taskId: null,
    runId: null,
    title: "Check tonight's doors time",
    state: "running",
    canStop: false,
  },
  later: null,
  receipt: null,
});

/** A subthread the person started and drives. */
const MINE = "sub-mine";

/** Newer than the Bot's question, from the person's own subthread: nothing to take over there. */
const personsQuestion = () => {
  const later = new Date(Date.UTC(2026, 11, 31, 10, 30)).toISOString();
  return {
    ...question(),
    id: "q-mine",
    conversationId: MINE,
    subject: "Which city should I use for the weekend?",
    options: [],
    raisedAt: later,
    updatedAt: later,
    source: { kind: "question", id: "q-mine" },
    job: null,
  };
};

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** The redesign, main chats and requests on; the subthread's driver kept as the API keeps it. */
async function dockServer(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      redesign: true,
      requests: true,
      mainConversations: true,
    });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [worker], nextCursor: null });
  if (path === `${ORGANIZATION}/bots/${worker.id}`)
    return json({ bot: worker });
  if (path === `${ORGANIZATION}/people/me/requests`) {
    const bot = url.searchParams.get("botId");
    const only = url.searchParams.get("conversationId");
    const requests = [personsQuestion(), question()].filter(
      (one) =>
        (!bot || one.botId === bot) && (!only || one.conversationId === only),
    );
    return json({
      requests,
      counts: { open: requests.length, later: 0 },
      nextCursor: null,
    });
  }
  if (path === `${ORGANIZATION}/conversations/${MINE}`)
    return json({
      conversation: {
        ...subthread(),
        id: MINE,
        name: "Weekend plans",
        threadId: "mine-thread",
        driver: "person",
        tookOver: false,
        run: 0,
      },
    });
  if (path === `${ORGANIZATION}/people/me/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  // The main chat's first page of subthreads doesn't hold this one: older work, or handed out since.
  if (
    path === `${ORGANIZATION}/conversations` &&
    url.searchParams.has("subthreadsOf")
  )
    return json({ conversations: [], nextCursor: null });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}`)
    return json({ conversation: mainChat() });
  if (path === `${ORGANIZATION}/conversations/${SUBTHREAD}`)
    return json({ conversation: subthread() });
  if (
    path === `${ORGANIZATION}/conversations/${SUBTHREAD}/take-over` &&
    request.method === "POST"
  ) {
    const body = (await request.json()) as { expectedRun?: number };
    takeOvers.push(body);
    if (body.expectedRun !== run || driver !== "bot")
      return json(
        {
          title: "Conflict.",
          status: 409,
          detail: "Someone else changed who drives this subthread.",
          code: "DRIVER_CHANGED",
        },
        409,
      );
    driver = "person";
    run += 1;
    return json({
      conversationId: SUBTHREAD,
      driver: "person",
      tookOver: true,
      run,
    });
  }
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "dock-take-over.fixture.tsx",
    also: dockServer,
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

const LAPTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

async function openMainChat(
  engine: string,
  window: { width: number; height: number },
  theme: "light" | "dark",
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const phone = window.width < 600;
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(phone ? { hasTouch: true, isMobile: engine === "chromium" } : {}),
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor({ timeout: 20_000 });
  return page;
}

describe.skipIf(!asked)("Take over, in the question dock", () => {
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`beside a question from a Bot-led subthread, takes it over and opens it, yours, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const)
          for (const bot of [LEAD, CONNECTED]) {
            driver = "bot";
            run = RUN;
            worker = bot;
            takeOvers = [];
            const kind = bot === LEAD ? "built-in" : "connected";
            const page = await openMainChat(engine, window, theme);
            const dock = page.getByRole("region", { name: "Pending requests" });
            await dock
              .getByRole("heading", { name: question().subject })
              .waitFor({ timeout: 20_000 });
            const takeOver = dock.getByRole("button", { name: "Take over" });
            await takeOver.waitFor({ timeout: 20_000 });
            // The Bot's work leads, ahead of the person's own newer question, which waits behind it.
            // at once: the dock shows one request at a time, and the Bot's is the one shown now.
            expect(
              await dock
                .getByRole("heading", { name: personsQuestion().subject })
                .count(),
            ).toBe(0);
            // The design's order: Later, then Take over.
            const later = dock.getByRole("button", { name: "Later" });
            const [laterBox, takeOverBox] = await Promise.all([
              later.boundingBox(),
              takeOver.boundingBox(),
            ]);
            if (!laterBox || !takeOverBox) throw new Error("not drawn");
            expect(takeOverBox.x).toBeGreaterThanOrEqual(
              laterBox.x + laterBox.width - 0.5,
            );
            await styleConversation(page);
            await shoot(
              page,
              shots,
              `dock-take-over-${kind}-${size}-${theme}-${engine}`,
            );

            await takeOver.click();
            // The subthread opens, and it is the person's now.
            await page.waitForURL(`**/channel/${SUBTHREAD}**`);
            await page
              .locator('[data-slot="conversation-header"]')
              .getByRole("heading", { name: subthread().name })
              .waitFor({ timeout: 20_000 });
            await box(page).waitFor({ timeout: 20_000 });
            await expectSettled(() =>
              page.locator('[data-slot="driver-bar"]').count(),
            ).toBe(0);
            // The question still waits, in the subthread's dock, with nothing left to take over.
            const here = page.getByRole("region", { name: "Pending requests" });
            await here
              .getByRole("heading", { name: question().subject })
              .waitFor({ timeout: 20_000 });
            await expectSettled(() =>
              here.getByRole("button", { name: "Take over" }).count(),
            ).toBe(0);
            // The server's one move, naming the run the screen last read.
            expect(takeOvers).toEqual([{ expectedRun: RUN }]);
            await styleConversation(page);
            await shoot(
              page,
              shots,
              `dock-taken-over-${kind}-${size}-${theme}-${engine}`,
            );
            await page.close();
          }
      });
});
