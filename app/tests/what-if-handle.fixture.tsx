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
import type { AuditEvent } from "@/components/audit/audit-cells";
import { PageShell } from "@/components/layout/page-shell";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WhyButton } from "@/components/what-if/why-button";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { parseSearchText } from "@/lib/search-text";
import { handoverDeps } from "@/lib/what-if/handover";
import { queryClient } from "@/query-client";
import { Route as WhatIfRoute } from "@/routes/_authed/admin/what-if";
import answers from "./what-if.fixture.json";

/**
 * The hand-over from Audit's "Why?" to What would happen, as what-if-handle-browser.test.tsx loads it
 * in a browser: the real Why? button and its dialog on one Audit row, and the real what-if page at its
 * own route id, read through the router as router.tsx sets it up (the app's own search parsing and
 * error screen). OpenBot's API is the test's routes.
 *
 * `window.openbotHandover` lets the test choose the handle's random part, so an all-digit one is
 * tried every run rather than once in 280.
 */
const rootRoute = createRootRoute({ component: Outlet });

const auditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => (
    <PageShell title="Audit">
      <WhyButton event={answers.event as unknown as AuditEvent} />
    </PageShell>
  ),
});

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
const whatIfRoute = (
  WhatIfRoute as unknown as { update: (options: unknown) => never }
).update({
  id: "/what-if",
  path: "/what-if",
  getParentRoute: () => adminRoute,
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  parseSearch: parseSearchText,
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: rootRoute.addChildren([
    auditRoute,
    authedRoute.addChildren([adminRoute.addChildren([whatIfRoute])]),
  ]),
});

(window as unknown as { openbotHandover: unknown }).openbotHandover =
  handoverDeps;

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
