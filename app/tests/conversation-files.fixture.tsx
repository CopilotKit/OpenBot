import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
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
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { BotOffers } from "@/lib/copilot/bot-offer";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ChannelRoute } from "@/routes/_authed/_app/channel/$channelId";

/**
 * A conversation with a Bot as its route draws it, for conversation-files-browser.test.tsx to bundle
 * and load in a browser: the app's frame, the conversation's own route with its header (Files and
 * links among its buttons) and the pane its panels share; with `?redesign`, the new design's frame
 * and side panel in place of today's. What the server and the Bot answer comes from the test.
 */
setCurrentOrganization("default");

const CONVERSATION: AgentChannel = {
  id: "pricing-conversation",
  name: "Research Assistant",
  agentIds: ["research-assistant"],
  threadId: "pricing-thread",
  active: true,
  lastMessageAt: "2026-12-14T16:31:02.000Z",
};

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryDefaults(channelKeys.detail(CONVERSATION.id), {
  staleTime: Infinity,
});
queryClient.setQueryData(channelKeys.detail(CONVERSATION.id), CONVERSATION);
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: "Q3 pricing",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-14T16:00:00.000Z",
          pinned: false,
          lastReadAt: "2026-12-14T16:31:02.000Z",
        },
      ],
      nextCursor: null,
    },
  ],
  pageParams: [""],
});

/** Whether the page draws the new design's frame (`?redesign`), as the app does where it is offered. */
const redesign = new URLSearchParams(location.search).has("redesign");

const rootRoute = createRootRoute({
  component: () =>
    redesign ? (
      <ActiveBotProvider>
        <BotOffers />
        <ComputerTools />
        <RedesignFrame />
      </ActiveBotProvider>
    ) : (
      <SidebarShell className="h-svh overflow-hidden">
        <AppSidebar />
        <SidebarInset className="min-h-0 overflow-hidden">
          <ActiveBotProvider>
            <BotOffers />
            {/* The computer's tools, as the app's provider registers them: a Bot's sent file is their card. */}
            <ComputerTools />
            <Outlet />
          </ActiveBotProvider>
        </SidebarInset>
      </SidebarShell>
    ),
});

/*
 * TanStack's generated tree wires a file route with update({ id, path, getParentRoute })
 * (app/src/routeTree.gen.ts); the update type leaves those fields out, hence the cast.
 */
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
const conversationRoute = ChannelRoute.update({
  id: "/channel/$channelId",
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
} as Parameters<typeof ChannelRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([appRoute.addChildren([conversationRoute])]),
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
