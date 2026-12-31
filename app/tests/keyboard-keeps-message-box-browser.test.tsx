import { afterAll, beforeAll, beforeEach, describe } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { atTestEnd } from "../../tests/support/wait-until";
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
import { test } from "./renderer-crash";

/**
 * WITH THE PHONE'S KEYBOARD UP, THE MESSAGE BOX AND SEND ARE WHOLE ABOVE IT, IN A REAL BROWSER.
 *
 * Reported dogfooding on OpenBot Cloud in the web app added to an iPhone's Home Screen, 25 Dec 2026
 * (Atai): back in OpenBot from another app, a tap on the message box raised the keyboard and typing
 * reached the box, but the page never moved, and the box stayed under the keyboard until the app was
 * quit. The app had left keeping the box in view to Safari's own pan of the page, which goes wrong
 * there; in the iOS 27.2 Simulator, even when the pan works, it drops the page 90px once something is
 * typed, and Send goes under the keyboard's bar. Now the frame is the visible part of the screen while
 * the keyboard is up (lib/visible-screen.ts).
 *
 * No browser here raises a phone's keyboard. What a keyboard does to a page is what Safari tells it: the
 * size of the page itself (the layout viewport), and in `window.visualViewport` the part of the screen
 * left visible, and where it is. So each case below replays what Safari said in the Simulator, in the
 * order it said it, with the visual viewport's own `resize` and `scroll` events:
 *
 * - iOS 27.2 and older leave the page its full height (402 by 812 in the web app on the Home Screen)
 *   and say only that 416px of it is visible: at the top (the page not panned, as in the report), 416px
 *   from 306px down (panned, then dropped as it is once typing starts), or from 396px down (panned to
 *   the field, measured again on 31 Dec 2026).
 * - iOS 27.3 acts on the page's `interactive-widget=resizes-content` (index.html): it makes the page
 *   itself 416px tall, says once that the visible part is 416px from 396px down, then 416px at the top.
 *   Nothing is left covered, and a detection that only compared the page with the visible part never
 *   knew the keyboard was up (measured 31 Dec 2026). In a Safari tab (a 714px page) it makes the page
 *   384px tall, then says 286px from 98px down.
 *
 * The page is made that size for real (`setViewportSize`), so the browser lays the app out in it as
 * Safari does. The rest is the app: the real conversation, the app's stylesheet, a real tap and real
 * typing. What it can't prove is Safari's own part: that it sends those numbers at all after an app
 * switch (if it says nothing, nothing in a page can know the keyboard is there).
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/keyboard-keeps-message-box-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the screen with the keyboard's part covered.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim());

type Seen = { top: number; height: number };

/**
 * One keyboard as Safari reported it in the iOS Simulator on an iPhone 17: the page's size at rest
 * (`page`) and with the keyboard up (`layout`), what the visual viewport said in turn (`reads`), and
 * the part of the screen the message box and Send must then be whole inside (`visible`).
 */
type Keyboard = {
  name: string;
  page: { width: number; height: number };
  layout: number;
  reads: Seen[];
  visible: Seen;
};

/** An iPhone 17's page in the web app on the Home Screen. */
const PHONE = { width: 402, height: 812 };
/** The same iPhone's page in a Safari tab, its toolbar shown. */
const TAB = { width: 402, height: 714 };

const KEYBOARD: Keyboard[] = [
  {
    name: "the page not panned, iOS 27.2",
    page: PHONE,
    layout: PHONE.height,
    reads: [{ top: 0, height: 416 }],
    visible: { top: 0, height: 416 },
  },
  {
    name: "the page panned and dropped, iOS 27.2",
    page: PHONE,
    layout: PHONE.height,
    reads: [{ top: 306, height: 416 }],
    visible: { top: 306, height: 416 },
  },
  {
    name: "the page panned to the field, iOS 27.2",
    page: PHONE,
    layout: PHONE.height,
    reads: [{ top: 396, height: 416 }],
    visible: { top: 396, height: 416 },
  },
  {
    name: "the page made shorter, iOS 27.3",
    page: PHONE,
    layout: 416,
    reads: [
      { top: 396, height: 416 },
      { top: 0, height: 416 },
    ],
    visible: { top: 0, height: 416 },
  },
  {
    name: "the page made shorter in a Safari tab, iOS 27.3",
    page: TAB,
    layout: 384,
    reads: [
      { top: 330, height: 384 },
      { top: 98, height: 286 },
    ],
    visible: { top: 98, height: 286 },
  },
];

let server: ConversationServer;
const browsers: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  server = await startConversationServer({ answer: "Booked." });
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

beforeEach(() => server?.reset());

/**
 * The visual viewport as Safari's: the page's own until the keyboard is up, then what Safari reported,
 * with the `resize` and `scroll` it sends. `window.keyboard(null)` puts the keyboard away.
 */
