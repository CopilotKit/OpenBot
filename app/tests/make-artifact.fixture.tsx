import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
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
import { generativeUiProviderOptions } from "@/lib/copilot/a2ui";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { ArtifactTools } from "@/lib/copilot/artifact-tools";
import { BotOffers } from "@/lib/copilot/bot-offer";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation with a Bot that draws, as a page of its own for make-artifact-browser.test.tsx to
 * bundle and load in a browser: the real conversation in the app's real frame, with the native
 * catalog switched on as a deployment that draws interfaces has it, and the artifact tools' cards
 * registered as the app registers them. The Bot is the test's server, a stock AG-UI agent.
 */
setCurrentOrganization("default");

const CONVERSATION: AgentChannel = {
  id: "trip-conversation",
  name: "Trip Planner",
  agentIds: ["trip-planner"],
  threadId: "trip-thread",
  active: true,
  lastMessageAt: "2026-12-04T09:00:00.000Z",
};

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: "Weekend trip",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-04T09:00:00.000Z",
          pinned: false,
          lastReadAt: "2026-12-04T09:00:00.000Z",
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
          <BotOffers />
          <ArtifactTools />
          <ChannelChat channel={CONVERSATION} runtimeAgentId="trip-planner" />
        </ActiveBotProvider>
      </SidebarInset>
    </SidebarShell>
  ),
});
/*
 * The conversation's screen under the app's own route ids (`/_authed/_app/channel/$channelId`), so
 * an artifact opened from it opens in the panel beside it, as it does in the app
 * (lib/artifacts/artifact-links.ts). Any other address draws nothing more.
 */
const authed = createRoute({ getParentRoute: () => rootRoute, id: "_authed" });
const app = createRoute({ getParentRoute: () => authed, id: "_app" });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    authed.addChildren([
      app.addChildren([
        createRoute({
          getParentRoute: () => app,
          path: "channel/$channelId",
          validateSearch: (search: Record<string, unknown>) => search,
          component: () => null,
        }),
      ]),
    ]),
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
      <CopilotKitProvider
        credentials="include"
        runtimeUrl="/api/copilotkit"
        {...generativeUiProviderOptions(true)}
      >
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
