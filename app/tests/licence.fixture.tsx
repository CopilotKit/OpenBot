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
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { LicenceBanner } from "@/components/layout/licence-banner";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { followHistory } from "@/lib/history-trail";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AdminAuditRoute } from "@/routes/_authed/admin/audit";
import { Route as AdminIndexRoute } from "@/routes/_authed/admin/index";
import { LicensePage } from "@/routes/_authed/admin/license";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { LICENCE_CALLS, type LicenceCall } from "./licence.calls";

/**
 * The license bar over a conversation in the app's frame, the license tools' cards in that
 * conversation, and Admin's overview, License page and Activity in Admin's real frame, for
 * licence-browser.test.tsx to bundle and load in a browser.
 */
setCurrentOrganization("default");

function turn(call: LicenceCall): Message[] {
  return [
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
    ...(call.result === undefined
      ? []
      : [
          {
            id: `${call.id}-result`,
            role: "tool" as const,
            toolCallId: call.id,
            content: call.result,
          },
        ]),
  ];
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin",
  component: AdminRoute.options.component,
});

const router = createRouter({
  context: { queryClient },
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => (
        <SidebarShell className="h-svh overflow-hidden">
          <AppSidebar />
          <SidebarInset className="min-h-0 overflow-hidden">
            <LicenceBanner />
            <div className="flex min-h-0 flex-1 flex-col">
              <ChatTranscript
                busy={false}
                messages={LICENCE_CALLS.flatMap(turn)}
                restoring={false}
              />
            </div>
          </SidebarInset>
        </SidebarShell>
      ),
    }),
    adminRoute.addChildren([
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/",
        component: AdminIndexRoute.options.component,
      }),
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/license",
        component: LicensePage,
      }),
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/audit",
        component: AdminAuditRoute.options.component,
      }),
    ]),
  ]),
});

followHistory(router);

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
