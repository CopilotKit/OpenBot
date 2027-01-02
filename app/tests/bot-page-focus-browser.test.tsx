import { afterAll, beforeAll, describe } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { waitUntil } from "../../tests/support/wait-until";
import { appPolicyMeta } from "./app-policy";
import { bundle } from "./artifacts-screens.harness";
import {
  PAGE_MARKUP,
  PAGE_SCRIPTS,
  pageScript,
} from "./bot-page-focus-browser.data";
import { launchBrowserEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { NOT_INSTALLED } from "./not-installed";
import { engines, style } from "./press-at-once.harness";
import { test } from "./renderer-crash";

/**
 * A press on the message box shows the cursor there and typing lands in it, whatever a page a Bot
 * wrote does with the focus (`lib/frame-focus.ts`).
 *
 * The person first works in the page: presses its field and types, which must go on working. Then
 * they press the message box. A page that calls `focus()` on a timer, or whenever its field loses the
 * focus, took the keyboard back: the box showed no cursor and the letters went to the page. Both kinds
 * of page are here: an interface drawn in the conversation, and a page artifact with the real page
 * runtime, framed as the viewer frames it.
 *
 * The cursor is looked for in what the browser draws: it blinks, so pictures of the box taken over a
 * second differ when there is one, and are all the same when there is none.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/bot-page-focus-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir>, each finished state is saved.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const browsers: [string, Browser][] = [];
let script = "";
let runtime = "";

const server = asked
  ? Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        const html = (body: string, headers = {}) =>
          new Response(`<!doctype html><html lang="en">${body}</html>`, {
            headers: { "content-type": "text/html; charset=utf-8", ...headers },
          });
        if (url.pathname === "/screens.js")
          return new Response(script, {
            headers: { "content-type": "text/javascript" },
          });
        if (url.pathname === "/content") {
          const pageCode = pageScript(url.searchParams.get("page"));
          // As the server writes a page: the runtime first, then the page, sandboxed by its policy too.
          return html(
            `<head><script>${runtime}</script></head><body>${PAGE_MARKUP}<script>${pageCode}</script></body>`,
            { "content-security-policy": "sandbox allow-scripts" },
          );
        }
        if (url.pathname === "/")
          return html(
            `<head><meta charset="utf-8">${appPolicyMeta()}</head><body><div id="root"></div><script type="module" src="/screens.js"></script></body>`,
          );
        return new Response(null, { status: 404 });
      },
    })
  : undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("bot-page-focus-browser.fixture.tsx");
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, "../src/lib/artifacts/bridge/page-runtime.ts"),
    ],
    target: "browser",
    external: NOT_INSTALLED,
    format: "iife",
    minify: true,
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  runtime = ((await built.outputs[0]?.text()) ?? "").replaceAll(
    "</script",
    "<\\/script",
  );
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

const box = (page: Page) => page.getByRole("textbox", { name: "Message" });

/** Whether a cursor blinks in the message box: pictures of it over more than one blink, compared. */
async function cursorDrawn(page: Page): Promise<boolean> {
  const seen = new Set<string>();
  for (let picture = 0; picture < 14; picture++) {
    // Playwright hides the cursor unless asked.
    const drawn = await box(page).screenshot({ caret: "initial" });
    seen.add(Bun.hash(drawn).toString());
    if (seen.size > 1) return true;
    // clock: spreads the pictures over more than one blink.
    await Bun.sleep(100);
  }
  return false;
}

/**
 * A press on `target`, in the page, until `field` there has the keyboard. Once more when it hasn't:
 * headless Chromium often hands the focus straight back to the window after a press in a frame in
 * another process, whatever the page does (as often without the focus rule as with it, and a second
 * press always held). A page that can never take the keyboard still fails.
 */
async function pressInto(target: Locator, field: Locator) {
  await waitUntil(
    async () => {
      await target.click();
      // clock: the focus crosses to the frame's process, and back when Chromium takes it back.
      await Bun.sleep(150);
      return field.evaluate(
        (element) => document.hasFocus() && document.activeElement === element,
      );
    },
    () => "a press in the page to give its field the keyboard",
  );
}

describe.skipIf(!asked)("a page a Bot wrote, with nobody in it", () => {
  for (const engine of engines)
    for (const kind of ["drawn", "artifact"] as const)
      test(`${engine}, ${kind}: its dialogs, popovers, clicks and selections still work, and the box keeps the keyboard`, async () => {
        const browser = browsers.find(([key]) => key === engine)?.[1];
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage();
        try {
          await page.goto(
            `http://127.0.0.1:${server?.port}/?kind=${kind}&page=works+alone`,
          );
          const did = page.frameLocator("iframe").first().locator("#did");
          await expectSettled(async () =>
            JSON.parse((await did.textContent()) ?? "null"),
          ).toEqual({
            selected: 4,
            clicked: true,
            checked: true,
            closed: true,
            popover: true,
            dialog: true,
            inert: 0,
          });
          await box(page).click();
          await page.keyboard.type("Book it");
          await expectSettled(
            async () => (await box(page).textContent()) ?? "",
          ).toEqual("Book it");
        } finally {
          await page.close();
        }
      }, 60_000);
});

describe.skipIf(!asked)("the message box beside a page a Bot wrote", () => {
  for (const engine of engines)
    for (const kind of ["drawn", "artifact"] as const)
      for (const name of Object.keys(PAGE_SCRIPTS))
        test(`${engine}, ${kind}, a page that ${name}: it takes typing while the person is in it, and the box does once they press the box`, async () => {
          const browser = browsers.find(([key]) => key === engine)?.[1];
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: { width: 760, height: 480 },
          });
          try {
            await page.goto(
              `http://127.0.0.1:${server?.port}/?kind=${kind}&page=${encodeURIComponent(name)}`,
            );
            await box(page).waitFor();
            await style(page);
            const frame = page.frameLocator("iframe").first();
            const field = frame.getByRole("textbox", { name: "Stop" });
            await field.waitFor();

            // In the page: a press on its field, or on the map that hands it to the field.
            await pressInto(
              name === "focuses on a press" ? frame.locator("#map") : field,
              field,
            );
            await page.keyboard.type("Rome");
            await waitUntil(
              async () => (await field.inputValue()) === "Rome",
              () => "the page's field to take what is typed in it",
            );

            await box(page).click();
            const cursor = await cursorDrawn(page);
            await page.keyboard.type("Book it");
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `bot-page-focus-${engine}-${kind}-${name.replaceAll(" ", "-")}.png`,
                ),
              });
            }
            await expectSettled(async () => ({
              cursor,
              box: (await box(page).textContent()) ?? "",
              page: await field.inputValue(),
            })).toEqual({ cursor: true, box: "Book it", page: "Rome" });

            // And back in the page, a press gives it the keyboard again.
            await pressInto(field, field);
            await page.keyboard.press("End");
            await page.keyboard.type("!");
            await waitUntil(
              async () => (await field.inputValue()) === "Rome!",
              () => "the page's field to take typing again",
            );
          } finally {
            await page.close();
          }
        }, 60_000);
});
