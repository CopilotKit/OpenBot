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
  sendable,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";
import { NONE_RUNNING, STOP_ARGS } from "./settings-tool-cards-stop-jobs.calls";

setDefaultTimeout(60_000);

/**
 * WHAT OPENBOT CLOSED, OR HAD NOTHING TO DO, READS AS WHAT HAPPENED, IN A REAL BROWSER.
 *
 * Two things found on staging, drawn on the real conversation:
 *
 * - A job's question closed by Take over read "Dismissed · Outcome unknown" in the dock. The person
 *   dismissed nothing. A request OpenBot closed names why ("Closed when you took over"), as its
 *   receipt's reason says, with no outcome line.
 * - A Stop jobs call whose jobs had all ended read "Nothing was stopped" under a red "Not changed"
 *   badge, as an alert. Nothing went wrong. The server marks an answer with nothing to change, and the
 *   card tells it as a status under a neutral badge.
 *
 * Each is held by what carries the state: the receipt's name and its data-state, the card's
 * data-state, the status role (no alert), and the badge's tone token, never a colour.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/closed-without-answer-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves each state, light and dark, at a laptop's width and a phone's.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1440, height: 900 };

const ORG = "/api/v2/organizations/default";
const REQUESTS = `${ORG}/people/me/requests`;
const CALL = "call-stop-nothing";
/** What the server answers a Stop jobs call whose jobs have all ended, as the model reads it. */
const NOTHING_TO_STOP = `Nothing to change. ${NONE_RUNNING}`;

type Request = Record<string, unknown> & { id: string; state: string };

function request(over: Partial<Request> & { id: string }): Request {
  const at = "2026-12-31T10:00:00.000Z";
  return {
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT_ID,
    askingBotId: BOT_ID,
    conversationId: CONVERSATION,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject: "Include drafts?",
    message: null,
    options: ["Yes", "No"],
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id: over.id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

const WAITING = () => request({ id: "q-waiting", subject: "Which quarter?" });
const TAKEN_OVER = () =>
  request({ id: "q-taken-over", subject: "Which stage should it check?" });

/** The question as the server has it once Take over closed it: withdrawn, with its reason. */
const takenOverClosed = (): Request => ({
  ...TAKEN_OVER(),
  state: "withdrawn",
  canAnswer: false,
  options: [],
  updatedAt: "2026-12-31T10:20:00.000Z",
  receipt: {
    closedAt: "2026-12-31T10:20:00.000Z",
    answeredBy: null,
    via: null,
    version: null,
    reason: "taken_over",
    outcome: "unknown",
    message: null,
  },
});

const api = { open: [] as Request[], closed: [] as Request[] };

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** The requests API and the deployment, as the server answers them; anything else is the scene's. */
async function answered(
  incoming: globalThis.Request,
): Promise<Response | undefined> {
  const url = new URL(incoming.url);
  const path = url.pathname;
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
    });
  if (path === `${ORG}/bots`) return json({ bots: [BOT], nextCursor: null });
  if (path === `${ORG}/bots/${BOT_ID}`) return json({ bot: BOT });
  if (path === `${ORG}/people/me/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === `${ORG}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  if (path === REQUESTS) {
    const listed =
      url.searchParams.get("state") === "closed" ? api.closed : api.open;
    return json({
      requests: listed,
      counts: { open: api.open.length, later: 0 },
      nextCursor: null,
    });
  }
  const one = path.match(/\/requests\/([^/]+)$/);
  if (one && path.startsWith(REQUESTS)) {
    const found = [...api.open, ...api.closed].find(
      (each) => each.id === one[1],
    );
    return found
      ? json(found)
      : json({ title: "No such request.", status: 404 }, 404);
  }
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "file-request.fixture.tsx",
    also: answered,
    // The Bot's turn: "stop everything", over jobs that have all ended by the time it asks.
    turn: ({ runId }) => ({
      events: [
        {
          type: "TOOL_CALL_START",
          toolCallId: CALL,
          toolCallName: "mcp__openbot-settings__stop_jobs",
          parentMessageId: `stopping-${runId}`,
        },
        {
          type: "TOOL_CALL_ARGS",
          toolCallId: CALL,
          delta: JSON.stringify(STOP_ARGS),
        },
        { type: "TOOL_CALL_END", toolCallId: CALL },
        {
          type: "TOOL_CALL_RESULT",
          messageId: `${CALL}-result`,
          role: "tool",
          toolCallId: CALL,
          content: NOTHING_TO_STOP,
        },
      ],
      stored: [
        {
          id: `stopping-${runId}`,
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: CALL,
              type: "function",
              function: {
                name: "mcp__openbot-settings__stop_jobs",
                arguments: JSON.stringify(STOP_ARGS),
              },
            },
          ],
        },
        {
          id: `${CALL}-result`,
          role: "tool",
          toolCallId: CALL,
          content: NOTHING_TO_STOP,
        },
      ],
    }),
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
  api.open = [];
  api.closed = [];
});

