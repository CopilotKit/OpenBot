import { afterAll, beforeAll, beforeEach, describe, expect } from "bun:test";
import { join } from "node:path";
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
import { pngPixels } from "./png-pixels";
import { test } from "./renderer-crash";

/**
 * THE NEW DESIGN'S MESSAGE BOX ON ITS GLASS, IN A REAL BROWSER: the app's own Home and conversation,
 * with the server offering the new design (`redesign`), in Chromium and WebKit.
 *
 * - It is drawn to the design's measures (the handoff's geometry of `#composer` and its bar), in
 *   light and dark, at a computer and on a phone, and its Send takes the Bot's finish.
 * - Nothing that wraps the glass makes it a backdrop root, at rest or while the conversation opens:
 *   an ancestor with opacity under 1, a filter, a backdrop filter, a mask, a clip path, a blend mode,
 *   or `will-change` of any of them, makes the blur sample nothing behind it (Filter Effects 2,
 *   "Backdrop Root": drafts.csswg.org/filter-effects-2/#BackdropRoot; isolation, z-index and
 *   transforms are not among them). Nor is there a second filter
 *   inside it, and the + menu opens outside it.
 * - Reduced transparency, increased contrast, forced colours and OpenBot Desktop's
 *   `data-reduce-transparency` each give the opaque box, with no transcript under it.
 * - WebKit, which can skip a backdrop filter, lowers the transcript under the glass so a skipped
 *   blur shows nothing through it; Chromium is untouched.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/message-box-glass-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir>: each place in light and dark, at a computer and on a phone.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

const THREAD = "launch-thread";
const QUESTION_ID = "q-kickoff";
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
/** A long answer, so the conversation scrolls on under the box. */
const ANSWER = Array.from(
  { length: 12 },
  (_, step) =>
    `Step ${step + 1}. Book the rooms near the venue, confirm the speakers, and send the agenda to everyone who said yes before Friday.`,
).join("\n\n");

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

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
      firstRunInCreate: true,
      conversationBotChange: true,
      transcription: true,
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      // The new design, offered to the person signed in.
      redesign: true,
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

beforeEach(() => {
  server?.reset();
  server?.firstRunInCreate(true);
  server?.holdsRuns(false);
  waits = false;
  skip = new SkipApprovalsServer(() => BOT.id);
});

type Theme = "light" | "dark";
type Size = { width: number; height: number };

async function newPage(
  engine: string,
  {
    theme = "light" as Theme,
    size = DESKTOP,
    motion = "reduce" as "reduce" | "no-preference",
  } = {},
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: size,
    colorScheme: theme,
    reducedMotion: motion,
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  return page;
}

/** The page at `path`, its box on the glass and styled as the app's build styles it. */
async function open(
  engine: string,
  path: string,
  options: {
    theme?: Theme;
    size?: Size;
    motion?: "reduce" | "no-preference";
  } = {},
): Promise<Page> {
  const page = await newPage(engine, options);
  await page.goto(`${server.origin}${path}?theme=${options.theme ?? "light"}`);
  await box(page).waitFor();
  await page.locator("[data-slot=composer][data-glass]").waitFor();
  await styleConversation(page);
  return page;
}

/** A conversation with a long answer in it, scrolled to its end, the transcript under the glass. */
async function conversation(
  engine: string,
  options: { theme?: Theme; size?: Size } = {},
): Promise<Page> {
  const page = await open(engine, `/channel/${CONVERSATION}`, options);
  await box(page).click();
  await page.keyboard.type("Plan the launch week.");
  await page.keyboard.press("Enter");
  await page.getByText("Step 12.").waitFor();
  // The notifications offer, drawn in the box after a first message: answered, so the box is measured alone.
  await page.getByRole("button", { name: "Dismiss notifications" }).click();
  await page.locator("[data-slot=conversation][data-underlap]").waitFor();
  await styleConversation(page);
  await still(page);
  return page;
}

