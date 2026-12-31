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

setDefaultTimeout(90_000);

/**
 * A BOT'S MAIN CHAT, FROM THE TOP OF THE MESSAGE BOX DOWN, IN A REAL BROWSER.
 *
 * The design's order (its compose stack): the decision dock with what the Bot's work waits on, then
 * the message box, whose own top line, inside its frame, says what Send will do once a Bot is
 * tagged. Never the line above the dock or outside the box. In a main chat the box's @ offers the
 * person's other Bots, since a tag there starts a subthread with them. Drawn by the real conversation (`ChannelChat`), its dock and its box, with the app's
 * stylesheet, against a server that offers the redesign, main chats and requests.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/main-chat-dock-browser.test.tsx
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
const SALES = { ...LEAD, id: "sales", name: "Sales", packageBotId: null };

const at = new Date(Date.UTC(2026, 11, 31, 10, 0)).toISOString();
const WAITING = {
  id: "q-week",
  version: 1,
  kind: "question",
  state: "open",
  botId: BOT_ID,
  askingBotId: BOT_ID,
  conversationId: CONVERSATION,
  askedFor: "sam",
  canAnswer: true,
  answeredIn: "here",
  subject: "Which week counts as last week?",
  message: null,
  options: ["Mon to Sun", "The last 7 days"],
  raisedAt: at,
  updatedAt: at,
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  source: { kind: "question", id: "q-week" },
  job: null,
  later: null,
  receipt: null,
};

const json = (body: unknown) =>
  Response.json(body, { headers: { "cache-control": "private, no-store" } });

/** The redesign, main chats and requests on; two Bots to tag; one request waiting. */
async function mainChatServer(request: Request): Promise<Response | undefined> {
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
    return json({ bots: [LEAD, SALES], nextCursor: null });
  if (path === `${ORGANIZATION}/bots/${SALES.id}`) return json({ bot: SALES });
  if (path === `${ORGANIZATION}/people/me/requests`)
    return json({
      requests: [WAITING],
      counts: { open: 1, later: 0 },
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
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "main-chat-dock.fixture.tsx",
    also: mainChatServer,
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

/** Top, bottom and width of the first element a selector finds, in the page's pixels. */
const edges = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, width: rect.width };
    });

describe.skipIf(!asked)("a Bot's main chat, above the message box", () => {
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`the dock, then the line that says what Send will do, then the box, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          const page = await open(engine, window, theme);
          const dock = page.getByRole("region", { name: "Pending requests" });
          await dock.waitFor({ timeout: 20_000 });
          await box(page).click();
          await page.keyboard.type("@Sal");
          await page.getByRole("option", { name: SALES.name }).click();
          await page.keyboard.type("Draft the renewal note.");
          const scope = page.locator('[data-slot="send-scope"]');
          await scope.waitFor();
          await styleConversation(page);

          const docked = await dock.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom };
          });
          const frame = await edges(page, '[data-slot="composer"]');
          const line = await edges(page, '[data-slot="send-scope"]');
          const words = await edges(page, '[data-slot="send-scope"] .truncate');
          const typing = await edges(
            page,
            '[contenteditable="true"][aria-label="Message"]',
          );
          // The dock, then the box; inside the box, its scope line above the words typed.
          expect(docked.bottom).toBeLessThanOrEqual(frame.top + 0.5);
          expect(frame.top).toBeLessThanOrEqual(line.top);
          expect(line.bottom).toBeLessThanOrEqual(typing.top + 0.5);
          // The line's words are there to read, not squeezed out.
          expect(words.width).toBeGreaterThan(80);
          await shoot(page, shots, `main-chat-dock-${size}-${theme}-${engine}`);
          await page.close();
        }
      });
});

/*
 * The design's `mainHistory`: a main chat with no turns starts with the Bot's first view
 * (`firstView`): its orb, its name, what it does, and its starter, "Work with another Bot" and "Open
 * computer". The orb's wrapper is where New Bot's orb lands when a Bot is made.
 */
describe.skipIf(!asked)("a Bot's empty main chat", () => {
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`opens on the Bot's first view, whose rows start the work, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          // Each pass starts on an empty chat: the last one's starter was sent.
          server.reset();
          const page = await open(engine, window, theme);
          const greeting = page.locator(".first-greeting");
          await greeting
            .getByRole("heading", { name: LEAD.name })
            .waitFor({ timeout: 20_000 });
          await expectSettled(() =>
            greeting.locator(".first-greeting-orb").count(),
          ).toBe(1);
          // In the transcript, above the box.
          const top = await edges(page, ".first-greeting");
          const frame = await edges(page, '[data-slot="composer"]');
          expect(top.bottom).toBeLessThanOrEqual(frame.top);
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `main-chat-first-view-${size}-${theme}-${engine}`,
          );
          if (theme === "dark") {
            await page.close();
            continue;
          }

          // "Work with another Bot" starts an @ in the box, which offers the person's other Bots.
          await greeting
            .getByRole("button", { name: "Work with another Bot" })
            .click();
          await page
            .getByRole("option", { name: SALES.name })
            .waitFor({ timeout: 20_000 });
          await page.keyboard.press("Escape");
          await page.keyboard.press("Backspace");

          // The starter sends as the first message, and the first view gives way to the chat.
          await greeting
            .locator(".first-greeting-rows > button")
            .first()
            .click();
          await page.getByText("On it.").waitFor({ timeout: 20_000 });
          await expectSettled(() => greeting.count()).toBe(0);
          await page.close();
        }
      });
});
