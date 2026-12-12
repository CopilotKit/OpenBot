import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { desktopPageScripts } from "./windowPageScripts";

/**
 * A click on a link in the Desktop window, by the platform's keys, with the scripts the window
 * really runs in OpenBot's page (windowPageScripts.ts).
 *
 * Craig, OpenBot Desktop 1.2.16 on a Mac, connected to OpenBot Cloud: Control-clicking a
 * conversation in the list (a Mac's right-click) showed its menu with Delete, and also opened Chrome
 * at the relay's address, http://127.0.0.1:53429/channel/channel_<id>, which said "This relay is
 * for the OpenBot window." Tauri's opener script read Control as "open in a new tab", the Windows
 * rule, and sent the window's own page to the system browser.
 *
 * Every case: a Mac's Control-click opens nothing; OpenBot's own page never goes to the system
 * browser, whatever the keys; a site outside OpenBot asked for in a new tab goes to the window's
 * guard (a navigation it hands to the browser), by the platform's own new-tab keys.
 */

const RELAY = "http://127.0.0.1:53429";
const ROW = `${RELAY}/channel/channel_8f2c`;

type Page = Window & {
  __openbotNavigate?: (to: string) => void;
  __openbotOutsideLinks?: boolean;
  __TAURI_INTERNALS__?: { invoke: (command: string, args: unknown) => unknown };
};

/** What left the window: the system browser by the opener, and navigations for the guard. */
type Left = { browser: string[]; guard: string[] };

/** A fresh window on `url`, on a Mac or Windows, with the window's own scripts in it. */
function windowOn(
  url: string,
  platform: "MacIntel" | "Win32",
  connected: boolean,
): Left {
  // A click the scripts leave alone is the webview's to follow; here it goes nowhere.
  GlobalRegistrator.register({
    url,
    settings: {
      navigation: {
        disableMainFrameNavigation: true,
        disableChildPageNavigation: true,
      },
    },
  });
  Object.defineProperty(navigator, "platform", {
    value: platform,
    configurable: true,
  });
  const left: Left = { browser: [], guard: [] };
  const page = window as Page;
  page.__TAURI_INTERNALS__ = {
    invoke: (command, args) => {
      if (command === "plugin:opener|open_url")
        left.browser.push(String((args as { url: unknown }).url));
      return Promise.resolve(null);
    },
  };
  page.__openbotNavigate = (to) => left.guard.push(to);
  // The registrator's window is the test's global object, which outlives it: a new page starts
  // without the last one's shim.
  page.__openbotOutsideLinks = false;
  for (const script of desktopPageScripts({ connected })) {
    // biome-ignore lint/security/noGlobalEval: the window evaluates these in the page's global scope; the test must run them the same way.
    globalThis.eval(script);
  }
  return left;
}

afterEach(async () => {
  await GlobalRegistrator.unregister();
});

function link(href: string, target?: string): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.href = href;
  if (target) anchor.target = target;
  anchor.textContent = "Q4 pipeline review";
  document.body.append(anchor);
  return anchor;
}

type Keys = Pick<MouseEventInit, "ctrlKey" | "metaKey" | "shiftKey">;

/** A primary click with these keys, as WKWebView and WebView2 send it; whether it was cancelled. */
function click(anchor: HTMLAnchorElement, keys: Keys = {}): boolean {
  const event = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    button: 0,
    ...keys,
  });
  anchor.dispatchEvent(event);
  return event.defaultPrevented;
}

test("on a Mac, Control-clicking a conversation's row in the relay's page opens nothing", () => {
  const left = windowOn(`${RELAY}/channel/channel_1`, "MacIntel", true);
  const row = link(ROW);
  // WKWebView's order for a Control-click: the menu, then a click with Control held.
  row.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
  );
  expect(click(row, { ctrlKey: true })).toBe(true);
  expect(left).toEqual({ browser: [], guard: [] });
});

test("on a Mac, a Control-click on a link to another site opens nothing either", () => {
  const left = windowOn(`${RELAY}/channel/channel_1`, "MacIntel", true);
  expect(click(link("https://www.hubspot.com/"), { ctrlKey: true })).toBe(true);
  expect(
    click(link("https://www.hubspot.com/", "_blank"), { ctrlKey: true }),
  ).toBe(true);
  expect(left).toEqual({ browser: [], guard: [] });
});

