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
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AppRoute } from "@/routes/_authed/admin/plugins/$key";
import { Route as AppBotRoute } from "@/routes/_authed/admin/plugins/$key_.bots.$agentId";
import { Route as AppToolRoute } from "@/routes/_authed/admin/plugins/$key_.tools.$tool";
import { Route as NewSkillRoute } from "@/routes/_authed/admin/skills_.new";
import { Route as WhatIfRoute } from "@/routes/_authed/admin/what-if";

/**
 * The Admin pages that list an app's actions for a person to choose from, as a page of their own for
 * readable-actions-layout.test.tsx to bundle and load in a browser: an app's page and its Grant tools
 * dialog, one tool's page, an app's page for one Bot, What would happen's Tool chip, and a new
 * skill's tools. Each is the app's own route in Admin's real frame, built the way
 * team-grants-screens.fixture.tsx builds it. What the server answers comes from the test's routes.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
});

/** Admin's frame: the same sidebar and inset panel as the app's own Admin layout. */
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

/** One of the app's file routes, placed under Admin as the generated tree places it. */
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
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      adminRoute.addChildren([
        placed(WhatIfRoute, "/what-if", "/what-if"),
        placed(AppRoute, "/plugins/$key", "/plugins/$key"),
        placed(
          AppBotRoute,
          "/plugins/$key_/bots/$agentId",
          "/plugins/$key/bots/$agentId",
        ),
        placed(
          AppToolRoute,
          "/plugins/$key_/tools/$tool",
          "/plugins/$key/tools/$tool",
        ),
        placed(NewSkillRoute, "/skills_/new", "/skills/new"),
        elsewhere("/plugins"),
        elsewhere("/skills"),
        elsewhere("/audit"),
      ]),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
