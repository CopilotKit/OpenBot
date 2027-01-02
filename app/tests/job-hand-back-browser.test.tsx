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
 * TAKE OVER A JOB'S THREAD, THEN HAND IT BACK, IN A REAL BROWSER.
 *
 * A job its Bot handed out waits on the person's question, in the job's own thread, which its Bot
 * drives. Take over in the driver bar gives the person the message box; from then on, Hand back is
 * offered where the design offers it, the message box's + ("Message options"), whose tooltip says
 * so ("Attach a file or hand back to {Bot}"): live, and after a reload, from the server's read of
 * the thread. Taking over answers nothing: the job's question stays open, and the person may answer it
 * while they drive. Hand back names the work and the Bot, goes to the server once on the run last
 * read, and the Bot drives again and carries on with that answer.
 *
 * FOUND ON STAGING (1.5, build 353): after Take over of a job waiting on its question, a person
 * looked for Hand back on the bar that had gone and in Conversation options, and found it nowhere:
 * the + that held it still said only "Message options".
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/job-hand-back-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the screens, light
 * and dark, at a laptop's width and a phone's.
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

const JOB_THREAD = "sub-doors";
const TASK = "task-doors";
const TITLE = "Check tonight's doors time";
const QUESTION = "Which night should I check?";
const at = new Date(Date.UTC(2026, 11, 31, 10, 0)).toISOString();

/**
 * The server's state: who drives the job's thread, its run, the changes asked of it, and the answers
 * to its question. Taking over answers nothing; an answer given while the person drives is the
 * server's to carry to the Bot when the thread is handed back, and the job works again.
 */
let driver = "bot";
let tookOver = false;
let run = 3;
let takeOvers: unknown[] = [];
let handBacks: unknown[] = [];
let answers: unknown[] = [];
let answered = false;
let handedBack = false;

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

/** The job's thread: a task's own conversation, out of the chat that handed the job out. */
const jobThread = () => ({
  ...mainChat(),
  id: JOB_THREAD,
  name: TITLE,
  threadId: "doors-thread",
  main: false,
  originConversationId: CONVERSATION,
  driver,
  tookOver,
  run,
});

/** The job, waiting on its question while its Bot drives; stopped by the person once taken over. */
const task = () => ({
  id: TASK,
  botId: LEAD.id,
  conversationId: JOB_THREAD,
  threadId: "doors-thread",
  title: TITLE,
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: CONVERSATION,
  agent: null,
  status: tookOver
    ? "failed"
    : handedBack && answered
      ? "working"
      : "needs_input",
  failure: tookOver ? "The person stopped this turn." : null,
  failedAt: null,
  stoppedAt: tookOver ? at : null,
  workingSince: null,
  tryingAgainAt: null,
  lastActivityAt: at,
  next: null,
  resolvedAt: null,
  createdAt: at,
  updatedAt: at,
});

