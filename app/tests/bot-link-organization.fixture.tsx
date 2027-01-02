import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { PageShell } from "@/components/layout/page-shell";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as NewConversationRoute } from "@/routes/_authed/_app/channel/new";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The app as bot-link-organization-browser.test.tsx loads it: the signed-in gate itself (`_authed`'s
 * own `beforeLoad`, which reads the person's organizations and follows a link's `?organization=`),
 * the organization boundary, the app's real frame (`_authed/_app`), and the real new conversation
 * page a shared Bot's link opens (`/channel/new?agent=`), with its own `beforeLoad`. OpenBot's API
 * is the test's routes (organization-notices-browser.ts, for a person in two organizations).
 */
const rootRoute = createRootRoute({
  component: () => (
    <OrganizationBoundary>
      <Outlet />
    </OrganizationBoundary>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: routeTreeWith(rootRoute, [
    real(AuthedRoute, {
      take: ["beforeLoad", "errorComponent"],
      component: Outlet,
    }),
    real(AppRoute),
    under(AppRoute, {
      path: "/",
      component: () => (
        <PageShell title="Home">
          <p>Start a conversation.</p>
        </PageShell>
      ),
    }),
    // The app's own route, at its own path, under the frame.
    real(NewConversationRoute, { take: "all" }),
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
