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
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { RenewalNotices } from "@/components/auth/renewal-notices";
import { Composer } from "@/components/channels/composer/composer";
import { PageShell } from "@/components/layout/page-shell";
import { NewOrganizationDialog } from "@/components/organizations/new-organization-dialog";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as AppRoute } from "@/routes/_authed/_app";

/**
 * The app as new-organization-switch-browser.test.tsx loads it: the root's toasts and its hosted
 * sign-in renewal notices (`__root`), the signed-in gate itself (`_authed`'s own `beforeLoad`), the
 * organization boundary `_authed` puts around everything with the New organization dialog inside it,
 * as `_authed` mounts it, the app's real frame (`_authed/_app`: the strip, with the account menu, its
 * organization switcher and its New organization entry), and home's message box, whose unsent message
 * is kept per organization. OpenBot's API is the test's routes (organization-notices-browser.ts).
 */
const rootRoute = createRootRoute({
  component: () => (
    <>
      <Outlet />
      <Toaster />
      <RenewalNotices />
    </>
  ),
});

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
  beforeLoad: (args) => AuthedRoute.options.beforeLoad?.(args as never),
  errorComponent: AuthedRoute.options.errorComponent,
  component: () => (
    <OrganizationBoundary>
      <NewOrganizationDialog />
      <Outlet />
    </OrganizationBoundary>
  ),
});

const appRoute = createRoute({
  getParentRoute: () => authedRoute,
  id: "_app",
  component: AppRoute.options.component as () => ReactNode,
});

// Home's box, as routes/_authed/_app/index.tsx draws it with no Bot picked.
const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: () => (
    <PageShell title="Home">
      <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
        <Composer
          className="w-full max-w-3xl"
          draftKey="home"
          holdsFilesUntilSent
          onSubmit={async () => {}}
        />
      </CopilotKitProvider>
    </PageShell>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([appRoute.addChildren([homeRoute])]),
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
