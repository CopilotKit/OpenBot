import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import { problemResponse } from "./approvals-api";
import { packageDir, stylesheet } from "./artifacts-screens.harness";
import { still } from "./page-still";

/**
 * What the "a press answers at once" browser tests share (settings-switches-at-once-browser.test.tsx,
 * admin-switches-at-once-browser.test.tsx): a server whose writes and reads a test can hold, a page
 * of the app opened against it, and a press timed from the click to the first frame that shows it.
 *
 * The numbers follow NN/g's response-time limits: 0.1 s is what reads as instant
 * (https://www.nngroup.com/articles/response-times-3-important-limits/).
 */
export const ORIGIN = "http://openbot.test";
export const ORGANIZATION = "/api/v2/organizations/default";
/**
 * The longest a press may take to show while its write is held. On a quiet machine it shows in a
 * frame or two (6 to 16 ms measured, well inside NN/g's 0.1 s "instant"); CI runs eight browsers at
 * once and a WebKit frame there has taken 150 ms. What a test proves is that the screen moved while
 * the server had not answered, and the write is held for as long as the test wants, so the bound
 * only has to be far under the hold, never near a frame.
 */
export const AT_ONCE_MS = 1_000;
export const shots = process.env.OPENBOT_APP_SHOTS;
export const timings = process.env.OPENBOT_APP_TIMINGS === "1";
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export type Deferred = { promise: Promise<void>; release: () => void };
export function deferred(): Deferred {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/**
 * The server, as a screen reaches it. A test says what it answers (`write`, `read`) and, when it
 * wants to, keeps a write or a read waiting until it lets it go, or refuses writes with a sentence.
 */
export abstract class HeldServer {
  /** Writes wait for this, when set. */
  writes: Deferred | null = null;
  /** Reads wait for this, when set. */
  reads: Deferred | null = null;
  /** A write is refused with this sentence, when set, as the server refuses: problem details. */
  refuse: string | null = null;
  /** How long each write and read takes, when set: the timed runs' latency. */
  latency = 0;
  /** The writes the server has received, as `METHOD path`. */
  written: string[] = [];

  /** What a write answers, having changed what later reads say. */
  abstract write(
    method: string,
    url: URL,
    body: unknown,
  ): Response | undefined | Promise<Response | undefined>;
  /** What a read answers. `body` is a read by POST's (`…/read`, such as readBots), else undefined. */
  abstract read(url: URL, body?: unknown): Response | undefined;

  /**
   * `headers` are the request's, lower-cased, for a server that reads them (an Idempotency-Key);
   * `bytes` its body as sent, for one that isn't JSON (a part of an upload).
   */
  async answer(
    method: string,
    url: URL,
    body: string | null,
    _headers: Record<string, string> = {},
    _bytes: Buffer | null = null,
  ): Promise<Response | undefined> {
    if (this.latency) await Bun.sleep(this.latency);
    const parsed = body ? JSON.parse(body) : undefined;
    /*
     * A POST to a path ending in /read writes nothing: it names what it wants in its body because a
     * list of ids is too long for a query string (readBots, readOrganizationMembers). It is a read,
     * held with the reads, never counted, held or refused as a write.
     */
    const reading =
      method === "GET" || (method === "POST" && url.pathname.endsWith("/read"));
    if (!reading) {
      this.written.push(`${method} ${url.pathname}`);
      if (this.writes) await this.writes.promise;
      if (this.refuse) return problemResponse(403, this.refuse);
      return this.write(method, url, parsed);
    }
    if (this.reads) await this.reads.promise;
    return this.read(url, parsed);
  }

  /** Lets everything held go, so a page can close. */
  releaseAll() {
    this.writes?.release();
    this.reads?.release();
  }
}

/** Each stylesheet built so far, by the classes it was built for. */
const css = new Map<string, string>();

/** Styles the page for the classes on it now, as the app's build styles it. */
export async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  const key = [...new Set(classes)].sort().join(" ");
  let sheet = css.get(key);
  if (!sheet) {
    sheet = await stylesheet(key.split(" "));
    css.set(key, sheet);
  }
  await page.evaluate((content) => {
    const tag =
      document.getElementById("app-styles") ??
      document.head.appendChild(document.createElement("style"));
    tag.id = "app-styles";
    tag.textContent = content;
  }, sheet);
}

