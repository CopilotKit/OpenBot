import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * Typing anywhere in an open conversation writes in its message box.
 *
 * Asked for in #openbot-dogfooding (Jordan, 2026-12-14): "If I've got a chat in focus, but not the
 * text input box, and start typing regular letters, it should just jump to the chat input and put my
 * letters there." ChatGPT's composer does. And Shift+N, which started a new conversation, is gone: it
 * is how a capital N is typed, and it took the first letter of "New York" from anybody who hadn't
 * clicked the box first.
 *
 * In a real browser, Chromium and WebKit (Safari's engine, and OpenBot Desktop's on a Mac), with the
 * real message box, the app-wide shortcuts and the command palette as `_authed` mounts them
 * (type-to-focus.fixture.tsx). The person clicks and types with the keyboard:
 *
 * - Clicked in the transcript, "Hello" lands in the box, its first letter included, and so does a
 *   capital; a draft in the box keeps its words, and the new ones go after them.
 * - Shift+N is a capital N in the box, not a new conversation.
 * - ⌘K or Ctrl+K still opens the palette, and what is typed then goes in its search.
 * - A dialog and a menu keep the keys typed in them, and keys that type nothing, or mean something
 *   else where they are pressed (Tab, Enter, Space, Escape, arrows, ⌘A, an input method's), stay put.
 * - A toast, which is over a corner of the page and not over what the person is doing, takes no keys:
 *   a confirmation, an error that stays until it is closed, and an urgent one.
 * - A popover keeps the keys while the keyboard is in it; a click back on the page closes it, and
 *   what is typed then lands in the box.
 * - Settings' list of shortcuts has no New conversation in a browser, where it has no keys now.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/type-to-focus.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves type-to-focus-<case>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "type-to-focus.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package for ${id}`);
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

/** A new window opening `path`, in a browser (not OpenBot Desktop). */
async function open(browser: Browser, path: string): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 1000, height: 700 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/shell.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (url.pathname.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/shell.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

/**
 * The conversation, open, with its message box drawn in the app's stylesheet: a dialog's backdrop
 * and its popup are stacked by it, so without it a click meant for the dialog lands on the backdrop.
 */
async function conversation(browser: Browser): Promise<Page> {
  const page = await open(browser, "/channel/c-1");
  await box(page).waitFor();
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  // Every class the dialog, the menu and the palette draw with too, which aren't on the page yet.
  const later =
    readFileSync(join(APP, "src", "components", "ui", "dialog.tsx"), "utf8")
      .concat(
        readFileSync(
          join(APP, "src", "components", "ui", "dropdown-menu.tsx"),
          "utf8",
        ),
        readFileSync(join(APP, "src", "components", "ui", "toast.tsx"), "utf8"),
      )
      .match(/[\w:/[\]().%-]+/g) ?? [];
  await page.addStyleTag({ content: await stylesheet([...classes, ...later]) });
  return page;
}

/**
 * The message box. Hidden from a screen reader while a dialog is open over the page, as a modal
 * dialog hides the rest, and still the box whose words are read.
 */
const box = (page: Page) =>
  page.getByRole("textbox", { name: "Message", includeHidden: true });
const inBox = (page: Page) =>
  box(page).evaluate((element) => (element as HTMLElement).innerText.trim());
const boxFocused = (page: Page) =>
  box(page).evaluate((element) => element.contains(document.activeElement));

/** A click on the answer's words in the transcript: the caret is in nothing. */
const clickTranscript = (page: Page) =>
  page.getByText("Shanghai to Los Angeles").click();

/** Long enough for a key the page acted on to have shown it. */
const settle = (page: Page) => page.waitForTimeout(150);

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
    path: join(shots, `type-to-focus-${name}-${engine}.png`),
  });
}

