import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  CommandMenu,
  openCommandMenu,
} from "@/components/navigation/command-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { answerBotsList } from "./bots-api";
import { conversationPage } from "./conversations-api";

/**
 * The new design's search menu, for search-menu-layout.test.tsx to load in a browser: opened over an
 * empty page, with the design's own recent conversations (scene `search`); the test opens its filters
 * for scene `filterSearch`.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.personalOrder("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  listFilters: true,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u1",
  name: "Avery Chen",
  email: "avery@northstar.example",
  role: "user",
});

const BOTS = [
  { id: "growth", name: "Growth Analyst", avatarSeed: "growth", pinned: true },
  { id: "engineering", name: "Engineering", avatarSeed: "engineering" },
  { id: "sales", name: "Sales", avatarSeed: "sales" },
  { id: "success", name: "Customer Success", avatarSeed: "success" },
];

const now = new Date().toISOString();
const conversation = (id: string, summary: string, botId: string) => ({
  id,
  name: BOTS.find((bot) => bot.id === botId)?.name ?? "",
  agentIds: [botId],
  threadId: `t-${id}`,
  active: true,
  lastMessageAt: now,
  summary,
  lastMessage: null,
  lastMessageAgentId: null,
  createdAt: now,
  pinned: false,
  lastReadAt: now,
});

const CONVERSATIONS = [
  conversation("c1", "Integration test results", "engineering"),
  conversation("c2", "Signups after the pricing launch", "growth"),
  conversation("c3", "Quarterly pipeline review", "sales"),
  conversation("c4", "At-risk accounts", "success"),
  conversation("c5", "West Coast accounts", "sales"),
];

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  if (url.pathname.endsWith("/conversations"))
    return Response.json(conversationPage(CONVERSATIONS));
  const bots = answerBotsList(url, init, { visible: BOTS, pageSize: 50 });
  if (bots) return bots;
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

function Page() {
  useEffect(() => openCommandMenu(), []);
  return (
    <div className="min-h-svh bg-background text-foreground">
      <CommandMenu />
    </div>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: Page,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
