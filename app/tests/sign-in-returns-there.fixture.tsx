import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useSearch,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ApiKeysPage } from "@/components/settings/api-keys";
import { ThemeProvider } from "@/components/theme-provider";
import { restoreParkedReturn } from "@/lib/auth/return-address";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { parseSearchText } from "@/lib/search-text";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as SignRoute } from "@/routes/sign";

/**
 * The signed-in gate, the sign-in screen and the API keys page, for sign-in-returns-there.test.tsx
 * to bundle and load in a browser. The gate is `_authed`'s own `beforeLoad`, the sign-in screen is
 * `/sign`'s own route (its search, its check for somebody signed in already, its screen), and the
 * API keys page is the app's own, so where a person is sent and where they land is what the app
 * does. Home is a page that says its name: this is about getting somewhere else.
 *
 * The router reads the address as the app's does (`parseSearchText`). Started in `default`, the
 * organization the test's routes answer for.
 */
setCurrentOrganization("default");

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
});

const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  // The app's own gate, as it runs in front of every signed-in page.
  beforeLoad: async (options) => {
    await (
      AuthedRoute.options.beforeLoad as unknown as (
        given: typeof options,
      ) => Promise<void>
    )(options);
  },
  component: () => <Outlet />,
});

const signRoute = (
  SignRoute as unknown as {
    update: (options: unknown) => typeof SignRoute;
  }
).update({ id: "/sign", path: "/sign", getParentRoute: () => rootRoute });

// As the app's router does before it is made (router.tsx).
restoreParkedReturn();

/** Home, saying its name and the words a link handed it (`?ask=`), as the app's home starts its box with them. */
function Home() {
  const ask = (useSearch({ strict: false }) as { ask?: unknown }).ask;
  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-2">
      <h1 className="font-medium text-2xl" data-app-home="">
        Home
      </h1>
      {typeof ask === "string" ? <p data-app-ask="">{ask}</p> : null}
    </main>
  );
}

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  parseSearch: parseSearchText,
  routeTree: rootRoute.addChildren([
    signRoute as never,
    authedRoute.addChildren([
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/settings/api-keys",
        component: ApiKeysPage,
      }),
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/",
        component: Home,
      }),
    ]),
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
