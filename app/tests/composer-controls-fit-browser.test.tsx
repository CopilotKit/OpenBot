import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import { expectSettled } from "../../tests/support/settled-read";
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
import { test } from "./renderer-crash";

/**
 * EVERY CONTROL OF THE MESSAGE BOX IS WHOLE AND INSIDE IT, HOWEVER LONG THE NAMES, IN A REAL BROWSER.
 *
 * On a phone a long model name beside the approvals pushed Send out through the box's right edge,
 * and half of it was cut off. The names are what gives way: Send, the microphone, Stop, attach and
 * the approvals keep their size, inside the box, and none lies over another.
 *
 * Home, a new conversation and a conversation are the app's own routes, with a long Bot name, model
 * and thinking level, at every phone width, with approvals on and skipped, with larger text, while a
 * Bot works, while it waits for an answer, while recording, and in the narrow column beside a panel.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/composer-controls-fit-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> each place is saved at phone and desktop width, in light and in dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const PHONES = [320, 360, 390, 430];
const THREAD = "launch-thread";
const QUESTION_ID = "q-kickoff";
const BOT = {
  ...getGetBotResponseMock().bot,
  id: "general-assistant",
  name: "Travel desk for the whole Lisbon office and its partners",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  packageBotId: "general-assistant" as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};
const LONG_MODEL = {
  id: "claude-sonnet-5-5",
  label: "Claude Sonnet 5.5 with extended context",
  vendor: "anthropic",
  efforts: ["low", "medium", "high", "xhigh"],
  defaultEffort: "xhigh",
};

let server: ConversationServer;
const browsers: [string, Browser][] = [];
let skip = new SkipApprovalsServer(() => BOT.id);
/** Whether the Bot waits for an answer written in the message box. */
let waits = false;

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
      model: null,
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
        default: LONG_MODEL.id,
        models: [LONG_MODEL],
      }),
    );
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
    });
  if (path === `${ORGANIZATION_PATH}/bots/${BOT.id}`)
    return Response.json({ bot: BOT });
  if (path === `${ORGANIZATION_PATH}/bots/${BOT.id}/delegation`)
    return Response.json({
      botId: BOT.id,
      mode: "self",
      model: null,
      effort: null,
      instructions: "",
      agents: [],
      canManage: true,
    });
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
    team: { defaultMode: "manual", ...skip.team() },
    questions: waits
      ? [
          {
            id: QUESTION_ID,
            botId: BOT.id,
            threadId: THREAD,
            channelId: CONVERSATION,
            question: "What is the kickoff for?",
            parts: [
              { header: "Project", question: "What is the kickoff for?" },
            ],
          },
        ]
      : [],
  });
}

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({
    answer: "Planned.",
    fixture: "first-message-thinking.fixture.tsx",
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

beforeEach(() => {
  server?.reset();
  server?.firstRunInCreate(true);
  server?.holdsRuns(false);
  waits = false;
  skip = new SkipApprovalsServer(() => BOT.id);
});

const slot = (page: Page, name: string) =>
  page.locator(`[data-slot=composer] [data-slot=composer-${name}]`);

async function open(
  engine: string,
  path: string,
  { theme = "light", width = 390, picker = "all" } = {},
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    colorScheme: theme as "light" | "dark",
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript(
    ([key, mode]) => window.localStorage.setItem(key, mode),
    [PICKER_MODE_STORAGE_KEY, picker] as const,
  );
  /*
   * A microphone that waits for its permission: recording's own controls show from then on. Both
   * halves of what the page asks a browser for (`recordingSupported`) are stood in for, in every
   * engine: Safari can record, but Playwright's WebKit on Linux can't, and the microphone is off
   * there. Nothing is ever recorded here; only the row's layout is measured.
   */
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => new Promise(() => {}) },
    });
    Object.defineProperty(window, "MediaRecorder", {
      configurable: true,
      value: { isTypeSupported: () => true },
    });
  });
  await page.goto(`${server.origin}${path}?theme=${theme}`);
  await box(page).waitFor();
  await slot(page, "model").waitFor();
  await slot(page, "approvals").waitFor();
  await slot(page, "dictate").waitFor();
  return page;
}

