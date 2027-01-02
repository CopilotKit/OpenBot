import { QueryClientProvider, useQuery } from "@tanstack/react-query";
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
import { OtherOrganizationGate } from "@/components/organizations/other-organization-page";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { listRoutines } from "@/lib/api/generated/routines/routines";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { organizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as SignRoute } from "@/routes/sign";
import { Route as SupportEndedRoute } from "@/routes/support-ended";

/**
 * The pages before the app, as gates-browser.test.tsx loads them: the real sign-in page
 * (`/sign`, with its own `beforeLoad`), the real page an unsupported version lands on
 * (`/support-ended`), and the real signed-in gate (`_authed`'s own `beforeLoad`, which follows an
 * address's `?organization=`) with its page for an organization the person isn't in. The pages
 * behind the gate stand in as a heading and the organization's own routine, read from the server,
 * so which organization drew them is seen. OpenBot's API is the test's routes
 * (organization-notices-browser.ts).
 *
 * `window.openbotRouter` lets the test move between pages as a link does.
 */
const rootRoute = createRootRoute({
  component: () => (
    <OrganizationBoundary>
      <Outlet />
    </OrganizationBoundary>
  ),
});

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
  beforeLoad: (args) => AuthedRoute.options.beforeLoad?.(args as never),
  errorComponent: AuthedRoute.options.errorComponent,
  // As `AuthedApp` wraps the page in it.
  component: () => (
    <OtherOrganizationGate>
      <Outlet />
    </OtherOrganizationGate>
  ),
});

/** A page of the organization the app works in, told by its one routine. */
function StandIn({ title }: { title: string }) {
  const routine = useQuery({
    queryKey: ["routines", "stand-in"],
    queryFn: () => listRoutines(organizationId()),
  });
  return (
    <PageShell title={title}>
      <p data-slot="organization-routine">
        {routine.data?.routines[0]?.title ?? ""}
      </p>
    </PageShell>
  );
}

const homeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/",
  component: () => <StandIn title="Home" />,
});

const botsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/bots",
  component: () => <StandIn title="Bots" />,
});

// The app's own pages before sign-in, at their own paths.
const signRoute = SignRoute.update({
  id: "/sign",
  path: "/sign",
  getParentRoute: () => rootRoute,
} as never) as never;
const supportEndedRoute = SupportEndedRoute.update({
  id: "/support-ended",
  path: "/support-ended",
  getParentRoute: () => rootRoute,
} as never) as never;

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([homeRoute, botsRoute]),
    signRoute,
    supportEndedRoute,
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
