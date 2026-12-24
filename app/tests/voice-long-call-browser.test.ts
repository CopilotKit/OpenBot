import { afterAll, beforeAll, describe, expect } from "bun:test";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * A voice call goes on past fifteen minutes and past its provider session's end, in a real browser.
 *
 * Reported by W.build on 1.2.14: every call ended with "This call reached its 15-minute limit. You
 * can start a new call." The limit was the app's own; OpenAI's Realtime sessions run 60 minutes, and
 * ChatGPT voice and Gemini Live carry a conversation on past a session's end without a break.
 *
 * The app's real call (VoiceSession over the real WebRTC transport, bundled from the fixture beside
 * this file) talks to a provider in a second page: a real RTCPeerConnection that answers each offer
 * the app sends to OpenBot's voice-calls address, as OpenAI's /v1/realtime/calls answers it, takes
 * the app's "oai-events" data channel and speaks OpenAI's events on it. The page's clock is moved
 * forward: past fifteen minutes the call is still on; past fifty, at a pause, it moves to a new
 * provider session, which is given what was said, and the old one is closed; hung up, the call is
 * saved once, whole.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/voice-long-call-browser.test.ts
 *
 * The provider stands in for a server, not for the browser under test, so it always runs in
 * Chromium, told to offer its loopback address; the app runs in the engine under test. On a Mac
 * whose firewall is on, WebKit can't reach the provider's other addresses and its run fails to
 * connect; CI's Linux image has no such firewall.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

let script = "";
let server: ReturnType<typeof Bun.serve> | undefined;
const browsers = new Map<string, Browser>();
/** The browser the provider's side runs in. */
let providerBrowser: Browser | undefined;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "voice-long-call-browser.fixture.ts")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const entry = built.outputs.find((output) => output.kind === "entry-point");
  if (!entry) throw new Error("bundle has no entry point");
  return entry.text();
}

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/app.js"
        ? new Response(script, {
            headers: { "content-type": "text/javascript" },
          })
        : new Response(
            new URL(request.url).pathname === "/app"
              ? '<!doctype html><meta charset="utf-8"><body><script type="module" src="/app.js"></script>'
              : '<!doctype html><meta charset="utf-8"><body>provider',
            { headers: { "content-type": "text/html" } },
          ),
  });
  const playwright = await import("playwright-core");
  const chromium = () =>
    playwright.chromium.launch({
      // The CI job installs full Chromium without the headless shell.
      channel: "chromium",
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
        // Both peers are on this machine: their addresses as they are, not mDNS names.
        "--disable-features=WebRtcHideLocalIpsWithMdns",
        "--allow-loopback-in-peer-connection",
      ],
    });
  // The provider is a server, not the browser under test: it is always Chromium's WebRTC.
  providerBrowser = await chromium();
  for (const engine of engines)
    browsers.set(
      engine,
      engine === "webkit" ? await playwright.webkit.launch() : await chromium(),
    );
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await providerBrowser?.close();
  server?.stop(true);
}, BROWSER_TEARDOWN_MS);

/**
 * The provider's side, in its own page: one peer per session the app opens, each answering the
 * app's offer (taking its microphone; it sends no sound back) and keeping what arrives on the app's
 * event channel.
 */