for (const [platform, keys] of [
  ["MacIntel", [{ metaKey: true }, { shiftKey: true }, {}]],
  ["Win32", [{ ctrlKey: true }, { shiftKey: true }, {}]],
] as const)
  for (const connected of [true, false])
    test(`on ${platform}, ${connected ? "through the relay" : "on this computer"}, OpenBot's own page asked for in a new tab never goes to the system browser`, () => {
      const here = connected ? RELAY : "http://127.0.0.1:3010";
      const left = windowOn(`${here}/channel/channel_1`, platform, connected);
      for (const pressed of keys) {
        // A row (no target) with the platform's new-tab keys, and a link meant for a new tab.
        click(link(`${here}/channel/channel_8f2c`), pressed);
        click(link(`${here}/bots`, "_blank"), pressed);
      }
      expect(left).toEqual({ browser: [], guard: [] });
    });

for (const [platform, newTab] of [
  ["MacIntel", { metaKey: true }],
  ["Win32", { ctrlKey: true }],
] as const)
  test(`on ${platform}, a site outside OpenBot asked for in a new tab goes to the window's guard`, () => {
    const left = windowOn(`${RELAY}/channel/channel_1`, platform, true);
    expect(click(link("https://docs.open.bot/bots"), newTab)).toBe(true);
    expect(click(link("https://docs.open.bot/apps"), { shiftKey: true })).toBe(
      true,
    );
    // A plain click on a link with no target is the page's to follow, as it always was.
    expect(click(link("https://docs.open.bot/plain"))).toBe(false);
    expect(left).toEqual({
      browser: [],
      guard: ["https://docs.open.bot/bots", "https://docs.open.bot/apps"],
    });
  });

test("a mail link meant for a new tab opens in the mail app", () => {
  const left = windowOn(`${RELAY}/settings`, "MacIntel", true);
  expect(click(link("mailto:support@open.bot", "_blank"))).toBe(true);
  expect(left).toEqual({ browser: ["mailto:support@open.bot"], guard: [] });
});

/**
 * PostHog, Nov 25 to Dec 12 2026: "Command plugin:shell|open not allowed by ACL", 186 times. Tauri's
 * link scripts asked the system to open a link and dropped the answer: the refusal was a promise
 * nobody handled, and the link did nothing. The shim waits for the answer and tells the page.
 */
for (const [href, said] of [
  [
    "mailto:support@open.bot",
    "Command plugin:opener|open_url not allowed by ACL",
  ],
  ["http://127.0.0.1:3011/settings", "Failed to open URL"],
] as const)
  test(`a link the system won't open (${href.split(":")[0]}) is said to the page, never left unhandled`, async () => {
    windowOn("http://127.0.0.1:3010/channel/c1", "MacIntel", false);
    const page = window as Page;
    // Tauri hands the page a refusal as a string, never an Error.
    page.__TAURI_INTERNALS__ = { invoke: () => Promise.reject(said) };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const told: unknown[] = [];
    window.addEventListener("openbot:link-not-opened", (event) => {
      told.push((event as CustomEvent).detail);
      event.preventDefault();
    });
    try {
      expect(click(link(href, "_blank"))).toBe(true);
      await new Promise((settled) => setTimeout(settled, 10));
      expect(told).toEqual([{ url: href, said }]);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

test("on this computer's OpenBot, another address on this computer in a new tab opens in the browser", () => {
  // The window's guard keeps every address on this computer in the window, so the shim hands it
  // to the browser itself, as the opener plugin's script did before.
  const left = windowOn("http://127.0.0.1:3010/channel/c1", "Win32", false);
  expect(click(link("http://127.0.0.1:3011/settings", "_blank"))).toBe(true);
  expect(left).toEqual({
    browser: ["http://127.0.0.1:3011/settings"],
    guard: [],
  });
});

test("a click the page already took is left to the page", () => {
  const left = windowOn(`${RELAY}/channel/channel_1`, "Win32", true);
  const artifact = link("https://artifacts.open.bot/9ZcusAQXh1O5TAE11sM24w");
  artifact.target = "_blank";
  // The app opens a Bot's link to the person's own artifact beside the conversation itself.
  artifact.addEventListener("click", (event) => event.preventDefault());
  click(artifact);
  expect(left).toEqual({ browser: [], guard: [] });
});
