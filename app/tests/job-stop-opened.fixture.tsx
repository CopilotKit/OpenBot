import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import {
  type InfiniteData,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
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
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { taskListQueryOptions } from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";

/**
 * A Bot's main chat and the subthread of a job it handed out, in one page, for
 * job-stop-opened-browser.test.tsx to bundle and load in a real browser: the real conversation
 * (`ChannelChat`) for each, the job's row drawn by the app's own renderer in the main chat, its link
 * into the job's subthread, and the page's live socket as the app runs it (`useChannelEvents`, which
 * keeps the task cards with the task list and watches tasks end). What the server says comes from
 * the test.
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

/** The job's own subthread, which its Bot drives. */
const JOB_THREAD: AgentChannel = {
  ...MAIN_CHAT,
  id: "c-slow-note",
  name: "Write a long note",
  threadId: "t-slow-note",
  main: false,
  originConversationId: MAIN_CHAT.id,
  driver: "bot",
  tookOver: false,
  run: 1,
};

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [{ channels: [], nextCursor: null }],
  pageParams: [""],
});

/**
 * The live socket, and the task list as the app's frame always reads it (its sidebar's subthreads and
 * Needs you read it on every screen), so the list is read, and read again, as on staging.
 */
function Live() {
  useChannelEvents();
  useQuery(taskListQueryOptions());
  return null;
}

function Conversation() {
  const { channelId } = useParams({ strict: false }) as { channelId?: string };
  const channel = channelId === JOB_THREAD.id ? JOB_THREAD : MAIN_CHAT;
  return (
    <ChannelChat
      key={channel.id}
      channel={channel}
      runtimeAgentId="general-assistant"
    />
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh min-h-0 flex-col overflow-hidden">
      <Live />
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
      component: Conversation,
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
