import { QueryClientProvider } from "@tanstack/react-query";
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
import { BotsPanel } from "@/components/app-sidebar/bots-panel";
import { ConversationsPanel } from "@/components/app-sidebar/conversations-panel";
import { BotsNavBadge } from "@/components/bot-profile/attention";
import { IconMessages, IconRobot } from "@/components/icons";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { Strip, StripItem } from "@/components/layout/strip";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Every list that shows a conversation, side by side, as unread-everywhere-browser.test.tsx loads them
 * in a browser: the strip with the Bots entry's badge, the real Conversations panel (Chats, and its
 * search), and the real Bots panel, kept live by the app's own socket hook (`useChannelEvents`). A
 * conversation opened from any of them is the page beside them, marked read by the app's own hook
 * (`useMarkOpenChannelRead`), as the conversation screen marks it. What the server says, and when,
 * comes from the test. `?theme=dark` draws it in the dark scheme.
 */
const query = new URLSearchParams(location.search);
if (query.get("theme") === "dark")
  document.documentElement.classList.add("dark");

setCurrentOrganization("default");

function Live() {
  useChannelEvents();
  return null;
}

function Shell() {
  return (
    <SidebarShell
      className="h-svh overflow-hidden bg-background text-foreground"
      panel={{ available: true, reveal: () => {} }}
    >
      <Live />
      <div className="flex h-full min-h-0 flex-row">
        <Strip>
          <StripItem active icon={IconMessages} label="Chats" />
          <StripItem
            end={<BotsNavBadge onIcon />}
            icon={IconRobot}
            label="Bots"
          />
        </Strip>
        <div className="flex w-72 min-w-0 flex-col border-sidebar-border border-r bg-sidebar">
          <ConversationsPanel />
        </div>
        <div className="flex w-72 min-w-0 flex-col border-sidebar-border border-r bg-sidebar">
          <BotsPanel />
        </div>
        <main className="min-w-0 flex-1 p-6 text-sm">
          <Outlet />
        </main>
      </div>
    </SidebarShell>
  );
}

function Opened() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  useMarkOpenChannelRead(channelId);
  return <p data-slot="opened">Opened {channelId}</p>;
}

const root = createRootRoute({ component: Shell });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/",
      component: () => <p>Nothing open</p>,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/channel/$channelId",
      component: Opened,
    }),
  ]),
});

declare global {
  interface Window {
    /** Leave the conversation open beside the lists, as going anywhere else does. */
    goHome?: () => Promise<void>;
  }
}
window.goHome = () => router.navigate({ to: "/" });

const element = document.getElementById("root");
if (element)
  createRoot(element).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
