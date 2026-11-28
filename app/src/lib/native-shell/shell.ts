/**
 * OpenBot inside its phone app: the web app loaded in a native shell (a WKWebView on iOS, a
 * WebView on Android) that draws its own tab bar (Conversations, Home, Bots) and its own sign-in
 * screen around the page. In the shell the page draws no sidebar and no sign-in of its own, and
 * tells the shell where it is (`bridge.ts`).
 *
 * How the page knows, in this order:
 *
 * 1. `window.__OPENBOT_NATIVE_SHELL__`, which the shell injects before the page's first script:
 *    `{ platform: "ios" | "android", version, bridge: 1 }`.
 * 2. The user agent, which the shell ends with `OpenBotShell-iOS/0.1` (or `OpenBotShell-Android/…`).
 * 3. For testing, `?native-shell=ios`, remembered for the tab in sessionStorage, so a desktop browser
 *    or Playwright can open the shell's layout. The platform it reports is "test". Only in a
 *    development build or on a development host (`developmentHost`): elsewhere a link carrying it
 *    would leave a person with the shell's layout and no shell, signed out with no way to sign in or
 *    signed in with no navigation, until the tab closed. `?native-shell=off` forgets it anywhere, so
 *    a tab that kept it from before can be freed.
 *
 * The injected object's `navigation: "web"` (or `?native-shell=ios-web`) asks for the web app's own
 * navigation in place of the app's tab bar (`ShellNavigation`).
 *
 * index.html's inline script runs the same detection before the first paint and marks
 * `<html data-native-shell="…">` for the styles (and `data-native-shell-navigation="web"` with the
 * web navigation), and widens the viewport to the whole web view (`viewport-fit=cover`) only there. `app/tests/native-shell.test.ts` holds the two to one answer.
 */

/** Which shell: its own platform, or "test" for the query-parameter override. */
export type NativeShellPlatform = "ios" | "android" | "test";

/**
 * Who navigates. "native": the app's tab bar, with the web app's tab stacks, Back and the sidebar's
 * panels as tab roots, and no sidebar (the default). "web": no tab bar; the web app keeps its own
 * layout and navigation exactly as a phone's browser gets it (its sidebar drawer, its history), and
 * only what is about being inside the app stays on (the bridge, sign-in, no web push, fields that iOS
 * does not zoom into, the keyboard).
 */
export type ShellNavigation = "native" | "web";

export type NativeShell = {
  platform: NativeShellPlatform;
  navigation: ShellNavigation;
};

/** What the shell injects at document start. */
export type InjectedNativeShell = {
  platform: "ios" | "android";
  version: string;
  bridge: 1;
  /** Who navigates: the app's tab bar ("native", or absent) or the web app itself ("web"). */
  navigation?: ShellNavigation;
};

declare global {
  interface Window {
    __OPENBOT_NATIVE_SHELL__?: InjectedNativeShell;
  }
}

/** The query parameter that turns the shell's layout on for a tab (`ios`), or off (`off`). */
export const NATIVE_SHELL_PARAM = "native-shell";
/** Where the tab remembers it. */
export const NATIVE_SHELL_STORAGE_KEY = "openbot-native-shell";
/** The mark on `<html>`, as `dataset.nativeShell`, read by the styles as `[data-native-shell]`. */
export const NATIVE_SHELL_ATTRIBUTE = "data-native-shell";

/** The user agent's mark: `OpenBotShell-iOS/0.1`. */
const USER_AGENT_MARK = /OpenBotShell-(\w+)/;

/**
 * Where the testing override counts: a machine's own addresses and the names kept for development
 * (`.localhost`, `.test`), where the phone apps' UI tests, the workbench and the screenshot scripts
 * open the app. index.html asks the same.
 */
export function developmentHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1" ||
    host.endsWith(".localhost") ||
    host.endsWith(".test")
  );
}

/** What detection reads, so a test can hand it anything. */
export type NativeShellEnvironment = {
  injected: unknown;
  userAgent: string;
  search: string;
  /** The page's host name: the testing override counts only on a development host. */
  hostname: string;
  /** A development build, where the override counts on any host. */
  dev?: boolean;
  /** The tab's sessionStorage, or null where it can't be read. */
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
};

