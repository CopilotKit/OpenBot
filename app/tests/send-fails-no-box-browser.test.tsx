import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Locator, Page } from "playwright-core";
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
  shoot,
  startConversationServer,
  styleConversation,
  typed,
} from "./conversation-browser-scene";
import { drawnBox } from "./page-style";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(180_000);

/**
 * A SEND WITH NO BOX OF ITS OWN THAT FAILS IS SAID, KEPT, AND SENT AGAIN ONCE, IN A REAL BROWSER.
 *
 * Three sends carry words the person never typed in this conversation's box: a starter in a Bot's
 * empty main chat (its first view, `FirstGreeting`), a button a Bot drew (`useConversation().ask`),
 * and a new conversation's first message, typed on Home (the seed). When one of them failed, its
 * words were dropped (`.catch(() => undefined)`): the notice said the message wasn't sent, but Try
 * again sends what is in the box, and the box was empty. Now the words go in the conversation's box
 * (`putInBox`), ahead of anything typed there, and Try again sends them once, under the id the failed
 * run carried, as Claude keeps a failed message's words and ChatGPT retries a failed turn with one
 * press.
 *
 * And the notice that says so is one row in the new design, as the design's notice line is: its icon,
 * the sentence, Try again and Dismiss side by side (Try again under the sentence where the row is
 * narrow). Dismiss had dropped to a line of its own under the icon: the row's grid (ui/item.css)
 * placed its parts and left any control after them to fall into the next row.
 *
 * And a message typed in the box is said as not sent only when the server never had it: one the
 * server took, whose run then went quiet here with the thread unreadable after it, is never said so.
 *
 * The real conversation (`ChannelChat`), against the server in `conversation-browser-scene.ts`, whose
 * runtime answers 503 while `runsFail`; the page is `send-fails-no-box.fixture.tsx`.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/send-fails-no-box-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved, light and dark, at a laptop's width and a phone's.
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
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};

/** The tool the fixture's render tool draws a button for. */
const OFFER_TOOL = "offer_next_step";
/** What the person asks for to have the Bot draw its button, and the button's words. */
const OFFER_ASK = "Offer me a next step.";
const OFFERED = "Draft the launch email";

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

type Said = { id?: string; role: string; content?: unknown };
/** The person's last message in a run's body. */
const lastSaid = (body: { messages?: Said[] } | null | undefined) =>
  body?.messages?.filter((message) => message.role === "user").at(-1);
/** A message's words, whatever shape its content takes. */
const wordsOf = (said: Said | undefined) =>
  typeof said?.content === "string"
    ? said.content
    : JSON.stringify(said?.content ?? "");

/** The runs the runtime is asked for from here on fail as a server that is down (503). */
let runsFail = false;
/** The id of the person's message in each run that failed so. */
let failedIds: (string | undefined)[] = [];
/** The thread's stored messages can't be read from here on: the store answers 500. */
let threadUnreadable = false;
/** How many reads of the thread the store refused so. */
let unreadableReads = 0;

/** What the Bot answers a message with no button to draw. */
const ANSWER = "On it.";

async function mainChatServer(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (runsFail && path.endsWith("/run")) {
    failedIds.push(lastSaid(await request.json())?.id);
    return json({ detail: "The runtime is unavailable." }, 503);
  }
  if (threadUnreadable && /\/threads\/[^/]+\/messages$/.test(path)) {
    unreadableReads += 1;
    return json({ detail: "The store failed." }, 500);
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

/** The run that draws the Bot's button: a line, then its tool's call, as the runtime streams it. */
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

let server: ConversationServer;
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
  runsFail = false;
  failedIds = [];
  threadUnreadable = false;
  unreadableReads = 0;
});

const LAPTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

