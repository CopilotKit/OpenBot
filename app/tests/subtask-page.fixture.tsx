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
import { PageArrival } from "@/components/layout/page-arrival";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
  channelQueryOptions,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { BotOffers } from "@/lib/copilot/bot-offer";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ChannelRoute } from "@/routes/_authed/_app/channel/$channelId";
import { Route as SubtaskRoute } from "@/routes/_authed/_app/channel/$channelId.subtask.$toolCallId";
import { answered } from "./subagent.fixture";

/**
 * A conversation whose Bot gave part of the work to a subtask, for subtask-page-browser.test.tsx to
 * bundle and load in a browser: the app's real conversation route and the subtask's route under it,
 * wired as the generated route tree wires them, inside the app's frame and its page wrapper
 * (`PageArrival`), which keys the page by its leaf route. What the server and the runtime answer
 * comes from the test's server.
 */
setCurrentOrganization("default");

const CONVERSATION: AgentChannel = {
  id: "subtask-conversation",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: answered.parentThreadId,
  active: true,
  lastMessageAt: "2026-12-05T10:36:27.000Z",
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
queryClient.setQueryDefaults(channelKeys.all, { staleTime: Infinity });
queryClient.setQueryData(
  channelQueryOptions(CONVERSATION.id).queryKey,
  CONVERSATION,
);
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: "Accounts needing attention",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-05T10:36:27.000Z",
          pinned: false,
          lastReadAt: "2026-12-05T10:36:27.000Z",
        },
      ],
      nextCursor: null,
    },
  ],
  pageParams: [""],
});

/*
 * TanStack's generated tree wires a file route with update({ id, path, getParentRoute })
 * (app/src/routeTree.gen.ts); the update type leaves those fields out, hence the casts.
 */
const rootRoute = createRootRoute({ component: Outlet });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <SidebarInset className="min-h-0 overflow-hidden">
        <ActiveBotProvider>
          <BotOffers />
          <PageArrival>
            <Outlet />
          </PageArrival>
        </ActiveBotProvider>
      </SidebarInset>
    </SidebarShell>
  ),
});
const conversationRoute = ChannelRoute.update({
  id: "/channel/$channelId",
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
} as never);
const subtaskRoute = SubtaskRoute.update({
  id: "/subtask/$toolCallId",
  path: "/subtask/$toolCallId",
  getParentRoute: () => conversationRoute,
} as never);

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      appRoute.addChildren([
        (conversationRoute as typeof ChannelRoute).addChildren([
          subtaskRoute as typeof SubtaskRoute,
        ] as never) as never,
      ]),
    ]),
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
