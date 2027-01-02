import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as ProvidersRoute } from "@/routes/_authed/admin/providers";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { Route as SettingsProvidersRoute } from "@/routes/_authed/settings/providers";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * Admin → AI providers in Admin's real frame and behind Admin's own gate (`admin/route.tsx`), and
 * Settings → AI providers beside it, for admin-providers-connection.test.tsx to bundle and load in a
 * browser. Anyone the gate turns away lands on a page that says Home. What the server answers
 * comes from the test's routes.
 *
 * Started in `default`, the organization those routes answer for, as every test does.
 */
setCurrentOrganization("default");

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: routeTreeWith(rootRoute, [
    // Admin's own gate: an admin, or back to Home.
    real(AdminRoute, { take: ["beforeLoad", "component"] }),
    real(ProvidersRoute),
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
    real(SettingsProvidersRoute),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => (
        <main>
          <h1 data-app-home="">Home</h1>
        </main>
      ),
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