/** What the page draws, measured: the box, its bar and controls, the glass and the Bot's colours. */
function measure(page: Page) {
  return page.evaluate(() => {
    const form = document.querySelector<HTMLElement>(
      "[data-slot=composer][data-glass]",
    );
    if (!form) throw new Error("no glass box");
    const stack = form.closest<HTMLElement>("[data-slot=message-box-stack]");
    const glass = stack?.querySelector<HTMLElement>(
      ":scope > [data-slot=message-box-glass]",
    );
    if (!stack || !glass) throw new Error("no stack");
    const at = (selector: string) => {
      const one = form.querySelector<HTMLElement>(selector);
      if (!one) throw new Error(`no ${selector}`);
      return one;
    };
    const rect = (one: Element) => {
      const { x, y, width, height } = one.getBoundingClientRect();
      return { x, y, width, height };
    };
    const style = getComputedStyle(form);
    // A colour as this page resolves it, in the Bot's finish.
    const resolve = (value: string, property = "background-color") => {
      const probe = document.createElement("div");
      probe.style.setProperty(property, value);
      form.append(probe);
      const resolved = getComputedStyle(probe).getPropertyValue(property);
      probe.remove();
      return resolved;
    };
    const send = at("[data-slot=composer-send]") as HTMLButtonElement;
    const sendStyle = getComputedStyle(send);
    const glassStyle = getComputedStyle(glass);
    const bar = at("[data-slot=composer-bar]");
    const editor = at("[data-slot=composer-input] [contenteditable]");
    const conversation = form.closest<HTMLElement>("[data-slot=conversation]");
    const transcript = conversation?.querySelector<HTMLElement>(
      ":scope > [data-slot=conversation-transcript]",
    );
    const viewport = conversation?.querySelector<HTMLElement>(
      "[data-slot=message-scroller-viewport]",
    );
    const content = viewport?.querySelector<HTMLElement>(
      "[data-slot=message-scroller-content]",
    );
    return {
      form: rect(form),
      stack: rect(stack),
      glass: rect(glass),
      glassShown: glassStyle.display !== "none",
      lens:
        glassStyle.getPropertyValue("backdrop-filter") ||
        glassStyle.getPropertyValue("-webkit-backdrop-filter"),
      radius: style.borderTopLeftRadius,
      padding: [
        style.paddingTop,
        style.paddingRight,
        style.paddingBottom,
        style.paddingLeft,
      ].join(" "),
      border: style.borderTopWidth,
      fill: style.backgroundColor,
      full: form.hasAttribute("data-full"),
      bar: rect(bar),
      barGap: `${getComputedStyle(bar).rowGap} ${getComputedStyle(bar).columnGap}`,
      input: rect(at("[data-slot=composer-input]")),
      editorType: `${getComputedStyle(editor).fontSize}/${getComputedStyle(editor).lineHeight}`,
      caret: getComputedStyle(editor).caretColor,
      wantCaret: resolve(
        "color-mix(in srgb, var(--bot) 63%, var(--foreground))",
        "color",
      ),
      attach: rect(at("[data-slot=composer-attach]")),
      attachName: at("[data-slot=composer-attach]").getAttribute("aria-label"),
      dictate: rect(at("[data-slot=composer-dictate]")),
      send: rect(send),
      sendOff: send.disabled,
      sendFill: sendStyle.backgroundColor,
      sendInk: sendStyle.color,
      sendOpacity: sendStyle.opacity,
      idle: [
        resolve("var(--bot-idle)"),
        resolve("var(--bot-idle-ink)", "color"),
      ],
      ready: [
        resolve("var(--bot-ready)"),
        resolve("var(--bot-ready-ink)", "color"),
      ],
      underlap: transcript ? getComputedStyle(transcript).marginBottom : null,
      // The room the transcript ends in: its content's end padding past its own 24px at either end.
      spacer: content
        ? (Number.parseFloat(getComputedStyle(content).paddingBottom) || 0) -
          (Number.parseFloat(getComputedStyle(content).paddingTop) || 0)
        : null,
      mask: viewport
        ? getComputedStyle(viewport).getPropertyValue("mask-image") ||
          getComputedStyle(viewport).getPropertyValue("-webkit-mask-image")
        : null,
    };
  });
}

