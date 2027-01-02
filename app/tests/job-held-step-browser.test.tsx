import { afterAll, beforeAll, describe, expect } from "bun:test";
import {
  DELEGATE_TOOL,
  shapedReportOnce,
  taskReportMessageId,
} from "@openbot/shared/orchestration";
import { NOT_DRAWN } from "@openbot/shared/tool-steps";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT_ID,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * A JOB'S STEP THAT DREW A TABLE AND ASKED FOR THE BROWSER, TAKEN OVER AND HANDED BACK, IN A REAL
 * BROWSER.
 *
 * FOUND ON STAGING (1.5): a job's step drew a table and asked the person to take over its Bot's
 * browser. The person took the job's subthread over, then handed it back, and the job finished. The
 * table was never drawn; the subthread still said "A browser task is paused in this conversation"
 * and that its Bot was driving this subthread; and the main chat still said the person had taken the
 * job over, above the job's result.
 *
 * Served here as the server now keeps it: the Bot's call for the browser answered, when the person
 * hands the job back, with what the hand back did, and the table (asked for in the same step, so not
 * drawn then) drawn once by the Bot in the turn carried on from it. Drawn once, live as the carried-on
 * turn comes in and after a reload; once the job has ended, nothing says a browser task is paused or
 * that the Bot is driving this subthread; and in the main chat the take over's word gives way to the
 * job's result.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/job-held-step-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the screens.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const LEAD = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  builtIn: true,
  endpoint: null as string | null,
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};

const MAIN_THREAD = "launch-thread";
const JOB = "sub-seats";
const JOB_THREAD = "seats-thread";
const TASK = "task-seats";
const TITLE = "Compare tonight's seats";
const REASON = "Please sign in to the box office so I can read the seats.";
const TABLE_TITLE = "Seats left tonight";
const RESULT = "Row F has the most seats left tonight: 14.";
const at = new Date(Date.UTC(2026, 11, 31, 10, 0)).toISOString();

const TABLE = {
  title: TABLE_TITLE,
  columns: ["Row", "Seats left"],
  rows: [{ cells: ["E", 6] }, { cells: ["F", 14] }],
};

/** What the Bot's call for the browser is answered with once the person hands the job back. */
const HANDED_BACK = JSON.stringify({
  ok: true,
  requestId: "request-help",
  handoffStatus: "completed",
  result: `A person took control to do what you asked: "${REASON}" They have finished and handed control back to you. Look at the page again to see it as they left it, then carry on with the task.`,
});

const call = (id: string, name: string, args: unknown) => ({
  id,
  type: "function" as const,
  function: { name, arguments: JSON.stringify(args) },
});

/** The job's subthread while the person holds the job: the step, the table not drawn, the call open. */
const heldMessages = () => [
  { id: "asked", role: "user", content: TITLE },
  {
    id: "step",
    role: "assistant",
    content: "",
    toolCalls: [
      call("table-early", "showTable", TABLE),
      call("help", "computer_request_help", { reason: REASON }),
    ],
  },
  {
    id: "table-early-answer",
    role: "tool",
    toolCallId: "table-early",
    content: NOT_DRAWN,
  },
];

/** The same, once handed back: the call answered, and the turn carried on from it drawing the table. */
const carriedMessages = () => [
  ...heldMessages(),
  { id: "help-answer", role: "tool", toolCallId: "help", content: HANDED_BACK },
  {
    id: "redraw",
    role: "assistant",
    content: "",
    toolCalls: [call("table-late", "showTable", TABLE)],
  },
  {
    id: "table-late-answer",
    role: "tool",
    toolCallId: "table-late",
    content: "The sortable table is now on screen for the person.",
  },
  { id: "said", role: "assistant", content: RESULT },
];

const HELD_ID = taskReportMessageId(
  "failed",
  TASK,
  shapedReportOnce("held", "h1"),
);
const RESULT_ID = taskReportMessageId("result", TASK, "run-2");

/** The main chat: the job handed out, the take over's word, then the job's result. */
const mainMessages = () => [
  { id: "u-seats", role: "user", content: TITLE },
  {
    id: "a-seats",
    role: "assistant",
    content: "I'll get that started and report back here.",
    toolCalls: [
      call("call-seats", DELEGATE_TOOL, { title: TITLE, brief: TITLE }),
    ],
  },
  {
    id: "r-seats",
    role: "tool",
    toolCallId: "call-seats",
    content: JSON.stringify({ taskId: TASK, channelId: JOB, title: TITLE }),
  },
  {
    id: HELD_ID,
    role: "assistant",
    content:
      "You took over. I've paused, and I'll carry on from here when you hand it back.",
  },
  { id: RESULT_ID, role: "assistant", content: RESULT },
];