async function type(page: Page) {
  await styleConversation(page);
  // Whatever it is called: it says so where the message answers a question.
  await page.locator("[data-slot=composer] [contenteditable=true]").click();
  await page.keyboard.type("Plan the launch week.");
}

/**
 * What is wrong with the row as it is drawn, in words: a control past the box's edge or over its
 * neighbor, one whose own marks don't fit in it, and a round button squeezed or not pressable all
 * the way across. Nothing, when the row is right.
 */
async function wrong(page: Page): Promise<string[]> {
  await styleConversation(page);
  return page.evaluate(() => {
    const said: string[] = [];
    const frame = document.querySelector("[data-slot=composer]");
    if (!frame) return ["no message box"];
    const edge = frame.getBoundingClientRect();
    const name = (one: Element) =>
      one.getAttribute("data-slot") === "button"
        ? (one.getAttribute("aria-label") ?? "a button")
        : `${one.getAttribute("data-slot")}`;
    const controls = [
      ...frame.querySelectorAll<HTMLElement>(
        "button[data-slot^=composer], button[type=submit], button[aria-label^=Transcribe]",
      ),
    ].filter(
      (one) => !one.closest("[inert]") && one.getClientRects().length > 0,
    );
    const drawn = controls.map((one) => ({
      one,
      rect: one.getBoundingClientRect(),
    }));
    for (const { one, rect } of drawn) {
      const past = Math.max(edge.left - rect.left, rect.right - edge.right);
      if (past > 0.5) said.push(`${name(one)} is ${past}px past the box`);
      for (const part of one.querySelectorAll("svg, img")) {
        const mark = part.getBoundingClientRect();
        if (mark.width === 0) continue;
        if (mark.left < rect.left - 0.5 || mark.right > rect.right + 0.5)
          said.push(`a mark of ${name(one)} is outside it`);
      }
    }
    for (const [index, { one, rect }] of drawn.entries()) {
      const next = drawn[index + 1];
      if (next && rect.right > next.rect.left + 0.5)
        said.push(`${name(one)} lies over ${name(next.one)}`);
    }
    // Send, Stop, attach, the microphone and recording's own: as wide as they are tall, or in words.
    for (const { one, rect } of drawn) {
      if (/-(model|bot|approvals)$/.test(name(one))) continue;
      if (rect.width < 28 || rect.height < 28 || rect.width < rect.height - 0.5)
        said.push(`${name(one)} is ${rect.width} by ${rect.height}`);
      if ((one as HTMLButtonElement).disabled) continue;
      for (const across of [0.2, 0.5, 0.8]) {
        const hit = document.elementFromPoint(
          rect.left + rect.width * across,
          rect.top + rect.height / 2,
        );
        if (!hit || !one.contains(hit))
          said.push(
            `${name(one)} can't be pressed ${across} of the way across`,
          );
      }
    }
    if (document.documentElement.scrollWidth > innerWidth)
      said.push("the page scrolls sideways");
    return said;
  });
}