/** One of the screens, in `browser`, answered by `server`, once its `ready` text is drawn. */
export async function openScreen(options: {
  browser: Browser;
  script: string;
  server: HeldServer;
  path: string;
  ready: string;
  theme?: Theme;
}): Promise<Page> {
  const theme = options.theme ?? "light";
  const page = await options.browser.newPage({
    viewport: { width: 1280, height: 860 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  /*
   * Once the test ends, however it ends: what the server holds is let go and the page is closed. A
   * wait that never comes true runs until the test's limit and never reaches the test's own
   * `finally`, so this is the cleanup that always runs (a page already closed closes again quietly).
   */
  atTestEnd(async () => {
    options.server.releaseAll();
    await page.close().catch(() => undefined);
  });
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript(installReader);
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/screens.js")
      return route.fulfill({
        contentType: "text/javascript",
        body: options.script,
      });
    const font = join(inter, url.pathname.split("/").pop() ?? "");
    if (url.pathname.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (url.pathname.startsWith("/api/")) {
      const response = await options.server.answer(
        request.method(),
        url,
        request.postData(),
        request.headers(),
        request.postDataBuffer(),
      );
      return response
        ? route
            .fulfill({
              status: response.status,
              // The server's own headers too (Retry-After, Idempotent-Replayed).
              headers: Object.fromEntries(
                [...response.headers.entries()].filter(
                  ([name]) => name !== "content-length",
                ),
              ),
              contentType:
                response.headers.get("content-type") ?? "application/json",
              body: response.status === 204 ? "" : await response.text(),
            })
            .catch(() => undefined)
        : route
            .fulfill({ status: 404, json: { detail: "Not found." } })
            .catch(() => undefined);
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${options.path}`);
  await page.getByText(options.ready).first().waitFor();
  await style(page);
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

/** What a press changes on the page, read in the page on every frame. */
export type Shown =
  | { switchOf: string; checked: boolean; disabled?: boolean }
  | { button: string; disabled?: boolean; count?: number }
  | { text: string; present: boolean };

/**
 * What a test presses: a switch by its label, or a button by its words or its label. `inDialog`
 * reads only the open dialog's buttons: the confirm's own action, named like the row's button that
 * opened it.
 */
export type Press =
  | { switchOf: string }
  | { button: string; nth?: number; inDialog?: boolean };

type Reader = {
  press: (press: Press) => HTMLElement | undefined;
  showing: (shown: Shown) => boolean;
};

/** Reads what the page shows, put in the page before it loads so every check reads it one way. */
function installReader() {
  const buttons = (name: string, inDialog = false) =>
    [...document.querySelectorAll("button")].filter(
      (button) =>
        (button.textContent?.trim() === name ||
          button.getAttribute("aria-label") === name) &&
        (!inDialog || button.closest("[role=dialog]") !== null),
    );
  const switchOf = (label: string) =>
    document.querySelector<HTMLElement>(`[role=switch][aria-label="${label}"]`);
  const reader: Reader = {
    press: (press) =>
      "switchOf" in press
        ? (switchOf(press.switchOf) ?? undefined)
        : buttons(press.button, press.inDialog)[press.nth ?? 0],
    showing: (shown) => {
      if ("switchOf" in shown) {
        const control = switchOf(shown.switchOf);
        return (
          control?.getAttribute("aria-checked") === String(shown.checked) &&
          (shown.disabled === undefined ||
            control.hasAttribute("data-disabled") === shown.disabled)
        );
      }
      if ("button" in shown) {
        const named = buttons(shown.button);
        if (shown.count !== undefined && named.length !== shown.count)
          return false;
        return (
          shown.disabled === undefined ||
          named.some((button) => button.disabled === shown.disabled)
        );
      }
      return document.body.innerText.includes(shown.text) === shown.present;
    },
  };
  (window as unknown as { __reader: Reader }).__reader = reader;
}

/**
 * Press a button that asks first (a revoke, a disconnect, a remove, a sign-out or a delete: see
 * components/layout/confirm-dialog.tsx), and wait for its confirm. Nothing is sent yet; the press
 * that does it, and the one a test times, is the confirm's own button, `confirmOf(name)`.
 */
export async function askFirst(page: Page, name: string, nth = 0) {
  await page.getByRole("button", { name, exact: true }).nth(nth).click();
  await page.getByRole("dialog").getByRole("button", { name }).waitFor();
  // Styled for the confirm's classes too, which weren't on the page when it was first styled.
  await style(page);
}

/** The confirm's own action, named like the button that opened it. */
export const confirmOf = (name: string): Press => ({
  button: name,
  inDialog: true,
});

/**
 * Press what `press` names, in the page, and count the milliseconds to the first frame that shows
 * `shown`, or Infinity when no frame does within `within` ms.
 */
export async function pressUntil(
  page: Page,
  press: Press,
  shown: Shown,
  within = 4_000,
): Promise<number> {
  return page.evaluate(
    async ({ press, shown, within }) => {
      const reader = (window as unknown as { __reader: Reader }).__reader;
      const target = reader.press(press);
      if (!target)
        throw new Error(`nothing to press: ${JSON.stringify(press)}`);
      const start = performance.now();
      target.click();
      return new Promise<number>((resolve) => {
        const frame = () => {
          const spent = performance.now() - start;
          if (reader.showing(shown)) resolve(spent);
          else if (spent > within) resolve(Number.POSITIVE_INFINITY);
          else requestAnimationFrame(frame);
        };
        frame();
      });
    },
    { press, shown, within },
  );
}

/**
 * Whether the page shows `shown`. With `within` 0, read once, now. Otherwise it waits until the page
 * shows it, with no deadline of its own (the test's limit ends a wait that never comes true), and
 * says true; given a `within`, it says whether that came within `within` ms of the call, the bound a
 * press that answers at once is held to.
 */
export async function shows(page: Page, shown: Shown, within?: number) {
  const showing = () =>
    page.evaluate(
      (shown) =>
        (window as unknown as { __reader: Reader }).__reader.showing(shown),
      shown,
    );
  if (within === 0) return showing();
  const start = Date.now();
  await waitUntil(showing, `the page to show ${JSON.stringify(shown)}`, {
    every: 25,
  });
  return within === undefined || Date.now() - start <= within;
}

/** The sentences the page says in alerts now. */
export const alerts = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[role=alert]")].map(
      (alert) => alert.textContent?.trim() ?? "",
    ),
  );

/** The screen as it looks now, saved to `OPENBOT_APP_SHOTS` when it is set. */
export async function shoot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await style(page);
  await still(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The engines asked for, as the other browser tests read them. */
export const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
