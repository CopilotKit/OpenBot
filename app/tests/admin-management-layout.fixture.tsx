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
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ManagementPage } from "@/routes/_authed/admin/management";
import { personBody } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";

/**
 * Admin, Managed updates in a real browser, in Admin's own frame, for admin-management-layout.test.tsx
 * to load. This page plays the server, to the API spec: `licence=trial|turned-paid|paid` and
 * `state=connected|connecting|waiting-for-approval|not-connected`. `theme=dark` draws it dark.
 */
setCurrentOrganization("default");
const params = new URLSearchParams(location.search);
const trial = params.get("licence") === "trial";
/** A trial that became paid since OpenBot started, so it still shares what a trial does. */
const turnedPaid = params.get("licence") === "turned-paid";
const ORGANIZATION = "/api/v2/organizations/default";
const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

const STATES: Record<string, Record<string, unknown>> = {
  connected: {
    state: "connected",
    upgrades: "not-set-up",
    lastHeartbeatAt: inMinutes(-1),
    agentVersion: "1.4.2",
    installId: "6f1d2c3b-8a4e-4b5f-9c7d-0e1f2a3b4c5d",
    window: { weekday: 2, startUtc: "14:00", hours: 4 },
  },
  connecting: { state: "connecting" },
  "waiting-for-approval": {
    state: "waiting-for-approval",
    userCode: "WDJB-MJHT",
    verificationUri: "https://enroll.bot.copilotkit.ai/connect",
    verificationUriComplete:
      "https://enroll.bot.copilotkit.ai/connect?code=WDJB-MJHT",
    expiresAt: inMinutes(14),
    installName: "openbot.northwind.example",
  },
  "not-connected": {
    state: "not-connected",
    lastError:
      "Couldn't reach the managed updates service at enroll.bot.copilotkit.ai. Check that OpenBot can reach it, then try again.",
  },
};

function answer(path: string): unknown {
  if (path === DEPLOYMENT_PATH)
    return { ...deploymentBody(), licenceStatus: true };
  if (path === `${ORGANIZATION}/licence`)
    return {
      kind: trial ? "trial" : "paid",
      expiresAt: inMinutes(20 * 24 * 60),
      daysLeft: 20,
      sharingRequired: trial || turnedPaid,
      canRequestMoreTime: trial,
    };
  if (path === `${ORGANIZATION}/management`)
    return {
      agentInstalledByChart: true,
      ...STATES[params.get("state") ?? "connected"],
    };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({
        id: "maya",
        name: "Maya Chen",
        email: "maya.chen@northwind.example",
        role: "admin",
      }),
      openbotVersion: "v1.4.0",
    };
  return undefined;
}

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname } = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!pathname.startsWith("/api/")) return original(input, init);
  const body = answer(pathname);
  return body === undefined
    ? new Response(
        JSON.stringify({ status: 404, detail: "Not found.", code: "NONE" }),
        {
          status: 404,
          headers: { "content-type": "application/problem+json" },
        },
      )
    : Response.json(body);
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });

const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/admin/management",
      component: ManagementPage,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
