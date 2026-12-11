import { afterAll, beforeAll, describe, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { bundle, stylesheet } from "./artifacts-screens.harness";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * FOUND IN DOGFOODING (2026-12-06, a P1). On an iPhone, in OpenBot added to the Home Screen, the first
 * dictation typed the words as they were said. Every one after it turned the microphone on and typed
 * nothing, with no message, until Safari was killed. OpenBot Cloud has no transcription provider, so
 * the composer listens with Safari's own speech recognition, and on iOS 27 that recognition goes deaf
 * once a dictation has been stopped: later recognizers start and then never send a word, an error or
 * an end (WebKit bug 321436, open; ios-safari-speech.fixture.ts has what its reporters logged).
 *
 * OpenBot cannot make a deaf recognizer hear. What it does, and what this proves through the real
 * composer in a real browser, Chromium and WebKit:
 *
 * - dictating again and again works wherever the recognizer hears: three dictations, three messages;
 * - a dictation that hears nothing is never a silent microphone. Stop says why, and so does a
 *   recognizer that never ends, once it has heard nothing for a while. On an iPhone or iPad the
 *   sentence names the keyboard's microphone, which still works;
 * - nothing is left open after each one: no recognizer still running, no microphone track, no audio
 *   context. With a transcription provider, three recordings in a row each send their own words.
 *
 * The recordings run in Chromium alone: headless WebKit's page stops answering once it captures audio
 * (composer-send-while-dictating.test.tsx says more).
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/composer-dictate-again.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as dictate-again-<engine>-<source>-<state>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as Engine[];

/** localhost, so the page is a secure context and may ask for the microphone. */
const ORIGIN = "http://localhost:4792";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1";
/** What the recorded Chrome run hears before Stop, and after it. */
const HEARD = "I am opening the expenses page";
/** What the composer says when an iPhone's dictation heard nothing: its key words. */
const DEAF = ["Nothing was heard.", "microphone on your keyboard"];

type Engine = "chromium" | "webkit";
type Probe = {
  liveTracks: number;
  openContexts: number;
  recognitions: number;
  runningRecognitions: number;
};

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
  if (asked) script = await bundle("composer-dictate-again.fixture.tsx");
}, 120_000);

afterAll(async () => {
  await Promise.all([...browsers.values()].map((browser) => browser.close()));
}, BROWSER_TEARDOWN_MS);

/**
 * On a Mac, Chromium's fake capture device still waits on the system's microphone permission, so the
 * page draws its own microphone (see the fixture). On Linux, as in CI, the fake device.
 */
const toneMicrophone = process.platform === "darwin";

async function shot(page: Page, engine: Engine, source: string, state: string) {
  if (!shots) return;
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({ content: await stylesheet(classes) });
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(shots, `dictate-again-${engine}-${source}-${state}.png`),
  });
}

