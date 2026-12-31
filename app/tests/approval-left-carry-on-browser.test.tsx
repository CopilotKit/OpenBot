import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { ApprovalQueueData, ApprovalSettingsData } from "@/lib/approvals";
import { UNANSWERED } from "@/lib/copilot/repair-history";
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
 * A turn the server gave up carrying on after the person's decision, in a real browser: the step
 * reads as done, the turn as stopped with Continue, and Continue carries it on once.
 *
 * FOUND IN THE NIGHTLY SOAK (long turns, 2 December): the person allowed a DM, the DM went out, and
 * the server could not carry the conversation on after it. The conversation showed "Send direct
 * message" turning under "Allowed once" for good, with no way on.
 *
 * The real conversation in the app's frame (run-ended-unheard.fixture.tsx), against a real HTTP
 * server on this machine that answers at the API's and the runtime's addresses. The thread holds the
 * run that stopped on the DM's approval; the inbox holds the request, `left` with what came of it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/approval-left-carry-on-browser.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * each step is saved as approval-left-carry-on-<step>-<engine>-<theme>-<width>.png.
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

const ASKED = "Send each organizer a DM with their meeting's decisions.";
const LEFT_DONE =
  "Done: send direct message on Slack. OpenBot couldn't carry on the conversation after that, so nothing else was done. Send a message to continue.";
const CARRIED_ON = "I sent Ana the decisions, and I'm on to the next meeting.";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "General Assistant",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

/** The run that stopped on the DM's approval, as the runtime keeps its events. */
const STOPPED_RUN = [
  { type: "RUN_STARTED", threadId: THREAD, runId: "run-1" },
  {
    type: "TOOL_CALL_START",
    toolCallId: "call-dm",
    toolCallName: "SLACK_SEND_DIRECT_MESSAGE",
    parentMessageId: "sending",
  },
  {
    type: "TOOL_CALL_ARGS",
    toolCallId: "call-dm",
    delta: '{"to":"@ana","text":"Decisions from Monday"}',
  },
  { type: "TOOL_CALL_END", toolCallId: "call-dm" },
  { type: "RUN_FINISHED", threadId: THREAD, runId: "run-1" },
];
const STORED = [
  { id: "ask", role: "user", content: ASKED },
  {
    id: "sending",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-dm",
        name: "SLACK_SEND_DIRECT_MESSAGE",
        args: '{"to":"@ana","text":"Decisions from Monday"}',
      },
    ],
  },
];

const inbox = {
  enabled: true,
  requests: [
    {
      id: "approval-dm",
      status: "completed",
      createdAt: "2026-12-02T05:15:00.000Z",
      decidedAt: "2026-12-02T05:15:10.000Z",
      decision: "allow_once",
      left: { done: true, message: LEFT_DONE, answer: "Sent." },
      action: {
        botId: BOT_ID,
        toolRef: "composio-slack/SLACK_SEND_DIRECT_MESSAGE",
        effect: "write",
        scope: "composio-slack",
        threadId: THREAD,
        toolCallId: "call-dm",
        args: { to: "@ana", text: "Decisions from Monday" },
        target: {},
      },
    },
  ],
  rules: [],
  teamRules: [],
  questions: [],
} as unknown as ApprovalQueueData & Partial<ApprovalSettingsData>;

/*
 * A STEP ALLOWED AFTER THE CONVERSATION WENT ON. The person's next message closed the step as not run
 * (`UNANSWERED`), and then they allowed it. "Didn't run a command" stayed over a step the server was
 * doing, and, stopped, stood right above "Done: run a command".
 */
const COMMAND = "bun run send-form";
const STEP = { id: "call-form", args: JSON.stringify({ command: COMMAND }) };
const WENT_ON = [
  { id: "form-ask", role: "user", content: "Send the volunteer form." },
  { id: "form", role: "assistant", content: "" },
  {
    id: "form-stand-in",
    role: "tool",
    toolCallId: STEP.id,
    content: UNANSWERED,
  },
  { id: "tidy-ask", role: "user", content: "And tidy the agenda." },
  { id: "tidied", role: "assistant", content: "The agenda is tidy." },
];
/** The thread as the platform reads it back, and as a join replays it. */
const WENT_ON_STORED = WENT_ON.map((message) =>
  message.id === "form"
    ? {
        ...message,
        toolCalls: [
          { id: STEP.id, name: "computer_run_command", args: STEP.args },
        ],
      }
    : message,
);
const WENT_ON_RUN = [
  { type: "RUN_STARTED", threadId: THREAD, runId: "run-2" },
  {
    type: "MESSAGES_SNAPSHOT",
    messages: WENT_ON.map((message) =>
      message.id === "form"
        ? {
            ...message,
            toolCalls: [
              {
                id: STEP.id,
                type: "function",
                function: {
                  name: "computer_run_command",
                  arguments: STEP.args,
                },
              },
            ],
          }
        : message,
    ),
  },
  { type: "RUN_FINISHED", threadId: THREAD, runId: "run-2" },
];
const STOPPED_AFTER =
  "Done: run a command on its computer. You stopped this task after that.";
