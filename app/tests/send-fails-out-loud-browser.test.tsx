import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  box,
  CONVERSATION,
  type ConversationServer,
  sendable,
  shoot,
  startConversationServer,
  typed,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(150_000);

/**
 * A MESSAGE SENT WITH NO BOX OF ITS OWN THAT FAILS SAYS SO, KEEPS ITS WORDS, AND TRY AGAIN SENDS IT
 * ONCE, IN A REAL BROWSER.
 *
 * A starter task, a button a Bot drew and a new conversation's first message have no box of their
 * own. Their failed run was dropped: the notice offered Try again, and Try again had no words to send,
 * because they were never in the box. Now their words go in the conversation's box (ahead of anything
 * typed there, as Claude Code puts queued messages back ahead of the draft), and Try again sends them
 * from there, once, under the id the failed run carried them under. And a Bot's button pressed while
 * the Bot is still working waits as queued, as a typed message does, and goes once the turn is over.
 *
 * The real conversation and Home's start, with the app's own CopilotKit provider, against the server
 * in `conversation-browser-scene.ts`: through the thread's gateway (Intelligence mode), as OpenBot
 * Cloud runs it, and, for a turn the test holds open, with the runtime streaming each run on its own
 * request.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/send-fails-out-loud-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const BOT_ID = "general-assistant";
const THREAD = "launch-thread";
const ANSWER = "On it.";

type Said = { id?: string; role: string; content?: unknown };
type RunInput = { threadId?: string; runId: string; messages: Said[] };

/** The runs the runtime is asked for from here on fail as a server that is down (503). */
let runsFail = false;
/** The id of the person's message in each run that failed so. */
let failedIds: (string | undefined)[] = [];
/** Whether the runtime streams each run on its own request (`mode: "sse"`), answered here. */
let streamed = false;
/** Every run answered here while `streamed`, whole, as it arrived. */
let streamedRuns: RunInput[] = [];
/** The thread as the server holds it, while `streamed`. */
let stored: Said[] = [];
/** What the streamed run that draws the button waits on before it ends: the Bot working till then. */
let buttonRunEnds: Promise<void> = Promise.resolve();
/** Whether the person's preferences offer the starter tasks in this conversation. */
let tourHere = false;
/** The thread's stored messages can't be read from here on: the store answers 500. */
let threadUnreadable = false;
/** How many reads of the thread the store refused so. */
let unreadableReads = 0;

/** What the person asks that the Bot answers with a button (`offer_next_step`, the fixture's). */
const ASKS_FOR_STEP = "What should I do next?";
/** The button the Bot draws, and what it asks in the person's name. */
const BUTTON = "Draft the renewal note";
const BUTTON_ASKS = "Draft the renewal note for Northwind.";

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

/** The person's last message in a run's body. */
const lastSaid = (body: { messages?: Said[] } | null | undefined) =>
  body?.messages?.filter((message) => message.role === "user").at(-1);

/** The Bot's turn that draws its button: the tool call, its result, and what the thread then holds. */
function offeredStep(runId: string) {
  const args = JSON.stringify({ label: BUTTON, ask: BUTTON_ASKS });
  const step = {
    id: `step-${runId}`,
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "offer",
        type: "function",
        function: { name: "offer_next_step", arguments: args },
      },
    ],
  };
  const result = {
    id: `result-${runId}`,
    role: "tool",
    toolCallId: "offer",
    content: "Offered.",
  };
  return {
    events: [
      {
        type: "TOOL_CALL_START",
        toolCallId: "offer",
        toolCallName: "offer_next_step",
        parentMessageId: step.id,
      },
      { type: "TOOL_CALL_ARGS", toolCallId: "offer", delta: args },
      { type: "TOOL_CALL_END", toolCallId: "offer" },
      {
        type: "TOOL_CALL_RESULT",
        messageId: result.id,
        role: "tool",
        toolCallId: "offer",
        content: result.content,
      },
    ],
    stored: [step, result],
  };
}

/** Events as the runtime streams them, the last held until `ends` settles. */
const sse = (events: unknown[], ends: Promise<void> = Promise.resolve()) => {
  const encoder = new TextEncoder();
  const frame = (event: unknown) =>
    encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const event of events.slice(0, -1)) controller.enqueue(frame(event));
      await ends;
      controller.enqueue(frame(events.at(-1)));
      controller.close();
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
};

