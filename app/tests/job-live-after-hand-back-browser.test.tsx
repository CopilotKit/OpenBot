import { afterAll, beforeAll, describe, expect } from "bun:test";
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
 * AFTER HAND BACK, THE JOB'S THREAD SHOWS THE BOT'S NEXT STEP LIVE, IN A REAL BROWSER.
 *
 * A job runs a command in its own thread, which its Bot drives. The person takes it over mid-step:
 * the step reads held. They hand it back: the server carries the job on, on the job's own queue, so
 * nothing on the page asked for the run and the conversation's work doesn't list it. The thread
 * shows the Bot's next step as it runs, then done, without a reload and without the page starting a
 * run of its own.
 *
 * FOUND ON STAGING (1.5, build 358): after Hand back, the Bot's next step appeared in the job's
 * thread only once it was done. A subthread open as a turn of its job started never joined it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/job-live-after-hand-back-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the thread with the
 * step running and done, light and dark, at a laptop's width and a phone's.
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

/** The chat that handed the job out, and the job. Its thread is the scene's conversation. */
const MAIN_CHAT = "main-general";
const TASK = "task-home-folder";
const TITLE = "List the home folder";
const at = new Date(Date.UTC(2027, 0, 1, 23, 0)).toISOString();
const CUT_OFF =
  "Outcome unknown: this call was started, and the run was cut off before its result was recorded. Nobody knows whether it happened. If it only reads, make it again. If it changes something, do not make it again yet: read the app first to check whether the change is already there, and only make it if it is not.";

/** The step the take over cuts, and the one the Bot takes once it is handed back. */
const FIRST = { id: "ls", command: "ls ~" };
const NEXT = { id: "pwd", command: "pwd" };
const ANSWER = "Your home folder is /home/sam, and it has 12 items.";

const BRIEF = { id: "brief", role: "user", content: TITLE };
const called = (step: typeof FIRST, message: string) => ({
  id: message,
  role: "assistant",
  content: null,
  toolCalls: [
    {
      id: step.id,
      name: "computer_run_command",
      args: JSON.stringify({ command: step.command }),
    },
  ],
});
/** A step's events as the runtime streams them: called, and under way. */
const stepEvents = (step: typeof FIRST, message: string) => [
  {
    type: "TOOL_CALL_START",
    toolCallId: step.id,
    toolCallName: "computer_run_command",
    parentMessageId: message,
  },
  {
    type: "TOOL_CALL_ARGS",
    toolCallId: step.id,
    delta: JSON.stringify({ command: step.command }),
  },
  { type: "TOOL_CALL_END", toolCallId: step.id },
];
const RAN = JSON.stringify({ ok: true, exitCode: 0, stdout: "/home/sam" });
/** What a command answers when the run it was under way in is stopped (the computer's gateway). */
const STOPPED = JSON.stringify({ ok: false, stopped: true });

/** The cut run's stream ends, and its turn is finished with the calls the take over cut. */
function windDown() {
  going?.finish();
  going = null;
  heldSteps = [FIRST.id];
}

/**
 * The server's state: who drives the job's thread, its run counter, the job's state, and what the
 * thread holds. A take over cuts the run under way (the job is held, its step with it); Hand back
 * carries the job on, in a run the server starts itself.
 */
let driver = "bot";
let tookOver = false;
let run = 3;
let jobState = "at_work";
let status = "working";
let heldSteps: string[] = [];
let thread: unknown[] = [];
let takeOvers: unknown[] = [];
let handBacks: unknown[] = [];
let going: ReturnType<ConversationServer["serverRun"]> | null = null;

const jobThread = () => ({
  id: CONVERSATION,
  name: TITLE,
  botIds: [LEAD.id],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: at,
  main: false,
  originConversationId: MAIN_CHAT,
  driver,
  tookOver,
  run,
  // The job's turns run on its own queue: the conversation's work never lists them.
  work: [],
});

const task = () => ({
  id: TASK,
  botId: LEAD.id,
  conversationId: CONVERSATION,
  threadId: "launch-thread",
  title: TITLE,
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: MAIN_CHAT,
  agent: null,
  status,
  jobState,
  heldSteps,
  ending: null,
  stopReason: null,
  failure: null,
  failedAt: null,
  stoppedAt: null,
  workingSince: null,
  tryingAgainAt: null,
  lastActivityAt: at,
  next: null,
  resolvedAt: null,
  createdAt: at,
  updatedAt: at,
});

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

const conflict = () =>
  json(
    {
      title: "Conflict.",
      status: 409,
      detail: "Somebody else changed who drives this subthread.",
      code: "DRIVER_CHANGED",
    },
    409,
  );

