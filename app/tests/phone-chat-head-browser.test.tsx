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
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(120_000);

/**
 * A BOT'S NAME IN ITS CHAT'S HEAD ON A PHONE, IN FULL.
 *
 * Found on staging at 390px: the head of a Bot's main chat cut "General Assistant" to "Gen…". The head
 * carried the Bot's work, Add people and its settings beside Call, Chat options and Search, where the
 * design's phone head has only Call, Chat options and Search; a normal name had a few pixels left.
 * The design's phone head (its rules for 439px and less) gives the name the whole of the room between
 * the rails toggle and Call, on up to two lines; a subthread's title has two lines too.
 *
 * Drawn by the real conversation route in the app's frame, with the app's stylesheet, against a server
 * that offers the redesign, main chats, voice and shared conversations (so every control of the head
 * is there), at 375px and 390px, in light and dark.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/phone-chat-head-browser.test.tsx
 *
 * In Chromium and WebKit both, unless OPENBOT_APP_ENGINES names others: Safari floors a line of
 * fractional height inside a clamped box where Chromium keeps it, so a name that fit in Chromium
 * was clipped in Safari, and a Chromium-only run passed it. OPENBOT_APP_SHOTS=<dir> saves the screens.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium,webkit")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

const ORGANIZATION = "/api/v2/organizations/default";
const NORMAL = "General Assistant";
const LONG =
  "Quarterly Enterprise Pipeline Reconciliation and Forecasting Analyst";
/** The Bot's name, as the server says it for the test under way. */
let botName = NORMAL;
const lead = () => ({
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: botName,
  avatarSeed: BOT_ID,
  finish: null,
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
});

const SUBTHREAD = "doors-subthread";
const TITLE = "Check tonight's doors time and parking";
const at = new Date(Date.UTC(2026, 11, 31, 10, 0)).toISOString();
const subthread = () => ({
  id: SUBTHREAD,
  name: TITLE,
  botIds: [BOT_ID],
  threadId: "doors-thread",
  active: true,
  lastMessageAt: at,
  summary: TITLE,
  opening: null,
  lastMessage: null,
  lastMessageBotId: null,
  createdAt: at,
  pinned: false,
  lastReadAt: at,
  canRename: true,
  task: false,
  work: [],
  main: false,
  originConversationId: CONVERSATION,
  driver: "you",
  tookOver: false,
});

const json = (body: unknown) =>
  Response.json(body, { headers: { "cache-control": "private, no-store" } });

