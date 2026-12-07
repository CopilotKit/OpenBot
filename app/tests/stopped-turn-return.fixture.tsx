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
 * A conversation that can be left and come back to, for stopped-turn-return-browser.test.tsx to
 * bundle and load in a browser. `/channel/launch-conversation` is the real conversation; any other
 * address is somewhere else in the app, so going there closes the conversation, as opening another
 * one or New conversation does, and coming back opens it again in the same page. The test moves
 * between them with `window.go(path)`, as the sidebar's links do. What the server and the runtime
 * answer comes from the test's server.
 */
setCurrentOrganization("default");
quietRunPeriod.ms = Number(
  new URLSearchParams(location.search).get("quietMs") ?? quietRunPeriod.ms,
);

const CONVERSATION: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-04T10:36:27.000Z",
};

// Signed in, as every page of the app is by the time a conversation opens.
const ARI: AuthenticatedUser = {
  id: "atlas",
  email: "ari.atlas@northwind.example",
  name: "Ari Atlas",
  role: "member",
  onboarding: null,
  openbotVersion: "v1.2.11",
  providers: [],
};
queryClient.setQueryData(currentUserQueryOptions().queryKey, ARI);
queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: "Calendar sanity",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-04T10:36:27.000Z",
          pinned: false,
          lastReadAt: "2026-12-04T10:36:27.000Z",
        },
      ],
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
const conversation = createRoute({
  getParentRoute: () => rootRoute,
  path: "/channel/launch-conversation",
  component: () => (
    <ChannelChat channel={CONVERSATION} runtimeAgentId="general-assistant" />
  ),
});
const elsewhere = createRoute({
  getParentRoute: () => rootRoute,
  path: "$",
  component: () => <p>Somewhere else in OpenBot</p>,
});
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([conversation, elsewhere]),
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
