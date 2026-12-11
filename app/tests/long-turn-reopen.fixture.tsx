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

/**
 * Conversations in the app's frame, for long-turn-reopen.test.tsx to bundle and load in a browser:
 * the real sidebar, and each conversation as its route draws it, keyed on its id. Which
 * conversations there are, and the words each ends on, come from the test (`window.conversations`);
 * what the server and the gateway answer comes from the test too.
 */
setCurrentOrganization("default");

type Listed = AgentChannel & { summary: string; newest: string };

const CONVERSATIONS =
  (window as { conversations?: Listed[] }).conversations ?? [];

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: CONVERSATIONS.map(({ newest, ...channel }) => ({
        ...channel,
        // The line the opened conversation ends on, so it doesn't read the history again for it.
        lastMessage: newest,
        lastMessageAgentId: channel.agentIds[0] ?? null,
        createdAt: "2026-12-01T09:00:00.000Z",
        pinned: false,
        lastReadAt: channel.lastMessageAt,
      })),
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
          <BotOffers />
          <ComputerTools />
          <Outlet />
        </ActiveBotProvider>
      </SidebarInset>
    </SidebarShell>
  ),
});

/** One conversation, as `routes/_authed/_app/channel/$channelId.tsx` draws its body. */
function Conversation({ channelId }: { channelId: string }) {
  const channel = CONVERSATIONS.find((one) => one.id === channelId);
  if (!channel) return null;
  return (
    <ChannelChat
      channel={channel}
      key={channel.id}
      runtimeAgentId={channel.agentIds[0]}
    />
  );
}

const conversationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "channel/$channelId",
  component: function ConversationRoute() {
    const { channelId } = conversationRoute.useParams();
    return <Conversation channelId={channelId} />;
  },
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    conversationRoute,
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