/** The testing override's values: the tab bar's layout, and with `-web` the web app's own. */
const ASKED_NATIVE = new Set(["ios", "android", "test"]);
const ASKED_WEB = new Set(["ios-web", "android-web", "test-web"]);

/**
 * Applies `?native-shell=` to the tab's memory: `ios` (or `android`, `test`) remembers it, `ios-web`
 * (or `android-web`, `test-web`) remembers it with the web app's own navigation, `off` forgets it.
 * Then answers which shell this page is in, or null in a plain browser.
 */
export function detectNativeShell(
  environment: NativeShellEnvironment,
): NativeShell | null {
  const { injected, userAgent, search, storage } = environment;
  const overridable =
    environment.dev === true || developmentHost(environment.hostname);
  const param = new URLSearchParams(search).get(NATIVE_SHELL_PARAM);
  // "off" is honoured anywhere; turning the override on only where it may count.
  const asked = param === "off" || overridable ? param : null;
  try {
    if (asked === "off") storage?.removeItem(NATIVE_SHELL_STORAGE_KEY);
    else if (asked && ASKED_NATIVE.has(asked))
      storage?.setItem(NATIVE_SHELL_STORAGE_KEY, "test");
    else if (asked && ASKED_WEB.has(asked))
      storage?.setItem(NATIVE_SHELL_STORAGE_KEY, "test-web");
  } catch {
    // Storage refused: the override lasts for this page only.
  }
  if (
    typeof injected === "object" &&
    injected !== null &&
    "platform" in injected &&
    (injected.platform === "ios" || injected.platform === "android")
  )
    return {
      platform: injected.platform,
      navigation:
        "navigation" in injected && injected.navigation === "web"
          ? "web"
          : "native",
    };
  const mark = USER_AGENT_MARK.exec(userAgent);
  if (mark)
    return {
      platform: mark[1].toLowerCase() === "android" ? "android" : "ios",
      navigation: "native",
    };
  if (asked && ASKED_NATIVE.has(asked))
    return { platform: "test", navigation: "native" };
  if (asked && ASKED_WEB.has(asked))
    return { platform: "test", navigation: "web" };
  if (asked === "off" || !overridable) return null;
  try {
    const remembered = storage?.getItem(NATIVE_SHELL_STORAGE_KEY);
    return remembered === "test"
      ? { platform: "test", navigation: "native" }
      : remembered === "test-web"
        ? { platform: "test", navigation: "web" }
        : null;
  } catch {
    return null;
  }
}

function pageStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** This page's environment. */
function pageEnvironment(): NativeShellEnvironment {
  return {
    injected: window.__OPENBOT_NATIVE_SHELL__,
    userAgent: navigator.userAgent,
    search: window.location.search,
    hostname: window.location.hostname,
    // A boolean under Vite, a string where another build (the Recorder) types the env, and no
    // `import.meta.env` at all where the app is bundled without Vite (the real-browser tests):
    // absent is not a development build.
    dev: String(import.meta.env?.DEV) === "true",
    storage: pageStorage(),
  };
}

let detected: NativeShell | null | undefined;

/**
 * The native shell this page is in, or null in a browser, OpenBot Desktop included. Worked out once,
 * on the first call, and the same answer after: a page does not move into or out of a shell.
 */
export function nativeShell(): NativeShell | null {
  if (detected === undefined) {
    detected =
      typeof window === "undefined"
        ? null
        : detectNativeShell(pageEnvironment());
  }
  return detected;
}

/**
 * Whether the app's tab bar navigates: inside the native shell with its default navigation. What
 * replaces the web app's own navigation and layout (no sidebar, tab stacks, Back, the panels as tab
 * roots, the shell's sizes) asks this; what is about being inside the app at all asks `nativeShell()`.
 */
export function nativeNavigation(): boolean {
  return nativeShell()?.navigation === "native";
}

/** For tests: forget the answer, so the next call works it out again. */
export function forgetNativeShellForTests(): void {
  detected = undefined;
}

/**
 * Marks `<html>` for the styles, as index.html's inline script already did before the first paint.
 * Again here for a page whose script could not run it; idempotent.
 */
export function markNativeShell(root: HTMLElement = document.documentElement) {
  const shell = nativeShell();
  if (!shell) return;
  root.dataset.nativeShell = shell.platform;
  if (shell.navigation === "web") root.dataset.nativeShellNavigation = "web";
}