/**
 * The server's state: whether the person holds the job, the run that carries it on after the hand
 * back (joined once), and whether the job has ended.
 */
let tookOver = true;
let run = 4;
let carrying = false;
let ended = false;
let handBacks = 0;

function fresh(held: boolean) {
  tookOver = held;
  run = held ? 4 : 5;
  carrying = false;
  ended = !held;
  handBacks = 0;
}

const work = () =>
  carrying
    ? [
        {
          kind: "turn",
          key: "turn-carried",
          botId: LEAD.id,
          botName: LEAD.name,
          since: at,
        },
      ]
    : [];

const mainChat = () => ({
  id: CONVERSATION,
  name: LEAD.name,
  botIds: [LEAD.id],
  threadId: MAIN_THREAD,
  active: true,
  lastMessageAt: at,
  main: true,
  originConversationId: null,
  driver: "person",
  tookOver: false,
  run: 0,
  work: [],
});

const jobThread = () => ({
  ...mainChat(),
  id: JOB,
  name: TITLE,
  threadId: JOB_THREAD,
  main: false,
  originConversationId: CONVERSATION,
  driver: tookOver ? "person" : "bot",
  tookOver,
  run,
  work: work(),
});

const task = () => ({
  id: TASK,
  botId: LEAD.id,
  conversationId: JOB,
  threadId: JOB_THREAD,
  title: TITLE,
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: CONVERSATION,
  agent: null,
  status: ended ? "ready_for_review" : "working",
  jobState: ended ? "succeeded" : tookOver ? "held" : "at_work",
  failure: null,
  failedAt: null,
  stoppedAt: null,
  workingSince: ended ? null : at,
  tryingAgainAt: null,
  lastActivityAt: at,
  next: null,
  resolvedAt: null,
  createdAt: at,
  updatedAt: at,
});

/** The Bot's computer: its request waits on the person until the hand back withdraws it. */
const control = () => ({
  holder: "bot",
  since: at,
  requested: !ended && !carrying && tookOver,
  transitioning: false,
  resumeSnapshotRequired: false,
  recoveryRequired: false,
  request: {
    id: "request-help",
    toolCallId: "help",
    reason: REASON,
    source: "model",
    status: tookOver ? "waiting" : "cancelled",
    createdAt: at,
    updatedAt: at,
  },
});

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const sse = (events: unknown[]) =>
  new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

async function jobServer(incoming: Request): Promise<Response | undefined> {
  const url = new URL(incoming.url);
  const path = url.pathname;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) {
    const body = (await incoming.json().catch(() => ({}))) as {
      threadId?: string;
    };
    // The turn the server carries on from the hand back, joined while it goes: here whole.
    if (carrying && body.threadId === JOB_THREAD) {
      carrying = false;
      ended = true;
      return sse([
        { type: "RUN_STARTED", threadId: JOB_THREAD, runId: "carried" },
        { type: "MESSAGES_SNAPSHOT", messages: carriedMessages() },
        { type: "RUN_FINISHED", threadId: JOB_THREAD, runId: "carried" },
      ]);
    }
    return sse([]);
  }
  const thread = path.match(/\/threads\/([^/]+)\/messages$/);
  if (thread)
    return json({
      messages:
        thread[1] === MAIN_THREAD
          ? mainMessages()
          : tookOver
            ? heldMessages()
            : ended
              ? carriedMessages()
              : heldMessages(),
    });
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
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [LEAD], nextCursor: null });
  if (path === `${ORGANIZATION}/bots/${LEAD.id}`) return json({ bot: LEAD });
  if (path === `${ORGANIZATION}/bots/${LEAD.id}/components`)
    return json({
      components: [{ name: "showTable", description: "A sortable table." }],
      nextCursor: null,
    });
  if (/\/bots\/[^/]+\/components\/[^/]+\/check$/.test(path))
    return json({ allowed: true, reason: null });
  if (path === `${ORGANIZATION}/components/announce`)
    return json({ added: [] });
  if (path === `${ORGANIZATION}/computers/${LEAD.id}/control`)
    return json(control());
  if (path === `${ORGANIZATION}/computers/${LEAD.id}`)
    return json({ botId: LEAD.id, state: "ready" });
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
  if (path === `${ORGANIZATION}/tasks`)
    return json({ tasks: [task()], nextCursor: null });
  if (path === `${ORGANIZATION}/tasks/${TASK}`) return json({ task: task() });
  if (
    path === `${ORGANIZATION}/conversations` &&
    url.searchParams.has("subthreadsOf")
  )
    return json({ conversations: [], nextCursor: null });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}`)
    return json({ conversation: mainChat() });
  if (path === `${ORGANIZATION}/conversations/${JOB}`)
    return json({ conversation: jobThread() });
  if (path === `${ORGANIZATION}/conversations/${JOB}/run-status`)
    return json({ runId: carrying ? "carried" : null });
  if (
    path === `${ORGANIZATION}/conversations/${JOB}/hand-back` &&
    incoming.method === "POST"
  ) {
    handBacks += 1;
    // The server answers the Bot's call with the hand back, and carries its turn on.
    tookOver = false;
    carrying = true;
    run += 1;
    return json({ conversationId: JOB, driver: "bot", tookOver, run });
  }
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "job-held-step.fixture.tsx",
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

const LAPTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

async function open(
  engine: string,
  window: { width: number; height: number },
  theme: "light" | "dark",
  conversation: string,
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
  await page.goto(`${server.origin}/channel/${conversation}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  return page;
}

