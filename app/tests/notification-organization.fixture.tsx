import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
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
import { PageShell } from "@/components/layout/page-shell";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { OtherOrganizationGate } from "@/components/organizations/other-organization-page";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { listRoutines } from "@/lib/api/generated/routines/routines";
import { useDesktopOpenRequests } from "@/lib/desktop/open-requests";
import { useServiceWorkerOpenRequests } from "@/lib/web-push/open-requests";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { organizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as ConversationRoute } from "@/routes/_authed/_app/channel/$channelId";
import { Route as GroupRoute } from "@/routes/_authed/_app/group/$channelId";

/**
 * The app as notification-organization-browser.test.tsx loads it: the signed-in gate itself
 * (`_authed`'s own `beforeLoad`, which reads the person's organizations and follows an address's
 * `?organization=`), the gate's page for an organization the person isn't in, the organization
 * boundary, the app's real frame (`_authed/_app`) and the real conversation pages a notification
 * opens (`/channel/$channelId`, `/group/$channelId`). The Bots and Apps pages a notification also
 * opens stand in as a heading and the organization's own routine, read from the server, so which
 * organization drew them is seen. OpenBot's API is the test's routes (organization-notices-browser.ts).
 */
const rootRoute = createRootRoute({
  component: function Root() {
    // As the app's root hears a click on a notification in a window already open: OpenBot Desktop's
    // event, and the service worker's message (public/sw.js), both a route change to the page.
    useDesktopOpenRequests();
    useServiceWorkerOpenRequests();
    return (
      <OrganizationBoundary>
        <Outlet />
      </OrganizationBoundary>
    );
  },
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

const appRoute = createRoute({
  getParentRoute: () => authedRoute,
  id: "_app",
  component: AppRoute.options.component as () => ReactNode,
});

/** A page of the organization the app works in, told by its one routine. */
function StandIn({ title, children }: { title: string; children?: ReactNode }) {
  const routine = useQuery({
    queryKey: ["routines", "stand-in"],
    queryFn: () => listRoutines(organizationId()),
  });
  return (
    <PageShell title={title}>
      <p data-slot="organization-routine">
        {routine.data?.routines[0]?.title ?? ""}
      </p>
      {children}
    </PageShell>
  );
}

const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: () => <StandIn title="Home" />,
});

const botsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/bots",
  component: () => <StandIn title="Bots" />,
});

const appsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/admin/plugins",
  validateSearch: (search: Record<string, unknown>) => ({
    request: typeof search.request === "string" ? search.request : undefined,
  }),
  component: function Apps() {
    const { request } = appsRoute.useSearch();
    return (
      <StandIn title="Apps">
        <p data-request={request ?? ""} data-slot="apps-request" />
      </StandIn>
    );
  },
});

// The app's own routes, at their own paths, under the frame.
const conversationRoute = ConversationRoute.update({
  id: "/channel/$channelId",
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
} as never) as never;
const groupRoute = GroupRoute.update({
  id: "/group/$channelId",
  path: "/group/$channelId",
  getParentRoute: () => appRoute,
} as never) as never;

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      appRoute.addChildren([
        homeRoute,
        botsRoute,
        conversationRoute,
        groupRoute,
      ]),
      appsRoute,
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
          <TooltipProvider>
            <RouterProvider router={router as never} />
          </TooltipProvider>
        </CopilotKitProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
