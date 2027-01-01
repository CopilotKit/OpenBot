import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChannelChat } from "@/components/channels/channel-chat";
import { GroupChat } from "@/components/channels/group-chat";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A subthread of a Bot's main chat, for send-fails-out-loud-browser.test.tsx to bundle and load in a
 * browser: the real conversation (`ChannelChat`) and its message box, where a message that tags a Bot
 * not in the subthread adds it, then goes to it. A group's screen is there too, drawn as a marked
 * page, so a send that went is seen leaving; and any other conversation, one the notice's way on
 * started, as a marked page with the first message it opens with.
 */
setCurrentOrganization("default");
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

const SUBTHREAD: AgentChannel = {
  id: "launch-conversation",
  name: "Launch plan",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T18:00:00.000Z",
  main: false,
  originConversationId: "main-chat",
};

/**
 * A conversation started from the notice's way on, drawn as a marked page with the first message it
 * opens with, as the conversation's screen takes it (`takeFirstMessage`).
 */
function Started({ channelId }: { channelId: string }) {
  const [first] = useState(() => takeFirstMessage(channelId));
  return (
    <main data-slot="started-conversation">
      <p data-slot="first-message">{first?.text ?? ""}</p>
    </main>
  );
}

function Conversation() {
  const { channelId } = useParams({ strict: false }) as { channelId?: string };
  if (channelId && channelId !== SUBTHREAD.id)
    return <Started channelId={channelId} />;
  return (
    <div className="flex h-svh min-h-0 flex-col">
      <div
        className="flex min-h-12 items-center px-3 py-2"
        data-slot="conversation-header"
      >
        <h1 className="font-medium text-sm">{SUBTHREAD.name}</h1>
      </div>
      <ChannelChat channel={SUBTHREAD} runtimeAgentId="general-assistant" />
    </div>
  );
}

/** A group of two Bots, drawn by the real group screen: its sends go to the group's messages. */
const GROUP = "launch-group";

/**
 * The group screen: the real one (`GroupChat`) for the group, and a marked page for the subthread a
 * send turned into a group, so a send that went is seen leaving.
 */
function GroupScreen() {
  const { channelId } = useParams({ strict: false }) as { channelId?: string };
  if (channelId === GROUP)
    return (
      <div className="flex h-svh min-h-0 flex-col">
        <GroupChat channelId={GROUP} />
      </div>
    );
  return <main data-slot="group-screen">A group</main>;
}

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [{ channels: [], nextCursor: null }],
  pageParams: [""],
});

const rootRoute = createRootRoute({ component: () => <Outlet /> });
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
      path: "group/$channelId",
      component: GroupScreen,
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
