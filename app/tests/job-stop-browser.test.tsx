import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT_ID,
  box,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * STOP ENDS THE JOB, FROM WHEREVER THE PERSON SEES IT, IN A REAL BROWSER.
 *
 * A Bot's main chat, and a job it handed to a subthread the Bot drives. Found on staging (1 Jan
 * 2027): Stop beside a question the job waited on did nothing (it stopped the conversation's own turn,
 * and there was none while the job waited); the job had no Stop in its own subthread, only Take over;
 * and after Take over its work still read as working. Here:
 *
 * - Stop beside what the job waits on (a question, and an approval), in the main chat's dock and in
 *   the subthread's own: the job's server stop, once, and what it waited on leaves the dock.
 * - Stop in the subthread's driver bar, named for the job: the same stop, once.
 * - Take over: the job reads stopped by the person at once, never working.
 *
 * Main-chat Stop ends the main turn only (as Claude Code's Esc does): each job is stopped on its own.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/job-stop-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves the screens, light and dark, at a laptop's width and a phone's.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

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

const SUBTHREAD = "sub-doors";
const TASK = "task-doors";
const TITLE = "Check tonight's doors time";
const at = new Date(Date.UTC(2026, 11, 31, 10, 0)).toISOString();

/** The server's state: what the job waits on, whether it was stopped, who drives its subthread. */
let waitsOn: "question" | "approval" | null = "question";
let stopped = false;
let driver = "bot";
let run = 3;
let stops = 0;

const mainChat = () => ({
  id: CONVERSATION,
  name: LEAD.name,
  botIds: [LEAD.id],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: at,
  main: true,
  originConversationId: null,
  driver: "person",
  tookOver: false,
  run: 0,
  work: [],
});

const subthread = () => ({
  ...mainChat(),
  id: SUBTHREAD,
  name: TITLE,
  threadId: "doors-thread",
  main: false,
  originConversationId: CONVERSATION,
  driver,
  tookOver: driver === "person",
  run,
});

/** The job, as the task list and its own read say it: stopped by the person is failed + stoppedAt. */
const task = () => ({
  id: TASK,
  botId: LEAD.id,
  conversationId: SUBTHREAD,
  threadId: "doors-thread",
  title: TITLE,
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: CONVERSATION,
  agent: null,
  status: stopped ? "failed" : waitsOn ? "needs_input" : "working",
  failure: stopped ? "The person stopped this turn." : null,
  failedAt: null,
  stoppedAt: stopped ? at : null,
  workingSince: null,
  tryingAgainAt: null,
  lastActivityAt: at,
  next: null,
  resolvedAt: null,
  createdAt: at,
  updatedAt: at,
});

const request = () => {
  const base = {
    id: "rq-doors",
    version: 1,
    state: "open",
    botId: LEAD.id,
    askingBotId: LEAD.id,
    conversationId: SUBTHREAD,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    job: {
      taskId: TASK,
      runId: null,
      title: TITLE,
      state: "waiting",
      canStop: true,
    },
    later: null,
    receipt: null,
  };
  return waitsOn === "approval"
    ? {
        ...base,
        kind: "approval",
        subject: "Post the doors time to #venue",
        message: "Posting to a channel asks you first.",
        allowedDecisions: ["allow_once", "allow_conversation", "deny"],
        source: { kind: "approval", id: "rq-doors" },
      }
    : {
        ...base,
        kind: "question",
        subject: "Which night should I check?",
        options: ["Friday", "Saturday"],
        source: { kind: "question", id: "rq-doors" },
      };
};

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

async function jobServer(incoming: Request): Promise<Response | undefined> {
  const url = new URL(incoming.url);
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
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [LEAD], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/requests`) {
    // A stopped job's request is withdrawn as stopped: no longer open.
    const requests = waitsOn && !stopped ? [request()] : [];
    return json({
      requests,
      counts: { open: requests.length, later: 0 },
      nextCursor: null,
    });
  }
  if (path === `${ORGANIZATION}/people/me/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  if (path === `${ORGANIZATION}/tasks`)
    return json({ tasks: [task()], nextCursor: null });
  if (path === `${ORGANIZATION}/tasks/${TASK}`) return json({ task: task() });
  if (
    path === `${ORGANIZATION}/tasks/${TASK}/stop` &&
    incoming.method === "POST"
  ) {
    stops += 1;
    stopped = true;
    return json({ task: task() });
  }
  if (
    path === `${ORGANIZATION}/conversations` &&
    url.searchParams.has("subthreadsOf")
  )
    return json({ conversations: [], nextCursor: null });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}`)
    return json({ conversation: mainChat() });
  if (path === `${ORGANIZATION}/conversations/${SUBTHREAD}`)
    return json({ conversation: subthread() });
  if (
    path === `${ORGANIZATION}/conversations/${SUBTHREAD}/take-over` &&
    incoming.method === "POST"
  ) {
    // As the server does: the Bot's turn there stops, and its job reads stopped by the person.
    driver = "person";
    run += 1;
    stopped = true;
    return json({
      conversationId: SUBTHREAD,
      driver: "person",
      tookOver: true,
      run,
    });
  }
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "dock-take-over.fixture.tsx",
    also: jobServer,
  });
  await launchBrowserEngines(
    await import("playwright-core"),
    "chromium",
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

const LAPTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

function fresh(on: "question" | "approval" | null) {
  waitsOn = on;
  stopped = false;
  driver = "bot";
  run = 3;
  stops = 0;
}

async function open(
  conversation: string,
  window: { width: number; height: number },
  theme: "light" | "dark",
): Promise<Page> {
  const browser = browsers[0]?.[1];
  if (!browser) throw new Error("no chromium");
  const phone = window.width < 600;
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(phone ? { hasTouch: true, isMobile: true } : {}),
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${conversation}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  return page;
}

describe.skipIf(!asked)("Stop ends the job", () => {
  for (const [size, window] of [
    ["laptop", LAPTOP],
    ["phone", PHONE],
  ] as const)
    test(`Stop beside what the job waits on ends it, in the main chat and in its subthread, on a ${size}`, async () => {
      for (const theme of ["light", "dark"] as const)
        for (const kind of ["question", "approval"] as const)
          for (const where of [CONVERSATION, SUBTHREAD]) {
            fresh(kind);
            const page = await open(where, window, theme);
            const dock = page.getByRole("region", { name: "Pending requests" });
            await dock
              .getByRole("heading", { name: request().subject })
              .waitFor({ timeout: 20_000 });
            const stop = dock.getByRole("button", {
              name: "Stop",
              exact: true,
            });
            await stop.waitFor({ timeout: 20_000 });
            await styleConversation(page);
            const place = where === CONVERSATION ? "main" : "subthread";
            await shoot(
              page,
              shots,
              `job-stop-${kind}-${place}-${size}-${theme}`,
            );

            await stop.click();
            // The job's own stop, once, and what it waited on leaves the dock.
            await expectSettled(() => stops).toBe(1);
            await expectSettled(() =>
              page.getByRole("heading", { name: request().subject }).count(),
            ).toBe(0);
            await page.close();
          }
    });

  test("the subthread a Bot drives has the job's own Stop beside Take over, and Take over leaves nothing working", async () => {
    for (const theme of ["light", "dark"] as const)
      for (const [size, window] of [
        ["laptop", LAPTOP],
        ["phone", PHONE],
      ] as const) {
        fresh(null);
        let page = await open(SUBTHREAD, window, theme);
        const bar = page.locator('[data-slot="driver-bar"]');
        const stop = bar.getByRole("button", { name: `Stop ${TITLE}` });
        await stop.waitFor({ timeout: 20_000 });
        await bar.getByRole("button", { name: "Take over" }).waitFor();
        await styleConversation(page);
        await shoot(page, shots, `job-stop-driver-bar-${size}-${theme}`);
        await stop.click();
        await expectSettled(() => stops).toBe(1);
        await expectSettled(() => stop.count()).toBe(0);
        await page.close();

        // Take over: the Bot's run ends, and the job reads stopped, never working.
        fresh(null);
        page = await open(SUBTHREAD, window, theme);
        await page
          .locator('[data-slot="driver-bar"]')
          .getByRole("button", { name: `Stop ${TITLE}` })
          .waitFor({ timeout: 20_000 });
        await page
          .locator('[data-slot="driver-bar"]')
          .getByRole("button", { name: "Take over" })
          .click();
        await box(page).waitFor({ timeout: 20_000 });
        await expectSettled(() =>
          page.locator('[data-slot="driver-bar"]').count(),
        ).toBe(0);
        await expectSettled(() =>
          page.getByRole("button", { name: `Stop ${TITLE}` }).count(),
        ).toBe(0);
        expect(stops).toBe(0);
        await styleConversation(page);
        await shoot(page, shots, `job-stop-taken-over-${size}-${theme}`);
        await page.close();
      }
  });
});