async function provider(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server?.port}/provider`);
  await page.evaluate(() => {
    type Leg = {
      peer: RTCPeerConnection;
      channel?: RTCDataChannel;
      received: string[];
      closed: boolean;
    };
    const legs: Leg[] = [];
    Object.assign(window, {
      legs,
      async answer(offer: string) {
        const peer = new RTCPeerConnection();
        const leg: Leg = { peer, received: [], closed: false };
        legs.push(leg);
        peer.ondatachannel = ({ channel }) => {
          leg.channel = channel;
          channel.onmessage = ({ data }) => leg.received.push(String(data));
          channel.onclose = () => {
            leg.closed = true;
          };
        };
        peer.onconnectionstatechange = () => {
          if (
            peer.connectionState === "closed" ||
            peer.connectionState === "failed" ||
            peer.connectionState === "disconnected"
          )
            leg.closed = true;
        };
        await peer.setRemoteDescription({ type: "offer", sdp: offer });
        await peer.setLocalDescription(await peer.createAnswer());
        // One answer, carrying every candidate, as OpenAI's does: settled only by the peer saying
        // it has gathered them all (with no STUN or TURN server that comes at once), so a peer that
        // never does meets the test's own timeout rather than answering with candidates missing.
        await new Promise<void>((resolve) => {
          if (peer.iceGatheringState === "complete") return resolve();
          peer.onicegatheringstatechange = () => {
            if (peer.iceGatheringState === "complete") resolve();
          };
        });
        return peer.localDescription?.sdp ?? "";
      },
      say(index: number, event: unknown) {
        legs[index]?.channel?.send(JSON.stringify(event));
      },
    });
  });
  return page;
}

type Window = {
  legs: { received: string[]; closed: boolean }[];
  answer(offer: string): Promise<string>;
  say(index: number, event: unknown): void;
  voice: {
    start(): Promise<void>;
    end(): void;
    state(): { phase: string; seconds: number; error?: string };
    saved(): { id: string; transcript: { role: string; text: string }[] }[];
    heard(): number;
  };
};

const said = (id: string, role: "user" | "assistant", text: string) => ({
  type: "conversation.item.created",
  item: {
    id,
    type: "message",
    role,
    content: [
      role === "user"
        ? { type: "input_audio", transcript: text }
        : { type: "output_audio", transcript: text },
    ],
  },
});

describe.skipIf(!asked)("a long voice call", () => {
  for (const engine of engines)
    test(`${engine}: carries on past fifteen minutes and past its provider session's end`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const providerContext = await providerBrowser?.newContext();
      if (!providerContext) throw new Error("no provider browser");
      const context = await browser.newContext({ permissions: ["microphone"] });
      // In a hook, not a `finally`: a wait below that never ends never reaches a `finally`.
      atTestEnd(async () => {
        await context.close();
        await providerContext.close();
      });
      const far = await provider(providerContext);
      const page = await context.newPage();
      let offers = 0;
      await page.route(/\/voice-calls$/, async (route) => {
        offers += 1;
        const { sdp } = route.request().postDataJSON() as { sdp: string };
        const answer = await far.evaluate(
          (offer) => (window as unknown as Window).answer(offer),
          sdp,
        );
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ transport: "webrtc", sdp: answer }),
        });
      });
      await page.clock.install();
      await page.goto(`http://127.0.0.1:${server?.port}/app`);
      await page.waitForSelector("body[data-ready=true]", {
        state: "attached",
      });
      const state = () =>
        page.evaluate(() => (window as unknown as Window).voice.state());
      const legs = () =>
        far.evaluate(() =>
          (window as unknown as Window).legs.map((leg) => ({
            closed: leg.closed,
            received: leg.received.join("\n"),
          })),
        );

      await page.evaluate(() => (window as unknown as Window).voice.start());
      expect(await state()).toMatchObject({
        phase: "connected",
        error: undefined,
      });
      expect(offers).toBe(1);
      await far.evaluate(
        ([user, bot]) => {
          const w = window as unknown as Window;
          w.say(0, user);
          w.say(0, bot);
        },
        [
          said("u1", "user", "Book the 9am flight to Lisbon on Friday"),
          said("a1", "assistant", "The 9am Friday flight is on hold for you."),
        ],
      );
      const heard = () =>
        page.evaluate(() => (window as unknown as Window).voice.heard());
      await waitUntil(
        async () => (await heard()) >= 2,
        "the call to hear the first two lines",
        { every: 100 },
      );

      await page.clock.fastForward("16:00");
      expect(await state()).toMatchObject({ phase: "connected" });
      expect((await state()).error).toBeUndefined();
      expect(offers).toBe(1);

      // Past fifty minutes, at a pause, the call moves to a new provider session.
      await page.clock.fastForward("35:00");
      await waitUntil(
        async () => (await legs()).length === 2,
        "a second provider session",
        { every: 100 },
      );
      await waitUntil(
        async () => (await legs())[0]?.closed === true,
        "the first provider session to be closed",
        { every: 100 },
      );
      const [, second] = await legs();
      expect(second?.closed).toBe(false);
      expect(second?.received).toContain(
        "Book the 9am flight to Lisbon on Friday",
      );
      expect(second?.received).toContain("on hold for you");
      expect(await state()).toMatchObject({ phase: "connected" });
      expect((await state()).seconds).toBeGreaterThanOrEqual(51 * 60);

      const before = await heard();
      await far.evaluate(
        (line) => {
          (window as unknown as Window).say(1, line);
        },
        said("u2", "user", "And a window seat"),
      );
      await waitUntil(
        async () => (await heard()) > before,
        "the call to hear the line said on the new session",
        { every: 100 },
      );
      await page.evaluate(() => (window as unknown as Window).voice.end());
      const saved = await page.evaluate(() =>
        (window as unknown as Window).voice.saved(),
      );
      expect(saved).toHaveLength(1);
      expect(saved[0]?.transcript.map((entry) => entry.text)).toEqual([
        "Book the 9am flight to Lisbon on Friday",
        "The 9am Friday flight is on hold for you.",
        "And a window seat",
      ]);
    }, 90_000);
});
