/**
 * The browser page for item-reply-browser.test.tsx: the sidebar with Needs you, its sheet, a found
 * item's own page and the conversation a reply lands in, over the API the test serves.
 */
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
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { NeedsYouPanel } from "@/components/chief-of-staff/needs-you-panel";
import { ItemPage } from "@/components/items/item-page";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The app's frame with a conversation that waits on an approval, and Needs you over it, as a page of
 * its own for needs-you-review-browser.test.tsx to bundle and load in a browser: the app's sidebar
 * (its Needs you row), the real conversation at `/channel/$channelId`, the real Needs you sheet the
 * app's frame draws (`_app.tsx`), the Tasks list at `/chief-of-staff/tasks`, and a page with no
 * conversation at `/`. What the server holds comes from the test.
 */
setCurrentOrganization("default");

const CONVERSATION: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-20T18:00:00.000Z",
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
          createdAt: "2026-12-20T18:00:00.000Z",
          pinned: false,
          lastReadAt: "2026-12-20T18:00:00.000Z",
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
          <Outlet />
        </ActiveBotProvider>
      </SidebarInset>
      <NeedsYouPanel />
    </SidebarShell>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => (
        <main className="p-8 text-sm" data-page="home">
          Home
        </main>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/items/$itemId",
      component: function Item() {
        const { itemId } = useParams({ strict: false }) as { itemId: string };
        return <ItemPage itemId={itemId} />;
      },
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      // Where the reply lands: the item's own conversation (its transcript is chat-transcript's).
      component: function Conversation() {
        const { channelId } = useParams({ strict: false }) as {
          channelId: string;
        };
        return (
          <main className="p-8 text-sm" data-page="conversation">
            {channelId}
          </main>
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
