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
  sendable,
  shoot,
  startConversationServer,
  styleConversation,
  typed,
} from "./conversation-browser-scene";
import { problem } from "./conversations-api";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(180_000);

/**
 * A SEND THAT FAILS READS THE SAME WHICHEVER WAY IT TRAVELS, IN A REAL BROWSER.
 *
 * FOUND ON ONE COMPUTER: the runtime there streams each run on its own request (`sse`), and a run it
 * refused said "HTTP 503" with no Try again, where Cloud, whose runs go through the gateway, says the
 * message wasn't sent and offers Try again with the words kept. Every way a send can take reaches the
 * one not-sent path: the sentence as an alert, the words kept, Try again sending them once under the
 * message's first id, and never a raw status on screen. A turn that never began offers Try again
 * unless its failure says sending again can't go (its code, or `retryable: false`).
 *
 * - On one computer: the runtime refusing the run (503), and the run's request lost on the way.
 * - Cloud, the same refusal, said as one computer now says it.
 * - A connected Bot nobody answers at: a stock AG-UI agent, which knows nothing of OpenBot, down; the
 *   server ends the run with its sentence and no code, before it began.
 * - A Bot no longer shared with the person: no Try again, which could only fail the same way.
 * - A subthread's message that adds a Bot, taken by the server and its answer lost: it was sent, and
 *   is settled by its id against the conversation, so nothing says it wasn't and nothing sends it twice.
 * - A group's message the server refuses, on the real group screen: the same notice and Try again.
 *
 * The real conversation (`ChannelChat`) against the server in `conversation-browser-scene.ts`.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/send-fails-every-transport-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each notice is saved, light and dark, at a laptop's width and a phone's,
 * on one computer and on Cloud.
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
const ADD = `POST ${ORGANIZATION}/conversations/${CONVERSATION}/bots`;
const MESSAGE = `POST ${ORGANIZATION}/conversations/${CONVERSATION}/messages`;
const MESSAGES = `GET ${ORGANIZATION}/conversations/${CONVERSATION}/messages`;
/** A group of two Bots, on the real group screen (the fixture's `GroupScreen`). */
const GROUP = "launch-group";
const GROUP_PATH = `${ORGANIZATION}/conversations/${GROUP}`;
const GROUP_MESSAGE = `POST ${GROUP_PATH}/messages`;
/**
 * What OpenBot's server ends a connected Bot's run with when nothing answers at its address
 * (`sayingWhenUnreachable`): its sentence, no code, before any RUN_STARTED.
 */
const NOBODY_THERE =
  "Couldn't reach General Assistant. Check that it's running and that its address on its Setup page is right, then try again.";
/** A status as a raw answer words it: never on screen. */
const RAW_STATUS = /HTTP \d{3}/;

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

type Said = { id?: string; role: string; content?: unknown };
const lastSaid = (body: { messages?: Said[] } | null | undefined) =>
  body?.messages?.filter((message) => message.role === "user").at(-1);
const wordsOf = (said: Said | undefined) =>
  typeof said?.content === "string"
    ? said.content
    : JSON.stringify(said?.content ?? "");

/**
 * How the runs asked for from here on go: refused by the runtime (503, as a server that is down
 * answers), ended by the server for a connected Bot nobody answers at, refused for a Bot the runtime
 * has none of (404, as it answers a Bot no longer the person's), or as the scene runs them.
 */
let runs: "refused" | "nobody-there" | "no-such-agent" | "run" = "run";
/** The id of the person's message in each run that failed here. */
let failedIds: (string | undefined)[] = [];
/** Whether a run has been asked for: from then on the Bot reads as gone, where `botGone`. */
let runAsked = false;
/** The Bot is no longer shared with the person: reading it answers 404 BOT_NOT_FOUND. */
let botGone = false;
/** The server takes the subthread's message and the answer to it is lost (500). */
let answerLost = false;
/** Every write the app made, and the reads this test watches, by method and path, in order. */
let writes: string[] = [];
/** The messages the subthread holds, as the server took them. */
let held: { id: string; text: string }[] = [];
/** The group refuses the messages sent to it (503, as a server that is down answers), or takes them. */
let groupRefuses = false;
/** Each message sent to the group, refused or taken, in order; and the ones it holds. */
let groupPosts: { id: string; text: string }[] = [];
let groupHeld: { id: string; text: string }[] = [];

