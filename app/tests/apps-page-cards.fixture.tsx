import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as DirectoryRoute } from "@/routes/_authed/_app/connections.browse.composio";
import { Route as AppsRoute } from "@/routes/_authed/_app/connections.index";
import { ME_PATH, meBody } from "./accounts-api";
import {
  APPS_PATH,
  answerAppsApi,
  appBody,
  type TodayCatalogueItem,
  type TodayServer,
} from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { connectionPage, MY_CONNECTIONS_PATH } from "./connections-api";

/**
 * Apps, the real page, for apps-page-cards-browser.test.tsx to bundle and load in a browser, with
 * the directory it leads to. The personal edition, whose one person adds and connects: Notion
 * connected, Parallel Search on, Exa to connect, Firecrawl to set up, and a directory. The server is
 * this file's `fetch`; an app added is on from then, and every write is kept in `window.writes`.
 * Where an app's page, Add custom MCP and the Vault would open, a heading says which.
 */
setCurrentOrganization("default");

const CATALOGUE: TodayCatalogueItem[] = [
  {
    key: "notion",
    title: "Notion",
    summary: "Your pages and databases.",
    auth: "user-oauth",
    oneStep: true,
  },
  {
    key: "parallel-search",
    title: "Parallel Search",
    summary: "Public-web search and source extraction.",
    auth: "none",
  },
  {
    key: "exa",
    title: "Exa Search",
    summary: "Search the web by meaning, with Exa.",
    auth: "none",
    oneStep: true,
  },
  {
    key: "firecrawl",
    title: "Firecrawl",
    summary: "Public-web search and page scraping.",
    auth: "deployment-bearer",
  },
];

const added = (key: string): TodayServer => ({
  id: key,
  title: CATALOGUE.find((entry) => entry.key === key)?.title ?? key,
  provenance: "first-party",
});
let servers: TodayServer[] = [added("notion"), added("parallel-search")];

const writes: string[] = [];
(window as unknown as { writes: string[] }).writes = writes;

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.href);
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET") {
    writes.push(`${method} ${url.pathname}`);
    if (url.pathname === APPS_PATH) {
      const { directoryEntryId } = JSON.parse(String(init?.body)) as {
        directoryEntryId: string;
      };
      const app = added(directoryEntryId.replace(/^catalogue:/, ""));
      servers = [...servers, app];
      return Response.json(appBody(app), { status: 201 });
    }
    return Response.json({ detail: "Not served." }, { status: 404 });
  }
  if (url.pathname === APP_ACCESS_REQUESTS_PATH)
    return appAccessRequestsResponse([]);
  if (url.pathname.startsWith(MY_CONNECTIONS_PATH))
    return connectionPage([{ serverId: "notion" }]);
  if (url.pathname === ME_PATH)
    return Response.json(
      meBody({
        user: {
          id: "dana",
          name: "Dana Whitfield",
          email: "dana@example.com",
          role: "admin",
          onboarding: null,
        } as never,
      }),
    );
  const answered = answerAppsApi(url, init, {
    servers,
    catalogue: CATALOGUE,
    composioConfigured: true,
    provider: "composio",
    botsMayCallBack: true,
    directory: [
      {
        slug: "linear",
        name: "Linear",
        description: "Issues and projects.",
        logo: null,
        categories: [],
        actionCount: 20,
        connection: { kind: "consent" },
      },
    ],
  });
  if (answered) return answered;
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "personal",
});
queryClient.setQueryDefaults(identityKeys.links(), { staleTime: Infinity });
queryClient.setQueryDefaults(identityKeys.providers(), { staleTime: Infinity });
queryClient.setQueryData(identityKeys.links(), []);
queryClient.setQueryData(identityKeys.providers(), {
  slack: false,
  github: false,
});

const root = createRootRoute({
  component: () => (
    <main className="min-h-svh">
      <Outlet />
    </main>
  ),
});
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
// Wired the way the generated route tree wires a file route (app/src/routeTree.gen.ts).
const wire = (
  route: { update: (options: never) => unknown },
  path: string,
): AnyRoute =>
  route.update({
    id: path,
    path,
    getParentRoute: () => app,
  } as never) as AnyRoute;
/** Where a page the test doesn't draw would open: its heading only. */
const elsewhere = (path: string, name: string) =>
  createRoute({
    path,
    getParentRoute: () => app,
    component: () => <h1>{name}</h1>,
  });
const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: root.addChildren([
    authed.addChildren([
      app.addChildren([
        wire(AppsRoute, "/connections/"),
        wire(DirectoryRoute, "/connections/browse/composio"),
        elsewhere("/connections/new", "Add custom MCP"),
        elsewhere("/connections/$key", "An app's page"),
        elsewhere("/settings/vault", "Vault"),
      ]),
    ]),
  ]),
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
