import { afterAll, beforeAll, describe, expect } from "bun:test";
import { REPLY_TO_PROP } from "@openbot/shared/orchestration";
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
/** The person's coordinator, OpenBot's own Chief of Staff Bot: never offered by @ in the new design. */
const CHIEF = {
  ...LEAD,
  id: "chief",
  name: "Chief of Staff",
  packageBotId: null,
};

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

/** A request of another kind, raised `minute` minutes past the hour (a later one is newer). */
const raised = (
  id: string,
  minute: number,
  over: Record<string, unknown>,
): typeof WAITING & Record<string, unknown> => {
  const when = new Date(Date.UTC(2026, 11, 31, 10, minute)).toISOString();
  return {
    ...WAITING,
    id,
    raisedAt: when,
    updatedAt: when,
    options: [],
    source: { kind: String(over.kind ?? "question"), id },
    ...over,
  };
};
const SEND_NOTE = raised("a-send", 5, {
  kind: "approval",
  subject: "Send the renewal note to Northwind",
  message: "Sending something to other people asks you first.",
  allowedDecisions: ["allow_once", "deny"],
});
const AT_LIMIT = raised("p-limit", 7, {
  kind: "run_limit",
  subject: "Keep going on the pricing page?",
  allowedChoices: ["keep_going", "stop"],
  // Answered in the dock on the Keep going? card, whose heading takes the focus.
  pausedRun: {
    id: "0123456789abcdef0123456789abcdef",
    reason: "step_limit",
    verdict: "progressing",
    steps: 25,
    host: { kind: "conversation", title: null },
    summary: "Compared 4 of the 6 plans on the pricing page.",
  },
});
/** An approval a task waits on: a reply to it goes to the conversation, marked for that task (R33). */
const TASK_ASKS = raised("a-billing", 8, {
  kind: "approval",
  subject: "Send the billing summary to Finance",
  message: "Sending something to other people asks you first.",
  allowedDecisions: ["allow_once", "deny"],
  job: {
    taskId: "task-billing",
    runId: null,
    title: "Billing review",
    state: "waiting",
    canStop: false,
  },
});
const YOURS_TO_DO = raised("a-sign-in", 6, {
  kind: "approval",
  subject: "Sign in to the billing portal",
  canAnswer: false,
  answeredIn: "conversation",
  allowedDecisions: [],
});

/** What the server lists as waiting on the person: the question, unless a test says otherwise. */
let waitingNow: unknown[] = [WAITING];

/** The person's jobs, where a test names them; otherwise the task list isn't answered, as before. */
let jobsNow: unknown[] | null = null;

/** The thread the subthread holds, where a test names one; otherwise the scene's own. */
let threadNow: readonly unknown[] | null = null;

/** The job the Bot does in the driven subthread, as the task list answers it. */
const subthreadJob = (over: Record<string, unknown>) => ({
  id: "task-pricing",
  botId: BOT_ID,
  conversationId: CONVERSATION,
  threadId: "launch-thread",
  title: "Pricing page draft",
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: "main-general",
  status: "working",
  stopReason: null,
  failure: null,
  failedAt: null,
  stoppedAt: null,
  workingSince: null,
  tryingAgainAt: null,
  lastActivityAt: at,
  next: null,
  resolvedAt: null,
  createdAt: at,
  updatedAt: at,
  ...over,
});

