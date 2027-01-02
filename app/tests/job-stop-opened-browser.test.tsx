import { afterAll, beforeAll, describe, expect } from "bun:test";
import { DELEGATE_TOOL } from "@openbot/shared/orchestration";
import type { Browser, WebSocketRoute } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT,
  BOT_ID,
  CONVERSATION,
  type ConversationServer,
  startConversationServer,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(90_000);

/**
 * A JOB STOPPED FROM ITS ROW, ITS THREAD OPENED AT ONCE: THE THREAD SAYS IT STOPPED, WITH NO RELOAD.
 *
 * SEEN ON 1.5 (staging), on a test account with 260 jobs: a job at work was stopped from its row in
 * the conversation that handed it out, and its thread, opened a few seconds later, showed no line it
 * ended on, no strip, and "{Bot} is driving" with Take over. A reload put all three right.
 *
 * The order here is the one recorded on staging for the same steps: the job is handed out and its
 * row drawn before the task list has it; the server's word that a task moved starts the list's read
 * again, a page at a time; Stop is pressed while that read is still out, and its answer (the job
 * stopped, with no line yet) aborts it and asks for the list again, behind the thread's own reads;
 * the line the job ended on is kept a moment after, and the server says so. The list is longer than a
 * page (260 jobs, 100 to a page), each page as slow as staging answered one. The thread is read every
 * half second for ten seconds after it opens: the line, the strip's state and the message box.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/job-stop-opened-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";

const ORGANIZATION = "/api/v2/organizations/default";
const TASK = "task-slow-note";
const JOB_THREAD = "c-slow-note";
const TITLE = "Write a long note";
const AT = "2027-01-02T09:19:40.000Z";
const STOP_LINE = "Stopped, as you asked. It hadn't finished a step yet.";
/** Recorded on staging: each page of the list took about 0.3 s, and Stop's answer about 0.6 s. */
const PAGE_MS = 300;
const STOP_MS = 600;
/** Recorded on staging: the line the job ended on was kept about 0.2 s after Stop's answer. */
const LINE_KEPT_MS = 200;
/** When the job was asked for: the history the server reads back carries each message's time. */
const ASKED_AT = "2027-01-02T09:19:30.000Z";

const HANDED_OUT = [
  {
    id: "u-ask",
    role: "user",
    content: "Write two long notes.",
    createdAt: ASKED_AT,
  },
  {
    id: "a-ask",
    role: "assistant",
    content: "",
    createdAt: ASKED_AT,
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
    createdAt: ASKED_AT,
    toolCallId: "call-note",
    content: JSON.stringify({
      taskId: TASK,
      channelId: JOB_THREAD,
      title: TITLE,
    }),
  },
  {
    id: "a-started",
    role: "assistant",
    content: "Started the job.",
    createdAt: ASKED_AT,
  },
];
const BRIEF = [
  { id: "brief", role: "user", content: TITLE, createdAt: ASKED_AT },
];

/** What the server holds: whether the list has the job yet, and how it stands. */
const world = {
  listed: false,
  stopped: false,
  lineKept: false,
};

function apiTask() {
  return {
    id: TASK,
    botId: BOT_ID,
    conversationId: JOB_THREAD,
    threadId: "t-slow-note",
    title: TITLE,
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: CONVERSATION,
    agent: { id: BOT_ID, name: BOT.name },
    status: world.stopped ? "failed" : "working",
    jobState: world.stopped ? "stopped" : "at_work",
    stopReason: null,
    failure: world.stopped ? "you stopped it" : null,
    failedAt: world.stopped ? AT : null,
    stoppedAt: world.stopped ? AT : null,
    ending: world.lineKept ? { text: STOP_LINE, at: AT } : null,
    endings: world.lineKept ? [{ text: STOP_LINE, at: AT }] : [],
    workingSince: world.stopped ? null : AT,
    tryingAgainAt: null,
    lastActivityAt: AT,
    next: null,
    resolvedAt: null,
    createdAt: AT,
    updatedAt: AT,
  };
}

/** The person's other jobs, older, done: 259 of them, so the list runs to three pages. */
const OLDER = Array.from({ length: 259 }, (_, index) => ({
  ...apiTask(),
  id: `task-older-${index}`,
  conversationId: `c-older-${index}`,
  title: `Older job ${index}`,
  status: "ready_for_review",
  jobState: "succeeded",
  workingSince: null,
  createdAt: "2026-12-30T10:00:00.000Z",
  updatedAt: "2026-12-30T10:00:00.000Z",
}));

const json = (body: unknown) =>
  Response.json(body, { headers: { "cache-control": "private, no-store" } });
const after = (ms: number) =>
  new Promise((resolve) => {
    // clock: the server's own latency, as recorded on staging.
    setTimeout(resolve, ms);
  });

