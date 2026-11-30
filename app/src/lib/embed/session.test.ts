import { afterEach, beforeEach, expect, test } from "bun:test";
import { configureEmbed, resetEmbedForTests } from "./config";
import { CAPABILITIES_HEADER } from "@openbot/shared/client-capabilities";
import { CLIENT_HEADER } from "@openbot/shared/client-version";
import { CAPABILITIES, CLIENT_NAME } from "../client";
import {
  EMBED_SESSION_PATH,
  embedSocketRenewal,
  renewEmbedSession,
} from "./session";

const realFetch = globalThis.fetch;
let posts: { url: string; init?: RequestInit }[];
let assertions: number;

function fakeFetch(respond: () => Response | Promise<Response>) {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    posts.push({ url, init });
    return respond();
  }) as unknown as typeof fetch;
}

function embed(getAssertion?: () => Promise<string>) {
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion:
      getAssertion ??
      (async () => {
        assertions++;
        return "host-assertion";
      }),
  });
}

beforeEach(() => {
  posts = [];
  assertions = 0;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetEmbedForTests();
});

test("callers at the same moment share one assertion and one request", async () => {
  embed();
  fakeFetch(() => new Response("{}", { status: 200 }));
  const results = await Promise.all([
    renewEmbedSession(),
    renewEmbedSession(),
    renewEmbedSession(),
  ]);
  expect(results).toEqual(["ok", "ok", "ok"]);
  expect(assertions).toBe(1);
  expect(posts).toHaveLength(1);
  expect(posts[0]!.url).toBe(
    `https://openbot.example.com${EMBED_SESSION_PATH}`,
  );
  expect(posts[0]!.init?.method).toBe("POST");
  expect(posts[0]!.init?.credentials).toBe("include");
  expect(posts[0]!.init?.body).toBe(
    JSON.stringify({ assertion: "host-assertion" }),
  );
  // Settled, so the next call starts afresh.
  await renewEmbedSession();
  expect(posts).toHaveLength(2);
});

test("a refusal from OpenBot is passed on as it was given", async () => {
  embed();
  const refusal = {
    code: "EMBED_REFUSED_REVOKED",
    message: "This access was revoked.",
  };
  fakeFetch(() => Response.json(refusal, { status: 403 }));
  expect(await renewEmbedSession()).toEqual(refusal);
});

test("a host that cannot give an assertion is its own refusal", async () => {
  embed(async () => {
    throw new Error("no session");
  });
  fakeFetch(() => new Response("{}", { status: 200 }));
  const result = await renewEmbedSession();
  expect(result).toMatchObject({ code: "EMBED_HOST_NO_ASSERTION" });
  expect(posts).toHaveLength(0);
});

test("an answer that is not JSON means OpenBot is unavailable", async () => {
  embed();
  fakeFetch(() => new Response("<html>Bad gateway</html>", { status: 502 }));
  expect(await renewEmbedSession()).toMatchObject({
    code: "EMBED_UNAVAILABLE",
  });
});

test("a network failure means OpenBot is unavailable", async () => {
  embed();
  fakeFetch(() => Promise.reject(new TypeError("Failed to fetch")));
  expect(await renewEmbedSession()).toMatchObject({
    code: "EMBED_UNAVAILABLE",
  });
});

test("renewing while not embedded is a refusal and sends nothing", async () => {
  fakeFetch(() => new Response("{}", { status: 200 }));
  expect(await renewEmbedSession()).toMatchObject({
    code: "EMBED_HOST_NO_ASSERTION",
  });
  expect(posts).toHaveLength(0);
});

test("any 2xx starts the session", async () => {
  embed();
  fakeFetch(() => new Response(null, { status: 204 }));
  expect(await renewEmbedSession()).toBe("ok");
  fakeFetch(() => new Response("{}", { status: 201 }));
  expect(await renewEmbedSession()).toBe("ok");
});

test("the renewal names this app as every other request does", async () => {
  embed();
  fakeFetch(() => new Response("{}", { status: 200 }));
  await renewEmbedSession();
  const headers = posts[0]!.init?.headers as Record<string, string>;
  expect(headers[CLIENT_HEADER]).toBe(CLIENT_NAME);
  expect(headers[CAPABILITIES_HEADER]).toBe(CAPABILITIES);
  expect(headers["content-type"]).toBe("application/json");
});

test("a socket refused before it opened renews once, and again only after one opened", async () => {
  embed();
  fakeFetch(() => new Response("{}", { status: 200 }));
  const renewal = embedSocketRenewal();
  expect(await renewal.closedBeforeOpening()).toBe(true);
  expect(await renewal.closedBeforeOpening()).toBe(false);
  expect(assertions).toBe(1);
  renewal.opened();
  expect(await renewal.closedBeforeOpening()).toBe(true);
  expect(assertions).toBe(2);
});

test("a socket's renewal that is refused does not reconnect at once", async () => {
  embed();
  fakeFetch(() =>
    Response.json({ code: "EMBED_X", message: "No." }, { status: 403 }),
  );
  expect(await embedSocketRenewal().closedBeforeOpening()).toBe(false);
});

test("standalone, a socket that closed never renews", async () => {
  fakeFetch(() => new Response("{}", { status: 200 }));
  expect(await embedSocketRenewal().closedBeforeOpening()).toBe(false);
  expect(posts).toHaveLength(0);
});
