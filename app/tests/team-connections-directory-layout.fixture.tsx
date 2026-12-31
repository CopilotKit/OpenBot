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
import { PageArrival } from "@/components/layout/page-arrival";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { UpdateAppRequest } from "@/lib/api/generated/model";
import { identityKeys } from "@/lib/identity/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { Route as ConnectionRoute } from "@/routes/_authed/_app/connections.$key";
import { Route as BrowseRoute } from "@/routes/_authed/_app/connections.browse.composio";
import { Route as ConnectionsRoute } from "@/routes/_authed/_app/connections.index";
import { Route as AddServerRoute } from "@/routes/_authed/_app/connections.new";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
} from "./admin-settings-api";
import {
  APPS_PATH,
  answerAppsApi,
  appBody,
  type TodayDirectoryApp,
  type TodayServer,
  updateAppBody,
} from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequest,
  appAccessRequestResponse,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import {
  connectionPage,
  MY_CONNECTIONS_PATH,
  myConnectionPath,
  startResponse,
} from "./connections-api";
import {
  MEMBERS_PATH,
  membersResponse,
  organizationMember,
} from "./organizations-api";

/**
 * OpenBot Cloud's Connections, the team edition, as a page of its own for
 * team-connections-directory-layout.test.tsx to bundle and load in a browser: the real Connections,
 * Browse apps and app pages, with this page playing the server. `?role=member` signs a member in
 * (an admin otherwise), `?theme=dark` draws it dark, and `?asked=<slug>` is a request this member
 * filed for that app before, still waiting. Notion and Rootly are added; Slack, PostHog and Linear
 * are in the directory and not. What the page did is kept in order on `window.__events`.
 */
type Page = Window & { __events: string[]; __bodies: unknown[] };
const page = window as unknown as Page;
page.__events = [];
/** The bodies of createApp and updateApp, in order. */
page.__bodies = [];
setCurrentOrganization("default");

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const role = params.get("role") === "member" ? "member" : "admin";
// The organization's apps switch: locked down unless `?apps=open`, as a member's Request is locked down's.
const lockedDown = params.get("apps") !== "open";

const directoryApp = (
  slug: string,
  name: string,
  kind: TodayDirectoryApp["connection"]["kind"],
): TodayDirectoryApp => ({
  slug,
  name,
  description: `${name} for your Bots.`,
  logo: null,
  categories: [],
  actionCount: 12,
  connection: { kind },
});
const DIRECTORY = [
  directoryApp("notion", "Notion", "consent"),
  directoryApp("rootly", "Rootly", "fields"),
  directoryApp("slack", "Slack", "consent"),
  directoryApp("posthog", "PostHog", "fields"),
  directoryApp("linear", "Linear", "consent"),
];
const added = (slug: string): TodayServer => ({
  id: `composio-${slug}`,
  title: DIRECTORY.find((app) => app.slug === slug)?.name ?? slug,
  vendor: "composio",
  url: `composio://${slug}`,
  summary: "",
  docsUrl: "",
  provenance: "composio",
  hasCredential: false,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "admin@example.com",
  dynamicClient: false,
  authScheme: slug === "rootly" || slug === "posthog" ? "API_KEY" : "OAUTH2",
  tools: [],
  withdrawn: [],
  accountMode: "personal",
});
/**
 * `?added=address` adds two servers by their address, as the OpenBot Cloud report of 2026-12-09
 * had: Clay, which signs each person in and this person hasn't, and Sample RevOps data, which needs
 * no account.
 */
const byAddress = (
  id: string,
  title: string,
  url: string,
  signIn: boolean,
): TodayServer => ({
  id,
  title,
  vendor: new URL(url).host,
  url,
  summary: "",
  docsUrl: "",
  provenance: "custom",
  hasCredential: false,
  toolsRefreshedAt: "2026-12-09T17:41:03.000Z",
  lastError: null,
  addedBy: "admin@example.com",
  dynamicClient: signIn,
  signIn,
  tools: [{ name: "search", description: "Search." }],
  withdrawn: [],
});
let servers = [
  added("notion"),
  added("rootly"),
  ...(params.get("added") === "address"
    ? [
        byAddress("clay-mcp", "Clay", "https://api.clay.com/v3/mcp", true),
        byAddress(
          "sample-revops-data",
          "Sample RevOps data",
          "https://trading-published-selections-gourmet.trycloudflare.com/mcp",
          false,
        ),
      ]
    : []),
];
const connected = ["composio-notion"];
/** A request this member filed before, for an app alone (`?asked=<slug>`), still waiting. */
const askedBefore = params.get("asked");
let requests = (
  askedBefore
    ? [
        appAccessRequest({
          id: `req_${askedBefore}`,
          appKey: askedBefore,
          appTitle:
            DIRECTORY.find((app) => app.slug === askedBefore)?.name ?? "",
          kind: "enable",
          agentId: null,
          botName: null,
        }),
      ]
    : []
) as ReturnType<typeof appAccessRequest>[];

