import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ConnectionsAppRoute } from "@/routes/_authed/_app/connections.$key";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
} from "./admin-settings-api";
import { answerAppsApi, type TodayServer } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import {
  accountsPage,
  connectionPage,
  connectionResponse,
  connectionsCall,
  disconnectionResponse,
  startResponse,
  type TodayConnection,
} from "./connections-api";

/**
 * Fireflies.ai and Google Sheets on OpenBot Desktop, each app's page under Apps, as a page of its
 * own for sign-in-app-disconnect-layout.test.tsx to bundle and load in a browser. The app's own route
 * for an app's page sits at `/connections/$key`, which in the personal edition is the whole app, with
 * this page playing the server.
 *
 * Fireflies is added as its own MCP server, which signs each person in; Google Sheets is from the
 * directory. Both are connected. `?answer=not-asked` answers a disconnect as the server does where
 * the app couldn't be asked to end the access, and `?theme=dark` draws it dark. Every write the page
 * sends is kept in order on `window.__events`.
 */
type Page = Window & { __events: string[] };
const page = window as unknown as Page;
page.__events = [];
setCurrentOrganization("default");

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const notAsked = params.get("answer") === "not-asked";

const fireflies: TodayServer = {
  id: "fireflies",
  title: "Fireflies.ai",
  vendor: "api.fireflies.ai",
  url: "https://api.fireflies.ai/mcp",
  provenance: "custom",
  signIn: true,
  dynamicClient: true,
  accountMode: null,
  ownerGrants: "any",
  everyBot: true,
  tools: [
    {
      name: "fireflies_get_transcripts",
      description: "List your meeting transcripts.",
      effect: "read",
      grantedTo: ["assistant"],
    },
  ],
};
const sheets: TodayServer = {
  id: "composio-googlesheets",
  title: "Google Sheets",
  url: "composio://googlesheets",
  provenance: "composio",
  authScheme: "OAUTH2",
  accountMode: "personal",
  ownerGrants: "any",
  everyBot: true,
  tools: [
    {
      name: "GOOGLESHEETS_BATCH_GET",
      description: "Read values from a spreadsheet.",
      effect: "read",
      grantedTo: ["assistant"],
    },
  ],
};

let rows: TodayConnection[] = [
  { serverId: "fireflies", scope: "" },
  {
    serverId: "composio-googlesheets",
    verified: true,
    verifiedAt: "2026-11-20T09:00:00.000Z",
    probe: null,
    checkable: false,
    canAddAccount: true,
  },
];

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  if (!path.startsWith("/api/")) return original(input, init);
  if (method !== "GET") page.__events.push(`${method} ${path}`);
  if (path === DEPLOYMENT_PATH)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: true,
      edition: "personal",
    });
  if (path === ME_PATH)
    return meResponse({ user: { id: "usr_me", role: "admin", name: "Me" } });
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  const call = connectionsCall(path, init);
  if (call?.operation === "list") return connectionPage(rows);
  if (call?.operation === "get") {
    const row = rows.find((held) => held.serverId === call.appId);
    if (row) return connectionResponse(row);
  }
  if (call?.operation === "accounts")
    return accountsPage([
      {
        id: "acct-1",
        identity: "me@example.com",
        label: "me@example.com",
        isDefault: true,
        connectedAt: "2026-11-20T09:00:00.000Z",
      },
    ]);
  if (call?.operation === "disconnect") {
    rows = rows.filter((row) => row.serverId !== call.appId);
    return disconnectionResponse(!notAsked);
  }
  if (call?.operation === "connect")
    return startResponse({
      authorizationUrl: `https://sign-in.example/${call.appId}`,
    });
  if (call?.operation === "confirm") return Response.json({ connected: true });
  const apps = answerAppsApi(input, init, {
    servers: [fireflies, sheets],
    catalogue: [],
    botsMayCallBack: true,
    redirectUri: "https://openbot.example/callback",
    composioConfigured: true,
    provider: "composio",
  });
  if (apps) return apps;
  const bots = answerBotsList(input, init, { visible: [] });
  if (bots) return bots;
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });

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
  component: () => (
    <div className="min-h-svh bg-background text-foreground">
      <Outlet />
    </div>
  ),
});
const connectionsIndex = createRoute({
  path: "/",
  getParentRoute: () => connections,
  component: () => <p>Connectors</p>,
});
const appPage = (
  ConnectionsAppRoute as unknown as { update: (options: unknown) => unknown }
).update({ id: "/$key", path: "/$key", getParentRoute: () => connections });
const router = createRouter({
  routeTree: root.addChildren([
    authed.addChildren([
      app.addChildren([
        connections.addChildren([connectionsIndex, appPage as never]),
      ]),
    ]),
  ]),
  history: createBrowserHistory(),
});

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
