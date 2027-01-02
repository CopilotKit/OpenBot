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
import { Composer } from "@/components/channels/composer/composer";
import { PageShell } from "@/components/layout/page-shell";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as OrganizationSettingsRoute } from "@/routes/_authed/settings/organization";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The app as composer-draft-organization-switch-browser.test.tsx loads it: the signed-in gate itself
 * (`_authed`'s own `beforeLoad`), the organization boundary `_authed` puts around everything, the
 * app's real frame (`_authed/_app`: the strip, with the account menu and its organization switcher),
 * and the real Settings > Organization page, where an owner deletes an organization. Home draws the
 * message box as home does: its unsent message kept under `home`, its files held in this browser
 * until a message makes a conversation. OpenBot's API is the test's routes
 * (organization-notices-browser.ts).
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
    // Home's box, as routes/_authed/_app/index.tsx draws it with no Bot picked.
    under(AppRoute, {
      path: "/",
      component: () => (
        <PageShell title="Home">
          <CopilotKitProvider
            credentials="include"
            runtimeUrl="/api/copilotkit"
          >
            <Composer
              className="w-full max-w-3xl"
              draftKey="home"
              holdsFilesUntilSent
              onSubmit={async () => {}}
            />
          </CopilotKitProvider>
        </PageShell>
      ),
    }),
    real(OrganizationSettingsRoute, { take: ["beforeLoad", "component"] }),
  ]),
});

(window as unknown as { openbotRouter: unknown }).openbotRouter = router;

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
