import { QueryClientProvider, useMutation } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { RenewalNotices } from "@/components/auth/renewal-notices";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { clientRequest } from "@/lib/client";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { parseSearchText } from "@/lib/search-text";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as WindowSignedInRoute } from "@/routes/desktop.signed-in";
import { Route as SignRoute } from "@/routes/sign";

/**
 * The signed-in gate, the sign-in screen and `/desktop/signed-in`, for desktop-window-sign-in.test.tsx
 * to bundle and load in a browser, as OpenBot Desktop's window loads them on the OpenBot's own
 * address. Each is the app's own route: `_authed`'s `beforeLoad`, `/sign`'s route and screen, and
 * `/desktop/signed-in`'s page. Behind the gate, a conversation's address that says its name, home,
 * and a page with the app's own sign-out.
 */
setCurrentOrganization("default");

const rootRoute = createRootRouteWithContext<RouterContext>()({
  // The toasts and the renewal's notices, as `__root.tsx` mounts them.
  component: () => (
    <>
      <Outlet />
      <Toaster />
      <RenewalNotices />
    </>
  ),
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
  // The gate's own pending state, which draws the connection line while its checks wait for OpenBot.
  pendingComponent: AuthedRoute.options.pendingComponent as never,
  pendingMs: 0,
  pendingMinMs: 0,
  component: () => <Outlet />,
});

const own = <T,>(route: T, path: string) =>
  (route as unknown as { update: (options: unknown) => T }).update({
    id: path,
    path,
    getParentRoute: () => rootRoute,
  });

/** A write an admin makes, through the app's one transport, with its Idempotency-Key. */
const saveName = () =>
  clientRequest(
    "/api/v2/organizations/default/people/me",
    {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        "Idempotency-Key": "key-1",
      },
      body: JSON.stringify({ name: "Travis R." }),
    },
    "Your name could not be saved",
  ).catch(() => undefined);

function SignOutPage() {
  const signOut = useMutation(signOutMutationOptions(queryClient));
  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-4">
      <button onClick={() => signOut.mutate()} type="button">
        Sign out
      </button>
      <button onClick={() => void saveName()} type="button">
        Save name
      </button>
    </main>
  );
}

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  parseSearch: parseSearchText,
  routeTree: rootRoute.addChildren([
    own(SignRoute, "/sign") as never,
    own(WindowSignedInRoute, "/desktop/signed-in") as never,
    authedRoute.addChildren([
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/channel/$id",
        // With the connection line at its top, as the app's frame draws it.
        component: () => (
          <div className="flex h-dvh flex-col">
            <ConnectionBanner />
            <main className="flex flex-1 items-center justify-center">
              <h1 className="font-medium text-2xl">Conversation</h1>
            </main>
          </div>
        ),
      }),
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/settings",
        component: SignOutPage,
      }),
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/",
        component: () => (
          <main className="flex h-dvh items-center justify-center">
            <h1 className="font-medium text-2xl" data-app-home="">
              Home
            </h1>
          </main>
        ),
      }),
    ]),
  ]),
});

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
