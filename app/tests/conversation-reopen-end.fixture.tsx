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
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { BotOffers } from "@/lib/copilot/bot-offer";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { GenerateImageTool } from "@/lib/copilot/generate-image-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Two conversations in the app's frame, for conversation-reopen-end.test.tsx to bundle and load in
 * a browser: the real sidebar, and each conversation as its route draws it, keyed on its id so
 * leaving one unmounts it, with the picture card registered as the app's provider registers it.
 * One conversation is long, with pictures, tables and code in it; the other is short. What the
 * server and the gateway answer comes from the test.
 */
setCurrentOrganization("default");

const LONG: AgentChannel = {
  id: "long-conversation",
  name: "Plan Bot",
  agentIds: ["plan-bot"],
  threadId: "long-thread",
  active: true,
  lastMessageAt: "2026-11-30T18:00:00.000Z",
};

const SHORT: AgentChannel = {
  id: "short-conversation",
  name: "Notes Bot",
  agentIds: ["notes-bot"],
  threadId: "short-thread",
  active: true,
  lastMessageAt: "2026-11-30T17:00:00.000Z",
};

/** A conversation whose newest answer is a long brief, unread or read as the test says. */
const BRIEF: AgentChannel = {
  id: "brief-conversation",
  name: "Brief Bot",
  agentIds: ["brief-bot"],
  threadId: "brief-thread",
  active: true,
  lastMessageAt: "2026-11-30T19:00:00.000Z",
};

/** A one-Bot conversation where the Bot has said several things since the person last read it. */
const REPLIES: AgentChannel = {
  id: "replies-conversation",
  name: "Inbox Bot",
  agentIds: ["inbox-bot"],
  threadId: "replies-thread",
  active: true,
  lastMessageAt: "2026-11-30T21:00:00.000Z",
};

const CONVERSATIONS = [LONG, SHORT, BRIEF, REPLIES];

/** The long conversation's newest words, which the test also knows: see the test's `NEWEST`. */
const NEWEST = (window as { newest?: string }).newest ?? "";
/** Whether the person has not read the brief's answer yet: the test's `brief.unread`. */
const BRIEF_UNREAD = (window as { briefUnread?: boolean }).briefUnread ?? false;
/**
 * What the list says of the replies conversation: the test's `replies.list`. `marker`: unread, and
 * where the person left off; `older-server`: unread, from a server that doesn't say where; `read`:
 * read through its newest reply.
 */
const REPLIES_LIST =
  (window as { repliesList?: "marker" | "older-server" | "read" })
    .repliesList ?? "read";
/** The message the person last had on screen, which the test also knows: `REPLIES_READ`. */
const REPLIES_READ = (window as { repliesRead?: string }).repliesRead ?? "";
/** The newest reply, which the test also knows: `REPLIES_NEWEST`. */
const REPLIES_NEWEST =
  (window as { repliesNewest?: string }).repliesNewest ?? "";

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...LONG,
          summary: "Quarter review",
          // The line the opened conversation ends on, so it doesn't read the history again for it.
          lastMessage: NEWEST,
          lastMessageAgentId: "plan-bot",
          createdAt: "2026-11-30T17:59:00.000Z",
          pinned: false,
          lastReadAt: "2026-11-30T18:00:00.000Z",
        },
        {
          ...SHORT,
          summary: "Meeting notes",
          lastMessage: "Here are the notes from today.",
          lastMessageAgentId: "notes-bot",
          createdAt: "2026-11-30T16:59:00.000Z",
          pinned: false,
          lastReadAt: "2026-11-30T17:00:00.000Z",
        },
        {
          ...BRIEF,
          summary: "Morning brief",
          lastMessage: "Here is your morning brief.",
          lastMessageAgentId: "brief-bot",
          createdAt: "2026-11-30T15:59:00.000Z",
          pinned: false,
          // Last read before the brief came in, or after it.
          lastReadAt: BRIEF_UNREAD
            ? "2026-11-30T18:30:00.000Z"
            : "2026-11-30T19:00:00.000Z",
        },
        {
          ...REPLIES,
          summary: "Inbox catch-up",
          lastMessage: "I found 3 more things that need you.",
          lastMessageAgentId: "inbox-bot",
          createdAt: "2026-11-30T14:59:00.000Z",
          pinned: false,
          ...(REPLIES_LIST === "read"
            ? {
                lastReadAt: "2026-11-30T21:00:00.000Z",
                lastReadMessageId: REPLIES_NEWEST,
              }
            : REPLIES_LIST === "marker"
              ? {
                  lastReadAt: "2026-11-30T20:00:00.000Z",
                  lastReadMessageId: REPLIES_READ,
                }
              : // A server from before `lastReadMessageId` leaves it out.
                { lastReadAt: "2026-11-30T20:00:00.000Z" }),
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
          <ComputerTools />
          <GenerateImageTool />
          <Outlet />
        </ActiveBotProvider>
      </SidebarInset>
    </SidebarShell>
  ),
});

/**
 * One conversation, as `routes/_authed/_app/channel/$channelId.tsx` draws its body: opening it marks
 * it read, as the route does.
 */
function Conversation({ channelId }: { channelId: string }) {
  useMarkOpenChannelRead(channelId);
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
