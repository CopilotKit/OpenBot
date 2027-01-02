import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { PICKER_MODE_STORAGE_KEY } from "@/lib/models/picker-mode";
import type { ModelCatalogue } from "@/lib/models/queries";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
import { approvalInboxResponse, SkipApprovalsServer } from "./approvals-api";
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
import {
  catalogueBody,
  catalogueView,
  modelChoiceConversation,
} from "./models-api";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

setDefaultTimeout(180_000);

/**
 * EVERY POPUP THE MESSAGE BOX OPENS STAYS INSIDE THE BOX AND THE WINDOW, IN A REAL BROWSER.
 *
 * The bug: on a laptop the model picker's popup, lined up with one end of its trigger, hung about
 * 100px past the box's right edge. The popups of the box (the model picker in each of its modes,
 * the approvals, the + menu, Home's Send to) are placed against the box itself, so each opens across
 * it and never past its sides or the window's.
 *
 * The new design's Home and a Bot's main chat, with two models on offer and a Bot that does its own
 * work (so the real picker is drawn), at a laptop's width and a phone's.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/composer-popups-inside-browser.test.tsx
 *
 * OPENBOT_APP_SHOTS=<dir> saves each open popup.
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
  avatarSeed: "general",
  finish: null,
  roleDescription: "Plans, drafts and looks things up",
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  pinned: false,
  packageBotId: BOT_ID as string | null,
  runsOnOpenBotModel: true,
  defaultModel: null,
  visibility: "private" as const,
};

/** Two models, so the picker offers a choice. */
const CATALOGUE: ModelCatalogue = {
  provider: "openai",
  source: "openai",
  exposure: "all",
  default: "gpt-6.1-terra",
  choosable: true,
  models: [
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
    {
      id: "gpt-6.1-mini",
      label: "GPT-6.1 Mini",
      vendor: "openai",
      efforts: ["low", "medium"],
      defaultEffort: "low",
    },
  ],
};
/** One model: the picker is Auto, held on (the report's own case). */
const ONE_MODEL: ModelCatalogue = {
  ...CATALOGUE,
  choosable: false,
  models: CATALOGUE.models.slice(0, 1),
};
/** The catalogue the server offers now. */
let offered = CATALOGUE;
const skip = new SkipApprovalsServer(() => BOT_ID);

const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });

const MAIN = {
  id: CONVERSATION,
  name: "Chat",
  botIds: [BOT_ID],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: null,
  main: true,
  originConversationId: null,
  work: [],
};
/**
 * A conversation of the person's own, not a Bot's main chat: theirs to rename, so its Bot can be
 * changed, and its box has the Bot picker beside the model, as the report's box had.
 */
const TALK = {
  ...MAIN,
  id: "trip-talk",
  name: "Lisbon trip",
  threadId: "thread-trip-talk",
  main: false,
  summary: "Plan the Lisbon trip",
  opening: null,
  lastMessage: null,
  lastMessageBotId: null,
  createdAt: "2026-12-31T16:00:00.000Z",
  pinned: false,
  pinRank: null,
  archivedAt: null,
  lastReadAt: null,
  canRename: true,
  task: false,
};

async function answer(request: Request): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (method === "GET" && catalogueView(url) === "offered")
    return json(catalogueBody(offered));
  // Nothing picked in the conversation yet: the picker follows the mode.
  if (method === "GET" && modelChoiceConversation(path) !== undefined)
    return json({ model: null, effort: null, connection: null, stopped: null });
  const approvals =
    skip.answer(method, request.url, null) ??
    (method === "GET"
      ? approvalInboxResponse(request.url, { team: skip.team() })
      : undefined);
  if (approvals) return approvals;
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
      // The conversation's Bot can be changed: the Bot picker is in its box, beside the model.
      conversationBotChange: true,
      mainConversations: true,
      attachmentsSentWithMessage: true,
    });
  if (path === `${ORGANIZATION}/bots`)
    return json({ bots: [LEAD], nextCursor: null });
  if (path === `${ORGANIZATION}/bots/${BOT_ID}`) return json({ bot: LEAD });
  // The Bot does its own work, so the person's pick is the one it runs on.
  if (path === `${ORGANIZATION}/bots/${BOT_ID}/delegation`)
    return json({
      botId: BOT_ID,
      mode: "self",
      model: null,
      effort: null,
      instructions: "",
      agents: [],
      canManage: true,
    });
  if (path.endsWith("/main-conversation") && method === "POST")
    return json({ conversation: MAIN, created: false });
  if (path === `${ORGANIZATION}/conversations` && method === "GET")
    return json({ conversations: [TALK], nextCursor: null });
  if (path === `${ORGANIZATION}/conversations/${CONVERSATION}`)
    return json({ conversation: { ...MAIN, members: [] } });
  if (path === `${ORGANIZATION}/conversations/${TALK.id}`)
    return json({ conversation: { ...TALK, members: [] } });
  if (path === `${ORGANIZATION}/people/me/requests`)
    return json({
      requests: [],
      counts: { open: 0, later: 0 },
      nextCursor: null,
    });
  return undefined;
}

