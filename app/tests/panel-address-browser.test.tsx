import { afterAll, beforeAll, describe, expect } from "bun:test";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { styler } from "./page-style";
import { test } from "./renderer-crash";

const style = styler({ settle: "still" });

/**
 * THE SIDE PANEL LIVES IN THE ADDRESS (lib/sidebar-layout/panel-address.ts), in a real Chromium with
 * the browser's own history: the new design's frame (bot-settings-panel.fixture.tsx, a browser-history
 * router) with Bot settings opened by a press. Each panel and page opened is in the address; a reload,
 * or the copied address opened afresh, shows the same panel on the same page; the browser's Back
 * closes it and Forward opens it again. The title it lands on takes focus for a screen reader, and
 * shows its focus mark only for the keyboard (lib/input-modality.ts).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/panel-address-browser.test.tsx
 */
const asked = ownBrowsersAsked();
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-settings-panel.fixture.tsx")],
    target: "browser",
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "no-marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

let script: string;
let browser: Promise<Browser> | undefined;
let webkit: Promise<Browser> | undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await (await browser)?.close();
  await (await webkit)?.close();
}, BROWSER_TEARDOWN_MS);

/**
 * The moment the page's clock is pinned to, in the page's UTC: midday, so every time the fixture
 * makes is today's.
 */
const MIDDAY = new Date("2026-12-16T12:00:00Z");

async function open(
  engine: "chromium" | "webkit" = "chromium",
  { phone = false } = {},
): Promise<Page> {
  const playwright = await import("playwright-core");
  if (engine === "chromium")
    browser ??= playwright.chromium.launch({ channel: "chromium" });
  else webkit ??= playwright.webkit.launch();
  const opened = engine === "chromium" ? browser : webkit;
  if (!opened) throw new Error(`no ${engine}`);
  const page = await (await opened).newPage({
    viewport: phone
      ? { width: 390, height: 844 }
      : { width: 1440, height: 900 },
    hasTouch: phone,
    reducedMotion: "reduce",
    timezoneId: "UTC",
  });
  page.on("pageerror", (error) => console.error(error));
  // The fixture makes its times off the page's clock (browser-clock-pinned.test.ts).
  await page.clock.setFixedTime(MIDDAY);
  // Every address that isn't a file is the app's page, as the real server answers a reload.
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  return page;
}

/** The panel's params in the page's address, as `name=value` pairs in order. */
async function panelParams(page: Page): Promise<string> {
  return page.evaluate(() =>
    [...new URLSearchParams(location.search)]
      .filter(([key]) => key.startsWith("panel"))
      .map(([key, value]) => `${key}=${value}`)
      .join("&"),
  );
}

const title = (page: Page) => page.locator("#side-panel-title");

/** The panel's title: what it says, whether it has focus, and whether its focus mark is drawn. */
async function titleState(page: Page) {
  return title(page).evaluate((element) => {
    const css = getComputedStyle(element);
    return {
      text: element.textContent?.trim() ?? "",
      focused: document.activeElement === element,
      marked:
        css.textDecorationLine.includes("underline") ||
        css.outlineStyle !== "none",
    };
  });
}

/** Reload, style, and wait for the panel titled `name`. */
async function reload(page: Page, name: string) {
  await page.reload({ waitUntil: "domcontentloaded" });
  await title(page).waitFor();
  await style(page);
  await expectSettled(async () => (await titleState(page)).text).toBe(name);
}

