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
import { drawnBox } from "./page-style";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(180_000);

/**
 * NO STEP OF A SEND FAILS WITHOUT A WORD, IN A REAL BROWSER.
 *
 * FOUND ON STAGING: in a subthread, a message that tags a Bot not there first adds the Bot, then goes
 * to it. The add was refused (404) and the message just sat back in the box, with nothing said. Now
 * every step of a send that fails says the message wasn't sent, with Try again, the words back in the
 * box, as Claude and ChatGPT say a message that failed and keep it to send again; and Try again runs
 * only the steps that did not happen, under the message's first id.
 *
 * A step the server refuses for good (`retryable: false`) is said by its code, without Try again,
 * which could only fail the same way, and with the way on that helps (lib/channels/send-refused.ts).
 *
 * Each step is made to fail in turn: adding the Bot (for now, then for good), then the message itself. (The run and the join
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
/**
 * The steps that fail from here on: for now (`add`: 503, marked retryable, as a server that is down
 * answers), or for good (`add-for-good`: 404 CONVERSATION_NOT_FOUND, not retryable, as the server
 * answers adding a Bot to a conversation that takes only its one).
 */
let failing = new Set<"add" | "add-for-good" | "message">();
/** The conversations the app started, as it asked for them. */
let started: Record<string, unknown>[] = [];
const STARTED = "started-conversation";

async function subthreadServer(
  request: Request,
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  const write = `${request.method} ${path}`;
  if (request.method !== "GET" && path.startsWith(ORGANIZATION))
    writes.push(write);
  if (write === ADD)
    return failing.has("add-for-good")
      ? // As staging answered: an old one-Bot conversation takes no second Bot.
        problem(
          404,
          "Couldn't find that conversation.",
          "CONVERSATION_NOT_FOUND",
        )
      : failing.has("add")
        ? problem(503, "The service is unavailable.")
        : new Response(null, { status: 204 });
  if (write === `POST ${ORGANIZATION}/conversations`) {
    started.push((await request.json()) as Record<string, unknown>);
    return json(
      {
        conversation: {
          id: STARTED,
          name: KNOWLEDGE.name,
          botIds: [KNOWLEDGE.id],
          threadId: "started-thread",
          active: true,
          lastMessageAt: new Date().toISOString(),
          work: [],
        },
      },
      201,
    );
  }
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
  started = [];
});

async function openSubthread(
  engine: string,
  {
    window = { width: 1280, height: 800 },
    theme = "light",
  }: {
    window?: { width: number; height: number };
    theme?: "light" | "dark";
  } = {},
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
    test(`adding the Bot fails for now (503, retryable): said, the words kept, and Try again adds it and sends once, in ${engine}`, async () => {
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

    /*
     * REFUSED FOR GOOD (`retryable: false`): Try again could only fail the same way, so it isn't
     * offered. The notice says why, the words stay in the box, and the one way on that helps is
     * offered in its place: a new conversation with the Bot the message was for, which opens with the
     * words as its first message, as ChatGPT offers "Start new chat" where a conversation can't go on.
     */
    test(`adding the Bot is refused for good (404 CONVERSATION_NOT_FOUND, not retryable): said, no Try again, the words kept, and a new conversation with the Bot carries them, in ${engine}`, async () => {
      failing = new Set(["add-for-good"]);
      const page = await openSubthread(engine);
      await tagAndSend(page);

      const row = page.getByRole("group", { name: "How the turn ended" });
      await row.getByRole("alert").waitFor({ timeout: 20_000 });
      const elsewhere = row.getByRole("button", {
        name: `Start a new conversation with ${KNOWLEDGE.name}`,
      });
      await elsewhere.waitFor({ timeout: 20_000 });
      // at once: the notice is drawn whole, its way on with it; Try again is not one of its ways.
      expect(
        await page.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      await expectSettled(async () => (await typed(page)).includes(WORDS)).toBe(
        true,
      );
      expect(count(ADD)).toBe(1);
      expect(count(MESSAGE)).toBe(0);
      await styleConversation(page);
      await shoot(page, shots, `send-refused-add-${engine}`);

      await elsewhere.click();
      await expectSettled(() => new URL(page.url()).pathname).toBe(
        `/channel/${STARTED}`,
      );
      expect(started.map((asked) => asked.botIds)).toEqual([[KNOWLEDGE.id]]);
      const first = page.locator('[data-slot="first-message"]');
      await first.waitFor({ timeout: 20_000 });
      await expectSettled(async () =>
        (await first.innerText()).includes(WORDS),
      ).toBe(true);
      // Nothing went to this conversation on the way.
      expect(count(ADD)).toBe(1);
      expect(count(MESSAGE)).toBe(0);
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

    /*
     * The refused notice as it is drawn, light and dark, on a laptop and a phone: its sentence, its
     * way on and Dismiss inside it, Dismiss on the icon's line.
     */
    test(`a send refused for good is drawn whole, light and dark, laptop and phone, in ${engine}`, async () => {
      for (const [size, window] of [
        ["laptop", { width: 1280, height: 800 }],
        ["phone", { width: 390, height: 844 }],
      ] as const)
        for (const theme of ["light", "dark"] as const) {
          writes = [];
          failing = new Set(["add-for-good"]);
          const page = await openSubthread(engine, { window, theme });
          await tagAndSend(page);
          const row = page.getByRole("group", { name: "How the turn ended" });
          const way = row.getByRole("button", {
            name: `Start a new conversation with ${KNOWLEDGE.name}`,
          });
          await way.waitFor({ timeout: 20_000 });
          await styleConversation(page);
          await shoot(page, shots, `send-refused-${size}-${theme}-${engine}`);
          await expectSettled(async () => {
            const whole = await drawnBox(row);
            const icon = await drawnBox(
              row.locator('[data-slot="item-media"]'),
            );
            const button = await drawnBox(way);
            const dismiss = await drawnBox(
              row.getByRole("button", { name: "Dismiss" }),
            );
            if (!whole || !icon || !button || !dismiss) return ["not drawn"];
            const inside = (part: typeof whole) =>
              part.x >= whole.x &&
              part.x + part.width <= whole.x + whole.width + 0.5 &&
              part.y + part.height <= whole.y + whole.height + 0.5;
            const broken: string[] = [];
            if (![icon, button, dismiss].every(inside))
              broken.push("a part outside the notice");
            if (
              !(
                dismiss.y < icon.y + icon.height &&
                icon.y < dismiss.y + dismiss.height
              )
            )
              broken.push("Dismiss not on the icon's line");
            return broken;
          }).toEqual([]);
          await page.close();
        }
    });
  }
});
