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
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ConnectedAccountRoute } from "@/routes/_authed/_app/connections.$key";
import { Route as AddServerRoute } from "@/routes/_authed/_app/connections.new";
import { Route as AdminPluginToolRoute } from "@/routes/_authed/admin/plugins/$key_.tools.$tool";

/**
 * The screens where an app is given to Bots and an account at it is kept, as pages of their own for
 * the app-presses browser tests to bundle and load: Admin → an app's action, with a switch per Bot,
 * an app's own page under Connections, with the person's accounts at it, and Connections' Add
 * custom MCP, which asks who the server is for. Each is the app's own
 * route, at its own address, in its real frame. What the server answers comes from the test.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
});

/** Admin's frame as `routes/_authed/admin/route.tsx` draws it: its sidebar, and every Bot listed. */
const adminRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "admin",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <BotListScopeProvider scope="organization">
          <Outlet />
        </BotListScopeProvider>
      </SidebarInset>
    </SidebarShell>
  ),
});

/** The app's pages scroll in the window's own panel, as the app's frame gives them. */
const appRoute = createRoute({
  getParentRoute: () => authedRoute,
  id: "_app",
  component: () => (
    <div className="h-svh overflow-auto bg-background text-foreground">
      <Outlet />
    </div>
  ),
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

/** A page these screens link to and never open. */
const elsewhere = (parent: () => unknown, path: string) =>
  createRoute({
    getParentRoute: parent as () => typeof adminRoute,
    path,
    component: () => null,
  });

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      adminRoute.addChildren([
        placed(
          AdminPluginToolRoute,
          () => adminRoute,
          "/plugins/$key_/tools/$tool",
          "/plugins/$key/tools/$tool",
        ),
        elsewhere(() => adminRoute, "/plugins/$key"),
        elsewhere(() => adminRoute, "/plugins"),
        elsewhere(() => adminRoute, "/audit"),
      ]),
      appRoute.addChildren([
        placed(
          AddServerRoute,
          () => appRoute,
          "/connections/new",
          "/connections/new",
        ),
        placed(
          ConnectedAccountRoute,
          () => appRoute,
          "/connections/$key",
          "/connections/$key",
        ),
        elsewhere(() => appRoute, "/connections"),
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
