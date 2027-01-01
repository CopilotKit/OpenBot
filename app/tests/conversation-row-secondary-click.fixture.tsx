import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { Channel } from "@/components/app-sidebar/channel";
import { guardSecondaryClicks } from "@/lib/link-clicks";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The conversations list's rows, as the app draws them, on one page for
 * conversation-row-secondary-click-browser.test.ts to bundle and load in a real browser. The page
 * starts as the app does (main.tsx): the Mac's Control-click guarded before anything draws. The
 * router keeps the browser's own address, so a row that was followed shows in the page's URL.
 */
guardSecondaryClicks();
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

export const ROWS = [
  { id: "channel_q4", summary: "Q4 pipeline review" },
  { id: "channel_offsite", summary: "Offsite agenda" },
];

function List() {
  return (
    <main className="min-h-screen bg-background p-4 text-foreground">
      <nav
        aria-label="Conversations"
        className="flex w-full max-w-72 flex-col gap-0.5 rounded-xl border border-border bg-sidebar p-2"
      >
        {ROWS.map((row) => (
          <Channel
            busy={false}
            canRename
            channelId={row.id}
            emphasis="thread"
            key={row.id}
            lastMessageAt="2m"
            main={false}
            name="Inbox"
            participantIds={["inbox"]}
            pinned={false}
            summary={row.summary}
            unread={false}
          />
        ))}
      </nav>
      <Outlet />
    </main>
  );
}

const rootRoute = createRootRoute({ component: List });
const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: "/" }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: "channel/$channelId",
    component: () => <p data-part="opened">A conversation</p>,
  }),
]);

const router = createRouter({ routeTree, history: createBrowserHistory() });

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
