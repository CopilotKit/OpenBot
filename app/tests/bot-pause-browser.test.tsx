import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserType, Page, Route } from "playwright-core";
import { approvalInboxResponse, approvalWriteResponse } from "./approvals-api";
import { bundle, packageDir, stylesheet } from "./artifacts-screens.harness";
import { answerBotsList } from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  TASKS_PATH,
} from "./conversations-api";
import { test } from "./renderer-crash";
import { CHECK_IN_ITEMS_PATH } from "./schedules-api";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * A Bot's own pause, held by the server as an approval, in a real browser: drawn on OpenBot's
 * approval card in the app's stylesheet, light and dark, at a laptop's width and a phone's.
 *
 * - A pause about one of the Bot's tool calls is that call's card, beside an ordinary tool approval.
 * - A pause that asks for something to fill in is a form drawn from its schema: a choice, a tick box
 *   and a number, checked in the page before anything is sent, then sent as the decision's response.
 *   Reloaded before it is answered, it is drawn again.
 * - A pause past its time offers only Deny.
 * - Needs you lists them; Answer opens the conversation at the form.
 *
 * Nothing scrolls sideways.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-pause-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as pause-<state>-<engine>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];
const ORIGIN = "http://openbot.test";
const THREAD = "thread-1";
const BOT = "finance-agent";

const ASK = {
  id: "u1",
  role: "user",
  content: "Write the quarterly report and send it to the board.",
};
const INVITE_CALL = {
  id: "a1",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: "invite-1",
      type: "function",
      function: {
        name: "mcp__arcade-GoogleCalendar__CreateEvent",
        arguments: JSON.stringify({
          summary: "Report review",
          attendee_emails: ["board@example.com"],
        }),
      },
    },
  ],
};
const SEND_CALL = {
  id: "a2",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: "send-1",
      type: "function",
      function: {
        name: "send_report",
        arguments: JSON.stringify({ to: "board@example.com", quarter: "Q4" }),
      },
    },
  ],
};
const ASKING = {
  id: "a3",
  role: "assistant",
  content: "I can start the report once I know which quarter it covers.",
};

const policy = {
  behaviour: "ask",
  source: "default",
  reason: "The Bot paused to ask you.",
};

function pause(
  id: string,
  interrupt: Record<string, unknown>,
  action: Record<string, unknown> = {},
) {
  return {
    id,
    status: "pending",
    createdAt: "2026-12-17T09:00:00.000Z",
    action: {
      botId: BOT,
      toolRef: `interrupt/${String(interrupt.reason)}`,
      effect: "write",
      scope: BOT,
      threadId: THREAD,
      policy,
      ...action,
    },
    interrupt,
  };
}

const inviteApproval = {
  id: "approval-invite",
  status: "pending",
  createdAt: "2026-12-17T09:00:00.000Z",
  action: {
    botId: BOT,
    toolRef: "arcade-GoogleCalendar/CreateEvent",
    effect: "write",
    scope: "arcade-GoogleCalendar",
    threadId: THREAD,
    toolCallId: "invite-1",
    args: { summary: "Report review", attendee_emails: ["board@example.com"] },
    target: {},
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people asks you first.",
      kind: "sending",
    },
  },
};
const toolPause = pause(
  "pause-tool",
  {
    id: "int_send",
    reason: "tool_call",
    title: "Send the report to the board?",
  },
  {
    toolRef: "send_report",
    toolCallId: "send-1",
    args: { to: "board@example.com", quarter: "Q4" },
  },
);
const formPause = pause("pause-form", {
  id: "int_report_scope",
  reason: "input_required",
  title: "Which report?",
  description: "Pick the quarter and how long the report should be.",
  responseSchema: {
    type: "object",
    required: ["quarter"],
    properties: {
      quarter: { type: "string", enum: ["Q1", "Q2", "Q3", "Q4"] },
      includeDrafts: { type: "boolean" },
      pages: { type: "integer", minimum: 1, maximum: 20, default: 4 },
      notes: { type: "string", maxLength: 500 },
    },
  },
  fieldLabels: {
    quarter: "Quarter",
    includeDrafts: "Include drafts",
    pages: "Pages",
    notes: "Notes for the report",
  },
  // The message the run ended on when the Bot paused: the card is drawn right after it.
  afterMessageId: "a3",
});
const confirmPause = pause(
  "pause-confirm",
  {
    id: "int_confirm",
    reason: "confirmation",
    message: "Archive last quarter's drafts once the report is out?",
  },
  {
    // What the Bot sent with its question, as the server puts it on the action's arguments.
    args: {
      value: {
        steps: [
          { description: "Move the Q3 drafts to Archive", status: "enabled" },
          {
            description: "Keep the final report where it is",
            status: "enabled",
          },
          { description: "Tell the board it's done", status: "disabled" },
        ],
      },
    },
  },
);
const latePause = pause("pause-late", {
  id: "int_late",
  reason: "confirmation",
  message: "Send the reminder to the board now?",
  expiresAt: "2020-01-01T00:00:00.000Z",
});

