/**
 * The Recorder in a real Chromium, built as it ships: what a tab it recorded costs once nothing is recorded.
 *
 * After Stop, every frame of every tab a recording followed kept its content script's port open. Chrome stops an
 * extension's service worker after 30 s with nothing to do; the port went with it, the script reconnected 0.5 s later,
 * and the connect started the worker again, which ran its whole start (background/index.ts). Measured on Chromium 151
 * with one tab of four frames: the worker stopped and started again every 30.6 s, for as long as the tab stayed open.
 * Now a frame told that no recording follows its tab closes its port (content/port.ts `park`), and the worker stays
 * stopped.
 *
 * The state after Stop is the one any frame is in when the worker answers its hello and no recording follows its tab,
 * so the test injects the content script as Record does (chrome.scripting, every frame) with nothing recording, and
 * watches the worker over Chrome DevTools Protocol target discovery only: nothing stays attached to the worker, so
 * Chrome's own idle timer decides when it stops. It waits out one idle stop (about 30 s), so it takes about 40 s.
 *
 * Needs Playwright's Chromium, so it runs only when asked:
 *   OPENBOT_APP_BROWSER=1 bun test extension/tests/idle-worker.browser.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RECORDER_EXTENSION_ID } from "@openbot/shared/recorder-extension";
import { buildExtension } from "../scripts/build";

const asked = process.env.OPENBOT_APP_BROWSER === "1";

/** Long enough for the slowest reconnect the content script would make (0.5 s), with room for a busy runner. */
const AFTER_STOP_MS = 6_000;
/** Chrome stops an idle extension service worker after 30 s; a busy runner may be later. */
const IDLE_STOP_MS = 50_000;

type Target = { targetId: string; type: string; url: string };

/** Chromium over its DevTools Protocol, at the browser level: target discovery, and a session when asked for one. */
async function devtools(url: string) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  let next = 1;
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();
  const listeners: ((
    method: string,
    params: Record<string, unknown>,
  ) => void)[] = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as Record<string, unknown>;
    if (typeof message.id === "number") {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
      return;
    }
    for (const listener of listeners)
      listener(
        String(message.method),
        (message.params ?? {}) as Record<string, unknown>,
      );
  });
  return {
    send<T = Record<string, unknown>>(
      method: string,
      params: object = {},
      sessionId?: string,
    ): Promise<T> {
      const id = next++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`${method}: no answer in 20 s`));
        }, 20_000);
        waiting.set(id, (message) => {
          clearTimeout(timer);
          if (message.error)
            reject(new Error(`${method}: ${JSON.stringify(message.error)}`));
          else resolve(message.result as T);
        });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    on(listener: (method: string, params: Record<string, unknown>) => void) {
      listeners.push(listener);
    },
    close: () => socket.close(),
  };
}

