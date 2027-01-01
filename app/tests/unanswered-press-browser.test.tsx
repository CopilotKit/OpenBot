import { afterAll, beforeAll, describe, expect } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { bundle } from "./artifacts-screens.harness";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { engines, style } from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * A press on the message box that doesn't put the cursor in it leaves one line for the
 * troubleshooting logs, in fixed words (`composer/unanswered-press.ts`). A press that works leaves
 * none.
 *
 * Real presses on the real box. OpenBot Desktop stands in as Tauri injects it: `invoke(command,
 * args)`, which refuses a command it doesn't have, as an installed app does.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/unanswered-press-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const browsers: [string, Browser][] = [];
let script = "";

const server = asked
  ? Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname === "/screens.js")
          return new Response(script, {
            headers: { "content-type": "text/javascript" },
          });
        if (pathname === "/")
          return new Response(
            '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>',
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        return new Response(null, { status: 404 });
      },
    })
  : undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("unanswered-press-browser.fixture.tsx");
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

type Handed = { kind: string; message: string };
type TestWindow = {
  handed: Handed[];
  keptProblems: () => Handed[];
};

const box = (page: Page) => page.getByRole("textbox", { name: "Message" });

/** The page errors written (not its requests, which nothing answers here): what it handed OpenBot Desktop, and what it kept for its own file. */
const written = (page: Page) =>
  page.evaluate(() => {
    const { handed, keptProblems } = window as unknown as TestWindow;
    const words = (all: Handed[]) =>
      all
        .filter(({ kind }) => kind !== "request")
        .map(({ kind, message }) => `${kind}: ${message}`);
    return { desktop: words(handed), page: words(keptProblems()) };
  });

/** A press in the middle of the box, whatever lies there. */
async function pressBox(page: Page) {
  const place = await steadyBox(box(page));
  if (!place) throw new Error("no message box");
  await page.mouse.click(place.x + place.width / 2, place.y + place.height / 2);
}

/** Long enough for a press to have been looked at. */
// clock: the box is looked at half a second after the press, and nothing on the page says when.
const looked = () => Bun.sleep(900);

async function withBox(
  engine: string,
  run: (page: Page) => Promise<void>,
): Promise<void> {
  const browser = browsers.find(([key]) => key === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({ viewport: { width: 760, height: 480 } });
  try {
    await page.addInitScript(() => {
      const handed: unknown[] = [];
      Object.assign(window, {
        handed,
        __TAURI_INTERNALS__: {
          transformCallback: () => 0,
          invoke: async (command: string, args?: { problem?: unknown }) => {
            if (command !== "plugin:openbot-desktop|record_problem")
              throw `Command ${command} not found`;
            handed.push(args?.problem);
            return null;
          },
        },
      });
    });
    await page.goto(`http://127.0.0.1:${server?.port}/`);
    await box(page).waitFor();
    await style(page);
    // Words the line must never carry.
    await box(page).click();
    await page.keyboard.type("my private words");
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await run(page);
  } finally {
    await page.close();
  }
}

/** Ways a box takes no press, and the words each is written in. */
const DEAD: Record<string, { make: () => void; says: string }> = {
  "something invisible lies over it": {
    make: () => {
      const over = document.createElement("div");
      over.style.cssText = "position:fixed;inset:0;z-index:9999";
      document.body.append(over);
    },
    says: "Focus: nothing. Something over the box: yes. Box: enabled.",
  },
  "it was left inert": {
    make: () => {
      document
        .querySelector('[data-slot="composer"]')
        ?.setAttribute("inert", "");
    },
    says: "Focus: nothing. Something over the box: no. Box: inert.",
  },
  "a page in a frame takes the focus back": {
    make: () => {
      const frame = document.createElement("iframe");
      // Out of the flow, so the box stays where it can be pressed.
      frame.style.cssText = "position:fixed;top:0;left:0";
      document.body.prepend(frame);
      document
        .querySelector('[role="textbox"]')
        ?.addEventListener("focus", () => setTimeout(() => frame.focus()));
    },
    says: "Focus: page frame. Something over the box: no. Box: enabled.",
  },
  "a dialog takes the focus back": {
    make: () => {
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.tabIndex = -1;
      document.body.prepend(dialog);
      document
        .querySelector('[role="textbox"]')
        ?.addEventListener("focus", () => setTimeout(() => dialog.focus()));
    },
    says: "Focus: dialog. Something over the box: no. Box: enabled.",
  },
};

describe.skipIf(!asked)("a press on the message box", () => {
  for (const engine of engines) {
    for (const [why, { make, says }] of Object.entries(DEAD))
      test(`${engine}: leaves one line when ${why}, and no second one inside the minute`, async () => {
        await withBox(engine, async (page) => {
          const line = `page-error: A press on the message box didn't put the cursor in it. ${says}`;
          await page.evaluate(make);
          // Where a page's own errors are reported to its server (lib/error-reporting.tsx).
          const reported: string[] = [];
          page.on("request", (request) => {
            if (request.url().includes("app-errors"))
              reported.push(request.url());
          });
          await pressBox(page);
          await expectSettled(() => written(page)).toEqual({
            desktop: [line],
            page: [line],
          });
          await pressBox(page);
          await looked();
          // at once: the second press has been looked at, and wrote nothing.
          expect(await written(page)).toEqual({
            desktop: [line],
            page: [line],
          });
          expect(reported).toEqual([]);
        });
      }, 60_000);

    test(`${engine}: leaves none when it works, when it is somewhere else on the page, or when it closes what was open`, async () => {
      await withBox(engine, async (page) => {
        await pressBox(page);
        await looked();
        await page.keyboard.type("!");
        await expectSettled(
          async () => (await box(page).textContent())?.includes("!") ?? false,
        ).toBe(true);
        await page.mouse.click(20, 20);
        await looked();
        await page.evaluate(() => {
          const backdrop = document.createElement("div");
          backdrop.style.cssText = "position:fixed;inset:0;z-index:9999";
          backdrop.addEventListener("click", () => backdrop.remove());
          document.body.append(backdrop);
        });
        await pressBox(page);
        await looked();
        // at once: every press has been looked at.
        expect(await written(page)).toEqual({ desktop: [], page: [] });
      });
    }, 60_000);
  }
});