let server: ConversationServer;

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
  if (path === `${ORGANIZATION}/bots/${LEAD.id}`) return json({ bot: LEAD });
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
    return json({ conversation: jobThread() });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: thread });
  if (/\/agent\/[^/]+\/stop\//.test(path)) return json({ stopped: true });
  if (
    path === `${ORGANIZATION}/conversations/${CONVERSATION}/take-over` &&
    incoming.method === "POST"
  ) {
    const body = (await incoming.json()) as { expectedRun?: number };
    takeOvers.push(body);
    if (body.expectedRun !== run || driver !== "bot") return conflict();
    /*
     * The take over cuts the run under way: the job is held at once, and its command answers that it
     * was stopped. The run's stream winds down a moment later (`windDown`), and only then is the turn
     * finished with the calls it cut (`heldSteps`), as the server's runner does.
     */
    driver = "person";
    tookOver = true;
    run += 1;
    jobState = "held";
    thread = [
      BRIEF,
      called(FIRST, "a-ls"),
      { id: "r-ls", role: "tool", toolCallId: FIRST.id, content: STOPPED },
    ];
    going?.send([
      {
        type: "TOOL_CALL_RESULT",
        messageId: "r-ls",
        toolCallId: FIRST.id,
        content: STOPPED,
        role: "tool",
      },
    ]);
    return json({ conversationId: CONVERSATION, driver, tookOver, run });
  }
  if (
    path === `${ORGANIZATION}/conversations/${CONVERSATION}/hand-back` &&
    incoming.method === "POST"
  ) {
    const body = (await incoming.json()) as { expectedRun?: number };
    handBacks.push(body);
    if (body.expectedRun !== run || !tookOver) return conflict();
    // Handed back, the job carries on: its next step, in a run the server starts on its own.
    driver = "bot";
    tookOver = false;
    run += 1;
    jobState = "at_work";
    going = server.serverRun(stepEvents(NEXT, "a-pwd"));
    return json({ conversationId: CONVERSATION, driver, tookOver, run });
  }
  return undefined;
}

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
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

const LAPTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** The job at work on its first step, in a run under way on the server. */
function fresh() {
  server.reset();
  driver = "bot";
  tookOver = false;
  run = 3;
  jobState = "at_work";
  status = "working";
  heldSteps = [];
  thread = [BRIEF, called(FIRST, "a-ls")];
  takeOvers = [];
  handBacks = [];
  going = server.serverRun(stepEvents(FIRST, "a-ls"));
}

async function openJobThread(
  engine: string,
  window: { width: number; height: number },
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
  return page;
}

/**
 * Each command's state as its terminal says it (`data-state`: running, stopped, exited), with the
 * word a cut-off one reads (`data-cut-off`), and whether a turn of the thread reads as under way.
 * The folded rows are opened first, as a person opens them to look: they are drawn once opened. A
 * turn under way folds its steps under "Worked for"; a finished one, under its group of steps.
 */
async function steps(page: Page) {
  return page.evaluate(() => {
    // Opened by its summary, as a person clicks it: a row that keeps its own open state hears it.
    for (const fold of document.querySelectorAll(
      '[data-slot="message-scroller-content"] details:not([open]) > summary',
    ))
      if (fold instanceof HTMLElement) fold.click();
    const commands: Record<string, string> = {};
    for (const status of document.querySelectorAll(
      '[data-slot="terminal-status"]',
    )) {
      const block = status.closest("section");
      const command = block
        ?.querySelector("span.whitespace-pre-wrap")
        ?.textContent?.trim();
      if (!command) continue;
      const cut = status.getAttribute("data-cut-off");
      commands[command] =
        `${status.getAttribute("data-state")}${cut ? `:${cut}` : ""}`;
    }
    /*
     * The word each cut-off step reads, by its command, wherever it is drawn: on its terminal, or on
     * its line where its answer is the stand-in for one nobody gave (no terminal to draw).
     */
    const cutOff: Record<string, string> = {};
    for (const word of document.querySelectorAll("[data-cut-off]")) {
      const command =
        word.getAttribute("data-slot") === "terminal-status"
          ? word
              .closest("section")
              ?.querySelector("span.whitespace-pre-wrap")
              ?.textContent?.trim()
          : word.previousElementSibling?.textContent?.trim();
      if (command) cutOff[command] = word.getAttribute("data-cut-off") ?? "";
    }
    return {
      commands,
      cutOff,
      running: document.querySelectorAll(
        '[data-slot="worked-for"][data-running]',
      ).length,
    };
  });
}

const options = (page: Page) =>
  page.getByRole("button", { name: "Message options" });

