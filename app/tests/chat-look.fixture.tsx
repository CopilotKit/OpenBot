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
import { ChannelChat } from "@/components/channels/channel-chat";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { TopBanners } from "@/components/layout/top-banners";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation with a Bot in the app's frame, for chat-look-browser.test.tsx and
 * chat-last-item-clears-browser.test.tsx: the real conversation
 * (`ChannelChat`) with the runtime client the app uses, and the Bot's hand-off renderer the app
 * mounts with it (`OrchestrationTools`), so a `delegate` call in its history draws the hand-off row.
 * What the server answers comes from the test.
 */
setCurrentOrganization("default");
// The signed-in person, as the signed-in gate leaves them.
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

const CONVERSATION: AgentChannel = {
  id: "launch-conversation",
  main: true,
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T18:00:00.000Z",
};

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: "Overnight job failures",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-08T18:00:00.000Z",
          pinned: false,
          lastReadAt: "2026-12-08T18:00:00.000Z",
        },
      ],
      nextCursor: null,
    },
  ],
  pageParams: [""],
});

/*
 * With `?banner` in the address, the page sits under the new frame's banner strip (`TopBanners`), as
 * in the app: the offer to turn on notifications is then drawn there, above the page, rather than in
 * the message box.
 */
const banner = new URLSearchParams(window.location.search).has("banner");

const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        {banner ? (
          <TopBanners>
            <Outlet />
          </TopBanners>
        ) : (
          <Outlet />
        )}
      </SidebarInset>
    </SidebarShell>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "channel/$channelId",
      component: () => (
        <ChannelChat
          channel={CONVERSATION}
          runtimeAgentId="general-assistant"
        />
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
        <OrchestrationTools />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
