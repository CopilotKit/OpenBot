import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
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
  sendable,
  startConversationServer,
  typed,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(180_000);

/**
 * A SEND WITH NO BOX OF ITS OWN, CUT OFF AS ITS PAGE GOES, IS NEVER LOST AND NEVER SENT TWICE. NOR
 * IS ONE TYPED IN THE BOX, WHOSE WORDS THE BOX PUTS BACK ITSELF.
 *
 * A starter, a button a Bot drew and a new conversation's first message (typed on Home) have no box
 * of their own: when one fails, its words go in the conversation's box (`putInBox`). A page that goes
 * away while the run's request is out sees that request fail even when the server has the message,
 * and put the words in the box all the same: the next page showed the message, its answer, and the
 * same words in the box, ready to send twice. Now what went in is recorded under the message's id,
 * and the next page takes it out again when the thread has that id, unless the person changed the
 * words since (`takeBackDelivered`). A message the server never got comes back in the box and is
 * said as not sent, as before.
 *
 * The page hears a failure while the server has the message: the runtime stores the run and answers
 * 502, as a proxy cut off mid-request does; the page is then loaded again. The real conversation
 * (`ChannelChat`) against `conversation-browser-scene.ts`; the page is `send-fails-out-loud.fixture.tsx`.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/send-leaves-with-page-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
  // One OpenBot starts with, so it offers the starter tasks (shared/starter-tour.ts).
  packageBotId: "personal-assistant",
};

/** What the person asks that the Bot answers with a button (`offer_next_step`, the fixture's). */
const ASKS_FOR_STEP = "What should I do next?";
/** The button the Bot draws, and what it asks in the person's name. */
const BUTTON = "Draft the renewal note";
const BUTTON_ASKS = "Draft the renewal note for Northwind.";
const ANSWER = "On it.";

type Said = { id?: string; role: string; content?: unknown };
const lastSaid = (body: { messages?: Said[] } | null | undefined) =>
  body?.messages?.filter((message) => message.role === "user").at(-1);
const wordsOf = (said: Said | undefined) =>
  typeof said?.content === "string"
    ? said.content
    : JSON.stringify(said?.content ?? "");

/**
 * How the runtime takes the runs from here on: as it does; `taken`, stored with an answer while the
 * page hears 502; `never`, refused with 503 before the server has anything.
 */
let runs: "go" | "taken" | "never" = "go";
/** Every run the runtime took (`taken`), by the id of the person's message. */
let takenIds: string[] = [];

let server: ConversationServer;