/**
 * The Tasks list as the server lists the two pauses: each an approval, titled by the pause title
 * rule (`pausePhrase`), opened in its conversation to answer.
 */
const listed = (id: string, title: string, detail: string | null) => ({
  id: `approval:${id}`,
  kind: "approval",
  sourceId: id,
  state: "needs_you",
  speed: "today",
  rank: 1,
  title,
  detail,
  ask: "approval",
  bots: [{ id: BOT, name: "Ledger", role: "holder" }],
  taskId: null,
  conversationId: CHANNEL_ID,
  link: null,
  sourceApp: null,
  waitingOn: null,
  looksDone: null,
  returnedAt: null,
  raisedAt: "2026-12-17T09:00:00.000Z",
  updatedAt: "2026-12-17T09:00:00.000Z",
  doneAt: null,
});
const CHANNEL_ID = "c1";
const TASK_LIST = [
  listed(
    "pause-form",
    "Which report?",
    "Pick the quarter and how long the report should be.",
  ),
  listed(
    "pause-confirm",
    "Archive last quarter's drafts once the report is out?",
    null,
  ),
];

type Server = {
  messages: unknown[];
  requests: Record<string, unknown>[];
  decided: { id: string; body: unknown }[];
};

async function fulfil(route: Route, answer: Response) {
  return route.fulfill({
    status: answer.status,
    contentType: answer.headers.get("content-type") ?? "application/json",
    body: await answer.text(),
  });
}

const CHANNEL = {
  id: "c1",
  name: "Quarterly report",
  agentIds: [BOT],
  threadId: THREAD,
  active: true,
  lastMessageAt: "2026-12-17T09:00:00.000Z",
  summary: null,
  lastMessage: "Which quarter?",
  lastMessageAgentId: BOT,
  createdAt: "2026-12-17T08:50:00.000Z",
  pinned: false,
  lastReadAt: null,
};

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("bot-pause-browser.fixture.tsx");
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Window = { width: number; height: number };

async function open(
  engine: string,
  theme: "light" | "dark",
  window: Window,
  server: Server,
  path = "/",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === "/pause.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (path === "/conversation.json")
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(server.messages),
      });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) {
      const method = request.method();
      const body = request.postData() ?? undefined;
      const bots = answerBotsList(
        url.href,
        { method, body },
        { visible: [{ id: BOT, name: "Ledger" }] },
      );
      if (bots) return fulfil(route, bots);
      const wrote = approvalWriteResponse(
        path,
        { method, body },
        { requests: server.requests },
      );
      if (wrote) {
        const sent = JSON.parse(body ?? "{}") as { decision: string };
        const id = decodeURIComponent(path.split("/").at(-2) ?? "");
        server.decided.push({ id, body: sent });
        server.requests = server.requests.map((one) =>
          one.id === id
            ? {
                ...one,
                status: sent.decision === "deny" ? "denied" : "approved",
                decision: sent.decision,
                decidedAt: "2026-12-17T09:05:00.000Z",
              }
            : one,
        );
        return fulfil(route, wrote);
      }
      const read = approvalInboxResponse(path, {
        enabled: true,
        requests: server.requests,
        questions: [],
      });
      if (read) return fulfil(route, read);
      if (path === CONVERSATIONS_PATH)
        return route.fulfill({ json: conversationPage([CHANNEL]) });
      if (path === TASKS_PATH)
        return route.fulfill({ json: { tasks: [], nextCursor: null } });
      if (path.endsWith("/task-list"))
        return route.fulfill({
          json: {
            entries: TASK_LIST,
            counts: {
              needsYou: TASK_LIST.length,
              beingHandled: 0,
              done: 0,
              now: 0,
            },
            unavailable: [],
            nextCursor: null,
          },
        });
      if (path === CHECK_IN_ITEMS_PATH)
        return route.fulfill({ json: { checkInItems: [], nextCursor: null } });
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/pause.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/** The app's stylesheet for what is on the page now, added again as new classes come in. */
async function styled(page: Page) {
  /*
   * Again until no new class comes in: styled, a card can grow tall enough to fold, and the Show all
   * it then draws brings classes of its own. Styled once, it was drawn unstyled, a size too big.
   */
  const seen = new Set<string>();
  // Done after two looks in a row bring nothing new: a fold measures, then draws, a few frames on.
  for (let pass = 0, quiet = 0; pass < 10 && quiet < 2; pass++) {
    const classes = await page.evaluate(() =>
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    );
    const fresh = classes.filter((name) => !seen.has(name));
    if (fresh.length === 0) quiet++;
    else {
      quiet = 0;
      for (const name of classes) seen.add(name);
      await page.addStyleTag({ content: await stylesheet([...seen]) });
    }
    // Frames for the fold to measure what the new styles drew, and to draw what it decided.
    await page.evaluate(
      () =>
        new Promise((done) => {
          let frames = 4;
          const next = () =>
            --frames > 0 ? requestAnimationFrame(next) : done(null);
          requestAnimationFrame(next);
        }),
    );
  }
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    for (const animation of document.getAnimations())
      if (
        animation.effect?.getComputedTiming().iterations !==
        Number.POSITIVE_INFINITY
      )
        animation.finish();
  });
}

