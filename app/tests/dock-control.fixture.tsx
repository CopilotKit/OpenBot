import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useSearch,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChannelChat } from "@/components/channels/channel-chat";
import { InboxPage } from "@/components/inbox/inbox-page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { withClientName } from "@/lib/client";
import { reportCopilotError } from "@/lib/copilot/provider";
import {
  currentOrganizationId,
  organizationHeaders,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation with a Bot and the Inbox, in one tab, for dock-control-browser.test.tsx to bundle and
 * load in a browser. Both are the real ones (`ChannelChat`, `InboxPage`) on the app's one query cache,
 * so a request answered on one is seen closed on the other as the app sees it, and the test moves
 * between them as a link in the app does (`window.appRouter`). What the server answers comes from the
 * test.
 */
setCurrentOrganization("default");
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

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: null,
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-08T18:00:00.000Z",
          pinned: false,
          lastReadAt: "2026-12-08T18:00:00.000Z",
        },
      ],
      nextCursor: null,
    },
  ],
  pageParams: [""],
});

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
        <ChannelChat
          channel={CONVERSATION}
          runtimeAgentId="general-assistant"
        />
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "inbox",
      validateSearch: (search: Record<string, unknown>) => ({
        entry: typeof search.entry === "string" ? search.entry : undefined,
      }),
      component: function Inbox() {
        const { entry } = useSearch({ strict: false }) as { entry?: string };
        return (
          <div className="min-h-0 flex-1 overflow-auto">
            <InboxPage tab="review" {...(entry ? { entry } : {})} />
          </div>
        );
      },
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "$",
      component: () => null,
    }),
  ]),
});

/*
 * The router, to move as a link does; and the app's query cache, to read the requests again as the
 * server's word that they changed makes it do (`hinted`), with no socket here to say it.
 */
Object.assign(window, {
  appRouter: router,
  readRequestsAgain: () =>
    queryClient.invalidateQueries({ queryKey: ["requests"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      {/*
       * The runtime's requests as the app's own provider sends them (lib/copilot/provider.tsx): with
       * what this app understands named (`request-held` among it), so the server's hold applies, and
       * its errors reported as the app reports them.
       */}
      <CopilotKitProvider
        credentials="include"
        headers={withClientName(organizationHeaders(currentOrganizationId()))}
        onError={reportCopilotError}
        runtimeUrl="/api/copilotkit"
      >
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