/** The group's reads and its messages, as the server answers them. */
async function theGroup(
  request: Request,
  path: string,
): Promise<Response | undefined> {
  if (!path.startsWith(GROUP_PATH)) return undefined;
  const call = `${request.method} ${path}`;
  if (call === GROUP_MESSAGE) {
    const { id, text } = (await request.json()) as { id: string; text: string };
    groupPosts.push({ id, text });
    if (groupRefuses) return problem(503, "The service is unavailable.");
    groupHeld.push({ id, text });
    return json({ id, queued: true }, 202);
  }
  if (path === `${GROUP_PATH}/members`)
    return json({
      members: [LEAD, KNOWLEDGE].map((bot) => ({
        kind: "bot",
        id: bot.id,
        name: bot.name,
        avatarSeed: bot.avatarSeed,
      })),
      nextCursor: null,
    });
  if (path === `${GROUP_PATH}/messages`)
    return json({
      messages: groupHeld
        .map(({ id, text }) => ({
          id,
          role: "person",
          personId: "sam",
          botId: null,
          text,
          status: "completed",
          createdAt: new Date().toISOString(),
        }))
        .reverse(),
      nextCursor: null,
    });
  if (path === `${GROUP_PATH}/waits`)
    return json({ waits: [], nextCursor: null });
  return undefined;
}

