import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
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

const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  beforeLoad: async (options) => {
    await (
      AuthedRoute.options.beforeLoad as unknown as (
        given: typeof options,
      ) => Promise<void>
    )(options);
  },
  component: () => (
    <OrganizationBoundary>
      <RedesignRoot />
      <Outlet />
    </OrganizationBoundary>
  ),
});

const onboardingRoute = (
  OnboardingRoute as unknown as {
    update: (options: unknown) => typeof OnboardingRoute;
  }
).update({
  id: "/onboarding",
  path: "/onboarding",
  getParentRoute: () => authedRoute,
});

const termsRoute = (
  TermsRoute as unknown as {
    update: (options: unknown) => typeof TermsRoute;
  }
).update({
  id: "/terms",
  path: "/terms",
  getParentRoute: () => authedRoute,
});

const appRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/connections/$key",
  component: function AppPage() {
    const { key } = appRoute.useParams();
    return <h1 data-app-connect={key}>{key}</h1>;
  },
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      onboardingRoute as never,
      termsRoute as never,
      appRoute,
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/",
        component: () => <h1 data-app-home="">Home</h1>,
      }),
    ]),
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
