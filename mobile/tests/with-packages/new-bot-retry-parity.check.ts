/**
 * New Bot on the phone gives each app the person turned on again only where the web app's would (src/new-bot-settle.ts
 * `mayPass`, against app/src/lib/api/may-pass.ts `mayPass`): no answer at all, a timeout, too many requests, any
 * server error, or a refusal OpenBot marks `retryable`, and never any other refusal. The rule is run on each failure as
 * each app's request code builds it from what the server sends, and the one the phone missed, a refusal marked
 * `retryable` that isn't a server error, is driven for real: the generated client and the request code against a
 * stand-in server, as tests/with-packages/new-bot-apps.check.ts drives the rest. Only the sign-in and the native
 * modules it reaches are stood in for.
 */
import { afterAll, expect, mock, setDefaultTimeout, test } from "bun:test";
import { mayPass as webMayPass } from "../../../app/src/lib/api/may-pass";
import { ClientError } from "../../../app/src/lib/client";
import appConfig from "../../app.config";

// It starts a server and loads the web app's request client: 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/** A refusal as OpenBot sends it (problem details), with its code and whether it marks it retryable. */
type Refusal = {
  status: number;
  detail: string;
  code?: string;
  retryable: boolean;
};

const REFUSALS: Refusal[] = [
  {
    status: 400,
    detail: "That action isn't one of the app's.",
    code: "VALIDATION_FAILED",
    retryable: false,
  },
  {
    status: 403,
    detail: "An admin turned this off for you.",
    code: "PERMISSION_DENIED",
    retryable: false,
  },
  {
    status: 404,
    detail: "That Bot isn't there.",
    code: "NOT_FOUND",
    retryable: false,
  },
  {
    status: 409,
    detail: "The app is closed to owners.",
    code: "CONFLICT",
    retryable: false,
  },
  {
    status: 409,
    detail: "The same request is still being handled.",
    code: "IDEMPOTENCY_IN_PROGRESS",
    retryable: true,
  },
  {
    status: 422,
    detail: "Claude hasn't started yet. Try again in a moment.",
    code: "AI_CONNECTION_ENGINE_NOT_READY",
    retryable: true,
  },
  { status: 408, detail: "Request Timeout", retryable: false },
  {
    status: 429,
    detail: "Too many requests.",
    code: "RATE_LIMITED",
    retryable: true,
  },
  {
    status: 500,
    detail: "Something went wrong.",
    code: "INTERNAL",
    retryable: false,
  },
  { status: 502, detail: "Bad Gateway", retryable: false },
  {
    status: 503,
    detail: "OpenBot is moving your organization. Try again in a moment.",
    code: "SERVICE_UNAVAILABLE",
    retryable: true,
  },
  {
    status: 524,
    detail: "A timeout occurred",
    retryable: false,
  },
];

const problem = (refusal: Refusal) =>
  Response.json(
    {
      title: refusal.detail,
      detail: refusal.detail,
      status: refusal.status,
      retryable: refusal.retryable,
      ...(refusal.code ? { code: refusal.code } : {}),
    },
    {
      status: refusal.status,
      headers: { "content-type": "application/problem+json" },
    },
  );

/** Each give the server saw: the app and its Idempotency-Key. */
const gives: { app: string; key: string | null }[] = [];
/** Apps whose first give the server refuses, once each, with the refusal named. */
const refuseOnce = new Map<string, Refusal>();

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "org_work",
            slug: "work",
            name: "Work",
            role: "member",
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    const given =
      /^\/api\/v2\/organizations\/org_work\/bots\/research\/apps\/([^/]+)\/give$/.exec(
        url.pathname,
      );
    if (given && request.method === "POST") {
      const app = given[1] as string;
      gives.push({ app, key: request.headers.get("idempotency-key") });
      const refusal = refuseOnce.get(app);
      if (refusal) {
        refuseOnce.delete(app);
        return problem(refusal);
      }
      return Response.json({ appId: app, given: [] });
    }
    return Response.json(
      { title: "Not found.", detail: "Not found.", status: 404 },
      { status: 404 },
    );
  },
});
afterAll(() => {
  server.stop(true);
});

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));

const { ApiError } = await import("../../src/api/api-error");
const { setSignedInPerson } = await import("../../src/api");
const { giveNewBotApps, mayPass } = await import("../../src/new-bot-settle");

test("a failed give is sent again exactly where the web app's is", () => {
  for (const refusal of REFUSALS) {
    const body = {
      title: refusal.detail,
      detail: refusal.detail,
      status: refusal.status,
      retryable: refusal.retryable,
      ...(refusal.code ? { code: refusal.code } : {}),
    };
    const web = webMayPass(
      new ClientError(refusal.detail, refusal.status, refusal.code, body),
    );
    const phone = mayPass(
      new ApiError(
        refusal.detail,
        refusal.status,
        refusal.code,
        false,
        undefined,
        refusal.detail,
        true,
        refusal.retryable,
      ),
    );
    expect({ ...refusal, again: phone }).toEqual({ ...refusal, again: web });
  }
  // Nothing answered: the phone's fetch and the browser's both fail with a TypeError.
  for (const dropped of [
    new TypeError("Network request failed"),
    new TypeError("Failed to fetch"),
  ])
    expect(mayPass(dropped)).toBe(webMayPass(dropped));
  // Something the app failed itself is never sent again, on either.
  const own = new Error("No app was picked.");
  expect(mayPass(own)).toBe(webMayPass(own));
});

test("a give OpenBot refuses as retryable is given on the next try, with the same key, and one refused for good is not", async () => {
  setSignedInPerson("ada");
  const inProgress = REFUSALS.find(
    (one) => one.code === "IDEMPOTENCY_IN_PROGRESS",
  );
  const closed = REFUSALS.find((one) => one.code === "PERMISSION_DENIED");
  if (!inProgress || !closed) throw new Error("A refusal case is gone.");
  refuseOnce.set("gmail", inProgress);
  refuseOnce.set("notion", closed);
  const result = await giveNewBotApps("research", ["gmail", "notion"]);
  expect(result.notGiven).toEqual(["notion"]);
  const gmail = gives.filter((give) => give.app === "gmail");
  expect(gmail).toHaveLength(2);
  expect(gmail[0]?.key).toBeTruthy();
  expect(gmail[1]?.key).toBe(gmail[0]?.key as string);
  expect(gives.filter((give) => give.app === "notion")).toHaveLength(1);
});
