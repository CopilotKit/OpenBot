import { afterAll, beforeAll, describe } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { PUT_TO } from "@/lib/copilot/markers";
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

setDefaultTimeout(30_000);

/**
 * A SUBTHREAD WHOSE JOB HAS ENDED SAYS HOW IT ENDED, IN A REAL BROWSER, FROM THE REAL THREAD READ.
 *
 * FOUND ON STAGING (1.5, build 347). "List the home folder": the person stopped it while its computer
 * step was held, and its subthread ended on "Run a command, stopped ls ~" with nothing after it. The
 * server's line ("Stopped, as you asked. It hadn't finished a step yet.") is a notice its thread
 * never holds, and nothing in the subthread said where the job stood. A second job, stopped while
 * its question was open, still read "Asked you {question}", as if it waited on the person.
 *
 * Every way a job ends reads the same way, from the job's state (`jobEnded`) and the line the task
 * serves (`Task.ending`): the line as the Bot's last words, then the status strip with how it ended,
 * live as the job ends and after a reload. An ask the Stop ended reads stopped. Each subthread is
 * built from the staging shape: the thread as the history store answers it, the job as the task list
 * answers it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/job-ended-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves each, light and dark, at a desktop's width and a phone's.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const ORGANIZATION = "/api/v2/organizations/default";
const LEAD = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};
const STOPPED_AT = "2027-01-01T23:14:41.681Z";
const SAID_AT = "2027-01-01T23:14:45.301Z";
const CUT_OFF =
  "Outcome unknown: this call was started, and the run was cut off before its result was recorded. Nobody knows whether it happened. If it only reads, make it again. If it changes something, do not make it again yet: read the app first to check whether the change is already there, and only make it if it is not.";

/** The job, as the task list answers it. */
const job = (over: Record<string, unknown>) => ({
  id: "task-home-folder",
  botId: BOT_ID,
  conversationId: CONVERSATION,
  threadId: "launch-thread",
  title: "List the home folder",
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: "main-general",
  status: "working",
  jobState: "at_work",
  stopReason: null,
  failure: null,
  failedAt: null,
  stoppedAt: null,
  workingSince: null,
  tryingAgainAt: null,
  lastActivityAt: STOPPED_AT,
  next: null,
  resolvedAt: null,
  createdAt: "2027-01-01T23:00:00.000Z",
  updatedAt: STOPPED_AT,
  ...over,
});

const STOP_LINE = "Stopped, as you asked. It hadn't finished a step yet.";
const STOPPED = {
  status: "failed",
  jobState: "stopped",
  failure: "you stopped it",
  failedAt: STOPPED_AT,
  stoppedAt: STOPPED_AT,
  ending: { text: STOP_LINE, at: SAID_AT },
};

/** Staging's "List the home folder": the brief, and the computer step the Stop cut off. */
const HOME_FOLDER = [
  { id: "brief", role: "user", content: "List the home folder" },
  {
    id: "a-ls",
    role: "assistant",
    content: null,
    toolCalls: [
      {
        id: "ls",
        name: "computer_run_command",
        args: JSON.stringify({ command: "ls ~" }),
      },
    ],
  },
  { id: "r-ls", role: "tool", toolCallId: "ls", content: CUT_OFF },
];

/**
 * Staging's Hand back, between the hand back and the carried turn's first event: the step that
 * waited on the person, cut off when its run stopped for them, with nothing after it yet.
 */
const HANDED_BACK = [
  { id: "brief", role: "user", content: "Where am I on the computer?" },
  {
    id: "a-pwd",
    role: "assistant",
    content: null,
    toolCalls: [
      {
        id: "pwd",
        name: "computer_run_command",
        args: JSON.stringify({ command: "pwd" }),
      },
    ],
  },
  { id: "r-pwd", role: "tool", toolCallId: "pwd", content: CUT_OFF },
];

const QUESTION = "Which pipeline stage should this job check?";
/** Staging's "E2E job beta": the brief, the question put to the person, and the Bot's "Checked." */
const ASKED = [
  { id: "brief", role: "user", content: "E2E job beta" },
  {
    id: "a-ask",
    role: "assistant",
    content: null,
    toolCalls: [
      {
        id: "ask",
        name: "ask_person",
        args: JSON.stringify({ question: QUESTION }),
      },
    ],
  },
  {
    id: "r-ask",
    role: "tool",
    toolCallId: "ask",
    content: JSON.stringify(
      `${PUT_TO}the person in the source conversation; the question is saved awaiting their reply.`,
    ),
  },
  { id: "checked", role: "assistant", content: "Checked." },
];