async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

async function scrollsSideways(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
}

const cards = (page: Page) =>
  page.getByRole("region", { name: "Waiting for your approval" });

/**
 * For each card waiting on the person: whether every answer and the button that sends are drawn in
 * full, none under a fold, and whether something in the card was folded at all. Read by role: the
 * answers are the radios of the card's answer group, the sender the card's last button.
 */
async function answersInView(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>('[data-slot="decision-card"]'),
    ].map((card) => {
      const hidden = (element: Element) => {
        const box = element.getBoundingClientRect();
        const fold = element.parentElement?.closest("[data-folded]");
        if (!fold || !card.contains(fold)) return false;
        return box.bottom > fold.getBoundingClientRect().bottom + 0.5;
      };
      const answers = [
        ...card.querySelectorAll('fieldset > label input[type="radio"]'),
      ].map((radio) => radio.closest("label") ?? radio);
      const buttons = [...card.querySelectorAll("button")];
      const sender = buttons[buttons.length - 1];
      return {
        answers: answers.length,
        hidden:
          answers.filter(hidden).length + (sender && hidden(sender) ? 1 : 0),
        folded: card.querySelector("[data-folded]") !== null,
      };
    }),
  );
}

/** A form longer than a phone shows: a dozen fields, each with a line of help. */
const longForm = pause("pause-long", {
  id: "int_long",
  reason: "input_required",
  title: "Fill in the expense claim",
  afterMessageId: "a3",
  responseSchema: {
    type: "object",
    required: ["merchant"],
    properties: Object.fromEntries(
      [
        "merchant",
        "amount",
        "currency",
        "date",
        "category",
        "project",
        "client",
        "attendees",
        "purpose",
        "receipt",
        "approver",
        "notes",
      ].map((name) => [
        name,
        {
          type: "string",
          maxLength: 80,
          description: `What the claim's ${name} is, as it appears on the receipt.`,
        },
      ]),
    ),
  },
});

/** An ordinary tool approval whose arguments run longer than a phone shows. */
const longToolApproval = {
  ...inviteApproval,
  id: "approval-long",
  action: {
    ...inviteApproval.action,
    args: {
      summary: "Quarterly report review with the board and the finance team",
      attendee_emails: Array.from(
        { length: 24 },
        (_, index) => `person${index + 1}@example.com`,
      ),
      description: "Walk through the quarter. ".repeat(40),
    },
  },
};

const WINDOWS: Window[] = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

