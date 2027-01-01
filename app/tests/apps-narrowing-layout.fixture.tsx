import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { PageRows, PageShell } from "@/components/layout/page-shell";
import { KeepAppToAdminsDialog } from "@/components/manage/keep-app-to-admins-dialog";
import {
  AppTeamGrantsRow,
  SkillTeamGrantsRow,
} from "@/components/team-grants/team-grants-row";
import { TeamDetailPage } from "@/components/teams/team-page";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The three narrowings that say first who loses a connector, as the app draws them, as a page of
 * their own for apps-narrowing-layout.test.tsx to bundle and load in a browser:
 *
 * - `?dialog=keep`: Keep Notion to admins?, as a connector's page opens it when "Bot owners can give
 *   it to their Bots" is turned off;
 * - `?dialog=teams`: a connector's Teams row, whose dialog asks before a save that takes teams off;
 * - `?dialog=delete`: a team's page, whose Delete team asks first;
 * - `?dialog=skill`: a skill's Teams row, whose dialog asks before a save that takes teams off.
 *
 * `&preview=1` is a deployment that says `appsNarrowingPreview` (and, for a skill,
 * `skillsNarrowingPreview`); without it, one that doesn't, which
 * draws each as it was before the count. What the server answers comes from the test's routes. The
 * page has no sign-in in front of it, so it starts in `default`, the organization those routes
 * answer for.
 */
setCurrentOrganization("default");

const search = new URLSearchParams(location.search);
const dialog = search.get("dialog");
const offers = search.get("preview") === "1";
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  listEntryChanges: true,
  ...(offers ? { appsNarrowingPreview: true } : {}),
  ...(offers && dialog === "skill" ? { skillsNarrowingPreview: true } : {}),
});

function Screen() {
  if (dialog === "delete") return <TeamDetailPage teamId="team_sales" />;
  if (dialog === "skill")
    return (
      <PageShell description="Writes the daily standup." title="Standup">
        <PageRows>
          <SkillTeamGrantsRow
            separator="after"
            skillId="standup"
            title="Standup"
          />
        </PageRows>
      </PageShell>
    );
  return (
    <PageShell description="Pages and databases." title="Notion">
      <PageRows>
        {dialog === "teams" ? (
          <AppTeamGrantsRow appId="notion" separator="after" title="Notion" />
        ) : (
          <KeepAppToAdminsDialog
            appId="notion"
            onCancel={() => {}}
            onConfirm={() => {}}
            title="Notion"
          />
        )}
      </PageRows>
    </PageShell>
  );
}

const rootRoute = createRootRoute();
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => (
        <div className="min-h-svh bg-background text-foreground">
          <Screen />
        </div>
      ),
    }),
    // Where a team's page leads back to; never opened here.
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/teams",
      component: () => null,
    }),
  ]),
});

const element = document.getElementById("root");
if (element)
  createRoot(element).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