function safarisVisualViewport() {
  const real = window.visualViewport;
  if (!real) return;
  const view = new EventTarget();
  let up: { top: number; height: number } | null = null;
  const read = {
    width: () => real.width,
    height: () => up?.height ?? real.height,
    offsetLeft: () => 0,
    offsetTop: () => up?.top ?? real.offsetTop,
    pageLeft: () => window.scrollX,
    pageTop: () => (up ? window.scrollY + up.top : real.pageTop),
    scale: () => real.scale,
  };
  for (const [name, get] of Object.entries(read))
    Object.defineProperty(view, name, { get });
  Object.defineProperty(window, "visualViewport", { value: view });
  // Safari's window keeps its size with the keyboard up or down (`outerHeight` 874px on the iPhone
  // 17, measured): only the page in it is made shorter.
  const outer = window.outerHeight;
  Object.defineProperty(window, "outerHeight", { get: () => outer });
  Object.assign(window, {
    keyboard(next: { top: number; height: number } | null) {
      up = next;
      view.dispatchEvent(new Event("resize"));
      view.dispatchEvent(new Event("scroll"));
    },
  });
}

async function open(
  engine: string,
  viewport: { width: number; height: number } = PHONE,
  { safari = true }: { safari?: boolean } = {},
): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport,
    hasTouch: true,
    isMobile: engine === "chromium",
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  if (safari) await page.addInitScript(safarisVisualViewport);
  await page.goto(`${server.origin}/channel/${CONVERSATION}`);
  await box(page).waitFor();
  await styleConversation(page);
  return page;
}

/** Where the box and Send are drawn, top and bottom, in the page. */
async function drawn(page: Page) {
  const send = page.getByRole("button", { name: "Send message" });
  const [field, button] = await Promise.all([
    box(page).boundingBox(),
    send.boundingBox(),
  ]);
  if (!field || !button) return null;
  return {
    top: Math.min(field.y, button.y),
    bottom: Math.max(field.y + field.height, button.y + button.height),
  };
}

/** Whether the page is laid out for the keyboard. */
const keyboardOpen = (page: Page) =>
  page.evaluate(() =>
    document.documentElement.hasAttribute("data-keyboard-open"),
  );

/** Whether the box and Send lie whole inside the part of the screen the keyboard leaves. */
async function inside(page: Page, visible: { top: number; height: number }) {
  const where = await drawn(page);
  if (!where) return "not drawn";
  if (where.top < visible.top - 0.5)
    return `${visible.top - where.top}px above it`;
  const under = where.bottom - (visible.top + visible.height);
  return under > 0.5 ? `${under}px under the keyboard` : "inside";
}

describe.skipIf(!asked)("with the phone's keyboard up", () => {
  for (const engine of engines) {
    for (const keyboard of KEYBOARD) {
      test(`the message box and Send are above it, with ${keyboard.name}, in ${engine}`, async () => {
        const page = await open(engine, keyboard.page);
        await box(page).click();
        // The keyboard comes up: the page made shorter where Safari does that, then each read.
        if (keyboard.layout !== keyboard.page.height)
          await page.setViewportSize({
            width: keyboard.page.width,
            height: keyboard.layout,
          });
        for (const read of keyboard.reads)
          await page.evaluate(
            (next) =>
              (
                window as unknown as {
                  keyboard: (to: typeof next) => void;
                }
              ).keyboard(next),
            read,
          );
        await expectSettled(() => inside(page, keyboard.visible)).toBe(
          "inside",
        );
        // And the app knows the keyboard is up, whichever way Safari made room for it.
        await expectSettled(() => keyboardOpen(page)).toBe(true);

        // Typing keeps them there.
        await page.keyboard.insertText("Book the Lisbon trip");
        await expectSettled(() => inside(page, keyboard.visible)).toBe(
          "inside",
        );
        await expectSettled(() => keyboardOpen(page)).toBe(true);
        await shoot(
          page,
          shots,
          `keyboard-${keyboard.layout}-${keyboard.visible.top}-${engine}`,
        );

        // The keyboard goes down: the page is as it was, the box back at its foot.
        await page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          (window as unknown as { keyboard: (to: null) => void }).keyboard(
            null,
          );
        });
        await page.setViewportSize(keyboard.page);
        await expectSettled(
          async () => (await drawn(page))?.bottom,
        ).toBeGreaterThan(keyboard.page.height - 80);
        await expectSettled(() => keyboardOpen(page)).toBe(false);
        // Longer than a settled read's minute, so a box under the keyboard fails as just that.
      }, 90_000);
    }

    test(`nothing changes without a keyboard, in ${engine}`, async () => {
      // A computer's browser: the box takes the focus and the page stays as it is.
      const page = await open(engine);
      await box(page).click();
      await page.keyboard.insertText("Book the Lisbon trip");
      await expectSettled(
        async () => (await drawn(page))?.bottom,
      ).toBeGreaterThan(PHONE.height - 80);
      await expectSettled(() => keyboardOpen(page)).toBe(false);
    }, 60_000);

    test(`a computer's window made shorter while typing is no keyboard, in ${engine}`, async () => {
      // The page gets shorter here too, but with its window: the box keeps the focus and the page
      // is laid out as ever.
      const page = await open(engine, PHONE, { safari: false });
      await box(page).click();
      await page.keyboard.insertText("Book the Lisbon trip");
      await page.setViewportSize({ width: PHONE.width, height: 416 });
      await expectSettled(
        async () => (await drawn(page))?.bottom,
      ).toBeGreaterThan(416 - 80);
      await expectSettled(() => keyboardOpen(page)).toBe(false);
    }, 60_000);
  }
});