/** The adds and sends the page asked of the server, in order, each as its path under the organization. */
let written: { path: string; body: unknown }[] = [];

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
    return json({ bots: [LEAD, SALES, CHIEF], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/chief-of-staff`)
    return json({ chiefOfStaff: { botId: CHIEF.id, builtIn: true } });
  if (path === `${ORGANIZATION}/bots/${SALES.id}`) return json({ bot: SALES });
  // A Bot added to the conversation, and a message sent to its Bots, as the server takes them.
  if (
    request.method === "POST" &&
    /^\/conversations\/[^/]+\/(bots|messages)$/.test(
      path.slice(ORGANIZATION.length),
    )
  ) {
    const body = (await request.json()) as Record<string, unknown>;
    written.push({ path: path.slice(ORGANIZATION.length), body });
    return path.endsWith("/bots")
      ? Response.json({ botId: body.botId }, { status: 201 })
      : Response.json({ id: body.id }, { status: 202 });
  }
  if (path === `${ORGANIZATION}/people/me/requests`)
    return json({
      requests: waitingNow,
      counts: { open: waitingNow.length, later: 0 },
      nextCursor: null,
    });
  // The person's jobs, where a test names them: the subthread's own, as the task list answers it.
  if (path === `${ORGANIZATION}/tasks` && jobsNow !== null)
    return json({ tasks: jobsNow, nextCursor: null });
  // The subthread's thread, where a test names one, as the history store answers it.
  if (threadNow !== null && /\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: threadNow });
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
  /**
   * `taken`: a subthread the person took over; `driven`: one its Bot drives, with the driver bar in
   * place of the box (the fixture's `?place=`).
   */
  place = "main",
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
  await page.goto(
    `${server.origin}/channel/${CONVERSATION}?theme=${theme}&place=${place}`,
  );
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  // A driven subthread draws its bar while its job is under way, and the box once it has ended.
  await (place === "driven"
    ? page.locator('[data-slot="driver-bar"]').or(box(page)).first()
    : box(page)
  ).waitFor();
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
            '[contenteditable="true"][aria-label^="Message"]',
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
 * A Bot picked from the @ list is followed by a space, as Slack, Teams and ChatGPT leave one, so the
 * next word typed stands apart from the tag and never runs into it ("@Salesword"). The same message
 * box in a main chat, a subthread the person took over, and (the same component) a group.
 */
describe.skipIf(!asked)("a Bot picked from the @ list", () => {
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`is followed by a space, so the next word stands apart, on a ${size} in ${engine}`, async () => {
        for (const place of ["main", "taken"]) {
          const page = await open(engine, window, "light", place);
          // Styled first, as the app's build styles it: the box keeps its spaces (`pre-wrap`),
          // where an unstyled one folds a space at the end of a line into nothing.
          await styleConversation(page);
          await box(page).click();
          await page.keyboard.type("@Sal");
          await page
            .getByRole("option", { name: SALES.name })
            .click({ timeout: 20_000 });
          await page.keyboard.type("word");
          await styleConversation(page);
          // innerText inserts line breaks around flex children. Check the actual space, that
          // both the chip and the word fit on one line, and what copying the draft gives.
          const expected = `@${SALES.name} word`;
          await expectSettled(() =>
            box(page).evaluate((editor) => ({
              text: editor.textContent?.replace(/ /g, " "),
              height: editor.scrollHeight,
            })),
          ).toEqual({ text: expected, height: 24 });
          await shoot(page, shots, `at-pick-space-${place}-${size}-${engine}`);
          const copied = await box(page).evaluate((editor) => {
            globalThis.getSelection()?.selectAllChildren(editor);
            const clipboardData = new DataTransfer();
            editor.dispatchEvent(
              new ClipboardEvent("copy", {
                bubbles: true,
                cancelable: true,
                clipboardData,
              }),
            );
            return clipboardData.getData("text/plain");
          });
          expect(copied).toBe(expected);
          await page.close();
        }
      });
});

/*
 * WHOM @ OFFERS, THE ONE RULE (shared/mentionable.ts): every Bot the person can use now, in any
 * conversation, never only the Bots already in it. A conversation from before main chats offered its
 * own Bot alone, so a Bot the person uses every day couldn't be tagged there. The coordinator's Bot
 * is never offered, as no list of the person's Bots shows it.
 */
describe.skipIf(!asked)(
  "a conversation from before main chats, its @ list",
  () => {
    for (const engine of engines)
      for (const [size, window] of [
        ["laptop", LAPTOP],
        ["phone", PHONE],
      ] as const)
        test(`offers every Bot the person can use, not only its own, and never the coordinator's, on a ${size} in ${engine}`, async () => {
          const page = await open(engine, window, "light", "older");
          await styleConversation(page);
          await box(page).click();
          await page.keyboard.type("@");
          await page
            .getByRole("option", { name: SALES.name })
            .waitFor({ timeout: 20_000 });
          await expectSettled(async () =>
            (
              await page
                .locator('[role="option"]')
                .evaluateAll((options) =>
                  options.map((option) => option.textContent?.trim() ?? ""),
                )
            ).map((text) =>
              [LEAD.name, SALES.name, CHIEF.name].find((name) =>
                text.includes(name),
              ),
            ),
          ).toEqual([LEAD.name, SALES.name]);
          await shoot(page, shots, `older-at-list-${size}-${engine}`);
          await page.close();
        });
  },
);