describe.skipIf(!asked)("The side panel in the address", () => {
  test("each panel and page opened is in the address, and a reload, Back and Forward keep to it, in chromium", async () => {
    const page = await open();
    try {
      await page.locator("#open-bot-settings").waitFor();
      await style(page);

      // Bot settings, opened by a press: in the address.
      await page.locator("#open-bot-settings").click();
      await page.getByRole("button", { name: /^Setup/ }).waitFor();
      await expectSettled(() => panelParams(page)).toBe(
        "panel=bot-settings&panelBot=growth",
      );
      const botTitle = (await titleState(page)).text;

      // Setup, a page of it: the address says which page, and a reload opens it there.
      await page.getByRole("button", { name: /^Setup/ }).click();
      await expectSettled(async () => (await titleState(page)).text).toBe(
        "Setup",
      );
      await expectSettled(() => panelParams(page)).toBe(
        "panel=bot-settings&panelBot=growth&panelView=setup",
      );
      await reload(page, "Setup");
      expect(await panelParams(page)).toBe(
        "panel=bot-settings&panelBot=growth&panelView=setup",
      );
      // Opened from its address, the title has the focus (for a screen reader) and no mark.
      await expectSettled(async () => (await titleState(page)).focused).toBe(
        true,
      );
      expect((await titleState(page)).marked).toBe(false);
      // Its parent is behind it, as if pressed there: the panel's Back goes to Bot settings.
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expectSettled(async () => (await titleState(page)).text).toBe(
        botTitle,
      );
      await expectSettled(() => panelParams(page)).toBe(
        "panel=bot-settings&panelBot=growth",
      );

      // Sharing, another page.
      await page.getByRole("button", { name: /^Sharing/ }).click();
      await expectSettled(() => panelParams(page)).toBe(
        "panel=bot-settings&panelBot=growth&panelView=sharing",
      );
      await reload(page, "Sharing");

      // The copied address, opened afresh in a new tab: the same page.
      const copied = page.url();
      const other = await open();
      try {
        await other.goto(copied, { waitUntil: "domcontentloaded" });
        await title(other).waitFor();
        await expectSettled(async () => (await titleState(other)).text).toBe(
          "Sharing",
        );
      } finally {
        await other.close();
      }

      // The browser's Back closes the panel: it was one step of history, the pages inside it none.
      await page.goBack({ waitUntil: "commit" });
      await expectSettled(() => title(page).count()).toBe(0);
      await expectSettled(() => panelParams(page)).toBe("");
      // Forward opens it again, from the address.
      await page.goForward({ waitUntil: "commit" });
      await expectSettled(async () => (await titleState(page)).text).toBe(
        "Sharing",
      );

      // Explore Bots, Bot settings' list of the person's Bots.
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByRole("button", { name: /^Explore Bots/ }).click();
      await expectSettled(() => panelParams(page)).toBe(
        "panel=bot-settings&panelBot=growth&panelView=bots",
      );
      await reload(page, (await titleState(page)).text);

      // Closing takes it off the address.
      await page
        .getByRole("button", { name: "Close panel", exact: true })
        .click();
      await expectSettled(() => title(page).count()).toBe(0);
      await expectSettled(() => panelParams(page)).toBe("");

      // Opened from the keyboard, the title it lands on shows its mark.
      await page.locator("#open-bot-settings").focus();
      await page.keyboard.press("Enter");
      await title(page).waitFor();
      await style(page);
      await expectSettled(async () => (await titleState(page)).focused).toBe(
        true,
      );
      await expectSettled(async () => (await titleState(page)).marked).toBe(
        true,
      );
    } finally {
      await page.close();
    }
  }, 120_000);

  /*
   * SEEN IN REAL USE: a canvas opened in one conversation went with the person to the Inbox and
   * into every other conversation (the whole screen, on a phone). A conversation's own panel stays
   * with it.
   */
  test("a conversation's canvas stays with its conversation: another page or conversation closes it, in chromium", async () => {
    const page = await open();
    const goTo = (to: string) =>
      page.evaluate(
        (path) =>
          (window as unknown as { __goTo: (to: string) => void }).__goTo(path),
        to,
      );
    try {
      await goTo("/channel/chat-a");
      await page.locator("#open-canvas").click();
      await page.locator("#canvas-of").waitFor();
      await expectSettled(() => panelParams(page)).toBe("panel=canvas");

      for (const [to, shown] of [
        ["/inbox", "the Inbox"],
        ["/channel/chat-b", "another conversation"],
        [
          "/channel/chat-a",
          "its conversation again, by an address with no panel",
        ],
      ] as const) {
        await goTo(to);
        await expectSettled(
          async () =>
            `${shown}: ${await title(page).count()} ${await panelParams(page)}`,
        ).toBe(`${shown}: 0 `);
      }
    } finally {
      await page.close();
    }
  }, 120_000);

  /*
   * SEEN ON STAGING: New Bot, opened from its address, drew the keyboard's ring round Back, the
   * control its dialog focuses; and on a WebKit phone "Subthreads" stayed over the heading after
   * Back, its tooltip opened by the focus put back on its toggle. Both were a script's focus the
   * engine took for the keyboard's. A script's focus draws the mark and opens a tooltip only once
   * the person is on the keyboard; focus still lands where it did (lib/input-modality.ts).
   */
  for (const [engine, phone] of [
    ["chromium", false],
    ["webkit", true],
  ] as const)
    test(`a script's focus draws the keyboard's mark and opens a tooltip only after a key, in ${engine}${phone ? " on a phone" : ""}`, async () => {
      const page = await open(engine, { phone });
      try {
        const button = page.locator("#open-bot-settings");
        await button.waitFor();
        await style(page);
        /** Focus `selector`'s first shown match by script, as a dialog or Back does, and read it. */
        const focusByScript = (selector: string) =>
          page.evaluate(async (wanted) => {
            const element = [
              ...document.querySelectorAll<HTMLElement>(wanted),
            ].find((found) => found.checkVisibility());
            if (!element) throw new Error(`nothing shown matches ${wanted}`);
            (document.activeElement as HTMLElement | null)?.blur();
            for (const tip of document.querySelectorAll(
              '[data-slot="tooltip-content"]',
            ))
              tip.remove();
            element.focus();
            for (let frame = 0; frame < 3; frame++)
              await new Promise(requestAnimationFrame);
            return {
              focused: document.activeElement === element,
              marked: element.matches(":focus-visible"),
              tooltip:
                document.querySelector('[data-slot="tooltip-content"]') !==
                null,
            };
          }, selector);
        const TIPPED = '[data-slot="tooltip-trigger"]';

        // Opened from its address, before any input: focus lands, with no mark and no tooltip.
        expect(await focusByScript("#open-bot-settings")).toEqual({
          focused: true,
          marked: false,
          tooltip: false,
        });
        expect(await focusByScript(TIPPED)).toEqual({
          focused: true,
          marked: false,
          tooltip: false,
        });

        // After a key: the keyboard's mark, and the tooltip a keyboard user reads.
        await page.keyboard.press("Escape");
        expect(await focusByScript("#open-bot-settings")).toEqual({
          focused: true,
          marked: true,
          tooltip: false,
        });
        await expectSettled(
          async () => (await focusByScript(TIPPED)).tooltip,
        ).toBe(true);

        // After a press or a tap: neither again, on the panel it opened.
        if (phone) await button.tap();
        else await button.click();
        await title(page).waitFor();
        expect(await focusByScript("#side-panel button")).toEqual({
          focused: true,
          marked: false,
          tooltip: false,
        });
      } finally {
        await page.close();
      }
    }, 120_000);
});
