import { afterAll, beforeAll, beforeEach, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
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
  typed,
} from "./conversation-browser-scene";
import { test } from "./renderer-crash";
import { storedPage } from "./stored-thread";

/**
 * The server and the page of the tests of a message kept in the browser until the server has it
 * (message-kept-until-sent-, message-kept-tab-closed- and message-kept-past-first-page-browser): the
 * real conversation with the app's runtime client in Intelligence mode, as OpenBot Cloud runs it,
 * against the server in `conversation-browser-scene.ts`.
 */

const shots = process.env.OPENBOT_APP_SHOTS;

/** What the server does with the runs it is asked for, and what it has seen of them. As new for each test. */
const asNew = () => ({
  /** The runs the runtime is asked for from here on fail as a server that is down (503). */
  runsFail: false,
  /** Only the runs whose last words from the person are these fail so. */
  runsFailFor: null as string | null,
  /** The id of the person's message in each run that failed so. */
  failedIds: [] as (string | undefined)[],
  /**
   * The runs the runtime is asked for from here on keep the person's message, and then fail: the
   * server has it, as one whose page went while its request was out.
   */
  runsKeptThenFail: false,
  /**
   * The runs the runtime is asked for from here on are taken in and never started, as a request that
   * never reached it: nothing is stored and nothing answers until `letLostGo`, which answers the
   * page that asked (gone by then) with a failure.
   */
  runsLost: false,
  /** The id of the person's message in each run taken in so. */
  lostIds: [] as (string | undefined)[],
  lostAnswers: [] as (() => void)[],
  /** A run taken in and never started, once one is. */
  aRunLost: Promise.resolve(),
  /**
   * The server reads a long conversation a page at a time, as Intelligence pages it (`storedPage`), and
   * answers whether it holds one message by its id, as the API's list of a conversation's messages does
   * with `after` (refused with 400 for an id it doesn't hold).
   */
  paged: false,
  /** A server from before `after`: its list of a conversation's messages answers the newest page whatever `after` says. */
  ignoresAfter: false,
  /**
   * Each message sent to the group (`GROUP`), taken or not, and the ones it holds. A group's message
   * is its run here: `runsFail` refuses it (503) and `runsLost` takes it in and never answers it.
   */
  groupPosts: [] as { id: string; text: string }[],
  groupHeld: [] as { id: string; text: string }[],
});
export const does = asNew();

type Said = { id?: string; role: string; content?: unknown };

/** The person's last message in a run's body. */
const lastSaid = (body: { messages?: Said[] } | null | undefined) =>
  body?.messages?.filter((message) => message.role === "user").at(-1);

let runLost: () => void = () => {};
export const loseRuns = () => {
  does.runsLost = true;
  does.aRunLost = new Promise<void>((resolve) => {
    runLost = resolve;
  });
};
export const letLostGo = () => {
  does.runsLost = false;
  for (const answer of does.lostAnswers) answer();
  does.lostAnswers = [];
};