/*
 * A SUBTHREAD GROWS A BOT (the design's "Add to this subthread"): a Bot picked from the @ list that
 * isn't in it is added first (addConversationBot, which the server now takes for the person's own
 * subthread), then the message goes to it, and the conversation opens as the group it became. On
 * staging the add answered 404, and the message never went.
 */
describe.skipIf(!asked)("a Bot tagged from the @ list and sent", () => {
  for (const engine of engines)
    test(`in a subthread is added to it before the message goes to it, and it opens as a group, in ${engine}`, async () => {
      written = [];
      const page = await open(engine, LAPTOP, "light", "taken");
      await styleConversation(page);
      await box(page).click();
      await page.keyboard.type("Work with @Sal");
      await page
        .getByRole("option", { name: SALES.name })
        .click({ timeout: 20_000 });
      await page.keyboard.type("on the pricing page");
      await page.keyboard.press("Enter");
      await expectSettled(async () => ({
        written: written.map((one) => one.path),
        added: written[0]?.body,
        sent: (written[1]?.body as { botId?: string } | undefined)?.botId,
        at: new URL(page.url()).pathname,
      })).toEqual({
        written: [
          `/conversations/${CONVERSATION}/bots`,
          `/conversations/${CONVERSATION}/messages`,
        ],
        added: { botId: SALES.id },
        sent: SALES.id,
        at: `/group/${CONVERSATION}`,
      });
      await page.close();
    });
  /*
   * A main chat never grows a Bot (the design keeps it the person's and its Bot's alone): the tag
   * goes to the main chat's own Bot, which hands the work out, and add-a-Bot is never asked there.
   */
  for (const engine of engines)
    test(`in a main chat goes to its own Bot, and no Bot is added to it, in ${engine}`, async () => {
      written = [];
      const runs = server.scene().posted.length;
      const page = await open(engine, LAPTOP, "light", "main");
      await styleConversation(page);
      await box(page).click();
      await page.keyboard.type("Work with @Sal");
      await page
        .getByRole("option", { name: SALES.name })
        .click({ timeout: 20_000 });
      await page.keyboard.type("on the pricing page");
      await page.keyboard.press("Enter");
      await expectSettled(async () => ({
        ran: server.scene().posted.length > runs,
        written: written.map((one) => one.path),
        at: new URL(page.url()).pathname,
      })).toEqual({
        ran: true,
        written: [],
        at: `/channel/${CONVERSATION}`,
      });
      await page.close();
    });
});

/*
 * The design's `.pickHead`: in a main chat the list @ opens is headed "Work with another Bot", over
 * the Bots it offers, in the app's small type a menu's section label uses, and stays in view.
 */
