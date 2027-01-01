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
 * A SEND WITH NO BOX OF ITS OWN, CUT OFF AS ITS PAGE GOES, IS NEVER LOST AND NEVER SENT TWICE.
 *
 * A starter, a button a Bot drew and a new conversation's first message (typed on Home) have no box
 * of their own: when one fails, its words go in the conversation's box (`putInBox`). A page that goes
 * away while the run's request is out sees that request fail even when the server has the message,
 * and put the words in the box all the same: the next page showed the message, its answer, and the
 * same words in the box, ready to send twice (CI on #4776). Now what went in is recorded under the
 * message's id, and the next page takes it out again when the thread has that id, unless the person
 * changed the words since (`takeBackDelivered`). A message typed in the box, whose words the box
 * puts back itself (composer.tsx), is recorded and settled the same way. A message the server never
 * got comes back in the box and is said as not sent, as before.
 *
 * The page hears a failure while the server has the message: the runtime stores the run and answers
 * 502, as a proxy cut off mid-request does; the page is then loaded again. The real conversation
 * (`ChannelChat`) against `conversation-browser-scene.ts`; the page is `send-fails-no-box.fixture.tsx`.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/send-leaves-with-page-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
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
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};

const OFFER_TOOL = "offer_next_step";
const OFFER_ASK = "Offer me a next step.";
const OFFERED = "Draft the launch email";
const ANSWER = "On it.";

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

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

async function mainChatServer(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (runs !== "go" && path.endsWith("/run")) {
    const body = (await request.json()) as { messages?: Said[] };
    const person = lastSaid(body);
    if (runs === "never") return json({ detail: "Unavailable." }, 503);
    if (person?.id) takenIds.push(person.id);
    server.scene().posted.push(body);
    server.scene().stored = [
      ...server.scene().stored,
      ...(person ? [person] : []),
      { id: `answer-${takenIds.length}`, role: "assistant", content: ANSWER },
    ];
    return json({ detail: "Bad gateway." }, 502);
  }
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
    return json({ bots: [LEAD], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/requests`)
    return json({
      requests: [],
      counts: { open: 0, later: 0 },
      nextCursor: null,
    });
  if (path === `${ORGANIZATION}/people/me/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  if (
    path === `${ORGANIZATION}/conversations` &&
    url.searchParams.has("subthreadsOf")
  )
    return json({ conversations: [], nextCursor: null });
  if (path.endsWith("/files")) return json({ items: [], nextCursor: null });
  return undefined;
}

/** The run that draws the Bot's button, as the runtime streams it. */
function offer({ runId, person }: { runId: string; person: string }) {
  if (!person.includes(OFFER_ASK)) return undefined;
  const lineId = `said-${runId}`;
  const callId = `offer-${runId}`;
  const args = JSON.stringify({ label: OFFERED });
  const line = "Here is one to start with.";
  return {
    events: [
      { type: "TEXT_MESSAGE_START", messageId: lineId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: lineId, delta: line },
      { type: "TEXT_MESSAGE_END", messageId: lineId },
      {
        type: "TOOL_CALL_START",
        toolCallId: callId,
        toolCallName: OFFER_TOOL,
        parentMessageId: lineId,
      },
      { type: "TOOL_CALL_ARGS", toolCallId: callId, delta: args },
      { type: "TOOL_CALL_END", toolCallId: callId },
      {
        type: "TOOL_CALL_RESULT",
        messageId: `result-${callId}`,
        toolCallId: callId,
        content: "Shown.",
        role: "tool",
      },
    ],
    stored: [
      {
        id: lineId,
        role: "assistant",
        content: line,
        toolCalls: [
          {
            id: callId,
            type: "function",
            function: { name: OFFER_TOOL, arguments: args },
          },
        ],
      },
      {
        id: `result-${callId}`,
        role: "tool",
        toolCallId: callId,
        content: "Shown.",
      },
    ],
  };
}

const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: ANSWER,
    fixture: "send-fails-no-box.fixture.tsx",
    also: mainChatServer,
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
  runs = "go";
  takenIds = [];
});

async function open(engine: string, path = `/channel/${CONVERSATION}`) {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}${path}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor({ timeout: 30_000 });
  return page;
}

/** The page loaded again, as a reload or the tab opened again after it went. */
async function loadAgain(page: Page) {
  await page.reload();
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor({ timeout: 30_000 });
}

async function send(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.type(text);
  await sendable(page);
  await page.locator('[data-slot="composer-send"]').click();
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

/** The Bot's starter in its empty main chat's first view: pressed, and the words it sends. */
const STARTER: NoBoxSend = {
  name: "a starter",
  async send(page) {
    const button = page.locator(".first-greeting").getByRole("button").first();
    await button.waitFor({ timeout: 30_000 });
    // at once: the starter is drawn (waited for above), and its words don't change.
    const words = (await button.innerText()).trim();
    await button.click();
    return words;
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
  {
    name: "a button a Bot drew",
    async send(page) {
      const before = runs;
      runs = "go";
      await send(page, OFFER_ASK);
      const button = page.getByRole("button", { name: OFFERED });
      await button.waitFor({ timeout: 30_000 });
      await expectSettled(() => server.scene().current?.over).toBe(true);
      await expectSettled(() =>
        page.locator('[data-slot="composer-stop"]').count(),
      ).toBe(0);
      runs = before;
      await button.click();
      return OFFERED;
    },
  },
  {
    name: "a new conversation's first message, typed on Home",
    path: "/home",
    async send(page) {
      const words = "Draft the renewal note for Northwind.";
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
          await page.getByText(ANSWER).first().waitFor({ timeout: 30_000 });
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

    for (const engine of engines)
      test(`words the server has, changed by the person in the box since: left as they are, in ${engine}`, async () => {
        const page = await open(engine);
        runs = "taken";
        const words = await STARTER.send(page);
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
        await page.getByText(ANSWER).first().waitFor({ timeout: 30_000 });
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
