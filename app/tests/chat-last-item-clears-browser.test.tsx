import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import { DELEGATE_TOOL } from "@openbot/shared/orchestration";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import {
  approvalInboxResponse,
  CONVERSATION_GRANTS_PATH,
} from "./approvals-api";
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

setDefaultTimeout(120_000);

/**
 * THE LAST THING IN A CONVERSATION ALWAYS CLEARS THE MESSAGE BOX, IN A REAL BROWSER.
 *
 * In the new design the transcript runs on under the box's glass and ends in a spacer as tall as the
 * box, and the decision dock sits on the same glass, tucked under the box's top edge. Whatever comes
 * last (a Bot's reply, the person's message, a tool's step, a hand-off row, a reply that arrives after
 * the page settled), and whatever stands over the box (nothing, a question in the dock, an approval in
 * the dock under a notice), at a computer, a narrow laptop and a phone, in light and dark:
 *
 * - the last item's bottom is at or above the top of what stands over the box, at rest and again
 *   once the box has grown by several lines;
 * - inside the box, only the box is drawn: no card's own surface runs on under it, so nothing of a
 *   card shows through the see-through box (seen in real use: the approval dock's surface, drawn
 *   under a notice, showed through the box as a band across its top, its edge behind the words).
 *
 * And an answer streaming in after the person sends, under the app's banner strip with the offer to
 * turn on notifications in it, in light, dark, reduced transparency and forced colours: at every
 * piece, as it fills the room made for it and as the view then follows it, its end clears the box.
 * The room between the conversation's end and the box is the same in each of those looks.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/chat-last-item-clears-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir>: each state as it is checked.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const WINDOWS = [
  { name: "desktop", size: { width: 1440, height: 900 }, phone: false },
  { name: "laptop", size: { width: 1024, height: 768 }, phone: false },
  { name: "phone", size: { width: 390, height: 844 }, phone: true },
] as const;

const REQUESTS = "/api/v2/organizations/default/people/me/requests";
const THREAD = "launch-thread";

const LONG = Array.from(
  { length: 10 },
  (_, step) =>
    `Step ${step + 1}. Book the rooms near the venue, confirm the speakers, and send the agenda to everyone who said yes before Friday.`,
).join("\n\n");

/** A Bot's answer streaming in: its first words, then a short piece at a time, under a line each. */
const FIRST_WORDS = "Here is the plan, day by day.";
const piece = (day: number) => ` Day ${day}: rooms and speakers.`;
/** Enough pieces to run well past the tallest window's view, at the widest column. */
const PIECES = 160;

const HANDED = {
  taskId: "task-doors",
  channelId: "c-doors",
  title: "Check tonight's doors time with the venue",
};

/** What the conversation holds before its last item: enough to scroll. */
const BEFORE = [
  { id: "u-plan", role: "user", content: "Plan the launch week." },
  { id: "a-plan", role: "assistant", content: LONG },
];

