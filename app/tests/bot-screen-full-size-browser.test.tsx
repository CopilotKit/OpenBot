import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BotBrowserApiState } from "@openbot/shared/bot-browser";
import type {
  Browser,
  BrowserType,
  Page,
  WebSocketRoute,
} from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A Bot's screen opened full size, from the Computer beside a conversation, in the engines a person uses it in:
 * Chromium, and WebKit, which is Safari's and the engine OpenBot Desktop's Mac window draws with.
 *
 * Both reported dogfooding on OpenBot Desktop for the Mac, 8 Dec 2026, while signing in to a Google account in a Bot's
 * browser:
 *
 *  - "clicking on the browser screen to expand it opens a blank screen". The Bot's browser was on Google's sign-in, a
 *    page that is taller than it is wide, and the full-size window was sized for the 1280 by 800 page every Bot's
 *    browser starts on. The window works out its width from how tall its bars are, and the page, laid out at its own
 *    shape, made them look taller than the window had room for, so it came out no width at all: the app dimmed under
 *    a white line and nothing else.
 *  - "doesn't have clipboard access, cannot paste in a password". Paste reached the Bot's page as the paste event the
 *    person's browser makes on the screen. WebKit makes none on a screen that is not a text field: its Paste command
 *    is off there, so Command+V did nothing at all.
 *
 * The real `ComputerView` in a column the Computer's width (bot-screen-record-layout.fixture.tsx), with the app's
 * stylesheet. The test is the computer at the other end of the screen's socket, speaking the protocol a computer
 * speaks: it says hello, and answers each size it is told with a picture of its page at that size, made by the same
 * browser.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-screen-full-size-browser.test.tsx
 *
 * Chromium by default; OPENBOT_APP_ENGINES=webkit runs it in WebKit, as CI does. With OPENBOT_APP_SHOTS=<dir> it saves
 * the full-size view as bot-screen-full-size-<case>-<engine>.png.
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
/** On https, as OpenBot Cloud is: the page is a secure context, so the clipboard is offered. */
const ORIGIN = "https://openbot.test";
const BOT = "fernhill-guide";

type Size = { width: number; height: number };

/** The page every Bot's browser starts on. */
const WIDE: Size = { width: 1280, height: 800 };
/** A sign-in window a page opens, as Google's is: taller than it is wide. */
const TALL: Size = { width: 480, height: 640 };
/** The most the computer sends, whatever it is told, as a multiple of the page's own size. */
const SCALE = 2;
/** The window Sam had OpenBot Desktop at, in CSS pixels, on a display at 2. */
const SAMS_WINDOW: Size = { width: 1900, height: 950 };

/** The Bot's page: a password field and its sign-in. */
const COMPUTER_PAGE = `<!doctype html><html><body style="margin:0;background:#fff;color:#111;font:18px/1.5 sans-serif">
<h1 style="margin:48px 32px 0;font-size:32px">Welcome</h1>
<p style="margin:16px 32px">Enter your password</p>
<div style="margin:0 32px;height:48px;border:2px solid #1a56db;border-radius:4px"></div>
</body></html>`;

/** A 1x1 PNG: the picture the Computer draws until the live screen connects. */
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** The Bot's browser, open on Google's sign-in (`botBrowserApiPaths.state`). */
const BROWSER_STATE: BotBrowserApiState = {
  open: true,
  tabs: [
    {
      id: "tab-1",
      url: "https://accounts.google.com/v3/signin/challenge/pwd",
      title: "Welcome",
      active: true,
    },
  ],
  recorder: {
    connected: false,
    phase: "idle",
    actions: 0,
    narration: "external",
  },
  mine: true,
  recordingIsMine: false,
} as BotBrowserApiState;

async function bundle(): Promise<string> {
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, "bot-screen-record-layout.fixture.tsx"),
    ],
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
}, BROWSER_TEARDOWN_MS);

/** The Bot's page at `page`'s size as a JPEG `width` pixels wide, drawn by the browser at the scale that makes it so. */
const pictures = new Map<string, string>();
async function picture(
  engine: string,
  page: Size,
  width: number,
): Promise<string> {
  const key = `${engine}-${page.width}x${page.height}-${width}`;
  const kept = pictures.get(key);
  if (kept) return kept;
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: page,
    deviceScaleFactor: width / page.width,
  });
  try {
    const tab = await context.newPage();
    await tab.setContent(COMPUTER_PAGE);
    const base64 = (
      await tab.screenshot({ type: "jpeg", quality: 80 })
    ).toString("base64");
    pictures.set(key, base64);
    return base64;
  } finally {
    await context.close();
  }
}

type Sent = { type: string; [field: string]: unknown };

/**
 * The computer at the other end of the screen's socket, its browser on a page of `page`'s size: it says hello, sends a
 * frame at the page's own size, and answers each view size with a frame that many pixels wide, never more than twice
 * the page. Every frame message says the page's own size, which is what a click is measured in.
 */
