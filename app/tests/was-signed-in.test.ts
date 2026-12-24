import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { signOutMutationOptions } from "../src/lib/auth/mutations";
import {
  forgetSignedIn,
  rememberSignedIn,
  wasSignedIn,
} from "../src/lib/auth/was-signed-in";
import { refuseStorage, refuseStorageWrites } from "./refused-storage";

/**
 * Only somebody signed in last time gets the app frame while the sign-in checks run, so what is
 * kept in this browser must read as "never signed in" whenever it cannot be trusted.
 *
 * Kept in the browser's own `localStorage`, a real one (happy-dom's), which every test finds empty
 * (tests/support/each-test-starts-clean.ts).
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1/" });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

describe("whether somebody was signed in last time", () => {
  test("is true once remembered, in the browser's own storage", () => {
    rememberSignedIn();
    expect(wasSignedIn()).toBe(true);
    expect(window.localStorage.getItem("openbot-was-signed-in")).toBe("1");
  });

  test("is false once forgotten", () => {
    rememberSignedIn();
    forgetSignedIn();
    expect(wasSignedIn()).toBe(false);
  });

  test("is false when nothing is stored", () => {
    expect(wasSignedIn()).toBe(false);
  });

  for (const how of [
    "Chrome",
    "Safari and Firefox",
    "a web view with none",
  ] as const)
    test(`is false, without throwing, when storage is refused as ${how} refuses it`, () => {
      rememberSignedIn();
      refuseStorage("localStorage", how);
      expect(wasSignedIn()).toBe(false);
    });

  test("remembering and forgetting do not throw when storage refuses writes", () => {
    refuseStorageWrites("localStorage");
    expect(() => rememberSignedIn()).not.toThrow();
    expect(wasSignedIn()).toBe(false);
    expect(() => forgetSignedIn()).not.toThrow();
  });

  test("sign-out forgets", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async () => Response.json({ success: true }),
      { preconnect: realFetch.preconnect },
    ) as typeof fetch;
    try {
      rememberSignedIn();
      const { mutationFn } = signOutMutationOptions(new QueryClient());
      // The sign-out takes no variables, so the call is made as the app makes it, with none.
      await (mutationFn as () => Promise<unknown>)();
      expect(wasSignedIn()).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
