import { afterAll, beforeAll, beforeEach, describe } from "bun:test";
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
  styleConversation,
} from "./conversation-browser-scene";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(60_000);

/**
 * WHAT A BOT WROTE READS THE SAME IN THE DOCK AS IN THE CHAT.
 *
 * A Bot writes a question, an approval's words or a "Keep going?" summary the way it writes a reply:
 * line breaks, a short list, some bold. The chat draws its reply as markdown; the dock drew the same
 * words as one run-on paragraph ("- Job 1: … - Job 2: …"). Here, on the real conversation with the
 * app's stylesheet, the dock's card shows real list items and bold, the same as the chat's reply of
 * the same words, for a Bot of OpenBot's own and for a Bot connected over AG-UI (its interrupt, as the
 * requests API hands it on), and an approval's line break stays a line break. The box that answers a
 * question outside a conversation draws it the same way, in the heading that names the box.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/request-dock-words-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves each card, light and dark, at a laptop's width and a phone's.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const REQUESTS = "/api/v2/organizations/default/people/me/requests";

/** A Bot's words with a list and bold in them, as a Bot writes a question about the work under way. */
const LISTED = [
  "These jobs are running now:",
  "- **Board report**: drafting the Q4 summary",
  "- **Invoices**: checking last month's totals",
  "",
  "Which one should stop?",
].join("\n");

/** The list's items as they read, once drawn as a list. */
const ITEMS = [
  "Board report: drafting the Q4 summary",
  "Invoices: checking last month's totals",
];
const BOLD = ["Board report", "Invoices"];

type Request = Record<string, unknown> & { id: string; state: string };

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
    subject: "Which job should stop?",
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id: over.id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

/** Each kind of card whose words a Bot writes, as the requests API gives it. */
const CARDS = [
  {
    name: "question",
    request: () =>
      request({
        id: "jobs",
        message: LISTED,
        options: ["Board report", "Invoices"],
      }),
  },
  {
    // A Bot connected over plain AG-UI asks through an interrupt; its words reach the dock unchanged.
    name: "connected-bot",
    request: () =>
      request({
        id: "interrupt-jobs",
        message: LISTED,
        interruptId: "interrupt-1",
        responseSchema: { type: "string" },
        source: { kind: "interrupt", id: "interrupt-1" },
      }),
  },
  {
    name: "keep-going",
    request: () =>
      request({
        id: "paused",
        kind: "run_limit",
        subject: "Keep going?",
        message: null,
        allowedChoices: ["keep_going", "stop"],
        source: { kind: "run_limit", id: "paused" },
        pausedRun: {
          id: "0123456789abcdef0123456789abcdef",
          reason: "step_limit",
          verdict: "progressing",
          steps: 50,
          host: { kind: "task", title: "Month-end close" },
          summary: LISTED,
        },
      }),
  },
] as const;

const api = { requests: [] as Request[] };

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

/** The deployment with the dock on, and the requests it holds. */
async function requestsAt(path: string): Promise<Response | undefined> {
  if (path === "/api/v2/organizations/default/deployment")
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
    });
  if (path === "/api/v2/organizations/default/people/me/approvals")
    return json({ approvals: [], nextCursor: null });
  if (path === "/api/v2/organizations/default/people/me/questions")
    return json({ questions: [], nextCursor: null });
  if (path === REQUESTS) {
    const open = api.requests.filter((one) => one.state === "open");
    return json({
      requests: open,
      counts: { open: open.length, later: 0 },
      nextCursor: null,
    });
  }
  const one = path.match(/\/requests\/([^/]+)$/);
  if (!one || !path.startsWith(REQUESTS)) return undefined;
  const found = api.requests.find((each) => each.id === one[1]);
  return found ? json(found) : json({ title: "No such request." }, 404);
}

/** The question's reason, with a line break in it, as a Bot writes one. */
const WHY = "Both are near the end.\nStopping one frees the other.";

let server: ConversationServer;
/** The page of the box that answers a question outside a conversation (Needs you, Tasks). */
let answering: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: LISTED,
    also: (incoming) => requestsAt(new URL(incoming.url).pathname),
  });
  answering = await startConversationServer({
    answer: LISTED,
    fixture: "answer-dialog-words.fixture.tsx",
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
  await answering?.stop();
}, BROWSER_TEARDOWN_MS);

beforeEach(() => {
  server?.reset();
  api.requests = [];
});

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