describe.skipIf(!asked)("a card waiting on the person", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      test(`never folds its answers away, however long, in ${engine}, ${theme}, on a phone`, async () => {
        // A long form, and an ordinary tool approval with long arguments, at a phone's size.
        const server: Server = {
          messages: [ASK, INVITE_CALL, ASKING],
          requests: [{ ...longToolApproval }, longForm],
          decided: [],
        };
        const page = await open(
          engine,
          theme,
          { width: 390, height: 844 },
          server,
        );
        try {
          await expectSettled(() => cards(page).count()).toBe(2);
          await page
            .getByRole("form", { name: "Fill in the expense claim" })
            .waitFor({ timeout: 15_000 });
          await styled(page);
          // Each card was long enough to fold, and folded only what it asks about.
          await expectSettled(() => answersInView(page)).toEqual([
            { answers: 4, hidden: 0, folded: true },
            { answers: 2, hidden: 0, folded: true },
          ]);
          /*
           * One frame per card, as the phone shows it: a full-page picture makes the window as tall
           * as the page, and every card unfolds for it.
           */
          if (shots) {
            mkdirSync(shots, { recursive: true });
            const drawn = page.locator('[data-slot="decision-card"]');
            for (const at of [0, 1]) {
              await drawn.nth(at).screenshot({
                path: join(
                  shots,
                  `pause-9-long-on-phone-${at === 0 ? "tool" : "form"}-${engine}-${theme}.png`,
                ),
              });
            }
          }
          expect(await scrollsSideways(page)).toBe(false);
        } finally {
          await page.close();
        }
      }, 120_000);
});

