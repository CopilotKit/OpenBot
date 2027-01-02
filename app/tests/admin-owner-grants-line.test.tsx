import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { Route as AdminPluginRoute } from "@/routes/_authed/admin/plugins/$key";
import { Route as PluginsIndexRoute } from "@/routes/_authed/admin/plugins/index";
import { type AppsFixture, answerAppsApi, type TodayServer } from "./apps-api";
import { answerBotsList } from "./bots-api";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * The admin app page's "Bot owners can give it to their Bots" line says what letting owners decide
 * means for the app's account: on a shared account, an owner's grant lets their Bot use the team
 * account.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

const APP = "gmail";

function server(shared: boolean, ownerGrants: "any" | "admin"): TodayServer {
  return {
    authScheme: "OAUTH2",
    id: APP,
    title: "Gmail",
    vendor: "Google",
    url: "https://example.invalid",
    summary: "Mail.",
    docsUrl: "",
    provenance: "composio",
    hasCredential: false,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: null,
    dynamicClient: false,
    accountMode: shared ? "shared" : null,
    sharedVendorConnected: false,
    ownerGrants,
    ownerGrantsChosen: null,
    tools: [],
    withdrawn: [],
  };
}

function install(setup: { shared: boolean; ownerGrants: "any" | "admin" }) {
  const page: AppsFixture = {
    catalogue: [],
    servers: [server(setup.shared, setup.ownerGrants)],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: true,
    authorizesPerAction: false,
    provider: "composio",
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
      status,
    });
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0] ?? "";
    const apps = answerAppsApi(input, init, page);
    if (apps) return apps;
    if (path.startsWith("/api/plugins/connections"))
      return json({ connections: [], redirectUri: null });
    const bots = answerBotsList(path, init, { visible: [] });
    if (bots) return bots;
    return json({ error: "unexpected" }, 404);
  }) as typeof fetch;
}

function renderScreen() {
  const rootRoute = createRootRoute({ component: Outlet });
  // The app page, whole, beside an empty list, under their real ids (tests/real-route-ids.ts).
  const router = createRouter({
    routeTree: routeTreeWith(rootRoute, [
      real(PluginsIndexRoute, { component: () => null }),
      real(AdminPluginRoute, { take: "all" }),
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

const cases = [
  {
    shared: true,
    ownerGrants: "any",
    line: "Bot owners who give it to their Bots let those Bots use the shared account.",
  },
  {
    shared: false,
    ownerGrants: "any",
    line: "People can let Bots they own use it, on the account of whoever is asking.",
  },
  {
    shared: true,
    ownerGrants: "admin",
    line: "Only an admin can give it to a Bot.",
  },
] as const;

for (const { shared, ownerGrants, line } of cases) {
  test(`a ${shared ? "shared" : "personal"} app whose rule is ${ownerGrants} says: ${line}`, async () => {
    install({ shared, ownerGrants });
    const view = renderScreen();
    expect(await view.findByText(line)).toBeTruthy();
  });
}