/** The organization's admins, owners first, whom a member's request goes to. */
const MEMBERS = [
  organizationMember("Sam Lee", "sam@northwind.test", "member"),
  organizationMember("Ines Duarte", "ines@northwind.test", "admin"),
  organizationMember("Priya Raman", "priya@northwind.test", "owner"),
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
      localEvaluation: false,
      edition: "team",
      hostedSignIn: true,
    });
  if (path === ME_PATH)
    return meResponse({ user: { id: `usr_${role}`, role, name: role } });
  if (path === APPS_SETTING_PATH) return appsSettingResponse(lockedDown);
  if (path === MEMBERS_PATH) return membersResponse(url.toString(), MEMBERS);
  if (method === "POST" && path === APPS_PATH) {
    const body = JSON.parse(String(init?.body)) as {
      from?: "directory" | "address";
      directoryEntryId?: string;
      title?: string;
      url?: string;
      visibility?: "private" | "public";
    };
    page.__bodies.push(body);
    const app =
      body.from === "address"
        ? {
            ...byAddress(
              String(body.title)
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-"),
              String(body.title),
              String(body.url),
              false,
            ),
            addedBy: `${role}@northwind.test`,
            visibility: body.visibility ?? ("private" as const),
          }
        : added(String(body.directoryEntryId).replace(/^directory:/, ""));
    servers = [...servers, app];
    return Response.json(appBody(app), { status: 201 });
  }
  if (method === "PATCH" && path.startsWith(`${APPS_PATH}/`)) {
    const id = decodeURIComponent(path.slice(APPS_PATH.length + 1));
    const body = JSON.parse(String(init?.body)) as UpdateAppRequest;
    page.__bodies.push(body);
    const standing = servers.find((server) => server.id === id);
    if (standing) return Response.json(updateAppBody(standing, body));
  }
  if (method === "DELETE" && path.startsWith(`${APPS_PATH}/`)) {
    const id = decodeURIComponent(path.slice(APPS_PATH.length + 1));
    servers = servers.filter((server) => server.id !== id);
    return new Response(null, { status: 204 });
  }
  if (path === APP_ACCESS_REQUESTS_PATH) {
    if (method === "POST") {
      const body = JSON.parse(String(init?.body)) as { appId: string };
      const filed = appAccessRequest({
        id: `req_${body.appId}`,
        appKey: body.appId,
        appTitle: DIRECTORY.find((app) => app.slug === body.appId)?.name ?? "",
        kind: "enable",
        agentId: null,
        botName: null,
      });
      requests = [...requests, filed];
      return appAccessRequestResponse(filed);
    }
    return appAccessRequestsResponse(requests);
  }
  if (method === "POST" && path.endsWith("/connect")) {
    const id = path.split("/").at(-2) ?? "";
    if (path === myConnectionPath(id, "connect"))
      return startResponse({
        authorizationUrl: `https://sign-in.example/${id}`,
      });
  }
  if (path.startsWith(MY_CONNECTIONS_PATH))
    return connectionPage(
      connected.map((serverId) => ({
        serverId,
        connectedAt: "2026-11-23T00:00:00.000Z",
      })),
    );
  const answered = answerAppsApi(url, init, {
    servers,
    directory: DIRECTORY,
    composioConfigured: true,
    provider: "composio",
    botsMayCallBack: true,
  });
  if (answered) return answered;
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

/** The tab a sign-in claims, recorded rather than opened. */
window.open = (() => {
  page.__events.push("tab claimed");
  const tab = {
    opener: null as unknown,
    closed: false,
    location: { replace: (to: string) => page.__events.push(`tab to ${to}`) },
    close: () => {
      tab.closed = true;
    },
    focus: () => {},
  };
  return tab as unknown as Window;
}) as typeof window.open;

queryClient.setDefaultOptions({ queries: { retry: false } });
// GitHub and Slack aren't offered here: answered once, and never asked again.
queryClient.setQueryDefaults(identityKeys.links(), { staleTime: Infinity });
queryClient.setQueryDefaults(identityKeys.providers(), {
  staleTime: Infinity,
});
queryClient.setQueryData(identityKeys.links(), []);
queryClient.setQueryData(identityKeys.providers(), {
  slack: false,
  github: false,
});
// The organization this person works in, by name: Northwind.
queryClient.setQueryDefaults(organizationKeys.mine(), { staleTime: Infinity });
queryClient.setQueryData(organizationKeys.mine(), {
  organizations: [{ id: "default", name: "Northwind", role }],
  canCreate: false,
  currentId: "default",
} as never);

const root = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <Outlet />
    </div>
  ),
});
const authed = createRoute({
  id: "/_authed",
  getParentRoute: () => root,
  component: Outlet,
});
const shell = createRoute({
  id: "/_app",
  getParentRoute: () => authed,
  component: () => (
    <PageArrival>
      <Outlet />
    </PageArrival>
  ),
});
const routed = (route: unknown, path: string) =>
  (route as { update: (o: unknown) => unknown }).update({
    id: path,
    path,
    getParentRoute: () => shell,
  }) as never;
const router = createRouter({
  routeTree: root.addChildren([
    authed.addChildren([
      shell.addChildren([
        routed(ConnectionsRoute, "/connections/"),
        routed(BrowseRoute, "/connections/browse/composio"),
        routed(AddServerRoute, "/connections/new"),
        routed(ConnectionRoute, "/connections/$key"),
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
