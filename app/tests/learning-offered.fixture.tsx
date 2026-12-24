import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as SkillsRoute } from "@/routes/_authed/_app/skills";
import { Route as AdminOverviewRoute } from "@/routes/_authed/admin/index";
import { Route as AdminLayoutRoute } from "@/routes/_authed/admin/route";

/**
 * Admin's overview in Admin's frame, and Skills in the app's, for learning-offered-layout.test.tsx to
 * load in a browser: the screens that draw Learning, as an organization with it and one without sees
 * them. Every read goes to the API, which the test serves, the deployment's `learning` included.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

const component = (route: { options: { component?: unknown } }) =>
  route.options.component as () => ReactNode;

const rootRoute = createRootRoute({ component: () => <Outlet /> });

/** A route's own loader, so each screen opens with what its route warms first, as in the app. */
const loaderOf =
  (route: { options: { loader?: unknown } }) =>
  async (match: { context: unknown }): Promise<void> => {
    await (route.options.loader as ((match: unknown) => unknown) | undefined)?.(
      match,
    );
  };

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "admin-frame",
  loader: loaderOf(AdminLayoutRoute),
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    adminRoute.addChildren([
      createRoute({
        getParentRoute: () => adminRoute,
        path: "/admin",
        loader: loaderOf(AdminOverviewRoute),
        component: component(AdminOverviewRoute),
      }),
    ]),
    appRoute.addChildren([
      createRoute({
        getParentRoute: () => appRoute,
        path: "/skills",
        loader: loaderOf(SkillsRoute),
        component: () => <SkillsSettingsPage creating={false} />,
      }),
    ]),
  ]),
  context: { queryClient },
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
