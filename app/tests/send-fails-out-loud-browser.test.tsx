import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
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
  typed,
} from "./conversation-browser-scene";
import { problem } from "./conversations-api";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * NO STEP OF A SEND FAILS WITHOUT A WORD, IN A REAL BROWSER.
 *
 * FOUND ON STAGING: in a subthread, a message that tags a Bot not there first adds the Bot, then goes
 * to it. The add was refused (404) and the message just sat back in the box, with nothing said. Now
 * every step of a send that fails says the message wasn't sent, with Try again, the words back in the
 * box, as Claude and ChatGPT say a message that failed and keep it to send again; and Try again runs
 * only the steps that did not happen, under the message's first id.
 *
 * Each step is made to fail in turn: adding the Bot, then the message itself. (The run and the join
 * failing are message-kept-until-sent-browser.test.tsx's.) The real conversation (`ChannelChat`) in a
 * subthread, with its box and @ list, against the server in `conversation-browser-scene.ts`.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/send-fails-out-loud-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved.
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
const WORDS = "compare the three venues";
const ADD = `POST ${ORGANIZATION}/conversations/${CONVERSATION}/bots`;
const MESSAGE = `POST ${ORGANIZATION}/conversations/${CONVERSATION}/messages`;

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** Every write the app made, by method and path, in order. */
let writes: string[] = [];
/** The ids the message went under, one per time it was posted. */
let messageIds: string[] = [];
/** The steps that fail from here on. */
let failing = new Set<"add" | "message">();

async function subthreadServer(
  request: Request,
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  const write = `${request.method} ${path}`;
  if (request.method !== "GET" && path.startsWith(ORGANIZATION))
    writes.push(write);
  if (write === ADD)
    return failing.has("add")
      ? // As staging answered: an old one-Bot conversation takes no second Bot.
        problem(404, "Not found.")
      : new Response(null, { status: 204 });
  if (write === MESSAGE) {
    messageIds.push(((await request.json()) as { id: string }).id);
    return failing.has("message")
      ? problem(500, "Something went wrong.")
      : json({ id: messageIds.at(-1), queued: true }, 202);
  }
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
  if (path.endsWith("/files")) return json({ items: [], nextCursor: null });
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "send-fails-out-loud.fixture.tsx",
    also: subthreadServer,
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

beforeEach(() => {
  server?.reset();
  writes = [];
  messageIds = [];
  failing = new Set();
});

async function openSubthread(engine: string): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor({ timeout: 30_000 });
  return page;
}

/** Tag Knowledge, who is not in the subthread, and send. */
async function tagAndSend(page: Page) {
  await box(page).click();
  await page.keyboard.type("@Know");
  await page.getByRole("option", { name: KNOWLEDGE.name }).click();
  await page.keyboard.type(` ${WORDS}`);
  await page.locator('[data-slot="composer-send"]').click();
}

const count = (write: string) => writes.filter((made) => made === write).length;

describe.skipIf(!asked)("a send whose step fails says so", () => {
  for (const engine of engines) {
    test(`adding the Bot is refused: said, the words kept, and Try again adds it and sends once, in ${engine}`, async () => {
      failing = new Set(["add"]);
      const page = await openSubthread(engine);
      await tagAndSend(page);

      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 20_000 });
      await expectSettled(async () => (await typed(page)).includes(WORDS)).toBe(
        true,
      );
      expect(count(ADD)).toBe(1);
      expect(count(MESSAGE)).toBe(0);
      await styleConversation(page);
      await shoot(page, shots, `send-fails-add-${engine}`);

      failing = new Set();
      await again.click();
      await expectSettled(() => new URL(page.url()).pathname).toBe(
        `/group/${CONVERSATION}`,
      );
      expect(count(ADD)).toBe(2);
      expect(count(MESSAGE)).toBe(1);
    });

    test(`the message itself fails: said, the words kept, and Try again sends it once under its first id without adding the Bot again, in ${engine}`, async () => {
      failing = new Set(["message"]);
      const page = await openSubthread(engine);
      await tagAndSend(page);

      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 20_000 });
      await expectSettled(async () => (await typed(page)).includes(WORDS)).toBe(
        true,
      );
      expect(count(ADD)).toBe(1);
      expect(count(MESSAGE)).toBe(1);
      await styleConversation(page);
      await shoot(page, shots, `send-fails-message-${engine}`);

      failing = new Set();
      await again.click();
      await expectSettled(() => new URL(page.url()).pathname).toBe(
        `/group/${CONVERSATION}`,
      );
      // The Bot was added the first time: only the message goes again, as itself.
      expect(count(ADD)).toBe(1);
      expect(count(MESSAGE)).toBe(2);
      expect(messageIds[1]).toBe(messageIds[0]);
    });
  }
});