/**
 * The pages: the app's frame with Home and the Bot's chats, and a conversation alone in the window
 * (the box wider than the frame's column leaves it), where the report's popup hung past the box.
 */
const FIXTURES = ["home-main-chat", "message-box-glass"] as const;
const servers = new Map<(typeof FIXTURES)[number], ConversationServer>();
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  for (const fixture of FIXTURES)
    servers.set(
      fixture,
      await startConversationServer({
        answer: "On it.",
        fixture: `${fixture}.fixture.tsx`,
        also: answer,
      }),
    );
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  for (const server of servers.values()) await server.stop();
}, BROWSER_TEARDOWN_MS);

const WINDOWS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];
const PLACES = [
  { name: "home", fixture: "home-main-chat", path: "/" },
  {
    name: "main-chat",
    fixture: "home-main-chat",
    path: `/channel/${CONVERSATION}`,
  },
  {
    name: "conversation",
    fixture: "home-main-chat",
    path: `/channel/${TALK.id}`,
  },
  {
    name: "conversation-alone",
    fixture: "message-box-glass",
    path: `/channel/${CONVERSATION}`,
  },
] as const;
/**
 * The picker's modes with two models on offer, in the order a person reaches them in one popup (Auto
 * on, then off, which is Simplified, then All models), and `held`: Auto with one model, a page of
 * its own because the server offers another catalogue.
 */
const SWITCHED = ["auto", "simplified", "all"] as const;
type Mode = (typeof SWITCHED)[number] | "held";

