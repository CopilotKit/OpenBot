import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  installStorageFallback,
  lastingSessionStore,
  localStore,
  sessionStore,
} from "@openbot/shared/browser-storage";
import { type Refusal, refuseStorage } from "./refused-storage";

/**
 * STORAGE THE BROWSER REFUSES IS MEMORY, AND THE APP GOES ON.
 *
 * A browser that blocks site data throws as `localStorage` or `sessionStorage` is read, with these
 * exact words in Chrome (OpenBot Cloud's sign-in page, 1.2.22, PostHog) and "The operation is
 * insecure." in Firefox and Safari; some WebKit web views give `null`. Every case here is one of
 * those, put on `window` the way the browser has it (./refused-storage.ts). After each test the window
 * has its own storage back (tests/support/each-test-starts-clean.ts).
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

describe("the browser's storage, or memory where it is refused", () => {
  test("where the browser allows it, it is the browser's own", () => {
    localStore().setItem("openbot-probe", "kept");
    expect(window.localStorage.getItem("openbot-probe")).toBe("kept");
    window.localStorage.removeItem("openbot-probe");
    expect(lastingSessionStore()).toBe(window.sessionStorage);
  });

  for (const how of [
    "Chrome",
    "Safari and Firefox",
    "a web view with none",
  ] satisfies Refusal[])
    test(`refused as ${how} refuses it: reads and writes work for this page, and nothing throws`, () => {
      refuseStorage("localStorage", how);
      refuseStorage("sessionStorage", how);
      expect(() => localStore().getItem("openbot-theme")).not.toThrow();
      localStore().setItem("openbot-theme", "dark");
      expect(localStore().getItem("openbot-theme")).toBe("dark");
      expect(Object.keys(localStore())).toContain("openbot-theme");
      sessionStore().setItem("openbot-trail", "[]");
      expect(sessionStore().getItem("openbot-trail")).toBe("[]");
      // A guard that must outlive a reload is told there is nothing that does.
      expect(lastingSessionStore()).toBeNull();
    });

  test("installed first, a library that reads window.localStorage itself meets memory too", () => {
    refuseStorage("localStorage", "Chrome");
    refuseStorage("sessionStorage", "Chrome");
    installStorageFallback();
    expect(() => window.localStorage.setItem("library", "1")).not.toThrow();
    expect(window.localStorage.getItem("library")).toBe("1");
    expect(localStore().getItem("library")).toBe("1");
    // Still not taken for storage that outlives the page.
    expect(lastingSessionStore()).toBeNull();
  });
});
