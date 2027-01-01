import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { atTestEnd } from "../../tests/support/wait-until";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { ownBrowsersAsked } from "./browser-engines";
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
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * DICTATION IN THE NEW DESIGN'S BOX, IN A REAL BROWSER: the app's own conversation, the server
 * offering the new design and a transcription provider, Chromium's fake microphone
 * (`--use-fake-device-for-media-stream`, with its permission answered yes by
 * `--use-fake-ui-for-media-stream`) recording for real through MediaRecorder.
 *
 * - Recording: the line takes the draft's place inside the box (the design's `#dictation`): Cancel,
 *   the time, the real sound, Stop and transcribe, Transcribe and send, in that order, on one line.
 * - A problem (the server refusing the recording as too long) is said on that line, inside the box.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/composer-dictation-line-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir>: each state in light and dark, at a computer and on a phone.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const THREAD = "dictation-thread";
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
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

let server: ConversationServer;
let browser: Browser | undefined;
let transcriptions = 0;

async function also(request: Request): Promise<Response | undefined> {
  const { method } = request;
  const url = new URL(request.url);
  const path = url.pathname;
  if (method === "POST" && path === `${ORGANIZATION_PATH}/transcriptions`) {
    transcriptions++;
    return Response.json(
      {
        error: {
          code: "PAYLOAD_TOO_LARGE",
          message: "That recording is too long. Record a shorter one.",
        },
      },
      { status: 413 },
    );
  }
  const sent = method === "GET" ? null : await request.text();
  const listed = answerBotsList(
    request.url,
    { method, body: sent },
    { visible: [BOT] },
  );
  if (listed) return listed;
  if (method !== "GET") return undefined;
  if (path === `${ORGANIZATION_PATH}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      firstRunInCreate: true,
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
        threadId: THREAD,
        active: true,
        lastMessageAt: "2026-12-08T18:00:00.000Z",
        work: [],
      },
    });
  return approvalInboxResponse(request.url, {
    enabled: true,
    preferences: { enabled: true, mode: "manual" },
    team: { defaultMode: "manual" },
    questions: [],
  });
}

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "Booked.",
    fixture: "message-box-glass.fixture.tsx",
    also,
  });
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({
    channel: "chromium",
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop();
}, BROWSER_TEARDOWN_MS);

beforeEach(() => {
  server?.reset();
  transcriptions = 0;
});

type Theme = "light" | "dark";

async function open(theme: Theme, size: typeof DESKTOP): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.goto(
    `${server.origin}/channel/${CONVERSATION}?theme=${theme}`,
  );
  await box(page).waitFor();
  await page.locator("[data-slot=composer][data-glass]").waitFor();
  await styleConversation(page);
  return page;
}

/** Where the line and its parts are drawn, and whether each sits inside the box's panel. */
function drawn(page: Page) {
  return page.evaluate(() => {
    const form = document.querySelector<HTMLElement>(
      "[data-slot=composer][data-glass]",
    );
    const line = form?.querySelector<HTMLElement>(
      "[data-slot=composer-dictation]",
    );
    if (!form || !line) throw new Error("no dictation line in the box");
    const rect = (one: Element | null) => {
      if (!one) return null;
      const { x, y, width, height } = one.getBoundingClientRect();
      return { x, y, width, height };
    };
    const outer = rect(form);
    const inside = (one: Element | null) => {
      const r = rect(one);
      return (
        r !== null &&
        outer !== null &&
        r.x >= outer.x &&
        r.y >= outer.y &&
        r.x + r.width <= outer.x + outer.width &&
        r.y + r.height <= outer.y + outer.height
      );
    };
    const parts = [
      "[data-slot=composer-dictate-cancel]",
      "time",
      "[data-slot=composer-dictation-meter]",
      "[data-slot=composer-dictate-stop]",
      "[data-slot=composer-dictate-send]",
    ].map((selector) => line.querySelector(selector));
    const alert = line.querySelector("[role=alert]");
    return {
      lineInside: inside(line),
      lineHeight: line.getBoundingClientRect().height,
      order: parts.map((part) => rect(part)?.x ?? null),
      partsInside: parts.map((part) => part === null || inside(part)),
      alertInside: alert ? inside(alert) : null,
    };
  });
}

describe.skipIf(!asked)("dictation in the new design's box", () => {
  for (const theme of ["light", "dark"] as const)
    for (const [place, size] of [
      ["desktop", DESKTOP],
      ["phone", PHONE],
    ] as const)
      test(`recording and its problem sit in the box, ${place}, ${theme}`, async () => {
        const page = await open(theme, size);
        await page.getByRole("button", { name: "Dictate a message" }).click();
        await page.getByRole("button", { name: "Cancel dictation" }).waitFor();
        await page.getByRole("timer").waitFor();
        await page.getByRole("img", { name: "Live audio waveform" }).waitFor();
        await styleConversation(page);
        await still(page);
        const recording = await drawn(page);
        expect(recording.lineInside).toBe(true);
        expect(recording.partsInside.every(Boolean)).toBe(true);
        expect(recording.lineHeight).toBeGreaterThanOrEqual(52);
        // Cancel, the time, the sound, Stop and transcribe, Transcribe and send: left to right.
        const xs = recording.order.map((x) => x ?? Number.NaN);
        expect(xs).toEqual([...xs].sort((a, b) => a - b));
        await shoot(page, shots, `recording-${place}-${theme}`);

        await page.getByRole("button", { name: "Transcribe and send" }).click();
        await page.getByRole("alert").waitFor();
        await still(page);
        const problem = await drawn(page);
        expect(problem.alertInside).toBe(true);
        expect(problem.lineInside).toBe(true);
        expect(transcriptions).toBe(1);
        expect(server.scene().runs).toEqual([]);
        await shoot(page, shots, `error-${place}-${theme}`);
      }, 60_000);
});
