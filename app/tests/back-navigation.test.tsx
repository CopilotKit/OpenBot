import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { personBody } from "./accounts-api";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Back goes back to where the person came from, the way a desktop app and a browser do.
 *
 * Reported from OpenBot Desktop (Jordan, #openbot-dogfooding, 2026-12-08): from a conversation to
 * Settings, then Settings' "Chats", landed on the list of conversations, not the conversation.
 * "Chats" was a link to Home. And no shortcut went back at all: ⌘[ and ⌘] did nothing in
 * OpenBot Desktop, where Claude's and ChatGPT's desktop apps, Slack and Safari go back and forward.
 *
 * In a real browser, Chromium and WebKit (the engine OpenBot Desktop's Mac window draws with), with
 * a browser-history router followed as the app's is, Settings' real frame and sidebar, `PageShell`'s
 * Back, and the app-wide shortcuts as `_authed` mounts them (back-navigation.fixture.tsx):
 *
 * - "Chats" goes back to the conversation Settings was opened from, past the Settings pages in
 *   between and across a reload; opened fresh from a link, it goes to Home.
 * - A Back that names its page goes back through the history when that page is the one before.
 * - In OpenBot Desktop, ⌘[ and ⌘] on a Mac, Alt+← and Alt+→ elsewhere, and a mouse's back and
 *   forward buttons, go back and forward, and Back never leaves the window's first page.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/back-navigation.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the pages it lands on as back-navigation-<case>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ORGANIZATION = "/api/v2/organizations/default";

/** What the server answers Settings' sidebar: an admin of a company's own OpenBot. */
function answer(path: string): unknown {
  switch (path) {
    case `${ORGANIZATION}/people/me`:
      return {
        person: personBody({
          id: "jordan",
          name: "Jordan Lee",
          email: "jordan@example.com",
          role: "admin",
        }),
        openbotVersion: "v1.2.14",
      };
    case `${ORGANIZATION}/deployment`:
      return {
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        authProviders: [],
        ssoConfigured: false,
        ssoRequired: false,
        hostedSignIn: false,
      };
    case "/api/v2/people/me/organizations":
      return {
        organizations: [
          {
            id: "default",
            slug: "default",
            name: "Acme Freight",
            role: "admin",
            personal: false,
            active: true,
          },
        ],
        canCreate: true,
        nextCursor: null,
      };
    default:
      return undefined;
  }
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "back-navigation.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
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
const engines: [string, Browser][] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    engines,
  );
}, 120_000);

afterAll(async () => {
  for (const [, browser] of engines) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Window = { desktop?: "MacIntel" | "Win32" };

/**
 * A new window, its own history and session storage, opening `path`. With `desktop`, the page is in
 * OpenBot Desktop's window on that platform: Tauri's bridge is there, as the shell injects it.
 */
async function open(
  browser: Browser,
  path: string,
  { desktop }: Window = {},
): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1000, height: 640 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  if (desktop)
    await context.addInitScript((platform) => {
      Object.defineProperty(navigator, "platform", {
        configurable: true,
        get: () => platform,
      });
      (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
        invoke: async () => null,
        transformCallback: () => 1,
      };
    }, desktop);
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.startsWith("/api/")) {
      const json = answer(url.pathname);
      return json === undefined
        ? route.fulfill({ status: 404, json: { detail: "Not found." } })
        : route.fulfill({ json });
    }
    // Every other address is the app's page, as the app's server answers a route it draws.
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/** Waits for the page that says `title`, and answers where the window is. */
async function on(page: Page, title: string): Promise<string> {
  await page.locator(`[data-page="${title}"]`).waitFor();
  return new URL(page.url()).pathname;
}

/** The page as the app draws it, saved when shots are asked for. */
async function shoot(page: Page, name: string, engine: string) {
  if (!shots) return;
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `back-navigation-${name}-${engine}.png`),
  });
}

const backToApp = (page: Page) =>
  page.getByRole("link", { name: "Chats" }).click();

/** A mouse's back (3) or forward (4) button, pressed and let go over the page. */
const mouseButton = (page: Page, button: 3 | 4) =>
  page.evaluate((pressed) => {
    for (const type of ["mousedown", "mouseup"])
      document.body.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          button: pressed,
        }),
      );
  }, button);