/** What the job's subthread shows once its job has ended. */
async function endedShows(page: Page) {
  return {
    tables: await page.getByRole("table").count(),
    paused: await page.getByText("A browser task is paused").count(),
    resume: await page.getByRole("button", { name: "Resume task" }).count(),
    // The driver bar's line for a Bot at work on its computer (Hand back's own announcement aside).
    computerDriving: await page
      .locator('[data-slot="driver-bar"]')
      .getByText("is driving this subthread")
      .count(),
    result: await page.getByText(RESULT).count(),
  };
}

const ENDED = {
  tables: 1,
  paused: 0,
  resume: 0,
  computerDriving: 0,
  result: 1,
};

/** The Hand back in the message box's + menu, confirmed. */
async function handBack(page: Page, phone: boolean) {
  await page.getByRole("button", { name: "Message options" }).click();
  await styleConversation(page);
  await page
    .locator('[data-slot="message-box-menu"]')
    .getByRole(phone ? "button" : "menuitem", {
      name: new RegExp(`Hand back to ${LEAD.name}$`),
    })
    .click();
  await page
    .getByRole("dialog", { name: `Hand back ${TITLE} to ${LEAD.name}?` })
    .getByRole("button", { name: "Hand back", exact: true })
    .click();
}

describe.skipIf(!asked)(
  "A job's step that drew a table and asked for the browser, handed back",
  () => {
    for (const engine of engines)
      for (const [size, window] of [
        ["laptop", LAPTOP],
        ["phone", PHONE],
      ] as const)
        test(`draws the table once, live and after a reload, and leaves nothing paused once the job ends, on a ${size} in ${engine}`, async () => {
          const phone = size === "phone";
          for (const theme of ["light", "dark"] as const) {
            const name = (step: string) =>
              `job-held-step-${step}-${size}-${theme}-${engine}`;
            fresh(true);
            // Held: the person drives; the table asked for beside the call is not drawn.
            let page = await open(engine, window, theme, JOB);
            await page
              .getByRole("button", { name: "Message options" })
              .waitFor({ timeout: 20_000 });
            await styleConversation(page);
            await shoot(page, shots, name("1-held"));
            expect(await page.getByRole("table").count()).toBe(0);

            // Live: handed back, the turn carried on from the call comes in, and the job ends.
            await handBack(page, phone);
            await expectSettled(() => handBacks).toBe(1);
            // The server withdrew the request at the computer, and says its computer changed.
            await page.evaluate(
              (botId) => window.tellHint?.({ changed: ["computers"], botId }),
              LEAD.id,
            );
            await page.getByText(RESULT).first().waitFor({ timeout: 20_000 });
            await page.getByRole("table").first().waitFor({ timeout: 20_000 });
            await expectSettled(() => endedShows(page)).toEqual(ENDED);
            await styleConversation(page);
            await shoot(page, shots, name("2-handed-back"));
            await page.close();

            // After a reload: read from the server, the same.
            page = await open(engine, window, theme, JOB);
            await page.getByText(RESULT).first().waitFor({ timeout: 20_000 });
            await expectSettled(() => endedShows(page)).toEqual(ENDED);
            await styleConversation(page);
            await shoot(page, shots, name("3-reloaded"));
            await page.close();

            // The main chat: the take over's word has given way to the job's result.
            page = await open(engine, window, theme, CONVERSATION);
            await page.getByText(RESULT).first().waitFor({ timeout: 20_000 });
            await expectSettled(async () => ({
              held: await page
                .locator(
                  `[data-slot=task-report][data-task-id="${TASK}"][data-shape="held"]`,
                )
                .count(),
              result: await page
                .locator(`[data-slot=task-report][data-task-id="${TASK}"]`)
                .count(),
            })).toEqual({ held: 0, result: 1 });
            await styleConversation(page);
            await shoot(page, shots, name("4-main-chat"));
            await page.close();
          }
        });
  },
);
