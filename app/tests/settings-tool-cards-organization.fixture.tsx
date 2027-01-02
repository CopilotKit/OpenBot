import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { ComputersPage } from "@/components/manage/computers-page";
import { CredentialsPage } from "@/components/manage/credentials-page";
import { OrganizationAppSwitch } from "@/components/manage/organization-app-switch";
import { OrganizationSettingsPage } from "@/components/organizations/organization-settings-page";
import { AccessRequestsSection } from "@/components/plugins/access-requests";
import { AiConnectionRows } from "@/components/settings/ai-connection-list";
import { SetupChecklist } from "@/components/setup/setup-checklist";
import { TeamDetailPage } from "@/components/teams/team-page";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AiConnections } from "@/lib/ai-connection/queries";
import type {
  OrganizationMember,
  Team,
  TeamMember,
} from "@/lib/api/generated/model";
import { componentListQueryOptions } from "@/lib/components/queries";
import { computerFleetPagesQueryOptions } from "@/lib/computers/queries";
import { credentialListQueryOptions } from "@/lib/credentials/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ComponentsRoute } from "@/routes/_authed/admin/components/index";
import { personBody } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
  deploymentBody,
  SETUP_CHECKLIST_PATH,
  setupChecklistResponse,
} from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequest,
  appAccessRequestBody,
} from "./bot-grants-api";
import { OrganizationsServed } from "./organizations-served";
import {
  ORG_CALLS,
  type OrgCall,
  orgWaitingRequests,
} from "./settings-tool-cards-organization.calls";

/**
 * The organization tools' cards (manage_app_for_org, manage_organization, and the admin tools' new
 * actions) in a real conversation, beside the screens they change, for
 * settings-tool-cards-organization-layout.test.tsx to load in a browser. This page plays the server.
 *
 * Each conversation is the app's own transcript (`ChatTranscript`) given the messages a turn leaves:
 * calls waiting on the person, which the transcript draws as approval cards from the approvals this
 * page serves, and calls that ran, are running or were refused. The screens beside them are the
 * real ones, or the real sections a screen is made of: Apps' Requests, an app's On for everyone row,
 * UI components, AI providers' rows, Keys, Computers, Setup, Organization settings and a team's page.
 * The same data the cards draw is what those screens list, so the two can be compared side by side.
 */
setCurrentOrganization("default");

const ORGANIZATION = "/api/v2/organizations/default";
const at = "2026-12-06T09:00:00.000Z";

const person = (id: string, name: string, email: string) => ({
  id,
  name,
  email,
});
const DANA = person(
  "dana",
  "Dana Whitfield",
  "dana.whitfield@northwind.example",
);
const SAM = person("sam", "Sam Ortiz", "sam.ortiz@northwind.example");
const PRIYA = person("priya", "Priya Nair", "priya.nair@northwind.example");
const ALEX = person(
  "alex",
  "Alexandria Montgomery-Fitzwilliam",
  "alexandria.montgomery-fitzwilliam@northwind-freight.example",
);
const PEOPLE = [DANA, SAM, PRIYA, ALEX];
const ROLES: Record<string, "owner" | "admin" | "member"> = {
  dana: "owner",
  sam: "admin",
  priya: "member",
  alex: "member",
};

/** The requests the Apps screen lists: the same ones the requests card read. */
const REQUESTS = [
  appAccessRequest({
    id: "req_scout_gmail",
    appKey: "composio-gmail",
    appTitle: "Gmail",
    agentId: "scout",
    botName: "Scout",
    requesterName: SAM.name,
    requesterEmail: SAM.email,
    urgent: true,
    note: "Scout needs to read the carrier invoices that land in the billing inbox before Friday's close.",
    createdAt: at,
  }),
  appAccessRequest({
    id: "req_notion",
    kind: "enable",
    appKey: "notion",
    appTitle: "Notion",
    agentId: "research",
    botName: "Research Assistant",
    requesterName: null,
    requesterEmail: PRIYA.email,
    createdAt: at,
  }),
];

const team = (id: string, name: string, rest: Partial<Team> = {}): Team => ({
  id,
  name,
  description: null,
  parentTeamId: null,
  source: "openbot",
  memberCount: 0,
  role: null,
  canManage: true,
  canMove: true,
  canDelete: true,
  createdAt: at,
  ...rest,
});
const TEAMS = [
  team("team_sales", "Sales", { memberCount: 4 }),
  team("team_emea", "Sales EMEA", {
    parentTeamId: "team_sales",
    memberCount: 3,
  }),
];
const teamMember = (
  who: (typeof PEOPLE)[number],
  role: TeamMember["role"],
): TeamMember => ({
  id: who.id,
  email: who.email,
  name: who.name,
  image: null,
  role,
  isCaller: who === DANA,
  joinedAt: at,
});