/** The last item of the conversation, one kind at a time, and the mark it is found by. */
const KINDS = {
  reply: {
    history: [
      { id: "u-last", role: "user", content: "And the dinner?" },
      {
        id: "a-last",
        role: "assistant",
        content:
          "Dinner is at eight, at the place by the river. I booked a table for twelve and told the speakers.",
      },
    ],
    last: "text=Dinner is at eight",
  },
  message: {
    history: [
      {
        id: "u-last",
        role: "user",
        content:
          "Thanks. Send the agenda to the speakers too, and ask each of them which session they want to chair.",
      },
    ],
    last: "text=which session they want to chair",
  },
  tool: {
    history: [
      { id: "u-last", role: "user", content: "Is the venue free on Friday?" },
      {
        id: "a-last",
        role: "assistant",
        content: "I looked it up: the venue is free on Friday.",
        toolCalls: [
          {
            id: "call-venue",
            type: "function",
            function: {
              name: "look_up_venue",
              arguments: JSON.stringify({ day: "Friday" }),
            },
          },
        ],
      },
      {
        id: "r-venue",
        role: "tool",
        toolCallId: "call-venue",
        content: JSON.stringify({ free: true }),
      },
    ],
    last: "text=the venue is free on Friday",
  },
  handoff: {
    history: [
      { id: "u-last", role: "user", content: "Check tonight's doors time." },
      {
        id: "a-last",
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
                brief: `${HANDED.title}, and report back.`,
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
    ],
    last: "[data-slot=hand-row]",
  },
} as const;
type Kind = keyof typeof KINDS;
const KIND_NAMES = Object.keys(KINDS) as Kind[];

/** What stands over the box: nothing, a question in the dock, or an approval in the dock under a notice. */
const OVER = ["nothing", "question", "approval under a notice"] as const;
type Over = (typeof OVER)[number];

const at = "2026-12-31T10:00:00.000Z";
const requestBody = (over: Record<string, unknown>) => ({
  version: 1,
  state: "open",
  botId: BOT_ID,
  askingBotId: BOT_ID,
  conversationId: CONVERSATION,
  askedFor: "sam",
  canAnswer: true,
  answeredIn: "here",
  message: null,
  raisedAt: at,
  updatedAt: at,
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  job: null,
  later: null,
  receipt: null,
  ...over,
});
const QUESTION = requestBody({
  id: "drafts",
  kind: "question",
  subject: "Include drafts?",
  options: ["Yes", "No"],
  source: { kind: "question", id: "drafts" },
});
const APPROVAL = requestBody({
  id: "summary",
  kind: "approval",
  subject: "May I send the weekly summary to team@example.com?",
  message: "Sending something to other people asks you first.",
  allowedDecisions: ["allow_once", "deny"],
  source: { kind: "approval", id: "summary" },
});
/** What the person allowed in this conversation: drawn as a notice above the box. */
const GRANT = {
  id: "grant-slack",
  threadId: THREAD,
  botId: BOT_ID,
  toolRef: "composio-slack/SLACK_SEND_MESSAGE",
  effect: "write",
  scope: "composio-slack",
  kind: "sending",
  createdAt: "2026-12-02T10:00:00.000Z",
};

/** The state the server answers for the page being opened. */
let kind: Kind = "reply";
let over: Over = "nothing";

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
  if (path === CONVERSATION_GRANTS_PATH)
    return approvalInboxResponse(incoming.url, {
      conversationGrants: over === "approval under a notice" ? [GRANT] : [],
    });
  if (path === REQUESTS) {
    const requests =
      over === "question" ? [QUESTION] : over === "nothing" ? [] : [APPROVAL];
    return json({
      requests,
      counts: { open: requests.length, later: 0 },
      nextCursor: null,
    });
  }
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return json({
      // Then what was said here since, as far as the answer under way has come.
      messages: [...BEFORE, ...KINDS[kind].history, ...server.scene().stored],
    });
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
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: FIRST_WORDS,
    also,
    // The conversation with the Bot's hand-off renderer mounted, as the app mounts it.
    fixture: "chat-look.fixture.tsx",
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
  server?.holdsRuns(false);
  kind = "reply";
  over = "nothing";
});

type Window = (typeof WINDOWS)[number];

/**
 * The conversation opened in the new design, its last item drawn and what stands over the box.
 * With `banner`, under the app's banner strip, the offer to turn on notifications left showing there.
 */
async function opened(
  engine: string,
  theme: "light" | "dark",
  window: Window,
  { banner = false }: { banner?: boolean } = {},
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window.size,
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(window.phone
      ? { hasTouch: true, isMobile: engine === "chromium" }
      : {}),
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(
    `${server.origin}/channel/${CONVERSATION}?theme=${theme}${banner ? "&banner" : ""}`,
  );
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await box(page).waitFor();
  await page.locator(KINDS[kind].last).last().waitFor({ timeout: 20_000 });
  if (over !== "nothing")
    await page.locator("[data-slot=request-dock]").waitFor({ timeout: 20_000 });
  if (over === "approval under a notice")
    await page
      .getByRole("region", { name: "Allowed in this conversation" })
      .waitFor({ timeout: 20_000 });
  if (banner)
    // The offer, over the page in the banner strip, taking its height off the conversation's.
    await page
      .locator("[data-slot=banner-strip]")
      .getByRole("button", { name: "Enable notifications" })
      .waitFor({ timeout: 20_000 });
  // The notifications offer, drawn in the box once the person has written: answered, so the box's
  // own face can be looked at.
  else
    await page.getByRole("button", { name: "Dismiss notifications" }).click();
  await styleConversation(page);
  await page.locator("[data-slot=conversation][data-underlap]").waitFor();
  await still(page);
  return page;
}

