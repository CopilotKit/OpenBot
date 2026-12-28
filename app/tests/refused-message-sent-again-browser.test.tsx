import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, BrowserType, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT_ID,
  CONVERSATION,
  type ConversationServer,
  sendable,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { test } from "./renderer-crash";

/**
 * A MESSAGE REFUSED BECAUSE ITS AI STOPPED IS SENT AGAIN WITH ONE PRESS, WHOLE, AND ONCE.
 *
 * It had to be typed again, its file attached again. Now the card that says the AI works again sends
 * the message itself: the same id, words, skill and file, to the same Bot. By its id the server knows
 * a second copy, from another tab, and refuses it as a busy conversation (409); this page then never
 * queues it, and shows the answer the first copy got.
 *
 * The real conversation with the app's runtime client in Intelligence mode, as OpenBot Cloud runs it,
 * against the server in `conversation-browser-scene.ts`, which refuses the first run as the server's
 * run gate does.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/refused-message-sent-again-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> the card is saved as sent-again-<state>-<engine>-<width>-<theme>.png.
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

const ORGANIZATION = "/api/v2/organizations/default";
const TASK = "/summarize the launch plan for the team";
const ANSWER = "The plan ships in March, with two open risks.";
const DETAIL =
  "OpenAI says this account is out of credit or over its spending limit. Add credit or raise the limit, then check again.";
const PROBLEM = { code: "out-of-credit", detail: DETAIL };

type Said = { id: string; role: string; content?: unknown };

let outOfCredit = true;
/** How a run sent once the AI works again is answered, where the scene doesn't answer it. */
let then: (() => Response) | undefined;
/** The person's message of each run that reached the server, refused ones included. */
let sent: Said[] = [];
/** Each run's address and what went with it beside the messages. */
let went: { path: string; props: unknown }[] = [];
let refusedTurns: unknown[] = [];

const problem = (status: number, code: string, detail: string) =>
  Response.json(
    {
      type: `https://open.bot/errors/${code.toLowerCase().replaceAll("_", "-")}`,
      title: detail,
      status,
      code,
      detail,
      error: detail,
    },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const connection = () => ({
  id: "openai",
  provider: "openai",
  login: "api-key",
  model: null,
  endpointHost: null,
  isDefault: true,
  ready: !outOfCredit,
  problem: outOfCredit ? PROBLEM : null,
  connectedAt: "2026-12-09T09:00:00.000Z",
});

async function also(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/run")) {
    const run = (await request.json()) as {
      threadId: string;
      messages: Said[];
      forwardedProps?: Record<string, unknown>;
    };
    const said = run.messages.at(-1) as Said;
    sent.push(said);
    // Each request has an id of its own.
    const { __copilotkitRequestId: _, ...props } = run.forwardedProps ?? {};
    went.push({ path, props });
    if (!outOfCredit) return then?.();
    refusedTurns = [
      {
        id: "refused-1",
        botId: BOT_ID,
        threadId: run.threadId,
        afterMessageId: null,
        afterMessageIds: [],
        message: { id: said.id, text: TASK },
        initiator: "person",
        code: "AI_CONNECTION_STOPPED",
        detail: DETAIL,
        model: null,
        createdAt: new Date().toISOString(),
      },
    ];
    return problem(403, "AI_CONNECTION_STOPPED", DETAIL);
  }
  if (path.endsWith("/refused-turns"))
    return Response.json({ refusedTurns, nextCursor: null });
  if (path === `${ORGANIZATION}/model-catalogue`)
    return Response.json({
      provider: "openai",
      source: "openai",
      exposure: "all",
      default: "gpt-6.2-sol",
      models: [{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol", vendor: "openai" }],
      choosable: true,
      connections: [
        {
          ...connection(),
          owner: "personal",
          source: "openai",
          default: "gpt-6.2-sol",
          models: [
            { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", vendor: "openai" },
          ],
          listed: true,
        },
      ],
    });
  if (path.startsWith(`${ORGANIZATION}/people/me/model-choices/`))
    return Response.json({
      model: null,
      effort: null,
      connection: null,
      stopped: outOfCredit ? { connection: "openai", problem: PROBLEM } : null,
    });
  if (path.endsWith("/ai-connections/openai/check")) {
    outOfCredit = false;
    return Response.json(connection());
  }
  return undefined;
}

let server: ConversationServer;
const browsers = new Map<string, Browser>();

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({ answer: ANSWER, also });
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

beforeEach(() => {
  server?.reset();
  outOfCredit = true;
  then = undefined;
  sent = [];
  went = [];
  refusedTurns = [];
});

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

/** The conversation, with a message and its file sent and refused. */
async function refused(
  engine: string,
  width = 1280,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 800 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  const message = page.getByRole("textbox", { name: "Message" });
  await message.waitFor({ timeout: 15_000 });
  await styleConversation(page);
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "plan.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Launch in March."),
    });
  await page.getByLabel("Remove plan.txt").waitFor();
  await message.click();
  await page.keyboard.type(TASK);
  await sendable(page);
  await button(page, "Send message").click();
  await button(page, "Check again").waitFor({ timeout: 15_000 });
  return page;
}

