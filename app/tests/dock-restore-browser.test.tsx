import { afterAll, beforeAll, beforeEach, describe } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getListTaskListEntriesResponseMock } from "@/lib/api/generated/tasks/tasks.msw";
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
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(60_000);

/**
 * THE TWO WAITS THE NEW DESIGN LOST, BACK IN THE DECISION DOCK, IN A REAL BROWSER.
 *
 * Found in the new design: what a Bot stopped its own run to ask (an AG-UI interrupt, answered as the
 * next run's `resume`) and what a Chief of Staff's look asked in a run with no conversation of its
 * own were drawn in the old design's cards beside the dock, or not at all: the dock had no answer it
 * could send for the first past its time or asking no yes or no, and never listed the second. On the
 * real conversation, with the runtime client the app uses, against a server that answers as the
 * requests API and the runtime do:
 *
 * - the Bot's own wait shows in the dock, is counted there, shows the call it is about, and is
 *   answered there; the next run carries the answer as its `resume`, and goes on;
 * - the look's approval, filed under this conversation, shows in the same dock and is decided there,
 *   by its id;
 * - neither old card draws beside the dock;
 * - for a built-in Bot (its harness asks before one of its tools) and a stock AG-UI agent (a plain
 *   interrupt that names no call).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/dock-restore-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the dock, light and
 * dark, at a laptop's width and a phone's.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const ORGANIZATION = "/api/v2/organizations/default";
const REQUESTS = `${ORGANIZATION}/people/me/requests`;
const THREAD = "launch-thread";

const YES_OR_NO = {
  type: "object",
  properties: { approved: { type: "boolean" } },
  required: ["approved"],
};

/** The person's message, and the Bot's step the wait is about. */
const ask = { id: "ask", role: "user", content: "Tidy the release folder" };
const step = {
  id: "asked-to-run",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: "call-shell",
      type: "function",
      function: { name: "shell", arguments: '{"command":"ls -la releases"}' },
    },
  ],
};

/**
 * The two Bots: OpenBot's own (its harness asks before it runs one of its tools, about that call),
 * and a stock AG-UI agent at an address of its own (a plain interrupt, naming no call).
 */
const BOTS = {
  "built-in": {
    bot: {
      ...BOT,
      builtIn: true,
      endpoint: null,
      runsOnOpenBotModel: true,
    },
    interrupt: {
      id: "harness-wait",
      reason: "tool_call",
      toolCallId: "call-shell",
      message: 'Approve "shell"?',
      responseSchema: YES_OR_NO,
    },
    messages: [ask, step],
    subject: "Run shell?",
    answer: "Allow",
    approved: true,
  },
  "stock AG-UI": {
    bot: {
      ...BOT,
      builtIn: false,
      endpoint: "https://agent.example.com/agui",
      runsOnOpenBotModel: false,
    },
    interrupt: {
      id: "agui-wait",
      reason: "confirmation",
      message: "May I archive last year's releases?",
      responseSchema: YES_OR_NO,
    },
    messages: [ask],
    subject: "May I archive last year's releases?",
    answer: "Don't allow",
    approved: false,
  },
} as const;
type BotKind = keyof typeof BOTS;

/** What the look asked, filed under this conversation (the Chief of Staff's), in a thread of its own. */
const LOOK = "look-approval";

let raised = 0;
function listed(over: Record<string, unknown> & { id: string }) {
  raised += 1;
  const at = new Date(Date.UTC(2026, 11, 31, 10, raised)).toISOString();
  return {
    version: 1,
    kind: "approval",
    state: "open",
    botId: BOT_ID,
    askingBotId: BOT_ID,
    conversationId: CONVERSATION,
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
    job: null,
    later: null,
    receipt: null,
    ...over,
  } as Record<string, unknown> & { id: string; state: string };
}

const lookApproval = () =>
  listed({
    id: LOOK,
    subject: "Send the weekly summary to the team",
    message: "Sending something to other people asks you first.",
    allowedDecisions: ["allow_once", "deny"],
    source: { kind: "approval", id: LOOK },
  });

/** The Bot's own wait, as the server lists it: answered in the conversation, as the next run's resume. */
const botWait = (kind: BotKind) => {
  const { interrupt, subject } = BOTS[kind];
  return listed({
    id: `wait-${kind}`,
    subject,
    canAnswer: false,
    answeredIn: "conversation",
    interruptId: interrupt.id,
    toolCallId: "toolCallId" in interrupt ? interrupt.toolCallId : null,
    responseSchema: YES_OR_NO,
    source: { kind: "interrupt", id: `${THREAD}:task:${interrupt.id}` },
  });
};

