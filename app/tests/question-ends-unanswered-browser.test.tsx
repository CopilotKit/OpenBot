import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, BrowserType, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { botGrantsBody } from "./bot-grants-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { test } from "./renderer-crash";

/**
 * A QUESTION ITS BOT REFUSED SAYS SO, in a real browser: a stock AG-UI agent that knows nothing about
 * OpenBot asks for an approval, a choice and a form, answers all three itself with a refusal, and
 * each card says it wasn't answered, also after a reload. They said "Sending…" (and, on the form,
 * "Submitted") for good. Every ending is in question-ends-unanswered.test.tsx.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/question-ends-unanswered-browser.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as question-<scene>-<engine>-<theme>-<width>.png.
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

// The conversation the fixture opens (connected-bot-mistakes.fixture.tsx).
const BOT_ID = "stock-agent";
const CONVERSATION = "revenue-conversation";
const BOT_PATH = `/api/v2/organizations/default/bots/${BOT_ID}`;
const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "Stock agent",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
};

/** What Claude's Agent SDK answers a call its host cancelled with. */
const REFUSED =
  "The user doesn't want to proceed with this tool use. The tool use was rejected.";

const QUESTIONS = [
  {
    name: "askApproval",
    args: {
      title: "Refund this order?",
      summary: "The customer was charged twice for the same order.",
      approveLabel: "Refund",
    },
  },
  {
    name: "askChoice",
    args: {
      title: "Which environment should this go to?",
      options: [
        { id: "staging", label: "Staging", description: "Safe to undo" },
        { id: "production", label: "Production", description: "Customers" },
      ],
    },
  },
  {
    name: "askForm",
    args: {
      title: "Plan your next project",
      fields: [{ id: "team", label: "Team name", type: "text" }],
    },
  },
];

type Message = Record<string, unknown> & { id: string; role: string };
type RunInput = { threadId: string; runId: string; messages: Message[] };

/** Whether the agent refuses its questions in the run that asks them, or once they are answered. */
let refuses: "at once" | "once answered" = "at once";
let stored: Message[] = [];
let runs = 0;

const sse = (events: unknown[]) =>
  new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

/** The agent's run: plain AG-UI, its conversation handed back whole, as many frameworks do. */
function run(input: RunInput): Response {
  runs += 1;
  const ids = { threadId: input.threadId, runId: input.runId };
  const questions = refuses === "at once" ? QUESTIONS : QUESTIONS.slice(0, 1);
  const refusals = questions.map(({ name }) => ({
    id: `result-${name}`,
    role: "tool",
    toolCallId: name,
    content: REFUSED,
  }));
  const started = { type: "RUN_STARTED", ...ids };
  const finished = { type: "RUN_FINISHED", ...ids };
  if (runs > 1) {
    stored = [...stored, ...refusals];
    return sse([
      started,
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      finished,
    ]);
  }
  const step = {
    id: "questions",
    role: "assistant",
    content: "",
    toolCalls: questions.map(({ name, args }) => ({
      id: name,
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    })),
  };
  stored = [
    ...input.messages.filter((message) => message.role === "user"),
    step,
    ...(refuses === "at once" ? refusals : []),
  ];
  return sse([
    started,
    ...questions.flatMap(({ name, args }) => [
      {
        type: "TOOL_CALL_START",
        toolCallId: name,
        toolCallName: name,
        parentMessageId: step.id,
      },
      {
        type: "TOOL_CALL_ARGS",
        toolCallId: name,
        delta: JSON.stringify(args),
      },
      { type: "TOOL_CALL_END", toolCallId: name },
    ]),
    ...(refuses === "at once"
      ? refusals.map(({ id, toolCallId, content }) => ({
          type: "TOOL_CALL_RESULT",
          messageId: id,
          role: "tool",
          toolCallId,
          content,
        }))
      : []),
    finished,
  ]);
}