describe.skipIf(!asked)("a message refused because its AI stopped", () => {
  for (const engine of engines) {
    for (const width of [1280, 390])
      for (const theme of ["light", "dark"] as const)
        test(`goes again whole with one press, once, in ${engine}, ${width}px, ${theme}`, async () => {
          const page = await refused(engine, width, theme);
          try {
            const name = (state: string) =>
              `sent-again-${state}-${engine}-${width}-${theme}`;
            await shoot(page, shots, name("stopped"));
            await button(page, "Check again").click();
            await page.getByText("Working again.").waitFor();
            await styleConversation(page);
            await shoot(page, shots, name("working"));
            await button(page, "Send again").dblclick();
            await page.getByText(ANSWER).waitFor({ timeout: 15_000 });
            await shoot(page, shots, name("answered"));
            // Refused once, run once: the very same message, to the same Bot, with all it had.
            expect(sent).toHaveLength(2);
            expect(sent[1]).toEqual(sent[0] as Said);
            expect(JSON.stringify(sent[1])).toContain("plan.txt");
            expect(JSON.stringify(sent[1])).toContain(TASK);
            expect(went[1]).toEqual(went[0] as (typeof went)[number]);
            await expectSettled(() => button(page, "Send again").count()).toBe(
              0,
            );
            // Answered now, so nothing says it was refused.
            await expectSettled(() => page.getByText(DETAIL).count()).toBe(0);
            await expectSettled(() =>
              page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            ).toBe(true);
            // Nor once opened again, though the server still keeps that it was refused.
            await page.reload();
            await page.getByText(ANSWER).waitFor({ timeout: 15_000 });
            expect(refusedTurns).toHaveLength(1);
            await expectSettled(() => page.getByText(DETAIL).count()).toBe(0);
          } finally {
            await page.close();
          }
        }, 120_000);

    test(`still goes whole after the fix was made on another page, in ${engine}`, async () => {
      const page = await refused(engine);
      try {
        // To another page of the app, where the fix is made, and back.
        await page.evaluate(() => history.pushState({}, "", "/settings"));
        await button(page, "Check again").waitFor({ state: "detached" });
        outOfCredit = false;
        await page.goBack();
        await button(page, "Send again").click({ timeout: 15_000 });
        await page.getByText(ANSWER).waitFor({ timeout: 15_000 });
        expect(sent).toHaveLength(2);
        expect(sent[1]).toEqual(sent[0] as Said);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`nothing of it is left in the browser's storage, and a new page doesn't offer it, in ${engine}`, async () => {
      const page = await refused(engine);
      try {
        const kept = () =>
          page.evaluate(() =>
            JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
          );
        await expectSettled(kept).not.toContain(TASK);
        await expectSettled(kept).not.toContain("plan.txt");
        // Signing out, or another person signing in, loads a new page.
        await page.reload();
        await button(page, "Check again").click();
        await page.getByText("Working again.").waitFor();
        await expectSettled(() => button(page, "Send again").count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`already sent from another tab: refused, never queued, and its answer shown, in ${engine}`, async () => {
      const page = await refused(engine);
      try {
        await button(page, "Check again").click();
        then = () => {
          // The other tab's copy ran, and the thread holds it with its answer.
          server.scene().stored = [
            sent[0],
            { id: "answer", role: "assistant", content: ANSWER },
          ];
          return problem(409, "CONFLICT", "This message was already sent.");
        };
        await button(page, "Send again").click();
        await page.getByText(ANSWER).waitFor({ timeout: 15_000 });
        await expectSettled(() => button(page, "Send again").count()).toBe(0);
        expect(sent).toHaveLength(2);
        await expectSettled(() =>
          page.locator("[aria-label^='Remove queued message']").count(),
        ).toBe(0);
      } finally {
        await page.close();
      }
    }, 120_000);

    test(`fails on the way: its words and its file are put back to send, in ${engine}`, async () => {
      const page = await refused(engine);
      try {
        await button(page, "Check again").click();
        then = () => Response.json({ error: "unavailable" }, { status: 503 });
        await button(page, "Send again").click();
        const waiting = page.locator("[data-slot='message']").filter({
          has: page.locator("[aria-label^='Remove queued message']"),
        });
        await waiting.waitFor({ timeout: 15_000 });
        await expectSettled(() => waiting.innerText()).toContain("plan.txt");
        expect(server.scene().removals).toEqual([]);
      } finally {
        await page.close();
      }
    }, 120_000);
  }
});
