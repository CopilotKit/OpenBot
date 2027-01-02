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
import { PageShell } from "@/components/layout/page-shell";
import { AccessRequestsSection } from "@/components/plugins/access-requests";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as BotAppsRoute } from "@/routes/_authed/_app/bots.$agentId.apps";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The two screens where an app is given to a Bot, as pages of their own for
 * app-access-press.test.tsx to bundle and load in a browser: an admin's Requests (`/requests`, as
 * Admin, Apps lists them) and a Bot's own Apps page (`/bots/$agentId/apps`, the app's own route in
 * the window's panel). What the server answers, and when, comes from the test.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const requestsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/requests",
  component: () => (
    <div className="min-h-svh bg-background text-foreground">
      <PageShell title="Connectors">
        <AccessRequestsSection />
      </PageShell>
    </div>
  ),
});

/** A page these screens link to and never open. */
const elsewhere = (path: string) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: () => null,
  });

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: routeTreeWith(rootRoute, [
    requestsRoute,
    elsewhere("/admin/plugins/$key/bots/$agentId"),
    elsewhere("/connections"),
    elsewhere("/connections/$key"),
    /** A Bot's pages scroll in the window's own panel, as the app's frame gives them. */
    real(AppRoute, {
      component: () => (
        <div className="h-svh overflow-auto bg-background text-foreground">
          <Outlet />
        </div>
      ),
    }),
    real(BotAppsRoute, { take: "all" }),
    under(AppRoute, { path: "/bots/$agentId", component: () => null }),
    under(AppRoute, { path: "/bots", component: () => null }),
  ]),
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
