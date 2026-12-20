import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import { OUTPUT_LIMIT_MESSAGE } from "@openbot/shared/output-limit";
import { TURN_INTERRUPTED } from "@/lib/copilot/stopped-turn";
import { personBody } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * Every way a turn ends, as a conversation opened after it shows it, in a real browser: the model
 * declined, the run failed, the run was stopped, or the server gave the turn up after a decision.
 * One notice under the turn each time, drawn as the app's own notice, and a refusal never said as
 * the Bot being interrupted.
 *
 * FOUND IN THE CHATGPT PARITY RUN ON STAGING, 2026-12-12 (DB51, DB52): a turn ChatGPT refused
 * showed nothing at all, or "The Bot was interrupted" beside the server's own sentence.
 *
 * The real conversation in the app's frame (run-ended-unheard.fixture.tsx), against a real HTTP
 * server on this machine that answers at the API's and the runtime's addresses. The thread holds a
 * turn of plan, reads and words, ended each way in turn (turn-ending-notice.test.tsx has the same
 * turn, live and coming back, for a built-in Bot and a stock AG-UI agent).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/turn-ending-notice-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each is saved as turn-ending-<ending>-<engine>-<theme>-<width>.png.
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

const APP = join(import.meta.dir, "..");
const ORGANIZATION = "/api/v2/organizations/default";
const BOT_ID = "general-assistant";
const CONVERSATION = "launch-conversation";
const THREAD = "launch-thread";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;

const ASK = "Please finish the task";
const INTRO =
  "I'll finish the remaining source review, update the existing Notion page, and check the saved draft.";
const SAID =
  "The Slack review is through the original window. I'm adding the fixes and follow-ups it uncovered.";
const DECLINED =
  "ChatGPT declined to answer this message. OpenBot tried again, and it declined again. Its safety checks flagged it under the provider's usage policy, which can happen to ordinary work. Edit or remove your last message and try again, or start a new conversation.";
const FAILED =
  "The model's provider had a problem, so the Bot stopped. Try again, or ask an admin if it keeps happening.";
const LEFT_DONE =
  "Done: send message on Slack. ChatGPT declined to answer this message. OpenBot tried again, and it declined again. Edit or remove your last message and try again, or start a new conversation.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

const PLAN = {
  steps: [
    { step: "Finish remaining source review", status: "in_progress" },
    { step: "Update the existing Notion draft", status: "pending" },
    { step: "Check the saved page and citations", status: "pending" },
  ],
};

/** The turn's work, as the runtime keeps its events: what it said, its plan, a read, and words. */
const WORK = [
  { type: "RUN_STARTED", threadId: THREAD, runId: "run-1" },
  { type: "TEXT_MESSAGE_START", messageId: "intro", role: "assistant" },
  { type: "TEXT_MESSAGE_CONTENT", messageId: "intro", delta: INTRO },
  { type: "TEXT_MESSAGE_END", messageId: "intro" },
  {
    type: "TOOL_CALL_START",
    toolCallId: "call-plan",
    toolCallName: "update_plan",
    parentMessageId: "intro",
  },
  {
    type: "TOOL_CALL_ARGS",
    toolCallId: "call-plan",
    delta: JSON.stringify(PLAN),
  },
  { type: "TOOL_CALL_END", toolCallId: "call-plan" },
  {
    type: "TOOL_CALL_RESULT",
    messageId: "plan-result",
    toolCallId: "call-plan",
    content: "Plan updated. Carry on.",
    role: "tool",
  },
  { type: "TEXT_MESSAGE_START", messageId: "said", role: "assistant" },
  { type: "TEXT_MESSAGE_CONTENT", messageId: "said", delta: SAID },
  { type: "TEXT_MESSAGE_END", messageId: "said" },
];
const STORED_WORK = [
  { id: "ask", role: "user", content: ASK },
  {
    id: "intro",
    role: "assistant",
    content: INTRO,
    toolCalls: [
      { id: "call-plan", name: "update_plan", args: JSON.stringify(PLAN) },
    ],
  },
  {
    id: "plan-result",
    role: "tool",
    toolCallId: "call-plan",
    content: "Plan updated. Carry on.",
  },
  { id: "said", role: "assistant", content: SAID },
];

