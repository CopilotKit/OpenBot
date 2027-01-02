import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  box,
  CONVERSATION,
  type ConversationServer,
  sendable,
  shoot,
  startConversationServer,
  typed,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";
import { storedPage } from "./stored-thread";

setDefaultTimeout(120_000);

/**
 * A MESSAGE IS NEVER LOST BETWEEN SEND AND THE SERVER, IN A REAL BROWSER.
 *
 * FOUND IN THE END-TO-END RUN ON STAGING: a message is drawn as sent, and the box empties, the moment
 * Send is pressed. The page sends it only once the conversation has joined its thread and read its
 * history, a second or more on a long conversation, and the run's request is then on its way. The
 * page was reloaded in that moment and the message was gone: never stored, the Bot never asked, the
 * box empty. Now it is kept in the browser until the server has started its run, and a page opened
 * after one that never got that far puts the words back in the box, says the message wasn't sent, and
 * sends it again with one press, once.
 *
 * The real conversation with the app's runtime client in Intelligence mode, as OpenBot Cloud runs it,
 * against the server in `conversation-browser-scene.ts`.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/message-kept-until-sent-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each screen is saved.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

/** The runs the runtime is asked for from here on fail as a server that is down (503). */
let runsFail = false;
/** Only the runs whose last words from the person are these fail so. */
let runsFailFor: string | null = null;
/** The id of the person's message in each run that failed so. */
let failedIds: (string | undefined)[] = [];

type Said = { id?: string; role: string; content?: unknown };

/** The person's last message in a run's body. */
const lastSaid = (body: { messages?: Said[] } | null | undefined) =>
  body?.messages?.filter((message) => message.role === "user").at(-1);

/**
 * The runs the runtime is asked for from here on keep the person's message, and then fail: the
 * server has it, as one whose page went while its request was out.
 */
let runsKeptThenFail = false;

/**
 * The runs the runtime is asked for from here on are taken in and never started, as a request that
 * never reached it: nothing is stored and nothing answers until `letLostGo`, which answers the
 * page that asked (gone by then) with a failure.
 */
let runsLost = false;
/** The id of the person's message in each run taken in so. */
let lostIds: (string | undefined)[] = [];
let lostAnswers: (() => void)[] = [];
let runLost: () => void = () => {};
/** A run taken in and never started, once one is. */
let aRunLost = Promise.resolve();
const loseRuns = () => {
  runsLost = true;
  aRunLost = new Promise<void>((resolve) => {
    runLost = resolve;
  });
};
const letLostGo = () => {
  runsLost = false;
  for (const answer of lostAnswers) answer();
  lostAnswers = [];
};

/**
 * The server reads a long conversation a page at a time, as Intelligence pages it (`storedPage`), and
 * answers whether it holds one message by its id, as the API's list of a conversation's messages does
 * with `after` (refused with 400 for an id it doesn't hold).
 */
let paged = false;
/** A server from before `after`: its list of a conversation's messages answers the newest page whatever `after` says. */
let ignoresAfter = false;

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
    if (!ignoresAfter && after !== null && !ids.includes(after))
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

