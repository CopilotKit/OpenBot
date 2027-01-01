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
import { PageShell } from "@/components/layout/page-shell";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { OtherOrganizationGate } from "@/components/organizations/other-organization-page";
import { InvitationCount } from "@/components/settings-frame/invitation-count";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RedesignRoot } from "@/lib/deployment/redesign-root";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";

/**
 * Asking to join an organization, and answering, as request-access-browser.test.tsx loads it: the
 * real signed-in gate (`_authed`'s own `beforeLoad`, which follows an address's `?organization=`)
 * with its page for an organization the person isn't in, and the real Organization settings page,
 * with the count the way to it carries. The new design's mark is set as the app sets it
 * (`RedesignRoot`), from the server's own answer. OpenBot's API is the test's routes
 * (organization-notices-browser.ts).
 *
 * `window.openbotRouter` lets the test move between pages as a link does.
 */
const rootRoute = createRootRoute({
  component: () => (
    <OrganizationBoundary>
      <RedesignRoot />
      <Outlet />
    </OrganizationBoundary>
  ),
});

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
  beforeLoad: (args) => AuthedRoute.options.beforeLoad?.(args as never),
  errorComponent: AuthedRoute.options.errorComponent,
  component: () => (
    <OtherOrganizationGate>
      <Outlet />
    </OtherOrganizationGate>
  ),
});

const homeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/",
  component: () => (
    <PageShell title="Home">
      {/* The way to Organization settings, as Settings' navigation draws it, with its count. */}
      <p data-slot="way-to-organization">
        Organization <InvitationCount />
      </p>
    </PageShell>
  ),
});

const organizationRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/settings/organization",
  component: () => (
    <div className="min-h-svh bg-background text-foreground">
      <OrganizationSettingsPage />
    </div>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([homeRoute, organizationRoute]),
  ]),
});
(window as unknown as { openbotRouter: unknown }).openbotRouter = router;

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
