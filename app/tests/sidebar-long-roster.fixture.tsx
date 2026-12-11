import { IconMessages, IconRobot } from "@/components/icons";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ConversationsPanel } from "@/components/app-sidebar/conversations-panel";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { Strip, StripItem } from "@/components/layout/strip";
import {
  Sidebar,
  SidebarInset,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type ChannelPage, channelKeys } from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { CONVERSATION_VIEW_STORAGE_KEY } from "@/lib/settings/conversation-view";
import { queryClient } from "@/query-client";

/**
 * The app's sidebar as sidebar-long-roster.test.tsx loads it in a browser: the strip, and beside it
 * the real Conversations panel, kept live by the app's own socket hook, against the test's stand-in
 * server, which holds as many conversations as the test asks for. `?theme=dark` draws it dark and
 * `?view=detailed` in two lines a row. `window.rosterHeld` says how many pages of the roster the app
 * holds, and how many conversations come before the first one held.
 */
const query = new URLSearchParams(location.search);
if (query.get("theme") === "dark")
  document.documentElement.classList.add("dark");
window.localStorage.setItem(
  CONVERSATION_VIEW_STORAGE_KEY,
  query.get("view") === "detailed" ? "detailed" : "compact",
);

setCurrentOrganization("default");

declare global {
  interface Window {
    rosterHeld?: () => { pages: number; rows: number; firstOffset: number };
  }
}
window.rosterHeld = () => {
  const data = queryClient.getQueryData<InfiniteData<ChannelPage, unknown>>(
    channelKeys.list(),
  );
  const first = data?.pageParams[0] as { offsets?: number[] } | undefined;
  return {
    pages: data?.pages.length ?? 0,
    rows:
      data?.pages.reduce((rows, page) => rows + page.channels.length, 0) ?? 0,
    firstOffset: first?.offsets?.at(-1) ?? 0,
  };
};

function Live() {
  useChannelEvents();
  return null;
}

function Screen() {
  return (
    <SidebarShell
      className="h-svh overflow-hidden"
      panel={{ available: true, reveal: () => {} }}
    >
      <Live />
      <Sidebar className="overflow-hidden" collapsible="icon" variant="inset">
        <div className="flex h-full min-h-0 flex-row">
          <Strip>
            <StripItem active icon={IconMessages} label="Conversations" />
            <StripItem icon={IconRobot} label="Bots" />
          </Strip>
          <ConversationsPanel />
        </div>
        <SidebarRail />
      </Sidebar>
      <SidebarInset className="min-h-0 overflow-hidden">
        <div className="flex items-center gap-2 p-4 text-muted-foreground text-sm">
          <SidebarTrigger aria-label="Show sidebar" />
          The page
        </div>
      </SidebarInset>
    </SidebarShell>
  );
}

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: createRootRoute({ component: Screen }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