async function also(request: Request): Promise<Response | undefined> {
  if (paged) {
    const own = await pagedAnswer(request);
    if (own) return own;
  }
  if (runsLost && new URL(request.url).pathname.endsWith("/run")) {
    lostIds.push(lastSaid(await request.json())?.id);
    runLost();
    return new Promise<Response>((resolve) => {
      lostAnswers.push(() =>
        resolve(
          Response.json(
            { detail: "The runtime is unavailable." },
            { status: 503 },
          ),
        ),
      );
    });
  }
  if (runsKeptThenFail && new URL(request.url).pathname.endsWith("/run")) {
    // The server has the message, under its id, and the page hears its run fail.
    const said = lastSaid(await request.json());
    if (said) server.scene().stored = [...server.scene().stored, said];
    return Response.json(
      { detail: "The runtime is unavailable." },
      { status: 503 },
    );
  }
  if (
    runsFailFor !== null &&
    new URL(request.url).pathname.endsWith("/run") &&
    JSON.stringify(lastSaid(await request.clone().json())?.content).includes(
      runsFailFor,
    )
  ) {
    failedIds.push(lastSaid(await request.json())?.id);
    return Response.json(
      { detail: "The runtime is unavailable." },
      { status: 503 },
    );
  }
  if (runsFail && new URL(request.url).pathname.endsWith("/run")) {
    failedIds.push(lastSaid(await request.json())?.id);
    return Response.json(
      { detail: "The runtime is unavailable." },
      { status: 503 },
    );
  }
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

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
  runsFail = false;
  runsFailFor = null;
  failedIds = [];
  letLostGo();
  lostIds = [];
  runsKeptThenFail = false;
  paged = false;
  ignoresAfter = false;
});

