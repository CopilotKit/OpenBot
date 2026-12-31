import { requireBrowserGuest } from "../../../scripts/local-browser/policy";
/**
 * A real Chromium with the Recorder built as it ships, driven over the DevTools Protocol at the browser level: target
 * discovery, a session on any target, and a person's clicks as real input. For the tests that load the built extension
 * (OPENBOT_APP_BROWSER=1). Always headless, with a fresh profile of its own, and closed by `close`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { until as waitUntil } from "./until";

export type Target = {
  targetId: string;
  type: string;
  url: string;
  title?: string;
};
type Message = Record<string, unknown>;

export type DevTools = {
  send<T = Message>(
    method: string,
    params?: object,
    sessionId?: string,
  ): Promise<T>;
  on(
    listener: (method: string, params: Message, sessionId?: string) => void,
  ): void;
  close(): void;
};

export async function devtools(url: string): Promise<DevTools> {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  let next = 1;
  const waiting = new Map<number, (message: Message) => void>();
  const listeners: ((
    method: string,
    params: Message,
    sessionId?: string,
  ) => void)[] = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as Message;
    if (typeof message.id === "number") {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
      return;
    }
    for (const listener of listeners)
      listener(
        String(message.method),
        (message.params ?? {}) as Message,
        message.sessionId as string | undefined,
      );
  });
  return {
    send<T = Message>(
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
    on(listener) {
      listeners.push(listener);
    },
    close: () => socket.close(),
  };
}

/** Chromium with the built extension in `dist`, headless, on a fresh profile; resolves its DevTools address. */
export async function launchChromium(dist: string): Promise<{
  url: string;
  close(): Promise<void>;
}> {
  requireBrowserGuest();
  const profile = mkdtempSync(path.join(tmpdir(), "recorder-profile-"));
  const { chromium } = await import("playwright-core");
  const chrome = Bun.spawn(
    [
      chromium.executablePath(),
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1280,860",
      // No sandbox, as Playwright launches Chromium unless told otherwise (chromiumSandbox defaults
      // to false): it will not start as root in Playwright's image, nor as the runner's user on
      // Ubuntu 23.10 and later, where AppArmor holds back unprivileged user namespaces.
      "--no-sandbox",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "pipe" },
  );
  const close = async () => {
    chrome.kill();
    await chrome.exited;
    rmSync(profile, { recursive: true, force: true });
  };
  try {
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
    return { url, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** The tests' one wait (./until.ts), with no deadline of its own, re-checked every 100 ms: each check is a DevTools
 * round trip. */
export function until<T>(
  check: () => T | Promise<T>,
  label: string,
): Promise<NonNullable<T>> {
  return waitUntil(check, label, { every: 100 });
}

/** A session on a target for the length of `work`, detached after. */
export async function onTarget<T>(
  browser: DevTools,
  targetId: string,
  work: (sessionId: string) => Promise<T>,
): Promise<T> {
  const { sessionId } = await browser.send<{ sessionId: string }>(
    "Target.attachToTarget",
    {
      targetId,
      flatten: true,
    },
  );
  try {
    return await work(sessionId);
  } finally {
    await browser
      .send("Target.detachFromTarget", { sessionId })
      .catch(() => undefined);
  }
}

/** Evaluates an expression in a session, awaiting a promise, and answers its value. */
export async function evaluate<T>(
  browser: DevTools,
  sessionId: string,
  expression: string,
): Promise<T> {
  const answer = await browser.send<{
    result: { value?: T };
    exceptionDetails?: { exception?: { description?: string }; text?: string };
  }>(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  );
  if (answer.exceptionDetails)
    throw new Error(
      answer.exceptionDetails.exception?.description ??
        answer.exceptionDetails.text ??
        "evaluate failed",
    );
  return answer.result.value as T;
}

/** A person's left click at a point of a page: real input, so `isTrusted` is true. */
export async function clickAt(
  browser: DevTools,
  sessionId: string,
  x: number,
  y: number,
): Promise<void> {
  await browser.send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", x, y },
    sessionId,
  );
  await browser.send(
    "Input.dispatchMouseEvent",
    { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 },
    sessionId,
  );
  await browser.send(
    "Input.dispatchMouseEvent",
    { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 },
    sessionId,
  );
}