function computer(engine: string, page: Size, ready: Promise<void>) {
  const sent: Sent[] = [];
  let queue = Promise.resolve();
  const frame = (socket: WebSocketRoute, width: number) => {
    const made = picture(engine, page, width);
    made.catch(() => undefined);
    queue = queue
      .then(async () =>
        socket.send(
          JSON.stringify({ type: "frame", data: await made, ...page }),
        ),
      )
      // A size asked for as the test closes the window: nobody is left to draw it.
      .catch(() => undefined);
    return queue;
  };
  const serve = async (socket: WebSocketRoute) => {
    socket.onMessage((message) => {
      const parsed = JSON.parse(String(message)) as Sent;
      sent.push(parsed);
      if (parsed.type !== "view-size") return;
      const width = Math.min(
        Math.round(Number(parsed.width)),
        page.width * SCALE,
      );
      void frame(socket, Math.max(width, 160));
    });
    await ready;
    socket.send(
      JSON.stringify({ type: "hello", confirmFrames: true, viewSize: true }),
    );
    await frame(socket, page.width);
  };
  return { sent, serve };
}

/**
 * The Computer beside a conversation, in a window `window` large at a pixel ratio of 2, with `holder` holding control
 * and the Bot's browser on a page of `shape`. Not opened full size yet.
 */
async function computerPanel(
  engine: string,
  window: Size,
  holder: "human" | "bot",
  shape: Size,
) {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: window,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error(error));
  const figtree = join(packageDir("@fontsource-variable/figtree"), "files");
  let styled = () => {};
  const ready = new Promise<void>((resolve) => {
    styled = resolve;
  });
  const screen = computer(engine, shape, ready);
  await page.routeWebSocket(/\/screen$/, (socket) => {
    void screen.serve(socket);
  });
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/view.js"></script></body></html>`,
      });
    if (path === "/view.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(figtree, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    const computerPath = `/api/v2/organizations/default/computers/${BOT}`;
    if (path === `${computerPath}/screenshot`)
      return route.fulfill({
        json: {
          base64: PIXEL,
          ...shape,
          capturedAt: new Date(0).toISOString(),
          url: BROWSER_STATE.tabs[0]?.url,
          title: "Welcome",
        },
      });
    if (path === computerPath)
      return route.fulfill({ json: { botId: BOT, state: "ready" } });
    if (path === `${computerPath}/control`)
      return route.fulfill({
        json: { holder, since: new Date(0).toISOString(), requested: false },
      });
    if (path === `${computerPath}/browser`)
      return route.fulfill({ json: BROWSER_STATE });
    return route.fulfill({ status: 404, json: { error: "not found" } });
  });
  await page.goto(`${ORIGIN}/`);
  await page
    .getByRole("button", { name: "Open the Bot's screen full size" })
    .waitFor();
  return { page, sent: screen.sent, styled, close: () => context.close() };
}

/** Open the Computer's screen full size, as a click on it does, and style the page as the app is styled. */
async function openFullSize(page: Page, styled: () => void) {
  await page
    .getByRole("button", { name: "Open the Bot's screen full size" })
    .click();
  await page
    .getByRole("dialog", { name: "The Bot's screen" })
    .locator("canvas")
    .waitFor({ state: "attached" });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  styled();
}

/** Where the full-size view's screen is drawn, and the browser window around it. */
function measured(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector(
      '[role="dialog"][aria-label="The Bot\'s screen"]',
    );
    const canvas = dialog?.querySelector("canvas");
    const frame = canvas?.closest("[class*='shadow-2xl']");
    const box = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      return rect
        ? {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            bottom: rect.bottom,
          }
        : null;
    };
    return {
      screen: box(canvas),
      window: box(frame),
      viewport: { width: window.innerWidth, height: window.innerHeight },
      connected: canvas?.getAttribute("data-connected") === "true",
      pixels: canvas?.width ?? 0,
    };
  });
}

/** Whether `check` comes true within `timeout`, asked every 50ms. */
async function settles(
  check: () => boolean | Promise<boolean>,
  timeout = 10_000,
): Promise<boolean> {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await check()) return true;
    await Bun.sleep(50);
  }
  return check();
}

/** Whether a frame has been drawn: the canvas holds more than its placeholder's pixels. */
async function drawn(page: Page): Promise<boolean> {
  return (await measured(page)).pixels > 300;
}