let socket: WebSocketRoute | undefined;
const sayTaskMoved = () =>
  socket?.send(
    JSON.stringify({
      changed: ["needsYou", "requests"],
      organizationId: "default",
    }),
  );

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
      dataChanged: ["needsYou", "requests"],
    });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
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
  if (path === `${ORGANIZATION}/tasks`) {
    const all = [...(world.listed ? [apiTask()] : []), ...OLDER];
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const from = Number(url.searchParams.get("cursor") ?? 0);
    await after(PAGE_MS);
    return json({
      tasks: all.slice(from, from + limit),
      nextCursor: from + limit < all.length ? String(from + limit) : null,
    });
  }
  if (path === `${ORGANIZATION}/tasks/${TASK}/stop`) {
    await after(STOP_MS);
    world.stopped = true;
    world.listed = true;
    const answer = json({ task: apiTask() });
    // The line the job ended on is kept a moment after the answer, and the server says so.
    void after(LINE_KEPT_MS).then(() => {
      world.lineKept = true;
      sayTaskMoved();
    });
    return answer;
  }
  if (path === `${ORGANIZATION}/tasks/${TASK}`)
    return json({ task: apiTask() });
  if (/\/threads\/t-slow-note\/messages$/.test(path))
    return json({ messages: BRIEF });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: HANDED_OUT });
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "job-stop-opened.fixture.tsx",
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

describe.skipIf(!asked)(
  "a job stopped from its row, its thread opened at once",
  () => {
    for (const engine of (process.env.OPENBOT_APP_ENGINES ?? "chromium")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean))
      test(`the thread says it stopped, with its line, and its Bot no longer drives, within a second, in ${engine}`, async () => {
        world.listed = false;
        world.stopped = false;
        world.lineKept = false;
        socket = undefined;
        const browser = browsers.find(([name]) => name === engine)?.[1];
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width: 1440, height: 900 },
          reducedMotion: "reduce",
        });
        atTestEnd(() => page.close());
        page.on("pageerror", (error) => console.error(error));
        await page.routeWebSocket(/conversation-events/, (opened) => {
          socket = opened;
        });
        await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
        await page.evaluate(() =>
          document.documentElement.setAttribute("data-redesign", ""),
        );
        const row = page
          .locator(`[data-slot=hand-row][data-title="${TITLE}"]`)
          .first();
        await row.waitFor();
        // The list was read to its end before the job was handed out: it doesn't hold it.
        const listReads = () =>
          page.evaluate(
            () =>
              performance
                .getEntriesByType("resource")
                .filter((entry) => /\/tasks(\?|$)/.test(entry.name)).length,
          );
        await expectSettled(async () => ({
          listRead: (await listReads()) >= 3,
          socket: Boolean(socket),
          live: await row.getAttribute("data-live"),
        })).toEqual({ listRead: true, socket: true, live: "" });
        // The server says a task moved (the job handed out): the list's read starts again, a page at a time.
        world.listed = true;
        const before = await listReads();
        sayTaskMoved();
        await expectSettled(async () => (await listReads()) > before).toBe(
          true,
        );
        // Stop, pressed while that read is still out.
        await row.getByRole("button", { name: `Stop ${TITLE}` }).click();
        await expectSettled(() => row.getAttribute("data-job-ended")).toBe(
          "stopped",
        );
        // Its thread, opened at once from the row.
        await row.locator("[data-slot=hand-row-link]").first().click();
        await page.waitForURL(`**/channel/${JOB_THREAD}**`);
        const steps = await page.evaluate(
          () =>
            new Promise<
              {
                at: number;
                line: number;
                end: string | null;
                driverBar: number;
              }[]
            >((resolve) => {
              const seen: {
                at: number;
                line: number;
                end: string | null;
                driverBar: number;
              }[] = [];
              const look = () => {
                seen.push({
                  at: (seen.length + 1) * 0.5,
                  line: document.querySelectorAll('[data-slot="job-ending"]')
                    .length,
                  end:
                    document
                      .querySelector(
                        '[role="status"][data-slot="job-ended-state"]',
                      )
                      ?.closest('[data-slot="job-ended"]')
                      ?.getAttribute("data-job-ended") ?? null,
                  driverBar: document.querySelectorAll(
                    '[data-slot="driver-bar"]',
                  ).length,
                });
                // clock: the thread is read every half second for ten seconds, as the case reports it.
                if (seen.length < 20) setTimeout(look, 500);
                else resolve(seen);
              };
              // clock: the first look, half a second after the thread opened.
              setTimeout(look, 500);
            }),
        );
        const right = { line: 1, end: "stopped", driverBar: 0 };
        expect(steps).toEqual(
          steps.map((step) => (step.at < 1 ? step : { at: step.at, ...right })),
        );
      });
  },
);
