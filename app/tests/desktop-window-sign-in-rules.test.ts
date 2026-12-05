import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { desktopLacksCommand } from "@/lib/desktop/queries";
import {
  desktopSaid,
  inDesktopCookieMode,
  startsWindowSignIn,
} from "@/lib/desktop/window-sign-in";

/**
 * The rules OpenBot Desktop's window signs in by, against what it really meets: the addresses a
 * window loads, and Tauri's own words for a command a desktop app doesn't have. The screens
 * themselves are in desktop-window-sign-in.test.tsx, in a real browser.
 */

const TAURI = {
  transformCallback: () => 0,
  invoke: async () => null,
};

function windowAt(url: string, inDesktop: boolean) {
  GlobalRegistrator.register({ url });
  if (inDesktop)
    (
      window as unknown as { __TAURI_INTERNALS__: unknown }
    ).__TAURI_INTERNALS__ = TAURI;
}

afterEach(async () => {
  if (!GlobalRegistrator.isRegistered) return;
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown })
    .__TAURI_INTERNALS__;
  await GlobalRegistrator.unregister();
});

describe("cookie mode is Desktop's window on the OpenBot's own address", () => {
  for (const url of [
    "https://my.open.bot/",
    "https://openbot.example.com/channel/c_1",
    "http://192.168.1.20:3000/",
    "http://openbot.local/",
  ])
    test(`${url} in Desktop`, () => {
      windowAt(url, true);
      expect(inDesktopCookieMode()).toBe(true);
    });

  for (const url of [
    "http://127.0.0.1:51234/",
    "http://127.0.0.2:3000/",
    "http://localhost:3000/",
    "http://openbot.localhost/",
    "http://[::1]:3000/",
  ])
    test(`${url}, the relay or an OpenBot on this computer, is not`, () => {
      windowAt(url, true);
      expect(inDesktopCookieMode()).toBe(false);
    });

  test("a browser at my.open.bot is not", () => {
    windowAt("https://my.open.bot/", false);
    expect(inDesktopCookieMode()).toBe(false);
  });
});

describe("the sign-in screen opens as a page only Desktop's window sign-in", () => {
  test("its exact path, with its query", () => {
    expect(
      startsWindowSignIn(
        "/api/auth/window/sign-in?code_challenge=abc&state=s1&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2Fcallback",
      ),
    ).toBe(true);
    expect(startsWindowSignIn("/api/auth/window/sign-in")).toBe(true);
  });

  test("nothing else of the server's, and no other origin", () => {
    for (const next of [
      "/api/auth/window/session",
      "/api/auth/window/sign-in/../../hosted/sign-out",
      "/api/auth/window/sign-inx",
      "/api/v2/organizations/default/deployment",
      "/channel/c_1",
      "//evil.test/api/auth/window/sign-in",
      "https://evil.test/api/auth/window/sign-in",
    ])
      expect(startsWindowSignIn(next)).toBe(false);
  });
});

describe("what Desktop says when a sign-in in the browser didn't go through", () => {
  test("the sentence, without the kind before it", () => {
    expect(
      desktopSaid(
        "sign-in-cancelled: The sign-in was closed before it finished. Sign in again to keep going.",
      ),
    ).toBe(
      "The sign-in was closed before it finished. Sign in again to keep going.",
    );
    expect(desktopSaid("busy: OpenBot is busy. Try again in a moment.")).toBe(
      "OpenBot is busy. Try again in a moment.",
    );
    expect(desktopSaid(new Error("unreachable: Couldn't reach OpenBot."))).toBe(
      "Couldn't reach OpenBot.",
    );
  });

  test("a sentence with no kind as it is, and nothing as nothing", () => {
    expect(desktopSaid("Couldn't open your browser.")).toBe(
      "Couldn't open your browser.",
    );
    expect(desktopSaid(undefined)).toBe("");
    expect(desktopSaid({})).toBe("");
  });
});

describe("a desktop app from before the command", () => {
  test("is told by Tauri's own refusals", () => {
    for (const said of [
      "openbot-desktop.sign_in_with_browser not allowed. Command not found",
      "Command sign_in_with_browser not found",
      "plugin openbot-desktop not found",
      "Command sign_in_with_browser not allowed by ACL",
      "openbot-desktop.sign_in_with_browser not allowed. Permissions associated with this command: openbot-desktop:allow-sign-in-with-browser",
      new Error("Command sign_in_with_browser not found"),
    ])
      expect(desktopLacksCommand(said)).toBe(true);
  });

  test("never by the command's own answer", () => {
    for (const said of [
      "Couldn't open your browser.",
      "sign-in already in progress",
      "the address isn't allowed to sign in this window",
      null,
      undefined,
      {},
    ])
      expect(desktopLacksCommand(said)).toBe(false);
  });
});