/**
 * How the conversation's end meets the box:
 * - `clear`: from the bottom of the transcript's last item to the top of what stands over the box
 *   (a notice, the dock, the box), negative when the item runs under it;
 * - `under`: every surface other than the box's own that is drawn inside the box, in words.
 */
function meeting(page: Page) {
  return page.evaluate(() => {
    const content = document.querySelector<HTMLElement>(
      "[data-slot=message-scroller-content]",
    );
    const column = document.querySelector<HTMLElement>(
      "[data-slot=composer-column]",
    );
    const form = document.querySelector<HTMLElement>(
      "[data-slot=composer][data-glass]",
    );
    if (!content || !column || !form) throw new Error("no conversation");
    // The transcript's rows, a `display: contents` block's included, without the scroller's spacer.
    const rows: Element[] = [];
    for (const child of content.children) {
      if (child.hasAttribute("data-message-scroller-spacer")) continue;
      if (getComputedStyle(child).display === "contents")
        rows.push(...child.children);
      else rows.push(child);
    }
    const drawn = (one: Element) => {
      const rect = one.getBoundingClientRect();
      return rect.height > 0 && rect.width > 0 ? rect : null;
    };
    const lastBottom = Math.max(
      ...rows.map((row) => drawn(row)?.bottom ?? Number.NEGATIVE_INFINITY),
    );
    const overTop = Math.min(
      ...[...column.children].map(
        (one) => drawn(one)?.top ?? Number.POSITIVE_INFINITY,
      ),
    );
    // A surface: a fill or a picture of its own (a rim along the box's own edge is the joined design's).
    const paints = (style: CSSStyleDeclaration) =>
      style.backgroundImage !== "none" ||
      !/^(rgba\(0, 0, 0, 0\)|transparent)$/.test(style.backgroundColor);
    const inBox = form.getBoundingClientRect();
    const glass = column.querySelector("[data-slot=message-box-glass]");
    const under: string[] = [];
    for (const one of column.querySelectorAll<HTMLElement>("*")) {
      if (one === form || form.contains(one) || one === glass) continue;
      const rect = one.getBoundingClientRect();
      const name =
        one.getAttribute("data-slot") ?? one.className.toString().split(" ")[0];
      const reach = (
        top: number,
        bottom: number,
        left: number,
        right: number,
      ) =>
        bottom > inBox.top + 0.5 &&
        top < inBox.bottom - 0.5 &&
        right > inBox.left + 0.5 &&
        left < inBox.right - 0.5;
      if (
        paints(getComputedStyle(one)) &&
        reach(rect.top, rect.bottom, rect.left, rect.right)
      )
        under.push(`${name} is drawn inside the box`);
      for (const part of ["::before", "::after"] as const) {
        const style = getComputedStyle(one, part);
        if (style.content === "none" || style.display === "none") continue;
        if (!paints(style) || style.position !== "absolute") continue;
        // Placed against this element (its containing block): its insets, outside in.
        const inset = (value: string) => Number.parseFloat(value) || 0;
        const top = rect.top + inset(style.top);
        const bottom = rect.bottom - inset(style.bottom);
        const left = rect.left + inset(style.left);
        const right = rect.right - inset(style.right);
        if (reach(top, bottom, left, right))
          under.push(`${name}${part} is drawn inside the box`);
      }
    }
    return { clear: overTop - lastBottom, under };
  });
}

/**
 * Lightness across the top of the box where a surface tucked under it would show (its first 20px)
 * and further down (from 30px), in a stretch clear of its words and controls.
 */
async function faceStep(page: Page): Promise<number> {
  const strip = await page
    .locator("[data-slot=composer][data-glass]")
    .evaluate((form) => {
      const rect = form.getBoundingClientRect();
      const words = form.querySelector(
        '[data-slot="composer-input"] .prompt-area-editor ~ div[aria-hidden="true"]',
      );
      if (!words) return null;
      const range = document.createRange();
      range.selectNodeContents(words);
      const end = Math.max(...[...range.getClientRects()].map((r) => r.right));
      const next = [...form.querySelectorAll("button")]
        .map((button) => button.getBoundingClientRect())
        .filter(
          (one) => one.width > 0 && one.left > end && one.top < rect.top + 42,
        )
        .map((one) => one.left);
      const to = Math.min(rect.right - 24, ...next) - 10;
      return { x: end + 12, y: rect.top + 3, width: to - end - 12, height: 38 };
    });
  if (!strip || strip.width < 40)
    throw new Error("no empty stretch in the box");
  const drawn = pngPixels(await page.screenshot({ clip: strip }));
  const mean = (from: number, to: number) => {
    let sum = 0;
    let count = 0;
    for (let y = from; y < to; y++)
      for (let x = 0; x < drawn.width; x++) {
        sum += drawn.lightness(x, y);
        count += 1;
      }
    return sum / count;
  };
  return Math.abs(mean(2, 18) - mean(28, drawn.height));
}

