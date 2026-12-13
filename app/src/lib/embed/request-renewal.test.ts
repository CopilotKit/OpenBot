import { afterEach, beforeEach, expect, test } from "bun:test";
import { tryClient } from "../client";
import { configureEmbed, resetEmbedForTests } from "./config";
import { EMBED_SESSION_PATH, withoutEmbedRenewal } from "./session";

const realFetch = globalThis.fetch;
let calls: { url: string; init?: RequestInit }[];
let sessionStatus: number;
let api: number[];
let apiHeaders: Record<string, string>;

function fakeFetch() {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith(EMBED_SESSION_PATH)) {
      return sessionStatus === 200
        ? new Response("{}", { status: 200 })
        : new Response(JSON.stringify({ code: "EMBED_X", message: "No." }), {
            status: sessionStatus,
          });
    }
    return new Response("{}", {
      status: api.shift() ?? 200,
      headers: apiHeaders,
    });
  }) as unknown as typeof fetch;
}

const apiCalls = () => calls.filter((c) => !c.url.endsWith(EMBED_SESSION_PATH));
const renewals = () => calls.filter((c) => c.url.endsWith(EMBED_SESSION_PATH));

function embed() {
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "host-assertion",
  });
}

beforeEach(() => {
  calls = [];
  sessionStatus = 200;
  api = [];
  apiHeaders = {};
  fakeFetch();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetEmbedForTests();
});

test("a 401 renews the session once and sends the request again", async () => {
  embed();
  api = [401, 200];
  const response = await tryClient("/api/things", {
    method: "POST",
    body: { a: 1 },
  });
  expect(response.status).toBe(200);
  expect(renewals()).toHaveLength(1);
  expect(apiCalls()).toHaveLength(2);
  expect(apiCalls()[1]?.init?.body).toBe(apiCalls()[0]?.init?.body ?? "");
});

test("a second 401 is returned, after one renewal", async () => {
  embed();
  api = [401, 401];
  const response = await tryClient("/api/things");
  expect(response.status).toBe(401);
  expect(renewals()).toHaveLength(1);
  expect(apiCalls()).toHaveLength(2);
});

test("not embedded, a 401 is returned with no renewal", async () => {
  api = [401];
  const response = await tryClient("/api/things");
  expect(response.status).toBe(401);
  expect(renewals()).toHaveLength(0);
  expect(apiCalls()).toHaveLength(1);
});

test("a refused renewal returns the original 401 and does not retry", async () => {
  embed();
  sessionStatus = 403;
  api = [401, 200];
  const response = await tryClient("/api/things");
  expect(response.status).toBe(401);
  expect(renewals()).toHaveLength(1);
  expect(apiCalls()).toHaveLength(1);
});

test("a 401 carrying OpenBot-Sign-In is returned with no renewal", async () => {
  embed();
  api = [401, 200];
  apiHeaders = { "OpenBot-Sign-In": "/x" };
  const response = await tryClient("/api/things");
  expect(response.status).toBe(401);
  expect(renewals()).toHaveLength(0);
  expect(apiCalls()).toHaveLength(1);
});

test("a 401 on the renewal request itself is not renewed or retried", async () => {
  embed();
  sessionStatus = 401;
  const response = await tryClient(EMBED_SESSION_PATH, { method: "POST" });
  expect(response.status).toBe(401);
  expect(calls).toHaveLength(1);
});

test("a 401 while renewing is held off is returned with no renewal", async () => {
  embed();
  api = [401, 200];
  const response = await withoutEmbedRenewal(() => tryClient("/api/things"));
  expect(response.status).toBe(401);
  expect(renewals()).toHaveLength(0);
  // Once the hold ends, a refusal renews again.
  api = [401, 200];
  expect((await tryClient("/api/things")).status).toBe(200);
  expect(renewals()).toHaveLength(1);
});
