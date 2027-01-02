import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { botGrantsBody } from "./bot-grants-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT_ID,
  box,
  CONVERSATION,
  type ConversationServer,
  sendable,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * CARDS A BOT ASKS IN ONE STEP, IN THE DOCK, ONE AFTER ANOTHER.
 *
 * People hit this: a Bot drew two choice cards in one step, "Which colour?" and "Which size?". The
 * app answers them one after another: the second card is live only once the first is answered.
 * Three things went wrong in the dock:
 *
 * - It could open on the second card, which couldn't take an answer yet, with only "Show in
 *   conversation", while that card read "Preparing the question...".
 * - Answered in the dock, the first card stayed on screen, "Which colour?" 1 / 2, with the size card
 *   live in the chat below. The server lists a card as waiting until the conversation's next run
 *   carries its answer, and that run waits for both.
 * - The size card, answered on the card, came back in the dock as closed elsewhere, "Answered ...
 *   Outcome unknown": nothing told the dock this tab had answered it.
 *
 * Now the dock opens on the card that can take an answer, shows the other's answers held until its
 * turn, moves on the moment one is answered, here or on the card, and never reports back what the
 * person just did. For a Bot built into OpenBot and for a stock AG-UI Bot that knows nothing about
 * OpenBot: both draw the same plain AG-UI tool calls. The dock's read of the list and the step's
 * cards land in either order, so each order is forced by holding the step: the list first, the cards
 * first, both at once, and the first card answered before the dock hears of either.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/dock-cards-in-turn-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the screens.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const REQUESTS = `${ORGANIZATION}/people/me/requests`;
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;
const THREAD = "launch-thread";

const BASE_BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  defaultModel: null,
  visibility: "private" as const,
};
/** The two Bots every case runs for: one OpenBot built in, and a stock AG-UI agent connected to it. */
const BOTS = {
  "built-in": {
    ...BASE_BOT,
    name: "General Assistant",
    packageBotId: BOT_ID as string | null,
    runsOnOpenBotModel: true,
  },
  "stock AG-UI": {
    ...BASE_BOT,
    name: "Stock agent",
    packageBotId: null as string | null,
    runsOnOpenBotModel: false,
  },
};
type Which = keyof typeof BOTS;
let which: Which = "built-in";

const COLOUR = {
  id: "colour",
  title: "Which colour?",
  options: [
    { id: "red", label: "Red" },
    { id: "blue", label: "Blue" },
  ],
};
const SIZE = {
  id: "size",
  title: "Which size?",
  options: [
    { id: "small", label: "Small" },
    { id: "large", label: "Large" },
  ],
};
const CARDS = [COLOUR, SIZE];
const RAISED = "2027-01-02T06:42:31.847Z";

/** A card's request as the server lists it: answered in its conversation, raised with the step. */
function cardRequest(card: typeof COLOUR) {
  return {
    id: `request-${card.id}`,
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT_ID,
    askingBotId: BOT_ID,
    conversationId: CONVERSATION,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "conversation",
    subject: card.title,
    message: null,
    options: card.options.map((option) => option.label),
    raisedAt: RAISED,
    updatedAt: RAISED,
    expiresAt: null,
    interruptId: null,
    toolCallId: card.id,
    responseSchema: null,
    source: { kind: "card", id: `${THREAD}:${card.id}` },
    job: null,
    later: null,
    receipt: null as Record<string, unknown> | null,
  };
}
type Shown = ReturnType<typeof cardRequest>;

const CITY = {
  id: "city",
  title: "Which city?",
  options: [
    { id: "london", label: "London" },
    { id: "paris", label: "Paris" },
  ],
};
const DAY = {
  id: "day",
  title: "Which day?",
  options: [
    { id: "monday", label: "Monday" },
    { id: "friday", label: "Friday" },
  ],
};

/**
 * A question the Bot asked with OpenBot's question tool, as the server lists it: answered here, in
 * the dock, raised with its step. The server raises a step's requests at one moment and lists them
 * in the order the model asked them; the id it gives says nothing the dock reads.
 */
function questionRequest(question: typeof CITY, id: string): Shown {
  return {
    ...cardRequest(question),
    id,
    answeredIn: "here",
    toolCallId: `toolu_${question.id}`,
    source: { kind: "question", id: `question-${question.id}` },
  };
}

/** What waits now; what the server closed, with the receipt an older server wrote for a card. */
let open: Shown[] = [];
let closed: Shown[] = [];

