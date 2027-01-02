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
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { SidebarInset } from "@/components/ui/sidebar";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { Route as AdminUsageRoute } from "@/routes/_authed/admin/usage";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { Route as SettingsUsageRoute } from "@/routes/_authed/settings/usage";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * Admin's Usage and a person's own Usage in Settings, as a page of their own for
 * token-usage-screens-layout.test.tsx to bundle and load in a browser. They are the real screens in
 * the real frames: Admin's sidebar and inset panel, as `routes/_authed/admin/route.tsx` draws them,
 * and Settings' as `routes/_authed/settings/route.tsx` does. What the server answers comes from the
 * test's routes.
 *
 * The page has no sign-in in front of it, so it starts in `default`, the organization those routes
 * answer for, as every test does.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const router = createRouter({
  history: createBrowserHistory(),
  // Both screens under their real ids, in their layouts drawn as the frames.
  routeTree: routeTreeWith(rootRoute, [
    real(AdminRoute, {
      component: () => (
        <SidebarShell className="h-svh overflow-hidden">
          <AdminSidebar />
          <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
            <Outlet />
          </SidebarInset>
        </SidebarShell>
      ),
    }),
    real(AdminUsageRoute),
    real(SettingsRoute, {
      component: () => (
        <SidebarShell className="h-svh overflow-hidden">
          <SettingsSidebar />
          <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
            <Outlet />
          </SidebarInset>
        </SidebarShell>
      ),
    }),
    real(SettingsUsageRoute),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
