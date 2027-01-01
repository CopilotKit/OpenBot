import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { approvalInboxResponse } from "./approvals-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT_ID,
  box,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  typed,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * A MESSAGE SENT FROM HOME INTO A BOT'S CHAT THAT WAITS ON A QUESTION, IN A REAL BROWSER.
 *
 * FOUND ON STAGING (1.5, builds 270 and 271, every run): the Bot's chat held a question it asked,
 * and a message sent from Home with the pill on that Bot opened the chat, said the Bot was thinking,
 * and was gone. It was never stored, the Bot was never asked, the box was empty, and the dock of
 * what the Bot waits on was not there. Sent from the chat itself it went; sent from Home with no
 * question waiting it went.
 *
 * Home's Send is the real composer handing its words to the conversation as Home does
 * (`sendOnOpen`, then the conversation opens and its own box sends them). The conversation is the
 * real one, against a server that plays the API, the requests API and the runtime.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/home-handoff-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. OPENBOT_APP_SHOTS=<dir>
 * saves each screen.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const REQUESTS = `${ORGANIZATION}/people/me/requests`;
const THREAD = "launch-thread";
const QUESTION = "Which city should I use for the forecast?";

/** What the thread holds: the person asked, and the Bot asked back. */
const ASKED = [
  { id: "person-1", role: "user", content: "What's the forecast tonight?" },
  {
    id: "asks",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "ask-call",
        type: "function",
        function: {
          name: "ask_person",
          arguments: JSON.stringify({ question: QUESTION }),
        },
      },
    ],
  },
  {
    id: "asked",
    role: "tool",
    toolCallId: "ask-call",
    content:
      "Put to the person in the source conversation; the question is saved awaiting their reply",
  },
];

/** The question, as the requests API lists it. */
const REQUEST = {
  id: "q-1",
  version: 1,
  kind: "question",
  state: "open",
  botId: BOT_ID,
  askingBotId: BOT_ID,
  conversationId: CONVERSATION,
  askedFor: "sam",
  canAnswer: true,
  answeredIn: "here",
  subject: QUESTION,
  message: null,
  raisedAt: "2026-12-31T10:00:00.000Z",
  updatedAt: "2026-12-31T10:00:00.000Z",
  expiresAt: null,
  interruptId: null,
  toolCallId: "ask-call",
  responseSchema: null,
  source: { kind: "question", id: "q-1" },
  job: null,
  later: null,
  receipt: null,
};

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** The runs the runtime is asked for from here on fail as a server that is down (503). */
let runsFail = false;

async function handoffServer(request: Request): Promise<Response | undefined> {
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
  if (runsFail && path.endsWith("/run"))
    return json({ detail: "The runtime is unavailable." }, 503);
  if (path === REQUESTS)
    return json({
      requests: [REQUEST],
      counts: { open: 1, later: 0 },
      nextCursor: null,
    });
  return approvalInboxResponse(path, {
    questions: [
      {
        id: "q-1",
        botId: BOT_ID,
        conversationBotId: BOT_ID,
        threadId: THREAD,
        channelId: CONVERSATION,
        question: QUESTION,
      },
    ],
  });
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "Chicago it is.",
    fixture: "home-handoff.fixture.tsx",
    also: handoffServer,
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
  runsFail = false;
  if (server) server.scene().stored = ASKED;
});

const LAPTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

