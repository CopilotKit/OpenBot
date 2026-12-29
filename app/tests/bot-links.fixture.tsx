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
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ConversationRoute } from "@/routes/_authed/_app/channel/$channelId";
import { Route as ChiefOfStaffRoute } from "@/routes/_authed/_app/chief-of-staff.index";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { Route as StartRoute } from "@/routes/_authed/_app/start.$startId";

/**
 * The places a link opens a Bot's conversation from, for bot-links-browser.test.tsx to bundle and
 * load in a browser: Home (`/?ask=`, `/?bot=`), the placeholder Home's send opens (`/start`), the
 * Chief of Staff's address (`/chief-of-staff?ask=`) and the conversation it goes on to, each the
 * app's own route. What the server answers comes from the test.
 *
 * A new person is signed in, as the signed-in gate leaves them.
 */
setCurrentOrganization("default");
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "nia",
  name: "Nia Okafor",
  email: "nia.okafor@northwind.example",
} as AuthenticatedUser);

/** The app's frame around the page, as `_app` draws it, without the sidebar's own lists. */
const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

/** A file route of the app's, mounted at its own path under this root. */
function at<T extends { update: (options: never) => unknown }>(
  route: T,
  path: string,
) {
  return route.update({
    id: path,
    path,
    getParentRoute: () => rootRoute,
  } as never) as never;
}

const router = createRouter({
  history: createBrowserHistory(),
  // Home reads the edition before it draws, through the router's query client, as the app's does.
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    at(HomeRoute, "/"),
    at(StartRoute, "/start/$startId"),
    at(ChiefOfStaffRoute, "/chief-of-staff"),
    at(ConversationRoute, "/channel/$channelId"),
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