/** The transcript `by` pixels back from its end, held there: the answer runs on under the box. */
async function scrollBack(page: Page, by: number) {
  const viewport = page.locator("[data-slot=message-scroller-viewport]");
  // By the wheel, as a person scrolls: the scroller keeps following the end through a script's scroll.
  const middle = await steadyBox(viewport);
  if (!middle) throw new Error("no transcript");
  await page.mouse.move(
    middle.x + middle.width / 2,
    middle.y + middle.height / 3,
  );
  await page.mouse.wheel(0, -by);
  // Playwright's mouse.wheel returns before scrolling finishes. Layout can stay still throughout
  // the gesture, as it did in Linux WebKit when still(page) returned after only 85 of 120 px.
  const back = () =>
    viewport.evaluate(
      (one) => one.scrollHeight - one.clientHeight - one.scrollTop,
    );
  await expectSettled(back).toBeGreaterThanOrEqual(by - 1);
  await still(page);
  // The scroller must also hold the reader there instead of following the end again.
  expect(await back()).toBeGreaterThanOrEqual(by - 1);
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

/** The alpha of a computed colour, `rgba(…)` or `color(srgb … / a)`. */
function alpha(color: string): number {
  const slash = color.match(/\/\s*([\d.]+)\s*\)/);
  if (slash) return Number(slash[1]);
  const rgba = color.match(/rgba\([^)]*,\s*([\d.]+)\s*\)/);
  return rgba ? Number(rgba[1]) : 1;
}

/** Every reason an element would make the glass inside it a backdrop root, in words. */
const BACKDROP_ROOT_WALK = () => {
  const glass = document.querySelector("[data-slot=message-box-glass]");
  if (!glass) return ["no glass"];
  const said: string[] = [];
  const name = (one: Element) =>
    `${one.tagName.toLowerCase()}${one.getAttribute("data-slot") ? `[${one.getAttribute("data-slot")}]` : ""}`;
  for (let one = glass.parentElement; one; one = one.parentElement) {
    const style = getComputedStyle(one);
    const read = (property: string) => style.getPropertyValue(property);
    if (Number(read("opacity")) < 1)
      said.push(`${name(one)} opacity ${read("opacity")}`);
    if (read("filter") && read("filter") !== "none")
      said.push(`${name(one)} filter`);
    for (const property of ["backdrop-filter", "-webkit-backdrop-filter"])
      if (read(property) && read(property) !== "none")
        said.push(`${name(one)} ${property}`);
    for (const property of [
      "mask-image",
      "-webkit-mask-image",
      "mask-border-source",
      "-webkit-mask-box-image-source",
    ])
      if (read(property) && read(property) !== "none")
        said.push(`${name(one)} ${property}`);
    if (read("clip-path") && read("clip-path") !== "none")
      said.push(`${name(one)} clip-path`);
    if (read("mix-blend-mode") && read("mix-blend-mode") !== "normal")
      said.push(`${name(one)} mix-blend-mode`);
    if (
      /opacity|filter|mask|clip-path|mix-blend-mode/.test(read("will-change"))
    )
      said.push(`${name(one)} will-change ${read("will-change")}`);
  }
  // A second filter inside the stack samples nothing.
  const stack = glass.closest("[data-slot=message-box-stack]");
  for (const one of stack?.querySelectorAll("*") ?? []) {
    if (one === glass) continue;
    const style = getComputedStyle(one);
    for (const property of ["backdrop-filter", "-webkit-backdrop-filter"]) {
      const value = style.getPropertyValue(property);
      if (value && value !== "none")
        said.push(`a second filter on ${name(one)}`);
    }
  }
  return said;
};