/** The turn that stopped on an approval the server then could not carry on from. */
const LEFT_RUN = [
  { type: "RUN_STARTED", threadId: THREAD, runId: "run-1" },
  {
    type: "TOOL_CALL_START",
    toolCallId: "call-dm",
    toolCallName: "SLACK_SEND_MESSAGE",
    parentMessageId: "sending",
  },
  {
    type: "TOOL_CALL_ARGS",
    toolCallId: "call-dm",
    delta: '{"channel":"#launch","text":"Decisions from Monday"}',
  },
  { type: "TOOL_CALL_END", toolCallId: "call-dm" },
  { type: "RUN_FINISHED", threadId: THREAD, runId: "run-1" },
  // The run the server carried the turn on in, which ChatGPT refused.
  { type: "RUN_STARTED", threadId: THREAD, runId: "run-2" },
  {
    type: "RUN_ERROR",
    message: DECLINED,
    code: "OPENBOT_MODEL_REFUSED",
    metadata: { refusalKind: "declined", refusalCategory: "usage_policy" },
  },
];
const STORED_LEFT = [
  { id: "ask", role: "user", content: ASK },
  {
    id: "sending",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-dm",
        name: "SLACK_SEND_MESSAGE",
        args: '{"channel":"#launch","text":"Decisions from Monday"}',
      },
    ],
  },
];

/*
 * The answer kept reaching the model's output limit, carried on three times (every Bot's: the
 * server's output-limit carry-on): the words so far on screen, and the sentence every engine ends with.
 */
const CUT_WORK = [
  ...WORK.slice(0, -2),
  {
    type: "TEXT_MESSAGE_CONTENT",
    messageId: "said",
    delta: `${SAID} More. More. More.`,
  },
  { type: "TEXT_MESSAGE_END", messageId: "said" },
];
const STORED_CUT_WORK = [
  ...STORED_WORK.slice(0, -1),
  { id: "said", role: "assistant", content: `${SAID} More. More. More.` },
];

type Ending = "declined" | "failed" | "stopped" | "left" | "limit";
const SCENES: Record<
  Ending,
  { recorded: unknown[]; stored: unknown[]; role: "alert" | "status" }
> = {
  declined: {
    recorded: [
      ...WORK,
      {
        type: "RUN_ERROR",
        message: DECLINED,
        code: "OPENBOT_MODEL_REFUSED",
        metadata: { refusalKind: "declined", refusalCategory: "usage_policy" },
      },
    ],
    stored: STORED_WORK,
    role: "alert",
  },
  failed: {
    recorded: [...WORK, { type: "RUN_ERROR", message: FAILED }],
    stored: STORED_WORK,
    role: "alert",
  },
  stopped: {
    recorded: [
      ...WORK,
      {
        type: "RUN_FINISHED",
        threadId: THREAD,
        runId: "run-1",
        outcome: { type: "cancelled" },
      },
    ],
    stored: STORED_WORK,
    role: "status",
  },
  left: { recorded: LEFT_RUN, stored: STORED_LEFT, role: "alert" },
  limit: {
    recorded: [
      ...CUT_WORK,
      {
        type: "RUN_ERROR",
        message: OUTPUT_LIMIT_MESSAGE,
        metadata: { failureReason: "output_limit" },
      },
    ],
    stored: STORED_CUT_WORK,
    role: "alert",
  },
};

/** The notice each ending is drawn as: a turn left on a refusal, as declined; the limit, as failed. */
const DRAWN_AS: Record<Ending, string> = {
  declined: "declined",
  failed: "failed",
  stopped: "stopped",
  left: "declined",
  limit: "failed",
};

let scene: { recorded: unknown[]; stored: unknown[]; left: boolean } = {
  recorded: [],
  stored: [],
  left: false,
};