/** The box grown by several lines, as a person writes a long draft. */
async function grow(page: Page) {
  const before = await page
    .locator("[data-slot=message-box-stack]")
    .evaluate((one) => one.getBoundingClientRect().height);
  await box(page).click();
  for (const line of ["Also the dinner.", "And the hotel.", "And the taxis."]) {
    await page.keyboard.type(line);
    await page.keyboard.press("Shift+Enter");
  }
  await page.keyboard.type("Thanks.");
  await styleConversation(page);
  await still(page);
  await expectSettled(() =>
    page
      .locator("[data-slot=message-box-stack]")
      .evaluate((one) => one.getBoundingClientRect().height),
  ).toBeGreaterThan(before + 40);
}

/**
 * How the answer streaming in meets the box: `clear` as `meeting` reads it, and `over` how much
 * taller than the view the answer has grown.
 */
async function streamEnd(page: Page) {
  const { clear } = await meeting(page);
  const over = await page.evaluate((first) => {
    const viewport = document.querySelector<HTMLElement>(
      "[data-slot=message-scroller-viewport]",
    );
    const answer = [
      ...document.querySelectorAll<HTMLElement>("[data-message-id]"),
    ].find((row) => row.textContent?.includes(first));
    if (!viewport || !answer) throw new Error("no answer");
    return answer.getBoundingClientRect().height - viewport.clientHeight;
  }, FIRST_WORDS);
  return { clear, over };
}

/**
 * The looks the answer is watched in: light and dark glass, and the opaque box of reduced
 * transparency (OpenBot Desktop's attribute, which WebKit is told by, as Safari has no media query
 * for it) and of forced colours.
 */
const LOOKS: {
  name: string;
  theme: "light" | "dark";
  set: (page: Page) => Promise<void>;
}[] = [
  { name: "light", theme: "light", set: async () => {} },
  { name: "dark", theme: "dark", set: async () => {} },
  {
    name: "reduced transparency",
    theme: "light",
    set: async (page) => {
      await page.evaluate(() => {
        document.documentElement.dataset.reduceTransparency = "";
      });
    },
  },
  {
    name: "forced colours",
    theme: "light",
    set: async (page) => {
      await page.emulateMedia({ forcedColors: "active" });
    },
  },
];

describe.skipIf(!asked)("an answer streaming in under a banner", () => {
  /*
   * THE ANSWER STREAMING IN WHILE THE PERSON WATCHES, with the offer to turn on notifications over
   * the page (found on staging: in Safari at a computer, a long answer ended 7px under the box's top
   * edge, its last line under the glass, and nothing offered the way down to it). The person sends;
   * the scroller lifts their message to the top of the view and makes room below it for the answer,
   * which streams in a short piece at a time, under a line each, until it is taller than the view.
   * At every piece, and once it has finished, its last line is above the box: while it fills the
   * room, and once the room is used up and the view follows it down.
   */
  for (const engine of engines)
    for (const window of WINDOWS)
      test(`ends above the message box at every piece, in every look, in ${engine}, ${window.name}`, async () => {
        for (const look of LOOKS) {
          server.reset();
          server.holdsRuns(true);
          const page = await opened(engine, look.theme, window, {
            banner: true,
          });
          await look.set(page);
          await still(page);
          const name = `${engine}-${window.name}-${look.name.replaceAll(" ", "-")}`;
          await box(page).click();
          await page.keyboard.type("What is the plan for the week?");
          // Pressed, not Enter: on a phone's touch screen Enter starts a new line.
          await page.getByRole("button", { name: "Send message" }).click();
          await page
            .locator(`text=${FIRST_WORDS}`)
            .waitFor({ timeout: 20_000 });
          await styleConversation(page);
          let shot = false;
          let day = 0;
          for (; day < PIECES; day++) {
            server.streamOn(piece(day + 1));
            await page
              .locator(`text=Day ${day + 1}: rooms`)
              .waitFor({ timeout: 20_000 });
            await still(page);
            const end = await streamEnd(page);
            // A look as the answer reaches the box's edge, and one as it runs on past the view.
            if (!shot && end.clear < 40) {
              shot = true;
              await shoot(page, shots, `stream-${name}-reaches-the-box`);
            }
            // Said with the reading, so a failure names the look and how far the answer had come.
            await expectSettled(async () => ({
              [`${look.name}, day ${day + 1}`]: Math.min(
                0,
                Math.round((await meeting(page)).clear),
              ),
            })).toEqual({ [`${look.name}, day ${day + 1}`]: 0 });
            if (end.over > 120) break;
          }
          if (day === PIECES)
            throw new Error("the answer never grew past the view");
          await shoot(page, shots, `stream-${name}-past-the-view`);
          server.finishRun();
          await still(page);
          await expectSettled(async () => ({
            [`${look.name}, finished`]: Math.min(
              0,
              Math.round((await meeting(page)).clear),
            ),
          })).toEqual({ [`${look.name}, finished`]: 0 });
          await page.close();
        }
        // Four looks, each an answer streamed a piece at a time and read after every piece.
      }, 600_000);
});

