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
import { Route as BotApprovalsRoute } from "@/routes/_authed/_app/bots.$agentId.approvals";
import { Route as BotProfileRoute } from "@/routes/_authed/_app/bots.$agentId.index";
import { Route as BotMemoryRoute } from "@/routes/_authed/_app/bots.$agentId.memory";
import { Route as BotSetupRoute } from "@/routes/_authed/_app/bots.$agentId.setup";
import { Route as DescribeRoute } from "@/routes/_authed/admin/approvals_.describe";
import { Route as AdminTeamRoute } from "@/routes/_authed/admin/teams_.$teamId";

/**
 * The screens that show a name a person chose in a header or a select, as pages of their own for
 * long-names-layout.test.tsx to bundle and load in a browser: a Bot's page, whose title is its name,
 * three of the pages under it, whose Back link is its name, Admin → Approvals → Describe it in
 * words, whose rules each pick a Bot by name, and a team's page in Admin, whose title is the team's
 * name and whose parent team is picked by name. Each is the app's own route, at its own address, in
 * its real frame. What the server answers comes from the test.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
});

/** A frame like the app's own: its sidebar and the inset panel the page scrolls in. */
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

/** A Bot's pages scroll in the window's own panel, as the app's frame gives them. */
const appRoute = createRoute({
  getParentRoute: () => authedRoute,
  id: "_app",
  component: () => (
    <div className="flex h-svh flex-col overflow-hidden bg-background text-foreground">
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
  // A Bot's Memory page asks the deployment before it loads, as the app's router lets it.
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      adminRoute.addChildren([
        placed(
          DescribeRoute,
          () => adminRoute,
          "/approvals_/describe",
          "/approvals/describe",
        ),
        placed(
          AdminTeamRoute,
          () => adminRoute,
          "/teams_/$teamId",
          "/teams/$teamId",
        ),
        elsewhere(() => adminRoute, "/approvals"),
        elsewhere(() => adminRoute, "/teams"),
      ]),
      appRoute.addChildren([
        placed(
          BotProfileRoute,
          () => appRoute,
          "/bots/$agentId/",
          "/bots/$agentId/",
        ),
        placed(
          BotApprovalsRoute,
          () => appRoute,
          "/bots/$agentId/approvals",
          "/bots/$agentId/approvals",
        ),
        placed(
          BotMemoryRoute,
          () => appRoute,
          "/bots/$agentId/memory",
          "/bots/$agentId/memory",
        ),
        placed(
          BotSetupRoute,
          () => appRoute,
          "/bots/$agentId/setup",
          "/bots/$agentId/setup",
        ),
        elsewhere(() => appRoute, "/bots"),
        elsewhere(() => appRoute, "/memory"),
        elsewhere(() => appRoute, "/bots/$agentId/routines"),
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
