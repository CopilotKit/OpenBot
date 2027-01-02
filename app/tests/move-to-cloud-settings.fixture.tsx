import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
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
import { Route as ComputerRoute } from "@/routes/_authed/settings/computer";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * Settings → Computer in the app's real settings frame, inside OpenBot Desktop with OpenBot on this
 * computer, for move-to-cloud-settings.test.tsx to bundle and load in a browser. The desktop app is
 * the test's `__TAURI_INTERNALS__`, and the server its routes.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const router = createRouter({
  history: createBrowserHistory(),
  // Settings → Computer under its real id, in the settings layout drawn as the frame.
  routeTree: routeTreeWith(rootRoute, [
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
    real(ComputerRoute),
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
