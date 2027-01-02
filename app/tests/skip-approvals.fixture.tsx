import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { BotApprovalRules } from "@/components/approvals/bot-rules";
import { CanvasContext } from "@/components/channels/canvas";
import { ChannelChat } from "@/components/channels/channel-chat";
import { GroupChat } from "@/components/channels/group-chat";
import { PageShell } from "@/components/layout/page-shell";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentChannel } from "@/lib/channels/queries";
import { CopilotProvider } from "@/lib/copilot/provider";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { Route as AdminApprovalsRoute } from "@/routes/_authed/admin/approvals";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { Route as SettingsApprovalsRoute } from "@/routes/_authed/settings/approvals";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * Every screen Skip approvals is on, for skip-approvals-browser.test.tsx to bundle and load in a
 * browser: Home and the conversation it opens, a conversation with two Bots, a Bot's Approvals,
 * Settings → Approvals and Admin → Approvals. Each is the app's own route or component in its own
 * frame, with the app's provider, start and runtime client. What the server answers comes from the
 * test.
 */
setCurrentOrganization("default");

const CONVERSATION: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T18:00:00.000Z",
};

const frame = (sidebar: React.ReactNode) => () => (
  <SidebarShell className="h-svh overflow-hidden">
    {sidebar}
    <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
      <Outlet />
    </SidebarInset>
  </SidebarShell>
);
const rootRoute = createRootRoute({ component: () => <Outlet /> });

const CANVAS = { open: () => undefined };

/*
 * Every page under its own id: the app's, Settings' and Admin's real layouts, each drawn as the
 * frame with its own sidebar.
 */
const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: routeTreeWith(rootRoute, [
    real(AppRoute, { component: frame(<AppSidebar />) }),
    real(HomeRoute, { take: ["validateSearch", "component"] }),
    under(AppRoute, { path: "/start/$startId", component: () => null }),
    under(AppRoute, {
      path: "/channel/$channelId",
      component: () => (
        <CanvasContext.Provider value={CANVAS}>
          <ChannelChat
            channel={CONVERSATION}
            runtimeAgentId="general-assistant"
          />
        </CanvasContext.Provider>
      ),
    }),
    under(AppRoute, {
      path: "/group/$channelId",
      component: () => (
        <GroupChat channelId="group-1" threadId="group-thread" />
      ),
    }),
    under(AppRoute, {
      path: "/bots/$agentId/approvals",
      component: () => (
        <PageShell title="Approvals">
          <BotApprovalRules agentId="general-assistant" mayChangeBot />
        </PageShell>
      ),
    }),
    real(SettingsRoute, { component: frame(<SettingsSidebar />) }),
    real(SettingsApprovalsRoute),
    real(AdminRoute, { component: frame(<AdminSidebar />) }),
    real(AdminApprovalsRoute),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotProvider>
    </QueryClientProvider>,
  );
