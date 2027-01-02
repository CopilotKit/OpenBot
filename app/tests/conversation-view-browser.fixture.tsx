import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRouteWithContext,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { LiveUpdates } from "@/components/layout/live-updates";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { parseSearchText } from "@/lib/search-text";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The signed-in app in its real frame (LiveUpdates holds the conversation events socket, as on every
 * page), Home, and a conversation page that says it is on screen the way every screen showing a
 * conversation does (`useMarkOpenChannelRead`), for conversation-view-browser.test.tsx to bundle and
 * load in Chromium and WebKit.
 */
const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
});

/** The app's sign-in gate (`_authed`, under its real id), around the frame of this page's own. */
const authedRoute = real(AuthedRoute, {
  take: [
    "beforeLoad",
    "pendingComponent",
    "errorComponent",
    "pendingMs",
    "pendingMinMs",
  ],
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <LiveUpdates />
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <nav aria-label="Conversations">
          <Link to="/">Home</Link>
          <Link
            to={"/channel/$channelId" as never}
            params={{ channelId: "conv-x" } as never}
          >
            Launch plan
          </Link>
          <Link
            to={"/channel/$channelId" as never}
            params={{ channelId: "conv-y" } as never}
          >
            Walk-away task
          </Link>
        </nav>
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

function Home() {
  return <h1 className="font-medium text-2xl">Home</h1>;
}

function Conversation() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  useMarkOpenChannelRead(channelId);
  return (
    <h1 className="font-medium text-2xl">{`Conversation ${channelId}`}</h1>
  );
}

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  parseSearch: parseSearchText,
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: routeTreeWith(rootRoute, [
    authedRoute,
    under(AuthedRoute, { path: "/", component: Home }),
    under(AuthedRoute, {
      path: "/channel/$channelId",
      component: Conversation,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