/** The person's organizations, as the server lists them (organizations-served.ts). */
const ORGANIZATIONS = new OrganizationsServed(
  [
    {
      id: "default",
      slug: "northwind",
      name: "Northwind Freight",
      role: "owner",
      personal: false,
    },
  ],
  { canCreate: true },
);

/** What the API answers for one read, or undefined for an address these screens never ask. */
function answer(path: string): unknown {
  const listed = ORGANIZATIONS.answer(path);
  if (listed) return listed;
  if (path === DEPLOYMENT_PATH) return deploymentBody();
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "owner" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === `${ORGANIZATION}/members`)
    return {
      members: PEOPLE.map(
        (one): OrganizationMember => ({
          id: one.id,
          email: one.email,
          name: one.name,
          image: null,
          role: ROLES[one.id] ?? "member",
          joinedAt: at,
          removable: one !== DANA,
          assignableRoles: one === DANA ? [] : ["admin", "member"],
        }),
      ),
      nextCursor: null,
    };
  if (path === `${ORGANIZATION}/invitations`)
    return {
      invitations: [
        {
          id: "inv_4f2c91",
          email: "lena.koch@northwind.example",
          role: "member",
          status: "pending",
          invitedBy: { name: DANA.name, email: DANA.email },
          createdAt: at,
          expiresAt: "2099-01-01T09:00:00.000Z",
        },
      ],
      nextCursor: null,
    };
  if (path === `${ORGANIZATION}/teams`)
    return { teams: TEAMS, canCreate: true, nextCursor: null };
  if (/\/teams\/[^/]+\/models$/.test(path))
    return { models: null, updatedBy: null, updatedAt: null };
  const one = /\/teams\/([^/]+)(\/members)?$/.exec(path);
  if (one) {
    const found = TEAMS.find((candidate) => candidate.id === one[1]);
    if (!found) return undefined;
    return one[2]
      ? {
          members:
            found.id === "team_emea"
              ? [
                  teamMember(PRIYA, "maintainer"),
                  teamMember(SAM, "member"),
                  teamMember(ALEX, "member"),
                ]
              : [teamMember(DANA, "maintainer")],
          nextCursor: null,
        }
      : { team: found };
  }
  return undefined;
}

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  const approvals = approvalInboxResponse(path, {
    requests: orgWaitingRequests(),
  });
  if (approvals) return approvals;
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
  if (path === APP_ACCESS_REQUESTS_PATH)
    return Response.json({
      appAccessRequests: REQUESTS.map(appAccessRequestBody),
      nextCursor: null,
    });
  if (path === SETUP_CHECKLIST_PATH)
    return setupChecklistResponse({
      audience: "admin",
      rows: [
        {
          id: "model",
          scope: "deployment",
          title: "AI model",
          required: true,
          status: "ready",
          ready: true,
          detail: "Bots answer with OpenAI · gpt-5.5.",
          fix: null,
        },
        {
          id: "apps",
          scope: "deployment",
          title: "Apps",
          required: false,
          status: "needs_setup",
          ready: false,
          detail:
            "Bots can't use Gmail, Slack and other apps until an app key is added.",
          fix: { kind: "page", label: "Apps", path: "/admin/plugins" },
        },
        {
          id: "computer",
          scope: "deployment",
          title: "Computers for Bots",
          required: false,
          status: "not_checked",
          ready: false,
          detail: "Computers are set up, but nobody has checked them yet.",
          fix: null,
        },
      ],
    });
  const body = answer(path);
  return body === undefined
    ? Response.json({ detail: "Not found." }, { status: 404 })
    : Response.json(body);
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });

/** A read the screen makes, already answered and never asked again, as a loaded screen holds it. */
function held<T>(options: { queryKey: readonly unknown[] }, data: T) {
  queryClient.setQueryDefaults(options.queryKey, { staleTime: Infinity });
  queryClient.setQueryData(options.queryKey, data);
}

held(credentialListQueryOptions(), [
  {
    id: "cred_openai",
    provider: "openai",
    kind: "model",
    keyId: "default",
    createdAt: at,
    revokedAt: null,
  },
  {
    id: "cred_github",
    provider: "github",
    kind: "app_token",
    keyId: "deploy-bot",
    createdAt: at,
    revokedAt: at,
  },
] as never);

