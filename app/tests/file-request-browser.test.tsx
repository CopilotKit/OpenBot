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

setDefaultTimeout(60_000);

/**
 * A BOT ASKS FOR A FILE, IN A REAL BROWSER, ON THE REAL CONVERSATION.
 *
 * The Bot calls `ask_person` with `file: true`; the server keeps it as a question that wants a file,
 * one request with one id. The conversation draws the call as its own card (Needs a source), the
 * decision dock offers Add a source, and the private picker it opens takes one file: uploaded to the
 * conversation as any attachment is, then given by its id in the request's answer, at the version
 * shown. I don't have it answers once, in words. After the answer the card says what was given, and
 * says it again after a reload, from the request the server keeps.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/file-request-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves each state, light and dark, at a desktop's width and a phone's.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const REQUESTS = "/api/v2/organizations/default/people/me/requests";
const CALL = "call-board-deck";
const QUESTION = "Can you share the Q3 board deck?";
const RESULT =
  "Put to the person in the source conversation, with a private file picker, and the file they choose comes with their answer.";

type Request = Record<string, unknown> & {
  id: string;
  version: number;
  state: string;
  receipt: Record<string, unknown> | null;
};

const fileRequest = (): Request => ({
  id: "board-deck",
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
  message: "The summary needs the numbers on the deck's slides.",
  raisedAt: "2026-12-31T10:00:00.000Z",
  updatedAt: "2026-12-31T10:00:00.000Z",
  expiresAt: null,
  interruptId: null,
  toolCallId: CALL,
  responseSchema: null,
  source: { kind: "question", id: "q-board-deck" },
  job: null,
  later: null,
  receipt: null,
  question: {
    id: "q-board-deck",
    threadId: "thread",
    question: QUESTION,
    wants: "file",
    createdAt: "2026-12-31T10:00:00.000Z",
  },
});

const api = {
  requests: [] as Request[],
  answers: [] as { id: string; body: Record<string, unknown> }[],
};

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

async function requestsAt(
  url: URL,
  incoming: globalThis.Request,
): Promise<Response | undefined> {
  const path = url.pathname;
  if (path === "/api/v2/organizations/default/deployment")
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
  if (path === "/api/v2/organizations/default/bots")
    return json({ bots: [BOT], nextCursor: null });
  if (path === `/api/v2/organizations/default/bots/${BOT_ID}`)
    return json({ bot: BOT });
  if (path === "/api/v2/organizations/default/people/me/approvals")
    return json({ approvals: [], nextCursor: null });
  if (path === "/api/v2/organizations/default/people/me/questions")
    return json({ questions: [], nextCursor: null });
  if (path === REQUESTS) {
    const closed = url.searchParams.get("state") === "closed";
    const shown = api.requests.filter(
      (one) => (one.state === "open") !== closed,
    );
    return json({
      requests: shown,
      counts: { open: shown.length, later: 0 },
      nextCursor: null,
    });
  }
  const one = path.match(/\/requests\/([^/]+)(\/answer)?$/);
  if (!one || !path.startsWith(REQUESTS)) return undefined;
  const found = api.requests.find((each) => each.id === one[1]);
  if (!found) return json({ title: "No such request.", status: 404 }, 404);
  if (one[2] === "/answer") {
    const body = (await incoming.json()) as Record<string, unknown>;
    api.answers.push({ id: found.id, body });
    const file = body.file as { attachmentId: string } | undefined;
    found.state = "answered";
    found.receipt = {
      closedAt: new Date().toISOString(),
      answeredBy: "sam",
      via: "app",
      answer: {
        ...(body.response ? { response: body.response } : {}),
        ...(file
          ? {
              file: {
                attachmentId: file.attachmentId,
                name: "q3-board-deck.pdf",
                mimeType: "application/pdf",
              },
            }
          : {}),
      },
      version: 1,
      reason: null,
      outcome: "pending",
    };
    return json(found);
  }
  return json(found);
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    // A page with the app's renderer for `ask_person`, which draws the card: the default page has none.
    fixture: "file-request.fixture.tsx",
    also: (incoming) => requestsAt(new URL(incoming.url), incoming),
    // The Bot's turn: it asks for the file with `ask_person`, and the question is put to the person.
    turn: ({ runId }) => ({
      events: [
        {
          type: "TOOL_CALL_START",
          toolCallId: CALL,
          toolCallName: "ask_person",
          parentMessageId: `asking-${runId}`,
        },
        {
          type: "TOOL_CALL_ARGS",
          toolCallId: CALL,
          delta: JSON.stringify({ question: QUESTION, file: true }),
        },
        { type: "TOOL_CALL_END", toolCallId: CALL },
        {
          type: "TOOL_CALL_RESULT",
          messageId: `${CALL}-result`,
          role: "tool",
          toolCallId: CALL,
          content: RESULT,
        },
      ],
      stored: [
        {
          id: `asking-${runId}`,
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: CALL,
              type: "function",
              function: {
                name: "ask_person",
                arguments: JSON.stringify({ question: QUESTION, file: true }),
              },
            },
          ],
        },
        {
          id: `${CALL}-result`,
          role: "tool",
          toolCallId: CALL,
          content: RESULT,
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
  api.requests = [];
  api.answers = [];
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
const card = (page: Page) => page.locator(".file-request-card");
const picker = (page: Page) =>
  page.getByRole("dialog", { name: "Add a source" });

/** The person asks; the Bot's turn asks them for the file. */
async function askedForFile(page: Page) {
  api.requests = [fileRequest()];
  await box(page).click();
  await page.keyboard.insertText("Summarise the Q3 board deck");
  await sendable(page);
  // Send, as a person presses it: on a phone, Enter in the box is a new line, not a send.
  await page.locator('[data-slot="composer-send"]').click();
  // The call's card, drawn by the app's renderer as the run goes.
  await card(page).waitFor({ timeout: 20_000 });
  /*
   * The server says its requests changed once the question is put (`hinted`), over a socket this page
   * doesn't have, so the page reads them again here, once the run has asked.
   */
  await expectSettled(() => server.scene().runs.length).toBe(1);
  await page.evaluate(() =>
    (
      window as unknown as { readRequestsAgain: () => Promise<void> }
    ).readRequestsAgain(),
  );
  await dock(page).waitFor({ timeout: 20_000 });
  await styleConversation(page);
}

