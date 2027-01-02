import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { atTestEnd } from "../../tests/support/wait-until";
import { approvalInboxResponse, SkipApprovalsServer } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import {
  box,
  CONVERSATION,
  type ConversationServer,
  shoot,
  startConversationServer,
  styleConversation,
} from "./conversation-browser-scene";
import { CONVERSATIONS_PATH, ORGANIZATION_PATH } from "./conversations-api";
import {
  catalogueBody,
  catalogueView,
  modelChoiceConversation,
} from "./models-api";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(90_000);

/**
 * THE TOP OF A CONVERSATION IN THE NEW DESIGN, IN A REAL BROWSER: the top bar and the transcript
 * under it. The app's own conversation route, with the server offering the new design (`redesign`).
 *
 * - At a computer the design's header is a row of its own (`.cHead`): the transcript starts below
 *   it, never behind it. Scrolled past its top, the words fade in over 32px at that edge
 *   (`readingAbove`) rather than being cut off at it, where they read as running under the bar.
 * - On a phone (390 wide) the transcript runs on under the header by design, which sits on the page's
 *   colour at 82%, blurred, and the first message starts below it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/conversation-frame-browser.test.tsx
 *
 * OPENBOT_APP_ENGINES=chromium,webkit adds WebKit; OPENBOT_APP_SHOTS=<dir> saves each, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter(Boolean);

const BOT = {
  ...getGetBotResponseMock().bot,
  id: "general-assistant",
  name: "Travel desk",
  avatarSeed: "travel-desk",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  packageBotId: "general-assistant" as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};
const MODEL = {
  id: "claude-sonnet-5-5",
  label: "Claude Sonnet 5.5",
  vendor: "anthropic",
  efforts: [],
  defaultEffort: null,
};
/** A long answer, so the transcript fills the screen and runs on above it. */
const ANSWER = Array.from(
  { length: 14 },
  (_, step) =>
    `Step ${step + 1}. Book the rooms near the venue, confirm the speakers, and send the agenda to everyone who said yes before Friday.`,
).join("\n\n");

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

let server: ConversationServer;
const browsers: [string, Browser][] = [];
const skip = new SkipApprovalsServer(() => BOT.id);

async function also(request: Request): Promise<Response | undefined> {
  const { method } = request;
  const url = new URL(request.url);
  const path = url.pathname;
  const sent = method === "GET" ? null : await request.text();
  const mode = skip.answer(method, request.url, sent);
  if (mode) return mode;
  const listed = answerBotsList(
    request.url,
    { method, body: sent },
    { visible: [BOT] },
  );
  if (listed) return listed;
  if (method !== "GET") return undefined;
  if (modelChoiceConversation(path) !== undefined)
    return Response.json({
      model: MODEL.id,
      effort: null,
      connection: null,
      stopped: null,
    });
  if (catalogueView(url) === "offered")
    return Response.json(
      catalogueBody({
        provider: "anthropic",
        source: "anthropic",
        exposure: "all",
        default: MODEL.id,
        models: [MODEL],
      }),
    );
  if (path === `${ORGANIZATION_PATH}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      conversationBotChange: true,
      transcription: true,
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      redesign: true,
    });
  if (path === `${ORGANIZATION_PATH}/bots/${BOT.id}`)
    return Response.json({ bot: BOT });
  if (path === CONVERSATIONS_PATH)
    return Response.json({ conversations: [], nextCursor: null });
  if (path === `${CONVERSATIONS_PATH}/${CONVERSATION}`)
    return Response.json({
      conversation: {
        id: CONVERSATION,
        name: BOT.name,
        botIds: [BOT.id],
        threadId: "frame-thread",
        active: true,
        lastMessageAt: "2026-12-08T18:00:00.000Z",
        work: [],
      },
    });
  return approvalInboxResponse(request.url, {
    enabled: true,
    preferences: { enabled: true, mode: "manual" },
    team: { defaultMode: "manual", ...skip.team() },
    questions: [],
  });
}

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: ANSWER,
    fixture: "message-box-glass.fixture.tsx",
    also,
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

/** The conversation with the long answer in it, styled as the app's build styles it. */
async function conversation(
  engine: string,
  size: { width: number; height: number },
  theme: "light" | "dark",
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  server.reset();
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=${theme}`);
  await box(page).waitFor();
  await page.locator("[data-slot=composer][data-glass]").waitFor();
  await box(page).click();
  await page.keyboard.type("Plan the launch week.");
  await page.keyboard.press("Enter");
  await page.getByText("Step 14.").waitFor();
  const offer = page.getByRole("button", { name: "Dismiss notifications" });
  if (await offer.count()) await offer.click();
  await styleConversation(page);
  await still(page);
  return page;
}