// The Computers screen reads its list a page at a time: one page, nothing after it.
const computersPage = {
  isolation: "per-person",
  nextCursor: null,
  computers: [
    {
      computer: "person:sam",
      kind: "person",
      personId: "sam",
      person: { name: SAM.name, email: SAM.email },
      running: true,
      startedAt: at,
      egress: null,
      updateAvailable: true,
    },
    {
      computer: "bot:scout",
      kind: "bot",
      botId: "scout",
      running: true,
      startedAt: at,
      egress: null,
    },
  ],
};
held(computerFleetPagesQueryOptions({ search: "" }), {
  pages: [computersPage],
  pageParams: [""],
});

held(
  componentListQueryOptions(),
  [
    ["custom_weather", "Weather", "chart", false, true],
    ["refund_card", "Refund card", "card", true, true],
    [
      "custom_lane_map",
      "Lane map for every carrier we ship with across Europe",
      "chart",
      true,
      false,
    ],
  ].map(([name, title, kind, published, edited]) => ({
    name,
    title,
    kind,
    draftDescription: `Show ${String(title).toLowerCase()} in a conversation.`,
    publishedDescription: null,
    published,
    publishedAt: published ? at : null,
    updatedBy: null,
    updatedAt: at,
    hasUnpublishedChanges: edited,
    withheldFrom: [],
    functions: [],
    draftSource: null,
    source: null,
  })) as never,
);

/** AI providers' rows, as the organization's three connections read. */
const CONNECTIONS = {
  signIns: [],
  connections: [
    {
      id: "conn_openai",
      provider: "openai",
      model: "gpt-5.5",
      isDefault: true,
      ready: true,
    },
    {
      id: "conn_anthropic",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      isDefault: false,
      ready: true,
    },
    {
      id: "conn_own",
      provider: "openai-compatible",
      model: "llama-3.3-70b",
      endpointHost: "models.northwind-freight.internal",
      isDefault: false,
      ready: false,
      problem: { detail: "The server didn't answer." },
    },
  ],
} as unknown as AiConnections;

/** The messages one call leaves: the person's ask, the Bot's call, and its result when it has one. */
function turn(call: OrgCall): Message[] {
  const messages: Message[] = [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: `mcp__openbot-settings__${call.tool}`,
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
  ];
  if (call.result !== undefined)
    messages.push({
      id: `${call.id}-result`,
      role: "tool",
      toolCallId: call.id,
      content: call.result,
    });
  return messages;
}

function Conversation() {
  const { scene } = useParams({ strict: false }) as { scene: string };
  const calls = ORG_CALLS.filter((call) => call.scene === scene);
  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <ChatTranscript
        busy={false}
        messages={calls.flatMap(turn)}
        restoring={false}
      />
    </div>
  );
}

function AdminTeamDetail() {
  const { teamId } = useParams({ strict: false }) as { teamId: string };
  return <TeamDetailPage key={teamId} shell="admin" teamId={teamId} />;
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "admin-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});
const admin = (path: string, page: () => ReactNode) =>
  createRoute({ getParentRoute: () => adminRoute, path, component: page });

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});
const app = (path: string, page: () => ReactNode) =>
  createRoute({ getParentRoute: () => appRoute, path, component: page });

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    adminRoute.addChildren([
      admin("/admin/plugins", () => (
        <PageShell title="Apps">
          <AccessRequestsSection />
        </PageShell>
      )),
      admin("/admin/plugins/composio-gmail", () => (
        <PageShell title="Gmail">
          <PageSection>
            <PageRows className="mt-0">
              <OrganizationAppSwitch appId="composio-gmail" title="Gmail" />
            </PageRows>
          </PageSection>
        </PageShell>
      )),
      admin(
        "/admin/components",
        ComponentsRoute.options.component as () => ReactNode,
      ),
      admin("/admin/providers", () => (
        <PageShell title="AI providers">
          <PageSection title="Connected AI">
            <AiConnectionRows
              list={CONNECTIONS}
              organizationWide={false}
              scope="organization"
            />
          </PageSection>
        </PageShell>
      )),
      admin("/admin/credentials", CredentialsPage),
      admin("/admin/computers", () => <ComputersPage />),
      admin("/admin/teams/$teamId", AdminTeamDetail),
    ]),
    appRoute.addChildren([
      app("/conversation/$scene", Conversation),
      app("/settings/organization", OrganizationSettingsPage),
      app("/settings/setup", () => (
        <PageShell title="Setup">
          <SetupChecklist openPage={() => undefined} />
        </PageShell>
      )),
    ]),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