async function open(engine: Engine, query: string, phone = false) {
  const browser = await browserFor(engine);
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 640 } : { width: 760, height: 360 },
    userAgent: phone ? IPHONE : MAC,
    ...(query.includes("recording") ? { permissions: ["microphone"] } : {}),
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
      return route.fulfill({
        json: { text: `recording number ${transcriptions.length}` },
      });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?${query}`);
  await page
    .getByRole("button", { name: "Dictate a message" })
    .waitFor({ timeout: 8000 });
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

const probe = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { dictationProbe: () => Probe }).dictationProbe(),
  );

const alerts = (page: Page) => page.getByRole("alert").allTextContents();

/** The alerts showing, each read as whether it says why an iPhone heard nothing. */
const saysDeaf = async (page: Page) =>
  (await alerts(page)).map((alert) =>
    DEAF.every((words) => alert.includes(words)),
  );

const box = (page: Page) => page.getByRole("textbox", { name: "Message" });

/** Press the microphone, hear the recorded words, press Stop, and send what is in the box. */
async function dictateAndSend(page: Page) {
  await page.getByRole("button", { name: "Dictate a message" }).click();
  await page
    .getByRole("button", { name: "Stop dictation" })
    .waitFor({ timeout: 8000 });
  await until(() => box(page).textContent(), HEARD);
  await page.getByRole("button", { name: "Stop dictation" }).click();
  await page
    .getByRole("button", { name: "Dictate a message" })
    .waitFor({ timeout: 8000 });
  expect(await box(page).textContent()).toBe(HEARD);
  expect(await alerts(page)).toEqual([]);
  await page.getByRole("button", { name: "Send message" }).click();
  await until(() => box(page).textContent(), "");
}

describe.skipIf(!asked)("dictating again", () => {
  for (const engine of engines) {
    test(`${engine}, a browser that hears: three dictations in a row each send their words, and none is left listening`, async () => {
      const { page, context } = await open(engine, "source=chrome");
      try {
        for (let round = 1; round <= 3; round++) {
          await dictateAndSend(page);
          await until(() => sentList(page), Array(round).fill(HEARD));
        }
        // A new recognizer each time, and nothing left open.
        expect(await probe(page)).toMatchObject({
          recognitions: 3,
          liveTracks: 0,
          openContexts: 0,
        });
        await shot(page, engine, "chrome", "three-sent");
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${engine}, Safari on an iPhone: the first dictation hears, and every later one that can't hear says why`, async () => {
      const { page, context } = await open(engine, "source=ios", true);
      try {
        await dictateAndSend(page);
        await until(() => sentList(page), [HEARD]);
        await shot(page, engine, "ios", "first-sent");

        // The second and third: the microphone comes on, Safari sends nothing, and Stop says why.
        for (let round = 2; round <= 3; round++) {
          await page.getByRole("button", { name: "Dictate a message" }).click();
          await page
            .getByRole("button", { name: "Stop dictation" })
            .waitFor({ timeout: 8000 });
          await page.getByRole("button", { name: "Stop dictation" }).click();
          await until(() => saysDeaf(page), [true]);
          await page
            .getByRole("button", { name: "Dictate a message" })
            .waitFor({ timeout: 8000 });
          if (round === 2) await shot(page, engine, "ios", "nothing-heard");
          expect(await box(page).textContent()).toBe("");
          expect(await sentList(page)).toEqual([HEARD]);
          // Every recognizer has ended: none is left holding the microphone.
          expect(await probe(page)).toMatchObject({
            recognitions: round,
            runningRecognitions: 0,
          });
          await page.getByRole("button", { name: "Dismiss" }).click();
          await until(() => alerts(page), []);
        }
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${engine}, Safari on an iPhone: a deaf recognizer that never ends is let go, and says why`, async () => {
      const { page, context } = await open(engine, "source=ios&silent=1", true);
      try {
        await dictateAndSend(page);
        // Left listening, it sends nothing at all, not even an end: after a while it is let go.
        await page.getByRole("button", { name: "Dictate a message" }).click();
        await page
          .getByRole("button", { name: "Stop dictation" })
          .waitFor({ timeout: 8000 });
        await until(() => saysDeaf(page), [true], 14_000);
        await page
          .getByRole("button", { name: "Dictate a message" })
          .waitFor({ timeout: 8000 });
        // Stopped at once, it sends nothing either: once Stop's wait is over, it says why.
        await page.getByRole("button", { name: "Dismiss" }).click();
        await page.getByRole("button", { name: "Dictate a message" }).click();
        await page.getByRole("button", { name: "Stop dictation" }).click();
        await until(() => saysDeaf(page), [true], 6_000);
        expect(await sentList(page)).toEqual([HEARD]);
      } finally {
        await context.close();
      }
    }, 60_000);

    // Chromium only: see the top of this file.
    test.skipIf(engine === "webkit")(
      `${engine}, with a transcription provider: three recordings in a row each send their own words, and close the microphone`,
      async () => {
        const { page, context, transcriptions } = await open(
          engine,
          `source=recording${toneMicrophone ? "&microphone=tone" : ""}`,
        );
        try {
          for (let round = 1; round <= 3; round++) {
            await page
              .getByRole("button", { name: "Dictate a message" })
              .click();
            const stop = page.getByRole("button", {
              name: "Stop and transcribe",
            });
            await stop.waitFor({ timeout: 8000 });
            // A second of the microphone, by the recording's own timer, so it has audio in it.
            await until(
              () =>
                page
                  .getByRole("timer", { name: "Recording duration" })
                  .textContent(),
              "0:01",
            );
            expect((await probe(page)).liveTracks).toBe(1);
            if (round === 2) await shot(page, engine, "recording", "recording");
            await stop.click();
            await until(
              () => box(page).textContent(),
              `recording number ${round}`,
              15_000,
            );
            // The microphone and the waveform's audio are let go as soon as the recording ends.
            await until(() => probe(page), {
              liveTracks: 0,
              openContexts: 0,
              recognitions: 0,
              runningRecognitions: 0,
            });
            await page.getByRole("button", { name: "Send message" }).click();
            await until(() => box(page).textContent(), "");
          }
          expect(await sentList(page)).toEqual([
            "recording number 1",
            "recording number 2",
            "recording number 3",
          ]);
          expect(transcriptions).toHaveLength(3);
          for (const size of transcriptions) expect(size).toBeGreaterThan(0);
        } finally {
          await context.close();
        }
      },
      90_000,
    );
  }
});