describe.skipIf(!asked)("a Bot's main chat, its @ list", () => {
  for (const engine of engines)
    for (const [size, window] of [
      ["laptop", LAPTOP],
      ["phone", PHONE],
    ] as const)
      test(`is headed Work with another Bot, over its Bots, on a ${size} in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          const page = await open(engine, window, theme);
          await box(page).click();
          await page.keyboard.type("@");
          const list = page.getByRole("listbox", { name: "@ suggestions" });
          const group = list.getByRole("group", {
            name: "Work with another Bot",
          });
          await group
            .getByRole("option", { name: SALES.name })
            .waitFor({ timeout: 20_000 });
          await styleConversation(page);
          const drawn = await group.evaluate((element) => {
            const heading = element.firstElementChild;
            const option = element.querySelector('[role="option"]');
            const list = element.closest('[role="listbox"]');
            if (!heading || !option || !list) return null;
            const top = heading.getBoundingClientRect();
            const row = option.getBoundingClientRect();
            const frame = list.getBoundingClientRect();
            // The app's small type, the size a menu's section label is set in.
            const small = document.createElement("span");
            small.className = "text-xs";
            document.body.append(small);
            const labelSize = getComputedStyle(small).fontSize;
            small.remove();
            return {
              words: heading.textContent,
              above: top.bottom <= row.top + 0.5,
              inside: top.top >= frame.top - 0.5 && top.height > 0,
              menuType: getComputedStyle(heading).fontSize === labelSize,
            };
          });
          expect(drawn).toEqual({
            words: "Work with another Bot",
            above: true,
            inside: true,
            menuType: true,
          });
          await shoot(
            page,
            shots,
            `main-chat-at-list-${size}-${theme}-${engine}`,
          );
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
/** What waits on the person in a subthread its Bot drives, and what the bar says for it. */
const WAITS = [
  { what: "an approval", requests: [SEND_NOTE], review: "Review approval" },
  // Newest first, as the server lists them: the run at its limit is what the bar names.
  {
    what: "a paused run",
    requests: [AT_LIMIT, SEND_NOTE],
    review: "Review pause",
  },
  { what: "a request", requests: [YOURS_TO_DO], review: "Review request" },
  { what: "a question", requests: [WAITING], review: null },
  { what: "nothing", requests: [], review: null },
] as const;

/** The driver bar's parts, where they are and how they are drawn. */
const driverBar = (page: Page) =>
  page.locator('[data-slot="driver-bar"]').evaluate((bar) => {
    const rect = (element: Element | null) => {
      const r = element?.getBoundingClientRect();
      return r
        ? {
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
          }
        : null;
    };
    const review = bar.querySelector('[data-slot="driver-review"]');
    const takeOver = bar.querySelector('[data-slot="driver-take-over"]');
    // What a press on each lands on: the control itself, never the dock's glass over it.
    const pressed = (element: Element | null) => {
      const r = element?.getBoundingClientRect();
      if (!r) return true;
      const hit = document.elementFromPoint(
        r.left + r.width / 2,
        r.top + r.height / 2,
      );
      return hit !== null && element?.contains(hit) === true;
    };
    return {
      reachable: pressed(review) && pressed(takeOver),
      // Drawn in the message box's frame, as the design's bar sits in its `#composer`.
      framed:
        bar.closest('[data-slot="composer"][data-glass]') !== null &&
        bar.getBoundingClientRect().bottom <= window.innerHeight,
      words: bar.firstElementChild?.textContent ?? "",
      asksUser: bar.hasAttribute("data-asks-user"),
      orb: bar.querySelector("[data-palette], [data-slot=bot-orb]") !== null,
      name: rect(bar.querySelector("bdi")),
      review: rect(review),
      reviewSize: review ? getComputedStyle(review).fontSize : null,
      takeOverFace: takeOver
        ? getComputedStyle(takeOver).backgroundColor
        : null,
    };
  });