describe.skipIf(!asked)("the new design's message box", () => {
  for (const engine of engines) {
    const webkit = engine === "webkit";

    for (const theme of ["light", "dark"] as const) {
      test(`is drawn to the design's measures in a conversation at a computer, ${theme}, in ${engine}`, async () => {
        const page = await conversation(engine, { theme, size: DESKTOP });
        const drawn = await measure(page);
        expect(drawn.glassShown).toBe(true);
        expect(drawn.glass).toEqual(drawn.stack);
        expect(drawn.lens).toBe(
          webkit
            ? theme === "light"
              ? "invert(1) brightness(11) invert(1) blur(16px) saturate(1.5)"
              : "brightness(3.85) contrast(2.66) blur(16px) saturate(1.44)"
            : "blur(16px) saturate(1.44)",
        );
        expect(alpha(drawn.fill)).toBeCloseTo(
          theme === "light" ? 0.46 : 0.5,
          2,
        );
        expect(drawn.radius).toBe("28px");
        expect(drawn.padding).toBe("9px 10px 9px 11px");
        expect(drawn.border).toBe("1px");
        expect(drawn.full).toBe(false);
        expect(drawn.form.height).toBe(54);
        expect(drawn.bar.height).toBe(34);
        expect(drawn.barGap).toBe("9px 9px");
        expect(drawn.attach.x - drawn.form.x).toBe(12);
        for (const control of [drawn.attach, drawn.dictate, drawn.send])
          expect([control.width, control.height]).toEqual([34, 34]);
        expect(drawn.input.height).toBe(24);
        expect(drawn.editorType).toBe("16px/24px");
        expect(drawn.send.x - (drawn.dictate.x + drawn.dictate.width)).toBe(9);
        expect(
          drawn.form.x + drawn.form.width - (drawn.send.x + drawn.send.width),
        ).toBe(11);
        // Empty: the Bot's idle fill, natively disabled, at full strength.
        expect(drawn.sendOff).toBe(true);
        expect(drawn.sendOpacity).toBe("1");
        expect([drawn.sendFill, drawn.sendInk]).toEqual(drawn.idle);
        expect(drawn.caret).toBe(drawn.wantCaret);
        // The transcript runs on under the box by its height and 8px, and ends in a spacer as tall.
        const overlap = drawn.stack.height + 8;
        expect(drawn.underlap).toBe(`${-overlap}px`);
        expect(drawn.spacer).toBe(overlap);
        // Something to send: the Bot's ready fill.
        await box(page).click();
        await page.keyboard.type("And the dinner.");
        const ready = await measure(page);
        expect(ready.sendOff).toBe(false);
        // Once its colour has moved to the ready fill.
        await expectSettled(async () => {
          const now = await measure(page);
          return [now.sendFill, now.sendInk];
        }).toEqual(ready.ready);
      }, 60_000);

      test(`is drawn to the design's measures in a conversation on a phone, ${theme}, in ${engine}`, async () => {
        const page = await conversation(engine, { theme, size: PHONE });
        const drawn = await measure(page);
        expect(drawn.radius).toBe("26px");
        expect(drawn.padding).toBe("6px 6px 6px 6px");
        expect(drawn.full).toBe(true);
        expect(drawn.form.height).toBe(103);
        // The Bot and model pickers give way on a phone: every control whole and inside the box.
        expect(await crowded(page)).toEqual([]);
        expect(drawn.bar.height).toBe(89);
        expect(drawn.barGap).toBe("5px 2px");
        expect(drawn.input.height).toBe(36);
        expect(drawn.input.x - drawn.bar.x).toBe(13);
        expect(drawn.attach.x - drawn.form.x).toBe(7);
        for (const control of [drawn.attach, drawn.dictate, drawn.send])
          expect([control.width, control.height]).toEqual([44, 44]);
        expect(
          drawn.form.x + drawn.form.width - (drawn.send.x + drawn.send.width),
        ).toBe(7);
      }, 60_000);

      test(`is drawn to the design's measures at Home, ${theme}, in ${engine}`, async () => {
        for (const size of [DESKTOP, PHONE]) {
          const page = await open(engine, "/", { theme, size });
          const drawn = await measure(page);
          const phone = size === PHONE;
          expect(drawn.radius).toBe(phone ? "24px" : "25px");
          expect(drawn.padding).toBe(
            phone ? "6px 6px 6px 6px" : "10px 10px 10px 10px",
          );
          expect(drawn.full).toBe(true);
          expect(drawn.barGap).toBe(phone ? "10px 0px" : "18px 6px");
          expect(drawn.lens).toBe(
            theme === "light"
              ? "blur(13px) saturate(1.5)"
              : "blur(13px) grayscale(1)",
          );
          expect(alpha(drawn.fill)).toBeCloseTo(
            theme === "light" ? 0.34 : 0.44,
            2,
          );
          // Home's transcript is somewhere else: nothing runs under this box.
          expect(drawn.underlap).toBeNull();
          expect(await crowded(page)).toEqual([]);
          await page.close();
        }
      }, 60_000);
    }

    test(`draws a question on the same glass as the box, in ${engine}`, async () => {
      waits = true;
      const page = await open(engine, `/channel/${CONVERSATION}`);
      await page
        .locator("[data-slot=message-box-stack][data-question]")
        .waitFor();
      await styleConversation(page);
      const drawn = await measure(page);
      const question = await page
        .locator("[data-slot=message-box-question]")
        .evaluate((one) => one.getBoundingClientRect().toJSON());
      expect(drawn.glass).toEqual(drawn.stack);
      expect(question.y).toBeGreaterThanOrEqual(drawn.glass.y);
      expect(drawn.form.y + drawn.form.height).toBe(
        drawn.glass.y + drawn.glass.height,
      );
      expect(alpha(drawn.fill)).toBeCloseTo(0.18, 2);
      // A computer's one row, whatever the question: the box is the design's 54px.
      expect(drawn.form.height).toBe(54);
    }, 60_000);

    test(`is never inside a backdrop root, at rest or while the conversation opens, in ${engine}`, async () => {
      const page = await newPage(engine, { motion: "no-preference" });
      // Every frame from the moment the glass is drawn, for a second and a half of opening.
      await page.addInitScript(BACKDROP_ROOT_WALK_INIT);
      await page.goto(`${server.origin}/channel/${CONVERSATION}?theme=light`);
      await page.locator("[data-slot=composer][data-glass]").waitFor();
      await styleConversation(page);
      await page.waitForFunction(
        () => (window as { glassWalk?: { done: boolean } }).glassWalk?.done,
      );
      const walked = await page.evaluate(
        () =>
          (
            window as unknown as {
              glassWalk: { frames: number; said: string[] };
            }
          ).glassWalk,
      );
      expect(walked.frames).toBeGreaterThan(10);
      expect(walked.said).toEqual([]);
      expect(await page.evaluate(BACKDROP_ROOT_WALK)).toEqual([]);
      // The + menu opens outside the glass.
      await page.goto(`${server.origin}/plus?theme=light`);
      await page.getByRole("button", { name: "Message options" }).click();
      const menu = page.getByRole("menu");
      await menu.waitFor();
      expect(
        await menu.evaluate(
          (one) => one.closest("[data-slot=message-box-stack]") === null,
        ),
      ).toBe(true);
      expect(await page.evaluate(BACKDROP_ROOT_WALK)).toEqual([]);
    }, 60_000);

    test(`+ is Message options with rows behind it, and Attach a file without, in ${engine}`, async () => {
      const page = await newPage(engine);
      await page.goto(`${server.origin}/plus?theme=light`);
      await page.getByRole("button", { name: "Message options" }).click();
      await page.getByRole("menu").waitFor();
      const items = page.getByRole("menuitem");
      await expectSettled(() => items.allInnerTexts()).toEqual([
        "Attach a file",
        "Hand back to Travel desk",
      ]);
      await page
        .getByRole("menuitem", { name: "Hand back to Travel desk" })
        .click();
      expect(
        await page.evaluate(() => document.documentElement.dataset.chose),
      ).toBe("hand-back");
      // The visible + is the one accessible button. Keep the underlying native chooser
      // out of the tab order and accessibility tree, and prove the button still opens it.
      for (const path of ["/", `/channel/${CONVERSATION}`]) {
        const box = await open(engine, path);
        expect((await measure(box)).attachName).toBe("Attach a file");
        const [chooser] = await Promise.all([
          box.waitForEvent("filechooser"),
          box.getByRole("button", { name: "Attach a file" }).click(),
        ]);
        expect(chooser.isMultiple()).toBe(true);
        await expectSettled(() => chooser.element().isVisible()).toBe(false);
        await chooser.setFiles([]);
      }
    }, 60_000);

    /*
     * The opaque box where glass isn't welcome. Safari has no `prefers-reduced-transparency`
     * (caniuse.com/mdn-css_at-rules_media_prefers-reduced-transparency; WebKit bug 175497), so in
     * WebKit the Mac's own setting arrives as OpenBot Desktop's attribute; Chromium is told both ways.
     */
    const FALLBACKS: {
      name: string;
      only?: string;
      set: (page: Page) => Promise<void>;
    }[] = [
      {
        name: "reduced transparency",
        only: "chromium",
        set: async (page) => {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Emulation.setEmulatedMedia", {
            features: [
              { name: "prefers-reduced-transparency", value: "reduce" },
            ],
          });
          expect(
            await page.evaluate(
              () =>
                matchMedia("(prefers-reduced-transparency: reduce)").matches,
            ),
          ).toBe(true);
        },
      },
      {
        name: "increased contrast",
        set: async (page) => {
          await page.emulateMedia({ contrast: "more" });
          expect(
            await page.evaluate(
              () => matchMedia("(prefers-contrast: more)").matches,
            ),
          ).toBe(true);
        },
      },
      {
        name: "forced colours",
        set: async (page) => {
          await page.emulateMedia({ forcedColors: "active" });
          expect(
            await page.evaluate(
              () => matchMedia("(forced-colors: active)").matches,
            ),
          ).toBe(true);
        },
      },
      {
        name: "OpenBot Desktop's reduce transparency",
        set: async (page) => {
          await page.evaluate(() => {
            document.documentElement.dataset.reduceTransparency = "";
          });
        },
      },
    ];
    for (const fallback of FALLBACKS) {
      test.skipIf(fallback.only !== undefined && fallback.only !== engine)(
        `is opaque with nothing under it under ${fallback.name}, in ${engine}`,
        async () => {
          const page = await conversation(engine);
          await fallback.set(page);
          await still(page);
          const drawn = await measure(page);
          expect(drawn.glassShown).toBe(false);
          expect(alpha(drawn.fill)).toBe(1);
          expect(drawn.underlap).toBe("0px");
          expect(drawn.spacer).toBe(0);
          if (fallback.name === "forced colours")
            expect(
              await page
                .locator("[data-glass] [data-slot=composer-send]")
                .evaluate((one) => getComputedStyle(one).outlineStyle),
            ).toBe("solid");
        },
        60_000,
      );
    }

    test(`guards a dropped blur in WebKit only, in ${engine}`, async () => {
      const page = await conversation(engine);
      expect(
        await page.evaluate(() =>
          CSS.supports("-webkit-backdrop-filter", "blur(1px)"),
        ),
      ).toBe(webkit);
      // Under the glass the transcript is 6% in WebKit (#0001), 93% elsewhere (#000e).
      const { mask } = await measure(page);
      expect(mask).toContain(webkit ? "0.067" : "0.933");
      /*
       * The blur skipped, as WebKit can skip it: the words under the box all but vanish there. The
       * same page in Chromium, where nothing needs the guard, shows them, which is what proves the
       * strip below has words under it.
       */
      await scrollBack(page, 120);
      await page.addStyleTag({
        content:
          "[data-slot=message-box-glass]{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}",
      });
      await still(page);
      const form = await steadyBox(
        page.locator("[data-slot=composer][data-glass]"),
      );
      if (!form) throw new Error("no box");
      /*
       * The empty middle of the box, between its placeholder and its pickers: found where the page
       * draws them, so the strip holds neither, whatever the placeholder says (it is named for the Bot).
       */
      const gap = await page
        .locator("[data-slot=composer][data-glass]")
        .evaluate((one) => {
          const words = one.querySelector(
            '[data-slot="composer-input"] .prompt-area-editor ~ div[aria-hidden="true"]',
          );
          if (!words) return null;
          const range = document.createRange();
          range.selectNodeContents(words);
          const end = Math.max(
            ...[...range.getClientRects()].map((line) => line.right),
          );
          const next = [...one.querySelectorAll("button")]
            .map((button) => button.getBoundingClientRect())
            .filter((rect) => rect.width > 0 && rect.left > end)
            .map((rect) => rect.left);
          return { from: end + 8, to: Math.min(...next) - 8 };
        });
      if (!gap) throw new Error("no placeholder");
      expect(gap.to - gap.from).toBeGreaterThan(60);
      const clip = {
        x: gap.from,
        y: form.y + 3,
        width: gap.to - gap.from,
        height: form.height - 6,
      };
      const strip = pngPixels(await page.screenshot({ clip }));
      const lightness: number[] = [];
      for (let y = 0; y < strip.height; y++)
        for (let x = 0; x < strip.width; x++)
          lightness.push(strip.lightness(x, y));
      const spread = Math.max(...lightness) - Math.min(...lightness);
      if (webkit) expect(spread).toBeLessThan(12);
      else expect(spread).toBeGreaterThan(30);
    }, 60_000);

    test.skipIf(!shots)(
      `screenshots, in ${engine}`,
      async () => {
        for (const theme of ["light", "dark"] as const)
          for (const [size, sized] of [
            ["desktop", DESKTOP],
            ["phone", PHONE],
          ] as const) {
            const chat = await conversation(engine, { theme, size: sized });
            // A little way back, so the answer runs on under the glass.
            await scrollBack(chat, 60);
            await chat.screenshot({
              path: join(
                shots ?? "",
                `glass-conversation-${size}-${theme}-${engine}.png`,
              ),
            });
            await chat.close();
            waits = true;
            const asking = await open(engine, `/channel/${CONVERSATION}`, {
              theme,
              size: sized,
            });
            await asking
              .locator("[data-slot=message-box-stack][data-question]")
              .waitFor();
            await shoot(
              asking,
              shots,
              `glass-question-${size}-${theme}-${engine}`,
            );
            await asking.close();
            waits = false;
            const home = await open(engine, "/", { theme, size: sized });
            await shoot(home, shots, `glass-home-${size}-${theme}-${engine}`);
            await home.close();
          }
      },
      300_000,
    );
  }
});

/** `BACKDROP_ROOT_WALK` on every frame once the glass is drawn, as an init script: see the test. */
const BACKDROP_ROOT_WALK_INIT = `(() => {
  const walk = ${BACKDROP_ROOT_WALK.toString()};
  const state = { frames: 0, said: [], done: false, started: 0 };
  window.glassWalk = state;
  const tick = (now) => {
    if (document.querySelector("[data-slot=message-box-glass]")) {
      if (!state.started) state.started = now;
      state.frames += 1;
      for (const one of walk()) if (!state.said.includes(one)) state.said.push(one);
      if (now - state.started > 1500) { state.done = true; return; }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;
