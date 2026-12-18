import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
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
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SupportRefusedPage } from "@/components/layout/support-refused-page";
import {
  SupportSessionBanner,
  SupportSessionLayer,
  supportEndedDeps,
} from "@/components/layout/support-session-banner";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { noteSupportEntry } from "@/lib/support-access/session-memory";
import { queryClient } from "@/query-client";
import { ManagementPage } from "@/routes/_authed/admin/management";
import { SupportAccessPage } from "@/routes/_authed/admin/support-access";
import { SupportEndedPage } from "@/routes/support-ended";
import { personBody } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import {
  ACCESS_OFF,
  ACCESS_ON,
  SUPPORT_CALLS,
  SUPPORT_REFUSAL,
  type SupportCall,
  supportWaitingRequests,
} from "./settings-tool-cards-support.calls";

/**
 * Support access in a real browser, for admin-support-access-layout.test.tsx to load. This page plays
 * the server, to the API spec.
 *
 * - `/admin/support-access?access=off` Admin, Support access, off, with its history.
 * - `/admin/support-access?access=on` the same, on, with a support staff member in now.
 * - `/admin/management` Managed updates, the neighbouring Admin page, to compare against.
 * - `?session=1` on any of them: the tab is in a support session, and draws its bar.
 * - `/refused?session=1` a page drawn without a frame (a support refusal's), its bar over it.
 * - `/support-ended` the page a support session ends on.
 * - `/conversation/<scene>` `manage_support_access`'s cards in a conversation.
 *
 * `theme=dark` draws it dark.
 */
setCurrentOrganization("default");
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") {
  document.documentElement.classList.remove("light");
  document.documentElement.classList.add("dark");
  document.documentElement.style.colorScheme = "dark";
}
if (params.get("session") === "1") noteSupportEntry();
// Never leave the page under test.
supportEndedDeps.go = () => undefined;

const ORGANIZATION = "/api/v2/organizations/default";
const at = "2026-12-16T09:00:00.000Z";
const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

function answer(path: string): unknown {
  if (path === DEPLOYMENT_PATH) return { ...deploymentBody(), botAdmin: true };
  if (path === `${ORGANIZATION}/support-access`)
    return params.get("access") === "on" ? ACCESS_ON : ACCESS_OFF;
  if (path === `${ORGANIZATION}/support-session`)
    return params.get("session") === "1"
      ? {
          organizationId: "default",
          organizationName: "Northwind Freight",
          staffName: "Priya Raman",
          staffEmail: "priya@copilotkit.ai",
          enteredAt: minutesAgo(60),
          expiresAt: new Date(Date.now() + 22 * 3_600_000).toISOString(),
        }
      : undefined;
  if (path === `${ORGANIZATION}/management`)
    return {
      state: "connected",
      agentInstalledByChart: true,
      upgrades: "on",
      lastHeartbeatAt: minutesAgo(1),
      agentVersion: "1.4.2",
      installId: "6f1d2c3b-8a4e-4b5f-9c7d-0e1f2a3b4c5d",
      window: { weekday: 2, startUtc: "14:00", hours: 4 },
    };
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({
        id: "maya",
        name: "Maya Chen",
        email: "maya.chen@northwind.example",
        role: "owner" as never,
      }),
      openbotVersion: "v1.4.0",
    };
  if (path === "/api/v2/people/me/organizations")
    return {
      organizations: [
        {
          id: "default",
          slug: "northwind",
          name: "Northwind Freight",
          role: "owner",
          active: true,
          personal: false,
          joinedAt: at,
        },
      ],
      canCreate: true,
      nextCursor: null,
    };
  return undefined;
}

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  const approvals = approvalInboxResponse(path, {
    requests: supportWaitingRequests(),
  });
  if (approvals) return approvals;
  const body = answer(path);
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

/** The messages one call leaves: the admin's ask, the Bot's call, and its result when it has one. */
function turn(call: SupportCall): Message[] {
  const messages: Message[] = [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: `mcp__openbot-settings__${call.tool}`,
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
  ];
  if (call.result !== undefined)
    messages.push({
      id: `${call.id}-result`,
      role: "tool",
      toolCallId: call.id,
      content: call.result,
    });
  return messages;
}

function Conversation() {
  const { scene } = useParams({ strict: false }) as { scene: string };
  const calls = SUPPORT_CALLS.filter((call) => call.scene === scene);
  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <ChatTranscript
        busy={false}
        messages={calls.flatMap(turn)}
        restoring={false}
      />
    </div>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

/** Everything behind sign-in, as `routes/_authed.tsx` draws it: the support session's bar over it all. */
const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "authed",
  component: () => (
    <SupportSessionLayer>
      <Outlet />
    </SupportSessionLayer>
  ),
});

/** Admin's frame as `admin/route.tsx` draws it: the bar of a support session first. */
const adminRoute = createRoute({
  getParentRoute: () => authedRoute,
  id: "admin-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <SupportSessionBanner />
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});
const admin = (path: string, page: () => ReactNode) =>
  createRoute({ getParentRoute: () => adminRoute, path, component: page });

const appRoute = createRoute({
  getParentRoute: () => authedRoute,
  id: "app-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      adminRoute.addChildren([
        admin("/admin/support-access", SupportAccessPage),
        admin("/admin/management", ManagementPage),
      ]),
      appRoute.addChildren([
        createRoute({
          getParentRoute: () => appRoute,
          path: "/conversation/$scene",
          component: Conversation,
        }),
      ]),
      // A page drawn without a frame: the page a support session's refusal shows.
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/refused",
        component: () => <SupportRefusedPage said={SUPPORT_REFUSAL} />,
      }),
    ]),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/support-ended",
      component: SupportEndedPage,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
