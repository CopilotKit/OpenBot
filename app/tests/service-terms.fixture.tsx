import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRouteWithContext,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@/components/theme-provider";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { surviveTranslators } from "@/lib/page-translators";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";
import { Route as TermsRoute } from "@/routes/_authed/terms";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The signed-in gate, the terms screen and onboarding, for service-terms.test.tsx to bundle and
 * load in a browser. The gate is `_authed`'s own `beforeLoad`, and the terms screen and onboarding
 * are their own routes, so where a person is sent is what the app does. Home and Settings behind the
 * gate are pages that say their names: this is about getting there. What the server answers comes
 * from the test's routes.
 *
 * Started in `default`, the organization those routes answer for, as every test does. And ready for
 * a page translator before anything draws, as the app's own start (main.tsx) is.
 */
surviveTranslators();
setCurrentOrganization("default");

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: routeTreeWith(rootRoute, [
    // The app's own gate, as it runs in front of every signed-in page.
    real(AuthedRoute, { take: ["beforeLoad"], component: () => <Outlet /> }),
    real(TermsRoute, { take: "all" }),
    real(OnboardingRoute, { take: "all" }),
    under(AuthedRoute, {
      path: "/settings",
      component: () => <h1 data-app-settings="">Settings</h1>,
    }),
    under(AuthedRoute, {
      path: "/",
      component: () => <h1 data-app-home="">Home</h1>,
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
