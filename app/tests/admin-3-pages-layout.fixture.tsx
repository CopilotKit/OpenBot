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
import { TurnAppOffPage } from "@/components/manage/turn-app-off-page";
import { AccessRequestPage } from "@/components/plugins/access-request-page";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { appAccessKeys } from "@/lib/app-access/queries";
import { approvalKeys } from "@/lib/approvals";
import { appKeys } from "@/lib/apps/queries";
import { authKeys } from "@/lib/auth/queries";
import { componentKeys } from "@/lib/components/queries";
import { credentialKeys } from "@/lib/credentials/queries";
import {
  type EnterpriseOverview,
  enterpriseKeys,
} from "@/lib/enterprise/queries";
import { identityProviderKeys } from "@/lib/identity-providers/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { pluginKeys } from "@/lib/plugins/queries";
import { queryClient } from "@/query-client";
import { Route as ApprovalsRoute } from "@/routes/_authed/admin/approvals";
import { Route as AuditRoute } from "@/routes/_authed/admin/audit";
import { Route as ComponentsRoute } from "@/routes/_authed/admin/components/index";
import { Route as VaultRoute } from "@/routes/_authed/admin/credentials";
import { Route as IdentityRoute } from "@/routes/_authed/admin/identity-providers";
import { Route as ManagementRoute } from "@/routes/_authed/admin/management";
import { Route as PeopleRoute } from "@/routes/_authed/admin/people";
import { Route as PermissionsRoute } from "@/routes/_authed/admin/permissions";
import { Route as ConnectorsRoute } from "@/routes/_authed/admin/plugins/index";
import { Route as ProactiveRoute } from "@/routes/_authed/admin/proactive";
import { Route as ProvidersRoute } from "@/routes/_authed/admin/providers";
import { Route as TeamsRoute } from "@/routes/_authed/admin/teams";

/**
 * Admin settings' remaining pages in the new design, for admin-3-pages-layout.test.tsx to load in a
 * browser: the app's own pages in Settings' frame, inside Admin's mark (data-admin-pages) as the admin
 * route draws them. The server answers nothing; what the Connectors pages read is already in the
 * cache. The person is an admin of "Northstar", where Bot Admin is offered.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.botAdmin("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "team",
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u1",
  name: "Avery Chen",
  email: "avery@northstar.example",
  role: "admin",
});
queryClient.setQueryData(organizationKeys.mine(), {
  currentId: "default",
  organizations: [{ id: "default", name: "Northstar" }],
});

const tool = (name: string, grantedTo: string[]) => ({
  name,
  ref: `gmail/${name}`,
  grantedTo,
});
queryClient.setQueryData(appKeys.list(), [
  {
    id: "gmail",
    title: "Gmail",
    logo: null,
    summary: "Email",
    lastError: null,
    source: "catalogue",
    tools: [tool("list_messages", ["b1"]), tool("send_message", ["b1"])],
  },
  {
    id: "notion",
    title: "Notion",
    logo: null,
    summary: "Docs",
    lastError: null,
    source: "catalogue",
    tools: [tool("search_pages", ["b1", "b2"])],
  },
  // One row of each mark a connector can lead with, beside Gmail's and Notion's brand pictures:
  // OpenBot's own line glyph, and the initial of a server with no mark at all.
  {
    id: "routines",
    title: "Routines",
    logo: null,
    summary: "Schedules",
    lastError: null,
    source: "catalogue",
    tools: [tool("list_routines", ["b1"])],
  },
  {
    id: "e2e-chat",
    title: "E2E Chat",
    logo: null,
    summary: "Chat",
    lastError: null,
    source: "catalogue",
    tools: [tool("send_chat", ["b1"])],
  },
]);
queryClient.setQueryData(appKeys.catalogue(), [
  { key: "linear", title: "Linear", summary: "Issues", auth: "user-oauth" },
  { key: "github", title: "GitHub", summary: "Code", auth: "user-oauth" },
]);
queryClient.setQueryData(appKeys.setup(), {
  directoryAvailable: false,
});
queryClient.setQueryData(pluginKeys.connections(), { connections: [] });
queryClient.setQueryData(appAccessKeys.inbox(undefined), {
  requests: [
    {
      id: "r1",
      appKey: "linear",
      appTitle: "Linear",
      kind: "enable",
      status: "pending",
      note: "The launch tracker lives in Linear.",
      urgent: true,
      agentId: "b1",
      botName: "Launch Desk",
      requestedBy: "u2",
      requesterEmail: "maya@northstar.example",
      requesterName: "Maya Chen",
      createdAt: "2026-12-30T09:00:00.000Z",
      resolvedAt: null,
      resolvedBy: null,
      actions: [],
    },
  ],
  counts: { total: 1, byApp: { linear: 1 } },
});
queryClient.setQueryData(componentKeys.list(), [
  {
    name: "progress",
    title: "Progress",
    kind: "progress",
    published: true,
    hasUnpublishedChanges: true,
    draftDescription: "Shows how far a task has come.",
  },
  {
    name: "note",
    title: "Note",
    kind: "note",
    published: false,
    hasUnpublishedChanges: false,
    draftDescription: "A short note in a reply.",
  },
]);

queryClient.setQueryData(credentialKeys.list(), [
  {
    id: "c1",
    kind: "model",
    provider: "anthropic",
    keyId: "anthropic-default",
    metadata: {},
    createdAt: "2026-11-02T09:00:00.000Z",
    revokedAt: null,
  },
]);
queryClient.setQueryData(identityProviderKeys.list(), {
  managedHere: true,
  providers: [
    {
      providerId: "northstar-okta",
      issuer: "https://northstar.okta.example",
      domain: "northstar.example",
      protocol: "saml",
      registeredBy: "u1",
      deployment: false,
    },
  ],
});

queryClient.setQueryData(approvalKeys.settings, {
  enabled: true,
  rules: [],
  teamRules: [],
  team: {
    enforceAutoReview: false,
    customRulesEnabled: true,
    hostCommandsCap: "ask",
    defaultMode: "manual",
    defaultModeSet: true,
    autoModeAvailable: true,
    skipApprovalsAvailable: false,
    skipApprovalsAvailableSet: true,
  },
});
/*
 * Typed whole, so a field the pages read is never missing: a partial seed took Connectors' page
 * down (its approved-connectors section reads the allowlist).
 */
