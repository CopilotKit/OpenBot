import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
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

setDefaultTimeout(120_000);

/**
 * A MESSAGE IS NEVER LOST BETWEEN SEND AND THE SERVER, IN A REAL BROWSER.
 *
 * FOUND IN THE END-TO-END RUN ON STAGING: a message is drawn as sent, and the box empties, the moment
 * Send is pressed. The page sends it only once the conversation has joined its thread and read its
 * history, a second or more on a long conversation, and the run's request is then on its way. The
 * page was reloaded in that moment and the message was gone: never stored, the Bot never asked, the
 * box empty. Now it is kept in the browser until the server has started its run, and a page opened
 * after one that never got that far puts the words back in the box, says the message wasn't sent, and
 * sends it again with one press, once.
 *
 * The real conversation with the app's runtime client in Intelligence mode, as OpenBot Cloud runs it,
 * against the server in `conversation-browser-scene.ts`.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/message-kept-until-sent-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

/** The runs the runtime is asked for from here on fail as a server that is down (503). */
let runsFail = false;

async function also(request: Request): Promise<Response | undefined> {
  if (runsFail && new URL(request.url).pathname.endsWith("/run"))
    return Response.json(
      { detail: "The runtime is unavailable." },
      { status: 503 },
    );
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({ answer: "On it.", also });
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
});

async function openConversation(engine: string): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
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

async function send(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.type(text);
  await sendable(page);
  await page.getByRole("button", { name: "Send message" }).click();
}

/** The conversation shows `text` as the person's, once. */
const shownOnce = (page: Page, text: string) =>
  expectSettled(() =>
    page.getByRole("log").getByText(text, { exact: true }).count(),
  ).toBe(1);

describe.skipIf(!asked)("a message sent in a conversation", () => {
  for (const engine of engines)
    test(`and then reloaded before it went is kept: back in the box, said as not sent, and Try again sends it once, in ${engine}`, async () => {
      const page = await openConversation(engine);
      // The page goes before its run reaches the server: the browser holds the request, then reloads.
      let runAsked: () => void = () => {};
      const runHeld = new Promise<void>((resolve) => {
        runAsked = resolve;
      });
      // Only the first run is held, never answered; the reload takes it down with the page.
      let held = false;
      await page.route("**/api/copilotkit/agent/*/run", (route) => {
        if (held) return route.continue();
        held = true;
        runAsked();
      });
      const text = "Outline the launch plan.";
      await send(page, text);
      await shownOnce(page, text);
      await runHeld;
      await page.reload();
      expect(runsOf(text)).toBe(0);
      await box(page).waitFor({ timeout: 30_000 });
      // The words are back in the box, and the conversation says the message wasn't sent.
      await expectSettled(async () => (await typed(page)).includes(text)).toBe(
        true,
      );
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await shoot(page, shots, `kept-until-sent-reloaded-${engine}`);
      expect(runsOf(text)).toBe(0);
      await again.click();
      // Sent once, from the box.
      await expectSettled(() => runsOf(text)).toBe(1);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      await shownOnce(page, text);
      expect(runsOf(text)).toBe(1);
    });

  for (const engine of engines)
    test(`that cannot be sent is never dropped: it says so, keeps the words, and Try again sends it once, in ${engine}`, async () => {
      runsFail = true;
      const page = await openConversation(engine);
      const text = "Draft the renewal note.";
      await send(page, text);
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      // The words are kept: back in the box, to go from there.
      await expectSettled(async () => (await typed(page)).includes(text)).toBe(
        true,
      );
      await shoot(page, shots, `kept-until-sent-failed-${engine}`);
      runsFail = false;
      await again.click();
      // Sent once: one run carries it, the conversation shows it once, and the box is empty.
      await expectSettled(() => runsOf(text)).toBe(1);
      await shownOnce(page, text);
      await expectSettled(() => again.count()).toBe(0);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      expect(runsOf(text)).toBe(1);
    });
});
