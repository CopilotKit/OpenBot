import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import { DELEGATE_TOOL } from "@openbot/shared/orchestration";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { atTestEnd } from "../../tests/support/wait-until";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  BOT,
  BOT_ID,
  box,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { apiTask } from "./hand-row.data";
import { still } from "./page-still";
import { pngPixels } from "./png-pixels";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(90_000);

/**
 * A CONVERSATION'S LOOK IN THE NEW DESIGN, IN A REAL BROWSER: a Bot's long reply in its bubble,
 * scrolled on under the decision dock and the message box, on their one glass.
 *
 * - A Bot's words sit in the design's incoming bubble: the `reply-bubble` fill and the `bubble`
 *   corner (22px on a phone), as wide as its words and at most 82% of the column (88% to a finger).
 *   They had no bubble at all: words bare across the column.
 * - The dock is drawn on the box's glass: one backdrop filter over the dock and the box together,
 *   the dock's own fill given up to it. Drawn above the box instead, it was an opaque surface with
 *   no blur, and anything above the box switches the overlap off, so the messages stopped at a hard
 *   edge over it.
 * - So the transcript runs on under the dock, and fades out under the glass (a mask), never cut.
 * - Nothing is read through the dock: a hand-off row scrolled under it leaves its question line one
 *   even surface, with the blur drawn or skipped, and the chat's last row clears it at the end.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/chat-look-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir>: each state in light and dark, at a computer and on a phone.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const REQUESTS = "/api/v2/organizations/default/people/me/requests";

/** A long reply, so the conversation scrolls on under the dock and the box. */
const ANSWER = Array.from(
  { length: 12 },
  (_, step) =>
    `Step ${step + 1}. Book the rooms near the venue, confirm the speakers, and send the agenda to everyone who said yes before Friday.`,
).join("\n\n");

/** A piece of work the Bot handed out, long enough that its row runs under the dock's empty middle. */
const HANDED = {
  taskId: "task-doors",
  channelId: "c-doors",
  title:
    "Check tonight's doors time with the venue, and confirm the speakers' arrival and the green room",
};

/**
 * The conversation as it is opened again: a short reply, the long reply, then an ask the Bot handed
 * to another Bot (its line and its `delegate` call), so the last row is the hand-off row.
 */
const HISTORY = [
  // A short reply first, to be scrolled to the transcript's top (the tools' placement there).
  { id: "u-room", role: "user", content: "Which room is the launch in?" },
  { id: "a-room", role: "assistant", content: "Room B, on the second floor." },
  { id: "u-plan", role: "user", content: "Plan the launch week." },
  { id: "a-plan", role: "assistant", content: ANSWER },
  { id: "u-doors", role: "user", content: "Check tonight's doors time." },
  {
    id: "a-doors",
    role: "assistant",
    content: "I'll check with the venue and report back here.",
    toolCalls: [
      {
        id: "call-doors",
        type: "function",
        function: {
          name: DELEGATE_TOOL,
          arguments: JSON.stringify({
            title: HANDED.title,
            brief: `${HANDED.title}, and report back with what you found.`,
          }),
        },
      },
    ],
  },
  {
    id: "r-doors",
    role: "tool",
    toolCallId: "call-doors",
    content: JSON.stringify(HANDED),
  },
];
/** Whether the page opens on that history; otherwise on none, and a message is sent. */
let handOff = false;

const at = "2026-12-31T10:00:00.000Z";
/** What the Bot waits on the person for: one question, in the dock. */
const QUESTION = {
  id: "drafts",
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
  options: ["Yes", "No"],
  raisedAt: at,
  updatedAt: at,
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  source: { kind: "question", id: "drafts" },
  job: null,
  later: null,
  receipt: null,
};

const json = (body: unknown) =>
  Response.json(body, { headers: { "cache-control": "private, no-store" } });

