import { afterAll, beforeAll, describe, expect } from "bun:test";
import {
  DELEGATE_TOOL,
  taskReportMessageId,
} from "@openbot/shared/orchestration";
import type { Browser } from "playwright-core";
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
 * A TASK THAT FINISHES WHILE ITS CHAT IS OPEN BRINGS EVERYTHING ITS RESULT CARRIES, THERE AND THEN.
 *
 * FOUND IN THE END-TO-END RUN on staging (1.5 candidate 258): the main chat's task row turned Done
 * as the task finished, but the task's result, and the card of the document it made, showed only
 * once the chat was opened again. The row reads its task as it works; the result is a message the
 * server says in the chat that asked, read from the conversation's history, and nothing read that
 * history again when the task ended: it waited for the conversation list's word of a new line,
 * which can come while this tab's own turn is still ending, or before the store holds the line.
 *
 * So a task's end, heard from its own read, reads again what it brings: the history of the chat
 * that asked, until the task's report is in it, and what the task made. Here the conversation list
 * says nothing at all, and the store holds the report only a beat after the task is done, as the
 * server says it once the chat is free: the report and the document's card must still come, with no
 * reload.
 *
 * Drawn by the real conversation (`ChannelChat`) in the new design, with the Bot's `delegate` row
 * drawn by the app's renderer, against a server that answers as the API and the runtime do.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/task-finished-live.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the chat before the
 * task ends and after.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const ORGANIZATION = "/api/v2/organizations/default";
const TASK = "task-note";
const TASK_THREAD = "c-note";
const TITLE = "Write the launch note";
const REPORT =
  "The launch note is ready: one page, with the dates and the owners.";
const MADE = {
  id: "artifact-launch-note",
  title: "Launch note",
  kind: "document",
};
/** The page's clock, and every time the server gives: a weekday's late morning. */
const AT = "2026-12-31T10:00:00.000Z";

const HANDED_OUT = [
  { id: "u-ask", role: "user", content: "Write the launch note." },
  {
    id: "a-ask",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-note",
        type: "function",
        function: {
          name: DELEGATE_TOOL,
          arguments: JSON.stringify({ title: TITLE, brief: TITLE }),
        },
      },
    ],
  },
  {
    id: "r-note",
    role: "tool",
    toolCallId: "call-note",
    content: JSON.stringify({
      taskId: TASK,
      channelId: TASK_THREAD,
      title: TITLE,
    }),
  },
  {
    id: "a-started",
    role: "assistant",
    content: "I've started a task to write it.",
  },
];

const REPORTED = {
  id: taskReportMessageId("result", TASK, "run-1"),
  role: "assistant",
  content: REPORT,
};

/** What the test has the server say: whether the task is done, and how the history was read. */
const world = { done: false, readsSinceDone: 0 };

function apiTask() {
  const status = world.done ? "ready_for_review" : "working";
  return {
    id: TASK,
    botId: BOT_ID,
    conversationId: TASK_THREAD,
    threadId: "t-note",
    title: TITLE,
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: CONVERSATION,
    agent: { id: BOT_ID, name: BOT.name },
    status,
    stopReason: null,
    failure: null,
    failedAt: null,
    stoppedAt: null,
    workingSince: world.done ? null : AT,
    tryingAgainAt: null,
    lastActivityAt: AT,
    next: null,
    resolvedAt: null,
    createdAt: AT,
    updatedAt: AT,
  };
}

const json = (body: unknown) =>
  Response.json(body, { headers: { "cache-control": "private, no-store" } });

async function taskServer(request: Request): Promise<Response | undefined> {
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
    return json({
      items: world.done
        ? [
            {
              id: "item-note",
              kind: "artifact",
              title: MADE.title,
              createdAt: AT,
              messageId: "m-made",
              botId: BOT_ID,
              artifact: {
                artifactId: MADE.id,
                kind: MADE.kind,
                title: MADE.title,
              },
            },
          ]
        : [],
      nextCursor: null,
    });
  if (path === `${ORGANIZATION}/artifacts/${MADE.id}`)
    return json({
      artifact: {
        id: MADE.id,
        title: MADE.title,
        kind: MADE.kind,
        visibility: "private",
        owner: { id: "sam", name: "Sam Rivera" },
        source: {
          conversationId: TASK_THREAD,
          turnId: null,
          messageId: "m-made",
        },
        pinned: false,
        canEdit: true,
        canDelete: true,
        canShare: true,
        createdAt: AT,
        updatedAt: AT,
        currentVersion: 1,
      },
    });
  /*
   * The history. The server says the task's report once the chat is free, a beat after the task is
   * done, so the first read after the end doesn't hold it yet.
   */
  if (/\/threads\/[^/]+\/messages$/.test(path)) {
    if (world.done) world.readsSinceDone += 1;
    const said = world.done && world.readsSinceDone > 1;
    return json({ messages: said ? [...HANDED_OUT, REPORTED] : HANDED_OUT });
  }
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "task-finished-live.fixture.tsx",
    also: taskServer,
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

describe.skipIf(!asked)("a task that finishes while its chat is open", () => {
  for (const engine of (process.env.OPENBOT_APP_ENGINES ?? "chromium")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean))
    test(`shows its result and what it made, with no reload, in ${engine}`, async () => {
      world.done = false;
      world.readsSinceDone = 0;
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      const page = await browser.newPage({
        viewport: { width: 1280, height: 900 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => page.close());
      page.on("pageerror", (error) => console.error(error));
      await page.clock.setFixedTime(new Date(AT));
      await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await page.evaluate(() =>
        document.documentElement.setAttribute("data-redesign", ""),
      );
      await page
        .locator(
          `[data-slot=hand-row][data-title="${TITLE}"][data-state=working]`,
        )
        .first()
        .waitFor();
      await page.getByText("I've started a task to write it.").waitFor();
      await shoot(page, shots, `task-finished-live-${engine}-working`);
      // The same page, from here to the end: a reload would lose this.
      await page.evaluate(() => {
        (window as { stillOpen?: true }).stillOpen = true;
      });

      world.done = true;

      const report = page.locator("[data-slot=task-report]", {
        hasText: REPORT,
      });
      await report.waitFor();
      // The task's link went as it succeeded; its result carries Inspect work into its thread.
      await page
        .locator(`[data-slot=hand-row][data-title="${TITLE}"]`)
        .waitFor({ state: "detached" });
      await report
        .locator(`a[data-slot=quiet-thread][href="/channel/${TASK_THREAD}"]`)
        .waitFor({ state: "attached" });
      await report
        .locator(`[data-slot=artifact-card][data-artifact-id="${MADE.id}"]`)
        .waitFor();
      expect(
        await page.evaluate(
          () => (window as { stillOpen?: true }).stillOpen === true,
        ),
      ).toBe(true);
      // Read again until the report was in: the first read after the end came before it.
      expect(world.readsSinceDone).toBeGreaterThanOrEqual(2);
      await shoot(page, shots, `task-finished-live-${engine}-done`);
    });
});
