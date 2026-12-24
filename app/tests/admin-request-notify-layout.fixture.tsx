import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authKeys } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as PluginsIndexRoute } from "@/routes/_authed/admin/plugins/index";
import { Route as NotificationsRoute } from "@/routes/_authed/settings/notifications";
import { PREFERENCES_PATH, preferencesResponse } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
  deploymentResponse,
  overviewResponse,
} from "./admin-settings-api";
import { answerAppsApi } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequest,
  appAccessRequestBody,
} from "./bot-grants-api";
import { notificationsResponse } from "./notifications-api";
import { CHECK_INS_PATH } from "./schedules-api";

/**
 * The screens an admin is told about requests for apps on, as pages of their own for
 * admin-request-notify-layout.test.tsx to bundle and load in a browser. This page plays the server.
 *
 * `/settings/notifications`: Settings, Notifications, for an admin, with push, email and Slack set
 * up, email turned off for requests. `/admin/plugins?request=req_notion`: Admin with its sidebar
 * and Apps, three requests waiting, the notice's request marked. `?request=req_gone`: a request no
 * longer waiting. `?theme=dark` draws it dark.
 */
setCurrentOrganization("default");

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");

const asked = new Date(Date.now() - 5 * 60_000).toISOString();
const REQUESTS = [
  appAccessRequest({ id: "req_gmail", createdAt: asked }),
  appAccessRequest({
    id: "req_notion",
    kind: "enable",
    appKey: "notion",
    appTitle: "Notion",
    agentId: "research",
    botName: "Research Assistant",
    requesterName: "Sam Lee",
    requesterEmail: "sam@example.com",
    urgent: true,
    note: "For the launch plan, due Friday",
    createdAt: asked,
  }),
  appAccessRequest({
    id: "req_calendar",
    appKey: "composio-googlecalendar",
    appTitle: "Google Calendar",
    botName: "Calendar Bot",
    actions: ["composio-googlecalendar/GOOGLECALENDAR_PATCH_EVENT"],
    createdAt: asked,
  }),
];

const reachability = {
  available: { push: true, slack: true, teams: false, sms: false },
  routing: { question: ["push", "slack"], appAccessRequest: ["push", "slack"] },
  // `?channels=none`: no way set up to tell an admin.
  appAccessRequestChannels:
    params.get("channels") === "none"
      ? []
      : [
          { id: "push", title: "Push" },
          { id: "email", title: "Email" },
          { id: "slack", title: "Slack" },
        ],
};

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  if (path === DEPLOYMENT_PATH) return deploymentResponse();
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
  const overview = overviewResponse(path, {
    settings: { mcpAllowlist: { enabled: false, servers: [] } },
    mcpServers: [
      { id: "composio-gmail", title: "Gmail", url: "composio://gmail" },
      { id: "notion", title: "Notion", url: "https://mcp.notion.com/mcp" },
    ],
  });
  if (overview) return overview;
  if (path === PREFERENCES_PATH)
    return preferencesResponse({
      preferences: {
        messageListEmphasis: "thread",
        selfHostBannerDismissed: true,
        narration: null,
        skin: "openbot",
        proactive: "on",
      },
    });
  if (path === CHECK_INS_PATH)
    return Response.json({ nextCursor: null, checkIns: [], allowed: true });
  if (path === APP_ACCESS_REQUESTS_PATH)
    return Response.json({
      appAccessRequests: REQUESTS.map(appAccessRequestBody),
      nextCursor: null,
    });
  if (path === "/api/plugins/connections")
    return Response.json({ connections: [], redirectUri: null });
  const apps = answerAppsApi(path, init, {
    servers: [
      {
        id: "composio-gmail",
        title: "Gmail",
        summary: "Read and send mail.",
        tools: [],
        lastError: null,
      },
      {
        id: "notion",
        title: "Notion",
        summary: "Docs and wikis.",
        tools: [],
        lastError: null,
      },
    ],
    composioConfigured: true,
    botsMayCallBack: true,
  });
  if (apps) return apps;
  const notifications = notificationsResponse(
    init?.method ?? "GET",
    path,
    reachability,
  );
  if (notifications) return notifications;
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u_admin",
  email: "admin@example.com",
  name: "Alex Admin",
  role: "admin",
  onboarding: null,
});

const Notifications = NotificationsRoute.options.component as ComponentType;
const Apps = PluginsIndexRoute.options.component as ComponentType;

const root = createRootRoute({ component: Outlet });
const notifications = createRoute({
  getParentRoute: () => root,
  path: "/settings/notifications",
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <Notifications />
    </div>
  ),
});
// Admin's frame, as `admin/route.tsx` draws it.
const admin = createRoute({
  getParentRoute: () => root,
  path: "/admin/plugins",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Apps />
      </SidebarInset>
    </SidebarShell>
  ),
});
// `?at=<path>` opens that path, for a server that answers only the page's own address.
const at = params.get("at");
const router = createRouter({
  routeTree: root.addChildren([notifications, admin]),
  history: at
    ? createMemoryHistory({ initialEntries: [at] })
    : createBrowserHistory(),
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
