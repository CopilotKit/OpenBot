import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { signOutMutationOptions } from "../src/lib/auth/mutations";
import { configureEmbed, resetEmbedForTests } from "../src/lib/embed/config";

// The embedded address is worked out from the page's own origin, so the page has to have one.
beforeAll(() => GlobalRegistrator.register({ url: "https://app.example.com" }));
afterAll(() => GlobalRegistrator.unregister());

const realFetch = globalThis.fetch;

function answerWith(respond: () => Response | Promise<Response>) {
  globalThis.fetch = Object.assign(async () => respond(), {
    preconnect: realFetch.preconnect,
  }) as typeof fetch;
}

function signOut() {
  const { mutationFn } = signOutMutationOptions(new QueryClient());
  return (mutationFn as () => Promise<unknown>)();
}

function embed(onSignedOut: () => void) {
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "assertion",
    onSignedOut,
  });
}

beforeEach(() => {
  resetEmbedForTests();
  answerWith(() => Response.json({ success: true }));
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetEmbedForTests();
});

describe("telling the host app about a sign-out", () => {
  test("embedded, onSignedOut is called once after the sign-out", async () => {
    let calls = 0;
    embed(() => void calls++);
    await signOut();
    expect(calls).toBe(1);
  });

  test("not embedded, nothing is called and the sign-out still finishes", async () => {
    await expect(signOut()).resolves.toEqual({ leaving: false });
  });

  test("a failed sign-out does not call it", async () => {
    let calls = 0;
    embed(() => void calls++);
    answerWith(() => {
      throw new Error("offline");
    });
    await expect(signOut()).rejects.toThrow();
    expect(calls).toBe(0);
  });

  test("a throw from onSignedOut is ignored", async () => {
    embed(() => {
      throw new Error("host failed");
    });
    await expect(signOut()).resolves.toEqual({ leaving: false });
  });
});