/** The inbox with the form's step answered: still the server's to finish, or stopped after it ran. */
const formInbox = (over: boolean) =>
  ({
    ...inbox,
    requests: [
      {
        id: "approval-form",
        status: over ? "completed" : "consumed",
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        decidedAt: new Date().toISOString(),
        decision: "allow_once",
        ...(over
          ? {
              left: {
                done: true,
                kind: "stopped",
                message: STOPPED_AFTER,
                answer: JSON.stringify({
                  ok: true,
                  exitCode: 0,
                  stdout: "The form was sent.",
                }),
              },
            }
          : {}),
        action: {
          botId: BOT_ID,
          toolRef: "computer/computer_run_command",
          effect: "write",
          scope: "computer",
          threadId: THREAD,
          toolCallId: STEP.id,
          args: { command: COMMAND },
          target: {},
        },
      },
    ],
  }) as typeof inbox;

const REFUSED_WORDS = "And book the room for it.";
const REFUSED_DETAIL =
  "OpenAI says this account is out of credit or over its spending limit. Add credit or raise the limit, then check again.";
const REFUSED_TURN = {
  id: "refused-1",
  botId: BOT_ID,
  threadId: THREAD,
  afterMessageId: "tidied",
  afterMessageIds: ["tidied"],
  message: { id: "room-ask", text: REFUSED_WORDS },
  initiator: "person",
  code: "AI_CONNECTION_STOPPED",
  detail: REFUSED_DETAIL,
  model: null,
  createdAt: "2026-12-02T05:20:00.000Z",
};

/** What the runtime keeps of the thread, every run asked for here, and the person's inbox. */
type Scene = {
  runs: unknown[];
  recorded: unknown[];
  stored: unknown[];
  inbox?: typeof inbox;
  /** A message refused because the AI connection stopped, as the server keeps it. */
  refusedTurns?: unknown[];
};
let scene: Scene = { runs: [], recorded: [], stored: [] };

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

/** The run Continue starts: the Bot goes on, and answers. */
function run(input: {
  threadId: string;
  runId: string;
  messages: { id: string; role: string }[];
}): Response {
  scene.runs.push(input);
  const messageId = `reply-${input.runId}`;
  const events = [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: CARRIED_ON },
    { type: "TEXT_MESSAGE_END", messageId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];
  scene.recorded.push(...events);
  scene.stored = [
    ...scene.stored,
    ...input.messages.filter((message) => message.role === "user"),
    { id: messageId, role: "assistant", content: CARRIED_ON },
  ];
  return sse(events);
}

