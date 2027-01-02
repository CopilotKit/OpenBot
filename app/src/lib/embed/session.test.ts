import { afterEach, beforeEach, expect, test } from "bun:test";
import { CAPABILITIES_HEADER } from "@openbot/shared/client-capabilities";
import { CLIENT_HEADER } from "@openbot/shared/client-version";
import { CAPABILITIES, CLIENT_NAME } from "../client";
import { BUSY } from "../load-failure";
import { configureEmbed, resetEmbedForTests } from "./config";
import {
  EMBED_BUSY,
  EMBED_SESSION_PATH,
  EMBED_SIGNED_OUT,
  embedRefusalSaid,
  embedSessionDeps,
  embedSocketRenewal,
  markEmbeddedSignedOut,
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

const realDeps = { ...embedSessionDeps };
let discarded: number;

beforeEach(() => {
  discarded = 0;
  embedSessionDeps.retryDelayMs = 0;
  // A refusal that says "not now" is said at once here; the tests of waiting it out set their own.
  embedSessionDeps.notNowWithinMs = 0;
  embedSessionDeps.signOut = async () => {
    discarded++;
    return { data: { success: true } } as never;
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(embedSessionDeps, realDeps);
  resetEmbedForTests();
});

/** A promise and the function that settles it, for a step a test holds until it is ready. */
function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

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

/** OpenBot's 429, as its rate limit answers: a problem, and the seconds to wait in Retry-After. */
function rateLimited(retryAfterSeconds: string) {
  return Response.json(
    {
      type: "https://open.bot/errors/rate-limited",
      title: "Too many requests",
      status: 429,
      detail:
        "You're sending more requests than OpenBot can take at once. Try again in a second.",
      code: "RATE_LIMITED",
    },
    {
      status: 429,
      headers: {
        "content-type": "application/problem+json",
        "retry-after": retryAfterSeconds,
      },
    },
  );
}

test("a trade refused 429 waits its Retry-After and trades a fresh assertion", async () => {
  embedSessionDeps.notNowWithinMs = 10_000;
  embed();
  let answers = 0;
  fakeFetch(() =>
    ++answers === 1 ? rateLimited("1") : new Response("{}", { status: 200 }),
  );
  const startedAt = Date.now();
  expect(await renewEmbedSession()).toBe("ok");
  // Not asked again before Retry-After said, and each try with an assertion of its own.
  expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_000);
  expect(posts).toHaveLength(2);
  expect(assertions).toBe(2);
});

test("refused 429 for longer than a renewal waits, the page says OpenBot is busy", async () => {
  embedSessionDeps.notNowWithinMs = 1_500;
  embed();
  fakeFetch(() => rateLimited("1"));
  const result = await renewEmbedSession();
  expect(result).toMatchObject({ code: EMBED_BUSY });
  expect(embedRefusalSaid(EMBED_BUSY)).toBe(BUSY);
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

test("a renewal that OpenBot accepts after the person signed out is ended again, not kept", async () => {
  embed();
  const answer = held<Response>();
  fakeFetch(() => answer.promise);
  const renewal = renewEmbedSession();
  while (posts.length === 0) await Promise.resolve();
  markEmbeddedSignedOut();
  answer.release(new Response("{}", { status: 200 }));
  expect(await renewal).toMatchObject({ code: EMBED_SIGNED_OUT });
  expect(discarded).toBe(1);
});

test("ending that session is tried again when Better Auth refuses it or cannot be reached, a few times at most", async () => {
  embed();
  const answers: (() => Promise<{ error?: unknown }>)[] = [
    async () => ({ error: { status: 500, message: "Server error" } }),
    async () => {
      throw new TypeError("Failed to fetch");
    },
    async () => ({}),
  ];
  embedSessionDeps.signOut = async () => {
    discarded++;
    return (answers.shift() ?? (async () => ({})))();
  };
  const answer = held<Response>();
  fakeFetch(() => answer.promise);
  const renewal = renewEmbedSession();
  while (posts.length === 0) await Promise.resolve();
  markEmbeddedSignedOut();
  answer.release(new Response("{}", { status: 200 }));
  expect(await renewal).toMatchObject({ code: EMBED_SIGNED_OUT });
  expect(discarded).toBe(3);
});

test("a session that cannot be ended at all still says signed out, after three tries", async () => {
  embed();
  embedSessionDeps.signOut = async () => {
    discarded++;
    return { error: { status: 503 } };
  };
  const answer = held<Response>();
  fakeFetch(() => answer.promise);
  const renewal = renewEmbedSession();
  while (posts.length === 0) await Promise.resolve();
  markEmbeddedSignedOut();
  answer.release(new Response("{}", { status: 200 }));
  expect(await renewal).toMatchObject({ code: EMBED_SIGNED_OUT });
  expect(discarded).toBe(3);
});

test("signed out while the host was asked for its assertion, nothing is traded in", async () => {
  const assertion = held<string>();
  embed(() => assertion.promise);
  fakeFetch(() => new Response("{}", { status: 200 }));
  const renewal = renewEmbedSession();
  markEmbeddedSignedOut();
  assertion.release("host-assertion");
  expect(await renewal).toMatchObject({ code: EMBED_SIGNED_OUT });
  expect(posts).toHaveLength(0);
  expect(discarded).toBe(0);
});

test("resetting the configuration in tests forgets a renewal left under way", async () => {
  embed();
  const answer = held<Response>();
  fakeFetch(() => answer.promise);
  const abandoned = renewEmbedSession();
  while (posts.length === 0) await Promise.resolve();
  resetEmbedForTests();
  embed();
  fakeFetch(() => new Response("{}", { status: 200 }));
  // A fresh attempt, not the abandoned one still waiting for its answer.
  expect(await renewEmbedSession()).toBe("ok");
  answer.release(new Response("{}", { status: 200 }));
  await abandoned;
});

test("a renewal begun under an earlier configuration is not shared with the new one, and its session is not kept", async () => {
  embed();
  const first = held<Response>();
  fakeFetch(() => first.promise);
  const earlier = renewEmbedSession();
  while (posts.length === 0) await Promise.resolve();
  // The host signs another person in and configures the app afresh while the first renewal is out.
  embed(async () => "second-assertion");
  fakeFetch(() => new Response("{}", { status: 200 }));
  expect(await renewEmbedSession()).toBe("ok");
  expect(posts.map((post) => post.init?.body)).toEqual([
    JSON.stringify({ assertion: "host-assertion" }),
    JSON.stringify({ assertion: "second-assertion" }),
  ]);
  first.release(new Response("{}", { status: 200 }));
  expect(await earlier).toMatchObject({ code: "EMBED_UNAVAILABLE" });
  expect(discarded).toBe(1);
});