async function pagedAnswer(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  const organization = "/api/v2/organizations/default";
  if (path === `${organization}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      licenceStatus: false,
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      runPartsByReference: true,
      runStateByReference: true,
      runHistoryByReference: true,
    });
  const stored = server.scene().stored as Record<string, unknown>[];
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return Response.json(storedPage(stored, url.searchParams));
  if (path === `${organization}/conversations/${CONVERSATION}/messages`) {
    const after = url.searchParams.get("after");
    const ids = stored.map((message) => message.id);
    if (!does.ignoresAfter && after !== null && !ids.includes(after))
      return Response.json(
        {
          code: "INVALID_REQUEST",
          detail:
            "That message isn't in this conversation. Read it again without after.",
        },
        { status: 400 },
      );
    return Response.json({ messages: [], nextCursor: null });
  }
  return undefined;
}

/** A group of two Bots, on the real group screen (the page's `group/$channelId`). */
export const GROUP = "kept-group";
const GROUP_PATH = `/api/v2/organizations/default/conversations/${GROUP}`;
const unavailable = () =>
  Response.json({ detail: "The service is unavailable." }, { status: 503 });

/** The group's reads and its messages, as the server answers them. */
async function theGroup(request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith(GROUP_PATH)) return undefined;
  if (request.method === "POST" && path === `${GROUP_PATH}/messages`) {
    const { id, text } = (await request.json()) as { id: string; text: string };
    does.groupPosts.push({ id, text });
    if (does.runsLost) {
      does.lostIds.push(id);
      runLost();
      return new Promise<Response>((resolve) => {
        does.lostAnswers.push(() => resolve(unavailable()));
      });
    }
    if (does.runsFail) {
      does.failedIds.push(id);
      return unavailable();
    }
    does.groupHeld.push({ id, text });
    return Response.json({ id, queued: true }, { status: 202 });
  }
  if (path === `${GROUP_PATH}/members`)
    return Response.json({
      members: [
        { kind: "bot", id: BOT_ID, name: "General Assistant" },
        { kind: "bot", id: "knowledge", name: "Knowledge" },
      ],
      nextCursor: null,
    });
  if (path === `${GROUP_PATH}/messages`)
    return Response.json({
      // Newest first, as the API answers.
      messages: does.groupHeld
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
    return Response.json({ waits: [], nextCursor: null });
  if (path.endsWith("/files"))
    return Response.json({ items: [], nextCursor: null });
  return undefined;
}

async function also(request: Request): Promise<Response | undefined> {
  const group = await theGroup(request);
  if (group) return group;
  if (does.paged) {
    const own = await pagedAnswer(request);
    if (own) return own;
  }
  if (does.runsLost && new URL(request.url).pathname.endsWith("/run")) {
    does.lostIds.push(lastSaid(await request.json())?.id);
    runLost();
    return new Promise<Response>((resolve) => {
      does.lostAnswers.push(() =>
        resolve(
          Response.json(
            { detail: "The runtime is unavailable." },
            { status: 503 },
          ),
        ),
      );
    });
  }
  if (does.runsKeptThenFail && new URL(request.url).pathname.endsWith("/run")) {
    // The server has the message, under its id, and the page hears its run fail.
    const said = lastSaid(await request.json());
    if (said) server.scene().stored = [...server.scene().stored, said];
    return Response.json(
      { detail: "The runtime is unavailable." },
      { status: 503 },
    );
  }
  if (
    does.runsFailFor !== null &&
    new URL(request.url).pathname.endsWith("/run") &&
    JSON.stringify(lastSaid(await request.clone().json())?.content).includes(
      does.runsFailFor,
    )
  ) {
    does.failedIds.push(lastSaid(await request.json())?.id);
    return Response.json(
      { detail: "The runtime is unavailable." },
      { status: 503 },
    );
  }
  if (does.runsFail && new URL(request.url).pathname.endsWith("/run")) {
    does.failedIds.push(lastSaid(await request.json())?.id);
    return Response.json(
      { detail: "The runtime is unavailable." },
      { status: 503 },
    );
  }
  return undefined;
}

export let server: ConversationServer;
export const browsers: [string, Browser][] = [];

/** Start the server and the browsers for the file's tests, and start each test as new. */
export function startKeptMessages(asked: boolean) {
  beforeAll(async () => {
    if (!asked) return;
    server = await startConversationServer({ answer: "On it.", also });
    await launchBrowserEngines(
      await import("playwright-core"),
      process.env.OPENBOT_APP_ENGINES,
      browsers,
    );
  }, 180_000);

  afterAll(async () => {
    letLostGo();
    for (const [, browser] of browsers) await browser.close();
    await server?.stop();
  }, BROWSER_TEARDOWN_MS);

  beforeEach(() => {
    server?.reset();
    letLostGo();
    Object.assign(does, asNew());
  });
}

export async function openConversation(engine: string): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
  await box(page).waitFor({ timeout: 30_000 });
  return page;
}

/** The group (`GROUP`) opened on its real screen, its box drawn. */
export async function openGroup(engine: string): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/group/${GROUP}?theme=light`);
  await box(page).waitFor({ timeout: 30_000 });
  return page;
}

/** The messages sent to the group whose words are `text`, taken or not, in order. */
export const groupSent = (text: string) =>
  does.groupPosts.filter((post) => post.text === text);