async function also(incoming: Request): Promise<Response | undefined> {
  const path = new URL(incoming.url).pathname;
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
      mainConversations: true,
      requests: true,
    });
  if (path === "/api/v2/organizations/default/bots")
    return json({ bots: [BOT], nextCursor: null });
  if (path === `/api/v2/organizations/default/bots/${BOT_ID}`)
    return json({ bot: BOT });
  if (path === "/api/v2/organizations/default/people/me/approvals")
    return json({ approvals: [], nextCursor: null });
  if (path === "/api/v2/organizations/default/people/me/questions")
    return json({ questions: [], nextCursor: null });
  if (path === REQUESTS)
    return json({
      requests: [QUESTION],
      counts: { open: 1, later: 0 },
      nextCursor: null,
    });
  if (handOff && /\/threads\/[^/]+\/messages$/.test(path))
    return json({ messages: HISTORY });
  // The handed-out work, still going, as the API answers a read of it; its thread holds no files.
  if (path === `/api/v2/organizations/default/tasks/${HANDED.taskId}`)
    return json({
      task: {
        ...apiTask("working"),
        id: HANDED.taskId,
        conversationId: HANDED.channelId,
        title: HANDED.title,
        botId: BOT_ID,
        originConversationId: CONVERSATION,
      },
    });
  if (path.endsWith(`/conversations/${HANDED.channelId}/files`))
    return json({ items: [], nextCursor: null });
  return undefined;
}

let server: ConversationServer;
/** A group and a shared conversation (message-tools-group.fixture.tsx, which answers its own API). */
let groups: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: ANSWER,
    also,
    // The conversation with the Bot's hand-off renderer mounted, as the app mounts it.
    fixture: "chat-look.fixture.tsx",
  });
  groups = await startConversationServer({
    answer: ANSWER,
    fixture: "message-tools-group.fixture.tsx",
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
  await groups?.stop();
}, BROWSER_TEARDOWN_MS);

beforeEach(() => {
  server?.reset();
  handOff = false;
});

type Theme = "light" | "dark";
type Size = { width: number; height: number };

/** The conversation opened, in the new design, with the question in its dock. */
async function opened(
  engine: string,
  theme: Theme,
  size: Size,
  phone: boolean,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(phone ? { hasTouch: true, isMobile: engine === "chromium" } : {}),
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  // The new design's mark on the page, as the app sets it while the switch is on.
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor();
  await page.getByRole("region", { name: "Pending requests" }).waitFor({
    timeout: 20_000,
  });
  return page;
}

/** A conversation with the Bot's long reply in it and a question in the dock, at its end. */
async function conversation(
  engine: string,
  theme: Theme,
  size: Size,
  phone: boolean,
): Promise<Page> {
  const page = await opened(engine, theme, size, phone);
  await box(page).click();
  await page.keyboard.type("Plan the launch week.");
  // Send, as a person does on either: on a touch keyboard Return adds a line.
  await page.locator("[data-slot=composer-send]").click();
  await page.getByText("Step 12.").waitFor();
  await styleConversation(page);
  await page.locator("[data-slot=conversation][data-underlap]").waitFor();
  await still(page);
  return page;
}

/** The transcript `by` pixels back from its end, by the wheel as a person scrolls, held there. */
async function scrollBack(page: Page, by: number) {
  const viewport = page.locator("[data-slot=message-scroller-viewport]");
  const middle = await steadyBox(viewport);
  if (!middle) throw new Error("no transcript");
  await page.mouse.move(
    middle.x + middle.width / 2,
    middle.y + middle.height / 3,
  );
  await page.mouse.wheel(0, -by);
  await still(page);
}

/** A group or a shared conversation (`scene`), in the new design, its Bot's answer drawn. */
async function groupOpened(
  engine: string,
  theme: Theme,
  size: Size,
  phone: boolean,
  scene: "group" | "member",
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(phone ? { hasTouch: true, isMobile: engine === "chromium" } : {}),
  });
  atTestEnd(() => page.close());
  // Its lines are dated off the page's clock ("Yesterday", "Today"): one stated weekday's midday.
  await page.clock.setFixedTime(new Date("2026-12-30T12:00:00"));
  page.on("pageerror", (error) => console.error(error));
  await page.goto(`${groups.origin}/scene/${scene}?theme=${theme}`);
  await page
    .getByRole("button", { name: "Copy reply" })
    .waitFor({ state: "attached", timeout: 20_000 });
  await styleConversation(page);
  await still(page);
  return page;
}

