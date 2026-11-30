import { afterEach, beforeEach, expect, test } from "bun:test";
import { configureEmbed, resetEmbedForTests } from "./config";
import { EMBED_SESSION_PATH, renewEmbedSession } from "./session";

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
