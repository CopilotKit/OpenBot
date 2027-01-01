import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { PageRows, PageShell } from "@/components/layout/page-shell";
import { JustMeDialog } from "@/components/manage/added-server-rows";
import { EveryBotOffDialog } from "@/components/manage/every-bot-off-dialog";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The two narrowings that say first who loses a connector where the server says
 * `appsNarrowingPreviewAllChanges`, as the app draws them, as a page of their own for
 * apps-narrowing-rest-layout.test.tsx to bundle and load in a browser:
 *
 * - `?dialog=everybot`: Stop giving Notion to every Bot?, as a connector's page opens it when Every
 *   Bot is turned off;
 * - `?dialog=justme`: Make RevOps data just yours?, as a server's Who it's for row opens it when Just
 *   me is picked, by someone who isn't an admin (its longest words).
 *
 * `&preview=1` is a deployment that says `appsNarrowingPreviewAllChanges`; without it, one that
 * doesn't, which draws Just me as it was before the count. What the server answers comes from the
 * test's routes. The page has no sign-in in front of it, so it starts in `default`, the organization
 * those routes answer for.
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
  appsNarrowingPreview: true,
  ...(offers ? { appsNarrowingPreviewAllChanges: true } : {}),
});

function Screen() {
  return (
    <PageShell description="Pages and databases." title="Notion">
      <PageRows>
        {dialog === "justme" ? (
          <JustMeDialog
            admin={false}
            changing={false}
            onCancel={() => {}}
            onConfirm={() => {}}
            organizationName="Acme"
            server={{ id: "revops", title: "RevOps data" }}
          />
        ) : (
          <EveryBotOffDialog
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
  ]),
});

const element = document.getElementById("root");
if (element)
  createRoot(element).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