/** The runs the runtime took whose last words from the person are `text`, exactly. */
const runsWith = (text: string) =>
  server.scene().posted.filter((run) => {
    const last = lastSaid(run as { messages?: Said[] });
    return typeof last?.content === "string"
      ? last.content === text
      : JSON.stringify(last?.content ?? null).includes(JSON.stringify(text));
  });
export const runsOf = (text: string) => runsWith(text).length;
/** The ids the person's message went under, in the runs that carried `text`. */
export const idsRun = (text: string) =>
  runsWith(text).map((run) => lastSaid(run as { messages?: Said[] })?.id);

/** How many times the conversation shows `text`, exactly. */
export const shown = (page: Page, text: string) =>
  page.getByRole("log").getByText(text, { exact: true }).count();

/** The first run this page asks for is held, never answered, until `release`; later ones go. */
export async function holdFirstRun(page: Page) {
  let asked: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    asked = resolve;
  });
  let release: () => Promise<void> = async () => {};
  let first = true;
  /** The id the held run carried the person's message under. */
  let id: string | undefined;
  await page.route("**/api/copilotkit/agent/*/run", (route) => {
    if (!first) return route.continue();
    first = false;
    id = lastSaid(route.request().postDataJSON())?.id;
    release = () => route.continue();
    asked();
  });
  return { held, release: () => release(), id: () => id };
}

/** A turn the conversation already holds: the person's `words`, and the Bot's answer. */
export const earlier = (words: string) => [
  { id: "earlier-ask", role: "user", content: words },
  { id: "earlier-answer", role: "assistant", content: "Done earlier." },
];

export async function send(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.type(text);
  await sendable(page);
  await page.getByRole("button", { name: "Send message" }).click();
}

/** The conversation shows `text` as the person's, once. */
export const shownOnce = (page: Page, text: string) =>
  expectSettled(() =>
    page.getByRole("log").getByText(text, { exact: true }).count(),
  ).toBe(1);

/**
 * A MESSAGE SENT AND THEN RELOADED BEFORE IT WENT, IN A CONVERSATION THAT HOLDS `thread`.
 *
 * DECIDED BY THE MESSAGE'S ID, NOT ITS WORDS. Found in review: a short message the thread already
 * held ("ok"), or held inside a longer one ("look"), was taken as delivered and lost on the reload.
 *
 * ONE CASE A FILE. A lost message waits out its whole minute before it fails, and CI then runs the
 * test again: two in one file took it past what a file may take (MAX_FILE_MINUTES,
 * scripts/browser-timings.ts).
 */
export function testReloadedBeforeItWent(
  engines: readonly string[],
  {
    what,
    thread,
    text,
  }: { what: string; thread: Record<string, unknown>[]; text: string },
) {
  for (const engine of engines)
    test(`and then reloaded before it went${what} is kept: back in the box, said as not sent, and Try again sends it once, in ${engine}`, async () => {
      server.scene().stored = thread;
      const page = await openConversation(engine);
      // The conversation's earlier turn is drawn before anything is sent.
      if (thread.length > 0)
        await page
          .getByRole("log")
          .getByText("Done earlier.", { exact: true })
          .waitFor({ timeout: 30_000 });
      const before = await shown(page, text);
      // The page goes before its run reaches the server: the browser holds the request, then reloads.
      const run = await holdFirstRun(page);
      await send(page, text);
      await shoot(page, shots, `kept-until-sent-sent-${text}-${engine}`);
      await expectSettled(() => shown(page, text)).toBe(before + 1);
      await run.held;
      await page.reload();
      expect(runsOf(text)).toBe(0);
      await box(page).waitFor({ timeout: 30_000 });
      // The words are back in the box, and the conversation says the message wasn't sent.
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await shoot(
        page,
        shots,
        `kept-until-sent-reloaded${thread.length ? `-${text}` : ""}-${engine}`,
      );
      expect(runsOf(text)).toBe(0);
      await again.click();
      // Sent once, from the box, under the id it first went under: the server can tell it again.
      await expectSettled(() => runsOf(text)).toBe(1);
      expect(run.id()).toBeString();
      expect(idsRun(text)).toEqual([run.id()]);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      await expectSettled(() => shown(page, text)).toBe(before + 1);
      expect(runsOf(text)).toBe(1);
    });
}
