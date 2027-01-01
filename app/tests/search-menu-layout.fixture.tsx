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
import { CommandMenu } from "@/components/navigation/command-menu";
import { HeadSearchButton } from "@/components/navigation/head-search-button";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ConversationMatchedMessage } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { answerBotsList } from "./bots-api";
import { conversationOf, conversationPage } from "./conversations-api";

/**
 * The new design's search menu, for search-menu-layout.test.tsx to load in a browser: mounted as the
 * app mounts it, beside the page rather than in it, over a page whose head ends with Search (the
 * design's `#homeSearch`). The test opens it with ⌘K or Ctrl+K and with that button, as a person
 * does, over the design's own recent conversations (scene `search`), and opens its filters for scene
 * `filterSearch`.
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
  conversationActivityMessageId: true,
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

/** A conversation as the fixture answers it: one a search found may say what it found. */
type ConversationFixture = Omit<
  ReturnType<typeof conversation>,
  "lastMessage" | "lastMessageAgentId"
> & {
  lastMessage: string | null;
  lastMessageAgentId: string | null;
  matchedMessage?: ConversationMatchedMessage;
};

const CONVERSATIONS: ConversationFixture[] = [
  conversation("c1", "Integration test results", "engineering"),
  conversation("c2", "Signups after the pricing launch", "growth"),
  conversation("c3", "Quarterly pipeline review", "sales"),
  conversation("c4", "At-risk accounts", "success"),
  conversation("c5", "West Coast accounts", "sales"),
];

/** The Growth Analyst's last message, where the words "cohort numbers" are and the title is not. */
const COHORT = "The cohort numbers are in: signups rose 18% the week after.";

/**
 * What the server answers a search with, as it answers it: "cohort" is in the last message of c2
 * alone, so the server names that message (`matchedMessage`); "pipeline" is in what c3 is called,
 * so it names none.
 */
function found(words: string): ConversationFixture[] {
  if (words === "cohort")
    return [
      {
        ...conversation("c2", "Signups after the pricing launch", "growth"),
        lastMessage: COHORT,
        lastMessageAgentId: "growth",
        matchedMessage: { id: "m-cohort", text: COHORT, part: "last" },
      },
    ];
  return CONVERSATIONS.filter((one) =>
    one.summary.toLocaleLowerCase().includes(words.toLocaleLowerCase()),
  );
}

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  // One conversation, for the page a conversation's address opens (its Bot scopes the search).
  const one = /\/conversations\/([^/]+)$/.exec(url.pathname)?.[1];
  if (one) {
    const opened = CONVERSATIONS.find((channel) => channel.id === one);
    return opened
      ? Response.json({ conversation: conversationOf(opened) })
      : Response.json({ detail: "Not found." }, { status: 404 });
  }
  // The list, or a search of it, narrowed to one Bot as the server narrows it (`botId`).
  if (url.pathname.endsWith("/conversations")) {
    const botId = url.searchParams.get("botId");
    const words = url.searchParams.get("q");
    const listed = words ? found(words) : CONVERSATIONS;
    return Response.json(
      conversationPage(
        botId
          ? listed.filter((channel) => channel.agentIds.includes(botId))
          : listed,
      ),
    );
  }
  const bots = answerBotsList(url, init, { visible: BOTS, pageSize: 50 });
  if (bots) return bots;
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

/** A page whose head ends with Search, as Home's and a conversation's do. */
function Page() {
  return (
    <div className="min-h-svh bg-background text-foreground">
      <div className="flex h-12 shrink-0 items-center px-3">
        <div className="ml-auto">
          <HeadSearchButton />
        </div>
      </div>
    </div>
  );
}

// As routes/_authed.tsx mounts it: beside the page, never inside it.
const rootRoute = createRootRoute({
  component: () => (
    <>
      <Outlet />
      <CommandMenu />
    </>
  ),
});
const router = createRouter({
  history: createBrowserHistory(),
  // Home, and a conversation's page, which a result opens and where the search is a Bot's.
  routeTree: rootRoute.addChildren(
    ["/", "/channel/$channelId", "/group/$channelId"].map((path) =>
      createRoute({ getParentRoute: () => rootRoute, path, component: Page }),
    ),
  ),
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
