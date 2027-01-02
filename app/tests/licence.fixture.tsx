import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRouteWithContext,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { LicenceBanner } from "@/components/layout/licence-banner";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { BillingBanner, BillingLayer } from "@/components/licence/billing-bar";
import { CardNeededDialog } from "@/components/plan/card-needed-dialog";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { followHistory } from "@/lib/history-trail";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as AdminAuditRoute } from "@/routes/_authed/admin/audit";
import { Route as AdminIndexRoute } from "@/routes/_authed/admin/index";
import {
  LicensePage,
  Route as LicenseRoute,
} from "@/routes/_authed/admin/license";
import {
  ManagementPage,
  Route as ManagementRoute,
} from "@/routes/_authed/admin/management";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import {
  BILLING_CALLS,
  LICENCE_CALLS,
  type LicenceCall,
} from "./licence.calls";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The license bar over a conversation in the app's frame, the license tools' cards in that
 * conversation, and Admin's overview, License page and Activity in Admin's real frame, for
 * licence-browser.test.tsx to bundle and load in a browser. All of it is behind the app's own sign-in
 * gate and its loading state.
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

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
});
/*
 * The app's sign-in gate and Admin's pages are the app's own routes, under their real ids
 * (real-route-ids.ts); the conversations are this file's own, inside the gate.
 */
const authedRoute = real(AuthedRoute, {
  take: ["beforeLoad", "pendingComponent", "pendingMs", "pendingMinMs"],
  component: () => (
    <BillingLayer>
      <CardNeededDialog />
      <Outlet />
    </BillingLayer>
  ),
});

/** A conversation in the app's frame, with the bar over it. */
const conversation = (path: string, calls: LicenceCall[]) =>
  under(AuthedRoute, {
    path,
    component: () => (
      <SidebarShell className="h-svh overflow-hidden">
        <AppSidebar />
        <SidebarInset className="min-h-0 overflow-hidden">
          <BillingBanner />
          <LicenceBanner />
          <div className="flex min-h-0 flex-1 flex-col">
            <ChatTranscript
              busy={false}
              messages={calls.flatMap(turn)}
              restoring={false}
            />
          </div>
        </SidebarInset>
      </SidebarShell>
    ),
  });

const router = createRouter({
  context: { queryClient },
  history: createBrowserHistory(),
  routeTree: routeTreeWith(rootRoute, [
    authedRoute,
    conversation("/", LICENCE_CALLS),
    conversation("/billing", BILLING_CALLS),
    real(AdminRoute),
    real(AdminIndexRoute),
    real(LicenseRoute, { component: LicensePage }),
    real(ManagementRoute, { component: ManagementPage }),
    real(AdminAuditRoute),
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