async function openHome(
  engine: string,
  window: { width: number; height: number },
  /** The roster says the conversation is working (the fixture's `busy`). */
  rosterBusy = false,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const phone = window.width < 600;
  const page = await browser.newPage({
    viewport: window,
    reducedMotion: "reduce",
    ...(phone ? { hasTouch: true, isMobile: engine === "chromium" } : {}),
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(
    `${server.origin}/home?theme=light${rosterBusy ? "&busy=1" : ""}`,
  );
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor({ timeout: 30_000 });
  return page;
}

/** How many runs the runtime took whose last words from the person are `text`. */
const runsOf = (text: string) =>
  server
    .scene()
    .posted.filter((run) =>
      JSON.stringify(
        (run.messages as { role: string }[] | undefined)
          ?.filter((message) => message.role === "user")
          .at(-1) ?? null,
      ).includes(text),
    ).length;
/** Whether the runtime was asked to run a turn whose last words from the person are `text`. */
const ran = (text: string) => runsOf(text) > 0;

async function sendFromHome(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send message" }).click();
  await page.waitForURL(new RegExp(`/channel/${CONVERSATION}`));
}

describe.skipIf(!asked)("a message sent from Home into a Bot's chat", () => {
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`with a question waiting lands: the Bot is asked and the dock shows, on a ${size} in ${engine}`, async () => {
        const page = await openHome(engine, window);
        const text = "Outline the launch plan.";
        await sendFromHome(page, text);
        // The Bot is asked, with the person's words.
        await expectSettled(() => ran(text)).toBe(true);
        // Their words are in the conversation, once.
        await expectSettled(() =>
          page.getByRole("log").getByText(text, { exact: true }).count(),
        ).toBe(1);
        // The dock of what the Bot waits on is there.
        await page
          .getByRole("region", { name: "Pending requests" })
          .waitFor({ timeout: 20_000 });
        await shoot(page, shots, `home-handoff-${size}-${engine}`);
      });

  /*
   * FOUND IN THE END-TO-END RUN (1.5, builds 270 to 275): the account's chat had a turn going that
   * another browser sent, and the message sent from Home while it went was never sent at all.
   */
  for (const engine of engines)
    test(`while a turn sent from another device goes on is kept and sent once it ends, in ${engine}`, async () => {
      const other = server.elsewhere("Check the other city too.");
      const page = await openHome(engine, LAPTOP);
      const text = "Outline the launch plan.";
      await sendFromHome(page, text);
      // Seen at once, as the person's own message, whatever it waits for.
      await expectSettled(() =>
        page.getByRole("log").getByText(text, { exact: true }).count(),
      ).toBe(1);
      await shoot(page, shots, `home-handoff-while-working-${engine}`);
      other.finish();
      // Sent once the other turn is over, once.
      await expectSettled(() => runsOf(text)).toBe(1);
      await expectSettled(() =>
        page.getByRole("log").getByText(text, { exact: true }).count(),
      ).toBe(1);
      await page
        .getByRole("region", { name: "Pending requests" })
        .waitFor({ timeout: 20_000 });
    });

  for (const engine of engines)
    test(`that cannot be sent is never dropped: it says so, keeps the words, and Try again sends it once, in ${engine}`, async () => {
      runsFail = true;
      const page = await openHome(engine, LAPTOP);
      const text = "Draft the renewal note.";
      await sendFromHome(page, text);
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      // The words are kept: back in the box, to go from there.
      await expectSettled(async () => (await typed(page)).includes(text)).toBe(
        true,
      );
      await shoot(page, shots, `home-handoff-failed-${engine}`);
      runsFail = false;
      await again.click();
      // Sent once: one run carries it, the conversation shows it once, and the box is empty.
      await expectSettled(() => runsOf(text)).toBe(1);
      await expectSettled(() =>
        page.getByRole("log").getByText(text, { exact: true }).count(),
      ).toBe(1);
      await expectSettled(() => again.count()).toBe(0);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      expect(runsOf(text)).toBe(1);
    });

  /*
   * FOUND ON STAGING (1.5, build 270, with the replay slowed by 3 s): the conversation Home opened
   * took its own "working" signal, sent as the message went, for the Bot answering, and kept its join
   * open for a turn that wasn't there. The message waited, drawn with "Thinking" under it, until the
   * whole replay was in, and with a replay that never ended, until the quiet watch gave up.
   */
  for (const engine of engines)
    test(`goes while the conversation's replay is still on its way, in ${engine}`, async () => {
      // A turn that ended before, so the conversation joins its thread, whose replay is held.
      server.scene().current = { id: "earlier", events: [], over: true };
      const release = server.holdReplay();
      atTestEnd(release);
      // The roster echoes the page's own working signal; the server says no run is going.
      const page = await openHome(engine, LAPTOP, true);
      const text = "Outline the launch plan.";
      await sendFromHome(page, text);
      // Sent, with the replay still held: nothing waited for it.
      await expectSettled(() => runsOf(text)).toBe(1);
      await expectSettled(() =>
        page.getByRole("log").getByText(text, { exact: true }).count(),
      ).toBe(1);
      await page
        .getByRole("region", { name: "Pending requests" })
        .waitFor({ timeout: 20_000 });
      release();
    });

  /*
   * FOUND IN THE END-TO-END RUN (1.5, builds 270 to 275): the page was reloaded, or closed, a second
   * after Home's Send, while the conversation was still joining its thread, before its run reached
   * the server. The message was drawn as sent, and after the reload it was nowhere: not stored, not
   * in the box.
   */
  for (const engine of engines)
    test(`and then reloaded before it went is kept: back in the box, said as not sent, and Try again sends it once, in ${engine}`, async () => {
      const page = await openHome(engine, LAPTOP);
      // The page goes before its run reaches the server: the browser holds the request, then reloads.
      let asked: () => void = () => {};
      const runAsked = new Promise<void>((resolve) => {
        asked = resolve;
      });
      // Only the first run is held, never answered; the reload takes it down with the page.
      let held = false;
      await page.route("**/api/copilotkit/agent/*/run", (route) => {
        if (held) return route.continue();
        held = true;
        asked();
      });
      const text = "Outline the launch plan.";
      await sendFromHome(page, text);
      await expectSettled(() =>
        page.getByRole("log").getByText(text, { exact: true }).count(),
      ).toBe(1);
      await runAsked;
      await page.reload();
      expect(runsOf(text)).toBe(0);
      await box(page).waitFor({ timeout: 30_000 });
      // The words are back in the box, and the conversation says the message wasn't sent.
      await expectSettled(async () => (await typed(page)).includes(text)).toBe(
        true,
      );
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await shoot(page, shots, `home-handoff-reloaded-${engine}`);
      expect(runsOf(text)).toBe(0);
      await again.click();
      // Sent once, from the box.
      await expectSettled(() => runsOf(text)).toBe(1);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      await expectSettled(() =>
        page.getByRole("log").getByText(text, { exact: true }).count(),
      ).toBe(1);
      expect(runsOf(text)).toBe(1);
    });
});
