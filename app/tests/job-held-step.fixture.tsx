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
import { GALLERY as TABLES } from "@/components/gallery/table";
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
import { GALLERY_COMPONENTS } from "@/lib/copilot/gallery-registry";
import { GalleryTools } from "@/lib/copilot/gallery-tools";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
import { type Hint, tellHint } from "@/lib/live/hinted";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A Bot's main chat and the subthread of a job it handed out, in the app's frame, for
 * job-held-step-browser.test.tsx to bundle and load in a browser: the real conversation
 * (`ChannelChat`) with the app's computer tools and its table, as the app's provider mounts them.
 *
 * Each conversation is read from the server by its id, as the conversation route reads it, and read
 * again every 200 ms, as the server's word that it changed (its socket) has the app read it again:
 * who drives it, and the work the server is doing in it. `window.tellHint` is the socket's word that
 * something else changed, such as the Bot's computer.
 */
setCurrentOrganization("default");
// `import.meta.glob` is Vite's, so in this bundle the registry finds no gallery modules.
GALLERY_COMPONENTS.push(...TABLES);
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

declare global {
  interface Window {
    /** The server's word that something changed (its socket's hint), as the app hears it. */
    tellHint?: (hint: Hint) => void;
  }
}
window.tellHint = tellHint;

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [{ channels: [], nextCursor: null }],
  pageParams: [""],
});

/** The conversation screen as the route draws it: the conversation, read by its id. */
function Conversation() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  const channel = useQuery({
    ...channelQueryOptions(channelId),
    refetchInterval: 200,
  }).data;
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
        <ActiveBotProvider>
          <BotOffers />
          <ComputerTools />
          <OrchestrationTools />
          <GalleryTools />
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