/** A run, streamed as the runtime streams it: a few words, or the Bot's button. */
function streamedRun(input: RunInput): Response {
  streamedRuns.push(input);
  const ids = { threadId: input.threadId ?? THREAD, runId: input.runId };
  const started = { type: "RUN_STARTED", ...ids };
  const finished = { type: "RUN_FINISHED", ...ids };
  if (lastSaid(input)?.content === ASKS_FOR_STEP) {
    const own = offeredStep(input.runId);
    stored = [...input.messages, ...(own.stored as Said[])];
    return sse([started, ...own.events, finished], buttonRunEnds);
  }
  const messageId = `reply-${input.runId}`;
  stored = [
    ...input.messages,
    { id: messageId, role: "assistant", content: ANSWER },
  ];
  return sse([
    started,
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: ANSWER },
    { type: "TEXT_MESSAGE_END", messageId },
    finished,
  ]);
}

/** What the server answers for this test; the rest is the scene's. */
async function also(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/run") && runsFail) {
    failedIds.push(lastSaid(await request.json())?.id);
    return Response.json(
      { detail: "The runtime is unavailable." },
      { status: 503 },
    );
  }
  if (threadUnreadable && /\/threads\/[^/]+\/messages$/.test(path)) {
    unreadableReads += 1;
    return Response.json({ detail: "The store failed." }, { status: 500 });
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
      ...(tourHere ? { starterTourChannelId: CONVERSATION } : {}),
    });
  if (!streamed) return undefined;
  // The runtime streaming each run on its own request, as OpenBot run on one computer serves it.
  if (path === "/api/copilotkit/info")
    return Response.json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) {
    const ids = { threadId: THREAD, runId: "join" };
    return sse([
      { type: "RUN_STARTED", ...ids },
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      { type: "RUN_FINISHED", ...ids },
    ]);
  }
  if (path.endsWith("/run"))
    return streamedRun((await request.json()) as RunInput);
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return Response.json({ messages: stored });
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: ANSWER,
    fixture: "send-fails-out-loud.fixture.tsx",
    also,
    // Through the gateway, the Bot answers the person's question with its button.
    turn: ({ runId, person }) =>
      person === ASKS_FOR_STEP ? offeredStep(runId) : undefined,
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
  server?.firstRunInCreate(false);
  server?.holdsRuns(false);
  threadUnreadable = false;
  unreadableReads = 0;
  runsFail = false;
  failedIds = [];
  streamed = false;
  streamedRuns = [];
  stored = [];
  buttonRunEnds = Promise.resolve();
  tourHere = false;
});