/** Every way a job ends, each from its own shape. */
const ENDINGS = [
  {
    what: "stopped at its computer step",
    job: STOPPED,
    thread: HOME_FOLDER,
    end: "stopped",
    line: STOP_LINE,
  },
  {
    what: "stopped while its question was open",
    job: {
      ...STOPPED,
      ending: {
        text: "Stopped, as you asked. It had finished 1 step by then, and stopping didn't undo it. Open the thread to see what it did.",
        at: SAID_AT,
      },
    },
    thread: ASKED,
    end: "stopped",
    line: "Stopped, as you asked. It had finished 1 step by then, and stopping didn't undo it. Open the thread to see what it did.",
  },
  {
    what: "couldn't finish",
    job: {
      status: "failed",
      jobState: "failed",
      failure:
        "the request for you in the Bot's browser ended before anyone answered it",
      failedAt: STOPPED_AT,
      ending: {
        text: "I couldn't finish this: the request for you in the Bot's browser ended before anyone answered it.",
        at: SAID_AT,
      },
    },
    thread: HOME_FOLDER,
    end: "failed",
    line: "I couldn't finish this: the request for you in the Bot's browser ended before anyone answered it.",
  },
  {
    what: "finished",
    job: { status: "ready_for_review", jobState: "succeeded", ending: null },
    thread: [
      HOME_FOLDER[0],
      {
        id: "done",
        role: "assistant",
        content: "Your home folder has 12 items.",
      },
    ],
    end: "done",
    line: null,
  },
] as const;

let jobsNow: unknown[] = [];
let threadNow: readonly unknown[] = [];

const json = (body: unknown) =>
  Response.json(body, { headers: { "cache-control": "private, no-store" } });

