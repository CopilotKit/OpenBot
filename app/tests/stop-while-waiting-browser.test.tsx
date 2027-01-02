import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT,
  BOT_ID,
  box,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
} from "./conversation-browser-scene";
import { answerInbox, type World } from "./inbox-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(30_000);

/**
 * STOP WHILE THE TURN WAITS ON THE PERSON, IN A REAL BROWSER.
 *
 * Found on 1.5: while a step waited for the person (a question, an approval, the Bot's browser held
 * for them), the message box offered no Stop, and a Stop pressed from the dock reached no run, so it
 * ended nothing. Claude Code's Esc interrupts at any prompt; ChatGPT's agent can be stopped at any
 * point, a take over included. Now the box offers Stop while the turn waits, and its press is the
 * server's Stop for the thread, which ends the wait as stopped.
 *
 * The real conversation (`ChannelChat`) against a server that answers as the requests API and the
 * runtime's Stop do: a question this conversation's own turn asked waits open, and the Stop closes it
 * as stopped. The Stop is the same route for a built-in Bot and one connected over AG-UI (the server
 * test `stop-while-waiting.integration.test.ts` runs both), so one Bot stands for both here.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/stop-while-waiting-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves each state, at 1440 and 390, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const LAPTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const ORG = "/api/v2/organizations/default";
const REQUESTS = `${ORG}/people/me/requests`;

type Request = Record<string, unknown> & { id: string; state: string };

/** The question this conversation's own turn asked, as listRequests gives it. */
function question(): Request {
  const at = new Date(Date.UTC(2026, 11, 31, 10)).toISOString();
  return {
    id: "which-day",
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT_ID,
    askingBotId: BOT_ID,
    conversationId: CONVERSATION,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject: "Which day should I book?",
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id: "which-day" },
    job: null,
    later: null,
    receipt: null,
  };
}

const api = {
  requests: [] as Request[],
  /** Each Stop the runtime's route was sent for this conversation's thread. */
  stops: 0,
  /** Each computer hand back, answer or take over sent: a Stop is none of them. */
  others: [] as string[],
};

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

const INBOX_WORLD: World = { scene: "inbox", usedUp: false, redesign: true };

async function answered(
  incoming: globalThis.Request,
): Promise<Response | undefined> {
  const url = new URL(incoming.url);
  const path = url.pathname;
  // The runtime's Stop for the thread: the wait ends as stopped, as the server closes it.
  if (/\/api\/copilotkit\/agent\/[^/]+\/stop\/[^/]+$/.test(path)) {
    api.stops += 1;
    for (const one of api.requests)
      if (one.state === "open") {
        one.state = "withdrawn";
        one.version = 2;
        one.receipt = {
          closedAt: new Date(Date.UTC(2026, 11, 31, 11)).toISOString(),
          answeredBy: null,
          via: null,
          version: null,
          reason: "stopped",
          outcome: "not_done",
          message: null,
        };
      }
    return json({ stopped: true, message: "Stopped." });
  }
  if (/\/control\/(release|take|cancel)$|\/answer$/.test(path))
    api.others.push(path);
  if (path === `${ORG}/deployment`)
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
      inbox: true,
    });
  if (path === `${ORG}/bots`) return json({ bots: [BOT], nextCursor: null });
  if (path === `${ORG}/bots/${BOT_ID}`) return json({ bot: BOT });
  if (path === `${ORG}/people/me/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === `${ORG}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  if (path === REQUESTS) {
    const list = api.requests.filter((one) => one.state === "open");
    return json({
      requests: list,
      counts: { open: list.length, later: 0 },
      nextCursor: null,
    });
  }
  return answerInbox(INBOX_WORLD, incoming.method, url);
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "dock-control.fixture.tsx",
    also: answered,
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
  api.requests = [question()];
  api.stops = 0;
  api.others = [];
});

async function opened(
  engine: string,
  window = LAPTOP,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor();
  return page;
}

const stop = (page: Page) => page.getByRole("button", { name: "Stop the Bot" });
const send = (page: Page) => page.getByRole("button", { name: "Send message" });
const dock = (page: Page) =>
  page.getByRole("region", { name: "Pending requests" });

describe.skipIf(!asked)("Stop while the turn waits on the person", () => {
  for (const engine of engines) {
    test(`offered while a question waits, gives way to Send while typing, and a double press ends the turn without handing anything back, live and after a reload, in ${engine}`, async () => {
      const page = await opened(engine);
      await dock(page).waitFor({ timeout: 20_000 });
      // Offered in the empty box while the question waits.
      await stop(page).waitFor();
      // Something typed is a reply to send: Send takes the place.
      await box(page).click();
      await page.keyboard.insertText("Tuesday");
      await send(page).waitFor();
      await expectSettled(() => stop(page).count()).toBe(0);
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await stop(page).waitFor();
      if (shots) await shoot(page, shots, `stop-waiting-${engine}`);
      // A double press: the thread's Stop, and nothing else.
      await stop(page).dblclick();
      await expectSettled(() => api.stops).toBeGreaterThan(0);
      await expectSettled(() => stop(page).count()).toBe(0);
      expect(api.others).toEqual([]);
      expect(server.scene().posted).toEqual([]);
      // After a reload the turn stays ended: nothing waits, and no Stop is offered.
      await page.reload();
      await box(page).waitFor();
      await expectSettled(() => dock(page).count()).toBe(0);
      await expectSettled(() => stop(page).count()).toBe(0);
      expect(server.scene().posted).toEqual([]);
    });
  }

  test.if(Boolean(shots))(
    "the box with Stop while a question waits, at 1440 and 390, light and dark",
    async () => {
      const engine = engines[0] ?? "chromium";
      for (const [size, window] of [
        ["1440", LAPTOP],
        ["390", PHONE],
      ] as const)
        for (const theme of ["light", "dark"] as const) {
          api.requests = [question()];
          const page = await opened(engine, window, theme);
          await stop(page).waitFor({ timeout: 20_000 });
          await shoot(page, shots ?? "", `stop-waiting-${size}-${theme}`);
          await page.close();
        }
    },
  );
});
