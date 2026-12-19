import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { HostTokenPage } from "@/components/manage/host-token-page";
import { PluginPage } from "@/components/manage/plugin-page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { pluginKeys } from "@/lib/plugins/queries";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import {
  type AppsFixture,
  answerAppsApi,
  seedAppReads,
  type TodayServer,
} from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { connectionPage, MY_CONNECTIONS_PATH } from "./connections-api";

/**
 * Admin's page of an app added by its address and reached as the person asking, for
 * reached-as-the-person-browser.test.tsx to bundle and load in a browser, in the team edition as an
 * admin. `?app=orders` is a server reached through the app OpenBot is part of (a token endpoint
 * on the host), and `?app=sharepoint` one reached through Microsoft Entra, for comparison.
 * `?app=wiki` is one that needs no key, where the deployment offers to reach it as the person instead
 * (`hostTokenApps`); its row opens that screen, `/admin/plugins/wiki/host-token`.
 * `?theme=dark` draws it dark.
 */
setCurrentOrganization("default");

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const key = params.get("app") ?? "orders";

const added: TodayServer = {
  id: "orders",
  title: "Orders",
  vendor: "Orders",
  url: "https://orders.example.com/mcp",
  summary: "",
  docsUrl: "",
  provenance: "custom",
  hasCredential: false,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "admin@example.com",
  dynamicClient: false,
  signIn: false,
  authScheme: null,
  tools: [],
  withdrawn: [],
  accountMode: null,
  ownerGrants: "any",
};

const FIXTURE: AppsFixture = {
  servers: [
    {
      ...added,
      hostTokenEndpoint: "https://auth.example.com/oauth/token",
      hostTokenScope: "orders:read",
    },
    {
      ...added,
      id: "sharepoint",
      title: "SharePoint",
      vendor: "SharePoint",
      url: "https://sharepoint.example.com/mcp",
      entraScope: "api://sharepoint-mcp/.default",
    },
    {
      ...added,
      id: "wiki",
      title: "Wiki",
      vendor: "Wiki",
      url: "https://wiki.example.com/mcp",
      hasCredential: false,
    },
  ],
  catalogue: [],
  composioConfigured: true,
  provider: "composio",
  botsMayCallBack: true,
  redirectUri: "https://openbot.example/callback",
};

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  if (path === ME_PATH)
    return meResponse({
      user: { id: "usr_admin", role: "admin", name: "Ines Duarte" },
    });
  if (path === MY_CONNECTIONS_PATH) return connectionPage([]);
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  // An organization with no teams, and the app given to none.
  if (path === "/api/v2/organizations/default/teams")
    return Response.json({ teams: [], canCreate: true, nextCursor: null });
  if (path.endsWith("/team-grants")) return Response.json({ teams: [] });
  const apps = answerAppsApi(url, init, FIXTURE);
  if (apps) return apps;
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  hostTokenApps: true,
});
seedAppReads(queryClient, FIXTURE);
queryClient.setQueryData(pluginKeys.connections(), { connections: [] });
queryClient.setQueryData(agentKeys.list(false), []);
queryClient.setQueryData(agentKeys.list(true), []);

/** The `$key` of whichever route is drawn, read without the app's route tree. */
function useKeyParam(): string {
  return (useParams({ strict: false }) as { key?: string }).key ?? "";
}

const root = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <Outlet />
    </div>
  ),
});
const first = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: () => <PluginPage pluginKey={key} />,
});
const appPage = createRoute({
  getParentRoute: () => root,
  path: "/admin/plugins/$key",
  component: function AppPage() {
    return <PluginPage pluginKey={useKeyParam()} />;
  },
});
const hostToken = createRoute({
  getParentRoute: () => root,
  path: "/admin/plugins/$key/host-token",
  component: function HostToken() {
    return <HostTokenPage pluginKey={useKeyParam()} />;
  },
});
const router = createRouter({
  routeTree: root.addChildren([first, appPage, hostToken]),
  history: createBrowserHistory(),
});

const mount = document.getElementById("root");
if (mount)
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