/** A reply's tools brought out as a person does: a tap on its words to a finger, else the pointer. */
async function bringOut(
  page: Page,
  reply: string,
  words: string,
  phone: boolean,
) {
  const said = page.locator(reply).getByText(words);
  if (phone) await said.tap();
  else await said.hover();
  await page.waitForFunction((reply) => {
    const tools = document.querySelector(`${reply} [data-reply-actions]`);
    return tools !== null && getComputedStyle(tools).opacity === "1";
  }, reply);
  await still(page);
}

/**
 * Where a reply's tools are drawn against its words and what the transcript shows: on the reply's
 * line (`online`), beside it, over its top or under its foot, how far from it, and whether all of
 * them are in view, with every action named.
 */
function toolsPlace(page: Page, reply: string) {
  return page.locator(reply).evaluate((row) => {
    const bubble = row
      .querySelector("[data-slot=bubble-content]")
      ?.getBoundingClientRect();
    const tools = row.querySelector("[data-reply-actions]");
    const shown = row
      .closest("[data-slot=message-scroller-viewport]")
      ?.getBoundingClientRect();
    if (!bubble || !tools || !shown) return null;
    const drawn = tools.getBoundingClientRect();
    const beside =
      drawn.left >= bubble.right - 0.5 &&
      drawn.top >= bubble.top &&
      drawn.top < bubble.bottom;
    const over = drawn.bottom <= bubble.top + 3;
    const under = drawn.top >= bubble.bottom - 3;
    return {
      online: tools.parentElement?.matches("[data-slot=reply-line]") ?? false,
      side: beside ? "beside" : over ? "over" : under ? "under" : "across",
      // How far from the bubble, along and across: the same in every transcript.
      along: Math.round(drawn.left - (beside ? bubble.right : bubble.left)),
      across: Math.round(
        beside
          ? drawn.top - bubble.top
          : over
            ? bubble.top - drawn.bottom
            : drawn.top - bubble.bottom,
      ),
      inView:
        drawn.top >= shown.top - 0.5 &&
        drawn.bottom <= shown.bottom + 0.5 &&
        drawn.left >= shown.left - 0.5 &&
        drawn.right <= shown.right + 0.5,
      names: [...tools.querySelectorAll("button")].map((button) =>
        button.getAttribute("aria-label"),
      ),
    };
  });
}

/** What the page draws: the reply's bubble, the glass over the dock and the box, the transcript under them. */
function measure(page: Page) {
  return page.evaluate(() => {
    const need = <T extends Element>(
      one: T | null | undefined,
      what: string,
    ) => {
      if (!one) throw new Error(`no ${what}`);
      return one;
    };
    const bubble = need(
      [...document.querySelectorAll<HTMLElement>("[data-reply-bubble]")].find(
        (one) => one.textContent?.includes("Step 12."),
      ),
      "reply bubble",
    );
    // A token as this page resolves it, beside the bubble.
    const resolve = (property: string, value: string) => {
      const probe = document.createElement("div");
      probe.style.setProperty(property, value);
      bubble.parentElement?.append(probe);
      const resolved = getComputedStyle(probe).getPropertyValue(property);
      probe.remove();
      return resolved;
    };
    const column = need(
      bubble.closest<HTMLElement>("[data-slot=message-content]"),
      "message column",
    );
    const drawn = getComputedStyle(bubble);
    const dock = need(
      document.querySelector<HTMLElement>("[data-slot=request-dock]"),
      "dock",
    );
    const stack = dock.closest<HTMLElement>("[data-slot=message-box-stack]");
    const glass = stack?.querySelector<HTMLElement>(
      ":scope > [data-slot=message-box-glass]",
    );
    const glassStyle = glass ? getComputedStyle(glass) : null;
    const dockFill = getComputedStyle(dock, "::before");
    const conversation = need(
      dock.closest<HTMLElement>("[data-slot=conversation]"),
      "conversation",
    );
    const viewport = need(
      conversation.querySelector<HTMLElement>(
        "[data-slot=message-scroller-viewport]",
      ),
      "transcript",
    );
    const viewportStyle = getComputedStyle(viewport);
    return {
      fill: drawn.backgroundColor,
      fillToken: resolve("background-color", "var(--reply-bubble)"),
      canvas: resolve("background-color", "var(--background)"),
      radius: drawn.borderTopLeftRadius,
      radiusToken: resolve("border-top-left-radius", "var(--radius-bubble)"),
      radiusPhoneToken: resolve(
        "border-top-left-radius",
        "var(--radius-bubble-phone)",
      ),
      share:
        bubble.getBoundingClientRect().width /
        column.getBoundingClientRect().width,
      dockOnGlass: stack !== null,
      glassShown: glassStyle !== null && glassStyle.display !== "none",
      lens:
        glassStyle?.getPropertyValue("backdrop-filter") ||
        glassStyle?.getPropertyValue("-webkit-backdrop-filter") ||
        "",
      dockFill: `${dockFill.backgroundImage} ${dockFill.backgroundColor}`,
      underlap: conversation.dataset.underlap ?? null,
      // The transcript reaches under the dock, not only under the box.
      under:
        viewport.getBoundingClientRect().bottom -
        dock.getBoundingClientRect().top,
      mask:
        viewportStyle.getPropertyValue("mask-image") ||
        viewportStyle.getPropertyValue("-webkit-mask-image"),
    };
  });
}

