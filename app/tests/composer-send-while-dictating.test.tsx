import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * FOUND IN DOGFOODING (2026-12-02). Someone dictated a message and pressed Send, and nothing
 * happened: Send was off while dictation listened, and only Stop, then Send, sent it. Send now stops
 * listening, waits for the last words, and sends them, in one press. Enter still only stops, so the
 * person can read what was heard before sending.
 *
 * Rendered in a real browser, Chromium and WebKit, because Send is a real form's submit button and the
 * last words land after the press. The composer is the real component, bundled from the fixture beside
 * this file. Live dictation runs on Chrome's Web Speech API replayed from a recorded run, and on the
 * Desktop window's recognizer faked by its channel contract, in both engines. A recording runs
 * Chromium's own MediaRecorder on a fake microphone (its fake capture device, or on a Mac a tone from
 * the page's own Web Audio: see `toneMicrophone`), with the transcription answered here. Not in
 * WebKit: headless WebKit's page stops answering once it captures or plays any audio, and the
 * recording's own Send is not new here (tests/composer-dictation.test.tsx covers it).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/composer-send-while-dictating.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as send-while-dictating-<engine>-<source>-<state>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
/** localhost, so the page is a secure context and may ask for the microphone. */
const ORIGIN = "http://localhost:4791";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const TRANSCRIPT = "book a table for two tonight";

type Engine = "chromium" | "webkit";
type Source = "web" | "desktop" | "recording";

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, "composer-send-while-dictating.fixture.tsx"),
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

/**
 * The page's own microphone (see the fixture) where Chromium's fake capture device can't be used:
 * on Linux, as in CI, the fake device; on a Mac its getUserMedia waits on the system's microphone
 * permission even with the fake device.
 */
const toneMicrophone = process.platform === "darwin";

async function shot(page: Page, engine: Engine, source: Source, state: string) {
  if (!shots) return;
  await style(page);
  // The new stylesheet restarts the box's fade; the picture is of where it lands.
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `send-while-dictating-${engine}-${source}-${state}.png`),
  });
}

async function open(engine: Engine, source: Source) {
  const browser = await browserFor(engine);
  const context = await browser.newContext({
    viewport: { width: 760, height: 360 },
    userAgent: MAC,
    ...(source === "recording" ? { permissions: ["microphone"] } : {}),
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  const transcriptions: number[] = [];
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/composer.js"></script></body></html>',
      });
    if (path === "/composer.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (path === "/api/v2/organizations/org-1/transcriptions") {
      transcriptions.push(route.request().postDataBuffer()?.length ?? 0);
      return route.fulfill({ json: { text: TRANSCRIPT } });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(
    `${ORIGIN}/?source=${source}${source === "recording" && toneMicrophone ? "&microphone=tone" : ""}`,
  );
  await page
    .getByRole("button", { name: "Dictate a message" })
    .waitFor({ timeout: 8000 });
  await style(page);
  return { page, context, transcriptions };
}

/** Reads until it gives `want`, and fails with the last reading once `timeout` has passed. */
async function until<T>(
  read: () => Promise<Awaited<T>>,
  want: Awaited<T>,
  timeout = 8000,
) {
  const end = Date.now() + timeout;
  for (;;) {
    const got: Awaited<T> = await read();
    if (Bun.deepEquals(got, want) || Date.now() > end) {
      expect(got).toEqual(want);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const sentList = (page: Page) =>
  page
    .getByRole("list", { name: "Sent" })
    .getByRole("listitem")
    .allTextContents();

const LIVE: { source: "web" | "desktop"; heard: string; sent: string }[] = [
  {
    source: "web",
    heard: "I am opening the expenses page",
    sent: "I am opening the expenses page",
  },
  { source: "desktop", heard: "book a table for two", sent: TRANSCRIPT },
];

describe.skipIf(!asked)("Send while dictating", () => {
  for (const engine of engines) {
    for (const { source, heard, sent } of LIVE) {
      test(`${engine} ${source}: Send stops listening, waits for the last words, and sends them in one press`, async () => {
        const { page, context } = await open(engine, source);
        try {
          await page.getByRole("button", { name: "Dictate a message" }).click();
          await page
            .getByRole("button", { name: "Stop dictation" })
            .waitFor({ timeout: 8000 });
          const box = page.getByRole("textbox", { name: "Message" });
          await until(() => box.textContent(), heard);
          await shot(page, engine, source, "listening");
          const send = page.getByRole("button", { name: "Send message" });
          expect(await send.isEnabled()).toBe(true);

          await send.click();
          await until(() => sentList(page), [sent]);
          await page
            .getByRole("button", { name: "Dictate a message" })
            .waitFor({ timeout: 8000 });
          expect(
            await page.getByRole("button", { name: "Stop dictation" }).count(),
          ).toBe(0);
          expect(await box.textContent()).toBe("");
          expect(await page.getByRole("alert").count()).toBe(0);
          if (source === "desktop") {
            const commands = await page.evaluate(() =>
              (
                window as unknown as { shellCalls: { command: string }[] }
              ).shellCalls.map((call) => call.command),
            );
            expect(commands).toContain("plugin:openbot-desktop|speech_stop");
          }
          await shot(page, engine, source, "sent");
        } finally {
          await context.close();
        }
      }, 60_000);
    }

    test(`${engine} web: Enter while listening only stops, and the next Enter sends`, async () => {
      const { page, context } = await open(engine, "web");
      try {
        await page.getByRole("button", { name: "Dictate a message" }).click();
        const box = page.getByRole("textbox", { name: "Message" });
        await until(() => box.textContent(), "I am opening the expenses page");
        await box.press("Enter");
        await page
          .getByRole("button", { name: "Dictate a message" })
          .waitFor({ timeout: 8000 });
        expect(await box.textContent()).toBe("I am opening the expenses page");
        expect(await sentList(page)).toEqual([]);
        await shot(page, engine, "web", "enter-stopped");
        await box.press("Enter");
        await until(() => sentList(page), ["I am opening the expenses page"]);
      } finally {
        await context.close();
      }
    }, 60_000);

    // Chromium only: see the top of this file.
    test.skipIf(engine === "webkit")(
      `${engine} recording: Send stops recording, waits for the transcript, and sends it in one press`,
      async () => {
        const { page, context, transcriptions } = await open(
          engine,
          "recording",
        );
        try {
          await page.getByRole("button", { name: "Dictate a message" }).click();
          const send = page.getByRole("button", {
            name: "Transcribe and send",
          });
          await send.waitFor({ timeout: 8000 });
          await until(() => send.isEnabled(), true);
          // A second of the fake microphone, by the recording's own timer, so it has audio in it.
          await until(
            () =>
              page
                .getByRole("timer", { name: "Recording duration" })
                .textContent(),
            "0:01",
          );
          await shot(page, engine, "recording", "recording");

          await send.click();
          await until(() => sentList(page), [TRANSCRIPT], 15_000);
          expect(transcriptions).toHaveLength(1);
          expect(transcriptions[0] ?? 0).toBeGreaterThan(0);
          await page
            .getByRole("button", { name: "Dictate a message" })
            .waitFor({ timeout: 8000 });
          expect(
            await page
              .getByRole("button", { name: "Transcribe and send" })
              .count(),
          ).toBe(0);
          expect(
            await page.getByRole("textbox", { name: "Message" }).textContent(),
          ).toBe("");
          await shot(page, engine, "recording", "sent");
        } finally {
          await context.close();
        }
      },
      60_000,
    );
  }
});