describe.skipIf(!asked)(
  "a tab the Recorder followed, once nothing records",
  () => {
    let dist = "";
    let profile = "";
    let chrome: ReturnType<typeof Bun.spawn> | null = null;
    let server: ReturnType<typeof Bun.serve> | null = null;

    beforeAll(async () => {
      dist = mkdtempSync(path.join(tmpdir(), "recorder-dist-"));
      const problems = await buildExtension({
        variant: "release",
        outDir: dist,
        quiet: true,
      });
      expect(problems).toEqual([]);
    }, 120_000);

    afterAll(async () => {
      chrome?.kill();
      await chrome?.exited;
      server?.stop(true);
      if (profile) rmSync(profile, { recursive: true, force: true });
      if (dist) rmSync(dist, { recursive: true, force: true });
    });

    test("stays without its service worker: Chrome stops it when idle, and no frame wakes it again", async () => {
      // A page with three frames, as an app with a chat launcher and an embedded form has.
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const html = (body: string) =>
            new Response(`<!doctype html><title>Orders</title>${body}`, {
              headers: { "content-type": "text/html" },
            });
          if (new URL(request.url).pathname === "/frame")
            return html("<button>Send</button>");
          return html(
            `<h1>Order 1043</h1>${'<iframe src="/frame"></iframe>'.repeat(3)}`,
          );
        },
      });
      const pageUrl = `http://127.0.0.1:${server.port}/`;
      profile = mkdtempSync(path.join(tmpdir(), "recorder-profile-"));
      const { chromium } = await import("playwright-core");
      chrome = Bun.spawn(
        [
          chromium.executablePath(),
          "--headless=new",
          "--remote-debugging-port=0",
          `--user-data-dir=${profile}`,
          `--disable-extensions-except=${dist}`,
          `--load-extension=${dist}`,
          "--no-first-run",
          "--no-default-browser-check",
          // Playwright's image runs as root, where Chromium's sandbox will not start.
          ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
          "about:blank",
        ],
        { stdout: "ignore", stderr: "pipe" },
      );
      const stderr = (chrome.stderr as ReadableStream<Uint8Array>).getReader();
      let said = "";
      let url = "";
      while (!url) {
        const { value, done } = await stderr.read();
        if (done) throw new Error(`Chromium exited: ${said}`);
        said += new TextDecoder().decode(value);
        url = /DevTools listening on (ws:\/\/\S+)/.exec(said)?.[1] ?? "";
      }
      void (async () => {
        while (!(await stderr.read()).done);
      })();

      const browser = await devtools(url);
      // The Recorder's own worker, by its fixed id: Chromium runs workers of its own built-in extensions too.
      const isRecorder = (target: Target) =>
        target.type === "service_worker" &&
        target.url ===
          `chrome-extension://${RECORDER_EXTENSION_ID}/service-worker.js`;
      const running = new Set<string>();
      const starts: number[] = [];
      const stops: number[] = [];
      /** The Recorder's own pages: the install opens its setup page once its worker has started. */
      const pages: string[] = [];
      browser.on((method, params) => {
        const target = params.targetInfo as Target | undefined;
        if (method === "Target.targetCreated" && target && isRecorder(target)) {
          running.add(target.targetId);
          starts.push(Date.now());
        }
        if (
          (method === "Target.targetCreated" ||
            method === "Target.targetInfoChanged") &&
          target?.type === "page" &&
          target.url.startsWith(
            `chrome-extension://${RECORDER_EXTENSION_ID}/`,
          ) &&
          !pages.includes(target.targetId)
        )
          pages.push(target.targetId);
        if (
          method === "Target.targetDestroyed" &&
          running.delete(String(params.targetId))
        )
          stops.push(Date.now());
      });
      await browser.send("Target.setDiscoverTargets", { discover: true });
      const until = async (check: () => boolean, label: string, ms: number) => {
        const deadline = Date.now() + ms;
        while (!check()) {
          if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
          await Bun.sleep(50);
        }
      };
      // The install's start ends with the setup page it opens: closed, as a person would. A worker attached to before
      // its start has run has no extension APIs yet.
      await until(
        () => pages.length > 0,
        "the setup page the install opens",
        15_000,
      );
      for (const targetId of pages)
        await browser
          .send("Target.closeTarget", { targetId })
          .catch(() => undefined);
      await browser.send("Target.createTarget", { url: pageUrl });

      // Record's injection, every frame, from the worker as it runs now; then nothing stays attached to it.
      const inject = async (): Promise<number | undefined> => {
        await until(() => running.size === 1, "the Recorder's worker", 15_000);
        const worker = (
          await browser.send<{ targetInfos: Target[] }>("Target.getTargets")
        ).targetInfos.find(isRecorder)?.targetId;
        const { sessionId } = await browser.send<{ sessionId: string }>(
          "Target.attachToTarget",
          { targetId: worker, flatten: true },
        );
        try {
          const injected = await browser.send<{ result: { value?: number } }>(
            "Runtime.evaluate",
            { expression: INJECT, awaitPromise: true, returnByValue: true },
            sessionId,
          );
          return injected.result.value;
        } finally {
          await browser
            .send("Target.detachFromTarget", { sessionId })
            .catch(() => undefined);
        }
      };
      const INJECT = `(async () => {
          for (let tries = 0; tries < 100; tries++) {
            const [tab] = await chrome.tabs.query({ url: ${JSON.stringify(pageUrl)} });
            if (tab?.status === "complete") {
              const frames = await chrome.scripting.executeScript({
                target: { tabId: tab.id, allFrames: true },
                files: ["content.js"],
                injectImmediately: true,
              });
              return frames.length;
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          return 0;
        })()`;
      // A worker Chrome stops or starts just then can leave an attempt unanswered: another, on the worker then running.
      let frames: number | undefined;
      for (let attempt = 0; attempt < 3 && frames === undefined; attempt++)
        frames = await inject().catch(() => undefined);
      expect(frames).toBe(4);
      const injectedAt = Date.now();

      // Chrome stops the idle worker; then nothing in the page starts it again.
      await until(
        () => stops.some((at) => at > injectedAt),
        "Chrome stopping the idle worker",
        IDLE_STOP_MS,
      );
      const stopped = stops.find((at) => at > injectedAt) ?? 0;
      await Bun.sleep(AFTER_STOP_MS);
      expect(starts.filter((at) => at > stopped)).toEqual([]);
      expect(running.size).toBe(0);
      browser.close();
    }, 120_000);
  },
);
