import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ComputerControlState } from "@openbot/shared/computer-control";
import { OPENBOT_WAITING_METADATA } from "@openbot/shared/waiting";
import type { Server } from "bun";
import type { Browser, BrowserType, Locator, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { WAITS_FOR_HAND_BACK } from "@/lib/computers/browser-wait";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { botGrantsBody } from "./bot-grants-api";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { style } from "./page-style";
import { test } from "./renderer-crash";

/**
 * THE BOT NEEDS YOU, IN THE CONVERSATION, UNTIL YOU ANSWER. A real browser, at a phone's width and a
 * wide screen's, in light and dark.
 *
 * Found in dogfooding, on a phone: a Bot opened a payroll site, the site put up a Cloudflare check,
 * and the Bot's computer asked the person to take over ("The Bot needs you", with Take control and
 * Cancel request). The Computer panel said so; the conversation did not. The step that hit the check
 * was a browser step (opening the page), and a browser step is folded into the turn's "Worked
 * through 2 steps" line, so the request had no card in the conversation at all: the person saw only
 * "Opened page", a turn that looked over, and a dot on the Computer's button.
 *
 * Here the server's Bot opens a page, its computer raises the take-over on that step, and the run
 * stops to wait for the person, as the server streams it: the call, the server's wait
 * (`openbot.headless.waiting`) and a run that finishes on an interrupt carrying `openbotWaiting`.
 * The conversation must show the request as a card with Take control, keep it through the rest of
 * the stream and a reload, and clear it from the conversation and the Computer alike when the person
 * answers it in either.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/browser-wait-card.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each step is saved as browser-wait-<step>-<engine>-<theme>-<width>.png.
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
const BOT_ID = "fernhill-member";
const CONVERSATION = "garden-conversation";
const BOT_PATH = `${ORGANIZATION}/bots/${BOT_ID}`;
const COMPUTER_PATH = `${ORGANIZATION}/computers/${BOT_ID}`;

const ASKED = "Check my seed allowance in the members' area.";
const SAYS = "I'll open the members' area and look.";
const MEMBERS = "https://fernhill.example/members";
const CHALLENGE =
  "This site wants to check you're human. Take control, do the check here in the Bot's browser, then hand back. If the check keeps coming back, hand back anyway: the site may not let the Bot's browser in.";
const CALL = "call-open";
const REQUEST = "request-1";

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "Fernhill Member",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

const SINCE = "2026-12-16T10:46:00.000Z";
function botHolds(): ComputerControlState {
  return {
    holder: "bot",
    since: SINCE,
    requested: false,
    transitioning: false,
    resumeSnapshotRequired: false,
    recoveryRequired: false,
  };
}
/** The computer's take-over for the challenge, raised on the step that opened the page. */
function challenged(): ComputerControlState {
  return {
    ...botHolds(),
    requested: true,
    reason: CHALLENGE,
    request: {
      id: REQUEST,
      toolCallId: CALL,
      reason: CHALLENGE,
      source: "cloudflare",
      status: "waiting",
      createdAt: SINCE,
      updatedAt: SINCE,
      expiresAt: "2026-12-16T11:16:00.000Z",
      url: MEMBERS,
    },
  };
}

/** The person took the wheel themselves (Take control on the Computer), before the Bot's step came. */
const PERSON_TOOK = "request-manual";
function personHolds(): ComputerControlState {
  return {
    ...botHolds(),
    holder: "human",
    request: {
      id: PERSON_TOOK,
      reason: "I want to take control of the browser.",
      source: "manual",
      status: "taken",
      createdAt: SINCE,
      updatedAt: SINCE,
    },
  };
}
const COMMAND = "ls ~/seed-allowance";

/** The Bot's computer's wheel, as its control routes answer it. */
let control: ComputerControlState = botHolds();
/**
 * Whether the person holds the wheel when the Bot's step comes: the step is a command, which the
 * computer turns away, and the server holds it until they hand back.
 */
let personHeld = false;
/** The thread as the runtime has stored it. */
let stored: unknown[] = [];
/** The last run's events, which the runtime replays when the conversation is opened again. */
let lastRun: unknown[] = [];
/** Whether the Bot is a stock AG-UI agent, whose computer steps the browser runs, or the server's own. */
let stock = false;
const CARRIED_ON = "Nobody took over, so I stopped there.";
/** How long the server takes over the step before its wait reaches the browser. */
const STEP_MS = 600;

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

/**
 * The server's Bot's run: a sentence, the call that opens the page, and, once the server has run it
 * and the page asked for a person, the server's wait and a run that stops on it.
 */
function run(input: {
  threadId: string;
  runId: string;
  messages: unknown[];
}): Response {
  const messageId = `reply-${input.runId}`;
  const call = {
    id: CALL,
    type: "function",
    function: personHeld
      ? {
          name: "computer_run_command",
          arguments: JSON.stringify({ command: COMMAND }),
        }
      : {
          name: "computer_navigate",
          arguments: JSON.stringify({ url: MEMBERS }),
        },
  };
  const held = (
    input.messages as { role?: string; toolCalls?: unknown[] }[]
  ).some((message) => message.role === "assistant" && message.toolCalls);
  const started = [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
  ];
  const said = held
    ? []
    : [
        { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId, delta: SAYS },
        { type: "TEXT_MESSAGE_END", messageId },
        {
          type: "TOOL_CALL_START",
          toolCallId: call.id,
          toolCallName: call.function.name,
          parentMessageId: messageId,
        },
        {
          type: "TOOL_CALL_ARGS",
          toolCallId: call.id,
          delta: call.function.arguments,
        },
        { type: "TOOL_CALL_END", toolCallId: call.id },
      ];
  const waiting = personHeld
    ? {
        kind: "computer_handoff",
        botId: BOT_ID,
        requestId: PERSON_TOOK,
        source: "manual",
      }
    : {
        kind: "computer_handoff",
        botId: BOT_ID,
        requestId: REQUEST,
        source: "cloudflare",
      };
  const stopped = [
    {
      type: "CUSTOM",
      name: "openbot.headless.waiting",
      value: { ...waiting, message: CHALLENGE, toolCallId: CALL },
    },
    {
      type: "RUN_FINISHED",
      threadId: input.threadId,
      runId: input.runId,
      outcome: {
        type: "interrupt",
        interrupts: [
          {
            id: CALL,
            toolCallId: CALL,
            reason: "human_input",
            message: CHALLENGE,
            metadata: { [OPENBOT_WAITING_METADATA]: waiting },
          },
        ],
      },
    },
  ];
  if (!held)
    stored = [
      ...input.messages,
      { id: messageId, role: "assistant", content: SAYS, toolCalls: [call] },
    ];
  if (stock) return stockRun(input, messageId, started, said, held);
  lastRun = [...started, ...said, ...stopped];
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(stream) {
        for (const event of [...started, ...said])
          stream.enqueue(encoder.encode(frame(event)));
        // The server opens the page; the page asks for a person, and the computer says so before the run stops.
        // Or the person already holds the wheel, and the computer turns the command away.
        await Bun.sleep(STEP_MS / 2);
        if (!personHeld) control = challenged();
        await Bun.sleep(STEP_MS / 2);
        for (const event of stopped)
          stream.enqueue(encoder.encode(frame(event)));
        stream.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/**
 * A stock AG-UI agent's run, one that knows nothing about OpenBot: it calls the computer tool and finishes, the
 * browser runs the step, and the computer answers that the page asked for a person. Asked again with the step's
 * answer, it says one sentence.
 */
function stockRun(
  input: { threadId: string; runId: string; messages: unknown[] },
  messageId: string,
  started: unknown[],
  said: unknown[],
  held: boolean,
): Response {
  const after = held
    ? [
        { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId, delta: CARRIED_ON },
        { type: "TEXT_MESSAGE_END", messageId },
      ]
    : [];
  if (held)
    stored = [
      ...input.messages,
      { id: messageId, role: "assistant", content: CARRIED_ON },
    ];
  lastRun = [
    ...started,
    ...said,
    ...after,
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ];
  return new Response(lastRun.map(frame).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

/** The Bot's computer, answering as its control routes do. */
async function computer(
  route: string,
  request: Request,
): Promise<Response | undefined> {
  if (route === "") return json({ botId: BOT_ID, state: "ready" });
  // Opening the page meets the check: the computer raises the take-over on the step, and says so.
  if (route === "/navigate" && request.method === "POST") {
    control = challenged();
    return json({
      ok: true,
      url: MEMBERS,
      title: "Just a moment...",
      challenge: { requestId: REQUEST, kind: "cloudflare", reason: CHALLENGE },
    });
  }
  if (route === "/control" && request.method === "GET") return json(control);
  const answered = (status: "cancelled" | "taken" | "completed") => {
    if (!control.request) return json({ detail: "No request." }, 409);
    control = {
      ...control,
      holder: status === "taken" ? "human" : "bot",
      requested: false,
      request: { ...control.request, status, updatedAt: SINCE },
    };
    delete control.reason;
    return json(control);
  };
  if (route === "/control/cancel" && request.method === "POST")
    return answered("cancelled");
  if (route === "/control/take" && request.method === "POST")
    return answered("taken");
  if (route === "/control/release" && request.method === "POST")
    return answered("completed");
  return undefined;
}

/** What the server answers at the API's, the runtime's and the computer's addresses. */
async function answer(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  // Opening the conversation again replays its last run, as the runtime does.
  if (path.endsWith("/connect"))
    return new Response(lastRun.map(frame).join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  if (path.endsWith("/run")) return run(await request.json());
  if (path.startsWith(COMPUTER_PATH))
    return computer(path.slice(COMPUTER_PATH.length), request);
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
      botComputers: true,
    });
  if (/\/conversations\/[^/]+\/(activity|signal-busy)$/.test(path))
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return json({ refusedTurns: [], nextCursor: null });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: stored });
  return undefined;
}

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "computer-panel-phone.fixture.tsx")],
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

