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
import { ChannelChat } from "@/components/channels/channel-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { BotOffers } from "@/lib/copilot/bot-offer";
import { quietRunPeriod } from "@/lib/copilot/quiet-run";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Two conversations, each with its own Bot, for queue-survives-switch-browser.test.tsx to bundle
 * and load in a browser. `/channel/launch-conversation` is the General Assistant's and
 * `/channel/research-conversation` the Research Assistant's; the test moves between them with
 * `window.go(path)`, as the sidebar's links do, so switching closes one conversation and opens the
 * other in the same page. What the server and the runtime answer comes from the test's server.
 */
setCurrentOrganization("default");
quietRunPeriod.ms = Number(
  new URLSearchParams(location.search).get("quietMs") ?? quietRunPeriod.ms,
);

const LAUNCH: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T10:00:00.000Z",
};
const RESEARCH: AgentChannel = {
  id: "research-conversation",
  name: "Research Assistant",
  agentIds: ["research-assistant"],
  threadId: "research-thread",
  active: true,
  lastMessageAt: "2026-12-08T09:00:00.000Z",
};

const ARI: AuthenticatedUser = {
  id: "atlas",
  email: "ari.atlas@northwind.example",
  name: "Ari Atlas",
  role: "member",
  onboarding: null,
  openbotVersion: "v1.2.14",
  providers: [],
};
queryClient.setQueryData(currentUserQueryOptions().queryKey, ARI);
queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [LAUNCH, RESEARCH].map((channel) => ({
        ...channel,
        summary: null,
        lastMessage: null,
        lastMessageAgentId: null,
        createdAt: "2026-12-08T09:00:00.000Z",
        pinned: false,
        lastReadAt: "2026-12-08T10:00:00.000Z",
      })),
      nextCursor: null,
    },
  ],
  pageParams: [""],
});

const rootRoute = createRootRoute({
  component: () => (
    <main className="flex h-svh flex-col">
      <ActiveBotProvider>
        <BotOffers />
        <Outlet />
      </ActiveBotProvider>
    </main>
  ),
});
const launch = createRoute({
  getParentRoute: () => rootRoute,
  path: "/channel/launch-conversation",
  component: () => (
    <ChannelChat
      key={LAUNCH.id}
      channel={LAUNCH}
      runtimeAgentId="general-assistant"
    />
  ),
});
const research = createRoute({
  getParentRoute: () => rootRoute,
  path: "/channel/research-conversation",
  component: () => (
    <ChannelChat
      key={RESEARCH.id}
      channel={RESEARCH}
      runtimeAgentId="research-assistant"
    />
  ),
});
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([launch, research]),
});
(window as unknown as { go: (to: string) => Promise<void> }).go = (to) =>
  router.navigate({ to } as never);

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