describe.skipIf(!asked)("the room between the end and the box", () => {
  /*
   * THE SAME ROOM IN EVERY LOOK. The scroller follows a growing answer a frame after it grows, as
   * chat scrollers do, so for that frame the newest line stands lower by what it just grew; the room
   * between the conversation's end and the box is what keeps that frame's line clear of the box. With
   * reduced transparency set by OpenBot Desktop's attribute, the gap above the box went with the
   * glass, and the room was 8px less than in every other look: on staging, in Safari at a computer,
   * a long answer's newest line was drawn 5 to 6px under the opaque box for a frame, several times
   * an answer, and never in light, dark or forced colours. So at the end of the conversation, the
   * room in each look is the room in light.
   */
  for (const engine of engines)
    for (const window of WINDOWS)
      test(`is the same in every look, in ${engine}, ${window.name}`, async () => {
        const room: Record<string, number> = {};
        for (const look of LOOKS) {
          const page = await opened(engine, look.theme, window);
          await look.set(page);
          // At the end of the conversation, as a person following the answer is.
          await page
            .locator("[data-slot=message-scroller-viewport]")
            .evaluate((viewport) => {
              viewport.scrollTop = viewport.scrollHeight;
            });
          await still(page);
          await shoot(
            page,
            shots,
            `room-${engine}-${window.name}-${look.name.replaceAll(" ", "-")}`,
          );
          room[look.name] = Math.round((await meeting(page)).clear);
          await page.close();
        }
        // Said as every look's room next to light's, so a failure names the look that differs.
        const light = room.light ?? Number.NaN;
        expect(room).toEqual(
          Object.fromEntries(LOOKS.map((look) => [look.name, light])),
        );
      });
});

describe.skipIf(!asked)("the last thing in a conversation", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const [w, window] of WINDOWS.entries())
        test(`clears the message box, whatever it is and whatever stands over the box, in ${engine}, ${theme}, ${window.name}`, async () => {
          for (const [o, standing] of OVER.entries()) {
            // Every kind meets every state over the box across the three windows.
            kind = KIND_NAMES[(w + o) % KIND_NAMES.length] ?? "reply";
            over = standing;
            const page = await opened(engine, theme, window);
            const name = `${engine}-${theme}-${window.name}-${kind}-${standing.replaceAll(" ", "-")}`;
            await shoot(page, shots, `last-item-${name}`);
            // Said with the reading, so a failure names the kind and what stood over the box.
            const clear = async () => ({
              [`${kind}, ${standing}`]: Math.min(
                0,
                (await meeting(page)).clear,
              ),
            });
            await expectSettled(clear).toEqual({ [`${kind}, ${standing}`]: 0 });
            await expectSettled(
              async () => (await meeting(page)).under,
            ).toEqual([]);
            await expectSettled(() => faceStep(page)).toBeLessThan(3);
            // The box grows by several lines: the end moves up with it.
            await grow(page);
            await shoot(page, shots, `last-item-${name}-grown`);
            await expectSettled(clear).toEqual({ [`${kind}, ${standing}`]: 0 });
            await expectSettled(
              async () => (await meeting(page)).under,
            ).toEqual([]);
            await page.close();
          }
        });
});
