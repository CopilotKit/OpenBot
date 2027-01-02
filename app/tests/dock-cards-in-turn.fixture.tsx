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
import { GALLERY as DECISIONS } from "@/components/gallery/decisions";
import { GALLERY as FORMS } from "@/components/gallery/form";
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
import { GALLERY_COMPONENTS } from "@/lib/copilot/gallery-registry";
import { GalleryTools } from "@/lib/copilot/gallery-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";

/**
 * A conversation whose Bot draws cards that wait on the person, with its decision dock, for
 * dock-cards-in-turn-browser.test.tsx to bundle and load in a browser: the real conversation
 * (`ChannelChat`), read by its id as the route reads it, with the decision cards the app registers
 * (`GalleryTools`). What the server answers, and which Bot it is, come from the test's server.
 */
setCurrentOrganization("default");
// `import.meta.glob` is Vite's, so a bundle built without it finds no gallery modules.
if (GALLERY_COMPONENTS.length === 0)
  GALLERY_COMPONENTS.push(
    ...[...DECISIONS, ...FORMS].sort((left, right) =>
      left.name.localeCompare(right.name),
    ),
  );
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
      <ChannelChat
        key={channel.id}
        channel={channel}
        runtimeAgentId={channel.agentIds[0] ?? "general-assistant"}
      />
    </div>
  );
}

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
        <ActiveBotProvider>
          <GalleryTools />
          <TooltipProvider>
            <RouterProvider router={router as never} />
          </TooltipProvider>
        </ActiveBotProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
