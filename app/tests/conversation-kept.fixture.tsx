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
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Three conversations in the app's frame, for conversation-kept-browser.test.tsx to bundle and load
 * in a browser: the real sidebar (its conversations, and the account menu with Sign out), and each
 * conversation as its route draws it, keyed on its id so leaving one unmounts it, with the
 * computer's tools registered as the app's provider registers them. One conversation is with a
 * built-in Bot, one with a Bot connected over AG-UI, and one whose Bot is running a command on
 * another device. What the server and the gateway answer comes from the test.
 */
setCurrentOrganization("default");

const PLAN: AgentChannel = {
  id: "plan-conversation",
  name: "Plan Bot",
  agentIds: ["plan-bot"],
  threadId: "plan-thread",
  active: true,
  lastMessageAt: "2026-11-30T18:00:00.000Z",
};

const NOTES: AgentChannel = {
  id: "notes-conversation",
  name: "Notes Bot",
  agentIds: ["notes-bot"],
  threadId: "notes-thread",
  active: true,
  lastMessageAt: "2026-11-30T17:00:00.000Z",
};

const WORK: AgentChannel = {
  id: "work-conversation",
  name: "Work Bot",
  agentIds: ["work-bot"],
  threadId: "work-thread",
  active: true,
  lastMessageAt: "2026-11-30T16:00:00.000Z",
};

const CONVERSATIONS = [PLAN, NOTES, WORK];

// The person, read before any screen draws, as the app's signed-in gate reads them (`signedInUser`).
const DANA: AuthenticatedUser = {
  id: "dana",
  email: "dana.reyes@northwind.example",
  name: "Dana Reyes",
  role: "admin",
  onboarding: null,
  openbotVersion: "v1.2.3",
  providers: [],
};
queryClient.setQueryData(currentUserQueryOptions().queryKey, DANA);

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...PLAN,
          summary: "Launch plan",
          // The Bot's reply, as the server's list carries it. A line the opened conversation
          // doesn't end on has it read the history again for that line (channel-chat.tsx).
          lastMessage: "The plan has three steps: write, review, ship.",
          lastMessageAgentId: "plan-bot",
          createdAt: "2026-11-30T17:59:00.000Z",
          pinned: false,
          lastReadAt: "2026-11-30T18:00:00.000Z",
        },
        {
          ...NOTES,
          summary: "Meeting notes",
          lastMessage: "Here are the notes from today.",
          lastMessageAgentId: "notes-bot",
          createdAt: "2026-11-30T16:59:00.000Z",
          pinned: false,
          lastReadAt: "2026-11-30T17:00:00.000Z",
        },
        {
          ...WORK,
          summary: "Test run",
          lastMessage: "Running the tests.",
          lastMessageAgentId: "work-bot",
          createdAt: "2026-11-30T15:59:00.000Z",
          pinned: false,
          lastReadAt: "2026-11-30T16:00:00.000Z",
          // The server's roster: this conversation's Bot is working, on another device's turn.
          busy: true,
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
