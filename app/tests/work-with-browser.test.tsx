import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { botTag } from "@/lib/shared-conversations/mention-parts";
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

setDefaultTimeout(90_000);

/**
 * "WORK WITH @KNOWLEDGE TO CHECK ..." IN A BOT'S MAIN CHAT, IN A REAL BROWSER.
 *
 * FOUND IN THE END-TO-END RUN: typed in General Assistant's main chat, the message started a group
 * with Knowledge and took the person there; only Knowledge answered, the main chat heard nothing, and
 * the group was titled with the person's own words. The design keeps the person in the main chat:
 * the message is General Assistant's, which says in a line that it will check with Knowledge and
 * report back, and hands the work to Knowledge as a task it drives, drawn as one slim row with both
 * Bots' orbs and a short title of its own (HANDOFF "Working with another Bot").
 *
 * The person picks Knowledge from the box's @ list, whose heading offers "Work with another Bot", and
 * sends. Drawn by the real conversation (`ChannelChat`), its box and the hand-off's renderer, against
 * a server whose run answers as the runtime does when the Bot calls `delegate` with `with`.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/work-with-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the screen, light and
 * dark, at a laptop's width and a phone's.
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
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};
const KNOWLEDGE = {
  ...LEAD,
  id: "knowledge",
  name: "Knowledge",
  packageBotId: null,
  avatarSeed: "knowledge",
};
const TITLE = "Enterprise pipeline impact";
const SAID = "I'll check with Knowledge and report back here.";
const TYPED = "to check the enterprise pipeline for slipped deals.";
const NOW = new Date(Date.UTC(2026, 11, 31, 10, 0)).toISOString();
const TASK = {
  id: "task-knowledge",
  botId: BOT_ID,
  conversationId: "c-task-knowledge",
  threadId: "t-task-knowledge",
  title: TITLE,
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: CONVERSATION,
  agent: null,
  status: "working",
  stopReason: null,
  failure: null,
  failedAt: null,
  stoppedAt: null,
  workingSince: NOW,
  tryingAgainAt: null,
  lastActivityAt: NOW,
  next: "Waiting for Knowledge to answer",
  resolvedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** Every write the app made, by method and path: no subthread, no group, no message elsewhere. */
let writes: string[] = [];

async function mainChatServer(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method !== "GET" && path.startsWith(ORGANIZATION))
    writes.push(`${request.method} ${path}`);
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
    return json({ bots: [LEAD, KNOWLEDGE], nextCursor: null });
  if (path === `${ORGANIZATION}/bots/${KNOWLEDGE.id}`)
    return json({ bot: KNOWLEDGE });
  if (path === `${ORGANIZATION}/tasks/${TASK.id}`) return json({ task: TASK });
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
  if (
    path === `${ORGANIZATION}/conversations` &&
    url.searchParams.has("subthreadsOf")
  )
    return json({ conversations: [], nextCursor: null });
  if (path.endsWith("/subthreads") && request.method === "POST")
    return json(
      {
        conversation: {
          id: "a-group",
          name: "New subthread",
          botIds: [BOT_ID, KNOWLEDGE.id],
          threadId: "t-group",
          active: true,
          lastMessageAt: null,
          originConversationId: CONVERSATION,
          driver: "person",
          tookOver: false,
          run: 0,
        },
      },
      201,
    );
  if (path.endsWith("/files")) return json({ items: [], nextCursor: null });
  // Knowledge's main chat, as a chip opens it.
  if (path === `${ORGANIZATION}/bots/${KNOWLEDGE.id}/main-conversation`)
    return json({
      conversation: {
        id: "knowledge-main",
        name: null,
        botIds: [KNOWLEDGE.id],
        threadId: "t-knowledge-main",
        active: true,
        lastMessageAt: null,
        originConversationId: null,
        main: true,
        driver: "person",
        tookOver: false,
        run: 0,
      },
      created: false,
    });
  return undefined;
}

/**
 * The run the Bot answers a "Work with" message with, as the runtime streams it: its one line, then
 * `delegate` naming Knowledge, and the server's answer to it.
 */
