import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import { Route as AppPageRoute } from "@/routes/_authed/_app/connections.$key";
import { Route as ConnectionsRoute } from "@/routes/_authed/_app/connections.index";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import {
  type AppsFixture,
  answerAppsApi,
  type TodayCatalogueItem,
  type TodayServer,
} from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import {
  confirmationResponse,
  connectionPage,
  connectionsCall,
  startResponse,
  type TodayConnection,
} from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A SIGN-IN THE APP REFUSED ON ITS OWN SIDE NEVER STRANDS THE PERSON.
 *
 * Reported: a person connected an app, the app's own sign-in page refused, and OpenBot never said
 * what to do; they started again from the beginning. Every way an app's sign-in comes back without
 * an account now says what happened in OpenBot's words, and Connect again, one press, starts the
 * sign-in from the screen the person is on:
 *
 * - OpenBot's own sign-in (a catalogue app, an MCP server that signs people in): the server's
 *   callback lands on Apps with `connected=failed`, the app's key, the step that failed and the
 *   app's own standard code (lib/connections/connect-failure.ts reads them). Connect again only
 *   where another press can help.
 * - A directory app's sign-in, which the directory sends back to the app's page with
 *   `?status=failed`.
 *
 * The server is faked at its addresses, in the API's shapes, as the server answers them.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const notionEntry: TodayCatalogueItem = {
  key: "notion",
  title: "Notion",
  vendor: "Notion",
  summary: "Pages and databases.",
  docsUrl: "",
  auth: "user-oauth",
  perInstance: false,
};
const notion: TodayServer = {
  id: "notion",
  title: "Notion",
  vendor: "Notion",
  url: "https://mcp.notion.com/mcp",
  provenance: "first-party",
  hasCredential: true,
  addedBy: "admin@example.com",
  dynamicClient: false,
  signIn: false,
  authScheme: null,
  accountMode: null,
  ownerGrants: "any",
};
/** Gmail from the directory, each person signing in to their own account. */
const gmail: TodayServer = {
  ...notion,
  id: "composio-gmail",
  title: "Gmail",
  vendor: "composio",
  url: "composio://gmail",
  provenance: "composio",
  hasCredential: false,
  authScheme: "OAUTH2",
  accountMode: "personal",
};

const FIXTURE: AppsFixture = {
  catalogue: [notionEntry],
  servers: [notion, gmail],
  botsMayCallBack: true,
  redirectUri: "https://openbot.example/callback",
  composioConfigured: true,
  authorizesPerAction: false,
  provider: "composio",
};

let rows: TodayConnection[] = [];
/** What the directory says when the page asks whether the account is live. */
let brokerSaysConnected = false;
/** Every connect the browser asked for, by app. */
const connects: string[] = [];
/** Where the page sent the browser. */
const navigations: string[] = [];

const originalFetch = global.fetch;
beforeEach(() => {
  rows = [];
  brokerSaysConnected = false;
  connects.length = 0;
  navigations.length = 0;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
      if (path === APP_ACCESS_REQUESTS_PATH)
        return appAccessRequestsResponse([]);
      const call = connectionsCall(input, init);
      if (call?.operation === "list") return connectionPage(rows);
      if (call?.operation === "connect") {
        connects.push(call.appId ?? "");
        return startResponse({
          authorizationUrl: `https://sign-in.example/${call.appId}`,
        });
      }
      if (call?.operation === "confirm")
        return confirmationResponse(brokerSaysConnected);
      const apps = answerAppsApi(input, init, FIXTURE);
      if (apps) return apps;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  // happy-dom does not navigate: the one act a sign-in press ends in is watched here.
  Object.defineProperty(window.location, "href", {
    configurable: true,
    get: () => "http://localhost/",
    set: (value: string) => {
      navigations.push(String(value));
    },
  });
});
afterEach(() => {
  global.fetch = originalFetch;
  delete (window.location as unknown as Record<string, unknown>).href;
});

