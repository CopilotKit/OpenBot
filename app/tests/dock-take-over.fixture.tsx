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
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChannelChat } from "@/components/channels/channel-chat";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type ChannelPage,
  channelKeys,
  channelQueryOptions,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { BotOffers } from "@/lib/copilot/bot-offer";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";

/**
 * A Bot's main chat and the subthread its work runs in, in the app's frame, for
 * dock-take-over-browser.test.tsx to bundle and load in a browser. Each conversation is read from the
 * server by its id, as the conversation route reads it (`channelQueryOptions`), so a take over
 * written there is what the screen draws next: the real conversation (`ChannelChat`), its decision
 * dock, its driver bar and its message box.
 */
setCurrentOrganization("default");
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

declare global {
  interface Window {
    /** The server's word that requests changed (its `requests` hint): the dock reads them again. */
    readRequestsAgain?: () => Promise<void>;
  }
}
window.readRequestsAgain = () =>
  queryClient.invalidateQueries({ queryKey: requestKeys.all });

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [{ channels: [], nextCursor: null }],
  pageParams: [""],
});

/** The conversation screen as the route draws it: the conversation, read by its id. */
function Conversation() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  const channel = useQuery(channelQueryOptions(channelId)).data;
  if (!channel) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="sticky top-0 flex min-h-12 items-center px-3 py-2"
        data-slot="conversation-header"
      >
        <h1 className="font-medium text-sm">{channel.name}</h1>
      </div>
      <ChannelChat
        key={channel.id}
        channel={channel}
        runtimeAgentId="general-assistant"
      />
    </div>
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        {/* The app's own tools, as its provider mounts them: a computer step draws as its terminal. */}
        <ActiveBotProvider>
          <BotOffers />
          <ComputerTools />
          <Outlet />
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
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