async function everyTransport(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  const call = `${request.method} ${path}`;
  const group = await theGroup(request, path);
  if (group) return group;
  if (path.startsWith(ORGANIZATION) && request.method !== "GET")
    writes.push(call);
  if (path.endsWith("/run")) {
    runAsked = true;
    if (runs === "run") return undefined;
    const input = (await request.json()) as {
      threadId?: string;
      runId?: string;
      messages?: Said[];
    };
    failedIds.push(lastSaid(input)?.id);
    if (runs === "refused") return problem(503, "The service is unavailable.");
    if (runs === "no-such-agent")
      // The runtime's own answer for an agent that is not among the caller's.
      return json(
        {
          error: "Agent not found",
          message: `Agent '${BOT_ID}' does not exist`,
        },
        404,
      );
    return new Response(
      `data: ${JSON.stringify({
        type: "RUN_ERROR",
        message: NOBODY_THERE,
        threadId: input.threadId,
        runId: input.runId,
      })}\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  }
  if (path === `${ORGANIZATION}/bots/${BOT_ID}` && botGone && runAsked)
    return problem(404, "Couldn't find that Bot.", "BOT_NOT_FOUND");
  if (call === ADD) return new Response(null, { status: 204 });
  if (call === MESSAGE) {
    const { id, text } = (await request.json()) as {
      id: string;
      text: string;
    };
    held.push({ id, text });
    return answerLost
      ? problem(500, "Something went wrong.")
      : json({ id, queued: true }, 202);
  }
  if (call === MESSAGES && held.length > 0) {
    writes.push(call);
    return json({
      messages: held
        .map(({ id, text }) => ({
          id,
          role: "person",
          personId: "sam",
          botId: null,
          text,
          status: "queued",
          createdAt: new Date().toISOString(),
        }))
        .reverse(),
      nextCursor: null,
    });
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
    also: everyTransport,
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
  server?.streamed(null);
  runs = "run";
  failedIds = [];
  runAsked = false;
  botGone = false;
  answerLost = false;
  writes = [];
  held = [];
  groupRefuses = false;
  groupPosts = [];
  groupHeld = [];
});

const LAPTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

/** On one computer the runtime streams each run on its own request; on Cloud, through the gateway. */
function runsOver(how: "one computer" | "Cloud") {
  server.streamed(how === "one computer" ? Promise.resolve() : null);
}

async function open(
  engine: string,
  {
    window = LAPTOP,
    theme = "light",
    at = `/channel/${CONVERSATION}`,
  }: {
    window?: { width: number; height: number };
    theme?: "light" | "dark";
    /** The screen opened: the subthread's conversation, or the group's. */
    at?: string;
  } = {},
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
  await page.goto(`${server.origin}${at}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor({ timeout: 30_000 });
  return page;
}

async function send(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.type(text);
  await sendable(page);
  await page.locator('[data-slot="composer-send"]').click();
}

/** The notice that says how the turn ended. */
const notice = (page: Page) =>
  page.getByRole("group", { name: "How the turn ended" });

/** Whether the page says a status as a raw answer words it, anywhere. */
const rawStatusShown = async (page: Page) =>
  RAW_STATUS.test(await page.evaluate(() => document.body.innerText));

/** The runs that went through and were answered, whose person's last words begin with `words`. */
const ranWith = (words: string) =>
  server
    .scene()
    .posted.filter((run) =>
      wordsOf(lastSaid(run as { messages?: Said[] })).startsWith(words),
    );

/**
 * The send failed and is said: the sentence as an alert, no raw status anywhere, Try again, the words
 * back in the box. Then, the runs going through again, Try again sends them once under the id the
 * failed run carried, and the box is empty. The alert's words are returned.
 */
async function notSentThenSentOnce(page: Page, words: string) {
  await expectSettled(() => failedIds.length).toBe(1);
  const row = notice(page);
  const alert = row.getByRole("alert");
  await alert.waitFor({ timeout: 30_000 });
  const again = row.getByRole("button", { name: "Try again" });
  await again.waitFor({ timeout: 30_000 });
  await expectSettled(async () => (await typed(page)).trim()).toBe(words);
  // at once: the notice is drawn whole; nothing on the page says a raw status.
  expect(await rawStatusShown(page)).toBe(false);
  const said = (await alert.innerText()).trim();
  expect(ranWith(words)).toHaveLength(0);
  runs = "run";
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await again.click();
  await expectSettled(() => ranWith(words).length).toBe(1);
  expect(failedIds[0]).toBeString();
  expect(
    ranWith(words).map((run) => lastSaid(run as { messages?: Said[] })?.id),
  ).toEqual([failedIds[0]]);
  await expectSettled(() => again.count()).toBe(0);
  await expectSettled(async () => (await typed(page)).trim()).toBe("");
  expect(ranWith(words)).toHaveLength(1);
  expect(failedIds).toHaveLength(1);
  return said;
}

describe.skipIf(!asked)("a send that fails, whichever way it travels", () => {
  for (const engine of engines) {
    test(`on one computer, a run the runtime refuses reads as Cloud's does: said, the words kept, no raw status, and Try again sends it once under its first id, in ${engine}`, async () => {
      runsOver("Cloud");
      runs = "refused";
      const cloud = await open(engine);
      await send(cloud, "the cloud send");
      const onCloud = await notSentThenSentOnce(cloud, "the cloud send");
      await cloud.close();

      failedIds = [];
      runsOver("one computer");
      runs = "refused";
      const page = await open(engine);
      await send(page, "the one computer send");
      const onOneComputer = await notSentThenSentOnce(
        page,
        "the one computer send",
      );
      expect(onOneComputer).toBe(onCloud);
    });

    test(`on one computer, a run whose request never got an answer: said, the words kept, no raw status, and Try again sends it once under its first id, in ${engine}`, async () => {
      runsOver("one computer");
      const page = await open(engine);
      // The request is lost on the way, as when the runtime is gone: the browser's own fetch fails.
      await page.route("**/agent/*/run", async (route) => {
        failedIds.push(
          lastSaid(route.request().postDataJSON() as { messages?: Said[] })?.id,
        );
        await route.abort("failed");
      });
      await send(page, "the lost request");
      await notSentThenSentOnce(page, "the lost request");
    });

    test(`a connected Bot nobody answers at (a stock AG-UI agent, down): the server's sentence, no raw status, and Try again sends it once under its first id, in ${engine}`, async () => {
      runsOver("one computer");
      runs = "nobody-there";
      const page = await open(engine);
      await send(page, "ask the stock agent");
      const said = await notSentThenSentOnce(page, "ask the stock agent");
      expect(said).toBe(NOBODY_THERE);
    });

    test(`a Bot no longer shared with the person: said, no Try again, no raw status, the words kept, in ${engine}`, async () => {
      runsOver("one computer");
      runs = "no-such-agent";
      botGone = true;
      const page = await open(engine);
      await send(page, "ask the gone Bot");
      await expectSettled(() => failedIds.length).toBe(1);
      const row = notice(page);
      await row.getByRole("alert").waitFor({ timeout: 30_000 });
      await row.getByRole("button", { name: "Dismiss" }).waitFor();
      // at once: the notice is drawn whole, its controls with it; Try again is not one of them.
      expect(await row.getByRole("button", { name: "Try again" }).count()).toBe(
        0,
      );
      expect(await rawStatusShown(page)).toBe(false);
      await expectSettled(async () => (await typed(page)).trim()).toBe(
        "ask the gone Bot",
      );
      expect(failedIds).toHaveLength(1);
    });

    test(`a subthread's message that adds a Bot, taken by the server and its answer lost: sent, nothing said, the box empty, sent once, in ${engine}`, async () => {
      answerLost = true;
      const page = await open(engine);
      await box(page).click();
      await page.keyboard.type("@Know");
      await page.getByRole("option", { name: KNOWLEDGE.name }).click();
      await page.keyboard.type(" compare the three venues");
      await page.locator('[data-slot="composer-send"]').click();
      // Settled by its id against the conversation, which holds it: it was sent, and goes on.
      await expectSettled(() => new URL(page.url()).pathname).toBe(
        `/group/${CONVERSATION}`,
      );
      // Read to settle it (and again by the group screen it opens).
      expect(
        writes.filter((made) => made === MESSAGES).length,
      ).toBeGreaterThanOrEqual(1);
      expect(writes.filter((made) => made === ADD)).toHaveLength(1);
      expect(writes.filter((made) => made === MESSAGE)).toHaveLength(1);
      expect(held).toHaveLength(1);
      // Back in the subthread: its words were not handed back, and nothing says it wasn't sent.
      await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(page).waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      // at once: the box is drawn and settled above, with the conversation under it.
      expect(await notice(page).count()).toBe(0);
      // at once: as above, the settled box with the conversation under it.
      expect(
        await page.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(writes.filter((made) => made === MESSAGE)).toHaveLength(1);
    });

    /*
     * FOUND ON STAGING E2E (build 317): a group's send that failed said "Couldn't reach OpenBot..." as
     * red text over the box, with no notice and no Try again, on both engines. It reads as a
     * conversation with one Bot's does (lib/channels/unsent.ts).
     */
    test(`a group's message the server refuses: the notice, the words kept, no raw status, and Try again sends it once under its first id, in ${engine}`, async () => {
      groupRefuses = true;
      const page = await open(engine, { at: `/group/${GROUP}` });
      await send(page, "plan the offsite");
      await expectSettled(() => groupPosts.length).toBe(1);
      const row = notice(page);
      await row.getByRole("alert").waitFor({ timeout: 30_000 });
      const again = row.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(page)).trim()).toBe(
        "plan the offsite",
      );
      // at once: the notice is drawn whole; nothing on the page says a raw status.
      expect(await rawStatusShown(page)).toBe(false);
      await shoot(page, shots, `not-sent-group-laptop-light-${engine}`);

      groupRefuses = false;
      await again.click();
      await expectSettled(() => groupPosts.length).toBe(2);
      // The same message, under the id it first went under: never a second copy.
      expect(groupPosts[1]).toEqual(
        groupPosts[0] as { id: string; text: string },
      );
      await expectSettled(() => notice(page).count()).toBe(0);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      expect(groupHeld).toHaveLength(1);
    });

    /*
     * The notice as it is drawn on one computer and on Cloud, light and dark, laptop and phone: the
     * same row, the same sentence, Try again and Dismiss.
     */
    test(`the not-sent notice is drawn the same on one computer as on Cloud, light and dark, laptop and phone, in ${engine}`, async () => {
      for (const how of ["one computer", "Cloud"] as const)
        for (const [size, window] of [
          ["laptop", LAPTOP],
          ["phone", PHONE],
        ] as const)
          for (const theme of ["light", "dark"] as const) {
            failedIds = [];
            runsOver(how);
            runs = "refused";
            const page = await open(engine, { window, theme });
            await send(page, "the notice as drawn");
            const row = notice(page);
            await row.getByRole("button", { name: "Try again" }).waitFor({
              timeout: 30_000,
            });
            await styleConversation(page);
            await shoot(
              page,
              shots,
              `not-sent-${how === "Cloud" ? "cloud" : "one-computer"}-${size}-${theme}-${engine}`,
            );
            // at once: drawn and styled above.
            expect(await rawStatusShown(page)).toBe(false);
            await page.close();
          }
    });
  }
});