type Window = { width: number; height: number };

async function open(
  engine: string,
  window: Window,
  theme: "light" | "dark",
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
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor();
  return page;
}

const dock = (page: Page) =>
  page.getByRole("region", { name: "Pending requests" });
const readRequestsAgain = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { readRequestsAgain: () => Promise<void> }
    ).readRequestsAgain(),
  );

describe.skipIf(!asked)("what OpenBot closed, or had nothing to do", () => {
  for (const engine of engines)
    for (const window of [LAPTOP, PHONE])
      for (const theme of ["light", "dark"] as const)
        test(`reads as what happened, in ${engine} at ${window.width}, ${theme}`, async () => {
          const at = `${engine}-${theme}-${window.width}`;
          api.open = [WAITING(), TAKEN_OVER()];
          const page = await open(engine, window, theme);
          await dock(page).waitFor({ timeout: 20_000 });

          // Stop everything, over jobs that have all ended.
          await box(page).click();
          await page.keyboard.insertText("Stop everything.");
          await sendable(page);
          await page.locator('[data-slot="composer-send"]').click();
          const card = page.locator(
            '[data-settings-card][data-state="unchanged"]',
          );
          await card.waitFor({ timeout: 20_000 });
          await expectSettled(() => server.scene().runs.length).toBe(1);

          // Told, in the neutral tone, never raised as an alert or drawn as a refusal.
          await expectSettled(() => card.getByRole("alert").count()).toBe(0);
          await expectSettled(() => card.getByRole("status").innerText()).toBe(
            NONE_RUNNING,
          );
          await expectSettled(() =>
            card.locator("[data-badge]").getAttribute("data-badge"),
          ).toBe("neutral");
          await expectSettled(() =>
            page.locator('[data-settings-card][data-state="refused"]').count(),
          ).toBe(0);

          // Take over closed the job's question: the dock says so, by name, with no outcome line.
          api.open = [WAITING()];
          api.closed = [takenOverClosed()];
          await readRequestsAgain(page);
          const receipt = dock(page).locator(
            '[role="group"][data-slot="request-receipt"][data-request-id="q-taken-over"]',
          );
          await receipt.waitFor({ timeout: 20_000 });
          await expectSettled(async () => ({
            name: await receipt.getAttribute("aria-label"),
            state: await receipt.getAttribute("data-state"),
          })).toEqual({
            name: "Closed when you took over",
            state: "withdrawn",
          });
          await expectSettled(() => receipt.innerText()).not.toContain(
            "Outcome unknown",
          );
          await expectSettled(() => receipt.innerText()).not.toContain(
            "Dismissed",
          );

          await styleConversation(page);
          await card.scrollIntoViewIfNeeded();
          await shoot(page, shots, `nothing-to-stop-${at}`);
          await receipt.scrollIntoViewIfNeeded();
          await shoot(page, shots, `closed-by-take-over-${at}`);
        });
});
