import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { BotAdminHome } from "@/components/bot-admin/home";
import { BotAdminOverview } from "@/components/bot-admin/overview";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { PageSection } from "@/components/layout/page-shell";
import { NewRoutineButton } from "@/components/routines/new-routine-button";
import { RoutinesList } from "@/components/routines/routines-list";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { modelKeys } from "@/lib/models/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";

/**
 * Bot admin's screens, as pages of their own for bot-admin-screens-layout.test.tsx to bundle and
 * load in a real browser, with the server's answers held here in the API's own shapes. `?view=`:
 *
 * - `home`: Bot admin's home in an organization of 42, as an admin: the last 30 days' figures and
 *   five Bots, one Active with five people and teams on it, one New, one Quiet, one somebody else's
 *   private Bot (listed, not openable), and one with a long name and description.
 * - `overview`: the Support desk Bot's Overview: its instructions, then Behavior, Access and More.
 * - `model`: the same, with the Model row's popover to open (the test presses it).
 * - `routines`: its Routines & triggers tab, with one routine.
 */
const view = new URLSearchParams(location.search).get("view") ?? "home";
const now = Date.now();
const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
const ORG = "/api/v2/organizations/default";
const BOT = "support";

const profile = (
  id: string,
  name: string,
  roleDescription: string,
  extra: Record<string, unknown> = {},
) => ({
  id,
  name,
  title: "",
  roleDescription,
  avatarSeed: id,
  visibility: "public",
  endpoint: null,
  builtIn: false,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: false,
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  owner: { id: "u-sam", name: "Sam Ortiz" },
  ...extra,
});

const BOTS = [
  profile(
    BOT,
    "Support desk",
    "Answers customers' questions from the help centre and opens tickets.",
    {
      instructions:
        "Answer from the help centre first. When a customer is upset or asks for a refund, open a ticket in Zendesk and tell them a person will reply within a day. Never promise a date for a fix.",
      defaultModel: {
        model: "claude-sonnet-5-5",
        source: "provider",
        effort: null,
      },
    },
  ),
  profile("sales-notes", "Sales notes", "Writes up every sales call.", {
    owner: { id: "u-dana", name: "Dana Reyes" },
    mine: true,
  }),
  profile("onboarding", "Onboarding buddy", "Helps new starters find things."),
  profile("payroll", "Payroll", "", {
    visibility: "private",
    canManage: false,
    withheld: true,
  }),
  profile(
    "research",
    "Market research and competitive intelligence for the enterprise team",
    "Reads analysts' reports, competitors' pricing pages and release notes every week, and writes a two-page brief on what changed and why it matters for our deals.",
  ),
];

const person = (id: string, name: string, role = "user") => ({
  type: "user",
  id,
  name,
  image: null,
  role,
});

const SUMMARY = {
  from: ago(30),
  to: ago(0),
  days: 30,
  totals: {
    bots: 5,
    activeBots: 2,
    conversations: 1284,
    previousConversations: 1032,
    people: 31,
    members: 42,
  },
  bots: [
    {
      botId: BOT,
      conversations: 912,
      previousConversations: 700,
      people: 24,
      status: "active",
      participants: [
        person("u-sam", "Sam Ortiz", "owner"),
        {
          type: "team",
          id: "t-support",
          name: "Support",
          members: 12,
          role: "user",
        },
        person("u-ana", "Ana Lima", "bot_admin"),
        person("u-kai", "Kai Brown"),
        person("u-lee", "Lee Park"),
        person("u-mo", "Mo Rahman"),
        person("u-noa", "Noa Levi"),
      ],
    },
    {
      botId: "sales-notes",
      conversations: 0,
      previousConversations: 0,
      people: 0,
      status: "new",
      participants: [person("u-dana", "Dana Reyes", "owner")],
    },
    {
      botId: "onboarding",
      conversations: 3,
      previousConversations: 40,
      people: 2,
      status: "quiet",
      participants: [
        person("u-sam", "Sam Ortiz", "owner"),
        {
          type: "organization",
          id: "default",
          name: "Everyone at CopilotKit",
          members: 42,
          role: "user",
        },
      ],
    },
    {
      botId: "payroll",
      conversations: 12,
      previousConversations: 11,
      people: 1,
      status: "active",
      participants: [person("u-jo", "Jo Chen", "owner")],
    },
    {
      botId: "research",
      conversations: 357,
      previousConversations: 281,
      people: 9,
      status: "active",
      participants: [
        person("u-ana", "Ana Lima", "owner"),
        {
          type: "team",
          id: "t-sales",
          name: "Enterprise sales and partnerships",
          members: 18,
          role: "user",
        },
      ],
    },
  ],
};

