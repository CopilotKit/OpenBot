import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT_ID,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * A BOT'S CHAT ON A PHONE, AS ITS ROUTE DRAWS IT, WITH ITS WORK WAITING ON THE PERSON.
 *
 * Found on staging at 390px: the chat's head (the heading, the Bot's work, settings and Chat options)
 * had what was scrolled under it drawn over its buttons, and the dock, with three requests waiting,
 * lost Write a reply to a blank gap and pushed its last control to the screen's edge. Drawn by the
 * real conversation route in the app's frame, with the app's stylesheet, against a server that
 * offers the redesign, main chats and requests, with a long history to scroll.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/phone-team-chat-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves the screens, light
 * and dark.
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

const SUBTHREAD = "doors-subthread";
const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 31, 10, minute)).toISOString();

/** A subthread the Bot drives, where its work asks the person things. */
const DRIVEN = {
  id: SUBTHREAD,
  name: "Check tonight's doors time",
  botIds: [BOT_ID],
  threadId: "doors-thread",
  active: true,
  lastMessageAt: at(0),
  summary: null,
  opening: null,
  lastMessage: null,
  lastMessageBotId: null,
  createdAt: at(0),
  pinned: false,
  lastReadAt: at(0),
  canRename: true,
  task: false,
  work: [],
  main: false,
  originConversationId: CONVERSATION,
  driver: "bot",
  tookOver: false,
  run: 1,
};

/** A question of the Bot's work in the subthread, raised `minute` past the hour. */
const question = (
  id: string,
  minute: number,
  subject: string,
  options: string[],
) => ({
  id,
  version: 1,
  kind: "question",
  state: "open",
  botId: BOT_ID,
  askingBotId: BOT_ID,
  conversationId: SUBTHREAD,
  askedFor: "sam",
  canAnswer: true,
  answeredIn: "here",
  subject,
  message: null,
  options,
  raisedAt: at(minute),
  updatedAt: at(minute),
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  source: { kind: "question", id },
  job: {
    taskId: `task-${id}`,
    runId: `run-${id}`,
    title: "Check tonight's doors time",
    state: "waiting",
    canStop: true,
  },
  later: null,
  receipt: null,
});

/** Three requests waiting, newest first; the one in front takes words only (no quick replies). */
const WAITING = [
  question("q-day", 9, "Which day should I check the doors time for?", []),
  question("q-venue", 8, "Which venue?", ["Fillmore", "Warfield"]),
  question("q-tickets", 7, "Should I look at ticket prices too?", [
    "Yes",
    "No",
  ]),
];

/** A long history, so the person scrolls it under the head. */
const HISTORY = Array.from({ length: 14 }, (_, index) => ({
  id: `m-${index}`,
  role: index % 2 ? "assistant" : "user",
  content:
    index % 2
      ? "Here is what I found so far. The venue lists doors at seven, the show at eight, and the box office opens at five on the day. Parking fills early on weekends."
      : `Question ${index / 2 + 1}: what time do the doors open tonight, and is there parking near the venue?`,
}));

const json = (body: unknown) =>
  Response.json(body, { headers: { "cache-control": "private, no-store" } });

/** The redesign, main chats and requests on; three requests waiting; a long history. */
async function teamChatServer(request: Request): Promise<Response | undefined> {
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
  if (path === `${ORGANIZATION}/bots/${BOT_ID}`) return json({ bot: LEAD });
  // The dock checks who drives this request by conversation ID, even if it is off the first page.
  if (path === `${ORGANIZATION}/conversations/${SUBTHREAD}`)
    return json({ conversation: DRIVEN });
  if (path === `${ORGANIZATION}/people/me/requests`)
    return json({
      requests: WAITING,
      counts: { open: WAITING.length, later: 0 },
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
    return json({ conversations: [DRIVEN], nextCursor: null });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: HISTORY });
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "phone-team-chat.fixture.tsx",
    also: teamChatServer,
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

const PHONE = { width: 390, height: 844 };

async function open(engine: string, theme: "light" | "dark"): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: PHONE,
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: true,
    isMobile: engine === "chromium",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  page.on("console", (message) => {
    if (message.type() === "error") console.error(message.text());
  });
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  try {
    await page
      .locator("[data-phone-header]")
      .waitFor({ state: "attached", timeout: 20_000 });
  } catch (error) {
    if (shots)
      await Bun.write(
        `${shots}/phone-team-chat-failed.html`,
        await page.content(),
      );
    throw error;
  }
  return page;
}

/**
 * The head as a person sees it: every spot over its buttons, and whether a press there lands on the
 * button, and whether any of the transcript's text is drawn inside the head's box (over it, or seen
 * through it).
 */
