import { afterAll, beforeAll, beforeEach, describe } from "bun:test";
import type { Browser, Page } from "playwright-core";
import type { BotRequest } from "@/lib/api/generated/model";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import {
  approvalRequest,
  interruptRequest,
  questionRequest,
  runLimitRequest,
} from "./bot-requests.data";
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

/**
 * A Bot's question with bold and a list in it, word for word as a Bot asked it on a live run: the
 * question, a blank line, then one "- " line for each choice.
 */
const ASKED = [
  "Which venue should I **book** for the offsite?",
  "",
  "- Lisbon: river view, 40 seats",
  "- Porto: old town, 30 seats",
  "- Madrid: near the airport, 50 seats",
].join("\n");

/** The list's items as they read, once drawn as a list, and the bold. */
const ITEMS = [
  "Lisbon: river view, 40 seats",
  "Porto: old town, 30 seats",
  "Madrid: near the airport, 50 seats",
];
const BOLD = ["book"];

/** The same question in one line, as a row, a card's name or the "Asked you" line says it. */
const IN_ONE_LINE =
  "Which venue should I book for the offsite? Lisbon: river view, 40 seats; Porto: old town, 30 seats; Madrid: near the airport, 50 seats";

/** Who asks and where, the same on every card here. */
const HERE = { botId: BOT_ID, conversationId: CONVERSATION };

/**
 * Each kind of card whose words a Bot writes, built as the server builds it (bot-requests.data.ts):
 * a question's words whole as its subject, a connected Bot's prompt whole as its subject.
 */
const CARDS = [
  {
    name: "question",
    oneLine: IN_ONE_LINE,
    request: () =>
      questionRequest({
        ...HERE,
        id: "venue",
        minute: 1,
        question: ASKED,
        options: ["Lisbon", "Porto", "Madrid"],
      }),
  },
  {
    // A Bot connected over plain AG-UI asks through an interrupt; its words reach the dock unchanged.
    name: "connected-bot",
    oneLine: IN_ONE_LINE,
    request: () =>
      interruptRequest({
        ...HERE,
        id: "interrupt-venue",
        minute: 2,
        prompt: ASKED,
        interruptId: "interrupt-1",
        responseSchema: { type: "string" },
      }),
  },
  {
    name: "keep-going",
    oneLine: "Keep going?",
    request: () =>
      runLimitRequest({
        ...HERE,
        id: "paused",
        minute: 3,
        pausedRun: {
          id: "0123456789abcdef0123456789abcdef",
          reason: "step_limit",
          verdict: "progressing",
          steps: 50,
          host: { kind: "task", title: "Month-end close" },
          summary: ASKED,
        },
      }),
  },
] as const;

const api = { requests: [] as BotRequest[] };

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
const WHY = "All three are free that week.\nThe team is 35 people.";

/** What the person sends for the Bot to ask its question with `ask_person`. */
const ASK_ME = "Ask me where to hold the offsite";
const ASK_CALL = "call-venue";

/** The Bot's turn that asks ASKED with `ask_person`, as the runtime streams it and the thread keeps it. */
function askPersonTurn(runId: string) {
  const args = JSON.stringify({ question: ASKED, why: WHY });
  const result = "Put to the person in the source conversation.";
  return {
    events: [
      {
        type: "TOOL_CALL_START",
        toolCallId: ASK_CALL,
        toolCallName: "ask_person",
        parentMessageId: `asking-${runId}`,
      },
      { type: "TOOL_CALL_ARGS", toolCallId: ASK_CALL, delta: args },
      { type: "TOOL_CALL_END", toolCallId: ASK_CALL },
      {
        type: "TOOL_CALL_RESULT",
        messageId: `${ASK_CALL}-result`,
        role: "tool",
        toolCallId: ASK_CALL,
        content: result,
      },
    ],
    stored: [
      {
        id: `asking-${runId}`,
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: ASK_CALL,
            type: "function",
            function: { name: "ask_person", arguments: args },
          },
        ],
      },
      {
        id: `${ASK_CALL}-result`,
        role: "tool",
        toolCallId: ASK_CALL,
        content: result,
      },
    ],
  };
}

let server: ConversationServer;
/** The page of the box that answers a question outside a conversation (Needs you, Tasks). */
let answering: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: ASKED,
    also: (incoming) => requestsAt(new URL(incoming.url).pathname),
    // Asked to, the Bot asks the question with `ask_person`, as a built-in Bot does.
    turn: ({ runId, person }) =>
      person === ASK_ME ? askPersonTurn(runId) : undefined,
  });
  answering = await startConversationServer({
    answer: ASKED,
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
  await page.clock.setFixedTime(MIDDAY);
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor();
  return page;
}

/**
 * The page's clock, at a stated moment (midday), as app/tests/browser-clock-pinned.test.ts holds every browser test
 * whose page makes times off the clock: the answer box's question is "asked 5 minutes ago", which late in the
 * evening could fall on another day.
 */
const MIDDAY = new Date("2027-01-06T12:00:00Z");

/** The answer box, open on ASKED and its reason. */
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
  const words = new URLSearchParams({ theme, question: ASKED, why: WHY });
  await page.clock.setFixedTime(MIDDAY);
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
          return said.includes("**") || said.includes("- Lisbon");
        }).toBe(false);
        // The card's heading is still a heading, and draws the question's first paragraph with its bold.
        if (card.name !== "keep-going") {
          const heading = dock(page).getByRole("heading", { level: 3 });
          await expectSettled(() =>
            heading.locator("strong").allTextContents(),
          ).toEqual(BOLD);
          await expectSettled(async () =>
            ((await heading.textContent()) ?? "").trim(),
          ).toBe("Which venue should I book for the offsite?");
        }
        // Where the card is named in one line (a screen reader's name for it), its plain words.
        await expectSettled(() =>
          dock(page).getByRole("article").getAttribute("aria-label"),
        ).toBe(card.oneLine);

        if (card.name !== "question") return;
        // The conversation's "Asked you" line names the same question in its plain words, in one line.
        await box(page).click();
        await page.keyboard.insertText(ASK_ME);
        await sendable(page);
        await page.keyboard.press("Enter");
        const line = page
          .locator("details.tool-line > summary")
          .filter({ hasText: "Asked you" });
        await expectSettled(async () => {
          const said = ((await line.textContent()) ?? "").replace(/\s+/g, " ");
          return {
            plain: said.includes(IN_ONE_LINE),
            marks: said.includes("**") || said.includes("- Lisbon"),
          };
        }).toEqual({ plain: true, marks: false });
      });
    }

    test(`an approval's line break stays a line break, with no raw HTML, in ${engine}`, async () => {
      api.requests = [
        approvalRequest({
          ...HERE,
          id: "invite",
          minute: 4,
          says: "Send the invite to Sam",
          reason:
            "I'll send the invite to Sam.\nThen I'll book the room for Friday. <script>window.raw = 1</script><b onclick=\"window.raw = 2\">now</b>",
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
      // The question's first paragraph heads the box and names it for a screen reader, its bold kept;
      // its list is drawn as a list under it.
      const dialog = page.getByRole("dialog", {
        name: "Which venue should I book for the offsite?",
      });
      await expectSettled(() =>
        dialog
          .getByRole("heading", { level: 2 })
          .locator("strong")
          .allTextContents(),
      ).toEqual(BOLD);
      await expectSettled(() =>
        dialog.getByRole("listitem").allTextContents(),
      ).toEqual(ITEMS);
      await expectSettled(async () => {
        const said = (await dialog.textContent()) ?? "";
        return said.includes("**") || said.includes("- Lisbon");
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