/**
 * The Bot's step, held by the test to set the order of what happens: its cards are drawn, and the
 * first takes an answer, only once it is let go. Let go at once unless a case holds it.
 */
let stepGoes: Promise<void> = Promise.resolve();
let letStepGo = () => {};
/** Whether the app has asked for the Bot's turn. */
let turnAsked = false;
function holdStep() {
  stepGoes = new Promise<void>((resolve) => {
    letStepGo = resolve;
  });
}

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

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
    return json({ bots: [BOTS[which]], nextCursor: null });
  if (path === BOT_PATH) return json({ bot: BOTS[which] });
  // The Bot's turn goes to the scene's runtime once the case lets its step go.
  if (path.endsWith("/run") && request.method === "POST") {
    turnAsked = true;
    await stepGoes;
    return undefined;
  }
  if (path === `${BOT_PATH}/grants`) return json(botGrantsBody());
  if (path === `${BOT_PATH}/components`) {
    return json({
      components: [
        { name: "askChoice", description: "askChoice" },
        { name: "askApproval", description: "askApproval" },
      ],
      nextCursor: null,
    });
  }
  if (path.endsWith("/components/announce")) return json({ added: [] });
  if (path === REQUESTS) {
    const requests = url.searchParams.get("state") === "closed" ? closed : open;
    return json({
      requests,
      counts: { open: open.length, later: 0 },
      nextCursor: null,
    });
  }
  const one = path.match(/\/people\/me\/requests\/([^/]+)$/);
  if (one) {
    const id = decodeURIComponent(one[1] ?? "");
    const found = [...open, ...closed].find((each) => each.id === id);
    return found
      ? json(found)
      : json({ title: "No such request.", status: 404 }, 404);
  }
  if (path === `${ORGANIZATION}/people/me/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  if (
    path === `${ORGANIZATION}/conversations` &&
    url.searchParams.has("subthreadsOf")
  )
    return json({ conversations: [], nextCursor: null });
  const conversation = path.match(/\/conversations\/([^/]+)$/);
  if (conversation && request.method === "GET")
    return json({
      conversation: {
        id: CONVERSATION,
        name: BOTS[which].name,
        botIds: [BOT_ID],
        threadId: THREAD,
        active: true,
        lastMessageAt: RAISED,
        main: false,
        originConversationId: null,
        driver: "person",
        tookOver: false,
        run: 0,
        work: [],
      },
    });
  return undefined;
}

/** The step that asks both, as plain AG-UI: two calls, no results, so the run waits on the person. */
const ASKING = {
  id: "asking",
  role: "assistant",
  content: "",
  toolCalls: CARDS.map((card) => ({
    id: card.id,
    type: "function",
    function: {
      name: "askChoice",
      arguments: JSON.stringify({ title: card.title, options: card.options }),
    },
  })),
};

/** Each run the Bot took: the first asks, the next carries both answers and replies. */
let runsTaken = 0;

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "dock-cards-in-turn.fixture.tsx",
    also: dockServer,
    turn: ({ runId }) => {
      runsTaken += 1;
      if (runsTaken === 1)
        return {
          events: CARDS.flatMap((card, at) => [
            {
              type: "TOOL_CALL_START",
              toolCallId: card.id,
              toolCallName: "askChoice",
              parentMessageId: ASKING.id,
            },
            {
              type: "TOOL_CALL_ARGS",
              toolCallId: card.id,
              delta: ASKING.toolCalls[at]?.function.arguments ?? "",
            },
            { type: "TOOL_CALL_END", toolCallId: card.id },
          ]),
          stored: [ASKING],
        };
      const reply = `reply-${runId}`;
      return {
        events: [
          { type: "TEXT_MESSAGE_START", messageId: reply, role: "assistant" },
          {
            type: "TEXT_MESSAGE_CONTENT",
            messageId: reply,
            delta: "You chose red and small.",
          },
          { type: "TEXT_MESSAGE_END", messageId: reply },
        ],
        stored: [
          ASKING,
          { id: reply, role: "assistant", content: "You chose red and small." },
        ],
      };
    },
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
  open = [];
  closed = [];
  runsTaken = 0;
  // A step a failed case still holds goes on; the next case's goes at once unless it holds it.
  letStepGo();
  stepGoes = Promise.resolve();
  turnAsked = false;
});

const dock = (page: Page) =>
  page.getByRole("region", { name: "Pending requests" });
const heading = (page: Page) => dock(page).getByRole("heading", { level: 3 });
const inline = (page: Page, card: typeof COLOUR) =>
  page.locator('[data-slot="decision-card"]').filter({ hasText: card.title });
/** The dock's place among what waits, as its pager names it: "1 / 2". */
const pager = (page: Page, fraction: string) =>
  dock(page).getByRole("button", { name: `${fraction}, show all requests` });

async function openConversation(engine: string): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 860 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor({ timeout: 20_000 });
  return page;
}

/** The person asks: the app asks for the Bot's turn, whose step asks both. */
async function asks(page: Page) {
  await box(page).click();
  await page.keyboard.insertText("Ask me two questions at once.");
  await sendable(page);
  await page.locator('[data-slot="composer-send"]').click();
  await expectSettled(() => turnAsked).toBe(true);
}

/** The step's cards drawn, and the first taking an answer: its answers live. */
const firstLive = (page: Page) =>
  expectSettled(async () => {
    const red = inline(page, COLOUR).getByRole("radio", { name: "Red" });
    return (await red.count()) === 1 && (await red.isEnabled());
  }).toBe(true);

/**
 * The server lists both, raised together, in the order the model asked them, and the dock reads
 * them. Not awaited here, so a case can set it off beside something else.
 */
function listed(page: Page) {
  open = [cardRequest(COLOUR), cardRequest(SIZE)];
  return page.evaluate(() => window.readRequestsAgain?.());
}

/**
 * Which lands first: the dock's read of what waits, or the step's cards with the first live. Both
 * come as the step ends, so either can; each order is set here by holding the step, never by a clock.
 */
const ORDERS = {
  "the list read before the first card can take an answer": async (
    page: Page,
  ) => {
    await listed(page);
    await heading(page).waitFor({ timeout: 20_000 });
    letStepGo();
    await firstLive(page);
  },
  "the first card live before the list is read": async (page: Page) => {
    letStepGo();
    await firstLive(page);
    await listed(page);
    await heading(page).waitFor({ timeout: 20_000 });
  },
  "both at once": async (page: Page) => {
    letStepGo();
    await listed(page);
    await firstLive(page);
    await heading(page).waitFor({ timeout: 20_000 });
  },
};
type Order = keyof typeof ORDERS;

/** The conversation's next run, with both answers: the server closes both, as an older server did. */
async function carriedOn(page: Page) {
  await expectSettled(() => runsTaken).toBe(2);
  const resumed = server.scene().posted.at(-1) as {
    messages: { role: string; toolCallId?: string; content?: string }[];
  };
  const results = resumed.messages.filter((message) => message.role === "tool");
  expect(
    Object.fromEntries(
      results.map((result) => [
        result.toolCallId,
        JSON.parse(result.content ?? "{}"),
      ]),
    ),
  ).toEqual({
    colour: { choice: "red", label: "Red" },
    size: { choice: "small", label: "Small" },
  });
  closed = open.map((request) => ({
    ...request,
    state: "answered",
    receipt: {
      closedAt: new Date().toISOString(),
      answeredBy: "sam",
      via: "app",
      version: 1,
      reason: null,
      outcome: "unknown",
      message: null,
    },
  }));
  open = [];
  await page.evaluate(() => window.readRequestsAgain?.());
  await page.getByText("You chose red and small.").waitFor({ timeout: 20_000 });
}

/** The second card, in the dock alone: live, and no count of one. */
async function secondAlone(page: Page) {
  await expectSettled(() => heading(page).textContent()).toBe(SIZE.title);
  await expectSettled(() =>
    dock(page).getByRole("button", { name: "Small" }).isEnabled(),
  ).toBe(true);
  await expectSettled(() =>
    dock(page)
      .getByRole("button", { name: /show all requests/ })
      .count(),
  ).toBe(0);
}

/** Both carried on to the Bot: the dock is gone, and says nothing of either closing elsewhere. */
async function nothingReportedBack(page: Page) {
  await expectSettled(() => dock(page).count()).toBe(0);
  await carriedOn(page);
  await expectSettled(() => dock(page).count()).toBe(0);
  await expectSettled(() => page.getByText("Outcome unknown").count()).toBe(0);
}

describe.skipIf(!asked)("cards a Bot asks in one step, in the dock", () => {
  for (const engine of engines)
    for (const bot of Object.keys(BOTS) as Which[]) {
      for (const order of Object.keys(ORDERS) as Order[])
        test(`open on the one that can take an answer and move on once it is answered, with ${order}, for a ${bot} Bot, in ${engine}`, async () => {
          which = bot;
          holdStep();
          const page = await openConversation(engine);
          await asks(page);
          await ORDERS[order](page);
          await styleConversation(page);

          // Opened on the card that can take an answer now, of two.
          await expectSettled(() => heading(page).textContent()).toBe(
            COLOUR.title,
          );
          await pager(page, "1 / 2").waitFor();
          await expectSettled(() =>
            dock(page).getByRole("button", { name: "Red" }).isEnabled(),
          ).toBe(true);
          const shot = `${engine}-${bot}-${order}`.replaceAll(" ", "-");
          await shoot(page, shots, `cards-in-turn-first-${shot}`);

          // The other shows its answers, held until its turn: never "Show in conversation" alone.
          await dock(page)
            .getByRole("button", { name: "Next request" })
            .click();
          await expectSettled(() => heading(page).textContent()).toBe(
            SIZE.title,
          );
          for (const label of ["Small", "Large"])
            await expectSettled(() =>
              dock(page).getByRole("button", { name: label }).isDisabled(),
            ).toBe(true);
          await shoot(page, shots, `cards-in-turn-held-${shot}`);
          await dock(page)
            .getByRole("button", { name: "Previous request" })
            .click();

          // Answered in the dock: the next takes its place at once, live, with no count of one.
          await dock(page).getByRole("button", { name: "Red" }).click();
          await secondAlone(page);
          await shoot(page, shots, `cards-in-turn-next-${shot}`);

          // Answered on its card: the dock lets it go, and says nothing of it closing elsewhere.
          await inline(page, SIZE)
            .getByRole("button", { name: "Small" })
            .click();
          await nothingReportedBack(page);
          await shoot(page, shots, `cards-in-turn-done-${shot}`);
        });

      /*
       * The first answered on its card before the dock hears of either: the dock opens on the second
       * alone, and the second, answered in the dock, goes too.
       */
      test(`the first answered on its card before the list is read, for a ${bot} Bot, in ${engine}`, async () => {
        which = bot;
        const page = await openConversation(engine);
        await asks(page);
        await firstLive(page);
        await inline(page, COLOUR).getByRole("button", { name: "Red" }).click();
        await expectSettled(() =>
          inline(page, SIZE).getByRole("radio", { name: "Small" }).isEnabled(),
        ).toBe(true);
        await listed(page);
        await heading(page).waitFor({ timeout: 20_000 });
        await secondAlone(page);
        await dock(page).getByRole("button", { name: "Small" }).click();
        await nothingReportedBack(page);
      });
    }
});

/*
 * QUESTIONS A BOT ASKS IN ONE STEP, IN THE ORDER IT ASKED THEM. People saw the dock open on question 2
 * reading "1 / 2" with question 2's words: the server listed a step's questions in no set order, and
 * the dock kept whatever it was given. The server lists them in the model's order now, raised at one
 * moment; the dock keeps that order, whatever their ids, and opens on question 1 with its own words and
 * answers.
 */
describe.skipIf(!asked)("questions a Bot asks in one step, in the dock", () => {
  for (const engine of engines)
    for (const bot of Object.keys(BOTS) as Which[])
      test(`opens on question 1, with its words and its answers, for a ${bot} Bot, in ${engine}`, async () => {
        which = bot;
        const page = await openConversation(engine);
        // Ids that sort against the order asked: the dock reads the list's order, never the ids.
        open = [
          questionRequest(CITY, "rq_zz-city"),
          questionRequest(DAY, "rq_aa-day"),
        ];
        await page.evaluate(() => window.readRequestsAgain?.());
        await heading(page).waitFor({ timeout: 20_000 });
        await styleConversation(page);
        await expectSettled(() => heading(page).textContent()).toBe(CITY.title);
        await pager(page, "1 / 2").waitFor();
        for (const option of CITY.options)
          await expectSettled(() =>
            dock(page).getByRole("button", { name: option.label }).count(),
          ).toBe(1);
        await expectSettled(() =>
          dock(page).getByRole("button", { name: "Monday" }).count(),
        ).toBe(0);
        await shoot(
          page,
          shots,
          `questions-in-order-${engine}-${bot}`.replaceAll(" ", "-"),
        );
        // The next is question 2, second.
        await dock(page).getByRole("button", { name: "Next request" }).click();
        await expectSettled(() => heading(page).textContent()).toBe(DAY.title);
        await pager(page, "2 / 2").waitFor();
      });
});
