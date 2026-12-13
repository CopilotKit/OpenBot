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
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AdminComputersRoute } from "@/routes/_authed/admin/computers";
import { Route as SettingsVaultRoute } from "@/routes/_authed/settings/vault";

/**
 * Settings → Vault and Admin → Computers, as pages of their own for the browser tests that press
 * their buttons (vault-delete-at-once-browser.test.tsx, computers-press-at-once-browser.test.tsx).
 * Each is the app's own route, at its own address, in its real frame. What the server answers, and
 * when, comes from the test.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
});

/** A frame like the app's own: its sidebar and the inset panel the page scrolls in. */
const frame = (sidebar: React.ReactNode) => () => (
  <SidebarShell className="h-svh overflow-hidden">
    {sidebar}
    <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
      <Outlet />
    </SidebarInset>
  </SidebarShell>
);

const adminRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "admin",
  component: frame(<AdminSidebar />),
});

const settingsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "settings",
  component: frame(<SettingsSidebar />),
});

/** One of the app's file routes, placed under its frame as the generated tree places it. */
const placed = (
  route: unknown,
  parent: () => unknown,
  id: string,
  path: string,
) =>
  (route as { update: (options: unknown) => never }).update({
    id,
    path,
    getParentRoute: parent,
  });

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      adminRoute.addChildren([
        placed(
          AdminComputersRoute,
          () => adminRoute,
          "/computers",
          "/computers",
        ),
      ]),
      settingsRoute.addChildren([
        placed(SettingsVaultRoute, () => settingsRoute, "/vault", "/vault"),
      ]),
    ]),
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