async function shoot(page: Page, name: string) {
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `browser-wait-${name}.png`) });
}

/** The conversation, with the person's question sent and the server's Bot stopped on the page's check. */
async function asking(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
  stockAgent = false,
  personHolding = false,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  stock = stockAgent;
  personHeld = personHolding;
  control = personHolding ? personHolds() : botHolds();
  stored = [];
  lastRun = [];
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${origin}/channel/${CONVERSATION}?theme=${theme}`);
  const box = page.getByRole("textbox", { name: "Message" });
  await box.waitFor({ timeout: 15_000 });
  await style(page);
  await box.click();
  await page.keyboard.type(ASKED);
  await page.getByRole("button", { name: "Send message" }).click();
  return page;
}

/**
 * The card in the conversation, not the Computer: the request as a region the person can find, by
 * its role and name, outside the Computer's sheet and pane.
 */
function card(page: Page): Locator {
  return page
    .getByRole("region", { name: "The Bot needs you" })
    .and(
      page.locator(':not([data-slot="detail-pane"] *):not([role="dialog"] *)'),
    );
}

/** Whether a person can see and press this: on screen, and nothing lies over it. */
async function reachable(target: Locator): Promise<boolean> {
  await target.scrollIntoViewIfNeeded();
  return target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    return hit !== null && element.contains(hit);
  });
}

/** The Computer's button marks that something waits on the person. */
const needsYouDot = (page: Page) =>
  page
    .getByRole("button", { name: /Computer$/ })
    .getByRole("img", { name: "Needs you" });

const PHONE = { width: 390, height: 844 };
const WIDE = { width: 1440, height: 900 };

/** Nothing sideways: the conversation fits the window it is in. */
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

describe.skipIf(!asked)(
  "a server's Bot stopped on a page that needs the person",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const [size, window] of [
          ["390", PHONE],
          ["1440", WIDE],
        ] as const) {
          test(`the request is a card in the conversation that stays through the stream and a reload, and Cancel request clears it everywhere, in ${engine}, ${theme}, ${size}`, async () => {
            const page = await asking(engine, theme, window);
            try {
              const takeOver = card(page).getByRole("button", {
                name: "Take control",
              });
              await takeOver.waitFor({ timeout: 20_000 });
              // Once the run has stopped and the page is still, the card is still there.
              await expectSettled(() =>
                page.getByRole("button", { name: "Stop the Bot" }).count(),
              ).toBe(0);
              await shoot(page, `asking-${engine}-${theme}-${size}`);
              await expectSettled(() => card(page).count()).toBe(1);
              expect(await reachable(takeOver)).toBe(true);
              expect(await fits(page)).toBe(true);
              if (size === "390")
                // Nothing covers the conversation on a phone.
                await expectSettled(() =>
                  page.getByRole("dialog").count(),
                ).toBe(0);

              // Opened again: the request is still waiting, so its card is still there.
              await page.reload();
              await card(page)
                .getByRole("button", { name: "Take control" })
                .waitFor({ timeout: 20_000 });
              await shoot(page, `reloaded-${engine}-${theme}-${size}`);
              await expectSettled(() => card(page).count()).toBe(1);

              // Answered in the conversation on a phone, and in the Computer beside it on a wide screen: either way gone
              // from the conversation, from the Computer and from the Computer's button.
              const cancel =
                size === "390"
                  ? card(page).getByRole("button", { name: "Cancel request" })
                  : page
                      .getByRole("button", { name: "Cancel request" })
                      .and(page.locator(":not([data-help-request] *)"));
              await cancel.click();
              await expectSettled(() =>
                card(page)
                  .getByRole("button", { name: "Take control" })
                  .count(),
              ).toBe(0);
              await expectSettled(() => needsYouDot(page).count()).toBe(0);
              await expectSettled(() =>
                page.getByRole("button", { name: "Cancel request" }).count(),
              ).toBe(0);
              // What came of it stays in the conversation, as an answered approval does.
              await expectSettled(() =>
                page
                  .locator(`[data-help-request="${CALL}"]`)
                  .getByRole("button")
                  .count(),
              ).toBe(0);
              await expectSettled(() =>
                page.locator(`[data-help-request="${CALL}"]`).count(),
              ).toBe(1);
              await shoot(page, `cancelled-${engine}-${theme}-${size}`);
            } finally {
              await page.close();
            }
          }, 120_000);
        }
  },
);

describe.skipIf(!asked)(
  "a Bot's step that came while the person held the wheel themselves",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const [size, window] of [
          ["390", PHONE],
          ["1440", WIDE],
        ] as const) {
          test(`the step waits under a card that says so, through a reload, until Hand back, in ${engine}, ${theme}, ${size}`, async () => {
            const page = await asking(engine, theme, window, false, true);
            try {
              // The person's own take, drawn as the Bot waiting for them: the wheel is theirs to hand back.
              const handBack = card(page).getByRole("button", {
                name: "Hand back",
              });
              await handBack.waitFor({ timeout: 20_000 });
              await expectSettled(() =>
                page.getByRole("button", { name: "Stop the Bot" }).count(),
              ).toBe(0);
              await expectSettled(() =>
                card(page).getByText(WAITS_FOR_HAND_BACK).count(),
              ).toBe(1);
              await shoot(page, `person-held-${engine}-${theme}-${size}`);
              expect(await reachable(handBack)).toBe(true);
              expect(await fits(page)).toBe(true);

              await page.reload();
              await card(page)
                .getByRole("button", { name: "Hand back" })
                .waitFor({ timeout: 20_000 });
              await expectSettled(() => card(page).count()).toBe(1);

              // Handed back: the server runs the step, so nothing here waits on the person any more.
              await card(page)
                .getByRole("button", { name: "Hand back" })
                .click();
              await expectSettled(() => card(page).count()).toBe(0);
              await shoot(
                page,
                `person-handed-back-${engine}-${theme}-${size}`,
              );
            } finally {
              await page.close();
            }
          }, 120_000);
        }
  },
);

describe.skipIf(!asked)(
  "a stock AG-UI agent whose step met a page that needs the person",
  () => {
    for (const engine of engines)
      for (const [size, window] of [
        ["390", PHONE],
        ["1440", WIDE],
      ] as const) {
        test(`the same card, and Cancel request in it gives the agent its answer, in ${engine}, ${size}`, async () => {
          const page = await asking(engine, "light", window, true);
          try {
            const takeOver = card(page).getByRole("button", {
              name: "Take control",
            });
            await takeOver.waitFor({ timeout: 20_000 });
            await shoot(page, `stock-asking-${engine}-light-${size}`);
            await expectSettled(() => card(page).count()).toBe(1);
            expect(await reachable(takeOver)).toBe(true);
            await card(page)
              .getByRole("button", { name: "Cancel request" })
              .click();
            // The step has its answer, and the agent carried on with it.
            await page.getByText(CARRIED_ON).waitFor({ timeout: 20_000 });
            await expectSettled(() =>
              card(page).getByRole("button", { name: "Take control" }).count(),
            ).toBe(0);
            await expectSettled(() => needsYouDot(page).count()).toBe(0);
            await shoot(page, `stock-cancelled-${engine}-light-${size}`);
          } finally {
            await page.close();
          }
        }, 120_000);
      }
  },
);
