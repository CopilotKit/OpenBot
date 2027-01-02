import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import { isBareAffirmation } from "@openbot/shared/affirmation-words";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT,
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
import { answerInbox, DAY, TASK_LIST, type World } from "./inbox-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(60_000);

/**
 * THE DOCK'S CONTROL, IN A REAL BROWSER: WHERE THE KEYBOARD GOES, WHAT A FAILED READ SAYS, AND ONE
 * REQUEST ACROSS EVERY PLACE IT IS SHOWN.
 *
 * The real conversation (`ChannelChat`) and the real Inbox (`InboxPage`) in one tab, on the app's one
 * query cache, against a server that answers as the requests API does:
 *
 * - after a decision the next request takes its place with the keyboard; after the last, the keyboard
 *   goes back to the message box (R48);
 * - a read of the requests that fails keeps what was known, says some may be missing and offers Retry;
 *   with nothing known it still says so, never an all-clear (R49);
 * - "yes" sent in the message box while a request waits is held, never sent nor queued: on the page
 *   by the server's own rule, or by the server for a request the page hadn't read yet. The request
 *   comes forward, undecided, the words stay in the box and it is heard, with nothing logged as an
 *   error; while the Bot's run is still going too, and a "yes" queued before the request came never
 *   posts when the turn ends. Closed requests hold nothing. A longer message still sends (R50);
 * - a draft in the box and a reply to a request are kept apart; Escape closes the reply and the box's
 *   own draft comes back; the reply belongs to that request at that version only (T2);
 * - a question answered in the Inbox is closed in the Bot's dock too, by the same id, and the next
 *   keeps its own subject and choices (T3).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/dock-control-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves each state.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const LAPTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const ORG = "/api/v2/organizations/default";
const REQUESTS = `${ORG}/people/me/requests`;

type Request = Record<string, unknown> & {
  id: string;
  kind: string;
  version: number;
  state: string;
  subject: string;
  later: { at: string } | null;
};

let raised = 0;
function request(over: Partial<Request> & { id: string }): Request {
  raised += 1;
  const at = new Date(Date.UTC(2026, 11, 31, 10, raised)).toISOString();
  return {
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT_ID,
    askingBotId: BOT_ID,
    conversationId: CONVERSATION,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject: "Include drafts?",
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: over.kind ?? "question", id: over.id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

const approval = (id: string, subject: string) =>
  request({
    id,
    kind: "approval",
    subject,
    message: "Sending something to other people asks you first.",
    allowedDecisions: ["allow_once", "deny"],
  });

/** What the requests API holds, every answer it was sent, and whether its list fails. */
const api = {
  requests: [] as Request[],
  answers: [] as { id: string; body: unknown }[],
  /** The list read fails (a 503), until set back. */
  listFails: false,
  listReads: 0,
  /** Runs held for a request (REQUEST_WAITING): never started. */
  held: 0,
  /** Requests the server holds runs for but no list has shown yet: raised as the message was sent. */
  unlisted: [] as Request[],
};

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

const open = () =>
  api.requests
    .filter((one) => one.state === "open")
    .sort((a, b) => String(b.raisedAt).localeCompare(String(a.raisedAt)));

/** The Inbox's list, as listTaskListEntries gives it: each open request a row, by its own id. */
function taskList(url: URL) {
  const entries = open().map((one, at) => ({
    id: `${one.kind}:${one.id}`,
    kind: one.kind,
    sourceId: one.id,
    title: one.subject,
    state: "needs_you",
    speed: "today",
    rank: at + 1,
    detail: null,
    ask: one.kind,
    bots: [
      {
        id: BOT_ID,
        name: BOT.name,
        avatarSeed: BOT_ID,
        role: "holder",
      },
    ],
    taskId: null,
    conversationId: CONVERSATION,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: one.raisedAt,
    updatedAt: one.updatedAt,
    doneAt: null,
    pausedRun: null,
    feedback: null,
    later: null,
  }));
  const states = url.searchParams.getAll("state");
  const shown = states.length
    ? entries.filter((one) => states.includes(one.state))
    : entries;
  return {
    entries: shown,
    counts: {
      needsYou: entries.length,
      beingHandled: 0,
      done: 0,
      now: 0,
      later: 0,
    },
    nextCursor: null,
    day: DAY,
  };
}