describe.skipIf(!asked)(
  "a subthread its Bot drives, while something waits on the person",
  () => {
    for (const engine of engines)
      for (const [size, window] of [
        ["laptop", LAPTOP],
        ["phone", PHONE],
      ] as const) {
        test(`the bar says what waits, Review in place of "is driving", on a ${size} in ${engine}`, async () => {
          try {
            for (const theme of ["light", "dark"] as const)
              for (const wait of WAITS) {
                waitingNow = [...wait.requests];
                const page = await open(engine, window, theme, "driven");
                const bar = page.locator('[data-slot="driver-bar"]');
                if (wait.review) {
                  await expectSettled(() =>
                    bar.getByRole("button", { name: wait.review }).count(),
                  ).toBe(1);
                  // Styled once Review is drawn: the build styles the classes on the page.
                  await styleConversation(page);
                  const drawn = await driverBar(page);
                  // Review takes the place of "is driving", right after the Bot's name, on its line.
                  expect(drawn.words).not.toContain("is driving");
                  expect(drawn.orb).toBe(true);
                  if (!drawn.name || !drawn.review)
                    throw new Error("no name or Review");
                  // At a computer on the name's line; in a phone's column it may wrap under the
                  // name, as the design's row wraps (`flex-wrap`, 8px apart).
                  if (size === "laptop") {
                    expect(drawn.review.left).toBeGreaterThanOrEqual(
                      drawn.name.right,
                    );
                    expect(drawn.review.top).toBeLessThan(drawn.name.bottom);
                  } else
                    expect(
                      drawn.review.left >= drawn.name.right ||
                        drawn.review.top >= drawn.name.bottom - 1,
                    ).toBe(true);
                  expect(drawn.reviewSize).toBe("13px");
                  // 36px tall; 44px square where a finger presses it.
                  if (size === "phone") {
                    expect(drawn.review.height).toBeGreaterThanOrEqual(44);
                    expect(drawn.review.width).toBeGreaterThanOrEqual(44);
                  } else expect(drawn.review.height).toBeGreaterThanOrEqual(36);
                  // It asks the person, so Take over goes quiet beside it.
                  expect(drawn.asksUser).toBe(true);
                  expect(drawn.takeOverFace).toBe("rgba(0, 0, 0, 0)");
                } else if (wait.requests.length > 0) {
                  // A question: the Bot is driving, no orb, no Review; it is answered where it is asked.
                  await page
                    .getByRole("region", { name: "Pending requests" })
                    .waitFor({ timeout: 20_000 });
                  await expectSettled(
                    async () => (await driverBar(page)).asksUser,
                  ).toBe(true);
                  await styleConversation(page);
                  const drawn = await driverBar(page);
                  expect(drawn.words).toBe(`${LEAD.name} is driving`);
                  expect(drawn.orb).toBe(false);
                  expect(drawn.review).toBeNull();
                  expect(drawn.takeOverFace).toBe("rgba(0, 0, 0, 0)");
                } else {
                  await expectSettled(
                    async () => (await driverBar(page)).words,
                  ).toBe(`${LEAD.name} is driving`);
                  await styleConversation(page);
                  const drawn = await driverBar(page);
                  expect(drawn.orb).toBe(true);
                  expect(drawn.asksUser).toBe(false);
                  expect(drawn.takeOverFace).not.toBe("rgba(0, 0, 0, 0)");
                }
                // In the box's frame, whole on the screen, and the dock above never over it.
                const placed = await driverBar(page);
                expect([placed.framed, placed.reachable]).toEqual([true, true]);
                await shoot(
                  page,
                  shots,
                  `driver-waiting-${wait.what.replace(/\W+/g, "-")}-${size}-${theme}-${engine}`,
                );
                await page.close();
              }
          } finally {
            waitingNow = [WAITING];
          }
        });

        test(`Review brings the waiting request forward, its title focused, on a ${size} in ${engine}`, async () => {
          try {
            waitingNow = [AT_LIMIT, SEND_NOTE];
            const page = await open(engine, window, "light", "driven");
            const dock = page.getByRole("region", { name: "Pending requests" });
            await dock.waitFor({ timeout: 20_000 });
            await page
              .locator('[data-slot="driver-bar"]')
              .getByRole("button", { name: "Review pause" })
              .waitFor();
            await styleConversation(page);
            // The person moves the dock on to the approval behind it.
            await dock.getByRole("button", { name: "Next request" }).click();
            await page.locator("#request-title-a-send").waitFor();
            await page
              .locator('[data-slot="driver-bar"]')
              .getByRole("button", { name: "Review pause" })
              .click();
            // The run at its limit, again: its title takes the focus, in view, and it is lit.
            await expectSettled(() =>
              page.evaluate(() => document.activeElement?.id ?? ""),
            ).toBe("request-title-p-limit");
            const title = await edges(page, "#request-title-p-limit");
            expect(title.top).toBeGreaterThanOrEqual(0);
            expect(title.bottom).toBeLessThanOrEqual(window.height);
            await expectSettled(() =>
              page
                .locator('[data-slot="request-dock"]')
                .evaluate((element) => element.hasAttribute("data-spotlight")),
            ).toBe(true);
            await shoot(page, shots, `driver-review-${size}-${engine}`);
            await page.close();
          } finally {
            waitingNow = [WAITING];
          }
        });
      }
  },
);