/** The job's question. Taking over answers nothing, so it stays open throughout. */
const question = () => ({
  id: "rq-doors",
  version: 1,
  kind: "question",
  state: "open",
  botId: LEAD.id,
  askingBotId: LEAD.id,
  conversationId: JOB_THREAD,
  askedFor: "sam",
  canAnswer: true,
  answeredIn: "here",
  subject: QUESTION,
  message: null,
  options: ["Friday", "Saturday"],
  raisedAt: at,
  updatedAt: at,
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  source: { kind: "question", id: "rq-doors" },
  job: {
    taskId: TASK,
    runId: null,
    title: TITLE,
    state: "waiting",
    canStop: true,
  },
  later: null,
  receipt: null,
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

/** The redesign, main chats and requests on; the thread's driver kept as the API keeps it. */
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
  if (
    path === `${ORGANIZATION}/people/me/requests/${question().id}/answer` &&
    incoming.method === "POST"
  ) {
    answers.push(await incoming.json());
    answered = true;
    return json({ ...question(), state: "answered" });
  }
  if (path === `${ORGANIZATION}/people/me/requests`) {
    const only = url.searchParams.get("conversationId");
    const requests = (answered ? [] : [question()]).filter(
      (one) => !only || one.conversationId === only,
    );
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
    path === `${ORGANIZATION}/conversations` &&
    url.searchParams.has("subthreadsOf")
  )
    return json({ conversations: [], nextCursor: null });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}`)
    return json({ conversation: mainChat() });
  if (path === `${ORGANIZATION}/conversations/${JOB_THREAD}`)
    return json({ conversation: jobThread() });
  if (
    path === `${ORGANIZATION}/conversations/${JOB_THREAD}/take-over` &&
    incoming.method === "POST"
  ) {
    const body = (await incoming.json()) as { expectedRun?: number };
    takeOvers.push(body);
    if (body.expectedRun !== run || driver !== "bot") return conflict();
    driver = "person";
    tookOver = true;
    run += 1;
    return json({ conversationId: JOB_THREAD, driver, tookOver, run });
  }
  if (
    path === `${ORGANIZATION}/conversations/${JOB_THREAD}/hand-back` &&
    incoming.method === "POST"
  ) {
    const body = (await incoming.json()) as { expectedRun?: number };
    handBacks.push(body);
    if (body.expectedRun !== run || !tookOver) return conflict();
    driver = "bot";
    tookOver = false;
    handedBack = true;
    run += 1;
    return json({ conversationId: JOB_THREAD, driver, tookOver, run });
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

function fresh() {
  driver = "bot";
  tookOver = false;
  run = 3;
  takeOvers = [];
  handBacks = [];
  answers = [];
  answered = false;
  handedBack = false;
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
  await page.goto(`${server.origin}/channel/${JOB_THREAD}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  return page;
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

/** Hand back, where the design offers it: the message box's +, which says so. */
async function expectHandBackOffered(page: Page, phone: boolean) {
  await box(page).waitFor({ timeout: 20_000 });
  await expectSettled(() =>
    page.locator('[data-slot="driver-bar"]').count(),
  ).toBe(0);
  await expectSettled(() => options(page).getAttribute("title")).toBe(
    `Attach a file or hand back to ${LEAD.name}`,
  );
  await options(page).click();
  await handBackRow(page, phone).waitFor({ timeout: 20_000 });
  // Styled as the app is, so the sheet sits above base-ui's layer that takes taps outside it.
  await styleConversation(page);
}

describe.skipIf(!asked)("Take over a job's thread, then hand it back", () => {
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`Hand back is offered after Take over, live and after a reload, and hands the job back, on a ${size} in ${engine}`, async () => {
        const phone = size === "phone";
        for (const theme of ["light", "dark"] as const) {
          fresh();
          let page = await openJobThread(engine, window, theme);
          const bar = page.locator('[data-slot="driver-bar"]');
          await page
            .getByRole("region", { name: "Pending requests" })
            .getByRole("heading", { name: QUESTION })
            .waitFor({ timeout: 20_000 });
          const takeOver = bar.getByRole("button", { name: "Take over" });
          await takeOver.waitFor({ timeout: 20_000 });
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `job-hand-back-before-${size}-${theme}-${engine}`,
          );

          await takeOver.click();
          // The question stays open: taking over answered nothing. (Read before the + opens: a
          // phone's sheet hides the page behind it.)
          await expectSettled(() => takeOvers.length).toBe(1);
          await page
            .getByRole("region", { name: "Pending requests" })
            .getByRole("heading", { name: QUESTION })
            .waitFor({ timeout: 20_000 });
          // Live: the person drives, and the + offers Hand back and says so.
          await expectHandBackOffered(page, phone);
          expect(takeOvers).toEqual([{ expectedRun: 3 }]);
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `job-hand-back-menu-${size}-${theme}-${engine}`,
          );
          await page.keyboard.press("Escape");
          // Answered while the person drives: the server's to carry to the Bot on Hand back.
          await page
            .getByRole("region", { name: "Pending requests" })
            .getByRole("button", { name: "Friday" })
            .click();
          await expectSettled(() => answers.length).toBe(1);
          expect(answers[0]).toMatchObject({ version: 1 });
          await expectSettled(() =>
            page.getByRole("heading", { name: QUESTION }).count(),
          ).toBe(0);
          await page.close();

          // After a reload: read from the server, the same.
          page = await openJobThread(engine, window, theme);
          await expectHandBackOffered(page, phone);
          await handBackRow(page, phone).click();
          const dialog = page.getByRole("dialog", {
            name: `Hand back ${TITLE} to ${LEAD.name}?`,
          });
          await dialog.waitFor({ timeout: 20_000 });
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `job-hand-back-dialog-${size}-${theme}-${engine}`,
          );
          await dialog
            .getByRole("button", { name: "Hand back", exact: true })
            .click();
          // Once, on the run last read; the Bot drives again, and Hand back is no longer offered.
          await expectSettled(() => handBacks.length).toBe(1);
          expect(handBacks).toEqual([{ expectedRun: 4 }]);
          await expectSettled(() =>
            page.getByRole("dialog", { name: /^Hand back / }).count(),
          ).toBe(0);
          // The Bot carries on with the answer: its job is at work again, with its Stop and Take over.
          const barAgain = page.locator('[data-slot="driver-bar"]');
          await barAgain
            .getByRole("button", { name: `Stop ${TITLE}` })
            .waitFor({ timeout: 20_000 });
          await barAgain.getByRole("button", { name: "Take over" }).waitFor();
          await expectSettled(() =>
            page.getByRole("button", { name: "Message options" }).count(),
          ).toBe(0);
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `job-hand-back-after-${size}-${theme}-${engine}`,
          );
          await page.close();
        }
      });
});