/** What the server answers at the API's and the runtime's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  const approvals = approvalInboxResponse(path, scene.inbox ?? inbox);
  if (approvals) return approvals;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) return sse(scene.recorded);
  if (path.endsWith("/run")) return run(await request.json());
  if (path.startsWith(`${ORGANIZATION}/people/me/approval-modes/`))
    return json({ asksEveryStep: false });
  if (/\/agent\/[^/]+\/stop\//.test(path)) return json({ stopped: true });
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
    return json({ refusedTurns: scene.refusedTurns ?? [], nextCursor: null });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}/join-tokens`)
    return json(
      {
        joinToken: "jt",
        expiresAt: "2026-12-02T06:20:30.000Z",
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

describe.skipIf(!asked)("a turn the server gave up carrying on", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ])
        test(`reads as stopped with Continue, which carries it on once, in ${engine}, ${theme}, ${window.width}px`, async () => {
          scene = {
            runs: [],
            recorded: [...STOPPED_RUN],
            stored: [...STORED],
          };
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          const name = (step: string) =>
            `approval-left-carry-on-${step}-${engine}-${theme}-${window.width}`;
          try {
            await page.goto(
              `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}`,
            );
            const stopped = page.getByRole("group", {
              name: "How the turn ended",
            });
            await stopped.waitFor({ timeout: 15_000 });
            // In the server's words, once: under the turn, not under the step as well.
            await expectSettled(() =>
              stopped.getByRole("alert").textContent(),
            ).toBe(LEFT_DONE);
            await expectSettled(() =>
              page.getByTestId("approval-left").count(),
            ).toBe(0);
            await expectSettled(() =>
              page.getByText(TURN_INTERRUPTED).count(),
            ).toBe(0);
            // Nothing says the Bot is still working: no turning step, no Stop.
            await expectSettled(() =>
              page.locator(".tool-line-running").count(),
            ).toBe(0);
            await expectSettled(() =>
              page.getByRole("button", { name: "Stop the Bot" }).count(),
            ).toBe(0);
            // Nothing drawn wider than the window.
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            await shoot(page, name("1-stopped"));

            await stopped
              .getByRole("button", { name: "Continue", exact: true })
              .click();
            await page.getByText(CARRIED_ON).waitFor({ timeout: 15_000 });
            await page
              .getByTestId("transcript-stopped")
              .waitFor({ state: "detached", timeout: 15_000 });
            await shoot(page, name("2-carried-on"));
            expect(scene.runs).toHaveLength(1);
          } finally {
            await page.close();
          }
        }, 60_000);
});

describe.skipIf(!asked)("a step allowed after the conversation went on", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const state of ["waiting", "stopped"] as const)
        test(`reads as ${state === "waiting" ? "going on" : "done"}, never as not run, in ${engine}, ${theme}`, async () => {
          scene = {
            runs: [],
            recorded: [...WENT_ON_RUN],
            stored: [...WENT_ON_STORED],
            inbox: formInbox(state === "stopped"),
          };
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: { width: 1280, height: 800 },
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          page.on("pageerror", (error) => console.error(error));
          try {
            await page.goto(
              `${origin}/channel/${CONVERSATION}?quietMs=400&theme=${theme}${state === "waiting" ? "&listed=approval:approval-form" : ""}`,
            );
            await page
              .getByText("The agenda is tidy.")
              .waitFor({ timeout: 15_000 });
            await expectSettled(() =>
              page
                .locator(".tool-line-running")
                .filter({ hasText: "Running a command" })
                .count(),
            ).toBe(state === "waiting" ? 1 : 0);
            await expectSettled(() =>
              page.getByText("Didn't run a command").count(),
            ).toBe(0);
            await expectSettled(() =>
              page.getByText(STOPPED_AFTER).count(),
            ).toBe(state === "stopped" ? 1 : 0);
            // Going on, there is a Stop to press; over, there isn't.
            await expectSettled(() =>
              page.getByRole("button", { name: "Stop the Bot" }).count(),
            ).toBe(state === "waiting" ? 1 : 0);
            await shoot(
              page,
              `approval-left-carry-on-went-on-${state}-${engine}-${theme}`,
            );
          } finally {
            await page.close();
          }
        }, 60_000);

  for (const engine of engines)
    for (const width of [1280, 390])
      test(`still reads as going on above a message refused after it, in ${engine}, ${width}px`, async () => {
        scene = {
          runs: [],
          recorded: [...WENT_ON_RUN],
          stored: [...WENT_ON_STORED],
          inbox: formInbox(false),
          refusedTurns: [REFUSED_TURN],
        };
        const browser = browsers.get(engine);
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width, height: 800 },
          reducedMotion: "reduce",
        });
        page.on("pageerror", (error) => console.error(error));
        try {
          await page.goto(
            `${origin}/channel/${CONVERSATION}?quietMs=400&theme=light&listed=approval:approval-form`,
          );
          await page.getByText(REFUSED_WORDS).waitFor({ timeout: 15_000 });
          await expectSettled(() =>
            page
              .locator(".tool-line-running")
              .filter({ hasText: "Running a command" })
              .count(),
          ).toBe(1);
          await expectSettled(() =>
            page.getByText("Didn't run a command").count(),
          ).toBe(0);
          await expectSettled(() =>
            page.getByText(REFUSED_DETAIL).count(),
          ).toBe(1);
          await expectSettled(() =>
            page.getByRole("button", { name: "Stop the Bot" }).count(),
          ).toBe(1);
          await shoot(
            page,
            `approval-left-carry-on-beside-refused-${engine}-${width}`,
          );
        } finally {
          await page.close();
        }
      }, 60_000);
});
