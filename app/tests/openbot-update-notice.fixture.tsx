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
import { TooltipProvider } from "@/components/ui/tooltip";
import { followHistory } from "@/lib/history-trail";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AdminIndexRoute } from "@/routes/_authed/admin/index";
import { ManagementPage } from "@/routes/_authed/admin/management";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";

/**
 * Admin's overview and Managed updates, in Admin's real frame, and Settings' real frame with its
 * Personal / Admin switch, for openbot-update-notice-browser.test.tsx to bundle and load in a
 * browser. The overview runs its real loader, which warms what the page asks, so the test sees
 * every request either makes. Settings' own page is a stand-in: the switch is what is under test.
 *
 * Admin's gate (`adminGate`) is left out, so a member can be shown Admin's pages too: the test asks
 * that they then ask nothing about a newer OpenBot and draw nothing, whatever page they are on.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsRoute.options.component,
});

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin",
  component: AdminRoute.options.component,
});

const router = createRouter({
  context: { queryClient },
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    settingsRoute.addChildren([
      createRoute({
        getParentRoute: () => settingsRoute,
        path: "/",
        component: () => (
          <PageShell title="General">
            <p data-page="General">The page</p>
          </PageShell>
        ),
      }),
    ]),
    adminRoute.addChildren([
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/",
        // The overview's own loader, with the router's context as the app hands it over.
        loader: ({ context }) =>
          (
            AdminIndexRoute.options.loader as unknown as (args: {
              context: unknown;
            }) => Promise<void>
          )({ context }),
        component: AdminIndexRoute.options.component,
      }),
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/management",
        component: ManagementPage,
      }),
    ]),
  ]),
});

followHistory(router);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
