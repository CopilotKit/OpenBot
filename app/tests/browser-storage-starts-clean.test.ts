import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  lastingSessionStore,
  localStore,
  sessionStore,
} from "@openbot/shared/browser-storage";
import { refuseStorage, refuseStorageWrites } from "./refused-storage";

/**
 * EVERY TEST STARTS WITH A BROWSER THAT HOLDS NOTHING (tests/support/each-test-starts-clean.ts),
 * with no DOM and with one: nothing in `localStorage`, `sessionStorage` or cookies, nothing in the
 * memory shared/browser-storage.ts keeps in their place, and the window's own storage, not one an
 * earlier test refused.
 *
 * Each test finds all of it clean and leaves all of it changed, so whichever runs second, in either
 * order (the nightly shuffled run picks one), proves the first was put back. The memory was not:
 * app/tests/was-signed-in.test.ts read a sign-in an earlier test had remembered (seed 215851512).
 *
 *   bun test --seed=1 app/tests/browser-storage-starts-clean.test.ts
 *   bun test --seed=2 app/tests/browser-storage-starts-clean.test.ts
 */

const KEY = "openbot-left-by-a-test";

describe("with no DOM, where storage is memory", () => {
  function findsCleanThenLeavesItChanged() {
    expect(typeof window).toBe("undefined");
    expect(localStore().getItem(KEY)).toBeNull();
    expect(sessionStore().getItem(KEY)).toBeNull();
    expect(localStore().length).toBe(0);
    localStore().setItem(KEY, "1");
    sessionStore().setItem(KEY, "1");
  }
  test("a test finds nothing kept, and keeps something", () => {
    findsCleanThenLeavesItChanged();
  });
  test("and so does the next, whatever the one before it kept", () => {
    findsCleanThenLeavesItChanged();
  });
});

describe("with a DOM", () => {
  beforeAll(() => {
    GlobalRegistrator.register({ url: "http://127.0.0.1/" });
  });
  afterAll(async () => {
    await GlobalRegistrator.unregister();
  });

  function findsCleanThenLeavesItChanged(leave: () => void) {
    // The window's own storage, readable, and empty.
    expect(() => window.localStorage).not.toThrow();
    expect(window.localStorage).toBeInstanceOf(window.Storage);
    expect(lastingSessionStore()).toBe(window.sessionStorage);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
    localStore().setItem(KEY, "1");
    sessionStore().setItem(KEY, "1");
    // biome-ignore lint/suspicious/noDocumentCookie: a cookie left for the next test to not find.
    document.cookie = `${KEY}=1; path=/`;
    leave();

    // Refused, the app keeps memory instead: empty too, then left holding something.
    refuseStorage("localStorage", "Chrome");
    refuseStorage("sessionStorage", "a web view with none");
    expect(localStore().getItem(KEY)).toBeNull();
    expect(sessionStore().getItem(KEY)).toBeNull();
    localStore().setItem(KEY, "1");
    sessionStore().setItem(KEY, "1");
  }

  test("a test finds the browser holding nothing, and leaves it holding things and refused", () => {
    findsCleanThenLeavesItChanged(() => {
      refuseStorageWrites("localStorage");
      expect(() => window.localStorage.setItem(KEY, "2")).toThrow();
      expect(window.localStorage.getItem(KEY)).toBe("1");
    });
  });
  test("and so does the next, whatever the one before it left", () => {
    findsCleanThenLeavesItChanged(() => {
      refuseStorage("sessionStorage", "Safari and Firefox");
      expect(() => window.sessionStorage).toThrow();
    });
  });
});

test("refusing storage with no window fails the test, rather than proving nothing", () => {
  expect(typeof window).toBe("undefined");
  expect(() => refuseStorage("localStorage", "Chrome")).toThrow(
    /no window here/,
  );
  expect(() => refuseStorageWrites("sessionStorage")).toThrow(/no window here/);
});
