import { CopilotKitProvider, useFrontendTool } from "@copilotkit/react-core/v2";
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
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChannelChat } from "@/components/channels/channel-chat";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { approvalKeys } from "@/lib/approvals";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelWork,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { BotOffers } from "@/lib/copilot/bot-offer";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { quietRunPeriod } from "@/lib/copilot/quiet-run";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation whose turn the server can carry on by itself, as a page of its own for
 * carry-on-carried-turn-browser.test.tsx to bundle and load in a browser: the real conversation in
 * the app's real frame, as run-ended-unheard.fixture.tsx draws it.
 *
 * The one thing it adds is what the app's socket does. The test's server says what the
 * conversation's work is now and when the person's approvals changed, at `/fixture/live`, and this
 * page puts that where the socket's busy event and its `approvals` hint put it: on the
 * conversation's row in the roster, and by reading the approvals again. Everything else is the app's.
 *
 * The quiet period is the test's (`?quietMs=`), as in run-ended-unheard.fixture.tsx.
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
  lastMessageAt: "2026-11-25T18:00:00.000Z",
};

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: "Launch plan",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-11-25T18:00:00.000Z",
          pinned: false,
          lastReadAt: "2026-11-25T18:00:00.000Z",
        },
      ],
      nextCursor: null,
    },
  ],
  pageParams: [""],
});

/** A step the Bot asks this browser to take, answered here as a step on the computer is. */
function BrowserStep() {
  useFrontendTool({
    name: "fixture_step",
    description: "A step the browser carries out.",
    parameters: z.object({}).passthrough(),
    handler: async () => ({ ok: true }),
  });
  return null;
}

type Live = { work: ChannelWork[]; approvals: number };
const NO_WORK: ChannelWork[] = [];

/** The conversation, with its work as the socket last said it. */
function Conversation() {
  const live = useQuery({
    queryKey: ["fixture", "live"],
    queryFn: async (): Promise<Live> =>
      (await fetch("/fixture/live")).json() as Promise<Live>,
    refetchInterval: 150,
  }).data;
  const work = live?.work ?? NO_WORK;
  const approvals = live?.approvals ?? 0;
  useEffect(() => {
    queryClient.setQueryData<InfiniteData<ChannelPage>>(
      channelKeys.list(),
      (list) =>
        list && {
          ...list,
          pages: list.pages.map((page) => ({
            ...page,
            channels: page.channels.map((row) =>
              row.id === CONVERSATION.id ? { ...row, work } : row,
            ),
          })),
        },
    );
  }, [work]);
  useEffect(() => {
    if (approvals > 0)
      void queryClient.invalidateQueries({ queryKey: approvalKeys.all });
  }, [approvals]);
  return (
    <ChannelChat
      channel={work.length > 0 ? { ...CONVERSATION, work } : CONVERSATION}
      runtimeAgentId="general-assistant"
    />
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <ActiveBotProvider>
          <BotOffers />
          <ComputerTools />
          <BrowserStep />
          <Conversation />
        </ActiveBotProvider>
      </SidebarInset>
    </SidebarShell>
  ),
});
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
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
