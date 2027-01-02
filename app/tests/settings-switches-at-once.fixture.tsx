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
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as NotificationsRoute } from "@/routes/_authed/settings/notifications";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * Settings → Notifications, as a page of its own for settings-switches-at-once-browser.test.tsx to
 * bundle and load in a browser: where each kind of update goes (a switch for each way) and the
 * phones that get them (a Remove on each). The app's own route, at its own address, in Settings'
 * frame. What the server answers, and when, comes from the test.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  // The page, whole, in Settings' frame, under their real ids (tests/real-route-ids.ts).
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
    real(NotificationsRoute, { take: "all" }),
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
