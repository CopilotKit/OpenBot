import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import {
  PICKER_MODE_STORAGE_KEY,
  type PickerMode,
} from "@/lib/models/picker-mode";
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
import { answerNewDesignReads } from "./new-design-api";
import { test } from "./renderer-crash";

/**
 * ON A PHONE, THE MESSAGE BOX'S PICKERS FIT THE BAR AS THE DESIGN DRAWS THEM (prototype 3940-3949,
 * 4000-4003): the app's own conversation, with the server offering the new design, in a real
 * browser.
 *
 * The bug: the Bot picker and the model picker shared the bar's end with the microphone and Send
 * and squeezed each other to a letter or two ("Tr…", "E…"). On a phone the design takes the Bot
 * picker out of the bar, draws Approvals as its 44px shield, and the model as a 44px pill of its
 * name (cut at 63px) and a 13px chevron; under 359px wide, a 44px circle of its name, cut at 38px.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/phone-composer-pickers-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With OPENBOT_APP_SHOTS=<dir>
 * the box is saved at 390 and 320 wide, light and dark.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const THREAD = "launch-thread";
const BOT = {
  ...getGetBotResponseMock().bot,
  id: "general-assistant",
  name: "Travel desk",
  avatarSeed: "travel-desk",
  finish: null,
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
const AT = "2026-12-08T18:00:00.000Z";
/** The conversation as the person's list holds it: theirs to rename, so its Bot can be changed. */
const LISTED = {
  id: CONVERSATION,
  name: BOT.name,
  botIds: [BOT.id],
  threadId: THREAD,
  active: true,
  lastMessageAt: AT,
  summary: "Plan the launch week",
  opening: null,
  lastMessage: "Here is the plan.",
  lastMessageBotId: BOT.id,
  createdAt: AT,
  pinned: false,
  lastReadAt: AT,
  canRename: true,
  task: false,
  work: [],
};

/** An iPhone upright, and the narrowest phone (under the design's 359px step). */
const PHONE = { width: 390, height: 844 };
const NARROW = { width: 320, height: 640 };
/** A laptop, for the one-model Auto state beside the phone's. */
const DESKTOP = { width: 1280, height: 800 };

let server: ConversationServer;
const browsers: [string, Browser][] = [];
let skip = new SkipApprovalsServer(() => BOT.id);
/**
 * Whether the one model is answered as the server answers it, with nothing to pick: the box then
 * says Auto. Off, it is listed as choosable, so the pill carries a model's name to measure.
 */