const overview: EnterpriseOverview = {
  capabilities: [],
  settings: {
    ssoRequired: false,
    actionRecording: false,
    inactiveComputerDays: 30,
    modelAllowlist: { enabled: false, models: [] },
    mcpAllowlist: { enabled: false, servers: [] },
    skillSharing: false,
    proactiveDailyRuns: 24,
    modelSelection: true,
  },
  groups: [],
  network: [],
  defaultDestinations: [],
  mcpServers: [],
  builtInModel: null,
  scim: {
    configured: false,
    connectionId: "",
    baseUrl: null,
    rotating: false,
  },
  otel: { configured: false },
  actionRecordRetentionDays: 90,
};
queryClient.setQueryData(enterpriseKeys.overview(), overview);

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

const drawn = (route: { options: { component?: unknown } }) =>
  route.options.component as () => ReactNode;

/** Admin's mark around Settings' frame, as routes/_authed/admin/route.tsx draws it. */
function AdminFrame() {
  return (
    <div data-admin-pages="">
      <SettingsFrame />
    </div>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const frame = createRoute({
  getParentRoute: () => rootRoute,
  id: "admin",
  component: AdminFrame,
});
const page = (path: string, component: () => ReactNode) =>
  createRoute({ getParentRoute: () => frame, path, component });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    frame.addChildren([
      page("/admin", () => null),
      page("/admin/plugins", drawn(ConnectorsRoute)),
      page("/admin/plugins/requests/r1", () => (
        <AccessRequestPage requestId="r1" />
      )),
      page("/admin/plugins/gmail/turn-off", () => (
        <TurnAppOffPage appId="gmail" />
      )),
      page("/admin/approvals", drawn(ApprovalsRoute)),
      page("/admin/permissions", drawn(PermissionsRoute)),
      page("/admin/components", drawn(ComponentsRoute)),
      page("/admin/people", drawn(PeopleRoute)),
      page("/admin/teams", drawn(TeamsRoute)),
      page("/admin/credentials", drawn(VaultRoute)),
      page("/admin/providers", drawn(ProvidersRoute)),
      page("/admin/proactive", drawn(ProactiveRoute)),
      page("/admin/audit", drawn(AuditRoute)),
      page("/admin/identity-providers", drawn(IdentityRoute)),
      page("/admin/management", drawn(ManagementRoute)),
      page("/settings", () => null),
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
