import { afterAll, beforeAll, describe, expect } from "bun:test";
import {
  DELEGATE_TOOL,
  taskReportMessageId,
} from "@openbot/shared/orchestration";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT,
  BOT_ID,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(90_000);

/**
 * WHAT THE PERSON TOLD A JOB IS SAID WHERE THEY SAID IT, IN THE CHAT THAT ASKED FOR IT.
 *
 * FOUND IN THE END-TO-END RUN on staging (1.5 candidate 358): the person took a busy job over, then
 * typed "Carry on." in its thread. The main chat drew "You told it: Carry on." above the take-over's
 * notice, though it was said after it: the line was drawn under the job's card, where the job began,
 * not where the server said it. The server says the person's words in that chat as they say them,
 * as its own message (a steer), after the notice; so the line is drawn at that message, the latest
 * one per job, and every line of the chat reads in the order it happened, live and after a reload.
 *
 * Drawn by the real conversation (`ChannelChat`) in the new design, with the Bot's `delegate` row
 * drawn by the app's renderer, against a server that answers as the API does.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/steer-line-order-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the chat.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const ORGANIZATION = "/api/v2/organizations/default";
const TASK = "task-museums";
const TASK_THREAD = "c-museums";
const TITLE = "Today's closing times for eight Seattle museums";
const NOTICE =
  "You took over, so I stopped working on this. Hand it back and I'll carry on. I hadn't finished a step yet.";
const FIRST = "Carry on.";
const RESULT = "Three museums are closed today; the other five close at 5 PM.";
const LATER = "Check Friday too.";
const AT = "2027-01-01T04:10:00.000Z";

const ASKED = [
  { id: "u-ask", role: "user", content: "Find today's museum hours." },
  {
    id: "a-ask",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-museums",
        type: "function",
        function: {
          name: DELEGATE_TOOL,
          arguments: JSON.stringify({ title: TITLE, brief: TITLE }),
        },
      },
    ],
  },
  {
    id: "r-museums",
    role: "tool",
    toolCallId: "call-museums",
    content: JSON.stringify({
      taskId: TASK,
      channelId: TASK_THREAD,
      title: TITLE,
    }),
  },
  { id: "a-started", role: "assistant", content: "I've started a job for it." },
  {
    id: taskReportMessageId("failed", TASK, "stop-9c8b7a6f5e4d3c2b1a0f9e8d"),
    role: "assistant",
    content: NOTICE,
  },
  {
    id: taskReportMessageId("steer", TASK, "1a2b3c4d"),
    role: "assistant",
    content: FIRST,
  },
];
const THEN = [
  {
    id: taskReportMessageId("result", TASK, "5e6f7a8b"),
    role: "assistant",
    content: RESULT,
  },
  {
    id: taskReportMessageId("steer", TASK, "9c0d1e2f"),
    role: "assistant",
    content: LATER,
  },
];

/** What the chat's history holds: up to the first thing the person told the job, or all of it. */
const world = { all: false };

function apiTask() {
  return {
    id: TASK,
    botId: BOT_ID,
    conversationId: TASK_THREAD,
    threadId: "t-museums",
    title: TITLE,
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: CONVERSATION,
    agent: { id: BOT_ID, name: BOT.name },
    status: "working",
    stopReason: null,
    failure: null,
    failedAt: null,
    stoppedAt: null,
    workingSince: AT,
    tryingAgainAt: null,
    lastActivityAt: AT,
    next: null,
    resolvedAt: null,
    steer: { text: world.all ? LATER : FIRST, at: AT },
    createdAt: AT,
    updatedAt: AT,
  };
}

const json = (body: unknown) =>
  Response.json(body, { headers: { "cache-control": "private, no-store" } });

async function jobServer(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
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
  if (path === `${ORGANIZATION}/tasks/${TASK}`)
    return json({ task: apiTask() });
  if (path === `${ORGANIZATION}/conversations/${TASK_THREAD}/files`)
    return json({ items: [], nextCursor: null });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: world.all ? [...ASKED, ...THEN] : ASKED });
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "task-finished-live.fixture.tsx",
    also: jobServer,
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

/** The chat's lines that say these words, in the order they are drawn on the page. */
async function drawnOrder(page: Page, words: readonly string[]) {
  return page.evaluate((said) => {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    const seen: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      for (const one of said)
        if (text.includes(one) && !seen.includes(one)) seen.push(one);
    }
    return seen;
  }, words);
}

async function open(page: Page) {
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await page.getByText("I've started a job for it.").waitFor();
  await page.getByText(NOTICE).waitFor();
}

const steerLines = (page: Page) => page.locator("[data-slot=task-steer]");

describe.skipIf(!asked)("what the person told a job", () => {
  for (const engine of (process.env.OPENBOT_APP_ENGINES ?? "chromium")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean))
    test(`is drawn where they said it, after the take-over notice, once per job, in ${engine}`, async () => {
      world.all = false;
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      const page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => page.close());
      page.on("pageerror", (error) => console.error(error));
      await page.clock.setFixedTime(new Date(AT));

      // After the take over, the person told the job to carry on: the line comes after the notice.
      await open(page);
      await steerLines(page).filter({ hasText: FIRST }).waitFor();
      await expectSettled(() => steerLines(page).count()).toBe(1);
      expect(await drawnOrder(page, [TITLE, NOTICE, FIRST])).toEqual([
        TITLE,
        NOTICE,
        FIRST,
      ]);
      await shoot(page, shots, `steer-line-order-${engine}-after-notice`);

      // The job's result came, then they told it something else: one line, moved to where they said it.
      world.all = true;
      await page.reload();
      await open(page);
      await steerLines(page).filter({ hasText: LATER }).waitFor();
      await expectSettled(() => steerLines(page).count()).toBe(1);
      expect(await drawnOrder(page, [TITLE, NOTICE, RESULT, LATER])).toEqual([
        TITLE,
        NOTICE,
        RESULT,
        LATER,
      ]);
      await expectSettled(() =>
        page.getByText(FIRST, { exact: true }).count(),
      ).toBe(0);
      await shoot(page, shots, `steer-line-order-${engine}-moved`);
    });
});
