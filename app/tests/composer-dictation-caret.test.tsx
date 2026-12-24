import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * FOUND BY DAVID (2026-12-04). Dictated words arrived in the box, but the caret stayed at the start of
 * the line, so he could not carry on typing or press Enter on what he had said. Claude Code's
 * dictation puts the words at the caret and leaves the caret at the end of them
 * (code.claude.com/docs/en/voice-dictation), and so do Gemini's and the system's: the caret now ends
 * after the last dictated word, in the box, with the box focused. A caret the person put in the middle
 * of a draft before dictating is where the words go, and the caret ends after them there.
 *
 * Why it happened: prompt-area redraws the box whenever its value is set from outside, and puts the
 * caret back at the offset it had before the redraw. Live dictation focused an empty box (offset 0)
 * and then wrote its words around it, so every redraw put the caret back at 0. A recording focused
 * the box once it was back, and focusing an editable element with no selection in it puts the caret
 * at its start.
 *
 * Rendered in a real browser, Chromium and WebKit, because the caret is the browser's selection, and
 * jsdom-like DOMs keep no real one. The composer is the real component, bundled from the fixture beside
 * this file. Live dictation runs on Chrome's Web Speech API replayed from a recorded run, and on the
 * Desktop window's recognizer faked by its channel contract, in both engines. A recording runs
 * Chromium's own MediaRecorder on a fake microphone with the transcription answered here; not in
 * WebKit, whose headless page stops answering once it captures audio (see
 * composer-send-while-dictating.test.tsx).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/composer-dictation-caret.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each finished state is saved as
 * dictation-caret-<engine>-<light|dark>-<case>.png, with the caret showing.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
/** OPENBOT_APP_THEME=dark draws the pictures dark. */
const theme = process.env.OPENBOT_APP_THEME === "dark" ? "dark" : "light";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
/** localhost, so the page is a secure context and may ask for the microphone. */
const ORIGIN = "http://localhost:4792";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const TRANSCRIPT = "book a table for two tonight";
/** What the replayed Chrome run hears. */
const WEB_HEARD = "I am opening the expenses page";

type Engine = "chromium" | "webkit";
type Source = "web" | "desktop" | "recording";

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "composer-dictation-caret.fixture.tsx"),
    ],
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

let script = "";
const browsers = new Map<string, Browser>();

async function browserFor(name: Engine): Promise<Browser> {
  let browser = browsers.get(name);
  if (!browser) {
    const playwright = await import("playwright-core");
    browser =
      name === "chromium"
        ? // The CI job installs full Chromium without the headless shell.
          await playwright.chromium.launch({
            channel: "chromium",
            args: [
              "--use-fake-ui-for-media-stream",
              "--use-fake-device-for-media-stream",
              "--autoplay-policy=no-user-gesture-required",
            ],
          })
        : await playwright.webkit.launch();
    browsers.set(name, browser);
  }
  return browser;
}

beforeAll(async () => {
  if (asked) script = await bundle();
}, 120_000);

afterAll(async () => {
  await Promise.all([...browsers.values()].map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

/** Every class the page uses now, so the stylesheet covers what has just shown. */
async function style(page: Page) {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
}

/** On a Mac, Chromium's fake capture device still waits on the system's permission: see the fixture. */
const toneMicrophone = process.platform === "darwin";

async function shot(page: Page, engine: Engine, name: string) {
  if (!shots) return;
  await style(page);
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `dictation-caret-${engine}-${theme}-${name}.png`),
    // The caret is what this picture is of: Playwright hides it unless asked.
    caret: "initial",
  });
}

async function open(
  engine: Engine,
  source: Source,
  options: {
    draft?: string;
    layout?: "compact" | "default";
    locked?: boolean;
  } = {},
) {
  const browser = await browserFor(engine);
  const context = await browser.newContext({
    viewport: { width: 760, height: 360 },
    userAgent: MAC,
    ...(source === "recording" ? { permissions: ["microphone"] } : {}),
  });
  // Closed in a hook, not a `finally`: a wait that never ends never reaches a `finally`.
  atTestEnd(() => context.close());
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/composer.js"></script></body></html>',
      });
    if (path === "/composer.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (path === "/api/v2/organizations/org-1/transcriptions")
      return route.fulfill({ json: { text: TRANSCRIPT } });
    return route.fulfill({ status: 404 });
  });
  const query = new URLSearchParams({ source });
  if (options.draft) query.set("draft", options.draft);
  if (options.layout === "default") query.set("layout", "default");
  if (options.locked) query.set("locked", "1");
  if (theme === "dark") query.set("theme", "dark");
  if (source === "recording" && toneMicrophone) query.set("microphone", "tone");
  await page.goto(`${ORIGIN}/?${query}`);
  await page.getByRole("button", { name: "Dictate a message" }).waitFor();
  await style(page);
  return { page, box: page.getByRole("textbox", { name: "Message" }) };
}