/**
 * A SUBTHREAD'S BOT DRIVES IT ONLY WHILE ITS JOB IS UNDER WAY. Found on staging (1.5): a job whose
 * request at the Bot's browser had ended, and one the person stopped, still read "{Bot} is driving"
 * with Take over. Once the job has ended there is no driver bar at all, and the message box is the
 * person's; where the person stopped it, the step their Stop cut off says Stopped, not interrupted.
 * At work, the bar drives, as before.
 */
const CUT_OFF =
  "Outcome unknown: this call was started, and the run was cut off before its result was recorded. Nobody knows whether it happened. If it only reads, make it again. If it changes something, do not make it again yet: read the app first to check whether the change is already there, and only make it if it is not.";
/** The staging subthread's thread, in the history store's dialect: a step, and the one Stop cut off. */
const STOPPED_THREAD = [
  { id: "brief", role: "user", content: "Draft the pricing page." },
  {
    id: "a-search",
    role: "assistant",
    content: null,
    toolCalls: [
      {
        id: "search",
        name: "mcp__parallel__web_search",
        args: JSON.stringify({ objective: "competitor pricing" }),
      },
    ],
  },
  {
    id: "r-search",
    role: "tool",
    toolCallId: "search",
    content: JSON.stringify({
      search_id: "search_1",
      results: [
        {
          url: "https://example.com/pricing",
          title: "Pricing",
          excerpts: ["Three plans."],
        },
      ],
    }),
  },
  {
    id: "a-fetch",
    role: "assistant",
    content: null,
    toolCalls: [
      {
        id: "fetch",
        name: "mcp__parallel__web_fetch",
        args: JSON.stringify({ urls: ["https://example.com/pricing"] }),
      },
    ],
  },
  { id: "r-fetch", role: "tool", toolCallId: "fetch", content: CUT_OFF },
  // No message of the Stop's: its line is a notice the thread never holds, served on the task.
];
const JOB_STATES = [
  {
    what: "at work",
    job: { status: "working", jobState: "at_work" },
    words: `${LEAD.name} is driving`,
    buttons: ["Take over", "Stop Pricing page draft"],
    thread: null,
  },
  {
    what: "couldn't finish",
    job: {
      status: "failed",
      jobState: "failed",
      failure:
        "the request for you in the Bot's browser ended before anyone answered it",
      failedAt: at,
    },
    words: null,
    buttons: [],
    thread: null,
  },
  {
    what: "stopped",
    job: {
      status: "failed",
      jobState: "stopped",
      failure: "You stopped it.",
      failedAt: at,
      stoppedAt: at,
      ending: {
        text: "Stopped, as you asked. It hadn't finished a step yet.",
        at,
      },
    },
    words: null,
    buttons: [],
    thread: STOPPED_THREAD,
  },
] as const;

