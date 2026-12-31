/**
 * Account access on the phone, driven for real: the generated client, the phone's request path (its access token, its
 * organization, an Idempotency-Key on each write) and its one query cache, against a stand-in OpenBot that answers as
 * the server's sessions and API keys operations do and records what reaches it. Where you're signed in lists this
 * phone first; signing another device out ends it on the server and takes it off the list, and one that already ended
 * counts as ended; an OpenBot that keeps the list to a browser (today's server, to any app's sign-in) is read as
 * "only in a browser", never as a failure; and with the new design off, Account doesn't offer it.
 *
 *   cd mobile && bun test ./tests/with-packages/account-access.check.ts
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

type StandInSession = {
  id: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  current: boolean;
};

const at = "2026-12-30T09:00:00.000Z";
const session = (
  id: string,
  userAgent: string,
  current = false,
): StandInSession => ({
  id,
  createdAt: at,
  lastActiveAt: at,
  expiresAt: "2027-01-30T09:00:00.000Z",
  ipAddress: null,
  userAgent,
  current,
});

let sessions: StandInSession[] = [];
/** How the stand-in answers: as a server that lets this sign-in list them, or as today's, which keeps them to a browser. */
let mode: "serves" | "browser-only" = "serves";
/** Whether the deployment offers the new design. */
let redesign: boolean | undefined;
/** Sessions whose ending the stand-in refuses as a server failure. */
let failing = new Set<string>();
/** What reached the stand-in, as `METHOD path`, with each write's Idempotency-Key and the token it came with. */
const seen: { line: string; key: string | null; token: string | null }[] = [];

const problem = (status: number, code: string, detail: string) =>
  Response.json({ status, code, detail }, { status });

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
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
    const inOrg = /^\/api\/v2\/organizations\/org_work(\/.*)$/.exec(
      url.pathname,
    );
    if (!inOrg) return problem(404, "NOT_FOUND", "Not found.");
    const path = inOrg[1] as string;
    seen.push({
      line: `${request.method} ${path}`,
      key: request.headers.get("idempotency-key"),
      token: request.headers.get("authorization"),
    });
    if (path === "/deployment")
      return Response.json({
        edition: "team",
        ...(redesign === undefined ? {} : { redesign }),
      });
    const refusedToApps =
      mode === "browser-only" &&
      /^\/people\/me\/(sessions|api-keys)(\/|$)/.test(path);
    if (refusedToApps)
      return problem(
        403,
        "PERMISSION_DENIED",
        "An API key or an app can't manage API keys or sessions. Sign in to OpenBot to do this.",
      );
    if (path === "/people/me/sessions" && request.method === "GET")
      return Response.json({ sessions, nextCursor: null });
    const ending = /^\/people\/me\/sessions\/([^/]+)$/.exec(path)?.[1];
    if (ending && request.method === "DELETE") {
      if (failing.has(ending))
        return problem(500, "SERVER_ERROR", "Something went wrong.");
      if (!sessions.some((one) => one.id === ending))
        return problem(
          404,
          "SESSION_NOT_FOUND",
          "Couldn't find that session. It may have ended already.",
        );
      sessions = sessions.filter((one) => one.id !== ending);
      return new Response(null, { status: 204 });
    }
    if (path === "/people/me/api-keys" && request.method === "GET")
      return Response.json({ apiKeys: [], nextCursor: null });
    return problem(404, "NOT_FOUND", "Not found.");
  },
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

const { setSignedInPerson, readDeployment } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { redesignOffer } = await import("../../src/redesign");
const { accessKeys, accessQueries, signOutOtherSessions, signOutSession } =
  await import("../../src/account-access/api");
const { accountAccessOffered } = await import("../../src/account-access/model");

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";
const WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36";
const PHONE = "OpenBot/1.5.0 (iPhone; iOS 26.1)";

/** The sessions list as a screen holds it: read through the phone's cache, as the screen's `useLoad` reads it. */
async function listed() {
  return queryClient.fetchQuery({ ...accessQueries.sessions(), staleTime: 0 });
}
/** The list as the cache holds it now, without reading again. */
function held() {
  const list = queryClient.getQueryData(accessKeys.sessions) as
    | { state: string; items?: StandInSession[] }
    | undefined;
  return list?.items?.map((one) => one.id);
}

beforeEach(() => {
  queryClient.clear();
  seen.length = 0;
  setSignedInPerson("ada");
  mode = "serves";
  redesign = true;
  failing = new Set();
  sessions = [
    session("s_mac", MAC),
    session("s_phone", PHONE, true),
    session("s_windows", WINDOWS),
  ];
});
afterAll(() => {
  server.stop(true);
});

test("Where you're signed in lists every session, this phone first, read as the person with their own sign-in", async () => {
  const list = await listed();
  expect(list.state).toBe("ready");
  expect(list.state === "ready" && list.items.map((one) => one.id)).toEqual([
    "s_phone",
    "s_mac",
    "s_windows",
  ]);
  expect(seen.map((one) => one.line)).toEqual(["GET /people/me/sessions"]);
  expect(seen[0]?.token).toBe("Bearer oba_signed-in");
});

test("signing a device out ends it on the server, with a key of its own, and takes it off the list; ending all others keeps this phone", async () => {
  await listed();
  seen.length = 0;
  await signOutSession("s_mac");
  expect(seen[0]?.line).toBe("DELETE /people/me/sessions/s_mac");
  expect(seen[0]?.key).toBeTruthy();
  expect(sessions.map((one) => one.id)).toEqual(["s_phone", "s_windows"]);
  expect(held()).toEqual(["s_phone", "s_windows"]);

  // Another device ended it meanwhile: still ended, which is what was asked, and this phone stays signed in.
  sessions = sessions.filter((one) => one.id !== "s_windows");
  await signOutOtherSessions(["s_windows"]);
  expect(held()).toEqual(["s_phone"]);
  expect(sessions.map((one) => one.id)).toEqual(["s_phone"]);
});

test("a sign-out the server fails is said, and the device stays listed as signed in", async () => {
  await listed();
  failing = new Set(["s_mac"]);
  await expect(signOutOtherSessions(["s_mac", "s_windows"])).rejects.toThrow(
    "Something went wrong.",
  );
  // The one that ended left the list; the one that failed is still there, as it still is on the server.
  expect(held()).toEqual(["s_phone", "s_mac"]);
});

test("an OpenBot that keeps sessions and keys to a browser is answered as that, never as a failure", async () => {
  mode = "browser-only";
  expect(await listed()).toEqual({ state: "browser-only" });
  expect(
    await queryClient.fetchQuery({ ...accessQueries.apiKeys(), staleTime: 0 }),
  ).toEqual({ state: "browser-only" });
  // The phone never asks to make a key: a key is shown once, in a browser.
  expect(
    seen.some((one) => one.line.startsWith("POST /people/me/api-keys")),
  ).toBe(false);
});

test("with the new design off, or on a server from before it, Account doesn't offer Account access; on, it does", async () => {
  redesign = undefined;
  expect(accountAccessOffered(redesignOffer(await readDeployment(true)))).toBe(
    false,
  );
  redesign = false;
  expect(accountAccessOffered(redesignOffer(await readDeployment(true)))).toBe(
    false,
  );
  redesign = true;
  expect(accountAccessOffered(redesignOffer(await readDeployment(true)))).toBe(
    true,
  );
});
