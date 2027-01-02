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

setDefaultTimeout(120_000);

/**
 * THE DOCK SHOWS WHAT THE CHAT YOU'RE IN JUST ASKED, AND A REPLY GOES WHERE IT SAYS.
 *
 * Found on staging build 270: a Bot's main chat with seven older questions from its work open. The
 * Bot asked a new one in the main chat itself ("Which city..."); the dock's count went to 8 but it
 * stayed on an older question, so the reply typed for the new one answered the older one. Again on
 * build 282, with nine from other places: the dock opened on 3 of 9, the one it remembered.
 *
 * One order, web and phone: what the chat you're in asks, then work a Bot drives (with Take over),
 * then the rest, each newest first. Opening the chat shows what it asks before a request remembered
 * from elsewhere. A request that arrives while it is open joins after what is shown and never takes
 * the selection (the orchestrator design's R46); what the dock remembers is what it last showed.
 * While a reply is being written, it stays on the question it names, whatever arrives, and its
 * words are kept.
 *
 * Drawn by the real conversation (`ChannelChat`) and its dock, against a server that keeps the
 * requests and takes each answer by the request's id.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/dock-asked-here-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the screens.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const REQUESTS = `${ORGANIZATION}/people/me/requests`;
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

type Asked = ReturnType<typeof question>;

/** A question, asked `minute` minutes past ten, in `conversationId`. */
function question(
  id: string,
  conversationId: string,
  minute: number,
  subject: string,
  job: string | null,
) {
  const at = new Date(Date.UTC(2026, 11, 31, 10, minute)).toISOString();
  return {
    id,
    version: 1,
    kind: "question",
    state: "open",
    botId: LEAD.id,
    askingBotId: LEAD.id,
    conversationId,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject,
    message: null,
    options: [] as string[],
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id },
    job: job
      ? {
          taskId: null,
          runId: null,
          title: job,
          state: "waiting",
          canStop: true,
        }
      : null,
    later: null,
    receipt: null,
  };
}

/**
 * Nine older questions from other places, as on staging build 282: seven from background checks,
 * each in a subthread the Bot drives, and two from subthreads the person drives.
 */
const doors = (n: number) =>
  question(
    `q-doors-${n}`,
    `sub-doors-${n}`,
    n,
    `Which day should I check the doors time for? (${n})`,
    "Check tonight's doors time",
  );
const mine = (n: number) =>
  question(
    `q-mine-${n}`,
    `sub-mine-${n}`,
    n + 10,
    `Which venue did you mean? (${n})`,
    null,
  );
const WORK = [1, 2, 3, 4, 5, 6, 7].map(doors).concat([1, 2].map(mine));
/** The newest of the Bot's work: what the dock leads with before the chat asks anything. */
const NEWEST = doors(7);
const CITY = question(
  "q-city",
  CONVERSATION,
  20,
  "Which city should I use for the forecast?",
  null,
);
const UNITS = question(
  "q-units",
  CONVERSATION,
  30,
  "Celsius or Fahrenheit?",
  null,
);

/** What waits now, and every answer the server took, by the request it named. */
let open: Asked[] = [];
let answers: { id: string; body: unknown }[] = [];
/** The ids the dock's last read of the Bot's whole work was answered with. */
let listed: string[] = [];

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

