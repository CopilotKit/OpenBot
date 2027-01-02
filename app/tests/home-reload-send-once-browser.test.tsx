import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT_ID,
  box,
  CONVERSATION,
  type ConversationServer,
  startConversationServer,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(60_000);

/**
 * A RELOAD RIGHT AFTER SEND NEVER LEAVES A MESSAGE THAT MAKES A SECOND CONVERSATION.
 *
 * Found measuring Home reloads (1 Jan 2027). Where the first run goes with the request that makes the
 * conversation (`firstRunInCreate`), a reload while that request was at the server cut off its answer,
 * not the request: the server made the conversation and started its run. The page came back to Home
 * with the words still in the box, since nothing told the box the server had them, and Send pressed
 * again made a second conversation with the same first message.
 *
 * Now the start's try is kept in the tab (`start-try.ts`): the same Send after the reload goes under the
 * first request's Idempotency-Key with the same body, which the server answers with the conversation it
 * already made. This holds every request that makes a conversation with these words to one key: one
 * conversation, as the server counts them.
 *
 * No clock: the server holds the first request's answer until the test lets it go, so the reload lands
 * while the request is at the server, whatever the machine's speed.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/home-reload-send-once-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const ORGANIZATION = "/api/v2/organizations/default";

/** A promise, and the opening of it: what the server or the test waits on. */
function latch<T = void>() {
  let open: (value: T) => void = () => {};
  const opened = new Promise<T>((settle) => {
    open = settle;
  });
  return { opened, open };
}

type Said = { role: string; content?: unknown };
const wordsOf = (said: Said | undefined) =>
  typeof said?.content === "string"
    ? said.content
    : JSON.stringify(said?.content ?? "");

type Create = { words: string; key: string };

/** Each request that made a conversation: the words of its first message, and the key it went under. */
let creates: Create[] = [];
/** The next request that makes a conversation has reached the server (and been answered, where keyed). */
let arrived = latch<Create>();
/** The server answers a request that makes a conversation once this is open. */
let answer = latch();

let server: ConversationServer;
const browsers: [string, Browser][] = [];

/**
 * Where set, createConversation is answered here as the server answers it under an Idempotency-Key:
 * the first request with a key makes the conversation, and its answer is lost (a 503 after it was
 * made); the same key with the same body gets the conversation again; the same key with another body
 * is refused, 409 IDEMPOTENCY_KEY_CONFLICT.
 */
let byKey: Map<string, string> | null = null;
let conflicts = 0;

function keyed(key: string, body: string): Response {
  const before = byKey?.get(key);
  if (before === undefined) {
    byKey?.set(key, body);
    return Response.json(
      { title: "The service is unavailable.", status: 503 },
      { status: 503 },
    );
  }
  if (before === body)
    return Response.json(
      {
        conversation: {
          id: CONVERSATION,
          name: "General Assistant",
          botIds: [BOT_ID],
          threadId: "launch-thread",
          active: true,
          lastMessageAt: new Date().toISOString(),
          work: [],
        },
      },
      { status: 201 },
    );
  conflicts += 1;
  return Response.json(
    {
      title: "This Idempotency-Key was used for a different request.",
      status: 409,
      code: "IDEMPOTENCY_KEY_CONFLICT",
    },
    { status: 409 },
  );
}

async function also(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (
    url.pathname !== `${ORGANIZATION}/conversations` ||
    request.method !== "POST"
  )
    return undefined;
  const raw = await request.clone().text();
  const body = JSON.parse(raw) as { run?: { messages?: Said[] } };
  const person = body.run?.messages
    ?.filter((said) => said.role === "user")
    .at(-1);
  const made: Create = {
    words: wordsOf(person),
    key: request.headers.get("Idempotency-Key") ?? "",
  };
  creates.push(made);
  if (byKey) {
    const answered = keyed(made.key, raw);
    arrived.open(made);
    return answered;
  }
  arrived.open(made);
  // The server makes the conversation and starts its run; its answer waits for the test.
  await answer.opened;
  return undefined;
}

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "home-reload-send-once.fixture.tsx",
    also,
  });
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 60_000);

afterAll(async () => {
  answer.open();
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium,webkit")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

/** A fresh page on Home in `engine`, and its closing. */
async function home(engine: string) {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.goto(`${server.origin}/`);
  await box(page).waitFor();
  return { page, close: () => context.close() };
}

async function send(page: Page, words: string) {
  await box(page).click();
  await page.keyboard.type(words);
  await page.getByRole("button", { name: "Send message" }).click();
}

/** The words back in Home's box, after a reload. */
const backInBox = (page: Page, words: string) =>
  box(page).getByText(words).waitFor();

describe.skipIf(!asked)("Home, reloaded right after Send", () => {
  for (const engine of engines)
    test(`reloaded while the request is at the server, Send again opens the one conversation the first made, in ${engine}`, async () => {
      server.reset();
      server.firstRunInCreate(true);
      creates = [];
      byKey = null;
      arrived = latch();
      answer = latch();
      const { page, close } = await home(engine);
      try {
        const words = `Plan the offsite ${engine}`;
        await send(page, words);
        // At the server: the conversation is being made. The page reloads before its answer comes.
        const first = await arrived.opened;
        expect(first.words).toBe(words);
        await page.reload();
        await box(page).waitFor();
        answer.open();
        await backInBox(page, words);

        arrived = latch();
        await page.getByRole("button", { name: "Send message" }).click();
        await arrived.opened;
        await page.waitForURL(`**/channel/${CONVERSATION}`);

        // Every request that made a conversation with these words went under one key: the server
        // made one conversation, and answered the second with it.
        const keys = creates
          .filter((made) => made.words === words)
          .map((made) => made.key);
        expect(keys.length).toBe(2);
        expect(keys.every((key) => key.length > 0)).toBe(true);
        expect(new Set(keys).size).toBe(1);
      } finally {
        await close();
      }
    });
});

/**
 * THE SAME KEY NEVER GOES WITH ANOTHER BODY. The first try's body carries the first run, as the
 * deployment allows. Its answer is lost after the server made the conversation. The page is reloaded,
 * and now the first run would not go with the request (here the deployment says so; as well, a model
 * or approvals picked since, or capabilities not read yet). Built again, the body went without the run
 * under the first key: the server refused it (409 IDEMPOTENCY_KEY_CONFLICT), that refusal let the try
 * go, and the next Send made a second conversation. The first try's body is sent again instead.
 */
describe.skipIf(!asked)(
  "Home, tried again after the first try's answer was lost",
  () => {
    for (const engine of engines)
      test(`the same key goes with the same body, and opens the conversation the first made, in ${engine}`, async () => {
        server.reset();
        server.firstRunInCreate(true);
        creates = [];
        byKey = new Map();
        conflicts = 0;
        arrived = latch();
        const { page, close } = await home(engine);
        try {
          const words = `Book the venue ${engine}`;
          await send(page, words);
          // Made, with its first run, and its answer lost.
          const first = await arrived.opened;
          expect(first.words).toBe(words);
          server.firstRunInCreate(false);
          await page.reload();
          await box(page).waitFor();
          await backInBox(page, words);

          arrived = latch();
          await page.getByRole("button", { name: "Send message" }).click();
          const second = await arrived.opened;
          expect(second.key).toBe(first.key);
          expect(conflicts).toBe(0);
          await page.waitForURL(`**/channel/${CONVERSATION}`);
          expect(new Set(creates.map((made) => made.key)).size).toBe(1);
        } finally {
          byKey = null;
          await close();
        }
      });
  },
);
