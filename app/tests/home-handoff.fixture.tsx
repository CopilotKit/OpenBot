import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChannelChat } from "@/components/channels/channel-chat";
import { Composer } from "@/components/channels/composer/composer";
import { sendOnOpen } from "@/components/channels/composer/send-on-open";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { quietRunPeriod } from "@/lib/copilot/quiet-run";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Home's hand-off into a Bot's conversation, for home-handoff-browser.test.tsx to bundle and load in a
 * browser. The conversation is the real one (`ChannelChat`), with the runtime client the app uses.
 * Home's box is the real composer, and its Send hands the words over as Home's does for a Bot's main
 * chat that already exists (`useHomeMainChat`): `sendOnOpen`, then the conversation opens and its own
 * box sends them. What the server answers comes from the test.
 */
setCurrentOrganization("default");
/*
 * A join kept for a turn is watched for two minutes of quiet here, past every wait the test makes,
 * so a send held behind a kept join shows as held, never as let go by the watch running out.
 */
quietRunPeriod.ms = 120_000;
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

const CONVERSATION: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T18:00:00.000Z",
};

/*
 * `?busy=1`: the roster says the conversation is working, as it does once the server echoes back the
 * working signal this page's own send raised (on staging, within 200 ms of Send, before the join's
 * deadline). No run is going on the server: its join token names none.
 */
const rosterBusy = new URLSearchParams(location.search).get("busy") === "1";

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: "Forecast",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-08T18:00:00.000Z",
          pinned: false,
          lastReadAt: "2026-12-08T18:00:00.000Z",
          ...(rosterBusy ? { busy: true } : {}),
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
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

const conversationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "channel/$channelId",
  component: () => (
    <ChannelChat channel={CONVERSATION} runtimeAgentId="general-assistant" />
  ),
});

/** Home: Send hands the words to the Bot's conversation and opens it, as Home does. */
function HomePage() {
  const navigate = useNavigate();
  return (
    <div
      className="flex flex-1 items-center justify-center p-4"
      data-testid="home-page"
    >
      <Composer
        className="w-full max-w-3xl"
        draftKey="home"
        onSubmit={async (draft) => {
          sendOnOpen(CONVERSATION.id, draft.text);
          await navigate({
            params: { channelId: CONVERSATION.id },
            to: "/channel/$channelId",
          });
        }}
      />
    </div>
  );
}

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "home",
  component: HomePage,
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    conversationRoute,
    homeRoute,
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
