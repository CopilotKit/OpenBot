/**
 * The phone's directory marks an app Requested exactly where the web app's does (src/directory.ts `requestedApps`, by
 * shared/app-asks.ts `waitingAppAsk`, the rule the web app's list of the person's own asks reads): the person's
 * request still waits, asks for the app to be turned on, and names no Bot. Driven for real: the generated client and
 * the request code against a stand-in server that answers the person's requests over two pages, as
 * listAppAccessRequests does. Only the sign-in, the router and the native modules it reaches are stood in for.
 */
import { afterAll, expect, mock, setDefaultTimeout, test } from "bun:test";
import { waitingAppAsk } from "../../../shared/app-asks";
import appConfig from "../../app.config";
import type { AppAccessRequest } from "../../src/api/generated/model";

// It starts a server: 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ask = (
  id: string,
  appId: string,
  extra: Partial<AppAccessRequest> = {},
): AppAccessRequest => ({
  id,
  appId,
  appTitle: appId,
  kind: "enable",
  status: "pending",
  note: null,
  urgent: false,
  botId: null,
  botName: null,
  requestedBy: "ada",
  requesterEmail: "ada@northwind.test",
  requesterName: "Ada",
  createdAt: "2027-01-02T09:00:00.000Z",
  resolvedAt: null,
  resolvedBy: null,
  actions: [],
  ...extra,
});

/** The person's requests, as the server lists them, newest first, over two pages. */
const PAGES: AppAccessRequest[][] = [
  [
    ask("r1", "gmail"),
    // For one Bot: that Bot's to answer, on its own screen.
    ask("r2", "slack", { botId: "research", botName: "Research" }),
    // Answered already.
    ask("r3", "linear", {
      status: "approved",
      resolvedAt: "2027-01-02T10:00:00.000Z",
    }),
    // To give the app to a Bot, not to turn it on.
    ask("r4", "github", { kind: "grant", botId: "research" }),
  ],
  [
    ask("r5", "notion", { urgent: true, note: "For the launch notes." }),
    // Asked for actions only, still for the app itself.
    ask("r6", "hubspot", { actions: ["hubspot/HUBSPOT_CREATE_NOTE"] }),
    ask("r7", "salesforce", { kind: "connect_shared" }),
    ask("r8", "jira", { status: "withdrawn" }),
    ask("r9", "asana", { status: "superseded" }),
  ],
];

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
    if (
      url.pathname === "/api/v2/organizations/org_work/app-access-requests" &&
      request.method === "GET"
    ) {
      const page = url.searchParams.get("cursor") === "page-2" ? 1 : 0;
      return Response.json({
        appAccessRequests: PAGES[page],
        nextCursor: page === 0 ? "page-2" : null,
      });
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
mock.module("expo-router", () => ({ router: { push: () => {} } }));
// Signing in to an app opens the phone's sign-in browser, which nothing here presses.
mock.module("../../src/phone-connect", () => ({ PHONE_CONNECT: {} }));

const { setSignedInPerson } = await import("../../src/api");
const { requestedApps } = await import("../../src/directory");

test("the apps the person already asked an admin to turn on are marked Requested, over every page, by the web app's rule", async () => {
  setSignedInPerson("ada");
  const requested = await requestedApps();
  expect([...requested].sort()).toEqual(["gmail", "hubspot", "notion"]);
  expect([...requested].sort()).toEqual(
    PAGES.flat()
      .filter(waitingAppAsk)
      .map((request) => request.appId)
      .sort(),
  );
});
