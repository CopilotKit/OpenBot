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
import { Route as ComponentBotsRoute } from "@/routes/_authed/admin/components/$name_.bots";
import { Route as AppRoute } from "@/routes/_authed/admin/plugins/$key";
import { Route as AppBotRoute } from "@/routes/_authed/admin/plugins/$key_.bots.$agentId";
import { Route as AppToolRoute } from "@/routes/_authed/admin/plugins/$key_.tools.$tool";
import { Route as CheckInsRoute } from "@/routes/_authed/admin/proactive";
import { Route as SkillRoute } from "@/routes/_authed/admin/skills_.$slug";

/**
 * Admin's lists of every Bot that say whose each Bot is, as pages of their own for
 * bot-owner-lists-layout.test.tsx to bundle and load in a browser: a skill's page, an app's page
 * (By Bot), one of its tools, one person's Bot on it, Check-ins, and a UI component's Available to
 * to look at beside them. Each is the app's own route, at its own address, in Admin's real frame.
 * What the server answers comes from the test's routes.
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
        placed(
          ComponentBotsRoute,
          "/components/$name_/bots",
          "/components/$name/bots",
        ),
        placed(SkillRoute, "/skills_/$slug", "/skills/$slug"),
        placed(AppRoute, "/plugins/$key", "/plugins/$key"),
        placed(
          AppToolRoute,
          "/plugins/$key_/tools/$tool",
          "/plugins/$key/tools/$tool",
        ),
        placed(
          AppBotRoute,
          "/plugins/$key_/bots/$agentId",
          "/plugins/$key/bots/$agentId",
        ),
        placed(CheckInsRoute, "/proactive", "/proactive"),
        elsewhere("/components"),
        elsewhere("/components/$name"),
        elsewhere("/skills"),
        elsewhere("/plugins"),
        elsewhere("/audit"),
        elsewhere("/permissions"),
        elsewhere("/teams"),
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
