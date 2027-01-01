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
 * A MESSAGE THE SERVER TOOK AS THE PAGE RELOADED IS NEVER SAID AS NOT SENT FOR GOOD.
 *
 * Found measuring Home reloads (1 Jan 2027). A first message sent from Home opens its conversation and
 * the page sends it a moment later. Reloaded as the address became the conversation's, the run's
 * request had left and reached the server, but the server took a moment to store it. The reloaded page
 * read the thread before then, didn't find the message, and said it wasn't sent, with its words back in
 * the box and Try again. It kept saying so after the server had the message and had answered it.
 *
 * A read that doesn't find a message whose request was on its way can't tell "never sent" from "not
 * stored yet". So the page reads the thread again, and once the message is there, says nothing: the
 * notice goes, the words come out of the box, and the message shows with its answer.
 *
 * No clock: the server holds the run's request until the reloaded page has said the message wasn't
 * sent, then stores it, whatever the machine's speed.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/reload-while-sending-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

/** A promise, and the opening of it: what the server or the test waits on. */
function latch() {
  let open: () => void = () => {};
  const opened = new Promise<void>((settle) => {
    open = settle;
  });
  return { opened, open };
}

/** The run's request has reached the server. */
let arrived = latch();
/** The server stores the run's message, and answers, once this is open. */
let store = latch();

let server: ConversationServer;
const browsers: [string, Browser][] = [];

async function also(request: Request): Promise<Response | undefined> {
  if (new URL(request.url).pathname.endsWith("/run")) {
    arrived.open();
    await store.opened;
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
  store.open();
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

describe.skipIf(!asked)("a conversation reloaded as its message leaves", () => {
  for (const engine of (process.env.OPENBOT_APP_ENGINES ?? "chromium,webkit")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean))
    test(`the message the server took shows, and nothing says it wasn't sent, in ${engine}`, async () => {
      server.reset();
      server.firstRunInCreate(false);
      arrived = latch();
      store = latch();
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
        const words = `Plan the offsite ${engine}`;
        await box(page).click();
        await page.keyboard.type(words);
        await page.getByRole("button", { name: "Send message" }).click();
        // Reloaded while the run's request is at the server, not stored yet.
        await arrived.opened;
        await page.reload();
        await box(page).waitFor();
        // The reloaded page read the thread before the server stored it: not sent, as far as it knows.
        const ended = page.getByRole("group", { name: "How the turn ended" });
        await ended.waitFor();
        await box(page).getByText(words).waitFor();
        // Once, not once for each copy the page kept of it.
        expect((await typed(page)).split(words)).toHaveLength(2);
        // Now the server stores it, and answers.
        store.open();
        // The server had it all along: it shows, as sent, and nothing says otherwise.
        await page.getByRole("log").getByText(words, { exact: true }).waitFor();
        await ended.waitFor({ state: "detached" });
        await box(page).getByText(words).waitFor({ state: "detached" });
        expect(await typed(page)).not.toContain(words);
        // It reached the server once: nothing sent it again.
        expect(
          server
            .scene()
            .posted.filter((run) => JSON.stringify(run).includes(words)),
        ).toHaveLength(1);
      } finally {
        await context.close();
      }
    });
});