async function scene(request: Request): Promise<Response | undefined> {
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
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [LEAD], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/requests`)
    return json({
      requests: [],
      counts: { open: 0, later: 0 },
      nextCursor: null,
    });
  if (path === `${ORGANIZATION}/tasks`)
    return json({ tasks: jobsNow, nextCursor: null });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: threadNow });
  if (path === `${ORGANIZATION}/people/me/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  if (
    path === `${ORGANIZATION}/conversations` &&
    url.searchParams.has("subthreadsOf")
  )
    return json({ conversations: [], nextCursor: null });
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "main-chat-dock.fixture.tsx",
    also: scene,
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

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function open(
  engine: string,
  window: { width: number; height: number },
  theme: "light" | "dark",
  /** `driven` by its Bot, or `taken` over by the person (main-chat-dock.fixture.tsx). */
  place: "driven" | "taken" = "driven",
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
  await page.goto(
    `${server.origin}/channel/${CONVERSATION}?theme=${theme}&place=${place}`,
  );
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await page
    .locator('[data-slot="driver-bar"]')
    .or(box(page))
    .first()
    .waitFor({ timeout: 10_000 });
  return page;
}

const ended = (page: Page) => page.locator('[data-slot="job-ended"]');

/** What the subthread says of its job's end, as what carries it: the slots, their state, the line. */
async function howItEnded(page: Page) {
  const block = ended(page);
  return {
    blocks: await block.count(),
    end: await block.first().getAttribute("data-job-ended"),
    status: await block
      .locator('[role="status"][data-slot="job-ended-state"]')
      .count(),
    line: (await block.locator('[data-slot="job-ending"]').count())
      ? await block.locator('[data-slot="job-ending"] p').textContent()
      : null,
    driverBar: await page.locator('[data-slot="driver-bar"]').count(),
  };
}

describe.skipIf(!asked)("a subthread whose job has ended", () => {
  for (const engine of engines) {
    for (const ending of ENDINGS)
      for (const theme of ["light", "dark"] as const)
        for (const [size, window] of [
          ["desktop", DESKTOP],
          ["phone", PHONE],
        ] as const)
          test(`${ending.what}: says how it ended, with its last line, on a ${size}, ${theme}, in ${engine}`, async () => {
            jobsNow = [job(ending.job)];
            threadNow = ending.thread;
            const page = await open(engine, window, theme);
            await page
              .locator('[data-slot="message"]')
              .first()
              .waitFor({ timeout: 10_000 });
            // Shot first, so a build that says nothing of the end is seen as well as failed.
            await ended(page)
              .waitFor({ timeout: 4_000 })
              .catch(() => undefined);
            // A finished turn's steps are folded under what it worked through: opened, they show.
            const folded = page.locator('[data-slot="worked-for"]');
            if (ending.end === "stopped" && (await folded.count()))
              await folded.first().locator("summary").first().click();
            await styleConversation(page);
            await shoot(
              page,
              shots,
              `ended-${ending.what.replace(/\W+/g, "-")}-${size}-${theme}-${engine}`,
            );
            await expectSettled(() => howItEnded(page)).toEqual({
              blocks: 1,
              end: ending.end,
              status: 1,
              line: ending.line,
              driverBar: 0,
            });
            if (ending.end === "stopped") {
              // The step or the ask the Stop ended says stopped, never interrupted, with nothing to answer.
              await expectSettled(async () => ({
                stopped:
                  (await page.locator('[data-cut-off="stopped"]').count()) > 0,
                interrupted: await page
                  .locator('[data-cut-off="interrupted"]')
                  .count(),
              })).toEqual({ stopped: true, interrupted: 0 });
            }
            if (ending.thread === ASKED)
              await expectSettled(() =>
                page
                  .locator('[data-slot="conversation-transcript"]')
                  .getByRole("radio")
                  .count(),
              ).toBe(0);

            // After a reload, the same, from the same reads.
            await page.reload();
            await ended(page).waitFor({ timeout: 10_000 });
            await expectSettled(() => howItEnded(page)).toEqual({
              blocks: 1,
              end: ending.end,
              status: 1,
              line: ending.line,
              driverBar: 0,
            });
          });

    /*
     * FOUND ON STAGING (1.5, build 348), a real Hand back: the step that had waited on the person
     * read "Run a command, interrupted pwd" for about five seconds after Hand back, until the carried
     * turn answered it ("Ran a command"). The server runs that step first in the carried turn, so
     * nothing was interrupted: with the job at work again and its Bot driving, and nothing after the
     * step, it reads as under way. Its word is read from the job's state, live and after a reload.
     */
    for (const theme of ["light", "dark"] as const)
      for (const [size, window] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const)
        test(`handed back: the step that waited reads as under way until the carried turn answers it, never interrupted, on a ${size}, ${theme}, in ${engine}`, async () => {
          jobsNow = [job({ status: "working", jobState: "at_work" })];
          threadNow = HANDED_BACK;
          const page = await open(engine, window, theme);
          await page
            .locator('[data-slot="driver-bar"]')
            .waitFor({ timeout: 10_000 });
          // The step itself, in its turn's line opened: under way, as the line is, never cut off.
          const step = page.locator(
            '[data-slot="worked-for"] details[open] > :not(summary) [data-running]',
          );
          const reads = async () => {
            const line = page
              .locator('[data-slot="worked-for"] summary')
              .first();
            if (
              (await line.count()) &&
              !(await page
                .locator('[data-slot="worked-for"] details[open]')
                .count())
            )
              await line.click();
            return {
              ended: await ended(page).count(),
              cutOff: await page.locator("[data-cut-off]").count(),
              running: (await step.count()) > 0,
            };
          };
          // Shot first, so a build where the step reads otherwise is seen as well as failed.
          await page
            .locator('[data-slot="worked-for"] summary')
            .first()
            .waitFor({ timeout: 10_000 });
          await reads();
          await styleConversation(page);
          await shoot(page, shots, `handed-back-${size}-${theme}-${engine}`);
          await expectSettled(reads).toEqual({
            ended: 0,
            cutOff: 0,
            running: true,
          });
          await page.reload();
          await page
            .locator('[data-slot="driver-bar"]')
            .waitFor({ timeout: 10_000 });
          await expectSettled(reads).toEqual({
            ended: 0,
            cutOff: 0,
            running: true,
          });
        });

    /*
     * FOUND ON STAGING (1.5, build 358): taking a job over was drawn as its Stop. While the person
     * held it, its cut command read "Stopped"; handed back and finished, it read "interrupted", though
     * nobody stopped it and nothing was lost. Held is neither: no end, no Stop, nothing interrupted,
     * live and after a reload, whether it ran a command or waited on the person.
     */
    for (const [what, thread] of [
      ["while it ran a command", HOME_FOLDER],
      ["while it waited on the person", ASKED],
    ] as const)
      for (const [size, window] of [
        ["desktop", DESKTOP],
        ["phone", PHONE],
      ] as const)
        test(`taken over ${what}: held, never stopped or ended; handed back and done, never interrupted, on a ${size}, in ${engine}`, async () => {
          const held = thread === HOME_FOLDER ? ["ls"] : [];
          jobsNow = [
            job({ status: "working", jobState: "held", heldSteps: held }),
          ];
          threadNow = thread;
          const page = await open(engine, window, "light", "taken");
          await page
            .locator('[data-slot="message"]')
            .first()
            .waitFor({ timeout: 10_000 });
          const reads = async () => {
            // Its steps, folded under what its turn worked through, opened.
            const line = page
              .locator('[data-slot="worked-for"] summary')
              .first();
            if (
              (await line.count()) &&
              !(await page
                .locator('[data-slot="worked-for"] details[open]')
                .count())
            )
              await line.click();
            return {
              ended: await ended(page).count(),
              stopReceipt: await page
                .locator('[data-slot="stop-receipt"]')
                .count(),
              stopped: await page.locator('[data-cut-off="stopped"]').count(),
              interrupted: await page
                .locator('[data-cut-off="interrupted"]')
                .count(),
              held: (await page.locator('[data-cut-off="held"]').count()) > 0,
              // Nothing runs while the person holds it: no turn reads as under way.
              running: await page
                .locator('[data-slot="worked-for"][data-running]')
                .count(),
            };
          };
          const whileHeld = {
            ended: 0,
            stopReceipt: 0,
            stopped: 0,
            interrupted: 0,
            held: held.length > 0,
            running: 0,
          };
          // Shot first, its steps opened, so a build where they read otherwise is seen as well as failed.
          const opened = async () => {
            await page.evaluate(() => {
              for (const fold of document.querySelectorAll(
                '[data-slot="worked-for"] > details, [data-slot="worked-for"] details',
              ))
                if (fold instanceof HTMLDetailsElement) fold.open = true;
            });
            await page
              .locator('[data-slot="worked-for"] [data-cut-off]')
              .first()
              .waitFor({ timeout: 4_000 })
              .catch(() => undefined);
          };
          await reads();
          await opened();
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `held-${what.replace(/\W+/g, "-")}-${size}-${engine}`,
          );
          await expectSettled(reads).toEqual(whileHeld);
          await page.reload();
          await page
            .locator('[data-slot="message"]')
            .first()
            .waitFor({ timeout: 10_000 });
          await expectSettled(reads).toEqual(whileHeld);

          // Handed back, the job carried on and finished: it says done, and its cut step never
          // reads interrupted or stopped, live and after a reload.
          jobsNow = [
            job({
              status: "ready_for_review",
              jobState: "succeeded",
              heldSteps: held,
              ending: null,
            }),
          ];
          threadNow = [
            ...thread,
            {
              id: "done",
              role: "assistant",
              content: "Your home folder has 12 items.",
            },
          ];
          await page.goto(
            `${server.origin}/channel/${CONVERSATION}?theme=light&place=driven`,
          );
          await page.evaluate(() =>
            document.documentElement.setAttribute("data-redesign", ""),
          );
          await ended(page).waitFor({ timeout: 10_000 });
          const done = async () => ({
            ...(await reads()),
            end: await ended(page).first().getAttribute("data-job-ended"),
          });
          await reads();
          await opened();
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `held-then-done-${what.replace(/\W+/g, "-")}-${size}-${engine}`,
          );
          await expectSettled(done).toEqual({
            ...whileHeld,
            ended: 1,
            end: "done",
          });
          await page.reload();
          await ended(page).waitFor({ timeout: 10_000 });
          await expectSettled(done).toEqual({
            ...whileHeld,
            ended: 1,
            end: "done",
          });
        });

    test(`live: a job at work says nothing of an end; stopped, it says so without a reload, in ${engine}`, async () => {
      jobsNow = [job({})];
      threadNow = HOME_FOLDER;
      const page = await open(engine, DESKTOP, "light");
      await page
        .locator('[data-slot="driver-bar"]')
        .waitFor({ timeout: 10_000 });
      await expectSettled(() => ended(page).count()).toBe(0);
      // The Stop lands: the task list, read again while the job works, says it stopped.
      jobsNow = [job(STOPPED)];
      await ended(page).waitFor({ timeout: 10_000 });
      await expectSettled(() => howItEnded(page)).toEqual({
        blocks: 1,
        end: "stopped",
        status: 1,
        line: STOP_LINE,
        driverBar: 0,
      });
    });
  }
});