/** The answer box, open on LISTED and its reason. */
async function openAnswering(
  engine: string,
  window: { width: number; height: number },
  theme: "light" | "dark",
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
  const words = new URLSearchParams({ theme, question: LISTED, why: WHY });
  await page.goto(`${answering.origin}/?${words}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await page.getByRole("dialog").waitFor({ timeout: 20_000 });
  return page;
}

const dock = (page: Page) =>
  page.getByRole("region", { name: "Pending requests" });

/** The card's words, as drawn: its list items and its bold, by role and element. */
async function drawnIn(page: Page, scope: "dock" | "chat") {
  return page.evaluate((where) => {
    // The dock, or the Bot's reply in the conversation (set by typeset), never the page's navigation.
    // In the dock, what the card says, not its answers' labels (Keep going?'s choices are bold).
    const mine = (element: Element) =>
      where === "dock"
        ? !!element.closest(".request-dock") &&
          !element.closest("label, fieldset, button")
        : !!element.closest(".typeset-reply") &&
          !element.closest(".request-dock");
    const text = (element: Element) =>
      (element.textContent ?? "").replace(/\s+/g, " ").trim();
    return {
      items: [...document.querySelectorAll("li")].filter(mine).map(text),
      bold: [...document.querySelectorAll("strong, b")].filter(mine).map(text),
    };
  }, scope);
}

describe.skipIf(!asked)("a Bot's words in the dock", () => {
  for (const engine of engines) {
    for (const card of CARDS) {
      test(`the ${card.name} card draws the Bot's list and bold as the chat does, in ${engine}`, async () => {
        api.requests = [card.request()];
        // The card as it looks, light and dark, at a laptop's width and a phone's.
        for (const theme of ["light", "dark"] as const)
          for (const window of [WIDE, PHONE]) {
            const shown = await open(engine, window, theme);
            await dock(shown).getByRole("heading", { level: 3 }).waitFor({
              timeout: 20_000,
            });
            await shoot(
              shown,
              shots,
              `words-${card.name}-${engine}-${theme}-${window.width}`,
            );
          }

        const page = await open(engine, WIDE, "light");
        await dock(page).waitFor({ timeout: 20_000 });
        await styleConversation(page);

        // The chat's reply of the same words, for the comparison.
        await box(page).click();
        await page.keyboard.insertText("What's running right now?");
        await sendable(page);
        await page.keyboard.press("Enter");
        await expectSettled(() => drawnIn(page, "chat")).toEqual({
          items: ITEMS,
          bold: BOLD,
        });

        // The dock's card: the same list items, the same bold.
        await expectSettled(() => drawnIn(page, "dock")).toEqual({
          items: ITEMS,
          bold: BOLD,
        });
        await expectSettled(() =>
          dock(page).getByRole("listitem").allTextContents(),
        ).toEqual(ITEMS);
        // Nothing of the markdown shows as its marks.
        await expectSettled(async () => {
          const said = (await dock(page).textContent()) ?? "";
          return said.includes("**") || said.includes("- Invoices");
        }).toBe(false);
      });
    }

    test(`an approval's line break stays a line break, with no raw HTML, in ${engine}`, async () => {
      api.requests = [
        request({
          id: "invite",
          kind: "approval",
          subject: "Send the invite to Sam",
          message:
            "I'll send the invite to Sam.\nThen I'll book the room for Friday. <script>window.raw = 1</script><b onclick=\"window.raw = 2\">now</b>",
          allowedDecisions: ["allow_once", "deny"],
          source: { kind: "approval", id: "invite" },
        }),
      ];
      for (const theme of ["light", "dark"] as const)
        for (const window of [WIDE, PHONE]) {
          const shown = await open(engine, window, theme);
          await dock(shown).getByRole("heading", { level: 3 }).waitFor({
            timeout: 20_000,
          });
          await shoot(
            shown,
            shots,
            `words-approval-${engine}-${theme}-${window.width}`,
          );
        }
      const page = await open(engine, WIDE, "light");
      await dock(page).waitFor({ timeout: 20_000 });
      await styleConversation(page);
      const said = dock(page).locator(".rd-said");
      await expectSettled(() => said.locator("br").count()).toBe(1);
      // The same sanitising as the chat: a tag the Bot wrote is never an element.
      await expectSettled(() => said.locator("script, [onclick]").count()).toBe(
        0,
      );
      await expectSettled(() => page.evaluate(() => "raw" in window)).toBe(
        false,
      );
    });

    test(`the answer box draws the Bot's list and bold in the question that heads it, in ${engine}`, async () => {
      for (const theme of ["light", "dark"] as const)
        for (const window of [WIDE, PHONE]) {
          const shown = await openAnswering(engine, window, theme);
          await shoot(
            shown,
            shots,
            `words-answer-box-${engine}-${theme}-${window.width}`,
          );
        }
      const page = await openAnswering(engine, WIDE, "light");
      await styleConversation(page);
      // Still a heading, and still what names the box for a screen reader.
      const question = page
        .getByRole("dialog", { name: /These jobs are running now/ })
        .getByRole("heading", { level: 2 });
      await expectSettled(() =>
        question.getByRole("listitem").allTextContents(),
      ).toEqual(ITEMS);
      await expectSettled(() =>
        question.locator("strong").allTextContents(),
      ).toEqual(BOLD);
      await expectSettled(async () => {
        const said = (await question.textContent()) ?? "";
        return said.includes("**") || said.includes("- Invoices");
      }).toBe(false);
      // The reason's line break stays a line break.
      await expectSettled(() =>
        page
          .getByRole("dialog")
          .locator("[data-slot=dialog-description] br")
          .count(),
      ).toBe(1);
    });
  }
});
