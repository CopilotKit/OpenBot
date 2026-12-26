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
import { cleanup, render } from "@testing-library/react";
import { Route as AdminPluginRoute } from "@/routes/_authed/admin/plugins/$key";
import { type AppsFixture, answerAppsApi, type TodayServer } from "./apps-api";
import { answerBotsList } from "./bots-api";
import {
  confirmationResponse,
  connectionPage,
  MY_CONNECTIONS_PATH,
  sharedConnectionPath,
  sharedConnectionResponse,
} from "./connections-api";

/**
 * The admin app-detail page's brokered row, on each broker (spec D11).
 *
 * The row is drawn by `BrokeredAccountRow`, which is told the provider by its caller.
 * The page already knows the provider, so it must tell the row — in both places it draws one (the
 * personal row and the Shared-mode team row). Arcade is scanned over text AND markup; Composio's
 * affected sentence is pinned as an exact string.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

const APP = "gmail";

function captureRouteState(route: object): Record<string, unknown> {
  return { ...route, options: { ...(route as { options: object }).options } };
}
function restoreRouteState(
  route: object,
  snapshot: Record<string, unknown>,
): void {
  for (const key of Object.keys(route)) {
    if (!(key in snapshot)) {
      delete (route as Record<string, unknown>)[key];
    }
  }
  Object.assign(route, snapshot);
}
const pristine = captureRouteState(AdminPluginRoute);
let snapshot: Record<string, unknown>;
beforeEach(() => {
  snapshot = captureRouteState(pristine);
});
afterEach(() => {
  restoreRouteState(AdminPluginRoute, snapshot);
});

type Provider = "composio" | "arcade";

function server(provider: Provider, shared: boolean): TodayServer {
  return {
    authScheme: "OAUTH2",
    id: APP,
    title: "Gmail",
    vendor: "Google",
    url: provider === "arcade" ? "arcade://gmail" : "https://example.invalid",
    summary: "Mail.",
    docsUrl: "",
    provenance: provider,
    hasCredential: false,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: null,
    dynamicClient: false,
    accountMode: shared ? "shared" : null,
    sharedVendorConnected: false,
    ownerGrants: shared ? "admin" : "any",
    ownerGrantsChosen: null,
    tools: [],
    withdrawn: [],
  };
}

/** Every request the page made, as `METHOD path`. */
const asked: string[] = [];

function install(setup: {
  provider: Provider;
  shared: boolean;
  configured: boolean;
  overrides?: Partial<TodayServer>;
}) {
  asked.length = 0;
  const page: AppsFixture = {
    catalogue: [],
    servers: [{ ...server(setup.provider, setup.shared), ...setup.overrides }],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: setup.configured,
    authorizesPerAction: setup.provider === "arcade",
    provider: setup.provider,
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
      status,
    });
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0] ?? "";
    asked.push(`${init?.method ?? "GET"} ${path}`);
    const apps = answerAppsApi(input, init, page);
    if (apps) return apps;
    if (path.startsWith(MY_CONNECTIONS_PATH)) return connectionPage([]);
    // The app's one shared account, connected by an admin, which the team row reads on its own.
    if (path === sharedConnectionPath(APP))
      return sharedConnectionResponse({
        appId: APP,
        connected: true,
        connectedBy: "ops@acme.test",
        displayName: "Acme Workspace",
        verified: true,
      });
    if (path === sharedConnectionPath(APP, "confirm"))
      return confirmationResponse(true);
    const bots = answerBotsList(path, init, { visible: [] });
    if (bots) return bots;
    return json({ error: "unexpected" }, 404);
  }) as typeof fetch;
}

