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
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { BotOffers } from "@/lib/copilot/bot-offer";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { useKeptTranscriptReady } from "@/lib/copilot/kept-transcripts";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { restorePersistedReads } from "@/lib/persisted-reads";
import { queryClient } from "@/query-client";

/**
 * The person's conversations in the app's frame, as the signed-in gate opens it
 * (routes/_authed.tsx): their kept reads, and the list of their recent conversations on this
 * device, put back before any screen draws (`restorePersistedReads`), then the sidebar's list as the
 * server answers it. Each conversation is drawn as `routes/_authed/_app/channel/$channelId.tsx`
 * draws its body: once its copy on this device has been read (`useKeptTranscriptReady`), keyed on
 * its id so leaving one unmounts it. For conversation-kept-device-browser.test.tsx to bundle and
 * reload in a real browser; what the server and the gateway answer comes from the test.
 *
 * Twenty-three conversations: a long one with a built-in Bot at the top, one with a Bot connected
 * over AG-UI, twenty nobody opens, and an older one below them, out of the top twenty.
 */
setCurrentOrganization("default");

const channel = (
  id: string,
  bot: string,
  thread: string,
  at: string,
): AgentChannel => ({
  id,
  name: bot,
  agentIds: [bot.toLowerCase().replace(" ", "-")],
  threadId: thread,
  active: true,
  lastMessageAt: at,
});

const PLAN = channel(
  "plan-conversation",
  "Plan Bot",
  "plan-thread",
  "2026-11-30T18:00:00.000Z",
);
const NOTES = channel(
  "notes-conversation",
  "Notes Bot",
  "notes-thread",
  "2026-11-30T17:00:00.000Z",
);
const FILLERS = Array.from({ length: 20 }, (_, index) =>
  channel(
    `filler-${index}-conversation`,
    "Plan Bot",
    `filler-${index}-thread`,
    `2026-11-29T${String(23 - index).padStart(2, "0")}:00:00.000Z`,
  ),
);
const OLD = channel(
  "old-conversation",
  "Old Bot",
  "old-thread",
  "2026-11-01T09:00:00.000Z",
);

const CONVERSATIONS = [PLAN, NOTES, ...FILLERS, OLD];

const SUMMARIES: Record<string, string> = {
  "plan-conversation": "Launch plan",
  "notes-conversation": "Meeting notes",
  "old-conversation": "Last month's budget",
};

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

/** The sidebar's list, as the server answers it once the person's kept reads are back. */
function listConversations() {
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [
      {
        channels: CONVERSATIONS.map(
          (one): ChannelSummary => ({
            ...one,
            summary: SUMMARIES[one.id] ?? `Draft ${one.id.split("-")[1]}`,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: one.lastMessageAt ?? "2026-11-01T00:00:00.000Z",
            pinned: false,
            lastReadAt: one.lastMessageAt ?? null,
          }),
        ),
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
}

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
  const found = CONVERSATIONS.find((one) => one.id === channelId);
  const ready = useKeptTranscriptReady(found?.threadId);
  if (!found || !ready) return null;
  return (
    <ChannelChat
      channel={found}
      key={found.id}
      runtimeAgentId={found.agentIds[0]}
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
  void restorePersistedReads(queryClient, DANA.id).then(() => {
    listConversations();
    createRoot(root).render(
      <QueryClientProvider client={queryClient}>
        <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
          <TooltipProvider>
            <RouterProvider router={router as never} />
          </TooltipProvider>
        </CopilotKitProvider>
      </QueryClientProvider>,
    );
  });
