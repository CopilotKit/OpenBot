import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser } from "playwright-core";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  box,
  type ConversationServer,
  startConversationServer,
  typed,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(60_000);

/**
 * A RELOAD RIGHT AFTER SEND NEVER LEAVES A MESSAGE THAT MAKES A SECOND CONVERSATION.
 *
 * Found measuring Home reloads (1 Jan 2027). Where the first run goes with the request that makes the
 * conversation (`firstRunInCreate`), a reload 100 to 300 ms after Send cut off that request's answer,
 * not the request: the server made the conversation and started its run. The page came back to Home
 * with the words still in the box, since nothing told the box the server had them, and Send pressed
 * again made a second conversation with the same first message.
 *
 * Now the start's try is kept in the tab (`start-try.ts`): the same Send after the reload goes under the
 * first request's Idempotency-Key with the same body, which the server answers with the conversation it
 * already made. This holds every request that makes a conversation with these words to one key: one
 * conversation, as the server counts them.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/home-reload-send-once-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const ORGANIZATION = "/api/v2/organizations/default";
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Waits, up to 15 s, for `holds` to be true, and says what it waited for when it isn't. */
async function until(what: string, holds: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 15_000;
  while (!(await holds())) {
    if (Date.now() > deadline) throw new Error(`Never: ${what}`);
    await sleep(100);
  }
}

type Said = { role: string; content?: unknown };
const wordsOf = (said: Said | undefined) =>
  typeof said?.content === "string"
    ? said.content
    : JSON.stringify(said?.content ?? "");

/** Each request that made a conversation: the words of its first message, and the key it went under. */
let creates: { words: string; key: string }[] = [];

let server: ConversationServer;
const browsers: [string, Browser][] = [];

async function also(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (
    url.pathname === `${ORGANIZATION}/conversations` &&
    request.method === "POST"
  ) {
    const body = (await request.clone().json()) as {
      run?: { messages?: Said[] };
    };
    const person = body.run?.messages
      ?.filter((said) => said.role === "user")
      .at(-1);
    creates.push({
      words: wordsOf(person),
      key: request.headers.get("Idempotency-Key") ?? "",
    });
    // The slow first answer a real server gives as it makes the conversation and starts its run: the
    // reload lands while it is on its way.
    await sleep(1500);
  }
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
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

describe.skipIf(!asked)("Home, reloaded right after Send", () => {
  for (const engine of (process.env.OPENBOT_APP_ENGINES ?? "chromium,webkit")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean))
    for (const after of [100, 300])
      test(`reloaded ${after} ms after Send, Send again opens the one conversation the first made, in ${engine}`, async () => {
        server.reset();
        server.firstRunInCreate(true);
        creates = [];
        const browser = browsers.find(([name]) => name === engine)?.[1];
        if (!browser) throw new Error(`no ${engine}`);
        const context = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          reducedMotion: "reduce",
        });
        try {
          const page = await context.newPage();
          await page.goto(`${server.origin}/`);
          await box(page).waitFor();
          const words = `Plan the offsite ${engine} ${after}`;
          await box(page).click();
          await page.keyboard.type(words);
          await page.getByRole("button", { name: "Send message" }).click();
          await page.waitForTimeout(after);
          await page.reload();
          await box(page).waitFor();
          // The first request reached the server: the conversation is made.
          await until("the first request reached the server", () =>
            creates.some((made) => made.words === words),
          );
          // The words came back to Home's box. Send them again.
          await until("the words back in Home's box", async () =>
            (await typed(page)).includes(words),
          );
          await page.getByRole("button", { name: "Send message" }).click();
          await page.waitForURL("**/channel/launch-conversation");

          // Every request that made a conversation with these words went under one key: the server
          // made one conversation, and answered the second with it.
          const keys = creates
            .filter((made) => made.words === words)
            .map((made) => made.key);
          expect(keys.length).toBe(2);
          expect(keys.every((key) => key.length > 0)).toBe(true);
          expect(new Set(keys).size).toBe(1);
        } finally {
          await context.close();
        }
      });
});
