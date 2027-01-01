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
 * - "yes" sent in the message box while a request waits is held by the server, never sent: the
 *   request comes forward, undecided, the words stay in the box and it is heard; a longer message
 *   still sends (R50);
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
    const waiting = open()[0];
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
});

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
  atTestEnd(() => page.close());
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

const readAgain = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { readRequestsAgain: () => Promise<void> }
    ).readRequestsAgain(),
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
      // Held by the server: no run started, nothing posted, nothing granted.
      await expectSettled(() => api.held).toBe(1);
      expect(server.scene().runs).toEqual([]);
      expect(api.answers).toEqual([]);
      // The approval is where the decision is made: forward, with its own Allow.
      await dock(page).getByRole("button", { name: "Allow once" }).waitFor();
      // The words stay in the box, which keeps the keyboard, and nothing says it failed.
      await expectSettled(async () => (await typed(page)).trim()).toBe("yes");
      expect(await keyboardIn(page)).toBe("box");
      await expectSettled(() => page.getByText("wasn't sent").count()).toBe(0);
      // A screen reader hears that it still waits, in the dock's polite live region.
      await expectSettled(
        async () =>
          (
            (await page
              .locator('[role="status"][aria-atomic="true"]')
              .textContent()) ?? ""
          ).trim().length > 0,
      ).toBe(true);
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
  }
});