async function openConversation(engine: string): Promise<Page> {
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

/** The runs the runtime took whose last words from the person are `text`, exactly. */
const runsWith = (text: string) =>
  server.scene().posted.filter((run) => {
    const last = lastSaid(run as { messages?: Said[] });
    return typeof last?.content === "string"
      ? last.content === text
      : JSON.stringify(last?.content ?? null).includes(JSON.stringify(text));
  });
const runsOf = (text: string) => runsWith(text).length;
/** The ids the person's message went under, in the runs that carried `text`. */
const idsRun = (text: string) =>
  runsWith(text).map((run) => lastSaid(run as { messages?: Said[] })?.id);

/** How many times the conversation shows `text`, exactly. */
const shown = (page: Page, text: string) =>
  page.getByRole("log").getByText(text, { exact: true }).count();

/** The first run this page asks for is held, never answered, until `release`; later ones go. */
async function holdFirstRun(page: Page) {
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
const earlier = (words: string) => [
  { id: "earlier-ask", role: "user", content: words },
  { id: "earlier-answer", role: "assistant", content: "Done earlier." },
];

async function send(page: Page, text: string) {
  await box(page).click();
  await page.keyboard.type(text);
  await sendable(page);
  await page.getByRole("button", { name: "Send message" }).click();
}

/** The conversation shows `text` as the person's, once. */
const shownOnce = (page: Page, text: string) =>
  expectSettled(() =>
    page.getByRole("log").getByText(text, { exact: true }).count(),
  ).toBe(1);

describe.skipIf(!asked)("a message sent in a conversation", () => {
  /*
   * DECIDED BY THE MESSAGE'S ID, NOT ITS WORDS. Found in review: a short message the thread already
   * held ("ok"), or held inside a longer one ("look"), was taken as delivered and lost on the reload.
   */
  const reloads = [
    { what: "", thread: [], text: "Outline the launch plan." },
    {
      what: " when the conversation already holds the same short words",
      thread: earlier("ok"),
      text: "ok",
    },
    {
      what: " when an earlier message holds its words inside it",
      thread: earlier("look"),
      text: "ok",
    },
  ];
  for (const engine of engines)
    for (const { what, thread, text } of reloads)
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

  /*
   * A SECOND TAB ON THE SAME CONVERSATION never says the first tab's message wasn't sent while it is
   * still on its way: the copy is kept in the tab that sent it.
   */
  for (const engine of engines)
    test(`on its way in one tab is never said as not sent in another tab of the conversation, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      // Two tabs of one browser, which share its storage.
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      const first = await tabs.newPage();
      await first.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(first).waitFor({ timeout: 30_000 });
      const run = await holdFirstRun(first);
      const text = "Outline the launch plan.";
      await send(first, text);
      await run.held;
      // The second tab opens the conversation and reads its thread while the first tab's run waits.
      const second = await tabs.newPage();
      const read = second.waitForResponse((response) =>
        /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
      );
      await second.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(second).waitFor({ timeout: 30_000 });
      await read;
      // The first tab's run goes on and is answered, long after the second tab read the thread.
      await run.release();
      await expectSettled(() => runsOf(text)).toBe(1);
      await expectSettled(() => shown(first, text)).toBe(1);
      // The second tab never put the words in its box nor said they weren't sent.
      await shoot(second, shots, `kept-until-sent-second-tab-${engine}`);
      // at once: the second tab read the thread long before the first tab's answer, so anything it
      // was going to say about the message is already on its screen.
      expect((await typed(second)).includes(text)).toBe(false);
      // at once: as above.
      expect(
        await second.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(runsOf(text)).toBe(1);
    });

  /*
   * A TAB CLOSED BEFORE THE RUN STARTED loses nothing. Found after the copy was kept in the tab
   * (`sessionStorage`): closing the tab took the message with it. Now the copy is kept where every
   * tab reads it, and the next page to open the conversation puts it back, once.
   */
  for (const engine of engines)
    test(`in a tab closed before it went is kept: the next tab puts it back once, said as not sent, and Try again sends it once, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      // Tabs of one browser, which share its storage.
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      const open = async () => {
        const tab = await tabs.newPage();
        tab.on("pageerror", (error) => console.error(error));
        const read = tab.waitForResponse((response) =>
          /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
        );
        await tab.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
        await box(tab).waitFor({ timeout: 30_000 });
        await read;
        return tab;
      };
      const first = await open();
      /*
       * The run is lost on its way: taken in and never started, as one that never reached the
       * runtime. Held in the browser instead, WebKit's driver lets the request go as the tab closes,
       * and the server then has the message.
       */
      loseRuns();
      const text = "Outline the launch plan.";
      await send(first, text);
      await aRunLost;
      const sentAs = lostIds[0];
      // The tab is closed while its run waits: no run with the message ever starts.
      await first.close();
      letLostGo();
      expect(runsOf(text)).toBe(0);
      const next = await open();
      // The words are back in the box, and the conversation says the message wasn't sent.
      await expectSettled(async () => (await typed(next)).trim()).toBe(text);
      const again = next.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await shoot(next, shots, `kept-until-sent-tab-closed-${engine}`);
      // Claimed once: a third tab opened now says nothing of it.
      const third = await open();
      expect(runsOf(text)).toBe(0);
      await again.click();
      // Sent once, from the box, under the id it first went under: the server can tell it again.
      await expectSettled(() => runsOf(text)).toBe(1);
      expect(sentAs).toBeString();
      expect(idsRun(text)).toEqual([sentAs]);
      await expectSettled(() => shown(next, text)).toBe(1);
      await expectSettled(async () => (await typed(next)).trim()).toBe("");
      // at once: the third tab read the thread before Try again went and was answered, so anything
      // it was going to say about the message is already on its screen.
      expect(
        await third.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(runsOf(text)).toBe(1);
    });

  /*
   * A TAB CLOSED AFTER ITS SEND FAILED AND PUT THE WORDS BACK IN THE BOX, WHILE THE SERVER HAD THE
   * MESSAGE. The box's words are kept where every tab reads them; the record of what the failed send
   * put there was kept in the tab, and went with it. The next tab then showed the message and the same
   * words in the box, ready to send twice. Now the record outlives the tab, and the next tab takes the
   * words out again, with nothing said.
   */
  for (const engine of engines)
    test(`whose send failed in a tab closed after, while the server had it, leaves the next tab's box empty with nothing said, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      const open = async () => {
        const tab = await tabs.newPage();
        tab.on("pageerror", (error) => console.error(error));
        const read = tab.waitForResponse((response) =>
          /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
        );
        await tab.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
        await box(tab).waitFor({ timeout: 30_000 });
        await read;
        return tab;
      };
      const first = await open();
      runsKeptThenFail = true;
      const text = "Outline the launch plan.";
      await send(first, text);
      // The send fails in the first tab: said, and its words back in the box.
      await first
        .getByRole("button", { name: "Try again" })
        .waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(first)).trim()).toBe(text);
      runsKeptThenFail = false;
      await first.close();
      const next = await open();
      // The thread has the message, once.
      await expectSettled(() => shown(next, text)).toBe(1);
      // Its words are taken out of the box again.
      await expectSettled(async () => (await typed(next)).trim()).toBe("");
      await shoot(next, shots, `kept-until-sent-failed-tab-closed-${engine}`);
      // at once: the thread is read and the box settled, so anything the tab was going to say about
      // the message is on its screen.
      expect(
        await next.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(runsOf(text)).toBe(0);
    });

  /*
   * WHAT A FAILED SEND LEFT IN THE BROWSER IS KEPT NO LONGER THAN A DRAFT. Found in review: the record
   * of what the send put back in the box had no date and sat outside the sweep of old drafts, so under
   * a conversation nobody opened again the person's words stayed in the browser for good. Now every
   * record kept for a box goes once nobody has come back to it in 30 days, dropped by the first box
   * opened anywhere in a visit, and a fresh one stays.
   */
  for (const engine of engines)
    test(`whose send failed is kept no longer than a draft: 30 days on, a box opened elsewhere drops all of it, and a fresh one stays, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      const text = "Outline the launch plan.";
      /** What the browser keeps for the conversation's box: its drafts and the records beside them. */
      const keptOf = (tab: Page) =>
        tab.evaluate(
          (conversation) =>
            Object.keys(localStorage)
              .filter(
                (key) =>
                  /^openbot:composer-(draft|put-back):/.test(key) &&
                  key.includes(conversation),
              )
              .sort(),
          CONVERSATION,
        );
      /**
       * A browser whose tab, its clock `daysAgo` days behind, sent the message, heard it fail while the
       * server had it, and was closed: what it kept is dated then.
       */
      const leftBehind = async (daysAgo: number) => {
        const tabs = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          reducedMotion: "reduce",
        });
        atTestEnd(() => tabs.close());
        const first = await tabs.newPage();
        first.on("pageerror", (error) => console.error(error));
        await first.addInitScript((days) => {
          const now = Date.now.bind(Date);
          Date.now = () => now() - days * 24 * 60 * 60 * 1000;
        }, daysAgo);
        const read = first.waitForResponse((response) =>
          /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
        );
        await first.goto(
          `${server.origin}/channel/${CONVERSATION}?theme=light`,
        );
        await box(first).waitFor({ timeout: 30_000 });
        await read;
        runsKeptThenFail = true;
        await send(first, text);
        await first
          .getByRole("button", { name: "Try again" })
          .waitFor({ timeout: 30_000 });
        await expectSettled(async () => (await typed(first)).trim()).toBe(text);
        runsKeptThenFail = false;
        // What the failed send put back is recorded (written once the tab holds its lock).
        await expectSettled(async () =>
          (await keptOf(first)).some((key) =>
            key.startsWith("openbot:composer-put-back:"),
          ),
        ).toBe(true);
        await first.close();
        // What the browser keeps now, read on a page of its own that runs nothing of the app.
        const peek = await tabs.newPage();
        await peek.goto(`${server.origin}/api/nothing-here`);
        const kept = await keptOf(peek);
        await peek.close();
        return { tabs, kept };
      };
      /** A tab on Home, whose box, with no conversation, opens first in this visit. */
      const home = async (tabs: BrowserContext) => {
        const tab = await tabs.newPage();
        tab.on("pageerror", (error) => console.error(error));
        await tab.goto(`${server.origin}/home?theme=light`);
        await box(tab).waitFor({ timeout: 30_000 });
        return tab;
      };
      const old = await leftBehind(31);
      const fresh = await leftBehind(0);
      const oldHome = await home(old.tabs);
      // Nothing of it is left: not the words in the box, nor what the failed send kept beside them.
      await expectSettled(() => keptOf(oldHome)).toEqual([]);
      await shoot(oldHome, shots, `kept-until-sent-old-swept-${engine}`);
      const freshHome = await home(fresh.tabs);
      // at once: Home's box has opened, so the sweep that runs as the first box opens is done.
      expect(await keptOf(freshHome)).toEqual(fresh.kept);
      // And the fresh record still does its work: the conversation has the message, so its words
      // come out of the box again, with nothing said.
      const back = await fresh.tabs.newPage();
      const read = back.waitForResponse((response) =>
        /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
      );
      await back.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(back).waitFor({ timeout: 30_000 });
      await read;
      await expectSettled(async () => (await typed(back)).trim()).toBe("");
      // at once: the thread is read and the box settled, so anything the tab was going to say about
      // the message is on its screen.
      expect(
        await back.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(runsOf(text)).toBe(0);
    });

  /*
   * A KEPT MESSAGE THE CONVERSATION HAS, PAST ITS FIRST PAGE. A kept copy can last a month. The message
   * reached the server after all, and the conversation then went on past a page of newer messages (from
   * a phone, say): the page the next tab reads doesn't have it, and the tab said it wasn't sent and
   * offered to send it again. Now the server is asked for that one message, and a message it has is
   * let go with nothing said. A server from before `after` answers the newest page whatever the id,
   * which proves nothing: never offered to send again on no proof (a second send is the other half
   * of this), the copy is let go quietly there too.
   */
  const servers = [
    { what: "", old: false },
    { what: ", asked of a server from before after,", old: true },
  ];
  for (const engine of engines)
    for (const { what, old } of servers)
      test(`kept in a tab closed before it went, that the server has past the conversation's first page${what} is let go with nothing said, in ${engine}`, async () => {
        paged = true;
        ignoresAfter = old;
        server.scene().stored = earlier("What's on today?");
        const browser = browsers.find(([name]) => name === engine)?.[1];
        if (!browser) throw new Error(`no ${engine}`);
        const tabs = await browser.newContext({
          viewport: { width: 1280, height: 800 },
          reducedMotion: "reduce",
        });
        atTestEnd(() => tabs.close());
        const open = async () => {
          const tab = await tabs.newPage();
          tab.on("pageerror", (error) => console.error(error));
          const read = tab.waitForResponse((response) =>
            /\/threads\/[^/]+\/messages$/.test(
              new URL(response.url()).pathname,
            ),
          );
          await tab.goto(
            `${server.origin}/channel/${CONVERSATION}?theme=light`,
          );
          await box(tab).waitFor({ timeout: 30_000 });
          await read;
          return tab;
        };
        const first = await open();
        // Lost on its way as far as this tab knows; the tab is closed with the message kept.
        loseRuns();
        const text = "Outline the launch plan.";
        await send(first, text);
        await aRunLost;
        const sentAs = lostIds[0];
        expect(sentAs).toBeString();
        await first.close();
        letLostGo();
        // The server has it after all, and more than a page of newer messages came after it.
        const newer = Array.from({ length: 60 }, (_, index) => [
          {
            id: `phone-ask-${index}`,
            role: "user",
            content: `From the phone ${index}`,
          },
          {
            id: `phone-answer-${index}`,
            role: "assistant",
            content: `Answered ${index}`,
          },
        ]).flat();
        server.scene().stored = [
          ...earlier("What's on today?"),
          { id: sentAs, role: "user", content: text },
          { id: "launch-answer", role: "assistant", content: "On it." },
          ...newer,
        ];
        /*
         * The next tab opens Home first and goes to the conversation from the list, as a person does: how
         * the server pages a conversation is known by then, so it reads the newest page, not all of it.
         */
        const next = await tabs.newPage();
        next.on("pageerror", (error) => console.error(error));
        const said = next.waitForResponse((response) =>
          new URL(response.url()).pathname.endsWith("/deployment"),
        );
        await next.goto(`${server.origin}/home?theme=light`);
        await box(next).waitFor({ timeout: 30_000 });
        await said;
        const read = next.waitForResponse((response) =>
          /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
        );
        await next.getByText("Overnight job failures", { exact: true }).click();
        await next.waitForURL(new RegExp(`/channel/${CONVERSATION}`), {
          timeout: 30_000,
        });
        // Its newest page: the message it kept is not in it.
        const page = new URL((await read).url());
        expect(page.searchParams.get("limit")).toBe("100");
        await next
          .getByRole("log")
          .getByText("Answered 59", { exact: true })
          .waitFor({ timeout: 30_000 });
        // The kept copy is decided on and gone: a tab opened now has nothing to decide.
        await expectSettled(() =>
          next.evaluate(() =>
            Object.keys(localStorage).some((key) => key.includes("unsent")),
          ),
        ).toBe(false);
        // at once: it is decided, and its words went nowhere: the conversation's box keeps nothing.
        expect(
          await next.evaluate(() =>
            Object.keys(localStorage).some(
              (key) =>
                key.startsWith("openbot:composer-draft:") &&
                key.includes("conversation%3Alaunch-conversation"),
            ),
          ),
        ).toBe(false);
        // The box stays empty, nothing is said, and nothing is offered to send again.
        await expectSettled(async () => (await typed(next)).trim()).toBe("");
        await shoot(next, shots, `kept-until-sent-past-first-page-${engine}`);
        // at once: the thread is read and drawn, and the kept copy decided, so anything the tab was
        // going to say about the message is on its screen.
        expect(
          await next.getByRole("button", { name: "Try again" }).count(),
        ).toBe(0);
        expect(runsOf(text)).toBe(0);
      });

  /*
   * A SECOND TAB OPEN WHEN THE MESSAGE IS SENT, and reading the thread again while it is on its way,
   * never takes it: the sending tab holds it while it is open.
   */
  for (const engine of engines)
    test(`on its way in one tab is never taken by a tab already open on the conversation that reads it again, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      const first = await tabs.newPage();
      const second = await tabs.newPage();
      for (const tab of [first, second]) {
        await tab.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
        await box(tab).waitFor({ timeout: 30_000 });
      }
      const run = await holdFirstRun(first);
      const text = "Outline the launch plan.";
      await send(first, text);
      await run.held;
      // The second tab, open all along, reads the thread again while the first tab's run waits.
      const read = second.waitForResponse((response) =>
        /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
      );
      await second.reload();
      await box(second).waitFor({ timeout: 30_000 });
      await read;
      await run.release();
      await expectSettled(() => runsOf(text)).toBe(1);
      await expectSettled(() => shown(first, text)).toBe(1);
      await shoot(second, shots, `kept-until-sent-open-tab-${engine}`);
      // at once: the second tab read the thread long before the first tab's answer, so anything it
      // was going to say about the message is already on its screen.
      expect((await typed(second)).includes(text)).toBe(false);
      // at once: as above.
      expect(
        await second.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      // And the first tab's copy is gone once the server has it: a tab opened now says nothing.
      const later = await tabs.newPage();
      const laterRead = later.waitForResponse((response) =>
        /\/threads\/[^/]+\/messages$/.test(new URL(response.url()).pathname),
      );
      await later.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(later).waitFor({ timeout: 30_000 });
      await laterRead;
      await expectSettled(() => shown(later, text)).toBe(1);
      // at once: its thread is read and drawn, with the message in it.
      expect(
        await later.getByRole("button", { name: "Try again" }).count(),
      ).toBe(0);
      expect(runsOf(text)).toBe(1);
    });

  /*
   * THE PAGE GOES THE MOMENT ITS FAILED SEND IS MARKED AS HANDED BACK TO THE BOX. Found in CI, in
   * WebKit on a loaded machine: a page reloaded while its run was asked for hears the run fail as it
   * goes. The kept copy was marked as handed back at once and the box saved the words a moment later,
   * and a page gone in between left the mark with no words, which reads as the person having removed
   * them: the message was lost, with nothing said. The moment is forced here, in every engine: nothing
   * the page writes after the mark is kept, as for a page that is gone.
   */
  for (const engine of engines)
    test(`whose page goes the moment its failed send is handed back is kept: back in the box, said as not sent, and Try again sends it once, in ${engine}`, async () => {
      const page = await openConversation(engine);
      await page.evaluate(() => {
        const set = Storage.prototype.setItem;
        const remove = Storage.prototype.removeItem;
        Storage.prototype.setItem = function (key: string, value: string) {
          if (document.documentElement.dataset.pageGone) return;
          set.call(this, key, value);
          if (key.includes("unsent-back"))
            document.documentElement.dataset.pageGone = "yes";
        };
        Storage.prototype.removeItem = function (key: string) {
          if (!document.documentElement.dataset.pageGone)
            remove.call(this, key);
        };
      });
      runsFail = true;
      const text = "Outline the launch plan.";
      await send(page, text);
      await page.locator("html[data-page-gone]").waitFor({ timeout: 30_000 });
      runsFail = false;
      await page.reload();
      await box(page).waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await again.click();
      await expectSettled(() => runsOf(text)).toBe(1);
      expect(failedIds[0]).toBeString();
      expect(idsRun(text)).toEqual([failedIds[0]]);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      await shownOnce(page, text);
    });

  /*
   * A BROWSER WITH NO ROOM FOR THE BOX'S WORDS KEEPS THE MESSAGE'S COPY. The copy was let go whether or
   * not the box's own save went in, on the page whose send failed and on the next one that put it back.
   * Every save of this conversation's draft is refused, as a full storage refuses it, until the
   * window's name says there is room.
   */
  for (const engine of engines)
    test(`whose words the browser has no room to save in the box is kept until it has, in ${engine}`, async () => {
      const browser = browsers.find(([name]) => name === engine)?.[1];
      if (!browser) throw new Error(`no ${engine}`);
      const tabs = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
      });
      atTestEnd(() => tabs.close());
      await tabs.addInitScript(
        (draft) => {
          const set = Storage.prototype.setItem;
          const full = window.name !== "has-room";
          Storage.prototype.setItem = function (key: string, value: string) {
            if (full && key.endsWith(draft)) {
              const html = document.documentElement;
              html.dataset.refused = "yes";
              throw new DOMException("No room left.", "QuotaExceededError");
            }
            set.call(this, key, value);
          };
        },
        encodeURIComponent(`conversation:${CONVERSATION}`),
      );
      const page = await tabs.newPage();
      page.on("pageerror", (error) => console.error(error));
      await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await box(page).waitFor({ timeout: 30_000 });
      runsFail = true;
      const text = "Outline the launch plan.";
      await send(page, text);
      await page
        .getByRole("button", { name: "Try again" })
        .waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      runsFail = false;
      // The next page has no room either: it tries to put the words back, and is refused.
      await page.reload();
      await page.locator("html[data-refused]").waitFor({ timeout: 30_000 });
      // And one that has puts them back, said as not sent.
      await page.evaluate(() => {
        window.name = "has-room";
      });
      await page.reload();
      await box(page).waitFor({ timeout: 30_000 });
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      await page
        .getByRole("button", { name: "Try again" })
        .waitFor({ timeout: 30_000 });
      expect(runsOf(text)).toBe(0);
    });

  /*
   * A SEND THAT FAILS AFTER THE PERSON WENT TO ANOTHER SCREEN. Its box is gone, so nothing took the
   * words back, and the conversation opened again showed neither the words nor that they weren't sent.
   */
  for (const engine of engines)
    test(`that fails once the person has gone to another screen is back in the box when they return, said as not sent, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const page = await openConversation(engine);
      // From Home into the conversation, so Back is the way out of it.
      await page.goto(`${server.origin}/home?theme=light`);
      await box(page).waitFor({ timeout: 30_000 });
      const enter = async () => {
        await page.getByText("Overnight job failures", { exact: true }).click();
        await page.waitForURL(new RegExp(`/channel/${CONVERSATION}`), {
          timeout: 30_000,
        });
        await page
          .getByRole("log")
          .getByText("Done earlier.", { exact: true })
          .waitFor({ timeout: 30_000 });
      };
      await enter();
      loseRuns();
      const text = "Outline the launch plan.";
      await send(page, text);
      await aRunLost;
      await page.goBack();
      await page.getByTestId("home-page").waitFor({ timeout: 30_000 });
      letLostGo();
      // The page has let go of the message: it holds its copy's lock for as long as it is sending it.
      await expectSettled(() =>
        page.evaluate(async () =>
          ((await navigator.locks.query()).held ?? []).some((lock) =>
            lock.name?.includes("unsent"),
          ),
        ),
      ).toBe(false);
      await enter();
      await expectSettled(async () => (await typed(page)).trim()).toBe(text);
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      await again.click();
      await expectSettled(() => runsOf(text)).toBe(1);
      expect(idsRun(text)).toEqual([lostIds[0]]);
    });

  /*
   * A QUEUED MESSAGE WHOSE SEND FAILED IS THE QUEUE'S AGAIN, and only the queue's: the next page sends
   * it from there, once, and never has it in the box as well.
   */
  for (const engine of engines)
    test(`from the queue that fails goes back to the queue alone: the next page sends it once, with nothing in the box, in ${engine}`, async () => {
      server.scene().stored = earlier("What's on today?");
      const page = await openConversation(engine);
      const first = "Outline the launch plan.";
      const queued = "And the budget.";
      const run = await holdFirstRun(page);
      await send(page, first);
      await run.held;
      await box(page).click();
      await page.keyboard.type(queued);
      await page.keyboard.press("Enter");
      const waiting = page.getByRole("button", {
        name: /^Remove queued message/,
      });
      await waiting.waitFor({ timeout: 30_000 });
      runsFailFor = queued;
      await run.release();
      await expectSettled(() => failedIds.length).toBe(1);
      await waiting.waitFor({ timeout: 30_000 });
      runsFailFor = null;
      await page.reload();
      await box(page).waitFor({ timeout: 30_000 });
      await expectSettled(() => runsOf(queued)).toBe(1);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      // No copy is left for a later page to put back either, once its run is heard to start.
      await expectSettled(() =>
        page.evaluate(() =>
          Object.keys(localStorage).some((key) => key.includes("unsent")),
        ),
      ).toBe(false);
      expect(runsOf(queued)).toBe(1);
    });

  for (const engine of engines)
    test(`that cannot be sent is never dropped: it says so, keeps the words, and Try again sends it once, in ${engine}`, async () => {
      runsFail = true;
      const page = await openConversation(engine);
      const text = "Draft the renewal note.";
      await send(page, text);
      const again = page.getByRole("button", { name: "Try again" });
      await again.waitFor({ timeout: 30_000 });
      // The words are kept: back in the box, to go from there.
      await expectSettled(async () => (await typed(page)).includes(text)).toBe(
        true,
      );
      await shoot(page, shots, `kept-until-sent-failed-${engine}`);
      runsFail = false;
      await again.click();
      // Sent once: one run carries it, the conversation shows it once, and the box is empty.
      await expectSettled(() => runsOf(text)).toBe(1);
      // Under the id it first went under.
      expect(new Set(failedIds).size).toBe(1);
      expect(failedIds[0]).toBeString();
      expect(idsRun(text)).toEqual([failedIds[0]]);
      await shownOnce(page, text);
      await expectSettled(() => again.count()).toBe(0);
      await expectSettled(async () => (await typed(page)).trim()).toBe("");
      expect(runsOf(text)).toBe(1);
    });
});