async function also(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (runs !== "go" && path.endsWith("/run")) {
    const body = (await request.json()) as { messages?: Said[] };
    const person = lastSaid(body);
    if (runs === "never")
      return Response.json({ detail: "Unavailable." }, { status: 503 });
    if (person?.id) takenIds.push(person.id);
    server.scene().posted.push(body);
    server.scene().stored = [
      ...server.scene().stored,
      ...(person ? [person] : []),
      { id: `answer-${takenIds.length}`, role: "assistant", content: ANSWER },
    ];
    return Response.json({ detail: "Bad gateway." }, { status: 502 });
  }
  if (path === `${ORGANIZATION}/bots/${BOT_ID}`)
    return Response.json({ bot: BOT });
  if (path === `${ORGANIZATION}/bots`)
    return Response.json({ bots: [BOT], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/preferences`)
    return Response.json({
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      // The starter tasks are offered in this conversation.
      starterTourChannelId: CONVERSATION,
    });
  return undefined;
}

/** The run that draws the Bot's button, as the runtime streams it. */
function offer({ runId, person }: { runId: string; person: string }) {
  if (person !== ASKS_FOR_STEP) return undefined;
  const callId = `offer-${runId}`;
  const stepId = `step-${runId}`;
  const args = JSON.stringify({ label: BUTTON, ask: BUTTON_ASKS });
  return {
    events: [
      {
        type: "TOOL_CALL_START",
        toolCallId: callId,
        toolCallName: "offer_next_step",
        parentMessageId: stepId,
      },
      { type: "TOOL_CALL_ARGS", toolCallId: callId, delta: args },
      { type: "TOOL_CALL_END", toolCallId: callId },
      {
        type: "TOOL_CALL_RESULT",
        messageId: `result-${callId}`,
        toolCallId: callId,
        content: "Offered.",
        role: "tool",
      },
    ],
    stored: [
      {
        id: stepId,
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: callId,
            type: "function",
            function: { name: "offer_next_step", arguments: args },
          },
        ],
      },
      {
        id: `result-${callId}`,
        role: "tool",
        toolCallId: callId,
        content: "Offered.",
      },
    ],
  };
}

const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: ANSWER,
    fixture: "send-fails-out-loud.fixture.tsx",
    also,
    turn: offer,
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
  server?.holdsRuns(false);
  server?.firstRunInCreate(false);
  runs = "go";
  takenIds = [];
});

/** A page of its own, in a browser context of its own, so nothing one test kept reaches the next. */
async function open(engine: string, path = `/channel/${CONVERSATION}`) {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  });
  atTestEnd(() => context.close());
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}${path}`);
  await box(page).waitFor({ timeout: 30_000 });
  return page;
}

/** The page loaded again, as a reload or the tab opened again after it went. */
async function loadAgain(page: Page) {
  await page.reload();
  await box(page).waitFor({ timeout: 30_000 });
}

async function send(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.type(text);
  await sendable(page);
  await page.getByRole("button", { name: "Send message" }).click();
}

const notice = (page: Page) =>
  page.getByRole("group", { name: "How the turn ended" });

/** What the browser keeps of the conversation's box, as the next page reads it. */
const keptDrafts = (page: Page) =>
  page.evaluate(
    (name) =>
      Object.keys(localStorage)
        .filter((key) => key.endsWith(name))
        .map((key) => localStorage.getItem(key) ?? "")
        .join("\n"),
    encodeURIComponent(`conversation:${CONVERSATION}`),
  );

type NoBoxSend = {
  name: string;
  path?: string;
  send: (page: Page) => Promise<string>;
};

/** A starter task in the conversation: pressed, and the words it sends (their start). */
const STARTER: NoBoxSend = {
  name: "a starter",
  async send(page) {
    const starter = page
      .getByRole("region", { name: "Starter tasks" })
      .getByRole("button", { name: "Chart Hacker News" });
    await starter.waitFor({ timeout: 30_000 });
    await starter.click();
    return "Use web search to find the top 10 stories";
  },
};

/** A button the Bot drew, from a turn that went: pressed once the turn is over. */
const BOTS_BUTTON: NoBoxSend = {
  name: "a button a Bot drew",
  async send(page) {
    const before = runs;
    runs = "go";
    await send(page, ASKS_FOR_STEP);
    const button = page.getByRole("log").getByRole("button", { name: BUTTON });
    await button.waitFor({ timeout: 30_000 });
    await expectSettled(() => server.scene().current?.over).toBe(true);
    await expectSettled(() =>
      page.getByRole("button", { name: "Stop the Bot" }).count(),
    ).toBe(0);
    runs = before;
    await button.click();
    return BUTTON_ASKS;
  },
};

/**
 * The three sends with no box of their own, and a message typed in the box, whose words the box
 * puts back itself (composer.tsx): each sends its words, and answers them.
 */
const SENDS: NoBoxSend[] = [
  STARTER,
  {
    name: "a message typed in the box",
    async send(page) {
      const words = "Check the Northwind renewal date.";
      await send(page, words);
      return words;
    },
  },
  BOTS_BUTTON,
  {
    name: "a new conversation's first message, typed on Home",
    path: "/home",
    async send(page) {
      const words = "What meetings do I have today?";
      await send(page, words);
      await expectSettled(() => new URL(page.url()).pathname).toBe(
        `/channel/${CONVERSATION}`,
      );
      return words;
    },
  },
];

/** The send failed on this page: said, and its words in the box. */
async function failedHere(page: Page, words: string) {
  await notice(page).getByRole("alert").waitFor({ timeout: 30_000 });
  await expectSettled(async () =>
    (await typed(page)).trim().startsWith(words),
  ).toBe(true);
}

describe.skipIf(!asked)(
  "a send with no box of its own, cut off as its page goes",
  () => {
    for (const engine of engines)
      for (const kind of SENDS) {
        test(`${kind.name}, which the server has: the next page's box is empty, nothing is said, and it went once, in ${engine}`, async () => {
          const page = await open(engine, kind.path);
          runs = "taken";
          const words = await kind.send(page);
          await failedHere(page, words);
          await expectSettled(() => takenIds.length).toBe(1);

          runs = "go";
          await loadAgain(page);
          await page
            .getByRole("log")
            .getByText(ANSWER)
            .first()
            .waitFor({ timeout: 30_000 });
          await expectSettled(async () => (await typed(page)).trim()).toBe("");
          await expectSettled(async () =>
            (await keptDrafts(page)).includes(words),
          ).toBe(false);
          await expectSettled(() => notice(page).count()).toBe(0);
          const sentUnder = server
            .scene()
            .posted.filter(
              (run) =>
                lastSaid(run as { messages?: Said[] })?.id === takenIds[0],
            );
          expect(sentUnder).toHaveLength(1);
        });

        test(`${kind.name}, which the server never got: back in the next page's box, said as not sent, in ${engine}`, async () => {
          const page = await open(engine, kind.path);
          runs = "never";
          const words = await kind.send(page);
          await failedHere(page, words);

          runs = "go";
          await loadAgain(page);
          await expectSettled(async () =>
            (await typed(page)).trim().startsWith(words),
          ).toBe(true);
          await notice(page).getByRole("alert").waitFor({ timeout: 30_000 });
          await notice(page)
            .getByRole("button", { name: "Try again" })
            .waitFor({ timeout: 30_000 });
          expect(
            server
              .scene()
              .posted.filter((run) =>
                wordsOf(lastSaid(run as { messages?: Said[] })).startsWith(
                  words,
                ),
              ),
          ).toHaveLength(0);
        });
      }

    /*
     * The Bot's button, whose words sit on one line of the box, so End reaches their end in every
     * engine (a starter's run over several lines, where End stops at the line's end).
     */
    for (const engine of engines)
      test(`words the server has, changed by the person in the box since: left as they are, in ${engine}`, async () => {
        const page = await open(engine);
        runs = "taken";
        const words = await BOTS_BUTTON.send(page);
        await failedHere(page, words);
        await box(page).click();
        await page.keyboard.press("End");
        await page.keyboard.type(" and keep it short");
        const changed = `${words} and keep it short`;
        await expectSettled(async () =>
          (await keptDrafts(page)).includes(changed),
        ).toBe(true);

        runs = "go";
        await loadAgain(page);
        await page
          .getByRole("log")
          .getByText(ANSWER)
          .first()
          .waitFor({ timeout: 30_000 });
        await expectSettled(async () => (await typed(page)).trim()).toBe(
          changed,
        );
        expect(takenIds).toHaveLength(1);
      });
  },
);

/*
 * A MESSAGE SENT FROM HOME, THE PAGE RELOADED AT ANY STEP OF ITS WAY INTO THE CONVERSATION, IS NEVER
 * LOST. Found on staging: sent from Home, reloaded as the address became the conversation's, the
 * message was nowhere (not in the chat, never at the server, the box empty, nothing said), in
 * Chromium. The copy the browser keeps of it was written only once the page held its lock, a moment
 * after the send, and a page reloaded in that moment never wrote it. Each step here reloads the page
 * before the run reaches the server (the browser holds its request): the words come back in the box,
 * it says the message wasn't sent, and Try again sends it once.
 */
describe.skipIf(!asked)(
  "a message sent from Home, the page reloaded before it went",
  () => {
    const WORDS = "What meetings do I have today?";
    const sentWith = () =>
      server
        .scene()
        .posted.filter((run) =>
          wordsOf(lastSaid(run as { messages?: Said[] })).startsWith(WORDS),
        ).length;
    const steps: {
      name: string;
      reached: (page: Page, runAsked: Promise<void>) => Promise<void>;
    }[] = [
      {
        name: "the moment the address is the conversation's",
        reached: (page) =>
          page.waitForURL(`**/channel/${CONVERSATION}**`, {
            waitUntil: "commit",
          }),
      },
      {
        name: "the moment its run is asked for",
        reached: (_, runAsked) => runAsked,
      },
    ];
    for (const engine of engines)
      for (const step of steps)
        test(`${step.name}: back in the box, said as not sent, and Try again sends it once, in ${engine}`, async () => {
          const page = await open(engine, "/home");
          /*
           * Every run asked for until Try again is held, never answered: the reload takes one down with
           * the page. A page that sent it again by itself would be held too, and counted below.
           */
          let letThrough = false;
          let heldRuns = 0;
          let asked: () => void = () => {};
          const runAsked = new Promise<void>((resolve) => {
            asked = resolve;
          });
          await page.route(
            (url) => url.pathname.endsWith("/run"),
            (route) => {
              if (letThrough) return route.continue();
              heldRuns += 1;
              asked();
            },
          );
          const reached = step.reached(page, runAsked);
          await send(page, WORDS);
          await reached;
          await page.reload();
          await box(page).waitFor({ timeout: 30_000 });
          await expectSettled(async () =>
            (await typed(page)).trim().startsWith(WORDS),
          ).toBe(true);
          // Once: a first message has one kept copy by then, never one put back on top of another.
          await expectSettled(async () => (await typed(page)).trim()).toBe(
            WORDS,
          );
          const again = notice(page).getByRole("button", { name: "Try again" });
          await again.waitFor({ timeout: 30_000 });
          // at once: the notice is drawn (above); nothing reached the server, and no page sent it again.
          expect(sentWith()).toBe(0);
          expect(heldRuns).toBeLessThanOrEqual(1);
          letThrough = true;
          await again.click();
          await expectSettled(sentWith).toBe(1);
          await expectSettled(async () => (await typed(page)).trim()).toBe("");
          // at once: the run was taken (above); one send, never two.
          expect(sentWith()).toBe(1);
        });
  },
);
