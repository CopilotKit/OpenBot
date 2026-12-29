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
import { AgentProfile } from "@/components/agents/agent-profile";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import { GetMyBotsCard } from "@/components/settings-tools/get-my-bots-card";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentProfile as Profile } from "@/lib/agents/queries";
import type { TeamBot } from "@/lib/api/generated/model";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { answerTeamBots, botPath, botResponse, teamBotOf } from "./bots-api";

/**
 * A colleague's view of a team OpenBot's Finance Bot, private, and published as `?audience=` says:
 * `team` to everyone in the organization, `people` to named people and teams, `none` not at all.
 * For bot-sharing-tag-layout.test.tsx to bundle and load in a browser. This page plays the server.
 *
 * - `/header`: the top of a conversation with it.
 * - `/panel`: its panel beside a conversation.
 * - `/card`: the Bots card a Bot draws in chat (`get_my_bots`).
 *
 * `?theme=dark` draws it dark.
 */
setCurrentOrganization("default");

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const audience = params.get("audience") ?? "team";

const BOT = "finance";

const AGENT: Profile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: BOT,
  name: "Finance",
  title: "Finance Operations",
  roleDescription: "Reads every expense claim against the travel policy.",
  avatarSeed: "f",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: false,
  mine: false,
};

const TEAM_BOTS: TeamBot[] =
  audience === "none"
    ? []
    : [
        teamBotOf(BOT, AGENT.name, {
          mine: false,
          audience: audience === "people" ? "people" : "team",
          // Who it reaches is in its owner's and admins' answer only, as the server sends it.
          people: undefined,
          groups: undefined,
          assignedGroups: undefined,
        }),
      ];

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  if (path === DEPLOYMENT_PATH)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
    });
  if (path === ME_PATH)
    return meResponse({ user: { id: "usr_me", role: "member", name: "Me" } });
  if (path === botPath(BOT)) return botResponse(AGENT);
  const teamBots = answerTeamBots(input, init, TEAM_BOTS);
  if (teamBots) return teamBots;
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });

const root = createRootRoute({
  component: () => (
    <div className="min-h-svh bg-background text-foreground">
      <Outlet />
    </div>
  ),
});
const router = createRouter({
  routeTree: root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/header",
      // The transcript's column, with its gutter.
      component: () => (
        <div className="@container mx-auto w-full max-w-3xl px-4">
          <ConversationIntro agent={AGENT} />
        </div>
      ),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/panel",
      // The detail pane's width beside a conversation, or the whole phone.
      component: () => (
        <aside className="w-full max-w-sm border-border border-r">
          <AgentProfile agentId={BOT} />
        </aside>
      ),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/card",
      // The chat column a card is drawn in.
      component: () => (
        <div className="mx-auto w-full max-w-3xl px-4 py-6">
          <GetMyBotsCard
            args={{}}
            output={{
              bots: [
                {
                  id: BOT,
                  name: AGENT.name,
                  title: AGENT.title,
                  avatarSeed: AGENT.avatarSeed,
                  visibility: "private",
                  mine: false,
                  canChange: false,
                },
              ],
              total: 1,
            }}
            state="done"
            tool="get_my_bots"
          />
        </div>
      ),
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/bots/$agentId",
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/bots/$agentId/setup",
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/bots",
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/channel/new",
      component: () => null,
    }),
  ]),
  history: createBrowserHistory(),
});

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