let oneModelAsServed = false;
/** Two models to choose from, as the server answers them (`choosable`). */
let severalModels = false;
/** How the Bot works: `orchestrate` hands the work out, as the General Assistant nobody set does. */
let botMode: "self" | "orchestrate" = "self";
/** Which conversation the one conversation is: a plain one, the Bot's main chat, or a subthread. */
let kind: "plain" | "main" | "subthread" = "plain";
const OPUS = { ...MODEL, id: "claude-opus-5-5", label: "Claude Opus 5.5" };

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
        default: MODEL.id,
        models: severalModels ? [MODEL, OPUS] : [MODEL],
        // As the server answers one model (`choosable` only with two or more), where a test asks.
        ...(oneModelAsServed && !severalModels ? { choosable: false } : {}),
      }),
    );
  const newDesign = answerNewDesignReads(url, false);
  if (newDesign) return newDesign;
  if (path === `${ORGANIZATION_PATH}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      firstRunInCreate: true,
      // A conversation's Bot can be changed: the Bot picker is drawn in the box.
      conversationBotChange: true,
      transcription: true,
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      redesign: true,
    });
  if (path === `${ORGANIZATION_PATH}/bots/${BOT.id}`)
    return Response.json({ bot: BOT });
  if (path === `${ORGANIZATION_PATH}/bots/${BOT.id}/delegation`)
    return Response.json({
      botId: BOT.id,
      mode: botMode,
      model: null,
      effort: null,
      instructions: "",
      agents: [],
      canManage: true,
    });
  if (path === CONVERSATIONS_PATH)
    return Response.json({ conversations: [LISTED], nextCursor: null });
  if (path === `${CONVERSATIONS_PATH}/${CONVERSATION}`)
    return Response.json({
      conversation: {
        id: CONVERSATION,
        name: BOT.name,
        botIds: [BOT.id],
        threadId: THREAD,
        active: true,
        lastMessageAt: AT,
        work: [],
        ...(kind === "main" ? { main: true } : {}),
        ...(kind === "subthread"
          ? { originConversationId: "main-chat", driver: "person" }
          : {}),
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
    answer: "Here is the plan.",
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

beforeEach(() => {
  server?.reset();
  skip = new SkipApprovalsServer(() => BOT.id);
  oneModelAsServed = false;
  severalModels = false;
  botMode = "self";
  kind = "plain";
});

type Theme = "light" | "dark";

/**
 * A page of the app at `size`. The person chose Simplified, so the pill carries a name to cut, unless
 * `chose` is null: nobody chose, and the new design starts on Auto (lib/models/picker-mode.ts).
 */
async function open(
  engine: string,
  size: { width: number; height: number },
  theme: Theme,
  path: string,
  chose: PickerMode | null,
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: "reduce",
    hasTouch: size.width < 768,
    isMobile: engine === "chromium" && size.width < 768,
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  if (chose)
    await page.addInitScript(
      ([key, mode]) => window.localStorage.setItem(key, mode),
      [PICKER_MODE_STORAGE_KEY, chose] as const,
    );
  await page.goto(`${server.origin}${path}?theme=${theme}`);
  return page;
}

async function conversation(
  engine: string,
  size: { width: number; height: number },
  theme: Theme = "light",
  chose: PickerMode | null = "simplified",
): Promise<Page> {
  const page = await open(
    engine,
    size,
    theme,
    `/channel/${CONVERSATION}`,
    chose,
  );
  await box(page).waitFor();
  await page.locator("[data-slot=composer][data-glass]").waitFor();
  await page.locator("[data-slot=composer-model]").waitFor();
  // The Bot picker is drawn (the conversation's Bot can be changed): the phone is what hides it.
  await page.locator("[data-slot=composer-bot]").waitFor({ state: "attached" });
  await styleConversation(page);
  return page;
}

/** The pickers as drawn: boxes, whether shown, the model's name and icons. */
function pickers(page: Page) {
  return page.evaluate(() => {
    const one = (slot: string) =>
      document.querySelector<HTMLElement>(
        `[data-slot=composer][data-glass] [data-slot=${slot}]`,
      );
    const rect = (el: Element | null) => {
      if (!el || el.getClientRects().length === 0) return null;
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    };
    const shownIcons = (el: Element | null) =>
      el
        ? [...el.querySelectorAll(":scope > svg")]
            .map((svg) => rect(svg))
            .filter((r) => r !== null)
        : [];
    const model = one("composer-model");
    const name =
      model?.querySelector(":scope > [data-slot=composer-model-name]") ?? null;
    // Everything drawn beside the name, whatever draws it: an icon, or a provider's logo image.
    const beside = (el: Element | null) =>
      el
        ? [
            ...el.querySelectorAll(
              ":scope > :not([data-slot=composer-model-name])",
            ),
          ]
            .map((part) => rect(part))
            .filter((r) => r !== null)
        : [];
    const approvals = one("composer-approvals");
    return {
      bot: rect(one("composer-bot")),
      model: rect(model),
      modelRadius: model ? getComputedStyle(model).borderRadius : null,
      modelSize: model ? getComputedStyle(model).fontSize : null,
      name: rect(name),
      nameCut: name ? name.scrollWidth > name.clientWidth : null,
      modelIcons: beside(model),
      approvals: rect(approvals),
      approvalsIcons: shownIcons(approvals),
      approvalsWords: approvals
        ? [...approvals.querySelectorAll(":scope > span")].some(
            (span) => span.getClientRects().length > 0,
          )
        : false,
    };
  });
}

/** Every control of the box past its edge or over its neighbour, in words: nothing when whole. */
function crowded(page: Page) {
  return page.evaluate(() => {
    const form = document.querySelector("[data-slot=composer][data-glass]");
    if (!form) return ["no box"];
    const edge = form.getBoundingClientRect();
    const drawn = [...form.querySelectorAll<HTMLElement>("button")]
      .filter((one) => one.getClientRects().length > 0)
      .map((one) => ({
        name: one.getAttribute("aria-label") ?? one.textContent ?? "a button",
        rect: one.getBoundingClientRect(),
      }));
    const said: string[] = [];
    for (const { name, rect } of drawn)
      if (rect.left < edge.left - 0.5 || rect.right > edge.right + 0.5)
        said.push(`${name} is past the box`);
    for (const [index, { name, rect }] of drawn.entries()) {
      const next = drawn[index + 1];
      if (
        next &&
        Math.abs(next.rect.top - rect.top) < 4 &&
        rect.right > next.rect.left + 0.5
      )
        said.push(`${name} lies over ${next.name}`);
    }
    return said;
  });
}

describe.skipIf(!asked)("the message box's pickers on a phone", () => {
  for (const engine of engines) {
    test(`at 390px the Bot picker leaves the bar and the model shows 63px of its name, in ${engine}`, async () => {
      const page = await conversation(engine, PHONE);
      await expectSettled(async () => (await pickers(page)).bot).toBeNull();
      const drawn = await pickers(page);
      expect(drawn.model?.height).toBe(44);
      expect(drawn.model?.width ?? 0).toBeLessThanOrEqual(95);
      expect(drawn.modelRadius).toBe("22px");
      expect(drawn.modelSize).toBe("14px");
      // The name, cut at 63px (a little less where the 95px pill holds it): never a letter or two.
      expect(drawn.name?.width ?? 0).toBeLessThanOrEqual(63);
      expect(drawn.name?.width ?? 0).toBeGreaterThanOrEqual(55);
      expect(drawn.nameCut).toBe(true);
      // The chevron alone, 13px: the model's mark is not in the design's pill.
      expect(drawn.modelIcons).toHaveLength(1);
      expect(drawn.modelIcons[0]?.width).toBe(13);
      if (drawn.approvals) {
        expect([drawn.approvals.width, drawn.approvals.height]).toEqual([
          44, 44,
        ]);
        expect(drawn.approvalsIcons).toHaveLength(1);
        expect(drawn.approvalsWords).toBe(false);
      }
      expect(await crowded(page)).toEqual([]);
    }, 60_000);

    test(`doubled text leaves a separate target for every chat control on a narrow phone in ${engine}`, async () => {
      const page = await conversation(engine, NARROW, "dark");
      await page.addStyleTag({ content: "html {font-size:200%;}" });
      await styleConversation(page);
      // The conversation opens at the end. Make sure the entire introduction is reachable.
      await page
        .locator("[data-scroll-root]")
        .evaluate((el) => (el.scrollTop = 0));
      await styleConversation(page);
      await shoot(page, shots, `chat-double-text-${engine}`);
      const intro = page.getByRole("heading", { name: BOT.name });
      expect(
        await intro.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            el.getBoundingClientRect().right <= innerWidth,
        ),
      ).toBe(true);
      expect(await crowded(page)).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(NARROW.width);
    }, 60_000);

    test(`under 359px the model is a 44px circle of its name, cut at 38px, in ${engine}`, async () => {
      const page = await conversation(engine, NARROW);
      await expectSettled(async () => (await pickers(page)).bot).toBeNull();
      const drawn = await pickers(page);
      expect(drawn.model?.height).toBe(44);
      expect(drawn.model?.width).toBe(44);
      expect(drawn.modelSize).toBe("12px");
      expect(drawn.name?.width).toBe(38);
      expect(drawn.modelIcons).toHaveLength(0);
      expect(await crowded(page)).toEqual([]);
    }, 60_000);
  }

  /*
   * NOBODY CHOSE, ONE MODEL, AS THE SERVER ANSWERS IT: the control says Auto, the design's `#models`
   * reading "Auto" (its `preferences()` opens on Auto), in a conversation and on Home, on a phone and
   * on a desktop.
   */
  for (const engine of engines)
    test(`with one model and nothing chosen, the control says Auto in a conversation and on Home, in ${engine}`, async () => {
      oneModelAsServed = true;
      for (const size of [PHONE, DESKTOP]) {
        const page = await conversation(engine, size, "light", null);
        const model = page.locator(
          "[data-slot=composer][data-glass] [data-slot=composer-model]",
        );
        await expectSettled(() => model.getAttribute("aria-label")).toBe(
          "Model: Auto",
        );
        expect(await crowded(page)).toEqual([]);
        if (shots && engine === "chromium")
          await shoot(page, shots, `auto-conversation-${size.width}-light`);
        await page.close();

        const home = await open(engine, size, "light", "/", null);
        const homeModel = home.locator(
          "[data-slot=composer][data-glass] [data-slot=composer-model]",
        );
        await homeModel.waitFor({ state: "attached" });
        await expectSettled(() => homeModel.getAttribute("aria-label")).toBe(
          "Model: Auto",
        );
        if (shots && engine === "chromium")
          await shoot(home, shots, `auto-home-${size.width}-light`);
        await home.close();
      }
    }, 120_000);

  /*
   * ONE RULE FOR EVERY BOX (lib/models/model-control.ts). Found in the end-to-end run: a Bot's main
   * chat and its subthreads had no model control while Home showed one. And the Auto switch held on
   * had no name a screen reader could read. Held on, it is a switch named for what it does, marked
   * unavailable but still reachable, and nothing turns it off; with a model to choose it is the picker.
   */
  const HELD = "Auto · OpenBot picks the model";

  /** The box's model control at `path`, opened: its Auto switch. */
  async function autoSwitch(page: Page) {
    const model = page.locator(
      "[data-slot=composer][data-glass] [data-slot=composer-model]",
    );
    await model.waitFor();
    await expectSettled(() => model.getAttribute("aria-label")).toBe(
      "Model: Auto",
    );
    await model.click();
    await page.getByRole("dialog").waitFor();
    return page.getByRole("dialog").getByRole("switch");
  }

  /** What the switch says to a screen reader, and whether it can take the focus. */
  function said(control: ReturnType<Page["getByRole"]>) {
    return control.evaluate((el) => {
      (el as HTMLElement).focus();
      return {
        name: el.getAttribute("aria-label"),
        checked: el.getAttribute("aria-checked"),
        unavailable: el.getAttribute("aria-disabled"),
        // Not natively disabled: it keeps its focus, so a screen reader reaches it.
        focusable:
          !el.hasAttribute("disabled") && document.activeElement === el,
      };
    });
  }
  const HELD_SAYS = {
    name: HELD,
    checked: "true",
    unavailable: "true",
    focusable: true,
  };

  for (const engine of engines)
    test(`the main chat, a subthread and Home each draw the model control, Auto held on and named with one model, in ${engine}`, async () => {
      oneModelAsServed = true;
      for (const [place, path] of [
        ["main", `/channel/${CONVERSATION}`],
        ["subthread", `/channel/${CONVERSATION}`],
        ["home", "/"],
      ] as const) {
        kind = place === "home" ? "plain" : place;
        const page = await open(engine, DESKTOP, "light", path, null);
        const held = await autoSwitch(page);
        await expectSettled(() => said(held)).toEqual(HELD_SAYS);
        // The role and name a screen reader finds it by.
        await expectSettled(() =>
          page.getByRole("switch", { name: HELD, exact: true }).count(),
        ).toBe(1);
        // Nothing turns it off: a press, or Space (a switch's key) with it focused.
        await held.dispatchEvent("click");
        await held.focus();
        await page.keyboard.press("Space");
        await expectSettled(() => said(held)).toEqual(HELD_SAYS);
        if (shots && engine === "chromium" && place !== "home")
          await shoot(page, shots, `auto-held-${place}-1280-light`);
        await page.close();
      }
    }, 120_000);

  /*
   * A BOT THAT HANDS WORK OUT TAKES THE PICK. Found in 1.5 (1 Jan 2027): the General Assistant nobody
   * set hands work out, and its main chat, subthreads and Home held Auto on with nothing to pick, as
   * the server dropped the pick on the orchestrator's own turn. The server now uses it (as Claude
   * Code's /model sets the main conversation's model), so with two models each box draws the picker:
   * Auto on, free to turn off for a model of the person's own, for a Bot that does the work itself and
   * for one that hands it out alike, on a phone and on a desktop.
   */
  for (const engine of engines)
    test(`with two models the main chat, a subthread and Home draw the picker, for a Bot that hands work out too, at 390 and 1280, in ${engine}`, async () => {
      severalModels = true;
      for (const mode of ["self", "orchestrate"] as const)
        for (const size of [PHONE, DESKTOP])
          for (const [place, path] of [
            ["main", `/channel/${CONVERSATION}`],
            ["subthread", `/channel/${CONVERSATION}`],
            ["home", "/"],
          ] as const) {
            botMode = mode;
            kind = place === "home" ? "plain" : place;
            const page = await open(engine, size, "light", path, null);
            const auto = await autoSwitch(page);
            await expectSettled(() => said(auto)).toEqual({
              name: null,
              checked: "true",
              unavailable: null,
              focusable: true,
            });
            await expectSettled(() =>
              page.getByRole("switch", { name: HELD, exact: true }).count(),
            ).toBe(0);
            if (shots && engine === "chromium" && mode === "orchestrate")
              await shoot(
                page,
                shots,
                `picker-handsout-${place}-${size.width}-light`,
              );
            await page.close();
          }
    }, 240_000);

  test.if(!!shots && engines.includes("chromium"))(
    "screenshots: the box at 390 and 320 wide, light and dark",
    async () => {
      for (const theme of ["light", "dark"] as const)
        for (const size of [PHONE, NARROW]) {
          const page = await conversation("chromium", size, theme);
          await expectSettled(async () => (await pickers(page)).bot).toBeNull();
          await shoot(page, shots, `composer-pickers-${size.width}-${theme}`);
          await page.close();
        }
    },
    120_000,
  );
});