/** What the server answers for this Bot; the rest is the shared scene's. */
async function also(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === "/api/copilotkit/info")
    return Response.json({
      version: "fixture",
      agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
      mode: "sse",
      telemetryDisabled: true,
    });
  if (path.endsWith("/connect")) {
    const ids = { threadId: "revenue-thread", runId: "join" };
    return sse([
      { type: "RUN_STARTED", ...ids },
      { type: "MESSAGES_SNAPSHOT", messages: stored },
      { type: "RUN_FINISHED", ...ids },
    ]);
  }
  if (path.endsWith("/run")) return run((await request.json()) as RunInput);
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return Response.json({ messages: stored });
  if (path === BOT_PATH) return Response.json({ bot: BOT });
  if (path === "/api/v2/organizations/default/bots")
    return Response.json({ bots: [BOT], nextCursor: null });
  if (path === `${BOT_PATH}/grants`) return Response.json(botGrantsBody());
  if (path === `${BOT_PATH}/components`)
    return Response.json({
      components: QUESTIONS.map(({ name }) => ({ name, description: name })),
      nextCursor: null,
    });
  if (path.endsWith("/components/announce"))
    return Response.json({ added: [] });
  return undefined;
}

const browsers = new Map<string, Browser>();
let server: ConversationServer | undefined;

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "",
    fixture: "connected-bot-mistakes.fixture.tsx",
    also,
  });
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
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

/** The conversation opened, and the person's message sent. */
async function sent(engine: string, theme: string, width: number) {
  const browser = browsers.get(engine);
  if (!browser || !server) throw new Error(`no ${engine}`);
  stored = [];
  runs = 0;
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  const box = page.getByRole("textbox", { name: "Message" });
  await box.waitFor({ timeout: 15_000 });
  await styleConversation(page);
  await box.click();
  await page.keyboard.type("Get the refund and the release ready.");
  await page.getByRole("button", { name: "Send message" }).click();
  return page;
}

/** The questions' cards, in the order they were asked. */
const cards = (page: Page) =>
  page.locator("figure").filter({
    hasText: new RegExp(QUESTIONS.map(({ args }) => args.title).join("|")),
  });

async function notAnswered(page: Page, count: number) {
  await expectSettled(() => cards(page).count()).toBe(count);
  for (let at = 0; at < count; at += 1) {
    const card = cards(page).nth(at);
    await expectSettled(() => card.innerText()).toContain("Not answered");
    await expectSettled(() => card.getByRole("button").count()).toBe(0);
    await expectSettled(() => card.innerText()).not.toMatch(
      /Sending…|Submitted|Waiting on you/,
    );
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
}

describe.skipIf(!asked)("a question its Bot refused", () => {
  for (const engine of engines) {
    for (const theme of ["light", "dark"])
      for (const width of [1280, 390])
        test(`says it wasn't answered, after a reload too, in ${engine}, ${theme}, ${width}px`, async () => {
          refuses = "at once";
          const page = await sent(engine, theme, width);
          try {
            for (const load of ["refused", "reloaded"]) {
              if (load === "reloaded") await page.reload();
              await cards(page).nth(2).waitFor({ timeout: 15_000 });
              await shoot(
                page,
                shots,
                `question-${load}-${engine}-${theme}-${width}`,
              );
              await notAnswered(page, 3);
            }
          } finally {
            await page.close();
          }
        }, 90_000);

    test(`says the Bot didn't take an answer it refused, in ${engine}`, async () => {
      refuses = "once answered";
      const page = await sent(engine, "light", 1280);
      try {
        await cards(page)
          .first()
          .getByRole("button", { name: "Refund" })
          .click({ timeout: 15_000 });
        await expectSettled(() => runs).toBe(2);
        await shoot(page, shots, `question-late-${engine}-light-1280`);
        await notAnswered(page, 1);
      } finally {
        await page.close();
      }
    }, 90_000);
  }
});
