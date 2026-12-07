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
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as IdentityProvidersRoute } from "@/routes/_authed/admin/identity-providers";
import { Route as PermissionsRoute } from "@/routes/_authed/admin/permissions";

/**
 * The admin screens whose switches change the organization's settings, as pages of their own for
 * admin-switches-at-once-browser.test.tsx to bundle and load in a browser: Admin → Permissions (a
 * switch for each permission) and Admin → Identity providers (Require SSO). Each is the app's own
 * route, at its own address, in Admin's frame. What the server answers, and when, comes from the test.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
});

const adminRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "admin",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

/** One of the app's file routes, placed under its frame as the generated tree places it. */
const placed = (route: unknown, id: string, path: string) =>
  (route as { update: (options: unknown) => never }).update({
    id,
    path,
    getParentRoute: () => adminRoute,
  });

/** A page these screens link to and never open. */
const elsewhere = (path: string) =>
  createRoute({
    getParentRoute: () => adminRoute,
    path,
    component: () => null,
  });

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      adminRoute.addChildren([
        placed(PermissionsRoute, "/permissions", "/permissions"),
        placed(
          IdentityProvidersRoute,
          "/identity-providers",
          "/identity-providers",
        ),
        elsewhere("/permissions/describe"),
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