/** The Inbox's other reads (the plan, the checks across Bots), as its own scene answers them. */
const INBOX_WORLD: World = { scene: "inbox", usedUp: false, redesign: true };

async function answered(
  incoming: globalThis.Request,
): Promise<Response | undefined> {
  const url = new URL(incoming.url);
  const path = url.pathname;
  /*
   * A run that only agrees, from an app that names request-held, while a request waits: held, as the
   * server's gate holds it (REQUEST_WAITING, naming the newest request waiting here).
   */
  if (path.endsWith("/run") && incoming.method === "POST") {
    const run = (await incoming.json()) as {
      messages?: { role?: string; content?: unknown }[];
    };
    const last = run.messages?.at(-1);
    const waiting = open()[0] ?? api.unlisted[0];
    if (
      waiting &&
      last?.role === "user" &&
      isBareAffirmation(String(last.content ?? "")) &&
      (incoming.headers.get("OpenBot-Capabilities") ?? "")
        .split(" ")
        .includes("request-held")
    ) {
      api.held += 1;
      return json(
        {
          type: "https://open.bot/errors/request-waiting",
          title: "A request waits on you here.",
          status: 422,
          detail: "Your Bot is waiting on you. Answer on its card.",
          code: "REQUEST_WAITING",
          category: "conflict",
          retryable: false,
          heldFor: { requestId: waiting.id, kind: waiting.kind },
        },
        422,
      );
    }
    return undefined;
  }
  if (path === `${ORG}/deployment`)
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
      inbox: true,
    });
  if (path === `${ORG}/bots`) return json({ bots: [BOT], nextCursor: null });
  if (path === `${ORG}/bots/${BOT_ID}`) return json({ bot: BOT });
  if (path === `${ORG}/people/me/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === `${ORG}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  if (path === TASK_LIST && incoming.method === "GET")
    return json(taskList(url));
  if (path === REQUESTS) {
    api.listReads += 1;
    if (api.listFails)
      return json(
        {
          type: "about:blank",
          title: "OpenBot is busy. Try again.",
          status: 503,
        },
        503,
      );
    const list = open();
    return json({
      requests: list,
      counts: {
        open: list.filter((one) => !one.later).length,
        later: list.filter((one) => one.later).length,
      },
      nextCursor: null,
    });
  }
  const one = path.match(/\/requests\/([^/]+)(\/answer|\/later)?$/);
  if (one && path.startsWith(REQUESTS)) {
    const found = api.requests.find((each) => each.id === one[1]);
    if (!found) return json({ title: "No such request.", status: 404 }, 404);
    if (one[2] === "/answer") {
      const body = await incoming.json();
      api.answers.push({ id: found.id, body });
      found.state = "answered";
      return json(found);
    }
    return json(found);
  }
  return answerInbox(INBOX_WORLD, incoming.method, url);
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "dock-control.fixture.tsx",
    also: answered,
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
  api.requests = [];
  api.answers = [];
  api.listFails = false;
  api.listReads = 0;
  api.held = 0;
  api.unlisted = [];
});

/** What each opened page reported, for a test to check on the spot. */
const loopsOf = new WeakMap<Page, string[]>();

async function opened(
  engine: string,
  window = LAPTOP,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  /*
   * A ResizeObserver loop anywhere in a test fails it (found on staging, build 345): the dock, the
   * message box and the transcript under it resize one another, and a callback that changes a size it
   * watches in the same frame is a loop the person sees as a jump.
   */
  const seen = await errorsOf(page);
  loopsOf.set(page, seen);
  atTestEnd(async () => {
    const loops = await resizeLoops(page, seen).catch(() => []);
    await page.close();
    if (loops.length > 0)
      throw new Error(`The page reported a ResizeObserver loop: ${loops[0]}`);
  });
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor();
  return page;
}

const dock = (page: Page) =>
  page.getByRole("region", { name: "Pending requests" });
const heading = (page: Page) => dock(page).getByRole("heading", { level: 3 });
const replying = (page: Page) =>
  page.locator('[contenteditable="true"][aria-label^="Reply to "]');

/** Where the keyboard is: in the dock, in the message box, or elsewhere. */
const keyboardIn = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement;
    if (!at || at === document.body) return "nowhere";
    if (at.closest('[aria-label="Pending requests"]')) return "dock";
    if (
      at.closest('[data-slot="composer-column"]') &&
      at.getAttribute("contenteditable") === "true"
    )
      return "box";
    return "elsewhere";
  });

