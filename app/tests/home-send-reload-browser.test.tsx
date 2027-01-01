import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { approvalInboxResponse } from "./approvals-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  box,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  typed,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(180_000);

/**
 * A MESSAGE SENT FROM HOME, AND THE PAGE RELOADED A MOMENT LATER, IS NEVER LOST, IN A REAL BROWSER.
 *
 * FOUND ON STAGING (1.5, build 323), WebKit only: sent from Home and reloaded at set moments after
 * the address became the Bot's chat (0, 150, 400 and 1000 ms) or after Send (100 and 300 ms), the
 * message was gone in 9 reloads of 18: not in the chat, the Bot never asked, the box empty, nothing
 * said. The kept copy was there as the next page loaded, and the page being reloaded deleted it: its
 * requests were stopped by the reload, WebKit rejected them in its script after `pagehide`, and its
 * send took that for a failure of its own (kept-first-message.ts, "A page that is going").
 *
 * Here the conversation's join is held on the server, as a long conversation's is on staging, so the
 * send is still waiting on it when the page reloads, and the reload stops a real request in flight.
 * At every moment the message is never lost: sent once (the reloaded page's run reached the server
 * before it went), or its words are back in the box with the Bot never asked, and sent from there
 * the Bot is asked exactly once. As the staging run judges it.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/home-send-reload-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves each screen.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";

/** What the conversation holds already: one turn, so opening it joins its thread. */
const EARLIER = [
  { id: "person-1", role: "user", content: "What's the forecast tonight?" },
  { id: "bot-1", role: "assistant", content: "Clear skies, 12 degrees." },
];

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** Joins asked for while this is set wait, in flight, until `letJoinsGo`. */
let joinsHeld = false;
let letJoinsGo: () => void = () => {};
let joinsGo: Promise<void> = Promise.resolve();

function holdJoins() {
  joinsHeld = true;
  joinsGo = new Promise<void>((resolve) => {
    letJoinsGo = resolve;
  });
}

async function homeServer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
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
  // The join of the page being reloaded is still on its way when the reload stops it.
  if (joinsHeld && path.endsWith("/connect")) await joinsGo;
  if (path === `${ORGANIZATION}/people/me/requests`)
    return json({
      requests: [],
      counts: { open: 0, later: 0 },
      nextCursor: null,
    });
  return approvalInboxResponse(path);
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "Chicago it is.",
    fixture: "home-handoff.fixture.tsx",
    also: homeServer,
  });
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  letJoinsGo();
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

beforeEach(() => {
  server?.reset();
  joinsHeld = false;
  letJoinsGo();
  if (server) {
    server.scene().stored = EARLIER;
    // A turn that ended before: the conversation joins its thread as it opens.
    server.scene().current = { id: "earlier", events: [], over: true };
  }
});

async function openHome(engine: string): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  await page.goto(`${server.origin}/home?theme=light`);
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

/**
 * The moments the staging run reloads at: `after: "address"`, once the address is the Bot's chat;
 * `after: "send"`, after Send is pressed, wherever the page is by then.
 */
const MOMENTS = [
  { after: "address", ms: 0 },
  { after: "address", ms: 150 },
  { after: "address", ms: 400 },
  { after: "address", ms: 1000 },
  { after: "send", ms: 100 },
  { after: "send", ms: 300 },
] as const;

describe.skipIf(!asked)(
  "a message sent from Home, reloaded a moment later",
  () => {
    for (const engine of engines)
      for (const { after, ms } of MOMENTS)
        test(`is never lost, ${ms} ms after the ${after === "address" ? "address moves" : "Send"}: sent once, or back in the box and sent once from there, in ${engine}`, async () => {
          const page = await openHome(engine);
          const text = `Outline the launch plan, ${after} ${ms}.`;
          holdJoins();
          await box(page).click();
          await page.keyboard.type(text);
          await page.getByRole("button", { name: "Send message" }).click();
          if (after === "address")
            await page.waitForURL(new RegExp(`/channel/${CONVERSATION}`));
          // The moment itself is what is tested, as the staging run reloads at it.
          if (ms > 0) await page.waitForTimeout(ms);
          // New joins go from here; the reloaded page's own was stopped in flight.
          joinsHeld = false;
          await page.reload();
          letJoinsGo();
          await box(page).waitFor({ timeout: 30_000 });
          /*
           * Never lost: either the reloaded page's run reached the server before it went (the Bot
           * asked once, the box empty), or the words are back in the box, the Bot never asked.
           */
          const outcome = await waitUntil(
            async () =>
              runsOf(text) === 1
                ? "sent"
                : (await typed(page)).includes(text)
                  ? "kept"
                  : null,
            "the message sent once, or its words back in the box",
          );
          await shoot(page, shots, `home-send-reload-${after}-${ms}-${engine}`);
          if (outcome === "sent") {
            // Sent: shown once, nothing left in the box, and never sent again.
            await expectSettled(() =>
              page.getByRole("log").getByText(text, { exact: true }).count(),
            ).toBe(1);
            await expectSettled(async () =>
              (await typed(page)).includes(text),
            ).toBe(false);
            expect(runsOf(text)).toBe(1);
            return;
          }
          expect(runsOf(text)).toBe(0);
          // Sent from there: Try again, where the Bot's chat says it wasn't sent; Home's own Send.
          if (new URL(page.url()).pathname.startsWith("/channel/")) {
            const again = page.getByRole("button", { name: "Try again" });
            await again.waitFor({ timeout: 30_000 });
            await again.click();
          } else
            await page.getByRole("button", { name: "Send message" }).click();
          await expectSettled(() => runsOf(text)).toBe(1);
          await expectSettled(async () => (await typed(page)).trim()).toBe("");
          await expectSettled(() =>
            page.getByRole("log").getByText(text, { exact: true }).count(),
          ).toBe(1);
          expect(runsOf(text)).toBe(1);
        });
  },
);
