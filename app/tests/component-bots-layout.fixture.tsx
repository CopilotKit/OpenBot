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
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ComponentRoute } from "@/routes/_authed/admin/components/$name";
import { Route as ComponentBotsRoute } from "@/routes/_authed/admin/components/$name_.bots";
import { Route as SkillRoute } from "@/routes/_authed/admin/skills_.$slug";

/**
 * A component's page under Admin, its Available to screen, and a skill's page (a screen with a
 * switch per Bot, to look at beside it), as a page of their own for component-bots-layout.test.tsx
 * to bundle and load in a browser. Each is the app's own route, at its own address, in Admin's real
 * frame, with every Bot in the organization listed as Admin lists them. What the server answers
 * comes from the test's routes.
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
    <BotListScopeProvider scope="organization">
      <SidebarShell className="h-svh overflow-hidden">
        <AdminSidebar />
        <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
          <Outlet />
        </SidebarInset>
      </SidebarShell>
    </BotListScopeProvider>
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
        placed(ComponentRoute, "/components/$name", "/components/$name"),
        placed(
          ComponentBotsRoute,
          "/components/$name_/bots",
          "/components/$name/bots",
        ),
        placed(SkillRoute, "/skills_/$slug", "/skills/$slug"),
        elsewhere("/components"),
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