const MODELS = {
  provider: "anthropic",
  source: "provider",
  exposure: "allowed",
  default: "claude-sonnet-5-5",
  models: [
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      vendor: "anthropic",
      efforts: ["low", "medium", "high"],
      defaultEffort: "high",
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      vendor: "anthropic",
      efforts: ["low", "medium", "high"],
      defaultEffort: "medium",
    },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", vendor: "anthropic" },
  ],
  choosable: true,
  listed: true,
  imageModels: [],
  imageModel: null,
};

const answers: Record<string, unknown> = {
  [`${ORG}/bot-admin/summary`]: SUMMARY,
  [`${ORG}/bots/${BOT}`]: { bot: BOTS[0] },
  [`${ORG}/bots`]: { bots: BOTS, nextCursor: null },
  [`${ORG}/bots/read`]: { bots: BOTS },
  [`${ORG}/bots/${BOT}/delegation`]: {
    botId: BOT,
    mode: "self",
    model: null,
    effort: null,
    instructions: "",
    agents: [],
    canManage: true,
  },
  [`${ORG}/model-catalogue`]: MODELS,
  [`${ORG}/routines`]: {
    routines: [
      {
        id: "r1",
        botId: BOT,
        schedule: "Every Monday at 9:00",
        cron: "0 9 * * 1",
        timezone: "UTC",
        instruction: "Sum up last week's tickets by theme.",
        title: "Weekly ticket digest",
        conversation: {
          id: "c-support",
          name: "Support desk",
          title: "Weekly ticket digest",
          gone: false,
        },
        enabled: true,
        nextRunAt: new Date(now + 3 * 86_400_000).toISOString(),
        lastRun: { status: "succeeded", at: ago(4) },
        goalId: null,
        createdAt: ago(60),
      },
    ],
    nextCursor: null,
  },
  [`${ORG}/goals`]: { goals: [], nextCursor: null },
  [`${ORG}/check-ins`]: { checkIns: [], allowed: true, nextCursor: null },
  [`${ORG}/check-in-items`]: { checkInItems: [], nextCursor: null },
  [`${ORG}/people/me/preferences`]: { proactive: "on", skin: "openbot" },
};

/** Every address the page asked for and this fixture doesn't answer, for the test to print. */
const unanswered = new Set<string>();
(window as unknown as { unanswered: Set<string> }).unanswered = unanswered;

window.fetch = (async (input: RequestInfo | URL) => {
  const path = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  ).pathname;
  const body = answers[path];
  if (body === undefined) {
    unanswered.add(path);
    return Response.json(
      { title: "Not Found", status: 404, detail: "Not here." },
      { status: 404, headers: { "content-type": "application/problem+json" } },
    );
  }
  return Response.json(body);
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });
// The organization the signed-in gate would have read before the page drew.
setCurrentOrganization("default");
queryClient.setQueryData(deploymentKeys.capabilities(), {
  dataChanged: [],
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
});
queryClient.setQueryData(deploymentKeys.botAdmin("default"), true);
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u-dana",
  name: "Dana Reyes",
  email: "dana@example.com",
  role: "admin",
});
queryClient.setQueryData(organizationKeys.mine(), {
  organizations: [
    { id: "default", name: "CopilotKit", active: true, role: "admin" },
  ],
  canCreate: false,
  currentId: "default",
});
queryClient.setQueryDefaults(["models"], { staleTime: Infinity });
queryClient.setQueryData(modelKeys.catalogue, MODELS);

/** As the Bot admin layout draws a page: beside the sidebar, in a column of its own. */
function Page({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-svh min-w-0 flex-1 bg-background">
      <div className="flex min-w-0 flex-1 flex-col" data-page="ready">
        {children}
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const page = (path: string, component: () => ReactNode) =>
  createRoute({ getParentRoute: () => rootRoute, path, component });
const routes = [
  page("/bot-admin", () => (
    <Page>
      <BotAdminHome />
    </Page>
  )),
  page("/bot-admin/$botId", () => (
    <Page>
      <BotAdminBotPage botId={BOT} tab="overview">
        {(agent) => <BotAdminOverview agent={agent} />}
      </BotAdminBotPage>
    </Page>
  )),
  page("/bot-admin/$botId/routines", () => (
    <Page>
      <BotAdminBotPage botId={BOT} tab="routines">
        {(agent) => (
          <>
            <PageSection
              action={<NewRoutineButton agentId={agent.id} />}
              description="Work this Bot does on its own, on a schedule or toward a goal."
              title="Routines"
            >
              <RoutinesList agentId={agent.id} />
            </PageSection>
            <PageSection
              description="It watches the apps you connected and tells you when something needs you."
              title="Proactivity"
            >
              <ProactivityTab agent={agent} />
            </PageSection>
          </>
        )}
      </BotAdminBotPage>
    </Page>
  )),
];
const start =
  view === "home"
    ? "/bot-admin"
    : view === "routines"
      ? `/bot-admin/${BOT}/routines`
      : `/bot-admin/${BOT}`;
const router = createRouter({
  routeTree: rootRoute.addChildren(routes),
  history: createMemoryHistory({ initialEntries: [start] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
