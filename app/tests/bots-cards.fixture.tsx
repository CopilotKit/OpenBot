import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotLookProvider } from "@/components/agents/bot-look";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentProfile } from "@/lib/agents/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { Route as BotRoute } from "@/routes/_authed/_app/bots.$agentId.index";
import { Route as BotsRoute } from "@/routes/_authed/_app/bots.index";
import { ME_PATH, meBody, PREFERENCES_PATH } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import {
  activityResponse,
  answerBotAttention,
  answerBotsList,
  attentionOf,
  botOperationPath,
  botPath,
  botResponse,
  handoffResponse,
  lifecycleOf,
  lifecycleResponse,
} from "./bots-api";
import { answerScheduleLists } from "./schedules-api";

/**
 * Bots (`/bots`) and a Bot's page (`/bots/$agentId`), the real routes, as a page of their own for
 * bots-cards.test.tsx to bundle and load in a browser. The team edition with the Bots the design's
 * Bots frame lists: two of the person's own, four shared with them, the Personal Assistant included
 * with OpenBot. Feedback Digest has two questions waiting. `?at=` is the address to open.
 */

function bot(
  id: string,
  name: string,
  title: string,
  extra: Partial<AgentProfile> = {},
): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: name,
    builtIn: false,
    canManage: false,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    mine: false,
    name,
    roleDescription: `${name}.`,
    systemOwned: false,
    title,
    visibility: "private",
    id,
    ...extra,
  };
}

const MINE = { mine: true, canManage: true } as const;
const SHARED = { visibility: "public" } as const;
const BOTS = [
  bot(
    "finance",
    "Finance Operations",
    "Check one expense claim at a time",
    MINE,
  ),
  bot("meeting", "Meeting", "Group what customers said into themes", MINE),
  bot("expense", "Expense Review", "Check one expense claim", SHARED),
  bot("feedback", "Feedback Digest", "Group feedback into themes", SHARED),
  bot("interview", "Interview Notes", "Write up one interview", SHARED),
  bot("follow-ups", "Meeting Follow-ups", "Turn notes into follow-ups", SHARED),
  bot(
    "pa",
    "Personal Assistant",
    "Everyday life agent (powered by a LangChain agent; you can bring your own agent from any stack).",
    {
      systemOwned: true,
      canManage: true,
      roleDescription:
        "Help with email, your calendar, research, planning and everyday errands.",
    },
  ),
];

const ORGANIZATION = "/api/v2/organizations/default";
const bodies: Record<string, unknown> = {
  [ME_PATH]: meBody({
    user: {
      id: "u-1",
      name: "Jordan Lee",
      email: "jordan@example.com",
      role: "admin",
      onboarding: null,
    } as never,
  }),
  [DEPLOYMENT_PATH]: deploymentBody({ edition: "team" }),
  [PREFERENCES_PATH]: {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    dismissedNotices: [],
    noticesDue: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  },
  [`${ORGANIZATION}/tasks`]: { tasks: [], nextCursor: null },
  [`${ORGANIZATION}/people/me/memory-sources`]: {
    sources: [],
    nextCursor: null,
  },
  [`${ORGANIZATION}/people/me/destinations`]: { destinations: [] },
  [`${ORGANIZATION}/team-bots`]: { teamBots: [], nextCursor: null },
  [`${ORGANIZATION}/members`]: { members: [], nextCursor: null },
  "/api/v2/people/me/invitations": { invitations: [], nextCursor: null },
};

setCurrentOrganization("default");
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.href);
  const answer =
    answerBotsList(url, init, { visible: BOTS }) ??
    answerBotAttention(url, init, {
      bots: [attentionOf("feedback", "Feedback Digest", { questions: 2 })],
    }) ??
    approvalInboxResponse(url.toString(), {}) ??
    answerScheduleLists(url.toString(), init);
  if (answer) return answer;
  if (url.pathname in bodies) return Response.json(bodies[url.pathname]);
  for (const one of BOTS) {
    if (url.pathname === botPath(one.id)) return botResponse(one);
    if (url.pathname === botOperationPath(one.id, "lifecycle"))
      return lifecycleResponse(lifecycleOf(one.id));
    if (url.pathname === botOperationPath(one.id, "activity"))
      return activityResponse();
    if (url.pathname === botOperationPath(one.id, "handoff"))
      return handoffResponse();
    if (url.pathname === `${botPath(one.id)}/grants`)
      return Response.json({ grants: [], nextCursor: null });
  }
  return Response.json({ error: "not served" }, { status: 404 });
}) as typeof fetch;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
  },
});

const rootRoute = createRootRoute({ component: Outlet });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
type Wiring<T extends { update: (options: never) => unknown }> = Parameters<
  T["update"]
>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};
const bots = BotsRoute.update({
  id: "/bots/",
  path: "/bots/",
  getParentRoute: () => appRoute,
} as Wiring<typeof BotsRoute>);
const botPage = BotRoute.update({
  id: "/bots/$agentId/",
  path: "/bots/$agentId/",
  getParentRoute: () => appRoute,
} as Wiring<typeof BotRoute>);

const router = createRouter({
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([appRoute.addChildren([bots, botPage])]),
  ]),
  history: createMemoryHistory({
    initialEntries: [new URLSearchParams(location.search).get("at") ?? "/bots"],
  }),
  context: { queryClient },
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <BotLookProvider value="orb">
        <TooltipProvider>
          <div className="flex h-svh flex-col bg-background text-foreground">
            <RouterProvider router={router} />
          </div>
        </TooltipProvider>
      </BotLookProvider>
    </QueryClientProvider>,
  );