/** The redesign, main chats, voice and shared conversations on: every control of the head drawn. */
async function headServer(request: Request): Promise<Response | undefined> {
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
      mainConversations: true,
      voice: true,
      sharedConversations: true,
      sharedConversationsStart: true,
    });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [lead()], nextCursor: null });
  if (path === `${ORGANIZATION}/bots/${BOT_ID}`) return json({ bot: lead() });
  if (path === `${ORGANIZATION}/conversations/${SUBTHREAD}`)
    return json({ conversation: subthread() });
  if (
    path === `${ORGANIZATION}/conversations` &&
    url.searchParams.has("subthreadsOf")
  )
    return json({ conversations: [subthread()], nextCursor: null });
  return undefined;
}

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "On it.",
    fixture: "phone-team-chat.fixture.tsx",
    also: headServer,
  });
  await launchBrowserEngines(
    await import("playwright-core"),
    engines.join(","),
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

async function open(
  engine: string,
  theme: "light" | "dark",
  width: number,
  conversation: string,
  previousSettingsLink = false,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const phone = width < 600;
  const page = await browser.newPage({
    viewport: { width, height: phone ? 844 : 800 },
    colorScheme: theme,
    reducedMotion: "reduce",
    ...(phone ? { hasTouch: true, isMobile: engine === "chromium" } : {}),
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  const address = new URL(`/channel/${conversation}`, server.origin);
  address.searchParams.set("theme", theme);
  if (previousSettingsLink) address.searchParams.set("settings", "true");
  await page.goto(address.href);
  await page.evaluate(() =>
    document.documentElement.setAttribute("data-redesign", ""),
  );
  await page
    .locator(
      phone ? "[data-phone-header]" : '[data-slot="conversation-header"]',
    )
    .waitFor({ state: "attached", timeout: 20_000 });
  return page;
}

/**
 * What the head shows of its heading: the text drawn, whether any of it is cut (clipped sideways or
 * below its last line), and whether every control of the head is on screen and clear of the heading.
 */
const headingAsSeen = (page: Page, selector: string) =>
  page.locator("[data-phone-header]").evaluate((head, selector) => {
    const name = head.querySelector(selector) as HTMLElement | null;
    if (!name) return null;
    const box = name.getBoundingClientRect();
    const controls = [...head.querySelectorAll("button, a")]
      .filter((control) => !control.contains(name))
      .map((control) => control.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0);
    return {
      text: name.textContent?.trim() ?? "",
      cut:
        name.scrollWidth > name.clientWidth + 0.5 ||
        name.scrollHeight > name.clientHeight + 0.5,
      width: box.width,
      offScreen: controls.some(
        (rect) => rect.left < -0.5 || rect.right > innerWidth + 0.5,
      ),
      overlaps: controls.some(
        (rect) =>
          rect.left < box.right - 0.5 &&
          rect.right > box.left + 0.5 &&
          rect.top < box.bottom - 0.5 &&
          rect.bottom > box.top + 0.5,
      ),
      sideways: document.documentElement.scrollWidth > innerWidth,
      // The head's first control sits at its inset (8px on a phone, 16px at a computer), with no
      // blank room before it: room kept for a toggle the head already draws squeezed the name.
      atEdge:
        Math.min(...controls.map((rect) => rect.left)) -
          (
            head.closest('[data-slot="conversation-header"]') ??
            head.querySelector('[data-slot="conversation-header"]') ??
            head
          ).getBoundingClientRect().left <=
        16.5,
    };
  }, selector);

/** The Bot's name in the main chat's heading (inside "{Bot} settings"): the box that holds it. */
const BOT_NAME = "#pageHeading span:has(> bdi)";
/** A subthread's title, its heading: the box that holds it. */
const SUBTHREAD_TITLE = "#pageHeading > span";
/** The Bot's name in a subthread's Back to {Bot}: the box that holds it. */
const BACK_NAME = 'a[aria-label^="Back to"] span:has(> bdi)';

/** Use the font shipped by the app. The fixture serves Inter at /files/, while the injected
 * stylesheet's relative ./files/ links resolve under /channel/. */
async function styleWithInter(page: Page) {
  await page.route("**/channel/files/*.woff2", (route) =>
    route.continue({
      url: route.request().url().replace("/channel/files/", "/files/"),
    }),
  );
  await styleConversation(page);
  expect(
    await page.evaluate(() =>
      [...document.fonts].some(
        (face) =>
          face.family.includes("Inter Variable") && face.status === "loaded",
      ),
    ),
  ).toBe(true);
}

async function checkBotSettings(page: Page) {
  await page
    .locator("#side-panel .bot-settings-intro")
    .getByText(NORMAL, { exact: true })
    .waitFor();
  const search = new URL(page.url()).searchParams;
  expect(search.get("panel")).toBe("bot-settings");
  expect(search.get("panelBot")).toBe(BOT_ID);
  expect(search.has("settings")).toBe(false);
  await expectSettled(() =>
    page.getByRole("button", { name: /^(Unpin|Pin) conversation$/ }).count(),
  ).toBe(0);
}

describe.skipIf(!asked)("a chat's head on a phone", () => {
  for (const engine of engines)
    for (const width of [375, 390])
      test(`shows the Bot's name and a subthread's title in full, at ${width}px in ${engine}`, async () => {
        for (const theme of ["light", "dark"] as const) {
          botName = NORMAL;
          const main = await open(engine, theme, width, CONVERSATION);
          await main
            .getByRole("heading", { name: `Chat with ${NORMAL}` })
            .waitFor({ timeout: 20_000 });
          await styleConversation(main);
          await expectSettled(() => headingAsSeen(main, BOT_NAME)).toEqual({
            text: NORMAL,
            cut: false,
            width: expect.any(Number),
            offScreen: false,
            overlaps: false,
            sideways: false,
            atEdge: true,
          });
          await shoot(main, shots, `main-${width}-${theme}-${engine}`);
          // What the head gave up on a phone is a row in Chat options, not gone.
          await main
            .getByRole("button", { name: "Conversation options" })
            .click();
          const menu = main.getByRole("menu", { name: "Chat options" });
          for (const row of ["Bot settings", "Start a group"])
            await menu
              .getByRole("menuitem", { name: row })
              .waitFor({ timeout: 20_000 });
          await shoot(main, shots, `main-options-${width}-${theme}-${engine}`);
          await expectSettled(() =>
            menu
              .getByRole("menuitem", { name: "This conversation's Bot" })
              .count(),
          ).toBe(0);
          await menu
            .getByRole("menuitem", { name: "Bot settings", exact: true })
            .click();
          await checkBotSettings(main);
          await main.close();

          // A subthread: its title, on up to two lines, in full.
          const sub = await open(engine, theme, width, SUBTHREAD);
          await sub
            .getByRole("heading", { name: TITLE })
            .waitFor({ timeout: 20_000 });
          await styleConversation(sub);
          await expectSettled(() =>
            headingAsSeen(sub, SUBTHREAD_TITLE),
          ).toEqual({
            text: TITLE,
            cut: false,
            width: expect.any(Number),
            offScreen: false,
            overlaps: false,
            sideways: false,
            atEdge: true,
          });
          await shoot(sub, shots, `subthread-${width}-${theme}-${engine}`);
          await sub.close();
        }
      });

  // 380px is the narrowest head with Call alongside the name, and the first at 16px.
  for (const engine of engines)
    test(`a two-line Bot name fits beside Call in the app's font at 380px in ${engine}`, async () => {
      botName = "Engineering Coordinator";
      const page = await open(engine, "light", 380, CONVERSATION);
      await page
        .getByRole("heading", { name: `Chat with ${botName}` })
        .waitFor();
      await styleWithInter(page);
      await page.getByRole("button", { name: "Call", exact: true }).waitFor();
      await expectSettled(() => headingAsSeen(page, BOT_NAME)).toEqual({
        text: botName,
        cut: false,
        width: expect.any(Number),
        offScreen: false,
        overlaps: false,
        sideways: false,
        atEdge: true,
      });
      await shoot(page, shots, `main-two-lines-380-light-${engine}`);
      // Chromium can clip the top without adding it to scrollHeight. Check both edges of each line.
      const lines = await page.locator(BOT_NAME).evaluate((name) => {
        const box = name.getBoundingClientRect();
        return [...(name.querySelector("bdi")?.getClientRects() ?? [])].map(
          (line) => line.top >= box.top && line.bottom <= box.bottom,
        );
      });
      expect(lines).toEqual([true, true]);
      await page.close();
      botName = NORMAL;
    });

  for (const engine of engines)
    test(`a truly long name is cut at the end of its room, nothing pushed off, in ${engine}`, async () => {
      botName = LONG;
      const page = await open(engine, "light", 375, CONVERSATION);
      await page
        .getByRole("heading", { name: `Chat with ${LONG}` })
        .waitFor({ timeout: 20_000 });
      await styleConversation(page);
      await expectSettled(async () => {
        const seen = await headingAsSeen(page, BOT_NAME);
        return seen && { ...seen, width: seen.width > 100 };
      }).toEqual({
        text: LONG,
        cut: true,
        width: true,
        offScreen: false,
        overlaps: false,
        sideways: false,
        atEdge: true,
      });
      await shoot(page, shots, `main-long-375-light-${engine}`);
      await page.close();
      botName = NORMAL;
    });

  for (const engine of engines) {
    test(`the sidebar toggle stays flat while expanded, in ${engine}`, async () => {
      const page = await open(engine, "dark", 1280, CONVERSATION);
      await styleConversation(page);
      const button = page.locator("#shell-rails-toggle");
      await expectSettled(() => button.getAttribute("aria-expanded")).toBe(
        "true",
      );
      expect(
        await button.evaluate((el) => getComputedStyle(el).backgroundColor),
      ).toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
      await button.press("Enter");
      await expectSettled(() => button.getAttribute("aria-expanded")).toBe(
        "false",
      );
      await button.press("Enter");
      await expectSettled(() => button.getAttribute("aria-expanded")).toBe(
        "true",
      );
    });

    test(`the chat gear and old links open the current Bot's settings, in ${engine}`, async () => {
      botName = NORMAL;
      for (const id of [CONVERSATION, SUBTHREAD]) {
        const page = await open(engine, "light", 1280, id);
        await page
          .getByRole("heading", {
            name: id === CONVERSATION ? `Chat with ${NORMAL}` : TITLE,
          })
          .waitFor();
        // Let the composer take its initial focus before sending keys to the header.
        await styleConversation(page);
        const gear = page
          .locator('[data-slot="conversation-header"]')
          .getByRole("button", { name: "Bot settings", exact: true });
        await expectSettled(() => gear.count()).toBe(1);
        await gear.press("Enter");
        await checkBotSettings(page);
        await expectSettled(() => gear.getAttribute("aria-expanded")).toBe(
          "true",
        );
        await page.keyboard.press("Escape");
        await expectSettled(() => gear.getAttribute("aria-expanded")).toBe(
          "false",
        );
        await expectSettled(() =>
          gear.evaluate((el) => document.activeElement === el),
        ).toBe(true);
        await page.close();
      }
      const old = await open(engine, "dark", 1280, CONVERSATION, true);
      await checkBotSettings(old);
    });
  }

  // At a computer the name stays in full, clear of every control.
  for (const engine of engines)
    test(`at a computer the head starts at its inset, the Bot's name in full, in ${engine}`, async () => {
      botName = NORMAL;
      for (const [conversation, selector, text] of [
        [CONVERSATION, BOT_NAME, NORMAL],
        [SUBTHREAD, SUBTHREAD_TITLE, TITLE],
      ] as const) {
        const page = await open(engine, "light", 1280, conversation);
        // Measured once the heading is drawn, as the phone cases are (WebKit draws it later).
        await page
          .getByRole("heading", {
            name: conversation === CONVERSATION ? `Chat with ${NORMAL}` : TITLE,
          })
          .waitFor({ timeout: 20_000 });
        await styleConversation(page);
        // A subthread's title keeps one line at a computer and may be cut at the end of its room;
        // this screen's width is not what is under test for it, only where the head starts.
        const main = conversation === CONVERSATION;
        await expectSettled(async () => {
          const seen = await headingAsSeen(page, selector);
          return seen && { ...seen, cut: main ? seen.cut : null };
        }).toEqual({
          text,
          cut: main ? false : null,
          width: expect.any(Number),
          offScreen: false,
          overlaps: false,
          sideways: false,
          atEdge: true,
        });
        await shoot(
          page,
          shots,
          `computer-${main ? "main" : "subthread"}-${engine}`,
        );
        await page.close();
      }
    });

  /*
   * A subthread's Back to {Bot} at a computer (the design's `#backMain`, up to 38% of the heading).
   * It keeps the room it is allowed, and the title beside it gives way first: at 1366px, beside the
   * subthread list, "General Assistant" shows in full where the two used to shrink together and cut
   * it. At 1280px the design's 38% is a little less than the name in Inter. A narrower system font
   * can still fit. In either case the link takes its natural width up to that limit.
   * A name too long for its room is cut at the end, its whole name still the link's title and its
   * name for a screen reader.
   */
  const wayBack = (page: Page) =>
    page.locator(BACK_NAME).evaluate((label) => {
      const back = label.parentElement;
      const heading = back?.parentElement;
      if (!back || !heading) return null;
      const width = back.getBoundingClientRect().width;
      const total = heading.getBoundingClientRect().width;
      const room = total * 0.38 - (width - label.getBoundingClientRect().width);
      return {
        share: width / total,
        needsCut: label.scrollWidth > Math.round(room),
        // The name must get all the width it needs up to the cap. DOM widths round to pixels.
        usesRoom:
          Math.abs(label.clientWidth - Math.min(label.scrollWidth, room)) <= 1,
      };
    });
  for (const engine of engines)
    test(`at a computer a subthread's way back keeps its room and names its Bot, in ${engine}`, async () => {
      for (const [width, name, expectedCut] of [
        [1366, NORMAL, false],
        [1440, NORMAL, false],
        [1280, NORMAL, true],
        [1280, LONG, true],
        // Also check the same tight fit before the app's font loads.
        [1280, NORMAL, null],
      ] as const) {
        botName = name;
        const page = await open(engine, "light", width, SUBTHREAD);
        const back = page.getByRole("link", { name: `Back to ${name}` });
        await back.waitFor({ timeout: 20_000 });
        if (expectedCut === null) await styleConversation(page);
        else await styleWithInter(page);
        const cut = expectedCut ?? (await wayBack(page))?.needsCut;
        await expectSettled(async () => {
          const seen = await headingAsSeen(page, BACK_NAME);
          const size = await wayBack(page);
          // Its whole name, where the link is cut, on a pointer's hover.
          const title = await back.getAttribute("title");
          return (
            seen && {
              ...seen,
              title,
              width: seen.width > 60,
              // Cut only once it has all the room it is allowed.
              atItsRoom: cut ? size !== null && size.share > 0.375 : null,
              usesRoom: size?.usesRoom,
            }
          );
        }).toEqual({
          text: name,
          title: `Back to ${name}`,
          cut,
          width: true,
          offScreen: false,
          overlaps: false,
          sideways: false,
          atEdge: true,
          atItsRoom: cut ? true : null,
          usesRoom: true,
        });
        await shoot(
          page,
          shots,
          `computer-back-${width}-${expectedCut === null ? "fallback" : name === LONG ? "long" : "normal"}-${engine}`,
        );
        await page.close();
      }
      botName = NORMAL;
    });
});
