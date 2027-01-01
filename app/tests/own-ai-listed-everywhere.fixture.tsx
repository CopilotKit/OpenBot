import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AdminProvidersRoute } from "@/routes/_authed/admin/providers";
import { Route as SettingsProvidersRoute } from "@/routes/_authed/settings/providers";

/**
 * Settings → AI providers and Admin → AI providers, each in the app's real frame and by its real
 * route's component, for own-ai-listed-everywhere-browser.test.tsx to bundle and load in a browser.
 * What the server answers comes from the test's routes.
 *
 * Started in `default`, the organization those routes answer for, as every test does.
 */
setCurrentOrganization("default");

const component = (route: { options: { component?: unknown } }) =>
  route.options.component as () => ReactNode;

const rootRoute = createRootRoute({ component: () => <Outlet /> });

function frame(sidebar: ReactNode) {
  return () => (
    <SidebarShell className="h-svh overflow-hidden">
      {sidebar}
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  );
}

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "settings-frame",
  component: frame(<SettingsSidebar />),
});
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "admin-frame",
  component: frame(<AdminSidebar />),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    settingsRoute.addChildren([
      createRoute({
        getParentRoute: () => settingsRoute,
        path: "/settings/providers",
        component: component(SettingsProvidersRoute),
      }),
    ]),
    adminRoute.addChildren([
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/admin/providers",
        component: component(AdminProvidersRoute),
      }),
    ]),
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
