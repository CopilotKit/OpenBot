import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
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
import { real, routeTreeWith, under } from "./real-route-ids";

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

const router = createRouter({
  context: { queryClient },
  history: createBrowserHistory(),
  routeTree: routeTreeWith(rootRoute, [
    real(SettingsRoute),
    under(SettingsRoute, {
      path: "/",
      component: () => (
        <PageShell title="General">
          <p data-page="General">The page</p>
        </PageShell>
      ),
    }),
    real(AdminRoute),
    // The overview's own loader, with the router's context as the app hands it over.
    real(AdminIndexRoute, { take: ["loader", "component"] }),
    under(AdminRoute, { path: "/management", component: ManagementPage }),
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
