import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { ThemeProvider } from "@/components/theme-provider";
import { RedesignRoot } from "@/lib/deployment/redesign-root";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";
import { Route as TermsRoute } from "@/routes/_authed/terms";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The signed-in gate, the terms and onboarding, for first-visit-browser.test.tsx to bundle and load
 * in a browser. The gate is `_authed`'s own `beforeLoad`, the terms and onboarding are their own
 * routes, and the new
 * design is marked on the page as the app marks it (`RedesignRoot`), so what a person sees and where
 * they are sent is what the app does. Behind the gate is a page that says Home, and an app's page
 * as a deep link opens it; the sign-in screen is a stand-in that says Sign in.
 */
setCurrentOrganization("default");

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: routeTreeWith(rootRoute, [
    real(AuthedRoute, {
      take: ["beforeLoad"],
      component: () => (
        <OrganizationBoundary>
          <RedesignRoot />
          <Outlet />
        </OrganizationBoundary>
      ),
    }),
    real(OnboardingRoute, { take: "all" }),
    real(TermsRoute, { take: "all" }),
    under(AuthedRoute, {
      path: "/connections/$key",
      component: function AppPage() {
        const { key } = useParams({ strict: false }) as { key?: string };
        return <h1 data-app-connect={key}>{key}</h1>;
      },
    }),
    under(AuthedRoute, {
      path: "/",
      component: () => <h1 data-app-home="">Home</h1>,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/sign",
      component: () => <h1 data-sign-in="">Sign in</h1>,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