/** Move within the app as a link does: the same tab, the same cache. */
const go = (page: Page, to: string, search?: Record<string, string>) =>
  page.evaluate(
    ([where, query]) =>
      (
        window as unknown as {
          appRouter: {
            navigate: (to: {
              to: string;
              search?: Record<string, string>;
            }) => Promise<void>;
          };
        }
      ).appRouter.navigate({
        to: where as string,
        ...(query ? { search: query as Record<string, string> } : {}),
      }),
    [to, search ?? null] as const,
  );

/**
 * Every page error and console error the page raised, from the page's own `error` event as well as
 * Playwright's: WebKit reports a ResizeObserver loop on the window's `error` event, which Chromium's
 * `pageerror` doesn't carry.
 */
async function errorsOf(page: Page): Promise<string[]> {
  const seen: string[] = [];
  page.on("pageerror", (error) => seen.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") seen.push(`console: ${message.text()}`);
  });
  await page.addInitScript(() => {
    const held: string[] = [];
    (window as unknown as { pageErrors?: string[] }).pageErrors = held;
    /*
     * Which observed elements the page's ResizeObservers were told of in the frame a loop was
     * reported, by slot or class, so a failure names the loop rather than only that there was one.
     */
    let frame: string[] = [];
    const name = (element: Element) =>
      element.getAttribute("data-slot") ??
      (element.className && typeof element.className === "string"
        ? `.${element.className.split(" ")[0]}`
        : element.tagName.toLowerCase());
    const Native = window.ResizeObserver;
    window.ResizeObserver = class extends Native {
      constructor(callback: ResizeObserverCallback) {
        super((entries, observer) => {
          if (frame.length === 0)
            requestAnimationFrame(() => {
              frame = [];
            });
          frame.push(entries.map((entry) => name(entry.target)).join("+"));
          callback(entries, observer);
        });
      }
    };
    window.addEventListener("error", (event) =>
      held.push(
        /ResizeObserver loop/.test(event.message)
          ? `${event.message} [observed: ${frame.join(", ")}]`
          : event.message,
      ),
    );
  });
  return seen;
}

/** The ResizeObserver loop the page reported, by any of the ways it reports one. */
const RESIZE_LOOP = /ResizeObserver loop/;
async function resizeLoops(page: Page, seen: readonly string[]) {
  const inPage = await page.evaluate(
    () => (window as unknown as { pageErrors?: string[] }).pageErrors ?? [],
  );
  return [...seen, ...inPage].filter((one) => RESIZE_LOOP.test(one));
}

/** A request the server closed without this tab, with the receipt the server writes on it. */
/** Closed by the server, unanswered, `minute` minutes after 11:00 on 31 Dec. */
function withdraw(found: Request | undefined, reason: string, minute = 0) {
  if (!found) throw new Error("no such request");
  found.state = "withdrawn";
  found.canAnswer = false;
  found.receipt = {
    closedAt: new Date(Date.UTC(2026, 11, 31, 11, minute)).toISOString(),
    answeredBy: null,
    via: null,
    version: null,
    reason,
    outcome: "unknown",
    message: null,
  };
}

const readAgain = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { readRequestsAgain: () => Promise<void> }
    ).readRequestsAgain(),
  );

/** What the dock's polite live region says now. */
const heard = async (page: Page) =>
  (
    (await page.locator('[role="status"][aria-atomic="true"]').textContent()) ??
    ""
  ).trim();

/** The message the person typed, parked in the queue to go once the Bot's turn ends. */
const queued = (page: Page, words: string) =>
  page.getByRole("button", { name: `Remove queued message: ${words}` });

/** Send what is typed, as Enter sends it. */
async function sendTyped(page: Page, words: string) {
  await box(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(words);
  await sendable(page);
  await page.keyboard.press("Enter");
}

/** A question closed because the conversation went on, with the receipt the server writes on it. */
const movedOn = (one: Request) => {
  one.state = "withdrawn";
  one.version = 2;
  one.receipt = {
    closedAt: new Date(Date.UTC(2026, 11, 31, 11)).toISOString(),
    answeredBy: null,
    via: null,
    version: null,
    reason: "moved_on",
    outcome: "unknown",
    message: null,
  };
};

/** The console's errors in `page`, from now. */
function consoleErrors(page: Page): string[] {
  const said: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") said.push(message.text());
  });
  return said;
}