/** The row at every phone's width, in the text size the person has. */
async function rightOnPhones(page: Page, { text = 16, phones = PHONES } = {}) {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${size}px`;
  }, text);
  const found: Record<number, string[]> = {};
  for (const width of phones) {
    await page.setViewportSize({ width, height: 844 });
    found[width] = await wrong(page);
  }
  expect(found).toEqual(Object.fromEntries(phones.map((width) => [width, []])));
}

const PLACES = [
  { name: "Home", path: "/" },
  { name: "a new conversation", path: "/channel/new" },
  { name: "a conversation", path: `/channel/${CONVERSATION}` },
];

describe.skipIf(!asked)("the message box's controls", () => {
  for (const engine of engines) {
    for (const { name, path } of PLACES) {
      test(`are whole and inside it on ${name}, in ${engine}`, async () => {
        const page = await open(engine, path);
        await type(page);
        await slot(page, "send").and(page.locator(":enabled")).waitFor();
        await rightOnPhones(page);
        // The name gave way, and is cut with an ellipsis; a screen reader still has all of it.
        await page.setViewportSize({ width: 390, height: 844 });
        const label = slot(page, "model").locator(".truncate");
        expect(
          await label.evaluate((one) => one.scrollWidth > one.clientWidth),
        ).toBe(true);
        await expectSettled(() =>
          slot(page, "model").getAttribute("aria-label"),
        ).toContain(LONG_MODEL.label);

        /*
         * Larger text, the browser's own Large. The page is never narrower than 20rem (theme.css),
         * so on a smaller phone it scrolls sideways, and the row in it is the one measured here.
         */
        await rightOnPhones(page, { text: 20, phones: [400, 430] });
      }, 60_000);

      test(`are whole and inside it on ${name} with approvals skipped, in ${engine}`, async () => {
        skip.bots.set(BOT.id, true);
        const page = await open(engine, path);
        await type(page);
        await expectSettled(() =>
          slot(page, "approvals").getAttribute("aria-label"),
        ).toBe("Approvals: Skip approvals");
        await rightOnPhones(page);
      }, 60_000);

      test(`are whole and inside it on ${name} while recording, in ${engine}`, async () => {
        const page = await open(engine, path);
        await type(page);
        await slot(page, "dictate").click();
        await slot(page, "dictate-cancel").waitFor();
        await rightOnPhones(page);
      }, 60_000);
    }

    test(`are whole and inside it with the simplified model picker, in ${engine}`, async () => {
      const page = await open(engine, "/", { picker: "simplified" });
      await type(page);
      await rightOnPhones(page);
    }, 60_000);

    test(`are whole and inside it while the Bot works, in ${engine}`, async () => {
      server.holdsRuns(true);
      const page = await open(engine, `/channel/${CONVERSATION}`);
      await type(page);
      await page.keyboard.press("Enter");
      await slot(page, "stop").waitFor();
      await rightOnPhones(page);
    }, 60_000);

    test(`are whole and inside it while the Bot waits for an answer, in ${engine}`, async () => {
      waits = true;
      const page = await open(engine, `/channel/${CONVERSATION}`);
      await type(page);
      await page.getByRole("button", { name: "Send answer" }).waitFor();
      await rightOnPhones(page);
    }, 60_000);

    test(`are whole and inside it in a column beside a panel, in ${engine}`, async () => {
      skip.bots.set(BOT.id, true);
      const page = await open(engine, `/channel/${CONVERSATION}`, {
        width: 1280,
      });
      await type(page);
      await still(page);
      // The narrowest a conversation is drawn beside a panel (detail-panel.tsx).
      await page.locator("[data-slot=sidebar-inset]").evaluate((column) => {
        (column as HTMLElement).style.flex = "none";
        (column as HTMLElement).style.width = "400px";
      });
      expect(await wrong(page)).toEqual([]);
    }, 60_000);

    test.skipIf(!shots)(
      `screenshots, in ${engine}`,
      async () => {
        for (const theme of ["light", "dark"])
          for (const width of [320, 390, 1280])
            for (const { name, path } of PLACES) {
              const page = await open(engine, path, { theme, width });
              await type(page);
              await shoot(
                page,
                shots,
                `controls-${name.replaceAll(" ", "-")}-${width}-${theme}-${engine}`,
              );
              await page.close();
            }
        // The conversation's other states: skipping approvals, and answering what the Bot asked.
        skip.bots.set(BOT.id, true);
        for (const state of ["skipping", "answering"])
          for (const width of [390, 1280]) {
            waits = state === "answering";
            const page = await open(engine, `/channel/${CONVERSATION}`, {
              width,
            });
            await type(page);
            await shoot(page, shots, `controls-${state}-${width}-${engine}`);
            await page.close();
          }
      },
      240_000,
    );
  }
});
