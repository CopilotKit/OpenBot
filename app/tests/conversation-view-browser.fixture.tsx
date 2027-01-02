import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createBrowserHistory,
  createRootRouteWithContext,
  createRoute,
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

/**
 * The signed-in app in its real frame (LiveUpdates holds the conversation events socket, as on every
 * page), Home, and a conversation page that says it is on screen the way every screen showing a
 * conversation does (`useMarkOpenChannelRead`), for conversation-view-browser.test.tsx to bundle and
 * load in Chromium and WebKit.
 */
const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
});

const gate = AuthedRoute.options;
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  beforeLoad: gate.beforeLoad,
  pendingComponent: gate.pendingComponent,
  errorComponent: gate.errorComponent,
  pendingMs: gate.pendingMs,
  pendingMinMs: gate.pendingMinMs,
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
} as never) as unknown as AnyRoute;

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
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/",
        component: Home,
      } as never) as unknown as AnyRoute,
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/channel/$channelId",
        component: Conversation,
      } as never) as unknown as AnyRoute,
    ]),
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