function renderScreen() {
  const rootRoute = createRootRoute({ component: Outlet });
  const authedRoute = createRoute({
    id: "/_authed",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const adminRoute = createRoute({
    path: "/admin",
    getParentRoute: () => authedRoute,
    component: Outlet,
  });
  const indexRoute = createRoute({
    path: "/plugins/",
    getParentRoute: () => adminRoute,
    component: () => null,
  });
  const wired = (
    AdminPluginRoute as unknown as {
      update: (options: unknown) => typeof AdminPluginRoute;
    }
  ).update({
    id: "/plugins/$key",
    path: "/plugins/$key",
    getParentRoute: () => adminRoute,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([adminRoute.addChildren([indexRoute, wired])]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/admin/plugins/${APP}`] }),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** Every string the page puts in front of anyone: its text AND its markup, attributes included. */
function everythingRendered(view: ReturnType<typeof render>): string {
  return `${view.container.textContent ?? ""}\n${view.container.innerHTML}`;
}

/** Waits for the row only, whichever broker it names: the assertions below do the judging. */
const WAIT_FOR_ROW = /^Set [A-Z]+_API_KEY on this deployment\./;

const COMPOSIO_KEY_MISSING =
  "Set COMPOSIO_API_KEY on this deployment. Until then, this account can't be connected or disconnected here. The connector stays turned on, and its tool grants still stand.";
const ARCADE_KEY_MISSING =
  "Set ARCADE_API_KEY on this deployment. Until then, this account can't be connected or disconnected here. The connector stays turned on, and its tool grants still stand.";

for (const shared of [false, true]) {
  const row = shared ? "team row" : "personal row";

  test(`on an Arcade deployment the admin page's brokered ${row} says nothing of Composio`, async () => {
    install({ provider: "arcade", shared, configured: false });
    const view = renderScreen();
    await view.findByText(WAIT_FOR_ROW);
    const rendered = everythingRendered(view);
    expect(rendered).not.toMatch(/composio/i);
    expect(rendered).not.toContain("COMPOSIO_API_KEY");
    expect(rendered).toContain(ARCADE_KEY_MISSING);
  });

  test(`on a Composio deployment the admin page's brokered ${row} renders its sentence verbatim`, async () => {
    install({ provider: "composio", shared, configured: false });
    const view = renderScreen();
    await view.findByText(WAIT_FOR_ROW);
    expect(view.container.textContent).toContain(COMPOSIO_KEY_MISSING);
  });
}

/*
 * AN APP THAT CAN ONLY HOLD A SHARED ACCOUNT (it signs in with the deployment's own client) is
 * offered no personal Connect, and once Shared no way back to Personal. Read off `sharedOnly` on
 * the listing, never off the app's name; the server refuses a personal connect whatever is drawn.
 */
const SHARED_ONLY = {
  authScheme: "S2S_OAUTH2",
  sharedOnly: true,
  title: "Store",
} as const;

test("an app that can only hold a shared account offers no personal Connect, only the switch to shared", async () => {
  install({
    provider: "composio",
    shared: false,
    configured: true,
    overrides: { ...SHARED_ONLY, accountMode: "personal" },
  });
  const view = renderScreen();
  await view.findByText(/connects only as one shared account/);
  expect(view.queryByRole("button", { name: /^Connect(?: |$)/ })).toBeNull();
  expect(view.getByRole("button", { name: "Make shared" })).toBeTruthy();
});

test("an app that can only hold a shared account, once shared, cannot be made personal", async () => {
  install({
    provider: "composio",
    shared: true,
    configured: true,
    overrides: SHARED_ONLY,
  });
  const view = renderScreen();
  await view.findByText(/so it can't be made personal/);
  expect(view.queryByRole("button", { name: "Make personal" })).toBeNull();
});

test("a Shared app's team row reads the app's shared account, and confirms that account, never the admin's own", async () => {
  install({ provider: "composio", shared: true, configured: true });
  const view = renderScreen();
  await view.findByText(
    /Connected as Acme Workspace by ops@acme\.test\. Every Bot with these tools acts as this account\./,
  );
  expect(asked).toContain(`GET ${sharedConnectionPath(APP)}`);
  expect(asked).toContain(`POST ${sharedConnectionPath(APP, "confirm")}`);
  expect(
    asked.filter((call) => call.includes("/people/me/connections/")),
  ).toEqual([]);
});
