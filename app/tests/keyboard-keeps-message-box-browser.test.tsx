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
 * No browser here raises a phone's keyboard. What a keyboard does to a page is what Safari tells it, in
 * `window.visualViewport`: the part of the screen left visible, and where it is. So the visual
 * viewport says exactly what Safari's said in the Simulator on a 402 by 812 page: 416px left visible,
 * at the top (the page not panned, as in the report), and 416px from 306px down (panned, then dropped
 * as it is once typing starts), with the visual viewport's own `resize` and `scroll` events, as Safari
 * sends them. The rest is the app: the real conversation, the app's stylesheet, a real tap and real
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

/** An iPhone 17's page in the web app on the Home Screen, as the Simulator measured it. */
const PHONE = { width: 402, height: 812 };
/** What Safari left visible with the keyboard and its bar up, measured in the same Simulator. */
const KEYBOARD = [
  { name: "the page not panned", top: 0, height: 416 },
  { name: "the page panned and dropped", top: 306, height: 416 },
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
  Object.assign(window, {
    keyboard(next: { top: number; height: number } | null) {
      up = next;
      view.dispatchEvent(new Event("resize"));
      view.dispatchEvent(new Event("scroll"));
    },
  });
}

async function open(engine: string): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: PHONE,
    hasTouch: true,
    isMobile: engine === "chromium",
    reducedMotion: "reduce",
  });
  atTestEnd(() => page.close());
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript(safarisVisualViewport);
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
    for (const visible of KEYBOARD) {
      test(`the message box and Send are above it, with ${visible.name}, in ${engine}`, async () => {
        const page = await open(engine);
        await box(page).click();
        await page.evaluate(
          (next) =>
            (
              window as unknown as {
                keyboard: (to: typeof next) => void;
              }
            ).keyboard(next),
          { top: visible.top, height: visible.height },
        );
        await expectSettled(() => inside(page, visible)).toBe("inside");

        // Typing keeps them there.
        await page.keyboard.insertText("Book the Lisbon trip");
        await expectSettled(() => inside(page, visible)).toBe("inside");
        await shoot(page, shots, `keyboard-${visible.top}-${engine}`);

        // The keyboard goes down: the page is as it was, the box back at its foot.
        await page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          (window as unknown as { keyboard: (to: null) => void }).keyboard(
            null,
          );
        });
        await expectSettled(
          async () => (await drawn(page))?.bottom,
        ).toBeGreaterThan(PHONE.height - 80);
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
  }
});
