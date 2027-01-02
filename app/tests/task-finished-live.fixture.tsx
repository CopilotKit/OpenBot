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
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { watchTaskEnds } from "@/lib/tasks/finished";
import { queryClient } from "@/query-client";

/**
 * A Bot's main chat in the new design, for task-finished-live.test.tsx to bundle and load in a real
 * browser: the real conversation (`ChannelChat`) with the Bot's `delegate` row drawn by the app's own
 * renderer, and the one watch on tasks ending that the app keeps for every open page
 * (`useChannelEvents`, mounted by the layout's live updates). What the server says, the task's state
 * and the conversation's history included, comes from the test.
 */
setCurrentOrganization("default");
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

const MAIN_CHAT: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T18:00:00.000Z",
  main: true,
  originConversationId: null,
};

/*
 * The conversation list says nothing new the whole time: what the task's end brings must come from
 * the end itself, not from a line in the list.
 */
queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [{ channels: [], nextCursor: null }],
  pageParams: [""],
});

watchTaskEnds(queryClient);

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh min-h-0 flex-col overflow-hidden">
      <Outlet />
    </div>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "channel/$channelId",
      component: () => (
        <ChannelChat channel={MAIN_CHAT} runtimeAgentId="general-assistant" />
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
