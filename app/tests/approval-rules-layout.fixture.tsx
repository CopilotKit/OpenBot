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
import { Route as BotApprovalsRoute } from "@/routes/_authed/_app/bots.$agentId.approvals";
import { Route as AdminApprovalsRoute } from "@/routes/_authed/admin/approvals";
import { Route as SettingsApprovalsRoute } from "@/routes/_authed/settings/approvals";

/**
 * Every list of approval rules, as pages of their own for approval-rules-layout.test.tsx to bundle
 * and load in a browser: Admin → Approvals (the organization rules), Settings → Approvals (rules
 * for every Bot, the organization's locked among them) and one Bot's Approvals. Each is the app's
 * own route, at its own address, in its real frame. What the server answers comes from the test.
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

/** A Bot's pages scroll in the window's own panel, as the app's frame gives them. */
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
          AdminApprovalsRoute,
          () => adminRoute,
          "/approvals",
          "/approvals",
        ),
        elsewhere(() => adminRoute, "/approvals/describe"),
      ]),
      settingsRoute.addChildren([
        placed(
          SettingsApprovalsRoute,
          () => settingsRoute,
          "/approvals",
          "/approvals",
        ),
      ]),
      appRoute.addChildren([
        placed(
          BotApprovalsRoute,
          () => appRoute,
          "/bots/$agentId/approvals",
          "/bots/$agentId/approvals",
        ),
        elsewhere(() => appRoute, "/bots/$agentId"),
        elsewhere(() => appRoute, "/bots"),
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
