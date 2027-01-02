import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { PageShell } from "@/components/layout/page-shell";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { TeamDetailPage } from "@/components/teams/team-page";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProposedBotRender } from "@/lib/copilot/bot-tools";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as MemoryRoute } from "@/routes/_authed/_app/memory";
import { Route as RoutinesRoute } from "@/routes/_authed/_app/routines";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { Route as TeamsRoute } from "@/routes/_authed/settings/teams";
import { Route as TermsRoute } from "@/routes/_authed/terms";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The app as organization-moving.test.tsx, organization-removed.test.tsx,
 * organization-held-reload.test.tsx and organization-held-recovery.test.tsx load it in a browser:
 * the signed-in gate itself (`_authed`'s own `beforeLoad`: who is signed in and the organization they
 * work in, then the terms, onboarding and the AI connection), the terms screen it sends people to,
 * the organization boundary `_authed` puts around everything, and the app's real frame
 * (`_authed/_app`: the strip, its panels and every bar over the page). The routes keep the app's own
 * ids, so a screen that reads its own route (the terms screen reads `?next=`) finds it. Inside the
 * frame, Routines is the real page; home is a stand-in heading. Memory and Teams are the real pages
 * too, and so are a team's page and the card a Bot proposes a new Bot on
 * (organization-held-actions.test.tsx). OpenBot's API is the test's routes.
 *
 * `window.openbotRouter` lets the test move between pages as a link does, at any window width, and
 * `window.openbotQueryClient` lets it drop an answer the app kept, as the cache does by itself with
 * an answer nothing has shown for five minutes.
 */
const rootRoute = createRootRoute({
  component: () => (
    <OrganizationBoundary>
      <Outlet />
    </OrganizationBoundary>
  ),
});

/*
 * Every route below keeps the app's own id and address (real-route-ids.ts). Settings' own frame is
 * left out: Teams and a team's page sit under a bare `settings`, as the pages alone.
 */
const routes = [
  // The signed-in gate, as routes/_authed.tsx has it.
  real(AuthedRoute, {
    take: ["beforeLoad", "errorComponent"],
    component: Outlet,
  }),
  // Where the gate sends somebody with terms to agree to, as routes/_authed/terms.tsx has it.
  real(TermsRoute, { take: ["validateSearch", "beforeLoad", "component"] }),
  real(AppRoute),
  under(AppRoute, {
    path: "/",
    component: () => (
      <PageShell title="Home">
        <p>Start a conversation.</p>
      </PageShell>
    ),
  }),
  real(RoutinesRoute),
  // Memory and Teams draw a failed read in the error's own words (organization-unavailable-pages.test.tsx).
  // Memory's page without its route's edition check: the test's deployment offers memory.
  real(MemoryRoute),
  real(TeamsRoute),
  // A press refused while Northwind is held (organization-held-actions.test.tsx): adding somebody to
  // a team on the team's real page, and creating a Bot from the card a Bot puts in a conversation.
  under(SettingsRoute, {
    path: "/teams/$teamId",
    component: function Team() {
      const { teamId } = useParams({ strict: false }) as { teamId: string };
      return <TeamDetailPage teamId={teamId} />;
    },
  }),
  // The card as a conversation draws it, with the run waiting on the person's answer.
  under(AppRoute, {
    path: "/propose-bot",
    component: () => (
      <PageShell title="Conversation">
        <ProposedBotRender
          args={{
            name: "Renewal Desk",
            title: "Accounts Receivable",
            roleDescription:
              "Follow up on renewals that are due this month. Say which ones are late.",
          }}
          respond={async () => {}}
        />
      </PageShell>
    ),
  }),
];

const router = createRouter({
  history: createBrowserHistory(),
  // What every gate is handed, as router.tsx gives it.
  context: { queryClient },
  // The app's own error boundary, as router.tsx gives every route.
  defaultErrorComponent: ReportedErrorComponent,
  routeTree: routeTreeWith(rootRoute, routes),
});

(window as unknown as { openbotRouter: unknown }).openbotRouter = router;
(window as unknown as { openbotQueryClient: unknown }).openbotQueryClient =
  queryClient;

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
