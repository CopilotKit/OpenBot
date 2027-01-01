import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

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

const APP = join(import.meta.dir, "..");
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

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

let script: string;
let browser: Promise<Browser> | undefined;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
});

afterAll(async () => {
  await (await browser)?.close();
}, BROWSER_TEARDOWN_MS);

/** Style the page for every class it has drawn so far. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

/**
 * The moment the page's clock is pinned to, in the page's UTC: midday, so every time the fixture
 * makes is today's.
 */
const MIDDAY = new Date("2026-12-16T12:00:00Z");

async function open(): Promise<Page> {
  const playwright = await import("playwright-core");
  browser ??= playwright.chromium.launch({ channel: "chromium" });
  const page = await (await browser).newPage({
    viewport: { width: 1440, height: 900 },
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
   * STAGING, BUILD 282: a canvas opened in one conversation went with the person to the Inbox and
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
});