/** Reads until it gives `want`; if the test's limit ends the wait, says what it read last. */
async function until<T>(read: () => Promise<Awaited<T>>, want: Awaited<T>) {
  let got: Awaited<T> | undefined;
  await waitUntil(
    async () => {
      got = await read();
      return Bun.deepEquals(got, want);
    },
    () => `${JSON.stringify(want)} (read ${JSON.stringify(got)} last)`,
  );
}

type Caret = {
  focused: boolean;
  selectionStart: number;
  selectionEnd: number;
  value: string;
} | null;

/**
 * The box's caret, read as a textarea gives it: `selectionStart` and `selectionEnd` as offsets into
 * the box's text. The box is an editable element, so they are measured from the browser's own
 * selection. Null when the selection is not in the box at all.
 */
function caret(page: Page): Promise<Caret> {
  return page.evaluate(() => {
    const box = document.querySelector(
      '[role="textbox"][aria-label="Message"]',
    );
    const selection = window.getSelection();
    if (!box || !selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!box.contains(range.startContainer)) return null;
    const before = document.createRange();
    before.selectNodeContents(box);
    before.setEnd(range.startContainer, range.startOffset);
    const selectionStart = before.toString().length;
    before.setEnd(range.endContainer, range.endOffset);
    const selectionEnd = before.toString().length;
    return {
      focused: document.activeElement === box,
      selectionStart,
      selectionEnd,
      value: box.textContent ?? "",
    };
  });
}

/** The caret is in the focused box, collapsed, `at` characters in (the end when not given). */
function caretAt(value: string, at = value.length): Caret {
  return { focused: true, selectionStart: at, selectionEnd: at, value };
}

/** The person clicks into the box and puts the caret right after `after`, as a click there does. */
async function placeCaretAfter(page: Page, after: string) {
  await page.getByRole("textbox", { name: "Message" }).click();
  await page.evaluate((words) => {
    const box = document.querySelector(
      '[role="textbox"][aria-label="Message"]',
    );
    const walker = document.createTreeWalker(box as Node, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(words);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + words.length);
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return;
    }
    throw new Error(`"${words}" is not in the box`);
  }, after);
}

describe.skipIf(!asked)("The caret after dictation", () => {
  for (const engine of engines) {
    for (const layout of ["compact", "default"] as const) {
      test(`${engine} ${layout} web: the caret ends after the last dictated word, and typing carries on there`, async () => {
        const { page, box } = await open(engine, "web", { layout });
        await page.getByRole("button", { name: "Dictate a message" }).click();
        await until(() => box.textContent(), WEB_HEARD);
        await shot(page, engine, `${layout}-web`);
        await until(() => caret(page), caretAt(WEB_HEARD));

        // Enter stops listening, and the caret stays at the end.
        await box.press("Enter");
        await page.getByRole("button", { name: "Dictate a message" }).waitFor();
        await until(() => caret(page), caretAt(WEB_HEARD));

        // And typing goes on from there, not from the start of the line.
        await page.keyboard.type(" now");
        await until(() => caret(page), caretAt(`${WEB_HEARD} now`));
      }, 60_000);
    }

    test(`${engine} desktop: after a draft, the caret ends after the last dictated word`, async () => {
      const { page, box } = await open(engine, "desktop", {
        draft: "Existing draft",
      });
      await page.getByRole("button", { name: "Dictate a message" }).click();
      const heard = "Existing draft book a table for two";
      await until(() => box.textContent(), heard);
      await shot(page, engine, "desktop-draft");
      await until(() => caret(page), caretAt(heard));
      // Enter stops, and the last words, which come in after it, leave the caret at their end too.
      await box.press("Enter");
      const kept = `Existing draft ${TRANSCRIPT}`;
      await until(() => box.textContent(), kept);
      await page.getByRole("button", { name: "Dictate a message" }).waitFor();
      await until(() => caret(page), caretAt(kept));
    }, 60_000);

    /*
     * A Bot's box (`lockedAgent`, home's box when a Bot in the Bots panel is pressed) draws that Bot's
     * chip first in the words without it being in the box's own value: the dictated words, and the
     * caret after them, are measured with the chip in front.
     */
    test(`${engine} web, a Bot's box: the words go after the Bot's chip, and the caret ends after them`, async () => {
      const { page, box } = await open(engine, "web", {
        layout: "default",
        locked: true,
      });
      const chip = (await box.textContent()) ?? "";
      expect(chip).toContain("General Assistant");
      await page.getByRole("button", { name: "Dictate a message" }).click();
      await until(async () => {
        const text = (await box.textContent()) ?? "";
        return text.endsWith(WEB_HEARD) && text.startsWith(chip.trimEnd());
      }, true);
      const heard = (await box.textContent()) ?? "";
      await shot(page, engine, "web-locked");
      await until(() => caret(page), caretAt(heard));
      await box.press("Enter");
      await page.getByRole("button", { name: "Dictate a message" }).waitFor();
      await page.keyboard.type(" now");
      await until(() => caret(page), caretAt(`${heard} now`));
    }, 60_000);

    test(`${engine} web: a caret put mid-draft takes the words there, and ends after them`, async () => {
      const { page, box } = await open(engine, "web", {
        draft: "Existing draft",
      });
      await placeCaretAfter(page, "Existing");
      await page.getByRole("button", { name: "Dictate a message" }).click();
      const heard = `Existing ${WEB_HEARD} draft`;
      await until(() => box.textContent(), heard);
      await shot(page, engine, "web-mid-draft");
      await until(
        () => caret(page),
        caretAt(heard, `Existing ${WEB_HEARD}`.length),
      );
    }, 60_000);

    // Chromium only: see the top of this file.
    for (const mid of [false, true]) {
      test.skipIf(engine === "webkit")(
        `${engine} recording${mid ? ", caret mid-draft" : ""}: once transcribed, the caret ends after the last dictated word`,
        async () => {
          const { page, box } = await open(engine, "recording", {
            draft: "Existing draft",
          });
          if (mid) await placeCaretAfter(page, "Existing");
          await page.getByRole("button", { name: "Dictate a message" }).click();
          const stop = page.getByRole("button", {
            name: "Stop and transcribe",
          });
          await stop.waitFor();
          await until(() => stop.isEnabled(), true);
          await until(
            () =>
              page
                .getByRole("timer", { name: "Recording duration" })
                .textContent(),
            "0:01",
          );
          await stop.click();
          const kept = mid
            ? `Existing ${TRANSCRIPT} draft`
            : `Existing draft ${TRANSCRIPT}`;
          await until(() => box.textContent(), kept);
          await shot(page, engine, mid ? "recording-mid-draft" : "recording");
          await until(
            () => caret(page),
            caretAt(kept, mid ? `Existing ${TRANSCRIPT}`.length : kept.length),
          );
        },
        60_000,
      );
    }
  }
});

