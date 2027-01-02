import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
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
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { Route as SettingsProvidersRoute } from "@/routes/_authed/settings/providers";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * Settings → AI providers and Admin → AI providers, each in the app's real frame and by its real
 * route's component, for own-ai-listed-everywhere-browser.test.tsx to bundle and load in a browser.
 * What the server answers comes from the test's routes.
 *
 * Started in `default`, the organization those routes answer for, as every test does.
 */
setCurrentOrganization("default");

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

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: routeTreeWith(rootRoute, [
    real(SettingsRoute, { take: [], component: frame(<SettingsSidebar />) }),
    real(SettingsProvidersRoute),
    real(AdminRoute, { take: [], component: frame(<AdminSidebar />) }),
    real(AdminProvidersRoute),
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
