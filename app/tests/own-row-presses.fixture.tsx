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
import { SharedUseRequests } from "@/components/approvals/shared-use-requests";
import { ArtifactViewer } from "@/components/artifacts/viewer/artifact-viewer";
import { BotProfile } from "@/components/bot-profile/profile";
import { PageShell } from "@/components/layout/page-shell";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Bot } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { identityKeys } from "@/lib/identity/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { Route as BrowseRoute } from "@/routes/_authed/_app/connections.browse.composio";
import { Route as ComponentRoute } from "@/routes/_authed/admin/components/$name";
import { Route as PeopleRoute } from "@/routes/_authed/admin/people";
import { PauseControl } from "@/skins/opendots/frame";

/**
 * The screens whose presses wait on their own row, or say why the server refused them, as pages of
 * their own for own-row-presses-browser.test.tsx and refusals-said-browser.test.tsx to bundle and
 * load in a browser. Each is the app's own screen; what the server answers, and when, comes from the
 * test (`page.route`).
 *
 *   /people                       Admin, People
 *   /organization                 Organization settings, Members
 *   /shared-use                   Approvals' shared account requests
 *   /connections/browse/composio  Browse apps
 *   /bot                          a Bot's page (Active, Notifications, the pause banner)
 *   /pause                        the top bar's pause control
 *   /admin/components/$name       Admin, a UI component
 *   /artifact                     the artifact viewer, for ?artifact=<id>
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
});
queryClient.setQueryData(organizationKeys.mine(), {
  organizations: [
    {
      id: "default",
      slug: "acme",
      name: "Acme Freight",
      role: "admin",
      personal: false,
      active: true,
    },
  ],
  canCreate: true,
  currentId: "default",
});
// Browse apps asks which sign-ins a person has linked; nothing here.
queryClient.setQueryDefaults(identityKeys.links(), { staleTime: Infinity });
queryClient.setQueryDefaults(identityKeys.providers(), {
  staleTime: Infinity,
});
queryClient.setQueryData(identityKeys.links(), []);
queryClient.setQueryData(identityKeys.providers(), {
  slack: false,
  github: false,
});

/** The Bot the Bot's page and the pause control are about, in the API's own shape. */
const EXPENSES: Bot = {
  id: "expenses",
  name: "Expense Review",
  title: "",
  roleDescription: "Reviews expense reports before they are paid.",
  avatarSeed: "Expense Review",
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: false,
  mine: true,
  assignedToMe: false,
  lastConversationAt: null,
  builtIn: true,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
};

const search = new URLSearchParams(location.search);

const rootRoute = createRootRoute({
  component: () => (
    <div className="h-svh overflow-auto bg-background text-foreground">
      <Outlet />
    </div>
  ),
});
const authed = createRoute({
  getParentRoute: () => rootRoute,
  id: "_authed",
  component: Outlet,
});

/** One of the app's file routes, placed as the generated tree places it. */
const placed = (route: unknown, id: string, path: string) =>
  (route as { update: (options: unknown) => never }).update({
    id,
    path,
    getParentRoute: () => authed,
  });

/** A screen of this fixture's own, at `path`. */
const screen = (path: string, component: () => React.JSX.Element) =>
  createRoute({ getParentRoute: () => authed, path, component });

/** A page these screens link to and never open. */
const elsewhere = (path: string) =>
  createRoute({ getParentRoute: () => authed, path, component: () => null });

const People = PeopleRoute.options.component as () => React.JSX.Element;

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    authed.addChildren([
      screen("/people", () => <People />),
      screen("/organization", () => <OrganizationSettingsPage />),
      screen("/shared-use", () => (
        <PageShell title="Approvals">
          <SharedUseRequests />
        </PageShell>
      )),
      placed(
        BrowseRoute,
        "/connections/browse/composio",
        "/connections/browse/composio",
      ),
      screen("/bot", () => (
        <PageShell title={EXPENSES.name}>
          <BotProfile agent={EXPENSES} />
        </PageShell>
      )),
      screen("/pause", () => (
        <header className="flex h-16 items-center justify-end gap-4 border-b px-[22px]">
          <PauseControl botId={EXPENSES.id} name={EXPENSES.name} />
        </header>
      )),
      placed(
        ComponentRoute,
        "/admin/components/$name",
        "/admin/components/$name",
      ),
      screen("/artifact", () => (
        <div className="flex h-dvh flex-col">
          <ArtifactViewer
            artifactId={search.get("artifact") ?? ""}
            onVersionChange={() => {}}
            place="page"
            version={undefined}
          />
        </div>
      )),
      elsewhere("/admin/components"),
      elsewhere("/admin/components/$name/bots"),
      elsewhere("/connections"),
      elsewhere("/connections/$key"),
      elsewhere("/channel/new"),
      elsewhere("/channel/$channelId"),
      elsewhere("/bots/$agentId/activity"),
      elsewhere("/admin/organization"),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>,
  );
