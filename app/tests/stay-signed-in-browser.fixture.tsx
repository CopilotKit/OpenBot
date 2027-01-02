import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createBrowserHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SignedOutWatch } from "@/components/auth/signed-out-watch";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { LiveUpdates } from "@/components/layout/live-updates";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useComputerControl } from "@/lib/computers/use-control";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { parseSearchText } from "@/lib/search-text";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as SignRoute } from "@/routes/sign";

/**
 * The signed-in gate, the sign-in screen and a home in the app's real frame, for
 * stay-signed-in-browser.test.tsx to bundle and load in Chromium and WebKit. The gate is `_authed`'s
 * own: its checks, its pending state (the app's frame for somebody who was signed in, with the
 * connection line in it) and its error screen. Home is drawn in the frame `routes/_authed/_app.tsx`
 * draws, the sidebar and the inset panel with the connection line at its top, around a page that
 * says its name. In a plain browser: no desktop app around the page.
 */
const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
});

const gate = AuthedRoute.options;
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  beforeLoad: gate.beforeLoad,
  pendingComponent: gate.pendingComponent,
  errorComponent: gate.errorComponent,
  pendingMs: gate.pendingMs,
  pendingMinMs: gate.pendingMinMs,
  // What `_authed`'s own app mounts to find out, while it is open, that nobody is signed in any more.
  component: () => (
    <>
      <SignedOutWatch />
      <LiveUpdates />
      <Outlet />
    </>
  ),
} as never) as unknown as AnyRoute;

/** A Bot's computer on screen: the read of who has its wheel, as the computer panel makes it. */
function Wheel() {
  const { control } = useComputerControl("bot_1");
  return <span hidden data-wheel={control?.holder ?? ""} />;
}

const signRoute = (
  SignRoute as unknown as {
    update: (options: unknown) => typeof SignRoute;
  }
).update({ id: "/sign", path: "/sign", getParentRoute: () => rootRoute });

function Home() {
  return (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <ConnectionBanner />
        <main className="flex flex-1 items-center justify-center">
          <h1 className="font-medium text-2xl" data-app-home="">
            Home
          </h1>
          <Wheel />
        </main>
      </SidebarInset>
    </SidebarShell>
  );
}

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  parseSearch: parseSearchText,
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: rootRoute.addChildren([
    signRoute as never,
    authedRoute.addChildren([
      createRoute({
        getParentRoute: () => authedRoute,
        path: "/",
        component: Home,
      } as never) as unknown as AnyRoute,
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