describe.skipIf(!asked)("A Bot's screen opened full size", () => {
  for (const engine of engines) {
    for (const holder of ["bot", "human"] as const) {
      test(`shows a page taller than it is wide whole, in a window shaped to it, ${holder === "bot" ? "while the Bot has control" : "while the person has control"}, in ${engine}`, async () => {
        const { page, styled, close } = await computerPanel(
          engine,
          SAMS_WINDOW,
          holder,
          TALL,
        );
        try {
          await openFullSize(page, styled);
          expect(await settles(() => drawn(page))).toBe(true);
          await still(page);
          const at = await measured(page);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `bot-screen-full-size-tall-${holder}-${engine}.png`,
              ),
            });
          }
          const screen = at.screen;
          const window = at.window;
          if (!screen || !window) throw new Error("no screen drawn");
          // Never a line: the window holds a page a person can work in.
          expect(window.width).toBeGreaterThanOrEqual(320);
          expect(screen.width).toBeGreaterThanOrEqual(300);
          // The whole page, at its own shape, inside the app's window.
          expect(screen.bottom).toBeLessThanOrEqual(at.viewport.height + 1);
          expect(
            Math.abs(screen.width / screen.height - TALL.width / TALL.height),
          ).toBeLessThan(0.02);
          // And the window is shaped to it: no blank band beside the page.
          expect(window.width - screen.width).toBeLessThanOrEqual(4);
        } finally {
          await close();
        }
      }, 60_000);
    }

    test(`still shows the usual wide page as large as the window allows, in ${engine}`, async () => {
      const { page, styled, close } = await computerPanel(
        engine,
        SAMS_WINDOW,
        "bot",
        WIDE,
      );
      try {
        await openFullSize(page, styled);
        expect(await settles(() => drawn(page))).toBe(true);
        await still(page);
        const at = await measured(page);
        const screen = at.screen;
        if (!screen) throw new Error("no screen drawn");
        expect(screen.width).toBeGreaterThanOrEqual(900);
        expect(screen.bottom).toBeLessThanOrEqual(at.viewport.height + 1);
        expect(
          Math.abs(screen.width / screen.height - WIDE.width / WIDE.height),
        ).toBeLessThan(0.02);
      } finally {
        await close();
      }
    }, 60_000);

    test(`pastes the clipboard's text into the Bot's page with the keyboard while the person has control, in ${engine}`, async () => {
      const { page, sent, styled, close } = await computerPanel(
        engine,
        { width: 1440, height: 900 },
        "human",
        WIDE,
      );
      try {
        // Not a real password: what a person copies from their password manager.
        const copied = "correct horse battery staple";
        if (engine === "chromium")
          await page
            .context()
            .grantPermissions(["clipboard-read", "clipboard-write"], {
              origin: ORIGIN,
            });
        // Put it on the clipboard with a press, which WebKit asks of a write, and check that this engine's keyboard
        // paste brings it into an ordinary text field: what the screen is held to below.
        await page.evaluate((text) => {
          const copy = document.createElement("button");
          copy.textContent = "Copy";
          copy.id = "copy";
          copy.style.cssText = "position:fixed;left:0;top:0;z-index:100";
          copy.addEventListener("click", () => {
            void navigator.clipboard.writeText(text).then(() => {
              copy.dataset.copied = "true";
            });
          });
          const field = document.createElement("textarea");
          field.id = "field";
          field.style.cssText = "position:fixed;left:80px;top:0;z-index:100";
          document.body.append(copy, field);
        }, copied);
        await page.click("#copy");
        await page.locator("#copy[data-copied='true']").waitFor();
        await page.focus("#field");
        await page.keyboard.press("ControlOrMeta+V");
        expect(
          await settles(
            async () => (await page.inputValue("#field")) === copied,
          ),
        ).toBe(true);
        await page.evaluate(() => {
          document.getElementById("copy")?.remove();
          document.getElementById("field")?.remove();
        });

        await openFullSize(page, styled);
        expect(await settles(() => drawn(page))).toBe(true);
        expect(
          await settles(async () => (await measured(page)).connected),
        ).toBe(true);
        // Click into the password field on the Bot's page, which puts the keyboard on the screen, and paste.
        const at = await measured(page);
        if (!at.screen) throw new Error("no screen drawn");
        await page.mouse.click(
          at.screen.left + at.screen.width / 2,
          at.screen.top + (at.screen.height * 150) / WIDE.height,
        );
        await page.keyboard.press("ControlOrMeta+V");
        expect(
          await settles(() =>
            sent.some(
              (message) => message.type === "text" && message.text === copied,
            ),
          ),
        ).toBe(true);
        // Once, and as text: never as the V key, which would type a "v" into the password.
        expect(sent.filter((message) => message.type === "text")).toHaveLength(
          1,
        );
        expect(
          sent.some(
            (message) =>
              message.type === "key" &&
              String(message.key).toLowerCase() === "v",
          ),
        ).toBe(false);
        // And the keyboard is back on the screen: the next key typed goes to the Bot's page.
        expect(
          await page.evaluate(() => document.activeElement?.localName ?? null),
        ).toBe("canvas");
        await page.keyboard.press("Enter");
        expect(
          await settles(() =>
            sent.some(
              (message) => message.type === "key" && message.key === "Enter",
            ),
          ),
        ).toBe(true);
      } finally {
        await close();
      }
    }, 60_000);
  }
});