/*
 * `.update()` merges into the exported route objects, which every other file in this bun process
 * shares, so each is captured and put back (as `sign-in-reconnect-one-press.test.tsx` does).
 */
function captureRouteState(route: object): Record<string, unknown> {
  return { ...route, options: { ...(route as { options: object }).options } };
}
function restoreRouteState(route: object, snapshot: Record<string, unknown>) {
  for (const key of Object.keys(route)) {
    if (!(key in snapshot)) delete (route as Record<string, unknown>)[key];
  }
  Object.assign(route, snapshot);
}
const pristine = [
  [AppPageRoute, captureRouteState(AppPageRoute)],
  [ConnectionsRoute, captureRouteState(ConnectionsRoute)],
] as const;
afterEach(() => {
  for (const [route, snapshot] of pristine)
    restoreRouteState(route, captureRouteState(snapshot));
});

function client(): QueryClient {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queries.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    hostedSignIn: true,
  });
  queries.setQueryData(authKeys.currentUser(), {
    id: "usr_member",
    email: "member@example.com",
    name: "Member",
    role: "member",
  } as never);
  queries.setQueryData(identityKeys.links(), []);
  queries.setQueryData(identityKeys.providers(), {
    slack: false,
    github: false,
  });
  return queries;
}

/** Apps and an app's page under it, the real routes, starting at `at`. */
function drawConnections(at: string) {
  window.history.replaceState(null, "", at);
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const app = createRoute({
    id: "/_app",
    getParentRoute: () => authed,
    component: Outlet,
  });
  const connections = createRoute({
    path: "/connections",
    getParentRoute: () => app,
    component: Outlet,
  });
  const list = (
    ConnectionsRoute as unknown as { update: (o: unknown) => unknown }
  ).update({ id: "/", path: "/", getParentRoute: () => connections });
  const page = (
    AppPageRoute as unknown as { update: (o: unknown) => unknown }
  ).update({ id: "/$key", path: "/$key", getParentRoute: () => connections });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([
        app.addChildren([
          connections.addChildren([list as never, page as never]),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const view = render(
    <QueryClientProvider client={client()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

const refusedNotice = (view: ReturnType<typeof render>) =>
  view.container.querySelector<HTMLElement>("[data-connect-refused]");

test.each([
  // The person said no, or the app only lets in apps it approved.
  "reason=refused&code=access_denied",
  // The person has to allow it (Microsoft Entra's answer when they may not consent alone).
  "reason=refused&code=consent_required",
  // The app had a problem on its side.
  "reason=refused&code=server_error",
  "reason=expired",
  "reason=not-redeemed",
  // A code this build does not know reads as the plain failure, never as words off the address.
  "reason=%3Cb%3Eyou%20were%20hacked%3C%2Fb%3E",
  // An older server's bare failure, for an app it named.
  "",
])(
  "Apps: a sign-in that came back without an account (%s) says so, and Connect again starts it in place",
  async (failure) => {
    const { view, router } = drawConnections(
      `/connections?connected=failed&app=notion${failure ? `&${failure}` : ""}`,
    );
    const button = await view.findByRole("button", { name: "Connect again" });
    const notice = refusedNotice(view);
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(notice?.dataset.connectRefused).toBe("notion");
    expect(notice?.textContent).not.toContain("hacked");
    // The report is news once: it leaves the address, and the notice stays.
    await waitFor(() =>
      expect(router.state.location.href).toBe("/connections"),
    );
    expect(refusedNotice(view)).not.toBeNull();

    fireEvent.click(button);

    await waitFor(() =>
      expect(navigations).toEqual(["https://sign-in.example/notion"]),
    );
    expect(connects).toEqual(["notion"]);
  },
);

test("Apps: an older callback's bare connected=failed still says it failed, as it always did, with nothing to press", async () => {
  const { view } = drawConnections("/connections?connected=failed");
  expect(await view.findByText(/Couldn't connect that account/)).toBeTruthy();
  expect(refusedNotice(view)?.getAttribute("role")).toBe("alert");
  await view.findByRole("searchbox", { name: "Search connectors" });
  expect(view.queryByRole("button", { name: "Connect again" })).toBeNull();
});

test("Apps: a key no app here has offers nothing to press", async () => {
  const { view } = drawConnections(
    "/connections?connected=failed&app=toString&reason=refused&code=access_denied",
  );
  expect(await view.findByRole("alert")).toBeTruthy();
  await view.findByRole("searchbox", { name: "Search connectors" });
  await settleReactWork();
  expect(view.queryByRole("button", { name: "Connect again" })).toBeNull();
});

test.each([
  // Only an admin can set the app up for signing in.
  "reason=not-set-up",
  // The sign-in came back from a different sign-in service; an admin checks the app.
  "reason=wrong-issuer",
  // This browser is another account's: Connect again here would connect theirs.
  "reason=other-person",
  // Started in an organization the person can't connect it in now; its admin decides that.
  "reason=other-organization",
  // The app won't give the access OpenBot asked for; its owner decides that.
  "reason=refused&code=invalid_scope",
])(
  "Apps: a failure another press can't fix (%s) says what to do and offers no Connect again",
  async (failure) => {
    const { view } = drawConnections(
      `/connections?connected=failed&app=notion&${failure}`,
    );
    expect((await view.findByRole("alert")).textContent).toContain("Notion");
    await settleReactWork();
    expect(refusedNotice(view)?.dataset.connectRefused).toBe("notion");
    expect(view.queryByRole("button", { name: "Connect again" })).toBeNull();
  },
);

test("Apps: once the app is connected, the failure that came back is no longer said", async () => {
  rows = [{ serverId: "notion", scope: "" }];
  const { view } = drawConnections(
    "/connections?connected=failed&app=notion&reason=refused&code=access_denied",
  );
  await view.findByRole("searchbox", { name: "Search connectors" });
  await settleReactWork();
  await waitFor(() => expect(refusedNotice(view)).toBeNull());
  expect(view.queryByRole("button", { name: "Connect again" })).toBeNull();
});

test("Apps: an app and a reason without connected=failed say nothing", async () => {
  const { view, router } = drawConnections(
    "/connections?app=notion&reason=refused&code=access_denied",
  );
  await view.findByRole("searchbox", { name: "Search connectors" });
  await waitFor(() => expect(router.state.location.href).toBe("/connections"));
  await settleReactWork();
  expect(refusedNotice(view)).toBeNull();
  expect(view.queryByText(/Couldn't connect that account/)).toBeNull();
});

test("an app's page: a directory sign-in that came back failed says so, and Connect again starts it in place", async () => {
  const { view } = drawConnections("/connections/composio-gmail?status=failed");
  const button = await view.findByRole("button", { name: "Connect again" });
  const notice = refusedNotice(view);
  expect(notice?.dataset.connectRefused).toBe("composio-gmail");
  expect(notice?.getAttribute("role")).toBe("alert");
  // Said once: the page's plain sentence for the same report isn't drawn beside it.
  expect(view.getAllByRole("alert")).toHaveLength(1);

  fireEvent.click(button);

  // The sign-in is asked for from here; OpenBot's step before the directory's page comes next.
  await waitFor(() => expect(connects).toEqual(["composio-gmail"]));
});

test("an app's page: status=failed never outvotes the directory, so an account that is live says nothing", async () => {
  rows = [{ serverId: "composio-gmail", scope: "" }];
  brokerSaysConnected = true;
  const { view } = drawConnections("/connections/composio-gmail?status=failed");
  expect(await view.findByRole("button", { name: /Disconnect/ })).toBeTruthy();
  expect(refusedNotice(view)).toBeNull();
});