describe.skipIf(!asked)("typing anywhere in a conversation", () => {
  for (const name of selectedEngines(process.env.OPENBOT_APP_ENGINES)) {
    const browser = () => {
      const found = engines.find(([engine]) => engine === name)?.[1];
      if (!found) throw new Error(`no ${name}`);
      return found;
    };

    test(`clicked in the transcript, "Hello" lands in the message box, its first letter too, in ${name}`, async () => {
      const page = await conversation(browser());
      try {
        await clickTranscript(page);
        expect(await boxFocused(page)).toBe(false);
        await page.keyboard.type("Hello");
        await expectSettled(() => inBox(page)).toBe("Hello");
        expect(await boxFocused(page)).toBe(true);
        await page.keyboard.type(" there");
        await expectSettled(() => inBox(page)).toBe("Hello there");
        await shoot(page, "hello", name);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`a draft keeps its words, and what is typed elsewhere goes after them, in ${name}`, async () => {
      const page = await conversation(browser());
      try {
        await box(page).click();
        await page.keyboard.type("Which lane grew most");
        await clickTranscript(page);
        expect(await boxFocused(page)).toBe(false);
        await page.keyboard.type("?");
        await expectSettled(() => inBox(page)).toBe("Which lane grew most?");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`Shift+N is a capital N in the box, not a new conversation, in ${name}`, async () => {
      const page = await conversation(browser());
      try {
        await clickTranscript(page);
        await page.keyboard.press("Shift+KeyN");
        await settle(page);
        expect(new URL(page.url()).pathname).toBe("/channel/c-1");
        await expectSettled(() => inBox(page)).toBe("N");
        await page.keyboard.type("ew York");
        await expectSettled(() => inBox(page)).toBe("New York");
        expect(new URL(page.url()).pathname).toBe("/channel/c-1");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`⌘K or Ctrl+K still opens the command palette, and typing goes in its search, in ${name}`, async () => {
      const page = await conversation(browser());
      try {
        await clickTranscript(page);
        await page.keyboard.press("ControlOrMeta+KeyK");
        const palette = page.getByRole("dialog", { name: "Command palette" });
        await palette.waitFor();
        const search = palette.getByRole("combobox");
        await expectSettled(() =>
          search.evaluate((element) => element === document.activeElement),
        ).toBe(true);
        await page.keyboard.type("set");
        await expectSettled(() => search.inputValue()).toBe("set");
        await settle(page);
        expect(await inBox(page)).toBe("");
        await shoot(page, "palette", name);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`a dialog and a menu keep the keys typed in them, in ${name}`, async () => {
      const page = await conversation(browser());
      try {
        await page.getByRole("button", { name: "Rename" }).click();
        const dialog = page.getByRole("dialog", {
          name: "Rename conversation",
        });
        await dialog.waitFor();
        // Clicked on the dialog's words, not its field: the dialog still has the keys.
        await dialog.getByText("Leave it empty").click();
        await page.keyboard.type("x");
        await settle(page);
        expect(await inBox(page)).toBe("");
        const field = dialog.getByRole("textbox", { name: "Name" });
        await field.click();
        await page.keyboard.type("Lanes");
        await expectSettled(() => field.inputValue()).toBe("Lanes");
        expect(await inBox(page)).toBe("");
        await shoot(page, "dialog", name);
        await page.keyboard.press("Escape");
        await expectSettled(() => dialog.count()).toBe(0);

        await page.getByRole("button", { name: "More" }).click();
        const menu = page.getByRole("menu");
        await menu.waitFor();
        await page.keyboard.type("e");
        await settle(page);
        expect(await inBox(page)).toBe("");
        await expectSettled(() => menu.count()).toBe(1);
        await page.keyboard.press("Escape");
        await expectSettled(() => menu.count()).toBe(0);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`a toast takes no keys: what is typed still lands in the message box, in ${name}`, async () => {
      for (const [kind, role, raise] of [
        [
          "confirmation",
          "dialog",
          (page: Page) => page.getByRole("button", { name: "Save" }).click(),
        ],
        [
          "error",
          "dialog",
          // As OpenBot Desktop says a link didn't open. It stays until the person closes it.
          (page: Page) =>
            page.evaluate(() => {
              window.dispatchEvent(
                new CustomEvent("openbot:link-not-opened", {
                  cancelable: true,
                  detail: { url: "https://example.com/", said: "refused" },
                }),
              );
            }),
        ],
        [
          "urgent",
          "alertdialog",
          (page: Page) => page.getByRole("button", { name: "Renew" }).click(),
        ],
      ] as const) {
        const page = await conversation(browser());
        try {
          await raise(page);
          const shown = page.locator(`[data-slot="toast"][role="${role}"]`);
          await shown.waitFor();
          await clickTranscript(page);
          expect(await boxFocused(page)).toBe(false);
          await page.keyboard.type("Hello");
          await expectSettled(() => inBox(page)).toBe("Hello");
          expect(await boxFocused(page)).toBe(true);
          // It landed with the toast still there, not once it had gone.
          await expectSettled(() => shown.count()).toBe(1);
          await shoot(page, `toast-${kind}`, name);

          // A dialog opened with the toast still up keeps its own keys, as ever.
          await page.getByRole("button", { name: "Rename" }).click();
          const dialog = page.getByRole("dialog", {
            name: "Rename conversation",
          });
          await dialog.waitFor();
          await dialog.getByText("Leave it empty").click();
          await page.keyboard.type("x");
          await settle(page);
          expect(await inBox(page)).toBe("Hello");
        } finally {
          await page.context().close();
        }
      }
    }, 90_000);

    test(`a popover keeps the keys typed in it, and gives them back once left, in ${name}`, async () => {
      const page = await conversation(browser());
      try {
        await page.getByRole("button", { name: "Details" }).click();
        const popover = page.getByRole("dialog");
        await popover.waitFor();
        await popover.getByText("Compared with last week").click();
        await page.keyboard.type("x");
        await settle(page);
        expect(await inBox(page)).toBe("");
        await expectSettled(() => popover.count()).toBe(1);

        await clickTranscript(page);
        await expectSettled(() => popover.count()).toBe(0);
        await page.keyboard.type("Hello");
        await expectSettled(() => inBox(page)).toBe("Hello");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`keys that type nothing, or mean something else where they are pressed, stay there, in ${name}`, async () => {
      const page = await conversation(browser());
      try {
        await clickTranscript(page);
        for (const key of [
          "Enter",
          "Escape",
          "ArrowDown",
          "Space",
          "ControlOrMeta+KeyA",
          "ControlOrMeta+KeyC",
        ]) {
          await page.keyboard.press(key);
          await settle(page);
          expect([key, await boxFocused(page)]).toEqual([key, false]);
        }
        expect(await inBox(page)).toBe("");

        // A focused button: Space and Enter press it, as they always have.
        const copy = page.getByRole("button", { name: "Copy" });
        await copy.focus();
        await page.keyboard.press("Space");
        await page.keyboard.press("Enter");
        await settle(page);
        expect(await boxFocused(page)).toBe(false);

        // Tab moves the focus on, as it always has.
        await page.keyboard.press("Tab");
        await settle(page);
        expect(await inBox(page)).toBe("");

        // A key an input method is composing with, as Chromium and WebKit mark it.
        await clickTranscript(page);
        await page.evaluate(() => {
          for (const init of [
            { key: "a", isComposing: true },
            { key: "a", keyCode: 229 },
          ])
            document.body.dispatchEvent(
              new KeyboardEvent("keydown", {
                ...init,
                bubbles: true,
                cancelable: true,
              }),
            );
        });
        await settle(page);
        expect(await boxFocused(page)).toBe(false);
        expect(await inBox(page)).toBe("");
      } finally {
        await page.context().close();
      }
    }, 60_000);

    test(`in a browser, Settings lists no keys for New conversation, and still lists ⌘K, in ${name}`, async () => {
      const page = await open(browser(), "/settings");
      try {
        const palette = page.locator('[data-hotkey="command-menu"]');
        await palette.waitFor();
        await expectSettled(() =>
          page.locator('[data-hotkey="new-chat"]').count(),
        ).toBe(0);
        await palette.scrollIntoViewIfNeeded();
        await shoot(page, "shortcuts-browser", name);
      } finally {
        await page.context().close();
      }
    }, 60_000);
  }
});