describe.skipIf(!asked)("a conversation's look in the new design", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const [place, size, phone] of [
        ["desktop", DESKTOP, false],
        ["phone", PHONE, true],
      ] as const)
        test(`a reply in its bubble, scrolled on under the dock's glass, in ${engine}, ${theme}, ${place}`, async () => {
          const page = await conversation(engine, theme, size, phone);
          const drawn = await measure(page);
          // Only the main chat gives both speakers bubbles, the person's in the Bot's finish.
          const sent = await page
            .locator(
              '[data-slot="message"][data-align="end"] [data-slot="bubble-content"]',
            )
            .first()
            .evaluate((content) => {
              const probe = document.createElement("span");
              probe.style.background = "var(--bot-message)";
              content.append(probe);
              const finish = getComputedStyle(probe).backgroundColor;
              probe.remove();
              const style = getComputedStyle(content);
              return {
                finish,
                background: style.backgroundColor,
                radius: style.borderTopLeftRadius,
                padding: style.padding,
                border: style.borderTopWidth,
              };
            });
          expect(sent.background).toBe(sent.finish);
          expect(sent.background).not.toBe("rgba(0, 0, 0, 0)");
          expect(sent.radius).toBe("24px");
          expect(sent.padding).toBe(phone ? "11px 16px" : "11px 18px");
          expect(sent.border).toBe("0px");
          // The reply's bubble: the design's fill and corner, from the tokens.
          expect(drawn.fill).toBe(drawn.fillToken);
          expect(drawn.fill).not.toBe(drawn.canvas);
          expect(drawn.radius).toBe(
            phone ? drawn.radiusPhoneToken : drawn.radiusToken,
          );
          expect(drawn.radius).toBe(phone ? "22px" : "24px");
          // As wide as its words, at most 82% of the column, 88% to a finger.
          expect(drawn.share).toBeLessThanOrEqual(phone ? 0.881 : 0.821);
          expect(drawn.share).toBeGreaterThan(0.5);
          // The dock on the box's glass: one blur over both, the dock's own fill given up to it.
          expect(drawn.dockOnGlass).toBe(true);
          expect(drawn.glassShown).toBe(true);
          expect(drawn.lens).toContain("blur(16px)");
          expect(drawn.dockFill).toBe("none rgba(0, 0, 0, 0)");
          // The transcript runs on under the dock, and fades out under the glass rather than stopping.
          expect(drawn.underlap).toBe("on");
          expect(drawn.under).toBeGreaterThan(0);
          expect(drawn.mask).toContain("linear-gradient");
          await shoot(page, shots, `chat-look-${engine}-${theme}-${place}`);
        });

  /*
   * NOTHING IS READ THROUGH THE DOCK. Found on staging (candidate 261): a hand-off row scrolled under
   * the dock stayed readable through the glass and ran into "Write a reply". The conversation opened
   * again, its last row a hand-off row, with a question in the dock:
   * - at its end, the last row clears the dock: the transcript's end room is the whole stack's height;
   * - scrolled so the hand-off row lies under the dock's question line, the dock's empty stretch there
   *   is one even surface, with the glass as drawn and with its blur skipped (as WebKit can skip it);
   * - and the row is there: with the transcript's fade taken off as well, the same stretch shows it.
   */
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const [place, size, phone] of [
        ["desktop", DESKTOP, false],
        ["phone", PHONE, true],
      ] as const)
        test(`a hand-off row scrolled under the dock is not read through it, in ${engine}, ${theme}, ${place}`, async () => {
          handOff = true;
          const page = await opened(engine, theme, size, phone);
          const row = page.locator("[data-slot=hand-row]").first();
          await row.waitFor({ timeout: 20_000 });
          await styleConversation(page);
          await page
            .locator("[data-slot=conversation][data-underlap='on']")
            .waitFor();
          await still(page);
          const dock = page.locator("[data-slot=request-dock]");
          // At its end, the last row clears the dock.
          await expectSettled(async () => {
            const last = await steadyBox(row);
            const over = await steadyBox(dock);
            return last && over ? over.y - (last.y + last.height) : -1;
          }).toBeGreaterThanOrEqual(0);
          // The strip: the dock's question line, right of its words, clear of its fold.
          const strip = await dock.evaluate((one) => {
            const heading = one.querySelector("h3");
            if (!heading) return null;
            const words = document.createRange();
            words.selectNodeContents(heading);
            const line = heading.getBoundingClientRect();
            const from =
              Math.max(...[...words.getClientRects()].map((r) => r.right)) + 16;
            const to = one.getBoundingClientRect().right - 28;
            return {
              x: from,
              y: line.top + 2,
              width: to - from,
              height: line.height - 4,
            };
          });
          if (!strip) throw new Error("no question line");
          expect(strip.width).toBeGreaterThan(60);
          // Scrolled back by the wheel until the hand-off row lies on that line.
          const before = await steadyBox(row);
          if (!before) throw new Error("no hand-off row");
          await scrollBack(
            page,
            strip.y + strip.height / 2 - (before.y + before.height / 2),
          );
          const under = await steadyBox(row);
          if (!under) throw new Error("no hand-off row");
          expect(
            Math.abs(under.y + under.height / 2 - (strip.y + strip.height / 2)),
          ).toBeLessThan(10);
          expect(under.x + under.width).toBeGreaterThan(strip.x + 40);
          await shoot(
            page,
            shots,
            `chat-look-handoff-${engine}-${theme}-${place}`,
          );
          const spread = async () => {
            const drawn = pngPixels(await page.screenshot({ clip: strip }));
            const lightness: number[] = [];
            for (let y = 0; y < drawn.height; y++)
              for (let x = 0; x < drawn.width; x++)
                lightness.push(drawn.lightness(x, y));
            return Math.max(...lightness) - Math.min(...lightness);
          };
          // The glass as drawn.
          expect(await spread()).toBeLessThan(8);
          // The blur skipped: at 6% under the glass, a ghost of the row still read here (~10).
          await page.addStyleTag({
            content:
              "[data-slot=message-box-glass]{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}",
          });
          await still(page);
          expect(await spread()).toBeLessThan(8);
          // The transcript's fade taken off too: the row shows, so the strip has words under it.
          await page.addStyleTag({
            content:
              "[data-slot=message-scroller-viewport]{mask-image:none!important;-webkit-mask-image:none!important}",
          });
          await still(page);
          expect(await spread()).toBeGreaterThan(30);
        });

  /*
   * A REPLY'S TOOLS SIT WHERE EVERY TRANSCRIPT'S DO, AND ALWAYS IN VIEW. The design's `.replyLine`:
   * beside the bubble with a mouse, floating over its top to a finger (or in a narrow column), and
   * under its foot instead where its top is too near the transcript's top for them to fit above (the
   * design's `data-actions-below`). Before, to a finger they floated over the bubble whatever, cut off
   * at the transcript's top edge; and a group's and a shared conversation's lines drew them under the
   * words, on a path of their own.
   * - A Bot's chat: its short reply at the transcript's top with room above, then scrolled until it
   *   sits 16px under the top: over it, then under it, all in view, every action there.
   * - A group's line and a shared conversation's: on the bare reply's line, as far from it as the chat's,
   *   over or under by the same rule, all in view.
   */
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const [place, size, phone] of [
        ["desktop", DESKTOP, false],
        ["phone", PHONE, true],
      ] as const)
        test(`a reply's tools sit where every transcript's do, in view near the top, in ${engine}, ${theme}, ${place}`, async () => {
          handOff = true;
          const page = await opened(engine, theme, size, phone);
          const REPLY = '[data-message-id="a-room"]';
          const WORDS = "Room B, on the second floor.";
          await page.locator(REPLY).waitFor({ timeout: 20_000 });
          await styleConversation(page);
          await still(page);
          const viewport = page.locator(
            "[data-slot=message-scroller-viewport]",
          );
          // At the transcript's top, with the person's question above it: room for them over it.
          await viewport.evaluate((shown) => {
            shown.scrollTop = 0;
          });
          await still(page);
          await bringOut(page, REPLY, WORDS, phone);
          const roomy = await toolsPlace(page, REPLY);
          await shoot(
            page,
            shots,
            `chat-look-tools-top-${engine}-${theme}-${place}`,
          );
          // Scrolled until its bubble sits 16px under the transcript's top: no room over it.
          if (phone) await page.mouse.click(2, size.height / 2);
          await viewport.evaluate((shown, reply) => {
            const bubble = shown
              .querySelector(`${reply} [data-reply-bubble]`)
              ?.getBoundingClientRect();
            if (bubble)
              shown.scrollTop +=
                bubble.top - shown.getBoundingClientRect().top - 16;
          }, REPLY);
          await still(page);
          await bringOut(page, REPLY, WORDS, phone);
          const tight = await toolsPlace(page, REPLY);
          await shoot(
            page,
            shots,
            `chat-look-tools-near-top-${engine}-${theme}-${place}`,
          );
          if (!roomy || !tight) throw new Error("no reply tools");
          for (const drawn of [roomy, tight]) {
            expect(drawn.online).toBe(true);
            expect(drawn.inView).toBe(true);
            expect(drawn.names).toEqual([
              "Copy reply",
              "Quote reply",
              "More reply options",
            ]);
          }
          if (phone) {
            expect(roomy.side).toBe("over");
            expect(tight.side).toBe("under");
          } else {
            expect(roomy.side).toBe("beside");
            expect(tight).toEqual(roomy);
          }
          // The chat's placement, by the side it took: where a group's and a shared line's must sit.
          const chat = new Map([
            [roomy.side, roomy],
            [tight.side, tight],
          ]);
          for (const [scene, reply, words] of [
            ["group", '[data-message-id="i1:courier"]', "Three vendors renew"],
            ["member", '[data-message-id="i1:courier"]', "Three vendors renew"],
          ] as const) {
            const line = await groupOpened(engine, theme, size, phone, scene);
            const surfaces = await line
              .locator(
                "[data-slot=bubble-content], [data-slot=sent-message] > div",
              )
              .evaluateAll((messages) =>
                messages.map(
                  (message) => getComputedStyle(message).backgroundColor,
                ),
              );
            expect(surfaces.length).toBeGreaterThanOrEqual(2);
            expect(new Set(surfaces)).toEqual(new Set(["rgba(0, 0, 0, 0)"]));
            await bringOut(line, reply, words, phone);
            const drawn = await toolsPlace(line, reply);
            await shoot(
              line,
              shots,
              `chat-look-tools-${scene === "member" ? "shared" : "group"}-${engine}-${theme}-${place}`,
            );
            if (!drawn) throw new Error(`no reply tools in the ${scene} scene`);
            expect(drawn.online).toBe(true);
            expect(drawn.inView).toBe(true);
            expect(drawn.names).toEqual(["Copy reply", "Quote reply"]);
            const same = chat.get(drawn.side);
            expect(same).toBeDefined();
            expect(drawn.across).toBe(same?.across ?? Number.NaN);
            if (drawn.side === "beside")
              expect(drawn.along).toBe(same?.along ?? Number.NaN);
          }
        });
});