describe.skipIf(!asked)("a Bot's request for a file", () => {
  for (const engine of engines) {
    for (const theme of ["light", "dark"] as const) {
      for (const window of [DESKTOP, PHONE]) {
        const at = `${engine}-${theme}-${window.width}`;
        test(`is one request: the call's card, Add a source in the dock, the file given by id, and the card after a reload, in ${at}`, async () => {
          const page = await open(engine, window, theme);
          await askedForFile(page);
          // The call's card waits, and leads to the dock, which draws the question once.
          await expectSettled(() => card(page).getAttribute("data-state")).toBe(
            "waiting",
          );
          await expectSettled(() =>
            card(page).getAttribute("data-request-id"),
          ).toBe("board-deck");
          await expectSettled(() =>
            page.locator("[data-add-source]").count(),
          ).toBe(1);
          await shoot(page, shots, `file-request-waiting-${at}`);

          await dock(page)
            .getByRole("button", { name: "Add a source" })
            .click();
          await picker(page).waitFor();
          await shoot(page, shots, `file-request-picker-${at}`);
          // Nothing leaves before a file is chosen.
          await expectSettled(() =>
            picker(page)
              .getByRole("button", { name: "Send file" })
              .isDisabled(),
          ).toBe(true);
          await picker(page)
            .locator('input[type="file"]')
            .setInputFiles({
              name: "q3-board-deck.pdf",
              mimeType: "application/pdf",
              buffer: Buffer.from("%PDF-1.7\n"),
            });
          await picker(page).locator('[data-slot="chosen-file"]').waitFor();
          await picker(page)
            .getByRole("textbox", { name: "Note (optional)" })
            .fill("Slide 4 has the numbers");
          await shoot(page, shots, `file-request-chosen-${at}`);
          await picker(page).getByRole("button", { name: "Send file" }).click();

          // Uploaded to the conversation, then given by its id, at the version shown.
          await expectSettled(() => api.answers.length).toBe(1);
          expect(server.scene().uploads).toEqual(["q3-board-deck.pdf"]);
          const stored = [...server.scene().files.keys()][0];
          expect(api.answers[0]).toEqual({
            id: "board-deck",
            body: {
              version: 1,
              file: { attachmentId: stored },
              response: "Slide 4 has the numbers",
            },
          });
          // Nothing was sent as a message, and no file rode a message.
          expect(server.scene().runs).toHaveLength(1);
          await expectSettled(() => picker(page).count()).toBe(0);
          await expectSettled(() => card(page).getAttribute("data-state")).toBe(
            "given",
          );
          await card(page).locator('[data-slot="given-file"]').waitFor();
          await shoot(page, shots, `file-request-given-${at}`);

          // After a reload, the card says the same, from the request the server keeps.
          await page.reload();
          await card(page).waitFor({ timeout: 20_000 });
          await expectSettled(() => card(page).getAttribute("data-state")).toBe(
            "given",
          );
        }, 120_000);
      }
    }

    test(`Write a reply on a request for a file asks for the part it needs, in ${engine}`, async () => {
      const page = await open(engine, DESKTOP, "light");
      await askedForFile(page);
      await dock(page).getByRole("button", { name: "Write a reply" }).click();
      await page
        .locator('[contenteditable="true"][aria-label^="Reply to "]')
        .waitFor();
      // The words are what's under test: they say what to put in the box instead of a file.
      await expectSettled(() =>
        page
          .locator(
            '[data-slot="composer-input"] .prompt-area-editor ~ div[aria-hidden="true"]',
          )
          .last()
          .textContent(),
      ).toBe("Paste the part it needs");
    }, 120_000);

    test(`I don't have it answers once, in words, and the card says so, in ${engine}`, async () => {
      const page = await open(engine, DESKTOP, "light");
      await askedForFile(page);
      await dock(page).getByRole("button", { name: "Add a source" }).click();
      await picker(page).waitFor();
      await picker(page)
        .getByRole("button", { name: "I don't have it" })
        .click();
      await expectSettled(() => api.answers.length).toBe(1);
      expect(api.answers[0]?.body).toEqual({
        version: 1,
        response: "I don't have that file.",
      });
      expect(server.scene().uploads).toEqual([]);
      await expectSettled(() => card(page).getAttribute("data-state")).toBe(
        "declined",
      );
      await shoot(page, shots, `file-request-declined-${engine}-light-1440`);
    }, 120_000);
  }
});
