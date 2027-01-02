/**
 * The app's record of its last failed requests, which Report a bug sends so support can find them in
 * the server's logs by their request ids.
 *
 * Filled where every request ends (lib/client.ts, through `watchRequest`). Each failure keeps when,
 * the method, the path, the status, the request id and the problem's code. Never the query string,
 * a body, a header or a token. Only the last 20, newest first; a request that got no answer is kept
 * as status 0.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  forgetRecentFailures,
  RECENT_FAILURES,
  recentFailures,
} from "@/lib/bug-reports/recent-failures";
import { authKeys } from "@/lib/auth/queries";
import { client } from "@/lib/client";
import { type ProblemClock, setProblemClock } from "@/lib/desktop/problems";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// A report is filed by somebody signed in, and carries their failed requests (`personalMemory`).
signedInForEachTest();

const ORGANIZATION = "Kd8fJ2pQ".repeat(4);
const REQUEST_ID = "req_5f0d6c0e-2f1a-4a53-9d51-6f3d6b1f6f10";
const NOW = Date.parse("2026-12-02T10:30:00.000Z");
const originalFetch = globalThis.fetch;

let now = NOW;
const clock: ProblemClock = {
  now: () => now,
  setTimeout: () => 0,
  clearTimeout: () => {},
};

beforeAll(() => GlobalRegistrator.register({ url: "https://my.open.bot/" }));
beforeEach(() => {
  now = NOW;
  setProblemClock(clock);
  forgetRecentFailures();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  setProblemClock();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function answer(respond: (url: URL) => Response | Promise<Response>) {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) =>
      respond(new URL(String(input), location.href)),
    { preconnect: originalFetch.preconnect },
  );
}

test("a failed request is kept with its request id and code, and nothing sensitive", async () => {
  // The request id in the body, as a problem carries it; and one only in the header.
  answer((url) =>
    url.pathname.endsWith("/conversations")
      ? Response.json(
          {
            type: "https://open.bot/errors/forbidden",
            title: "Forbidden",
            status: 403,
            detail: "You can't start a conversation with maya@example.com.",
            code: "PERMISSION_DENIED",
            requestId: REQUEST_ID,
          },
          {
            status: 403,
            headers: { "content-type": "application/problem+json" },
          },
        )
      : new Response("Bad gateway", {
          status: 502,
          headers: { "x-request-id": "req_gateway_1" },
        }),
  );
  await client(
    `/api/v2/organizations/${ORGANIZATION}/conversations?token=tok_abc123&email=maya@example.com#frag`,
    {
      method: "POST",
      body: { text: "a private message", password: "hunter2" },
      headers: { authorization: "Bearer sk-secret" },
    },
  ).catch(() => undefined);
  now += 1000;
  await client(`/api/v2/organizations/${ORGANIZATION}/bots`).catch(
    () => undefined,
  );
  await settleReactWork();

  expect(recentFailures()).toEqual([
    {
      at: "2026-12-02T10:30:01.000Z",
      method: "GET",
      path: `/api/v2/organizations/${ORGANIZATION}/bots`,
      status: 502,
      requestId: "req_gateway_1",
    },
    {
      at: "2026-12-02T10:30:00.000Z",
      method: "POST",
      path: `/api/v2/organizations/${ORGANIZATION}/conversations`,
      status: 403,
      requestId: REQUEST_ID,
      code: "PERMISSION_DENIED",
    },
  ]);
  const kept = JSON.stringify(recentFailures());
  for (const secret of [
    "tok_abc123",
    "maya@example.com",
    "a private message",
    "hunter2",
    "sk-secret",
    "?",
    "#",
  ])
    expect([secret, kept.includes(secret)]).toEqual([secret, false]);
});

test("a report carries only the failed requests of whoever files it, and none while nobody is known", async () => {
  answer(() => new Response("Bad gateway", { status: 502 }));
  await client(`/api/v2/organizations/${ORGANIZATION}/bots`).catch(
    () => undefined,
  );
  expect(recentFailures()).toHaveLength(1);

  // Somebody else signed in on the tab: nothing of the last person's is theirs to send.
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "person-other",
    email: "other@example.com",
  } as never);
  await settleReactWork();
  expect(recentFailures()).toEqual([]);

  queryClient.setQueryData(authKeys.currentUser(), null);
  await client(`/api/v2/organizations/${ORGANIZATION}/bots`).catch(
    () => undefined,
  );
  expect(recentFailures()).toEqual([]);
});

test("a request that succeeds isn't kept, one that got no answer is kept as status 0, and only the last 20", async () => {
  answer(() => Response.json({ ok: true }));
  await client("/api/v2/organizations/x/bots");
  expect(recentFailures()).toEqual([]);

  answer(() => {
    throw new TypeError("Failed to fetch");
  });
  await client("/api/v2/organizations/x/bots").catch(() => undefined);
  expect(recentFailures()).toEqual([
    {
      at: "2026-12-02T10:30:00.000Z",
      method: "GET",
      path: "/api/v2/organizations/x/bots",
      status: 0,
    },
  ]);

  answer((url) =>
    Response.json(
      {
        status: 500,
        detail: "broke",
        requestId: `req_${url.pathname.slice(-2)}`,
      },
      {
        status: 500,
        headers: { "content-type": "application/problem+json" },
      },
    ),
  );
  for (let n = 10; n < 10 + RECENT_FAILURES + 5; n++) {
    now += 1000;
    await client(`/api/v2/organizations/x/item-${n}`).catch(() => undefined);
  }
  await settleReactWork();
  const kept = recentFailures();
  expect(kept).toHaveLength(RECENT_FAILURES);
  // Newest first; the oldest five, and the no-answer before them, are gone.
  expect(kept[0]?.requestId).toBe("req_34");
  expect(kept.at(-1)?.requestId).toBe("req_15");
});
