import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { test } from "./renderer-crash";

/**
 * Typing in the message box while a Bot's answer streams in: every key lands where it was typed.
 *
 * Reported on the web app: "sometimes (maybe esp while content is being generated) it jumps to the
 * beginning and the text you write gets garbled. Sometimes it appears to jump twice, a visual
 * glitch, but the text is fine." Typed while the answer streamed, a letter landed in front of the
 * one before it ("teh"), and the caret was put back short of where the person had left it.
 *
 * The box is the real composer, bundled from the fixture beside this file with the app's
 * stylesheet, under an answer that grows a word every 16 ms the way a streamed one does: each word
 * renders the conversation again, at the default priority, taking a few milliseconds to draw. The
 * person types with the keyboard, at the pace of a quick typist.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/composer-typing-while-streaming.test.tsx
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const SENTENCE =
  "Actually, make the second section shorter and keep the tone warm but direct";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, "composer-typing-while-streaming.fixture.tsx"),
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

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
});

async function open(
  engine: "chromium" | "webkit",
  layout: "thread" | "home",
  more = "",
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/composer.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/composer.js"></script></body></html>',
      });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?layout=${layout}${more}`);
  await editor(page).waitFor();
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  return page;
}

const editor = (page: Page) => page.getByRole("textbox", { name: "Message" });

/**
 * Watch the box from here on: every time its words were drawn again from scratch (its children
 * replaced) rather than typed into, with the words it was drawn with.
 */
async function watchRedraws(page: Page) {
  await editor(page).evaluate((box) => {
    const redraws: string[] = [];
    new MutationObserver((records) => {
      if (
        records.some(
          (record) => record.target === box && record.removedNodes.length > 0,
        )
      )
        redraws.push(box.textContent ?? "");
    }).observe(box, { childList: true, subtree: true, characterData: true });
    (window as unknown as { redraws: string[] }).redraws = redraws;
  });
}

/** The box's words, where the caret is in them, and every redraw since `watchRedraws`. */
function read(page: Page) {
  return editor(page).evaluate((box) => {
    const selection = getSelection();
    let caret: number | null = null;
    if (
      selection?.rangeCount &&
      box.contains(selection.getRangeAt(0).startContainer)
    ) {
      const before = document.createRange();
      before.selectNodeContents(box);
      const range = selection.getRangeAt(0);
      before.setEnd(range.startContainer, range.startOffset);
      caret = before.toString().length;
    }
    return {
      text: box.textContent ?? "",
      caret,
      redraws: (window as unknown as { redraws: string[] }).redraws,
    };
  });
}

/** Start or end the answer above the box. */
const stream = (page: Page, on: boolean) =>
  page.evaluate((streaming) => window.stream(streaming), on);

/** Typed at the pace of a quick typist: a key every 30 ms. */
const type = (page: Page, words: string) =>
  page.keyboard.type(words, { delay: 30 });

describe.skipIf(!asked)(
  "Typing in the message box while an answer streams",
  () => {
    for (const engine of engines) {
      test(`every key lands where it was typed, in ${engine}`, async () => {
        const page = await open(engine, "thread");
        try {
          await editor(page).click();
          await stream(page, true);
          await watchRedraws(page);
          await type(page, SENTENCE);
          const box = await read(page);
          await stream(page, false);

          expect(box.text).toBe(SENTENCE);
          expect(box.caret).toBe(SENTENCE.length);
          // Never drawn again under the keys: a redraw puts the caret back at its offset in the words
          // it draws, and drawn with the words from a key ago, that is short of where it was.
          expect(box.redraws).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`every key lands where it was typed as an answer starts and ends, in ${engine}`, async () => {
        const page = await open(engine, "thread");
        try {
          await editor(page).click();
          await watchRedraws(page);
          // The box goes from idle to a turn in flight and back, mid-sentence.
          await type(page, "Actually, make the ");
          await stream(page, true);
          await type(page, "second section shorter and keep ");
          await stream(page, false);
          await type(page, "the tone warm but direct");
          const box = await read(page);

          expect(box.text).toBe(SENTENCE);
          expect(box.caret).toBe(SENTENCE.length);
          expect(box.redraws).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`words typed into the middle of the box are never drawn twice, in ${engine}`, async () => {
        const page = await open(engine, "thread");
        try {
          const after = "keep the tone warm but direct";
          await editor(page).click();
          await type(page, `Actually, ${after}`);
          // Back in front of "keep", and the words that were missing typed there while the answer
          // streams.
          for (let i = 0; i < after.length; i++)
            await page.keyboard.press("ArrowLeft");
          await stream(page, true);
          await watchRedraws(page);
          await type(page, "make the second section shorter and ");
          const box = await read(page);
          await stream(page, false);

          expect(box.text).toBe(SENTENCE);
          expect(box.caret).toBe(SENTENCE.length - after.length);
          // Drawn again with the words from a key ago, the caret lands back where it was in the
          // middle of the words, so they come out right: but the box is drawn twice for that key, and
          // seen to jump.
          expect(box.redraws).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`every key lands where it was typed when the box is handed its skills afresh on every render, in ${engine}`, async () => {
        // No screen does this today, but nothing stops one: the box reads its skills when they are
        // used, so new ones on every render never draw it again.
        const page = await open(engine, "thread", "&skills=fresh");
        try {
          await editor(page).click();
          await stream(page, true);
          await watchRedraws(page);
          await type(page, SENTENCE);
          const box = await read(page);
          await stream(page, false);

          expect(box.text).toBe(SENTENCE);
          expect(box.caret).toBe(SENTENCE.length);
          expect(box.redraws).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);

      test(`every key lands where it was typed in Home's box locked to a Bot, in ${engine}`, async () => {
        const page = await open(engine, "home");
        try {
          // Opened for the Bot, the box has the caret after its chip, as Home's does.
          await page.waitForFunction(() =>
            document.activeElement?.matches('[role="textbox"]'),
          );
          await stream(page, true);
          await watchRedraws(page);
          await type(page, SENTENCE);
          const box = await read(page);
          await stream(page, false);

          expect(box.text).toBe(`@Design Bot ${SENTENCE}`);
          expect(box.caret).toBe(box.text.length);
          expect(box.redraws).toEqual([]);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  },
);