/** The look's approval as the inbox holds it: asked in the look's own thread, not this one. */
const lookInInbox = {
  id: LOOK,
  status: "pending",
  decision: null,
  result: null,
  createdAt: "2026-12-31T09:00:00.000Z",
  decidedAt: null,
  consumedAt: null,
  completedAt: null,
  allowedDecisions: ["allow_once", "deny"],
  action: {
    botId: BOT_ID,
    toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
    effect: "write",
    scope: "composio-gmail",
    threadId: "look-thread",
    toolCallId: "call-look",
    args: { to: "team@example.com", subject: "Weekly summary" },
    target: {},
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Sending something to other people asks you first.",
      kind: "sending",
    },
  },
};

/** The Tasks list, filing the look's approval under this conversation, as the server does. */
const taskList = () => {
  const page = getListTaskListEntriesResponseMock();
  const [first] = page.entries;
  return {
    ...page,
    entries: first
      ? [
          {
            ...first,
            id: `approval:${LOOK}`,
            kind: "approval",
            sourceId: LOOK,
            state: "needs_you",
            conversationId: CONVERSATION,
          },
        ]
      : [],
    nextCursor: null,
  };
};

const api = {
  kind: "built-in" as BotKind,
  requests: [] as ReturnType<typeof listed>[],
  /** The wait the conversation's last run ended on, as the runtime replays it; null once answered. */
  held: null as Record<string, unknown> | null,
  answers: [] as { id: string; body: unknown }[],
  /** Each run's `resume`, in order. */
  resumes: [] as unknown[],
  /** Whether the new design and its dock are on; off, today's design draws each wait's own card. */
  dock: true,
};

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