function inbox(): ApprovalQueueData & Partial<ApprovalSettingsData> {
  return {
    enabled: true,
    requests: scene.left
      ? [
          {
            id: "approval-dm",
            status: "completed",
            createdAt: "2026-12-12T09:12:00.000Z",
            decidedAt: "2026-12-12T09:12:04.000Z",
            decision: "allow_once",
            left: { done: true, message: LEFT_DONE, answer: "Sent." },
            action: {
              botId: BOT_ID,
              toolRef: "composio-slack/SLACK_SEND_MESSAGE",
              effect: "write",
              scope: "composio-slack",
              threadId: THREAD,
              toolCallId: "call-dm",
              args: { channel: "#launch", text: "Decisions from Monday" },
              target: {},
            },
          },
        ]
      : [],
    rules: [],
    teamRules: [],
    questions: [],
  } as unknown as ApprovalQueueData & Partial<ApprovalSettingsData>;
}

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

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  const approvals = approvalInboxResponse(path, inbox());
  if (approvals) return approvals;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) return sse(scene.recorded);
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (path === BOT_PATH) return json({ bot: BOT });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [BOT], nextCursor: null });
  if (path === `${BOT_PATH}/grants`) return json(botGrantsBody());
  if (path === `${BOT_PATH}/components`)
    return json({ components: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/capabilities`)
    return json({ capabilities: {}, enforced: false });
  if (path === `${ORGANIZATION}/people/me`)
    return json({
      person: personBody({
        id: "sam",
        name: "Sam Rivera",
        email: "sam.rivera@northwind.example",
        role: "member",
      }),
      openbotVersion: "v1.2.0",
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
    });
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return json({ refusedTurns: [], nextCursor: null });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        joinToken: "jt",
        expiresAt: "2026-12-12T10:20:30.000Z",
        threadId: THREAD,
        runId: null,
        realtime: { clientUrl: "ws://127.0.0.1/client", topic: "thread" },
      },
      201,
    );
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: scene.stored });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "run-ended-unheard.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

const browsers = new Map<string, Browser>();
let server: Server<undefined> | undefined;
let origin = "";

beforeAll(async () => {
  if (!asked) return;
  const script = await bundle();
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/conversation.js")
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      const font = join(inter, path.split("/").pop() ?? "");
      if (path.startsWith("/files/") && existsSync(font))
        return new Response(Bun.file(font));
      if (path.startsWith("/api/"))
        return (await answer(request)) ?? json({ detail: "Not found." }, 404);
      const theme = new URL(request.url).searchParams.get("theme") ?? "light";
      return new Response(
        `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/conversation.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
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
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

/** Styled for everything now on the page. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
}

async function shoot(page: Page, name: string) {
  await style(page);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

describe.skipIf(!asked)("how a turn ended, said once under it", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ])
        for (const ending of Object.keys(SCENES) as Ending[])
          test(`${ending}, in ${engine}, ${theme}, ${window.width}px`, async () => {
            const said = SCENES[ending];
            scene = {
              recorded: [...said.recorded],
              stored: [...said.stored],
              left: ending === "left",
            };
            const browser = browsers.get(engine);
            if (!browser) throw new Error(`no ${engine}`);
            const page = await browser.newPage({
              viewport: window,
              colorScheme: theme,
              reducedMotion: "reduce",
            });
            page.on("pageerror", (error) => console.error(error));
            try {
              await page.goto(
                `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}`,
              );
              await page.getByText(ASK).first().waitFor({ timeout: 15_000 });
              const notices = page.getByRole("group", {
                name: "How the turn ended",
              });
              await notices.first().waitFor({ timeout: 15_000 });
              await expectSettled(() => notices.count()).toBe(1);
              await expectSettled(() =>
                notices.first().getAttribute("data-ending"),
              ).toBe(DRAWN_AS[ending]);
              await expectSettled(() =>
                notices.first().getByRole(said.role).count(),
              ).toBe(1);
              // Never said as the Bot being interrupted, and never said twice.
              await expectSettled(() =>
                page.getByText(TURN_INTERRUPTED).count(),
              ).toBe(0);
              await expectSettled(() =>
                page.getByTestId("approval-left").count(),
              ).toBe(0);
              // Nothing drawn wider than the window.
              expect(
                await page.evaluate(
                  () => document.documentElement.scrollWidth > innerWidth,
                ),
              ).toBe(false);
            } finally {
              // Kept whether or not it passed: the picture is how the turn's end looks.
              await expectSettled(() =>
                page.getByRole("button", { name: "Stop the Bot" }).count(),
              )
                .toBe(0)
                .catch(() => undefined);
              await shoot(
                page,
                `turn-ending-${ending}-${engine}-${theme}-${window.width}`,
              ).catch(() => undefined);
              await page.close();
            }
          }, 60_000);
});