describe.skipIf(!asked)(
  "a subthread its Bot drives, by where its job stands",
  () => {
    for (const engine of engines)
      for (const [size, window] of [
        ["laptop", LAPTOP],
        ["phone", PHONE],
      ] as const)
        for (const state of JOB_STATES)
          test(`${state.what}: ${state.words ? "the bar says so" : "no driver bar"}, on a ${size} in ${engine}`, async () => {
            try {
              waitingNow = [];
              jobsNow = [subthreadJob(state.job)];
              threadNow = state.thread;
              const page = await open(engine, window, "light", "driven");
              const bar = page.locator('[data-slot="driver-bar"]');
              try {
                if (state.words) {
                  await expectSettled(
                    async () => (await driverBar(page)).words,
                  ).toBe(state.words);
                  await expectSettled(
                    async () => (await bar.getByRole("button").all()).length,
                  ).toBe(state.buttons.length);
                  for (const name of state.buttons)
                    await expectSettled(() =>
                      bar.getByRole("button", { name }).count(),
                    ).toBe(1);
                  await styleConversation(page);
                  const drawn = await driverBar(page);
                  expect([drawn.framed, drawn.orb]).toEqual([true, true]);
                } else {
                  // The job has ended: the box is the person's, with no bar and nothing to take over.
                  await box(page).waitFor({ timeout: 20_000 });
                  await expectSettled(() => bar.count()).toBe(0);
                  await expectSettled(() =>
                    page.getByRole("button", { name: /Take over/ }).count(),
                  ).toBe(0);
                  await expectSettled(() =>
                    page.getByRole("button", { name: /^Stop / }).count(),
                  ).toBe(0);
                }
                if (state.thread) {
                  // The step the person's Stop cut off says Stopped, never interrupted.
                  await page
                    .getByText(
                      "Stopped, as you asked. It hadn't finished a step yet.",
                    )
                    .waitFor({ timeout: 20_000 });
                  // The individual steps appear before the finished turn folds them.
                  // Open its summary, not a step that goes away as the fold arrives.
                  await styleConversation(page);
                  const work = page.locator('[data-slot="worked-for"]');
                  await work.locator("summary").first().click();
                  await expectSettled(() =>
                    page.getByText(/, stopped$|^1 stopped$|^Stopped$/).count(),
                  ).toBeGreaterThan(0);
                  await expectSettled(() =>
                    page.getByText(/interrupted/i).count(),
                  ).toBe(0);
                }
              } finally {
                await styleConversation(page);
                await shoot(
                  page,
                  shots,
                  `job-${state.what.replace(/\W+/g, "-")}-${size}-${engine}`,
                );
              }
              await page.close();
            } finally {
              waitingNow = [WAITING];
              jobsNow = null;
              threadNow = null;
            }
          });
  },
);

/**
 * R33: A REPLY IN THE DOCK TO WHAT A TASK WAITS ON IS MARKED FOR THAT TASK. The message goes to the
 * conversation, as any reply that decides nothing does, with the task it answers in the run's
 * forwarded props (`REPLY_TO_PROP`), so the Bot passes it to that task, never to another one the
 * words happen to fit; the next message, typed in the box, carries no such mark.
 */
describe.skipIf(!asked)("a reply in the dock to a task's request", () => {
  for (const engine of engines)
    for (const window of [LAPTOP, PHONE])
      test(`names the task in that one run, and only that one in ${engine} at ${window.width}px`, async () => {
        try {
          waitingNow = [TASK_ASKS];
          server.reset();
          const page = await open(engine, window, "light");
          const send = () =>
            window === PHONE
              ? page.locator('[data-slot="composer-send"]').click()
              : page.keyboard.press("Enter");
          const dock = page.getByRole("region", { name: "Pending requests" });
          await dock.waitFor({ timeout: 20_000 });
          await shoot(page, shots, `task-approval-${engine}-${window.width}`);
          await dock.getByRole("button", { name: "Write a reply" }).click();
          const reply = page.getByRole("textbox", {
            name: `Reply to ${TASK_ASKS.subject}`,
          });
          await reply.click();
          await page.keyboard.type("Use the EU prices instead");
          await shoot(page, shots, `task-reply-${engine}-${window.width}`);
          await send();
          await expectSettled(() => server.scene().posted.length).toBe(1);
          const marked = server.scene().posted[0] as {
            forwardedProps?: Record<string, unknown>;
          };
          expect(marked.forwardedProps?.[REPLY_TO_PROP]).toEqual({
            taskId: "task-billing",
          });
          // The correction left the approval waiting and its own buttons in charge.
          await dock.getByRole("button", { name: "Allow once" }).waitFor();
          await expectSettled(() =>
            dock.getByRole("heading").textContent(),
          ).toBe(TASK_ASKS.subject);
          // The next message, from the box, is the person's own: no task named for them.
          waitingNow = [];
          await box(page).click();
          await page.keyboard.type("And thanks");
          await send();
          await expectSettled(() => server.scene().posted.length).toBe(2);
          const plain = server.scene().posted[1] as {
            forwardedProps?: Record<string, unknown>;
          };
          expect(plain.forwardedProps?.[REPLY_TO_PROP]).toBeUndefined();
          await page.close();
        } finally {
          waitingNow = [WAITING];
        }
      });
});

