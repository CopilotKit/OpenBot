import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
} from "@tanstack/react-router";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChannelChat } from "@/components/channels/channel-chat";
import { NeedsYouPanel } from "@/components/chief-of-staff/needs-you-panel";
import { ChiefOfStaffTasks } from "@/components/chief-of-staff/tasks-tab";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The app's frame with a conversation that waits on an approval, and Needs you over it, as a page of
 * its own for needs-you-review-browser.test.tsx to bundle and load in a browser: the app's sidebar
 * (its Needs you row), the real conversation at `/channel/$channelId`, the real Needs you sheet the
 * app's frame draws (`_app.tsx`), the Tasks list at `/chief-of-staff/tasks`, and a page with no
 * conversation at `/`. What the server holds comes from the test.
 */
setCurrentOrganization("default");

const CONVERSATION: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-20T18:00:00.000Z",
};

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: "Launch plan",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-20T18:00:00.000Z",
          pinned: false,
          lastReadAt: "2026-12-20T18:00:00.000Z",
        },
      ],
      nextCursor: null,
    },
  ],
  pageParams: [""],
});

const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <ActiveBotProvider>
          <Outlet />
        </ActiveBotProvider>
      </SidebarInset>
      <NeedsYouPanel />
    </SidebarShell>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => (
        <main className="p-8 text-sm" data-page="home">
          Home
        </main>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      // Keyed on the conversation, as the app's route remounts its chat.
      component: () => (
        <ChannelChat
          channel={CONVERSATION}
          key={CONVERSATION.id}
          runtimeAgentId="general-assistant"
        />
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/chief-of-staff/tasks",
      // The Tasks list's own list, as All tasks draws it under its header.
      component: () => (
        <main className="overflow-y-auto p-8" data-page="all-tasks">
          <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />
        </main>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "$",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