/**
 * REPORTED ON OPENBOT DESKTOP FOR MAC (21 Dec 2026): "when I click on the prompt window, the cursor
 * does not display", though typing worked. Only the lines of text took a press. One anywhere else in
 * the frame (its padding, the row of controls) took the caret out of the box, and typing still wrote
 * there, since a key typed anywhere in a conversation does. So the whole box takes the caret, and a
 * caret already in it stays where it is.
 */
describe.skipIf(!asked)("The caret after a press on the message box", () => {
  for (const engine of engines) {
    for (const layout of ["compact", "default"] as const) {
      test(`${engine} ${layout}: a press on any blank part of the box puts the caret in it, and moves none already there`, async () => {
        const { page, box } = await open(engine, "web", {
          draft: "Existing draft",
          layout,
        });
        const blank = await page.evaluate(() => {
          const form = document.querySelector('[data-slot="composer"]');
          const editor = form?.querySelector('[role="textbox"]');
          if (!form || !editor) throw new Error("no message box");
          const frame = form.getBoundingClientRect();
          const text = editor.getBoundingClientRect();
          const middle = frame.x + frame.width / 2;
          return {
            above: { x: middle, y: (frame.y + text.y) / 2 },
            left: { x: (frame.x + text.x) / 2, y: text.y + 10 },
            right: { x: (frame.right + text.right) / 2, y: text.y + 10 },
            controls: { x: middle, y: frame.bottom - 28 },
            below: { x: middle, y: frame.bottom - 6 },
          };
        });
        for (const [where, { x, y }] of Object.entries(blank)) {
          // The box has no caret: the press puts it after the draft.
          await page.evaluate(() => {
            (document.activeElement as HTMLElement | null)?.blur();
            window.getSelection()?.removeAllRanges();
          });
          await page.mouse.click(x, y);
          expect([where, await caret(page)]).toEqual([
            where,
            caretAt("Existing draft"),
          ]);
          if (where === "controls") await shot(page, engine, `${layout}-press`);
          // The person's caret is mid-draft: the press leaves it there.
          await placeCaretAfter(page, "Existing");
          await page.mouse.click(x, y);
          expect([where, await caret(page)]).toEqual([
            where,
            caretAt("Existing draft", "Existing".length),
          ]);
        }

        // A control keeps its own press.
        await page.getByRole("button", { name: "Dictate a message" }).click();
        await until(() => box.textContent(), `Existing ${WEB_HEARD} draft`);
      }, 60_000);
    }
  }
});