describe.skipIf(!asked)("a Bot's pause as an approval", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of WINDOWS) {
        const name = `${engine}-${theme}-${window.width}`;

        test(`is OpenBot's card, checked and sent, in ${engine}, ${theme}, ${window.width}px`, async () => {
          // A pause about the Bot's own tool call, under an ordinary tool approval.
          const server: Server = {
            messages: [ASK, INVITE_CALL, SEND_CALL],
            requests: [inviteApproval, toolPause],
            decided: [],
          };
          let page = await open(engine, theme, window, server);
          try {
            await expectSettled(() => cards(page).count()).toBe(2);
            const toolCard = cards(page).filter({
              hasText: "Send the report to the board?",
            });
            await expectSettled(() => toolCard.getByRole("radio").count()).toBe(
              4,
            );
            await styled(page);
            await shoot(page, `pause-1-tool-call-${name}`);
            expect(await scrollsSideways(page)).toBe(false);
            await page.close();

            // A question to fill in, and a yes or no, where the Bot stopped.
            server.messages = [ASK, ASKING];
            server.requests = [formPause, confirmPause];
            page = await open(engine, theme, window, server);
            const form = page.getByRole("form", { name: "Which report?" });
            await form.waitFor({ timeout: 15_000 });
            await expectSettled(() => cards(page).count()).toBe(2);
            // The steps the Bot sent are on the yes or no's card, a line each.
            expect(
              await page
                .locator('[data-slot="action-details"] dd')
                .first()
                .innerText(),
            ).toContain("Move the Q3 drafts to Archive (enabled)");
            await styled(page);
            // The card under the Bot's message and the one over the message box: the same edges.
            const edges = await cards(page).evaluateAll((drawn) =>
              drawn.map((card) => {
                const box = card.getBoundingClientRect();
                return [Math.round(box.left), Math.round(box.right)];
              }),
            );
            expect(edges).toHaveLength(2);
            expect(edges[1]).toEqual(edges[0]);
            // A fold's Show all is the card's small text, not the page's 15px.
            for (const size of await page
              .locator('[data-slot="chat-fold-toggle"]')
              .evaluateAll((toggles) =>
                toggles.map((toggle) => getComputedStyle(toggle).fontSize),
              ))
              expect(size).toBe("12.8px");
            await shoot(page, `pause-2-form-and-confirm-${name}`);
            expect(await scrollsSideways(page)).toBe(false);

            // Reloaded before it is answered: drawn again, from the server's list.
            await page.close();
            page = await open(engine, theme, window, server);
            const again = page.getByRole("form", { name: "Which report?" });
            await again.waitFor({ timeout: 15_000 });
            await styled(page);
            await shoot(page, `pause-3-reloaded-${name}`);

            // Nothing picked for the required choice, and a number past what the Bot takes: the
            // card says so, and nothing is sent.
            const formCard = cards(page).filter({ has: again });
            const pages = again.getByRole("spinbutton", { name: "Pages" });
            await pages.fill("40");
            await formCard.getByRole("button", { name: "Send answer" }).click();
            await expectSettled(() => pages.getAttribute("aria-invalid")).toBe(
              "true",
            );
            await expectSettled(() =>
              again
                .getByRole("radio", { name: "Q1" })
                .getAttribute("aria-invalid"),
            ).toBe("true");
            await styled(page);
            await shoot(page, `pause-4-form-problems-${name}`);
            expect(server.decided).toEqual([]);

            await again.getByRole("radio", { name: "Q4" }).click();
            await pages.fill("6");
            await again.getByRole("switch", { name: "Include drafts" }).click();
            await again
              .getByRole("textbox", { name: "Notes for the report" })
              .fill("Lead with the cash position.");
            await formCard.getByRole("button", { name: "Send answer" }).click();
            await expectSettled(() => server.decided.length).toBe(1);
            expect(server.decided[0]).toEqual({
              id: "pause-form",
              body: {
                decision: "allow_once",
                response: {
                  quarter: "Q4",
                  includeDrafts: true,
                  pages: 6,
                  notes: "Lead with the cash position.",
                },
              },
            });
            await again.waitFor({ state: "detached", timeout: 15_000 });
            await styled(page);
            await shoot(page, `pause-5-answered-${name}`);
            await page.close();

            // The server carried the conversation on, and it went on to another turn. Opened again,
            // the answered pause is still where it was asked, folded with its answer.
            server.messages = [
              ASK,
              ASKING,
              {
                id: "u4",
                role: "user",
                content: "Thanks. Now draft the cover note.",
              },
              {
                id: "a5",
                role: "assistant",
                content: "Here is the cover note.",
              },
            ];
            server.requests = server.requests.map((request) =>
              request.id === "pause-form"
                ? { ...request, status: "completed" }
                : request,
            );
            page = await open(engine, theme, window, server);
            await page.getByText("Here is the cover note.").waitFor({
              timeout: 15_000,
            });
            const where = page.locator(
              '[data-message-id="a3"] [data-slot="decision-card"]',
            );
            await expectSettled(() => where.count()).toBe(1);
            expect(await where.locator('input[type="radio"]').count()).toBe(0);
            await styled(page);
            await shoot(page, `pause-5b-answered-reopened-${name}`);
            await page.close();

            // Past the time the Bot gave: Deny only.
            server.requests = [latePause];
            page = await open(engine, theme, window, server);
            await expectSettled(() => cards(page).count()).toBe(1);
            await expectSettled(() =>
              cards(page).getByRole("radio").count(),
            ).toBe(1);
            await styled(page);
            await shoot(page, `pause-6-too-late-${name}`);
            await page.close();

            // Needs you: the yes or no answered on its row, the form opened in its conversation.
            server.requests = [{ ...formPause }, confirmPause];
            page = await open(engine, theme, window, server, "/needs-you");
            const answer = page.getByRole("button", {
              name: "Answer: Which report?",
            });
            await answer.waitFor({ timeout: 15_000 });
            // And on its Needs you row, where a tool's arguments show.
            await page
              .getByLabel("What the Bot sent")
              .waitFor({ timeout: 15_000 });
            await styled(page);
            await shoot(page, `pause-7-needs-you-${name}`);
            expect(await scrollsSideways(page)).toBe(false);
            await answer.click();
            await page
              .getByRole("form", { name: "Which report?" })
              .waitFor({ timeout: 15_000 });
            expect(new URL(page.url()).pathname).toBe("/channel/c1");
            await styled(page);
            await shoot(page, `pause-8-opened-from-needs-you-${name}`);
            await page.close();

            /*
             * The Needs you sheet over Conversations, from the Tasks list: each pause by its title,
             * opened in its conversation to answer, as every approval there is.
             */
            page = await open(
              engine,
              theme,
              window,
              server,
              "/needs-you-sheet",
            );
            const review = page.getByLabel("Review: Which report?");
            await review.waitFor({ timeout: 15_000 });
            expect(
              await page
                .getByLabel(
                  "Review: Archive last quarter's drafts once the report is out?",
                )
                .count(),
            ).toBe(1);
            await styled(page);
            await shoot(page, `pause-7b-needs-you-sheet-${name}`);
            expect(await scrollsSideways(page)).toBe(false);
            await review.click();
            await page
              .getByRole("form", { name: "Which report?" })
              .waitFor({ timeout: 15_000 });
            expect(new URL(page.url()).pathname).toBe("/channel/c1");
          } finally {
            await page.close();
          }
        }, 120_000);
      }
});
