import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

beforeAll(() =>
  GlobalRegistrator.register({ url: "https://app.example.com/" }),
);
afterAll(() => GlobalRegistrator.unregister());

const realFetch = globalThis.fetch;
afterEach(async () => {
  globalThis.fetch = realFetch;
  const { resetEmbedForTests } = await import("../src/lib/embed/config");
  resetEmbedForTests();
});

async function sessionRequest() {
  const seen: { url: string; credentials?: RequestCredentials }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: input instanceof Request ? input.url : String(input),
      credentials: init?.credentials,
    });
    return new Response("null", {
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const { authClient } = await import("../src/lib/auth/client");
  await authClient.getSession();
  return seen[0];
}

test("embedded, sign-in requests go to the configured API address", async () => {
  const { configureEmbed } = await import("../src/lib/embed/config");
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "a",
  });
  const seen = await sessionRequest();
  expect(seen.url).toBe("https://openbot.example.com/api/auth/get-session");
  expect(seen.credentials).toBe("include");
});

test("standalone, they stay on the page origin", async () => {
  const seen = await sessionRequest();
  expect(seen.url).toBe("https://app.example.com/api/auth/get-session");
  expect(seen.credentials).toBe("include");
});

test("embedded on an opaque page origin, a relative API address reaches the API address and nothing throws", async () => {
  const { configureEmbed } = await import("../src/lib/embed/config");
  const { toApiAddress } = await import("../src/lib/auth/client");
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "a",
  });
  const originBefore = window.location.origin;
  const realOrigin = Object.getOwnPropertyDescriptor(window.location, "origin");
  Object.defineProperty(window.location, "origin", {
    value: "null",
    configurable: true,
  });
  try {
    expect(toApiAddress("/api/auth/get-session")).toBe(
      "https://openbot.example.com/api/auth/get-session",
    );
    expect(toApiAddress("/elsewhere")).toBe("/elsewhere");
    expect(await sessionRequest()).toBeDefined();
  } finally {
    if (realOrigin)
      Object.defineProperty(window.location, "origin", realOrigin);
    else delete (window.location as { origin?: string }).origin;
  }
  expect(window.location.origin).toBe(originBefore);
});
