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
import { Route as AuditRoute } from "@/routes/_authed/admin/audit";
import { Route as BoundariesRoute } from "@/routes/_authed/admin/boundaries";
import { Route as RuleRoute } from "@/routes/_authed/admin/boundaries_.$index";
import { Route as NewRuleRoute } from "@/routes/_authed/admin/boundaries_.new";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * Boundaries (the list, a rule, Add rule) and Admin's Activity, as a page of their own for
 * boundaries-screens-layout.test.tsx to bundle and load in a browser. They are the real screens in
 * Admin's real frame, its sidebar and inset panel, as `routes/_authed/admin/route.tsx` draws them.
 * What the server answers comes from the test's routes.
 *
 * The page has no sign-in in front of it, so it starts in `default`, the organization those routes
 * answer for, as every test does (preload.ts, which a page loaded in a browser does not run).
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

/*
 * The Boundaries screens read their own params and navigate by their own route, so they are mounted
 * under their own ids, with everything their route files give them.
 */
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: routeTreeWith(rootRoute, [
    real(AdminRoute, {
      component: () => (
        <SidebarShell className="h-svh overflow-hidden">
          <AdminSidebar />
          <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
            <Outlet />
          </SidebarInset>
        </SidebarShell>
      ),
    }),
    real(BoundariesRoute, { take: "all" }),
    real(NewRuleRoute, { take: "all" }),
    real(RuleRoute, { take: "all" }),
    real(AuditRoute),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