async function dockServer(request: Request): Promise<Response | undefined> {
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
    return json({ bots: [LEAD], nextCursor: null });
  if (path === REQUESTS) {
    const only = url.searchParams.get("conversationId");
    const requests = open.filter((one) => !only || one.conversationId === only);
    if (!only) listed = requests.map((one) => one.id);
    return json({
      requests,
      counts: { open: requests.length, later: 0 },
      nextCursor: null,
    });
  }
  const answered = path.match(/\/people\/me\/requests\/([^/]+)\/answer$/);
  if (answered && request.method === "POST") {
    const id = decodeURIComponent(answered[1] ?? "");
    const found = open.find((one) => one.id === id);
    answers.push({ id, body: await request.json() });
    if (!found) return json({ title: "No such request.", status: 404 }, 404);
    open = open.filter((one) => one.id !== id);
    return json({ ...found, state: "answered" });
  }
  if (path === `${ORGANIZATION}/people/me/approvals`)
    return json({ approvals: [], nextCursor: null });
  if (path === `${ORGANIZATION}/people/me/questions`)
    return json({ questions: [], nextCursor: null });
  if (
    path === `${ORGANIZATION}/conversations` &&
    url.searchParams.has("subthreadsOf")
  )
    return json({ conversations: [], nextCursor: null });
  const conversation = path.match(/\/conversations\/([^/]+)$/);
  if (conversation && request.method === "GET") {
    const id = decodeURIComponent(conversation[1] ?? "");
    const main = id === CONVERSATION;
    return json({
      conversation: {
        id,
        name: main
          ? LEAD.name
          : id.startsWith("sub-doors")
            ? "Check tonight's doors time"
            : "Venue",
        botIds: [LEAD.id],
        threadId: main ? "launch-thread" : `thread-${id}`,
        active: true,
        lastMessageAt: CITY.raisedAt,
        main,
        originConversationId: main ? null : CONVERSATION,
        driver: id.startsWith("sub-doors") ? "bot" : "person",
        tookOver: false,
        run: main ? 0 : 2,
        work: [],
      },
    });
  }
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "dock-take-over.fixture.tsx",
    also: dockServer,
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

const dock = (page: Page) =>
  page.getByRole("region", { name: "Pending requests" });
const heading = (page: Page) => dock(page).getByRole("heading", { level: 3 });
/** The message box while it holds a reply: named for the request it answers. */
const replying = (page: Page) =>
  page.locator('[contenteditable="true"][aria-label^="Reply to "]');

/** The Bot asks something more: the server holds it, and says requests changed. */
async function asks(page: Page, more: Asked) {
  open = [...open, more];
  await page.evaluate(() => window.readRequestsAgain?.());
}

async function openMainChat(engine: string): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: LAPTOP,
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
  await drawn(page);
  return page;
}

/** The conversation drawn, in the redesign. */
async function drawn(page: Page) {
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor({ timeout: 20_000 });
}

/** The dock's place among everything waiting, as its pager names it: "1 / 10". */
const at = (page: Page, fraction: string) =>
  dock(page)
    .getByRole("button", { name: `${fraction}, show all requests` })
    .waitFor({ timeout: 20_000 });