/** The top bar, the transcript's scroller and its first message, as drawn. */
function frame(page: Page) {
  return page.evaluate(() => {
    const header = document.querySelector("[data-slot=conversation-header]");
    const viewport = document.querySelector<HTMLElement>(
      "[data-slot=message-scroller-viewport]",
    );
    if (!header || !viewport) return null;
    const first = [...viewport.querySelectorAll<HTMLElement>("*")].find(
      (one) =>
        one.children.length === 0 &&
        one.textContent?.trim() === "Plan the launch week.",
    );
    const style = getComputedStyle(viewport);
    const headerStyle = getComputedStyle(header);
    return {
      headerBottom: header.getBoundingClientRect().bottom,
      headerBlur:
        headerStyle.getPropertyValue("backdrop-filter") ||
        headerStyle.getPropertyValue("-webkit-backdrop-filter"),
      transcriptTop: viewport.getBoundingClientRect().top,
      firstTop: first ? first.getBoundingClientRect().top : null,
      scrollTop: viewport.scrollTop,
      readingAbove: viewport.hasAttribute("data-reading-above"),
      mask:
        style.getPropertyValue("mask-image") ||
        style.getPropertyValue("-webkit-mask-image"),
    };
  });
}

/** The transcript scrolled by the wheel, as a person scrolls: to its top, or back from its end. */
async function scroll(page: Page, by: number | "top") {
  const viewport = page.locator("[data-slot=message-scroller-viewport]");
  // Where it is once it holds still: a point read while it is still being placed misses it.
  const area = await steadyBox(viewport);
  if (!area) throw new Error("no transcript");
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.wheel(0, by === "top" ? -20_000 : by);
  // A wheel can keep scrolling after every layout box is still. On Linux
  // WebKit the first message was measured hundreds of pixels before the top.
  if (by === "top")
    await expectSettled(() => viewport.evaluate((el) => el.scrollTop)).toBe(0);
  await still(page);
}

describe.skipIf(!asked)("the top of a conversation in the new design", () => {
  for (const engine of engines) {
    test(`at a computer the transcript starts below the top bar, and fades in under it once scrolled, in ${engine}`, async () => {
      for (const theme of ["light", "dark"] as const) {
        const page = await conversation(engine, DESKTOP, theme);
        // A little way back from the end, as a person reads.
        await scroll(page, -120);
        const reading = await frame(page);
        expect(reading).not.toBeNull();
        expect(reading?.transcriptTop ?? 0).toBeGreaterThanOrEqual(
          Math.floor(reading?.headerBottom ?? Number.POSITIVE_INFINITY),
        );
        expect(reading?.readingAbove).toBe(true);
        expect(reading?.mask).toContain("32px");
        await shoot(page, shots, `frame-desktop-${theme}-${engine}`);
        // At its top, nothing above to fade.
        await scroll(page, "top");
        const top = await frame(page);
        expect(top?.scrollTop).toBe(0);
        expect(top?.readingAbove).toBe(false);
        expect(top?.mask ?? "").not.toContain("32px");
        await shoot(page, shots, `frame-desktop-top-${theme}-${engine}`);
        await page.close();
      }
    });

    test(`on a phone the transcript runs on under a blurred header, its first message below it, in ${engine}`, async () => {
      for (const theme of ["light", "dark"] as const) {
        const page = await conversation(engine, PHONE, theme);
        await scroll(page, "top");
        const top = await frame(page);
        expect(top).not.toBeNull();
        expect(top?.scrollTop).toBe(0);
        expect(top?.headerBlur).toContain("blur");
        expect(top?.transcriptTop ?? 0).toBeLessThan(top?.headerBottom ?? 0);
        expect(top?.firstTop ?? 0).toBeGreaterThanOrEqual(
          Math.floor(top?.headerBottom ?? Number.POSITIVE_INFINITY),
        );
        // No fade at the top on a phone: the header blurs what runs under it.
        expect(top?.mask ?? "").not.toContain("32px");
        await shoot(page, shots, `frame-phone-top-${theme}-${engine}`);
        await scroll(page, 600);
        await shoot(page, shots, `frame-phone-reading-${theme}-${engine}`);
        await page.close();
      }
    });
  }
});