function handOff({ runId, person }: { runId: string; person: string }) {
  if (!person.includes("Work with")) return undefined;
  const lineId = `said-${runId}`;
  const callId = `delegate-${runId}`;
  const args = JSON.stringify({
    title: TITLE,
    brief: "Check the enterprise pipeline for deals that slipped.",
    with: KNOWLEDGE.name,
  });
  const result = JSON.stringify({
    taskId: TASK.id,
    channelId: TASK.conversationId,
    title: TITLE,
    with: { id: KNOWLEDGE.id, name: KNOWLEDGE.name },
    next: "The task asked Knowledge in its own thread.",
  });
  return {
    events: [
      { type: "TEXT_MESSAGE_START", messageId: lineId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: lineId, delta: SAID },
      { type: "TEXT_MESSAGE_END", messageId: lineId },
      {
        type: "TOOL_CALL_START",
        toolCallId: callId,
        toolCallName: "delegate",
        parentMessageId: lineId,
      },
      { type: "TOOL_CALL_ARGS", toolCallId: callId, delta: args },
      { type: "TOOL_CALL_END", toolCallId: callId },
      {
        type: "TOOL_CALL_RESULT",
        messageId: `result-${callId}`,
        toolCallId: callId,
        content: result,
        role: "tool",
      },
    ],
    stored: [
      {
        id: lineId,
        role: "assistant",
        content: SAID,
        toolCalls: [
          {
            id: callId,
            type: "function",
            function: { name: "delegate", arguments: args },
          },
        ],
      },
      {
        id: `result-${callId}`,
        role: "tool",
        toolCallId: callId,
        content: result,
      },
    ],
  };
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "work-with.fixture.tsx",
    also: mainChatServer,
    turn: handOff,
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

async function open(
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
  await box(page).waitFor();
  return page;
}

describe.skipIf(!asked)("working with another Bot from a main chat", () => {
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`the person stays, the Bot says it will check, and the hand-off row shows both Bots, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          server.reset();
          writes = [];
          const page = await open(engine, window, theme);
          await box(page).click();
          await page.keyboard.type("Work with ");
          await page.keyboard.type("@Know");
          await page.getByRole("option", { name: KNOWLEDGE.name }).click();
          // The selected Bot is an inline chip in the draft too. One short mention must
          // not be mistaken for a second line by the message box's wrap measurement.
          const picked = box(page).getByRole("button", {
            name: `@${KNOWLEDGE.name}`,
          });
          await styleConversation(page);
          await expectSettled(() => picked.locator(".bot-orb").count()).toBe(1);
          expect(
            await picked.evaluate((chip) => ({
              name: chip.textContent,
              height: chip.getBoundingClientRect().height,
              line: chip.closest("[contenteditable=true]")?.scrollHeight,
              editing:
                chip.closest("[contenteditable=true]") ===
                document.activeElement,
            })),
          ).toEqual({
            name: `@${KNOWLEDGE.name}`,
            height: 24,
            line: 24,
            editing: true,
          });
          await picked.click();
          await page.getByRole("option", { name: KNOWLEDGE.name }).click();
          // A person types their own space after the chip; the box keeps one (`spacedAfterChips`).
          await page.keyboard.type(` ${TYPED}`);
          // The line in the box says what Send does: the main chat's Bot works with Knowledge.
          const scope = page.locator('[data-slot="send-scope"]');
          await expectSettled(() => scope.innerText()).toContain(
            `Work with ${KNOWLEDGE.name}`,
          );
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `work-with-typed-${size}-${theme}-${engine}`,
          );

          await page.locator('[data-slot="composer-send"]').click();

          // The Bot's one line, in the main chat.
          await page.getByText(SAID).waitFor({ timeout: 20_000 });
          // The person's own bubble draws the tag as the chip it was in the box, with Knowledge's orb.
          const chip = page.locator(
            `[data-slot="mention-chip"][data-mention="${KNOWLEDGE.id}"]`,
          );
          await expectSettled(() => chip.count()).toBe(1);
          await expectSettled(() => chip.locator("svg").count()).toBe(1);
          // The hand-off row: the Bot's title, never the person's words, with both Bots' orbs.
          const row = page.locator('[data-slot="hand-row"]');
          await row.waitFor({ timeout: 20_000 });
          await expectSettled(() => row.getAttribute("data-title")).toBe(TITLE);
          await expectSettled(() =>
            row.locator('[data-slot="hand-row-orb"]').count(),
          ).toBe(2);
          // It leads into the task's thread, the one the Bot drives.
          await expectSettled(() =>
            row.locator('[data-slot="hand-row-link"]').getAttribute("href"),
          ).toBe(`/channel/${TASK.conversationId}`);

          // The person is still in the main chat: no group, no subthread, the message went here.
          await expectSettled(() => new URL(page.url()).pathname).toBe(
            `/channel/${CONVERSATION}`,
          );
          await expectSettled(() =>
            page.locator('[data-slot="group-screen"]').count(),
          ).toBe(0);
          expect(
            writes.filter((write) => write.includes("/subthreads")),
          ).toEqual([]);
          const sent = server.scene().runs.at(-1);
          expect(JSON.stringify(sent)).toContain("Work with");
          // Knowledge goes by its id, so the one picked is the one the server reaches, whatever it is called.
          expect(JSON.stringify(sent)).toContain(
            JSON.stringify(botTag(KNOWLEDGE)).slice(1, -1),
          );

          await styleConversation(page);
          await shoot(page, shots, `work-with-sent-${size}-${theme}-${engine}`);

          // The chip opens its Bot: the person's main chat with Knowledge.
          await chip.click();
          await expectSettled(() =>
            writes.filter((write) =>
              write.endsWith(`/bots/${KNOWLEDGE.id}/main-conversation`),
            ),
          ).toHaveLength(1);
          await page.close();
        }
      });
});