describe.skipIf(!asked)("a question the chat you're in just asked", () => {
  /*
   * The orchestrator design's R46: a new request joins the group and the count goes up once; what
   * the person is on stays. What the dock remembers is what it last showed, by id, so opening the
   * chat again shows the same. Staging build 294: a request the chat raised took the dock live (1 of
   * 5), and after a reload the dock was on the older one (2 of 5).
   */
  for (const engine of engines)
    test(`the dock stays on what you're on, counts it, and opens again on what it showed, in ${engine}`, async () => {
      open = [...WORK];
      answers = [];
      listed = [];
      const page = await openMainChat(engine);
      // The newest of the Bot's work leads, of the nine from other places.
      await dock(page).waitFor({ timeout: 20_000 });
      await expectSettled(() => heading(page).textContent()).toBe(
        NEWEST.subject,
      );
      await at(page, "1 / 9");

      // The Bot asks, here in the main chat: counted, one of ten, and the dock stays.
      await asks(page, CITY);
      await expectSettled(() => listed.includes(CITY.id)).toBe(true);
      await at(page, "1 / 10");
      await expectSettled(() => heading(page).textContent()).toBe(
        NEWEST.subject,
      );
      await styleConversation(page);
      await shoot(page, shots, `dock-asked-here-${engine}`);
      // Opened again, the dock shows what it showed.
      await page.reload();
      await drawn(page);
      await at(page, "1 / 10");
      await expectSettled(() => heading(page).textContent()).toBe(
        NEWEST.subject,
      );
      await shoot(page, shots, `dock-asked-reloaded-${engine}`);
      // Paged to the next: opened again, the same.
      await dock(page).getByRole("button", { name: "Next request" }).click();
      await at(page, "2 / 10");
      const paged = await heading(page).textContent();
      expect(paged).not.toBe(NEWEST.subject);
      await page.reload();
      await drawn(page);
      await at(page, "2 / 10");
      await expectSettled(() => heading(page).textContent()).toBe(paged);
      // Reached, and answered, where it is counted: the last of ten.
      await dock(page)
        .getByRole("button", { name: "Previous request" })
        .click();
      await dock(page)
        .getByRole("button", { name: "Previous request" })
        .click();
      await at(page, "10 / 10");
      await expectSettled(() => heading(page).textContent()).toBe(CITY.subject);
      await dock(page).getByRole("button", { name: "Write a reply" }).click();
      await expectSettled(() => replying(page).getAttribute("aria-label")).toBe(
        `Reply to ${CITY.subject}`,
      );
      await replying(page).click();
      await page.keyboard.insertText("Lisbon");
      await page.keyboard.press("Enter");
      // Sent to the question it named, by its id.
      await expectSettled(() => answers.map((one) => one.id)).toEqual([
        CITY.id,
      ]);

      // A reply being written stays on its question whatever arrives, its words kept.
      // The answered question leaves; the one the dock now shows is what it opens on again.
      await page.evaluate(() => window.readRequestsAgain?.());
      await at(page, "1 / 9");
      const replyTo = NEWEST;
      await expectSettled(() => heading(page).textContent()).toBe(
        replyTo.subject,
      );
      await page.reload();
      await drawn(page);
      await expectSettled(() => heading(page).textContent()).toBe(
        replyTo.subject,
      );
      await dock(page).getByRole("button", { name: "Write a reply" }).click();
      await replying(page).click();
      await page.keyboard.insertText("Friday");
      await asks(page, UNITS);
      // Once the dock has the new question, the reply still names its own, its words kept.
      await expectSettled(() => listed.includes(UNITS.id)).toBe(true);
      // The wait is never hidden: the count went up, and the new question is named, one press away.
      await dock(page)
        .getByRole("button", {
          name: `New question: ${UNITS.subject}. Show it`,
        })
        .waitFor();
      await dock(page)
        .getByRole("button", { name: "9 more, show all requests" })
        .waitFor();
      // at once: the dock has drawn the new question (above), and the reply kept its own then.
      expect(await replying(page).getAttribute("aria-label")).toBe(
        `Reply to ${replyTo.subject}`,
      );
      // at once: the words typed before the question came, as they are in that same moment.
      expect(await replying(page).innerText()).toBe("Friday");
      await styleConversation(page);
      await shoot(page, shots, `dock-reply-kept-${engine}`);
      await replying(page).click();
      await page.keyboard.press("Enter");
      await expectSettled(() => answers.map((one) => one.id)).toEqual([
        CITY.id,
        replyTo.id,
      ]);
      // Then the next takes its place (R48); what the chat asked meanwhile stays counted, after it.
      await expectSettled(() => heading(page).textContent()).toBe(
        doors(6).subject,
      );
      await at(page, "1 / 9");
    });

  // Staging build 282: the chat was opened again after it asked, and the dock opened on the request
  // it remembered from last time, 3 of 9, a background check's; the reply answered that one.
  for (const engine of engines)
    test(`opened again, the dock shows what the chat asked, 1 of 10, over the one it remembered, in ${engine}`, async () => {
      open = [...WORK];
      answers = [];
      listed = [];
      const page = await openMainChat(engine);
      await dock(page).waitFor({ timeout: 20_000 });
      await at(page, "1 / 9");
      // The person looks at the third, and the dock remembers it for this chat.
      await dock(page).getByRole("button", { name: "Next request" }).click();
      await dock(page).getByRole("button", { name: "Next request" }).click();
      await at(page, "3 / 9");
      await expectSettled(() =>
        page.evaluate(() =>
          Object.keys(localStorage).some((name) =>
            name.startsWith("openbot:dock-selected:"),
          ),
        ),
      ).toBe(true);

      // The Bot asks here while the chat is closed; the person opens it again.
      open = [...open, CITY];
      await page.reload();
      await drawn(page);
      await expectSettled(() => heading(page).textContent()).toBe(CITY.subject);
      await at(page, "1 / 10");
      await styleConversation(page);
      await shoot(page, shots, `dock-opened-on-asked-here-${engine}`);
      await dock(page).getByRole("button", { name: "Write a reply" }).click();
      await expectSettled(() => replying(page).getAttribute("aria-label")).toBe(
        `Reply to ${CITY.subject}`,
      );
      await replying(page).click();
      await page.keyboard.insertText("Lisbon");
      await page.keyboard.press("Enter");
      // The answer names the question the chat asked, by its id.
      await expectSettled(() => answers.map((one) => one.id)).toEqual([
        CITY.id,
      ]);
    });
});