const headAsSeen = (page: Page) =>
  page.locator("[data-phone-header]").evaluate((head) => {
    const box = head.getBoundingClientRect();
    const buttons = [...head.querySelectorAll("button, a")].filter((button) => {
      const r = button.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const missed = buttons
      .filter((button) => {
        const r = button.getBoundingClientRect();
        const hit = document.elementFromPoint(
          r.left + r.width / 2,
          r.top + r.height / 2,
        );
        return !(hit && button.contains(hit));
      })
      .map(
        (button) =>
          button.getAttribute("aria-label") ?? button.textContent ?? "?",
      );
    // Text of the conversation drawn where the head is: over it (painted above) or through it.
    const transcript = document.querySelector("[data-phone-transcript]");
    const under: string[] = [];
    if (transcript) {
      const walker = document.createTreeWalker(
        transcript,
        NodeFilter.SHOW_TEXT,
      );
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects())
          if (
            r.width > 0 &&
            r.bottom > box.top + 0.5 &&
            r.top < box.bottom - 0.5 &&
            r.right > box.left &&
            r.left < box.right
          ) {
            const style = getComputedStyle(node.parentElement as Element);
            if (style.visibility !== "hidden" && style.opacity !== "0")
              under.push(node.textContent.trim().slice(0, 40));
            break;
          }
      }
    }
    const style = getComputedStyle(head);
    return {
      buttons: buttons.length,
      missed,
      under,
      background: style.backgroundColor,
      backgroundImage: style.backgroundImage,
    };
  });

describe.skipIf(!asked)("a Bot's chat on a phone, its work waiting", () => {
  for (const engine of engines)
    test(`the head stays clear over what scrolls under it, and the dock keeps Write a reply and Take over, in ${engine}`, async () => {
      for (const theme of ["light", "dark"] as const) {
        const page = await open(engine, theme);
        const dock = page.getByRole("region", { name: "Pending requests" });
        await dock.waitFor({ timeout: 20_000 });
        await page.getByText("Question 7:").waitFor({ timeout: 20_000 });
        await styleConversation(page);
        // The person's history runs on under the head: a Bot's answer right under its buttons.
        await page.locator("[data-phone-transcript]").evaluate((scroller) => {
          const head = document
            .querySelector("[data-phone-header]")
            ?.getBoundingClientRect();
          const answer = [...scroller.querySelectorAll("p")].find((one) =>
            one.textContent?.startsWith("Here is what I found"),
          );
          if (!head || !answer) throw new Error("no head or answer");
          scroller.scrollTop +=
            answer.getBoundingClientRect().top - (head.top + 8);
        });
        await expectSettled(() =>
          page
            .locator("[data-phone-reading-layer]")
            .evaluate((layer) => layer.hasAttribute("data-reading")),
        ).toBe(false);
        const seen = await headAsSeen(page);
        // Text really is under the head, and a press on each of its buttons lands on the button.
        expect(seen.under.length).toBeGreaterThan(0);
        expect(seen.buttons).toBeGreaterThan(2);
        expect(seen.missed).toEqual([]);

        // Nothing under it shows through: its middle, the heading and every button, draws the same
        // with the transcript there and with it hidden.
        const head = await page
          .locator("[data-phone-header]")
          .evaluate((element) => {
            const r = element.getBoundingClientRect();
            return { x: r.left, y: r.top, width: r.width, height: r.height };
          });
        const middle = {
          x: head.x + 14,
          y: Math.max(0, head.y),
          width: head.width - 28,
          height: head.height,
        };
        await still(page);
        const over = await page.screenshot({ clip: middle });
        await page.locator("[data-phone-transcript]").evaluate((scroller) => {
          (scroller as HTMLElement).style.visibility = "hidden";
        });
        await still(page);
        const alone = await page.screenshot({ clip: middle });
        expect(over.equals(alone)).toBe(true);
        await page.locator("[data-phone-transcript]").evaluate((scroller) => {
          (scroller as HTMLElement).style.visibility = "";
        });

        // The dock, three requests waiting, the one in front taking words only: Write a reply keeps
        // its words and its pencil; Take over and Stop are their icons, named; nothing at the edge.
        const reply = dock.getByRole("button", { name: "Write a reply" });
        const takeOver = dock.getByRole("button", { name: "Take over" });
        await expectSettled(() => reply.isVisible()).toBe(true);
        await expectSettled(() => takeOver.isVisible()).toBe(true);
        const row = await dock.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const shown = (selector: string) => {
            const found = element.querySelector(selector);
            if (!found) return null;
            const r = found.getBoundingClientRect();
            return r.width > 0 && getComputedStyle(found).display !== "none";
          };
          // Every button of the dock inside its card, none cut off at its edge.
          const cut = [...element.querySelectorAll("button")]
            .filter((button) => {
              const r = button.getBoundingClientRect();
              return (
                r.width > 0 &&
                (r.left < box.left - 0.5 || r.right > box.right + 0.5)
              );
            })
            .map(
              (button) =>
                button.getAttribute("aria-label") ?? button.textContent,
            );
          return {
            words: shown(".rd-ask-other span"),
            pencil: shown(".rd-ask-other svg"),
            takeOverIcon: shown(".rd-take-over svg"),
            cut,
            fits: element.scrollWidth <= element.clientWidth,
          };
        });
        expect(row).toEqual({
          words: true,
          pencil: true,
          takeOverIcon: true,
          cut: [],
          fits: true,
        });
        await shoot(page, shots, `phone-team-chat-${theme}-${engine}`);
        await page.close();
      }
    });
});
