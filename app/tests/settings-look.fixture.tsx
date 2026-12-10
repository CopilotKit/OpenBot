import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ActivityRoute } from "@/routes/_authed/settings/_personal/activity";
import { Route as ApprovalsRoute } from "@/routes/_authed/settings/approvals";
import { Route as GalleryRoute } from "@/routes/_authed/settings/components-gallery/index";
import { Route as GeneralRoute } from "@/routes/_authed/settings/index";
import { Route as NotificationsRoute } from "@/routes/_authed/settings/notifications";
import { Route as SetupRoute } from "@/routes/_authed/settings/setup";
import { Route as VaultRoute } from "@/routes/_authed/settings/vault";

/**
 * Settings → General, Notifications, Approvals, Vault, Setup, Components gallery and Activity, as pages of their own for
 * settings-look-browser.test.tsx to bundle and load in a browser: the app's own routes, at their own
 * addresses, in Settings' frame. What the server answers comes from the test.
 */
setCurrentOrganization("default");

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
});

const settingsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "settings",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <SettingsSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

/** One of Settings' own routes, at its own address under Settings. */
const page = (route: unknown, path: string) =>
  (route as { update: (options: unknown) => never }).update({
    id: path,
    path,
    getParentRoute: () => settingsRoute,
  });

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      settingsRoute.addChildren([
        page(GeneralRoute, "/"),
        page(ApprovalsRoute, "/approvals"),
        page(SetupRoute, "/setup"),
        page(GalleryRoute, "/components-gallery/"),
        page(ActivityRoute, "/activity"),
        page(NotificationsRoute, "/notifications"),
        page(VaultRoute, "/vault"),
      ]),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <CopilotKitProvider runtimeUrl="/api/copilotkit">
            <RouterProvider router={router as never} />
          </CopilotKitProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>,
  );
