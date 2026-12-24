/**
 * Embedded, the app's API requests go to the configured OpenBot address; standalone they stay
 * relative to the page. Observed at the global `fetch`, the last step before the network.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { tryClient } from "@/lib/client";
import { configureEmbed, resetEmbedForTests } from "@/lib/embed/config";

const NativeResponse = globalThis.Response;
const realFetch = globalThis.fetch;
let calls: { url: string; init?: RequestInit }[] = [];

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

afterEach(() => {
  globalThis.fetch = realFetch;
  calls = [];
  resetEmbedForTests();
});

function fakeFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return NativeResponse.json({});
  }) as typeof fetch;
}

test("a request goes to the page's own origin when the app is not embedded", async () => {
  fakeFetch();
  await tryClient("/api/v2/x");
  expect(calls.map((c) => c.url)).toEqual(["/api/v2/x"]);
});

test("a request goes to the configured address when embedded", async () => {
  fakeFetch();
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "assertion",
  });
  await tryClient("/api/v2/x");
  expect(calls.map((c) => c.url)).toEqual([
    "https://openbot.example.com/api/v2/x",
  ]);
  expect(calls[0]?.init?.credentials).toBe("include");
});
