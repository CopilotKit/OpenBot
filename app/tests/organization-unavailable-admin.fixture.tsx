import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { PageShell } from "@/components/layout/page-shell";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { signedInUser } from "@/lib/auth/queries";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { queryClient } from "@/query-client";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as ApprovalsRoute } from "@/routes/_authed/admin/approvals";
import { Route as PlaygroundRoute } from "@/routes/_authed/admin/components/new";
import { Route as ComputersRoute } from "@/routes/_authed/admin/computers";
import { Route as LearningRoute } from "@/routes/_authed/admin/learning";
import { Route as ProactiveRoute } from "@/routes/_authed/admin/proactive";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { Route as SettingsApprovalsRoute } from "@/routes/_authed/settings/approvals";
import { Route as NotificationsRoute } from "@/routes/_authed/settings/notifications";
import { Route as SetupRoute } from "@/routes/_authed/settings/setup";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The app as organization-unavailable-admin-pages.test.tsx loads it in a browser: the signed-in
 * gate's first step, the organization boundary, and the app's real frame, as
 * organization-notices.fixture.tsx has them. Inside it a stand-in home, and at their own ids the real pages the
 * end-to-end test of database sharding found mishandling an outage: Admin's Computers, Playground,
 * Automatic learning and Approvals, Settings' Setup, and Skills; and pages a sweep after it found
 * the same way: Admin's Routines, and Settings' Approvals and Notifications. Admin's pages list every Bot in the
 * organization, as Admin's frame has them (lib/agents/list-scope.tsx).
 */
const rootRoute = createRootRoute({
  beforeLoad: () => signedInUser(queryClient),
  component: () => (
    <OrganizationBoundary>
      <Outlet />
    </OrganizationBoundary>
  ),
});

/*
 * Each page under its own id: Home and Skills in the app's real frame (`_authed/_app`), Admin's pages
 * under Admin with every Bot in the organization in their lists, Settings' under Settings. Admin's
 * and Settings' own frames are left out: they read the deployment, which is what is down here.
 */
const router = createRouter({
  history: createBrowserHistory(),
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: routeTreeWith(rootRoute, [
    real(AppRoute),
    under(AppRoute, {
      path: "/",
      component: () => (
        <PageShell title="Home">
          <p>Start a conversation.</p>
        </PageShell>
      ),
    }),
    under(AppRoute, {
      path: "/skills",
      component: () => <SkillsSettingsPage creating={false} />,
    }),
    real(AdminRoute, {
      component: () => (
        <BotListScopeProvider scope="organization">
          <Outlet />
        </BotListScopeProvider>
      ),
    }),
    real(ComputersRoute),
    real(PlaygroundRoute),
    real(LearningRoute),
    real(ApprovalsRoute),
    real(ProactiveRoute),
    real(SetupRoute),
    real(SettingsApprovalsRoute),
    real(NotificationsRoute),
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