async function open(
  engine: string,
  size: { width: number; height: number },
  { fixture, path }: (typeof PLACES)[number],
  mode: "auto" | "held",
): Promise<Page> {
  const server = servers.get(fixture);
  if (!server) throw new Error(`no ${fixture}`);
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const phone = size.width < 600;
  const page = await browser.newPage({
    viewport: size,
    colorScheme: "light",
    reducedMotion: "reduce",
    ...(phone ? { hasTouch: true, isMobile: engine === "chromium" } : {}),
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  offered = mode === "held" ? ONE_MODEL : CATALOGUE;
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [PICKER_MODE_STORAGE_KEY, "auto"] as const,
  );
  await page.goto(`${server.origin}${path}?theme=light`);
  await box(page).waitFor({ timeout: 30_000 });
  await page
    .locator("[data-slot=composer] [data-slot=composer-model]")
    .waitFor({ state: "attached", timeout: 30_000 });
  await styleConversation(page);
  // Laid out for this width (a narrow box moves the model into +) and every read answered.
  await still(page);
  return page;
}

const OPENERS = "[data-slot=composer] [aria-haspopup]";

interface Opener {
  /** Where it is among the box's openers. */
  at: number;
  /** The name a person hears. */
  name: string;
  /** Whether it is the model picker's own button. */
  model: boolean;
  /** Whether it is drawn and pressable in the box. */
  shown: boolean;
}

/** The box's buttons that open a popup. */
function openers(page: Page): Promise<Opener[]> {
  return page.evaluate(
    (selector) =>
      [...document.querySelectorAll<HTMLElement>(selector)].map((one, at) => {
        const drawn = one.getBoundingClientRect();
        return {
          at,
          name: (
            one.getAttribute("aria-label") ??
            one.textContent ??
            ""
          ).trim(),
          model: one.getAttribute("data-slot") === "composer-model",
          shown:
            drawn.width > 0 &&
            drawn.height > 0 &&
            getComputedStyle(one).visibility === "visible" &&
            !one.closest("[inert]") &&
            !(one as HTMLButtonElement).disabled &&
            one.getAttribute("aria-disabled") !== "true",
        };
      }),
    OPENERS,
  );
}

/**
 * Where the popup the box's opener `at` opened is drawn past the box's sides or the window, in
 * words: nothing when it sits across the box, inside the window. Read once its own animations are
 * done.
 */
function outside(page: Page, at: number, label: string): Promise<string[]> {
  return page.evaluate(
    ([selector, index, label]) => {
      const trigger = document.querySelectorAll<HTMLElement>(selector)[index];
      if (!trigger) return [`no ${label}`];
      if (trigger.getAttribute("aria-expanded") !== "true")
        return [`${label} is not open`];
      const controls = trigger.getAttribute("aria-controls");
      const popup =
        (controls ? document.getElementById(controls) : null) ??
        [
          ...document.querySelectorAll<HTMLElement>(
            '[role="dialog"], [role="menu"], [role="listbox"]',
          ),
        ]
          .filter((one) => one.getClientRects().length > 0)
          .at(-1);
      if (!popup) return [`${label}'s popup isn't drawn`];
      if (
        popup
          .getAnimations({ subtree: true })
          .some((animation) => animation.playState === "running")
      )
        return [`${label}'s popup is still moving`];
      const frame = document
        .querySelector("[data-slot=composer]")
        ?.getBoundingClientRect();
      if (!frame) return ["no box"];
      const drawn = popup.getBoundingClientRect();
      // A phone's sheet from the foot of the window (the design's `#phoneSheet`) is not beside the box.
      if (drawn.width >= innerWidth - 1 && drawn.bottom >= innerHeight - 1)
        return ["sheet"];
      const said: string[] = [];
      const round = (n: number) => Math.round(n);
      if (drawn.left < frame.left - 0.5)
        said.push(
          `${label}: ${round(frame.left - drawn.left)}px past the box's left`,
        );
      if (drawn.right > frame.right + 0.5)
        said.push(
          `${label}: ${round(drawn.right - frame.right)}px past the box's right`,
        );
      if (drawn.left < -0.5 || drawn.right > innerWidth + 0.5)
        said.push(`${label}: past the window's side`);
      if (drawn.top < -0.5 || drawn.bottom > innerHeight + 0.5)
        said.push(`${label}: past the window's top or foot`);
      return said;
    },
    [OPENERS, at, label] as const,
  );
}

async function close(page: Page, at: number) {
  await page.keyboard.press("Escape");
  await expectSettled(() =>
    page.locator(OPENERS).nth(at).getAttribute("aria-expanded"),
  ).not.toBe("true");
}

/** Open the box's opener `at`: pressed in the bar, or the model from + where a narrow box keeps it. */
async function press(page: Page, { at, model, shown }: Opener) {
  if (shown) return page.locator(OPENERS).nth(at).click();
  if (!model) return;
  // A narrow box has the model in + (a phone's sheet): its Model row opens the picker.
  await page.getByRole("button", { name: "Message options" }).click();
  await page
    .getByRole("dialog", { name: "Message options" })
    .getByRole("button", { name: "Model", exact: true })
    .or(page.getByRole("menuitem", { name: "Model", exact: true }))
    .click();
}

/** The model picker's own button among the box's openers: there is one, in every mode. */
async function modelOpener(page: Page): Promise<Opener> {
  const models = (await openers(page)).filter(({ model }) => model);
  expect(models).toHaveLength(1);
  return models[0] as Opener;
}

/**
 * Turn the open picker to `mode` the way a person does, in its own popup: Auto's switch off for
 * Simplified, then the All models tab. The picker opens again in the new mode by itself.
 */
async function turnTo(page: Page, mode: "simplified" | "all") {
  if (mode === "simplified")
    await page.getByRole("switch", { name: "Auto", exact: true }).click();
  else await page.getByRole("tab", { name: "All models", exact: true }).click();
  // Opened again in the new mode: Simplified has the choice of way, All models its search too.
  await page
    .locator(
      mode === "all"
        ? '[aria-label="Search models"]'
        : '[aria-label="How to choose a model"]',
    )
    // The popup closing as the new one opens may still hold the old one's.
    .last()
    .waitFor({ timeout: 30_000 });
}

describe.skipIf(!asked)("the message box's popups", () => {
  for (const engine of engines)
    for (const window of WINDOWS)
      for (const place of PLACES)
        test(`stay inside the box and the window on ${place.name} at ${window.width}, in ${engine}`, async () => {
          const found: string[] = [];
          /** Where the popup the opener `at` opened settled, once open and done moving. */
          const measure = async (
            page: Page,
            mode: Mode,
            { at, name, model, shown }: Opener,
          ) => {
            // Wait through Home's focus handoff, then keep the measurement that settled.
            // A second read could catch another transition as the search gains focus.
            if (place.name === "home" && mode === "auto") await still(page);
            let where: string[] = [];
            await expectSettled(async () => {
              where = await outside(page, at, name);
              return where.filter((said) =>
                /^no |not open|isn't drawn|still moving/.test(said),
              );
            }).toEqual([]);
            // Closing Search Bots may finish after the next menu opens. Its return
            // focus must not take the keyboard out of that menu.
            if (place.name === "home" && mode === "auto" && model && shown) {
              expect(
                await box(page).evaluate(
                  (editor) => editor === document.activeElement,
                ),
              ).toBe(false);
              await expectSettled(() =>
                page.locator(OPENERS).nth(at).getAttribute("aria-expanded"),
              ).toBe("true");
            }
            if (!where.includes("sheet"))
              found.push(...where.map((said) => `${mode}: ${said}`));
            await shoot(
              page,
              shots,
              `popup-${place.name}-${window.width}-${mode}-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${engine}`,
            );
          };

          // One page with two models on offer: every opener once, then the picker in each mode.
          const page = await open(engine, window, place, "auto");
          await modelOpener(page);
          for (const opener of await openers(page)) {
            if (opener.model || !opener.shown) continue;
            await press(page, opener);
            await measure(page, "auto", opener);
            await close(page, opener.at);
          }
          await press(page, await modelOpener(page));
          await measure(page, "auto", await modelOpener(page));
          for (const mode of SWITCHED.slice(1) as ("simplified" | "all")[]) {
            await turnTo(page, mode);
            await measure(page, mode, await modelOpener(page));
          }
          await close(page, (await modelOpener(page)).at);
          await page.close();

          // Auto held on: one model, so the server's catalogue is another, on a page of its own.
          const held = await open(engine, window, place, "held");
          await press(held, await modelOpener(held));
          await measure(held, "held", await modelOpener(held));
          await held.close();

          expect(found).toEqual([]);
        });
});