/** A page of its own, in a browser context of its own, so nothing one test kept reaches the next. */
async function openPage(engine: string, path: string): Promise<Page> {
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

const openConversation = (engine: string) =>
  openPage(engine, `/channel/${CONVERSATION}?theme=light`);

/** The runs the runtime answered whose last words from the person carry `text`. */
const answeredWith = (text: string) =>
  [...server.scene().posted, ...streamedRuns].filter((run) => {
    const content = lastSaid(run as { messages?: Said[] })?.content;
    return typeof content === "string"
      ? content.includes(text)
      : JSON.stringify(content ?? null).includes(
          JSON.stringify(text).slice(1, -1),
        );
  });
/** The ids the person's message went under, in the answered runs that carried `text`. */
const idsAnswered = (text: string) =>
  answeredWith(text).map((run) => lastSaid(run as { messages?: Said[] })?.id);

/** The notice under the turn, as the conversation draws how a turn ended. */
const notice = (page: Page) =>
  page.getByRole("group", { name: "How the turn ended" });
const tryAgain = (page: Page) =>
  notice(page).getByRole("button", { name: "Try again" });

async function send(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.type(text);
  await sendable(page);
  await page.getByRole("button", { name: "Send message" }).click();
}

/**
 * The send failed: said, as an alert with Try again; `text` is back in the box; nothing answered
 * it. Then Try again, with the runtime back: sent once, from the box, under the id the failed run
 * carried it under, and the box and the notice are clear.
 */
async function saidThenSentOnce(page: Page, text: string, name: string) {
  await notice(page).getByRole("alert").waitFor({ timeout: 30_000 });
  await tryAgain(page).waitFor({ timeout: 30_000 });
  await expectSettled(async () => (await typed(page)).includes(text)).toBe(
    true,
  );
  await shoot(page, shots, name);
  expect(answeredWith(text)).toHaveLength(0);
  runsFail = false;
  await tryAgain(page).click();
  await expectSettled(() => answeredWith(text).length).toBe(1);
  // Under the id the failed run carried it under: the server can tell a second copy of it.
  expect(new Set(failedIds).size).toBe(1);
  expect(failedIds[0]).toBeString();
  expect(idsAnswered(text)).toEqual([failedIds[0]]);
  await expectSettled(() => tryAgain(page).count()).toBe(0);
  await expectSettled(async () => (await typed(page)).trim()).toBe("");
  expect(answeredWith(text)).toHaveLength(1);
}

/** The conversation with the Bot's button drawn, from a first turn that went. */
async function buttonDrawn(engine: string) {
  const page = await openConversation(engine);
  await send(page, ASKS_FOR_STEP);
  const button = page.getByRole("log").getByRole("button", { name: BUTTON });
  await button.waitFor({ timeout: 30_000 });
  return { page, button };
}

describe.skipIf(!asked)("a message with no box of its own", () => {
  for (const engine of engines)
    test(`from a starter task, whose run fails, says so, keeps its words in the box, and Try again sends it once, in ${engine}`, async () => {
      tourHere = true;
      runsFail = true;
      const page = await openConversation(engine);
      const starter = page
        .getByRole("region", { name: "Starter tasks" })
        .getByRole("button", { name: "Chart Hacker News" });
      await starter.waitFor({ timeout: 30_000 });
      await starter.click();
      await saidThenSentOnce(
        page,
        "Use web search to find the top 10 stories",
        `sendfail-starter-${engine}`,
      );
    });

  for (const engine of engines)
    test(`from a button a Bot drew, whose run fails, says so, keeps its words in the box, and Try again sends it once, in ${engine}`, async () => {
      const { page, button } = await buttonDrawn(engine);
      runsFail = true;
      await button.click();
      await saidThenSentOnce(page, BUTTON_ASKS, `sendfail-button-${engine}`);
    });

  for (const engine of engines)
    test(`that is a new conversation's first message, whose run fails, says so, keeps its words in the box, and Try again sends it once, in ${engine}`, async () => {
      runsFail = true;
      const page = await openPage(engine, "/home?theme=light");
      const first = "What meetings do I have today?";
      await box(page).click();
      await page.keyboard.type(first);
      await page.keyboard.press("Enter");
      await page.waitForURL(new RegExp(`/channel/${CONVERSATION}$`), {
        timeout: 30_000,
      });
      await box(page).waitFor({ timeout: 30_000 });
      await saidThenSentOnce(page, first, `sendfail-first-${engine}`);
      expect(server.scene().created).toHaveLength(1);
    });

  /*
   * WITH WORDS ALREADY TYPED IN THE BOX, BOTH ARE KEPT: the failed message first, then what was
   * typed, a line apart, as Claude Code puts queued messages back in the box "one per line, ahead of
   * any text you had typed". Try again sends the box as it stands, once, under the failed id.
   */
  for (const engine of engines)
    test(`from a button a Bot drew, with words typed in the box, keeps both, the failed message first, in ${engine}`, async () => {
      const { page, button } = await buttonDrawn(engine);
      const draft = "Keep it under a hundred words.";
      await box(page).click();
      await page.keyboard.type(draft);
      runsFail = true;
      await button.click();
      await notice(page).getByRole("alert").waitFor({ timeout: 30_000 });
      await expectSettled(async () => {
        const inBox = await typed(page);
        const failed = inBox.indexOf(BUTTON_ASKS);
        return failed === 0 && inBox.indexOf(draft) > failed;
      }).toBe(true);
      await saidThenSentOnce(page, draft, `sendfail-button-typed-${engine}`);
      // The one run carried both, the failed message first.
      const content = String(
        lastSaid(answeredWith(draft)[0] as { messages?: Said[] })?.content,
      );
      expect(content.indexOf(BUTTON_ASKS)).toBe(0);
      expect(content.indexOf(draft)).toBeGreaterThan(0);
    });

  /*
   * A BOT'S BUTTON PRESSED WHILE THE BOT IS STILL WORKING WAITS AS QUEUED, as a message typed then
   * does, and goes once the turn is over: as Claude Code queues a message sent while Claude works
   * and sends it when the turn ends. It is not a failure, and never said as one. Said as not sent,
   * with its words in the box, it read as a failure while nothing had failed.
   */
  for (const engine of engines)
    test(`from a button a Bot drew, pressed while the Bot is still working, waits as queued and goes once the turn is over, in ${engine}`, async () => {
      const ends = Promise.withResolvers<void>();
      streamed = true;
      buttonRunEnds = ends.promise;
      try {
        const { page, button } = await buttonDrawn(engine);
        // The Bot is still working: its turn hasn't ended.
        await page
          .getByRole("button", { name: "Stop the Bot" })
          .waitFor({ timeout: 30_000 });
        await button.click();
        const remove = page.getByRole("button", {
          name: /^Remove queued message/,
        });
        // The press has landed somewhere: queued in the conversation, or back in the box.
        await expectSettled(
          async () =>
            (await remove.count()) > 0 ||
            (await typed(page)).includes(BUTTON_ASKS),
        ).toBe(true);
        for (const theme of ["light", "dark"])
          for (const [width, height] of [
            [1280, 800],
            [390, 844],
          ]) {
            await page.setViewportSize({ width, height });
            await page.evaluate((scheme) => {
              document.documentElement.className = scheme;
              document.documentElement.style.colorScheme = scheme;
            }, theme);
            await shoot(
              page,
              shots,
              `sendfail-button-busy-${engine}-${theme}-${width}`,
            );
          }
        // Waiting as queued, with Remove, and nothing said about it failing.
        await expectSettled(() => remove.count()).toBe(1);
        // at once: the queued line is drawn, so anything said of the press is on screen with it.
        expect(await notice(page).getByRole("alert").count()).toBe(0);
        // at once: as above.
        expect((await typed(page)).includes(BUTTON_ASKS)).toBe(false);
        expect(answeredWith(BUTTON_ASKS)).toHaveLength(0);
        // The turn ends, and the queued message goes, once.
        ends.resolve();
        await expectSettled(() => answeredWith(BUTTON_ASKS).length).toBe(1);
        await expectSettled(() => remove.count()).toBe(0);
        await expectSettled(() =>
          page.getByRole("log").getByText(ANSWER, { exact: true }).count(),
        ).toBe(1);
        expect(answeredWith(BUTTON_ASKS)).toHaveLength(1);
        expect(failedIds).toEqual([]);
      } finally {
        ends.resolve();
      }
    });
});

/*
 * A MESSAGE TYPED IN THE BOX IS SAID AS NOT SENT ONLY WHEN THE SERVER NEVER HAD IT. Once its run was
 * asked for and the server took it, nothing after it makes it "not sent": a run that went quiet here,
 * and a thread that then can't be read, leave the box empty and the message sent once. One the
 * server never got is said once, keeps its words, and Try again sends it once, under its id.
 */
describe.skipIf(!asked)("a message typed in the box", () => {
  const WORDS = "Check the Northwind renewal date.";

  for (const engine of engines)
    test(`which the server took, its run gone quiet here and the thread unreadable after it, is never said as not sent, and went once, in ${engine}`, async () => {
      server.holdsRuns(true);
      const page = await openPage(
        engine,
        `/channel/${CONVERSATION}?theme=light&quietMs=400`,
      );
      await send(page, WORDS);
      await expectSettled(() => answeredWith(WORDS).length).toBe(1);
      await page
        .getByRole("log")
        .getByText(ANSWER, { exact: true })
        .waitFor({ timeout: 30_000 });
      // The run ends on the server, and nothing more of it reaches this page; nor can the thread be read.
      threadUnreadable = true;
      const run = server.scene().current;
      if (run) run.over = true;
      await expectSettled(() =>
        page.getByRole("button", { name: "Stop the Bot" }).count(),
      ).toBe(0);
      // The turn went quiet here and was read back from the thread, which the store refused.
      expect(unreadableReads).toBeGreaterThan(0);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      // The sentence is what is under test: this one says the message never went.
      await expectSettled(() =>
        page.getByText("Your message wasn't sent", { exact: false }).count(),
      ).toBe(0);
      // at once: the turn is over (above), so anything it offers is drawn.
      expect(
        await page.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(idsAnswered(WORDS)).toHaveLength(1);
      expect(idsAnswered(WORDS)[0]).toBeString();
    });

  for (const engine of engines)
    test(`which never reached the server, says so once, keeps its words, and Try again sends it once, in ${engine}`, async () => {
      runsFail = true;
      const page = await openConversation(engine);
      await send(page, WORDS);
      await tryAgain(page).waitFor({ timeout: 30_000 });
      // at once: the notice and its Try again are drawn (above); said once, not twice.
      expect(await page.getByRole("alert").count()).toBe(1);
      await saidThenSentOnce(page, WORDS, `sendfail-typed-${engine}`);
      // at once: sent (above), and the notice for the failed send is gone with it.
      expect(await notice(page).getByRole("alert").count()).toBe(0);
    });
});