describe.skipIf(!asked)("Back goes back to where the person came from", () => {
  for (const name of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    const browser = () => {
      const found = engines.find(([engine]) => engine === name)?.[1];
      if (!found) throw new Error(`no ${name}`);
      return found;
    };

    test(`a conversation, Settings and two of its pages, then Chats: the conversation, in ${name}`, async () => {
      const page = await open(browser(), "/");
      try {
        await on(page, "Conversations");
        type WriteLogWindow = Window & { conversationWrites?: string[] };
        await page.evaluate(() => {
          const writes: string[] = [];
          (window as WriteLogWindow).conversationWrites = writes;
          const setItem = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key: string, value: string) {
            if (
              this === window.sessionStorage &&
              key.startsWith("openbot.last-conversation:")
            )
              writes.push(value);
            setItem.call(this, key, value);
          };
        });
        const writes = () =>
          page.evaluate(() => (window as WriteLogWindow).conversationWrites);
        await page.getByRole("link", { name: "Research", exact: true }).click();
        await on(page, "Research");
        await expectSettled(writes).toEqual(["/channel/c-1"]);
        await page.getByRole("link", { name: "Settings" }).click();
        await on(page, "General");
        await page.getByRole("link", { name: "Notifications" }).click();
        await on(page, "Notifications");
        await shoot(page, "settings", name);

        await backToApp(page);
        expect(await on(page, "Research")).toBe("/channel/c-1");
        await shoot(page, "back-to-the-conversation", name);

        // It went back, not on: the window's Forward is Settings again, and Back from here is Home.
        await page.goForward();
        expect(await on(page, "General")).toBe("/settings");
        await page.goBack();
        await on(page, "Research");
        await page.goBack();
        expect(await on(page, "Conversations")).toBe("/");

        // Going to Settings, Home or the same conversation leaves the saved path alone.
        expect(await writes()).toEqual(["/channel/c-1"]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`Settings reloaded still goes back to the conversation, in ${name}`, async () => {
      const page = await open(browser(), "/channel/c-1");
      try {
        await on(page, "Research");
        await page.getByRole("link", { name: "Settings" }).click();
        await on(page, "General");
        await page.reload();
        await on(page, "General");
        await backToApp(page);
        expect(await on(page, "Research")).toBe("/channel/c-1");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`Settings opened fresh from a link, then Chats: Home, in ${name}`, async () => {
      const page = await open(browser(), "/settings/notifications");
      try {
        await on(page, "Notifications");
        await backToApp(page);
        expect(await on(page, "Conversations")).toBe("/");
        await shoot(page, "back-to-home", name);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`a Back that names the page before goes back to it, and to it from a link, in ${name}`, async () => {
      const page = await open(browser(), "/bots/research");
      try {
        await on(page, "Research Bot");
        await page.getByRole("link", { name: "Setup" }).click();
        await on(page, "Setup");
        await page.getByRole("button", { name: "Research Bot" }).click();
        expect(await on(page, "Research Bot")).toBe("/bots/research");
        // Back through the history: Forward is Setup again.
        await page.goForward();
        await on(page, "Setup");
      } finally {
        await page.context().close();
      }

      const fresh = await open(browser(), "/bots/research/setup");
      try {
        await on(fresh, "Setup");
        await fresh.getByRole("button", { name: "Research Bot" }).click();
        expect(await on(fresh, "Research Bot")).toBe("/bots/research");
        // Opened there, so Back from the Bot is the Setup it came from.
        await fresh.goBack();
        await on(fresh, "Setup");
      } finally {
        await fresh.context().close();
      }
    }, 60_000);

    /*
     * FOUND ON A DOGFOOD OF 1.2.14 (Nathan, #openbot-dogfooding): a page opened from inside a
     * conversation had no way back to it. A Bot's page and Memory had no Back at all, and a page with
     * one (Setup, an app, a skill) went to its parent. Each assistant closes what it opened from a
     * chat back onto the chat; here each such page's Back names the conversation and goes back to it.
     */
    test(`a page opened from inside a conversation goes back to it, and one opened from the sidebar doesn't, in ${name}`, async () => {
      const page = await open(browser(), "/channel/c-1");
      try {
        await on(page, "Research");
        await page.getByRole("link", { name: "Open Research Bot" }).click();
        await on(page, "Research Bot");
        await shoot(page, "opened-from-conversation", name);
        await page
          .getByRole("button", { name: "Research", exact: true })
          .click();
        expect(await on(page, "Research")).toBe("/channel/c-1");
        // Back through the history: Forward is the Bot's page again.
        await page.goForward();
        await on(page, "Research Bot");
        await page.goBack();
        await on(page, "Research");

        // A page with a Back of its own (Setup's, to the Bot) goes back to the conversation instead.
        await page.getByRole("link", { name: "Add a key" }).click();
        await on(page, "Setup");
        await expectSettled(() =>
          page.getByRole("button", { name: "Research Bot" }).count(),
        ).toBe(0);
        await page
          .getByRole("button", { name: "Research", exact: true })
          .click();
        expect(await on(page, "Research")).toBe("/channel/c-1");

        // The sidebar is not the conversation: the Bot's page it opens has no Back to it.
        await page
          .getByRole("link", { name: "Research Bot in the sidebar" })
          .click();
        await on(page, "Research Bot");
        await still(page);
        await expectSettled(() =>
          page.getByRole("button", { name: "Research", exact: true }).count(),
        ).toBe(0);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`a whole page load from inside a conversation still goes back to it, in ${name}`, async () => {
      const page = await open(browser(), "/channel/c-1");
      try {
        await on(page, "Research");
        await page.getByRole("link", { name: "Open Memory" }).click();
        await on(page, "Memory");
        await page
          .getByRole("button", { name: "Research", exact: true })
          .click();
        expect(await on(page, "Research")).toBe("/channel/c-1");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    for (const [platform, back, forward] of [
      ["MacIntel", "Meta+BracketLeft", "Meta+BracketRight"],
      ["Win32", "Alt+ArrowLeft", "Alt+ArrowRight"],
    ] as const)
      test(`OpenBot Desktop on ${platform}: ${back} and ${forward} go back and forward, never out of OpenBot, in ${name}`, async () => {
        const page = await open(browser(), "/", { desktop: platform });
        try {
          await on(page, "Conversations");
          // The window's first page: there is nothing of OpenBot's before it.
          await page.keyboard.press(back);
          await page.waitForTimeout(150);
          expect(await on(page, "Conversations")).toBe("/");

          await page
            .getByRole("link", { name: "Research", exact: true })
            .click();
          await on(page, "Research");
          await page.getByRole("link", { name: "Settings" }).click();
          await on(page, "General");

          await page.keyboard.press(back);
          expect(await on(page, "Research")).toBe("/channel/c-1");
          await page.keyboard.press(back);
          expect(await on(page, "Conversations")).toBe("/");
          await page.keyboard.press(forward);
          expect(await on(page, "Research")).toBe("/channel/c-1");
          await page.keyboard.press(forward);
          expect(await on(page, "General")).toBe("/settings");

          // A mouse's back and forward buttons do the same.
          await mouseButton(page, 3);
          expect(await on(page, "Research")).toBe("/channel/c-1");
          await mouseButton(page, 4);
          expect(await on(page, "General")).toBe("/settings");
        } finally {
          await page.context().close();
        }
      }, 60_000);

    test(`OpenBot Desktop: ⌘/ opens the list of shortcuts and ⌘⇧O a new conversation, in ${name}`, async () => {
      const page = await open(browser(), "/", { desktop: "MacIntel" });
      try {
        await on(page, "Conversations");
        await page.keyboard.press("Meta+Slash");
        await on(page, "General");
        expect(new URL(page.url()).hash).toBe("#keyboard-shortcuts");
        await page.keyboard.press("Meta+Shift+KeyO");
        await page.waitForURL(`${ORIGIN}/channel/new`);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    /*
     * Jordan, #openbot-dogfooding, 2026-12-14: "Cmd-N doesn't work." In OpenBot Desktop ⌘N on a Mac
     * and Ctrl+N on Windows start a new conversation, as File → New Chat does in Claude's and
     * ChatGPT's desktop apps, while typing a message too, and Settings lists them first.
     */
    for (const [platform, mod, keys, aria] of [
      ["MacIntel", "Meta", ["⌘", "N", "⌘", "⇧", "O"], "Meta+N Meta+Shift+O"],
      [
        "Win32",
        "Control",
        ["Ctrl", "N", "Ctrl", "Shift", "O"],
        "Control+N Control+Shift+O",
      ],
    ] as const)
      test(`OpenBot Desktop on ${platform}: ${mod}+N starts a new conversation, and Settings lists it first, in ${name}`, async () => {
        const page = await open(browser(), "/channel/c-1", {
          desktop: platform,
        });
        try {
          await on(page, "Research");
          const message = page.getByRole("textbox", { name: "Message" });
          await message.fill("Half a thought");
          await message.focus();
          await page.keyboard.press(`${mod}+KeyN`);
          await page.waitForURL(`${ORIGIN}/channel/new`);

          await page.keyboard.press(`${mod}+Slash`);
          await on(page, "General");
          const newConversation = page.locator('[data-hotkey="new-chat"]');
          await newConversation.scrollIntoViewIfNeeded();
          await expectSettled(() =>
            newConversation.getAttribute("aria-keyshortcuts"),
          ).toBe(aria);
          await expectSettled(() =>
            newConversation.locator("kbd").allTextContents(),
          ).toEqual([...keys]);
          await shoot(page, `shortcuts-desktop-${platform}`, name);
        } finally {
          await page.context().close();
        }
      }, 60_000);

    /*
     * A browser keeps Cmd/Ctrl+N for itself, and Shift+N, which New conversation had there, is a
     * capital N: typing anywhere in a conversation writes in its box (type-to-focus.test.tsx).
     */
    test(`a browser keeps Cmd/Ctrl+N for itself: Settings lists no keys for a new conversation, in ${name}`, async () => {
      const page = await open(browser(), "/settings");
      try {
        await on(page, "General");
        await page.locator('[data-hotkey="command-menu"]').waitFor();
        await expectSettled(() =>
          page.locator('[data-hotkey="new-chat"]').count(),
        ).toBe(0);
        // Desktop-only shortcuts aren't listed where they do nothing.
        await expectSettled(() =>
          page.locator('[data-hotkey="settings"]').count(),
        ).toBe(0);
        await shoot(page, "shortcuts-browser", name);
      } finally {
        await page.context().close();
      }
    }, 60_000);
  }
});
