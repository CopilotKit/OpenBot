import { createRequire } from "node:module";
import type {
  Browser,
  BrowserContext,
  BrowserType,
  Page,
} from "playwright-core";

/**
 * WebKit tests on a Mac must not film a window, because WindowServer keeps every picture.
 *
 * While every display is asleep, each picture of a window taken through WindowServer
 * (CGWindowListCreateImage) makes WindowServer keep the IOSurfaces the window was drawn in, until a
 * display wakes. Playwright's WebKit films a page that way about 25 times a second for a trace's
 * screenshots, a video (recordVideo) and page.screencast, so one test run with the display asleep
 * leaves thousands behind; at its limit WindowServer aborts and logs the person out, ending every
 * session they had. That is what crashed David's Mac on Dec 6 and twice on Dec 7, 2026. A plain
 * page.screenshot() is drawn by the page itself and keeps nothing.
 *
 * The cause is in macOS (Apple FB25101947), and Playwright closed microsoft/playwright#43066 with no
 * fix: its maintainers advise keeping the display awake for the run (`caffeinate -d -i`). block/buzz-app
 * #1071 and processone/fluux-messenger#1917 turn WebKit's trace screenshots off on a Mac outside CI.
 * Both are done here, for every `bun test` run, through the preload in webkit-guard-preload.ts:
 * WebKit refuses to film a window, and the display stays awake while WebKit runs. CI runs on Linux,
 * where none of this applies, and is left exactly as it was.
 */
export const WINDOW_SERVER_ISSUE =
  "https://github.com/microsoft/playwright/issues/43066";

/** A Mac outside CI: where WindowServer keeps what WebKit films. */
export function windowServerKeepsSurfaces(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): boolean {
  return platform === "darwin" && !env.CI;
}

function refused(what: string): Error {
  return new Error(
    [
      `${what} on this Mac. Playwright's WebKit films a window through macOS WindowServer about 25 times a second, and while the display sleeps WindowServer keeps every frame until it runs out and logs you out, ending every session (${WINDOW_SERVER_ISSUE}).`,
      "Leave it out on a Mac: page.screenshot() is safe, and so are trace snapshots without screenshots. CI runs WebKit on Linux with all of it.",
    ].join("\n"),
  );
}

const GUARDED = Symbol.for("openbot.webkitWindowServerGuard");

export function isWebkitGuarded(browserType: unknown): boolean {
  return (
    typeof browserType === "object" &&
    browserType !== null &&
    GUARDED in browserType
  );
}

type Spawn = (command: string[]) => void;

function spawnDetached(command: string[]): void {
  Bun.spawn(command, { stdio: ["ignore", "ignore", "ignore"] }).unref();
}

function refuseVideo(options: { recordVideo?: unknown } | undefined): void {
  if (options?.recordVideo) throw refused("WebKit cannot record a video");
}

function guardPage(page: Page): void {
  page.screencast.start = async () => {
    throw refused("WebKit cannot film a page");
  };
}

function guardContext(context: BrowserContext): BrowserContext {
  const start = context.tracing.start.bind(context.tracing);
  context.tracing.start = async (options = {}) => {
    if (options.screenshots)
      throw refused("WebKit cannot take a trace's screenshots");
    return start(options);
  };
  for (const page of context.pages()) guardPage(page);
  context.on("page", guardPage);
  return context;
}

function guardBrowser(browser: Browser): Browser {
  // Browser.newPage creates its context through this.newContext, so this covers both.
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options = {}) => {
    refuseVideo(options);
    return guardContext(await newContext(options));
  };
  return browser;
}

/**
 * Make `webkit` refuse to film a window: a video, a trace's screenshots or page.screencast, from
 * any browser or context it starts. From its first start until this process ends, the display is
 * kept awake (`caffeinate -d -i -w <pid>`), after waking it if it already slept (`caffeinate -u`).
 */
export function guardWebkit(
  webkit: BrowserType,
  {
    spawn = spawnDetached,
    pid = process.pid,
  }: { spawn?: Spawn; pid?: number } = {},
): void {
  if (isWebkitGuarded(webkit)) return;
  Object.defineProperty(webkit, GUARDED, { value: true });
  let awake = false;
  const keepAwake = () => {
    if (awake) return;
    awake = true;
    spawn(["caffeinate", "-u", "-t", "5"]);
    spawn(["caffeinate", "-d", "-i", "-w", String(pid)]);
  };
  const launch = webkit.launch.bind(webkit);
  webkit.launch = async (options) => {
    keepAwake();
    return guardBrowser(await launch(options));
  };
  const connect = webkit.connect.bind(webkit) as (
    ...args: unknown[]
  ) => Promise<Browser>;
  webkit.connect = (async (...args: unknown[]) => {
    keepAwake();
    return guardBrowser(await connect(...args));
  }) as BrowserType["connect"];
  const launchPersistentContext = webkit.launchPersistentContext.bind(webkit);
  webkit.launchPersistentContext = async (userDataDir, options = {}) => {
    refuseVideo(options);
    keepAwake();
    return guardContext(await launchPersistentContext(userDataDir, options));
  };
}

/**
 * Guard playwright-core's WebKit for this process, on a Mac outside CI and where playwright-core is
 * installed (the desktop's release jobs install only desktop/, without it). Returns whether it did.
 */
export async function installWebkitGuard(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): Promise<boolean> {
  if (!windowServerKeepsSurfaces(env, platform)) return false;
  try {
    createRequire(import.meta.url).resolve("playwright-core");
  } catch (error) {
    if ((error as { code?: string }).code === "MODULE_NOT_FOUND") return false;
    throw error;
  }
  const { webkit } = await import("playwright-core");
  guardWebkit(webkit);
  return true;
}
