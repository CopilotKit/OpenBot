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
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { parseSearchText } from "@/lib/search-text";
import { queryClient } from "@/query-client";
import { Route as AuditRoute } from "@/routes/_authed/admin/audit";
import { Route as WhatIfRoute } from "@/routes/_authed/admin/what-if";

/**
 * Admin's Activity and What would happen, the real screens at their own route ids, read through the
 * router as router.tsx sets it up, for audit-try-a-change-browser.test.tsx to load in a browser.
 * OpenBot's API is the test's routes.
 */
const rootRoute = createRootRoute({ component: Outlet });

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "/_authed",
  component: Outlet,
});
const adminRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/admin",
  component: Outlet,
});
const wire = (route: unknown, path: string) =>
  (route as { update: (options: unknown) => never }).update({
    id: path,
    path,
    getParentRoute: () => adminRoute,
  });

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  parseSearch: parseSearchText,
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      adminRoute.addChildren([
        wire(AuditRoute, "/audit"),
        wire(WhatIfRoute, "/what-if"),
      ]),
    ]),
  ]),
});

(window as unknown as { openbotRouter: unknown }).openbotRouter = router;

// What the signed-in gate sets from the person's organizations before any screen draws.
setCurrentOrganization("default");

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