function sse(events: unknown[]) {
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** What this test's server answers itself; undefined leaves it to the scene. */
async function served(incoming: Request): Promise<Response | undefined> {
  const path = new URL(incoming.url).pathname;
  const { bot, messages } = BOTS[api.kind];
  if (path === `${ORGANIZATION}/deployment`)
    return json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      redesign: api.dock,
      requests: api.dock,
    });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [bot], nextCursor: null });
  if (path === `${ORGANIZATION}/bots/${BOT_ID}`) return json({ bot });
  if (path === `${ORGANIZATION}/people/me/approvals`)
    return json({
      approvals: api.requests.some(
        (one) => one.id === LOOK && one.state === "open",
      )
        ? [lookInInbox]
        : [],
      nextCursor: null,
    });
  if (path === `${ORGANIZATION}/people/me/task-list`) return json(taskList());
  if (path === `${ORGANIZATION}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  // The conversation's last run, replayed: it stopped on the Bot's own wait.
  if (path.endsWith("/connect") && api.held)
    return sse([
      { type: "RUN_STARTED", threadId: THREAD, runId: "task" },
      { type: "MESSAGES_SNAPSHOT", messages },
      {
        type: "RUN_FINISHED",
        threadId: THREAD,
        runId: "task",
        outcome: { type: "interrupt", interrupts: [api.held] },
      },
    ]);
  if (path.endsWith("/run")) {
    const run = (await incoming.json()) as { resume?: unknown };
    api.resumes.push(run.resume ?? null);
    // The answer went with the run: the wait is over, as the server then lists it.
    if (run.resume) {
      api.held = null;
      for (const one of api.requests)
        if (one.answeredIn === "conversation") one.state = "answered";
    }
    return undefined;
  }
  if (path === REQUESTS) {
    const open = api.requests
      .filter((one) => one.state === "open")
      .sort((a, b) => String(b.raisedAt).localeCompare(String(a.raisedAt)));
    return json({
      requests: open,
      counts: { open: open.length, later: 0 },
      nextCursor: null,
    });
  }
  const one = path.match(/\/requests\/([^/]+)(\/answer)?$/);
  if (!one || !path.startsWith(REQUESTS)) return undefined;
  const found = api.requests.find((each) => each.id === one[1]);
  if (!found) return json({ title: "No such request.", status: 404 }, 404);
  if (one[2] === "/answer") {
    api.answers.push({ id: found.id, body: await incoming.json() });
    found.state = "answered";
  }
  return json(found);
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({ answer: "Done.", also: served });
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
  // Each run on its own request, as OpenBot serves a Bot's runs (`sse`), its words at once.
  server?.streamed(Promise.resolve());
  api.requests = [];
  api.held = null;
  api.answers = [];
  api.resumes = [];
  api.dock = true;
});

/** The conversation, stopped on `kind`'s own wait, with the look's approval filed beside it. */
function waiting(kind: BotKind) {
  api.kind = kind;
  api.held = { ...BOTS[kind].interrupt };
  api.requests = [lookApproval(), botWait(kind)];
}

async function open(
  engine: string,
  window: { width: number; height: number },
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  // The new design's mark on the page, as the app sets it while the switch is on.
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor();
  return page;
}

const dock = (page: Page) =>
  page.getByRole("region", { name: "Pending requests" });
const heading = (page: Page) => dock(page).getByRole("heading", { level: 3 });

/** The dock, drawn with the app's stylesheet, once the Bot's own wait is answerable in it. */
async function docked(page: Page, kind: BotKind) {
  await dock(page).waitFor({ timeout: 20_000 });
  await styleConversation(page);
  await expectSettled(() => heading(page).textContent()).toBe(
    BOTS[kind].subject,
  );
  await pressable(page, BOTS[kind].answer).waitFor();
}

/** One of the dock's buttons, by its whole name ("Allow" is in "Don't allow" too). */
const pressable = (page: Page, name: string) =>
  dock(page).getByRole("button", { name, exact: true });

describe.skipIf(!asked)(
  "the Bot's own wait and a look's approval, in the decision dock",
  () => {
    for (const engine of engines) {
      for (const kind of Object.keys(BOTS) as BotKind[]) {
        test(`a ${kind} Bot's own wait is counted and answered in the dock, the run goes on, and the look's approval is decided there, in ${engine}`, async () => {
          waiting(kind);
          const page = await open(engine, WIDE);
          await docked(page, kind);

          // Counted with the look's approval: one of two, in one dock.
          await dock(page)
            .getByRole("button", { name: /1 \/ 2, show all requests/ })
            .waitFor();
          // Neither old card draws beside the dock.
          await expectSettled(() =>
            page.locator("[data-bot-approval]").count(),
          ).toBe(0);
          await expectSettled(() =>
            page.locator('[data-slot="filed-approvals"]').count(),
          ).toBe(0);
          // The built-in Bot's wait names its call, and what the call would be given.
          if (kind === "built-in")
            await expectSettled(() =>
              dock(page).locator('[data-slot="card-detail"]').innerText(),
            ).toContain("ls -la releases");

          // Answered in the dock: the next run carries it as its resume, and goes on.
          await pressable(page, BOTS[kind].answer).click();
          await expectSettled(() => api.resumes).toEqual([
            [
              {
                interruptId: BOTS[kind].interrupt.id,
                status: "resolved",
                payload: { approved: BOTS[kind].approved },
              },
            ],
          ]);
          await page.getByText("Done.").first().waitFor({ timeout: 20_000 });

          // What's left is the look's approval, decided there by its id.
          await expectSettled(() => heading(page).textContent()).toBe(
            "Send the weekly summary to the team",
          );
          await pressable(page, "Allow once").click();
          await expectSettled(() => api.answers).toEqual([
            { id: LOOK, body: { version: 1, decision: "allow_once" } },
          ]);
          await expectSettled(() => dock(page).count()).toBe(0);
        }, 120_000);
      }

      test(`a wait past its time is let go of from the dock, as the next run's resume, in ${engine}`, async () => {
        waiting("stock AG-UI");
        api.held = {
          ...BOTS["stock AG-UI"].interrupt,
          expiresAt: "2026-01-01T00:00:00.000Z",
        };
        const page = await open(engine, WIDE);
        await dock(page).waitFor({ timeout: 20_000 });
        const letGo = dock(page).getByRole("button", {
          name: "Continue without it",
        });
        await letGo.waitFor();
        await expectSettled(() => pressable(page, "Allow").count()).toBe(0);
        await expectSettled(() =>
          pressable(page, "Write a reply").count(),
        ).toBe(0);
        await letGo.click();
        await expectSettled(() => api.resumes).toEqual([
          [{ interruptId: "agui-wait", status: "cancelled" }],
        ]);
      }, 120_000);

      /*
       * Today's design, where no dock is drawn: each wait keeps its own card, answered as before. So
       * the new design's dock is compared with what today's conversation shows.
       */
      test(`today's design keeps each wait's own card, answered as before, in ${engine}`, async () => {
        api.dock = false;
        waiting("built-in");
        const page = await open(engine, WIDE);
        await page.evaluate(() =>
          document.documentElement.removeAttribute("data-redesign"),
        );
        await styleConversation(page);
        const card = page.locator("[data-bot-approval]");
        await card.waitFor({ timeout: 20_000 });
        await expectSettled(() => dock(page).count()).toBe(0);
        await shoot(page, shots, `dockrestore-today-${engine}-light-1440`);
        await card.getByRole("button", { name: "Allow", exact: true }).click();
        await expectSettled(() => api.resumes).toEqual([
          [
            {
              interruptId: "harness-wait",
              status: "resolved",
              payload: { approved: true },
            },
          ],
        ]);
      }, 120_000);

      for (const theme of ["light", "dark"] as const)
        for (const window of [WIDE, PHONE])
          test(`draws the Bot's own wait in the dock, in ${engine}, ${theme}, ${window.width} wide`, async () => {
            waiting("built-in");
            const page = await open(engine, window, theme);
            await docked(page, "built-in");
            await shoot(
              page,
              shots,
              `dockrestore-wait-${engine}-${theme}-${window.width}`,
            );
            await pressable(page, "Allow").click();
            await expectSettled(() => heading(page).textContent()).toBe(
              "Send the weekly summary to the team",
            );
            await shoot(
              page,
              shots,
              `dockrestore-look-${engine}-${theme}-${window.width}`,
            );
          }, 120_000);
    }
  },
);