async function open(
  engine: string,
  {
    window = LAPTOP,
    theme = "light",
    path = `/channel/${CONVERSATION}`,
    query = "",
  }: {
    window?: { width: number; height: number };
    theme?: "light" | "dark";
    path?: string;
    /** More of the page's address after its theme, such as `&quietMs=400`. */
    query?: string;
  } = {},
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
  await page.goto(`${server.origin}${path}?theme=${theme}${query}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor({ timeout: 30_000 });
  return page;
}

/** Type in the box and send. */
async function send(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.type(text);
  await sendable(page);
  await page.locator('[data-slot="composer-send"]').click();
}

/** The Bot's starter in its empty main chat's first view, and the words it sends. */
async function starter(page: Page) {
  // The first of the first view's ways on is the Bot's starter: its words are the message.
  const button = page.locator(".first-greeting").getByRole("button").first();
  await button.waitFor({ timeout: 30_000 });
  return { button, words: (await button.innerText()).trim() };
}

/** Have the Bot draw its button, and wait until its turn is over: the button, and the words it sends. */
async function offered(page: Page) {
  await send(page, OFFER_ASK);
  const button = page.getByRole("button", { name: OFFERED, exact: true });
  await button.waitFor({ timeout: 30_000 });
  await expectSettled(() => server.scene().current?.over).toBe(true);
  await expectSettled(() =>
    page.locator('[data-slot="composer-stop"]').count(),
  ).toBe(0);
  return { button, words: OFFERED };
}

/** The notice that says how the turn ended. */
const notice = (page: Page) =>
  page.getByRole("group", { name: "How the turn ended" });

/** The runs that reached the runtime and went, whose person's last words begin with `words`. */
const runsWith = (words: string) =>
  server
    .scene()
    .posted.filter((run) =>
      wordsOf(lastSaid(run as { messages?: Said[] })).startsWith(words),
    );

/**
 * The send failed and is said: the notice's sentence as an alert, with Try again; the words in the
 * box, ahead of anything typed there; then Try again sends them once, under the id the failed run
 * carried, and the box is empty.
 */
async function saidKeptAndSentOnce(
  page: Page,
  words: string,
  { typedBefore }: { typedBefore?: string } = {},
) {
  await expectSettled(() => failedIds.length).toBe(1);
  const row = notice(page);
  await row.getByRole("alert").waitFor({ timeout: 30_000 });
  const again = row.getByRole("button", { name: "Try again" });
  await again.waitFor({ timeout: 30_000 });
  await expectSettled(async () =>
    (await typed(page)).trim().startsWith(words),
  ).toBe(true);
  if (typedBefore)
    await expectSettled(async () =>
      (await typed(page)).trim().endsWith(typedBefore),
    ).toBe(true);
  expect(runsWith(words)).toHaveLength(0);
  runsFail = false;
  await again.click();
  await expectSettled(() => runsWith(words).length).toBe(1);
  expect(failedIds).toHaveLength(1);
  expect(failedIds[0]).toBeString();
  expect(
    runsWith(words).map((run) => lastSaid(run as { messages?: Said[] })?.id),
  ).toEqual([failedIds[0]]);
  if (typedBefore)
    expect(
      wordsOf(lastSaid(runsWith(words)[0] as { messages?: Said[] })),
    ).toContain(typedBefore);
  await expectSettled(() => again.count()).toBe(0);
  await expectSettled(async () => (await typed(page)).trim()).toBe("");
  expect(runsWith(words)).toHaveLength(1);
}

/** Whether two boxes share some of their height: drawn on one line. */
const sameLine = (
  a: { y: number; height: number },
  b: { y: number; height: number },
) => a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * What breaks the notice's one row: Dismiss beside the sentence, on the icon's line, at the row's end,
 * and Try again beside the sentence or, on a narrow row, under it. Inside the notice, all of it.
 */
async function oneRow(row: Locator, wide: boolean): Promise<string[]> {
  const whole = await drawnBox(row);
  const icon = await drawnBox(row.locator('[data-slot="item-media"]'));
  const sentence = await drawnBox(row.getByRole("alert"));
  const again = await drawnBox(row.getByRole("button", { name: "Try again" }));
  const dismiss = await drawnBox(row.getByRole("button", { name: "Dismiss" }));
  if (!whole || !icon || !sentence || !again || !dismiss) return ["not drawn"];
  const inside = (part: typeof whole) =>
    part.x >= whole.x &&
    part.y >= whole.y &&
    part.x + part.width <= whole.x + whole.width + 0.5 &&
    part.y + part.height <= whole.y + whole.height + 0.5;
  const broken: string[] = [];
  if (![icon, sentence, again, dismiss].every(inside))
    broken.push("a part outside the notice");
  if (!sameLine(dismiss, icon)) broken.push("Dismiss not on the icon's line");
  if (dismiss.x < sentence.x + sentence.width)
    broken.push("Dismiss not after the sentence");
  if (dismiss.x < again.x + again.width)
    broken.push("Dismiss not after Try again");
  if (
    wide &&
    !(sameLine(again, sentence) && again.x >= sentence.x + sentence.width)
  )
    broken.push("Try again not beside the sentence");
  if (!wide && again.y < sentence.y + sentence.height)
    broken.push("Try again not under the sentence");
  return broken;
}

describe.skipIf(!asked)("a send with no box of its own that fails", () => {
  for (const engine of engines) {
    test(`a starter's send: said, its words put in the box, and Try again sends it once under its first id, in ${engine}`, async () => {
      const page = await open(engine);
      const { button, words } = await starter(page);
      runsFail = true;
      await button.click();
      await saidKeptAndSentOnce(page, words);
    });

    test(`a button a Bot drew: said, its words put in the box, and Try again sends it once under its first id, in ${engine}`, async () => {
      const page = await open(engine);
      const { button, words } = await offered(page);
      runsFail = true;
      await button.click();
      await saidKeptAndSentOnce(page, words);
    });

    test(`a new conversation's first message, typed on Home: said, its words put in the box, and Try again sends it once under its first id, in ${engine}`, async () => {
      const words = "Draft the renewal note for Northwind.";
      const page = await open(engine, { path: "/home" });
      runsFail = true;
      await send(page, words);
      await expectSettled(() => new URL(page.url()).pathname).toBe(
        `/channel/${CONVERSATION}`,
      );
      await saidKeptAndSentOnce(page, words);
    });

    test(`a starter's send with words already typed in the box: both kept, the failed message first, in ${engine}`, async () => {
      const draft = "and keep it short";
      const page = await open(engine);
      const { button, words } = await starter(page);
      await box(page).click();
      await page.keyboard.type(draft);
      runsFail = true;
      await button.click();
      await saidKeptAndSentOnce(page, words, { typedBefore: draft });
    });

    test(`a button a Bot drew, with words already typed in the box: both kept, the failed message first, in ${engine}`, async () => {
      const draft = "Keep it under a hundred words.";
      const page = await open(engine);
      const { button, words } = await offered(page);
      await box(page).click();
      await page.keyboard.type(draft);
      runsFail = true;
      await button.click();
      await saidKeptAndSentOnce(page, words, { typedBefore: draft });
    });
  }

  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`its notice is one row, Dismiss beside the sentence, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          server.reset();
          failedIds = [];
          const page = await open(engine, { window, theme });
          const { button } = await starter(page);
          runsFail = true;
          await button.click();
          const row = notice(page);
          await row.getByRole("button", { name: "Dismiss" }).waitFor({
            timeout: 30_000,
          });
          // Measure the styled app even when this run isn't saving screenshots.
          await styleConversation(page);
          await shoot(page, shots, `notice-${size}-${theme}-${engine}`);
          // On a phone the row is too narrow for Try again beside the words (ui/item.css).
          await expectSettled(() => oneRow(row, size === "laptop")).toEqual([]);
          await page.close();

          /*
           * Another notice drawn by the same row: OpenBot's note on a turn its run guard stopped,
           * with Continue and no Dismiss. Its parts stay on its one row, inside it.
           */
          runsFail = false;
          server.scene().stored = [
            { id: "asked", role: "user", content: "Tidy the launch plan." },
            { id: "answered", role: "assistant", content: "Tidied." },
            {
              id: "openbot-run-guard:stopped",
              role: "assistant",
              content:
                "OpenBot stopped this turn: the Bot repeated the same step. Reply to carry it on.",
            },
          ];
          const other = await open(engine, { window, theme });
          const note = other.getByRole("note", { name: "Note from OpenBot" });
          await note.waitFor({ timeout: 30_000 });
          await styleConversation(other);
          await shoot(other, shots, `note-${size}-${theme}-${engine}`);
          await expectSettled(async () => {
            const whole = await drawnBox(note);
            const icon = await drawnBox(
              note.locator('[data-slot="item-media"]'),
            );
            const words = await drawnBox(
              note.locator('[data-slot="item-description"]'),
            );
            if (!whole || !icon || !words) return ["not drawn"];
            const broken: string[] = [];
            if (!sameLine(icon, words))
              broken.push("words not on the icon's line");
            if (words.x < icon.x + icon.width)
              broken.push("words not after the icon");
            if (words.x + words.width > whole.x + whole.width + 0.5)
              broken.push("words outside the note");
            return broken;
          }).toEqual([]);
          await other.close();
        }
      });

  /*
   * A BOT'S BUTTON PRESSED WHILE THE BOT IS STILL WORKING WAITS AS QUEUED, as a message typed then
   * does, and goes once the turn is over: nothing failed, so nothing is said as failed and nothing is
   * put in the box. It used to go in the box with "Your message wasn't sent. Try again." Claude Code
   * queues what is sent while it works (code.claude.com/docs/en/interactive-mode); ChatGPT's Work and
   * Codex queue while a run goes. Pressed twice, it waits once. Light and dark, laptop and phone.
   */
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`from a button a Bot drew, pressed while the Bot is still working, waits as queued and goes once the turn is over, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          server.reset();
          failedIds = [];
          const page = await open(engine, { window, theme });
          const { button } = await offered(page);
          // The Bot is working: a second message, its answer held open.
          server.holdsRuns(true);
          await send(page, "Carry on with the plan.");
          await page
            .locator('[data-slot="composer-stop"]')
            .waitFor({ timeout: 30_000 });
          await button.click();
          const queued = page.getByRole("button", {
            name: `Remove queued message: ${OFFERED}`,
          });
          await queued.waitFor({ timeout: 30_000 });
          // Pressed again while its words wait: still waiting once.
          await button.click();
          await shoot(page, shots, `busy-press-${size}-${theme}-${engine}`);
          await expectSettled(() => queued.count()).toBe(1);
          // at once: the press is queued and drawn, and nothing says it failed.
          expect(await notice(page).count()).toBe(0);
          // at once: and the box holds nothing of it.
          expect(await typed(page)).not.toContain(OFFERED);
          expect(runsWith(OFFERED)).toHaveLength(0);

          server.holdsRuns(false);
          server.finishRun();
          await expectSettled(() => runsWith(OFFERED).length).toBe(1);
          await expectSettled(() => queued.count()).toBe(0);
          expect(failedIds).toEqual([]);
          expect(runsWith(OFFERED)).toHaveLength(1);
          await page.close();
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
  /** The ids the person's message went under, in the runs that carried it. */
  const idsSent = () =>
    runsWith(WORDS).map((run) => lastSaid(run as { messages?: Said[] })?.id);

  for (const engine of engines) {
    test(`which the server took, its run gone quiet here and the thread unreadable after it, is never said as not sent, and went once, in ${engine}`, async () => {
      server.holdsRuns(true);
      const page = await open(engine, { query: "&quietMs=400" });
      await send(page, WORDS);
      await expectSettled(() => runsWith(WORDS).length).toBe(1);
      await page
        .getByRole("log")
        .getByText(ANSWER, { exact: true })
        .waitFor({ timeout: 30_000 });
      // The run ends on the server, and nothing more of it reaches this page; nor can the thread be read.
      threadUnreadable = true;
      const run = server.scene().current;
      if (run) run.over = true;
      await expectSettled(() =>
        page.locator('[data-slot="composer-stop"]').count(),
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
      expect(idsSent()).toHaveLength(1);
      expect(idsSent()[0]).toBeString();
    });

    test(`which never reached the server, says so once, keeps its words, and Try again sends it once, in ${engine}`, async () => {
      runsFail = true;
      const page = await open(engine);
      await send(page, WORDS);
      const row = notice(page);
      await row
        .getByRole("button", { name: "Try again" })
        .waitFor({ timeout: 30_000 });
      // at once: the notice and its Try again are drawn (above); said once, not twice.
      expect(await page.getByRole("alert").count()).toBe(1);
      await saidKeptAndSentOnce(page, WORDS);
      // at once: sent (above), and the notice for the failed send is gone with it.
      expect(await row.getByRole("alert").count()).toBe(0);
    });
  }
});
