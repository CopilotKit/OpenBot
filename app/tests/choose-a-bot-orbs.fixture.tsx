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
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";

/**
 * Choose a Bot (`/channel/new`), the real route, as a page of its own for choose-a-bot-orbs.test.tsx
 * to bundle and load in a browser. Three Bots in the roster, OpenBot's own look, where Bots are orbs.
 * `?agent=<id>` puts that Bot in To:, as a link from a Bot's page does.
 */

function bot(id: string, name: string, title: string): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: name,
    builtIn: false,
    canManage: true,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    mine: true,
    name,
    roleDescription: `${name}.`,
    systemOwned: false,
    title,
    visibility: "private",
    id,
  };
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
  },
});
queryClient.setQueryData(agentKeys.list(false), [
  bot("expense-review", "Expense Review", "Finance Operations"),
  bot("feedback-digest", "Feedback Digest", "Product Research"),
  bot("interview-notes", "Interview Notes", "Recruiting"),
]);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
} satisfies DeploymentCapabilities);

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
type TestFileRouteWiring = Parameters<typeof ChannelNewRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};
const chooser = ChannelNewRoute.update({
  id: "/channel/new",
  path: "/channel/new",
  getParentRoute: () => appRoute,
} as TestFileRouteWiring);

const agent = new URLSearchParams(location.search).get("agent");
const router = createRouter({
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([appRoute.addChildren([chooser])]),
  ]),
  history: createMemoryHistory({
    initialEntries: [agent ? `/channel/new?agent=${agent}` : "/channel/new"],
  }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <BotLookProvider value="orb">
        <TooltipProvider>
          <div className="h-svh bg-background text-foreground">
            <RouterProvider router={router} />
          </div>
        </TooltipProvider>
      </BotLookProvider>
    </QueryClientProvider>,
  );