/** Whether the header is out of the way: the layer says it is reading. */
const reading = (page: Page) =>
  page
    .locator("[data-phone-reading-layer]")
    .evaluate((layer) => layer.hasAttribute("data-reading"));

describe.skipIf(!asked)("a conversation on a phone", () => {
  for (const engine of engines) {
    test(`the transcript runs on under the header, which steps aside while the person reads down, in ${engine}`, async () => {
      const page = await open(engine, PHONE, "light");
      const header = page.locator("[data-phone-header]");
      await header.waitFor();
      await styleConversation(page);
      const top = await edges(page, "[data-phone-header]");
      const transcript = await edges(page, "[data-phone-transcript]");
      // Under the header, not below it.
      expect(transcript.top).toBeLessThan(top.bottom);

      // A message long enough to read through.
      await box(page).click();
      await page.keyboard.insertText(
        "Draft the renewal note for Northwind. ".repeat(90),
      );
      // On a phone Enter is a new line: Send sends.
      await page.locator('[data-slot="composer-send"]').click();
      await page.getByText("On it.").waitFor({ timeout: 20_000 });
      await expectSettled(() => reading(page)).toBe(false);

      // The reply has finished: nothing scrolls the transcript but the person from here.
      await expectSettled(() =>
        page.locator('[data-slot="composer-stop"]').count(),
      ).toBe(0);
      // The person scrolls back to the top, then reads down a little at a time: the header steps aside.
      await page.mouse.move(195, 300);
      await page.mouse.wheel(0, -4000);
      await expectSettled(() => reading(page)).toBe(false);
      await expectSettled(async () => {
        await page.mouse.wheel(0, 60);
        return reading(page);
      }).toBe(true);
      // Out of the way: above the top of the screen.
      await expectSettled(() =>
        page
          .locator("[data-phone-header]")
          .evaluate((element) => element.getBoundingClientRect().bottom <= 1),
      ).toBe(true);
      if (shots)
        await page.screenshot({
          path: `${shots}/phone-reading-${engine}.png`,
        });
      // Back up: it returns.
      await page.mouse.wheel(0, -200);
      await expectSettled(() => reading(page)).toBe(false);
      await page.close();
    });

    test(`Message options open as a sheet from the bottom, in ${engine}`, async () => {
      for (const theme of ["light", "dark"] as const) {
        const page = await open(engine, PHONE, theme, "taken");
        await page.getByRole("button", { name: "Message options" }).click();
        const sheet = page.getByRole("dialog", { name: "Message options" });
        await sheet.waitFor();
        // Named by its words; the Bot's orb before them may carry the Bot's name too.
        const handBack = sheet.getByRole("button", {
          name: /Hand back to\s*General Assistant$/,
        });
        await handBack.waitFor();
        await styleConversation(page);
        // Each option a 54px row, as the design's sheet draws them.
        const row = await handBack.evaluate(
          (element) => element.getBoundingClientRect().height,
        );
        expect(row).toBeGreaterThanOrEqual(54);
        await shoot(page, shots, `phone-message-options-${theme}-${engine}`);
        await handBack.click();
        // The sheet goes, and what was chosen opens.
        await page
          .getByRole("dialog", {
            name: /^Hand back (.+ )?to General Assistant\?$/,
          })
          .waitFor();
        await page.close();
      }
    });
  }
});