/**
 * A HELD RUN IS AN EXPECTED OUTCOME, NEVER AN ERROR IN THE CONSOLE. The browser's own line for a 422
 * ("Failed to load resource") is the network's, which no page can silence; these are ours and the SDK's.
 */
const heldLogged = (said: readonly string[]) =>
  said.filter((line) =>
    /REQUEST_WAITING|Agent execution failed|\[CopilotKit\] Error/.test(line),
  );

describe.skipIf(!asked)("the dock's control", () => {
  for (const engine of engines) {
    test(`after a decision the next request takes the keyboard; after the last, the box has it, in ${engine}`, async () => {
      api.requests = [
        approval("older", "Post the notes to #launch"),
        approval("newer", "Send the invite to Sam"),
      ];
      const page = await opened(engine);
      await dock(page).waitFor({ timeout: 20_000 });
      await expectSettled(() => heading(page).textContent()).toBe(
        "Send the invite to Sam",
      );
      await dock(page).getByRole("button", { name: "Allow once" }).click();
      // The next one takes its place, and the keyboard stays with the dock, on it.
      await expectSettled(() => heading(page).textContent()).toBe(
        "Post the notes to #launch",
      );
      await expectSettled(() => keyboardIn(page)).toBe("dock");
      await dock(page).getByRole("button", { name: "Allow once" }).click();
      // The last decided: the dock closes, and the keyboard goes back to the message box.
      await expectSettled(() => dock(page).count()).toBe(0);
      await expectSettled(() => keyboardIn(page)).toBe("box");
      expect(api.answers.map((one) => one.id)).toEqual(["newer", "older"]);
    }, 120_000);

    for (const theme of ["light", "dark"] as const)
      for (const [size, window] of [
        ["laptop", LAPTOP],
        ["phone", PHONE],
      ] as const)
        test(`a failed read keeps what was known, says some may be missing and offers Retry, ${theme}, ${size}, in ${engine}`, async () => {
          api.requests = [
            request({ id: "drafts", subject: "Include drafts?" }),
          ];
          const page = await opened(engine, window, theme);
          await dock(page).waitFor({ timeout: 20_000 });
          // The server fails the next read: what was known stays, and the dock says so.
          api.listFails = true;
          await readAgain(page).catch(() => undefined);
          const alert = dock(page).getByRole("alert");
          await expectSettled(() => alert.textContent()).toContain(
            "Couldn't load all requests. Some may be missing.",
          );
          await expectSettled(() => heading(page).textContent()).toBe(
            "Include drafts?",
          );
          await styleConversation(page);
          await shoot(
            page,
            shots,
            `dock-load-failed-${engine}-${theme}-${size}`,
          );
          // Retry reads again; answered, the warning goes.
          api.listFails = false;
          await alert.getByRole("button", { name: "Retry" }).click();
          await expectSettled(() => dock(page).getByRole("alert").count()).toBe(
            0,
          );
          await expectSettled(() => heading(page).textContent()).toBe(
            "Include drafts?",
          );
        }, 120_000);

    test(`a first read that fails is never an all-clear: the dock says so, and Retry finds what waits, in ${engine}`, async () => {
      api.requests = [request({ id: "drafts", subject: "Include drafts?" })];
      api.listFails = true;
      const page = await opened(engine);
      const alert = dock(page).getByRole("alert");
      await expectSettled(() => alert.textContent()).toContain(
        "Couldn't load all requests.",
      );
      api.listFails = false;
      await alert.getByRole("button", { name: "Retry" }).click();
      await expectSettled(() => heading(page).textContent()).toBe(
        "Include drafts?",
      );
      await expectSettled(() => dock(page).getByRole("alert").count()).toBe(0);
    }, 120_000);

    test(`"yes" in the box is held, never sent: the request it waits on comes forward undecided, the words and the keyboard stay in the box, and it is heard, in ${engine}`, async () => {
      api.requests = [
        request({ id: "drafts", subject: "Include drafts?" }),
        approval("invite", "Send the invite to Sam"),
      ];
      const page = await opened(engine);
      await dock(page).waitFor({ timeout: 20_000 });
      // The approval is the one shown: it is the newest.
      await expectSettled(() => heading(page).textContent()).toBe(
        "Send the invite to Sam",
      );
      await box(page).click();
      await page.keyboard.insertText("yes");
      await sendable(page);
      await page.keyboard.press("Enter");
      // A screen reader hears that it still waits, in the dock's polite live region.
      await expectSettled(() => heard(page)).toContain(
        "Send the invite to Sam",
      );
      // Held on the page, by the server's own rule: no run asked for, nothing posted, nothing granted.
      // at once: the hold is heard above, and nothing was sent before it.
      expect(api.held).toBe(0);
      expect(server.scene().runs).toEqual([]);
      expect(api.answers).toEqual([]);
      // The approval is where the decision is made: forward, with its own Allow.
      await dock(page).getByRole("button", { name: "Allow once" }).waitFor();
      // The words stay in the box, which keeps the keyboard, and nothing says it failed.
      await expectSettled(async () => (await typed(page)).trim()).toBe("yes");
      expect(await keyboardIn(page)).toBe("box");
      await expectSettled(() => page.getByText("wasn't sent").count()).toBe(0);
      await shoot(page, shots, `dock-yes-held-${engine}`);

      // A longer message still sends, as any message does.
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.insertText("yes, but use EMEA");
      await sendable(page);
      await page.keyboard.press("Enter");
      await expectSettled(() => server.scene().runs.length).toBe(1);
      expect(server.scene().runs[0]).toBe("yes, but use EMEA");
      expect(api.answers).toEqual([]);
    }, 120_000);

    /*
     * SEEN ON STAGING: a held "yes" was said only to a screen reader, and a sighted person saw nothing
     * happen. The box now shows why, names it as its description, and is no second live region; the
     * line goes once the person edits the words.
     */
    for (const theme of ["light", "dark"] as const)
      for (const [size, window] of [
        ["laptop", LAPTOP],
        ["phone", PHONE],
      ] as const)
        test(`a held "yes" says why in the box, seen and named as its description, and goes on an edit, ${theme}, ${size}, in ${engine}`, async () => {
          api.requests = [approval("invite", "Send the invite to Sam")];
          const page = await opened(engine, window, theme);
          await dock(page).waitFor({ timeout: 20_000 });
          await box(page).click();
          await page.keyboard.insertText("yes");
          await sendable(page);
          await page.keyboard.press("Enter");
          await expectSettled(() => heard(page)).toContain(
            "Send the invite to Sam",
          );
          const hint = page.locator('[data-slot="composer-hint"] p');
          await hint.waitFor({ timeout: 20_000 });
          // Seen, and the box names it as its description.
          await expectSettled(() => hint.isVisible()).toBe(true);
          const id = await hint.getAttribute("id");
          await expectSettled(() =>
            box(page).getAttribute("aria-describedby"),
          ).toBe(id);
          // No second live region: only the dock's says it.
          expect(
            await hint.evaluate(
              (element) =>
                element.closest(
                  '[role="status"], [role="alert"], [aria-live]',
                ) !== null,
            ),
          ).toBe(false);
          await styleConversation(page);
          await shoot(page, shots, `dock-yes-hint-${engine}-${theme}-${size}`);
          // Edited: the line goes, and the box names nothing.
          await box(page).click();
          await page.keyboard.insertText(", but use EMEA");
          await expectSettled(() =>
            page.locator('[data-slot="composer-hint"]').count(),
          ).toBe(0);
          await expectSettled(() =>
            box(page).getAttribute("aria-describedby"),
          ).toBeNull();
        }, 120_000);

    /*
     * FOUND ON STAGING (1 Jan 2027): an approval waits inside the Bot's run, so the run is still going
     * and the box queues what is sent. "yes" was queued on the page, where the server's hold never saw
     * it, and posted as a message once the approval was decided. Closed questions sat beside it in the
     * dock ("Closed when the conversation went on"): they wait on nobody and hold nothing.
     */
    test(`"yes" while an approval waits inside a run still going is held, never queued, and never posts after the decision, in ${engine}`, async () => {
      const drafts = request({ id: "drafts", subject: "Include drafts?" });
      const owner = request({ id: "owner", subject: "Who owns billing?" });
      api.requests = [drafts, owner];
      const page = await opened(engine);
      const said = consoleErrors(page);
      await dock(page).waitFor({ timeout: 20_000 });
      // The Bot's turn: under way, and kept so.
      server.holdsRuns(true);
      await sendTyped(page, "Book the room");
      await page
        .locator('[data-slot="composer-stop"]')
        .waitFor({ timeout: 30_000 });
      // The conversation went on: both questions close, and the run asks for an approval.
      movedOn(drafts);
      movedOn(owner);
      api.requests.push(approval("settings", "Change your settings"));
      await readAgain(page);
      await expectSettled(() => heading(page).textContent()).toBe(
        "Change your settings",
      );

      await sendTyped(page, "yes");
      // Held: heard, the words in the box, nothing queued, nothing sent.
      await expectSettled(() => heard(page)).toContain("Change your settings");
      await expectSettled(async () => (await typed(page)).trim()).toBe("yes");
      // at once: held before anything is parked, so nothing is queued now or later.
      expect(await queued(page, "yes").count()).toBe(0);
      expect(api.held).toBe(0);
      await shoot(page, shots, `dock-yes-held-in-run-${engine}`);

      // Decided on its card; the turn ends.
      await dock(page)
        .getByRole("button", { name: /^(Deny|Decline)$/ })
        .click();
      await expectSettled(() => api.answers.map((one) => one.id)).toEqual([
        "settings",
      ]);
      server.holdsRuns(false);
      server.finishRun();
      await expectSettled(() =>
        page.locator('[data-slot="composer-stop"]').count(),
      ).toBe(0);
      // Only what the person sends on purpose goes: the "yes" never does.
      await sendTyped(page, "Use the small room");
      await expectSettled(() => server.scene().runs).toEqual([
        "Book the room",
        "Use the small room",
      ]);
      expect(heldLogged(said)).toEqual([]);
    }, 120_000);

    test(`"yes" queued before a request came is held when the turn ends, back in the box, never posted nor joined to the next message, in ${engine}`, async () => {
      const page = await opened(engine);
      server.holdsRuns(true);
      await sendTyped(page, "Book the room");
      await page
        .locator('[data-slot="composer-stop"]')
        .waitFor({ timeout: 30_000 });
      // Nothing waits yet: "yes" is an ordinary message, queued behind the turn.
      await sendTyped(page, "yes");
      await queued(page, "yes").waitFor({ timeout: 30_000 });
      // Then the Bot asks, and its turn ends with the question open.
      api.requests = [request({ id: "room", subject: "Which room?" })];
      await readAgain(page);
      await expectSettled(() => heading(page).textContent()).toBe(
        "Which room?",
      );
      server.holdsRuns(false);
      server.finishRun();
      /*
       * The queue would have sent it now: held instead, back in the box ahead of anything there, and
       * heard. (A turn this scene held open also hands its own message back to the box as it ends,
       * with no "yes" at all, so the box is read for what leads it.)
       */
      await expectSettled(async () => (await typed(page)).trim()).toMatch(
        /^yes\b/,
      );
      await expectSettled(() => queued(page, "yes").count()).toBe(0);
      await expectSettled(() => heard(page)).toContain("Which room?");
      // at once: held on the page before it was sent (the box has it back, above).
      expect(api.held).toBe(0);
      expect(server.scene().runs).toEqual(["Book the room"]);
      // What the person sends next goes alone, never with the held "yes" in front of it.
      await sendTyped(page, "use EMEA");
      await expectSettled(() => server.scene().runs).toEqual([
        "Book the room",
        "use EMEA",
      ]);
    }, 120_000);

    test(`a request the page hadn't read yet: the server holds "yes", the words come back, and nothing is logged as an error, in ${engine}`, async () => {
      const page = await opened(engine);
      const said = consoleErrors(page);
      // Raised as the message went: only the server knows of it, and it holds the run.
      api.unlisted = [approval("invite", "Send the invite to Sam")];
      await sendTyped(page, "yes");
      await expectSettled(() => api.held).toBe(1);
      await expectSettled(async () => (await typed(page)).trim()).toBe("yes");
      await expectSettled(() => page.getByText("wasn't sent").count()).toBe(0);
      // at once: the held run is over (the words are back, above), and nothing ran.
      expect(server.scene().runs).toEqual([]);
      expect(heldLogged(said)).toEqual([]);
    }, 120_000);

    test(`T2: a reply is kept apart from the box's draft; Escape brings the draft back; the reply is that version's alone, in ${engine}`, async () => {
      api.requests = [
        request({ id: "billing", subject: "Which team owns billing PRs?" }),
      ];
      const page = await opened(engine);
      await dock(page).waitFor({ timeout: 20_000 });
      await box(page).click();
      await page.keyboard.insertText("Check the mobile build too");

      await dock(page).getByRole("button", { name: "Write a reply" }).click();
      await expectSettled(() => replying(page).innerText()).toBe("");
      await replying(page).click();
      await page.keyboard.insertText("Only the payments team");
      // Escape in the box: the reply closes, kept; the box's own draft comes back.
      await page.keyboard.press("Escape");
      await expectSettled(() => typed(page)).toBe("Check the mobile build too");
      await dock(page).getByRole("button", { name: "Resume reply" }).waitFor();

      // Kept across a reload, for that request at that version.
      await page.reload();
      await dock(page).waitFor({ timeout: 20_000 });
      await dock(page).getByRole("button", { name: "Resume reply" }).click();
      await expectSettled(() => replying(page).innerText()).toBe(
        "Only the payments team",
      );
      await page.keyboard.press("Escape");
      await expectSettled(() => typed(page)).toBe("Check the mobile build too");

      // The Bot changed its request (a new version): the reply written for the old one isn't its.
      const changed = api.requests[0];
      if (changed) {
        changed.version = 2;
        changed.subject = "Which team owns billing and refunds PRs?";
      }
      await page.reload();
      await dock(page).waitFor({ timeout: 20_000 });
      await expectSettled(() => heading(page).textContent()).toBe(
        "Which team owns billing and refunds PRs?",
      );
      await dock(page).getByRole("button", { name: "Write a reply" }).click();
      await expectSettled(() => replying(page).innerText()).toBe("");
      expect(api.answers).toEqual([]);
      expect(server.scene().runs).toEqual([]);
    }, 120_000);

    test(`T3: a question answered in the Inbox closes every copy; the next keeps its own subject and choices, in ${engine}`, async () => {
      api.requests = [
        request({
          id: "region",
          subject: "Which region first?",
          message: "Which region should the launch start in?",
          options: ["EMEA", "APAC"],
        }),
        request({
          id: "signups",
          subject: "Signups by channel or plan?",
          message: "Should I break down signups by channel or by plan?",
          options: ["By channel", "By plan"],
        }),
      ];
      const page = await opened(engine);
      await dock(page).waitFor({ timeout: 20_000 });
      await expectSettled(() => heading(page).textContent()).toBe(
        "Signups by channel or plan?",
      );

      // To the Inbox, where the same question waits, and answered there.
      await go(page, "/inbox", { entry: "question:signups" });
      const row = page.locator(
        '[data-inbox-page] article.inbox-row[data-entry-key="question:signups"]',
      );
      await row.waitFor({ timeout: 20_000 });
      // Opened on it by the link; opened by hand only where the page didn't.
      const toggle = row.locator(".inbox-review-toggle");
      await toggle.waitFor();
      if ((await toggle.getAttribute("aria-expanded")) !== "true")
        await toggle.click();
      await expectSettled(() => toggle.getAttribute("aria-expanded")).toBe(
        "true",
      );
      const chips = row.getByRole("group", { name: "Suggested replies" });
      await expectSettled(() =>
        chips.getByRole("button").allTextContents(),
      ).toEqual(["By channel", "By plan"]);
      await chips.getByRole("button", { name: "By plan" }).click();
      await expectSettled(() => api.answers.length).toBe(1);
      expect(api.answers[0]).toEqual({
        id: "signups",
        body: { version: 1, response: "By plan" },
      });
      await styleConversation(page);
      await shoot(page, shots, `inbox-answered-${engine}`);

      // Back to the Bot: one decision closed every copy; the next is its own question.
      await go(page, `/channel/${CONVERSATION}`);
      await dock(page).waitFor({ timeout: 20_000 });
      await expectSettled(() => heading(page).textContent()).toBe(
        "Which region first?",
      );
      await expectSettled(() =>
        dock(page).locator(".rd-choices button").allTextContents(),
      ).toEqual(["EMEA", "APAC", "Write a reply"]);
      await expectSettled(() => dock(page).textContent()).not.toContain(
        "By plan",
      );
      await shoot(page, shots, `dock-after-inbox-${engine}`);
      expect(api.answers).toHaveLength(1);
    }, 120_000);

    /*
     * FOUND ON STAGING (build 345, 1 Jan 2027, WebKit): two questions closed when the conversation went
     * on stayed in the dock as receipts after the last open request was denied, and the page reported
     * "ResizeObserver loop completed with undelivered notifications" as the dock changed.
     */
    for (const [theme, size, window] of [
      ["light", "laptop", LAPTOP],
      ["light", "phone", PHONE],
      ["dark", "laptop", LAPTOP],
    ] as const)
      test(`ended requests leave the dock, it closes after the last, and nothing loops while it opens, changes and closes, ${theme}, ${size}, in ${engine}`, async () => {
        api.requests = [
          approval("share", "Share the report with Marketing"),
          request({
            id: "city",
            subject: "Which city should the offsite be in?",
          }),
          request({
            id: "day",
            subject: "Which day should the offsite start?",
          }),
        ];
        const page = await opened(engine, window, theme);
        const seen = loopsOf.get(page) ?? [];
        // The app's own styles, before the dock moves: the glass and the transcript under it.
        await styleConversation(page);

        // Opens, on the newest.
        await dock(page).waitFor({ timeout: 20_000 });
        await expectSettled(() => dock(page).getAttribute("data-count")).toBe(
          "3",
        );
        await expectSettled(() => heading(page).textContent()).toBe(
          "Which day should the offsite start?",
        );
        await shoot(page, shots, `dockclean-open-${engine}-${theme}-${size}`);

        // Changes: a reply opens and closes, and the next request comes.
        await dock(page).getByRole("button", { name: "Write a reply" }).click();
        await replying(page).waitFor();
        await page.keyboard.press("Escape");
        await expectSettled(() => replying(page).count()).toBe(0);
        await dock(page).getByRole("button", { name: "Next request" }).click();
        await expectSettled(() => heading(page).textContent()).not.toBe(
          "Which day should the offsite start?",
        );

        // The conversation goes on: a message, and the Bot's answer under it.
        await box(page).click();
        await page.keyboard.insertText("Let's pick the city and day later");
        await sendable(page);
        await page.keyboard.press("Enter");
        await expectSettled(() => server.scene().runs.length).toBe(1);
        await page.getByText("On it.").first().waitFor({ timeout: 20_000 });
        // The two questions close as it goes on (the city first, the day five minutes on): they leave
        // the requests, and while the approval still waits they show over it as receipts, the newest
        // close first, said the one way their cards and Inbox say it, with no "Outcome unknown".
        withdraw(
          api.requests.find((one) => one.id === "city"),
          "moved_on",
        );
        withdraw(
          api.requests.find((one) => one.id === "day"),
          "moved_on",
          5,
        );
        await readAgain(page);
        await expectSettled(() => dock(page).getAttribute("data-count")).toBe(
          "1",
        );
        await expectSettled(() => heading(page).textContent()).toBe(
          "Share the report with Marketing",
        );
        const receipts = () =>
          dock(page)
            .locator("[data-slot='request-receipt']")
            .evaluateAll((all) =>
              all.map((one) => [
                one.getAttribute("data-request-id"),
                one.getAttribute("aria-label"),
              ]),
            );
        await expectSettled(receipts).toEqual([
          ["day", "Closed when the conversation went on"],
          ["city", "Closed when the conversation went on"],
        ]);
        await shoot(page, shots, `dockclean-ended-${engine}-${theme}-${size}`);

        // The last is denied: the dock closes, receipts and all, with nothing left behind.
        await dock(page).getByRole("button", { name: "Deny" }).click();
        await expectSettled(() => dock(page).count()).toBe(0);
        await expectSettled(() =>
          page.locator("[data-slot='request-receipts']").count(),
        ).toBe(0);
        await shoot(page, shots, `dockclean-closed-${engine}-${theme}-${size}`);
        expect(api.answers.map((one) => one.id)).toEqual(["share"]);

        // No ResizeObserver loop at any step.
        expect(await resizeLoops(page, seen)).toEqual([]);
      }, 120_000);
  }
});