/** The + menu's Hand back: a menu item on a laptop, a row of the sheet on a phone. */
const handBackRow = (page: Page, phone: boolean) =>
  page
    .locator('[data-slot="message-box-menu"]')
    .getByRole(phone ? "button" : "menuitem", {
      name: new RegExp(`Hand back to ${LEAD.name}$`),
    });

describe.skipIf(!asked)("a job's thread after Hand back", () => {
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      for (const theme of ["light", "dark"] as const)
        test(`shows the Bot's next step live, running then done, without a reload, on a ${size}, ${theme}, in ${engine}`, async () => {
          const phone = size === "phone";
          fresh();
          const page = await openJobThread(engine, window, theme);
          const bar = page.locator('[data-slot="driver-bar"]');
          const takeOver = bar.getByRole("button", { name: "Take over" });
          await takeOver.waitFor({ timeout: 20_000 });
          /*
           * The step the take over cuts reads by its cut-off word (held), the next by its terminal's
           * state, and whether a turn reads as under way.
           */
          const both = () =>
            steps(page).then((now) => ({
              cut: now.cutOff[FIRST.command] ?? now.commands[FIRST.command],
              next: now.commands[NEXT.command],
              running: now.running,
            }));
          // The first step under way, streamed from the run the thread joined as it opened.
          await expectSettled(both).toEqual({
            cut: "running",
            next: undefined,
            running: 1,
          });

          /*
           * Taken over mid-step: the step is held LIVE, while the cut run's stream still winds down
           * and before the server has finished its turn with the calls it cut.
           */
          await takeOver.click();
          await expectSettled(() => takeOvers.length).toBe(1);
          await expectSettled(() =>
            both().then((now) => now.cut),
          ).toBe("held");
          await styleConversation(page);
          await shoot(page, shots, `job-held-live-${size}-${theme}-${engine}`);
          // The run has wound down: still held, and nothing runs.
          windDown();
          await expectSettled(both).toEqual({
            cut: "held",
            next: undefined,
            running: 0,
          });

          // Handed back, where the design offers it: the message box's +.
          await options(page).click();
          await handBackRow(page, phone).waitFor({ timeout: 20_000 });
          await styleConversation(page);
          await handBackRow(page, phone).click();
          const dialog = page.getByRole("dialog", { name: /^Hand back / });
          await dialog.waitFor({ timeout: 20_000 });
          await dialog
            .getByRole("button", { name: "Hand back", exact: true })
            .click();
          await expectSettled(() => handBacks.length).toBe(1);
          await expectSettled(() =>
            page.getByRole("dialog", { name: /^Hand back / }).count(),
          ).toBe(0);

          /*
           * LIVE: the Bot's next step appears as it runs, from the server's own run, with no reload,
           * and the step the take over cut still reads held, never interrupted.
           */
          await expectSettled(both).toEqual({
            cut: "held",
            next: "running",
            running: 1,
          });
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `job-live-step-running-${size}-${theme}-${engine}`,
          );

          // The step is done and the Bot answers: the thread says so, still without a reload.
          thread = [
            BRIEF,
            called(FIRST, "a-ls"),
            {
              id: "r-ls",
              role: "tool",
              toolCallId: FIRST.id,
              content: CUT_OFF,
            },
            called(NEXT, "a-pwd"),
            { id: "r-pwd", role: "tool", toolCallId: NEXT.id, content: RAN },
            { id: "done", role: "assistant", content: ANSWER },
          ];
          going?.finish([
            {
              type: "TOOL_CALL_RESULT",
              messageId: "r-pwd",
              toolCallId: NEXT.id,
              content: RAN,
              role: "tool",
            },
            {
              type: "TEXT_MESSAGE_START",
              messageId: "done",
              role: "assistant",
            },
            { type: "TEXT_MESSAGE_CONTENT", messageId: "done", delta: ANSWER },
            { type: "TEXT_MESSAGE_END", messageId: "done" },
          ]);
          going = null;
          status = "ready_for_review";
          jobState = "succeeded";
          await expectSettled(both).toEqual({
            cut: "held",
            next: "exited",
            running: 0,
          });
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `job-live-step-done-${size}-${theme}-${engine}`,
          );
          // After a reload, the same: the cut step held for good, the next one done.
          await page.reload();
          await page.evaluate(() =>
            document.documentElement.setAttribute("data-redesign", ""),
          );
          await expectSettled(both).toEqual({
            cut: "held",
            next: "exited",
            running: 0,
          });
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `job-held-after-reload-${size}-${theme}-${engine}`,
          );
          // The server carried the job on; the page never started a run of its own.
          expect(server.scene().posted).toEqual([]);
          await page.close();
        });
});
