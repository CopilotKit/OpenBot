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
import {
  CONVERSATIONS_PATH,
  conversationOf,
  conversationPage,
  problem,
} from "./conversations-api";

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
  // The new design's server: its list of subthreads, and a search of it (listConversations).
  subthreadList: true,
  subthreadSearch: true,
  // It names the message a search found (`matchedMessage`).
  conversationActivityMessageId: true,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u1",
  name: "Avery Chen",
  email: "avery@northstar.example",
  role: "user",
});

// The long list is still served in API pages. The same words find both Bots and conversations.
const query = new URLSearchParams(location.search);
const large = query.has("large");
const reads: string[] = [];
Object.assign(window, { searchReads: reads });
const number = (index: number) => String(index + 1).padStart(3, "0");
const BOTS = [
  { id: "growth", name: "Growth Analyst", avatarSeed: "growth", pinned: true },
  { id: "engineering", name: "Engineering", avatarSeed: "engineering" },
  { id: "sales", name: "Sales", avatarSeed: "sales" },
  { id: "success", name: "Customer Success", avatarSeed: "success" },
  ...Array.from({ length: large ? 256 : 0 }, (_, i) => ({
    id: `desk-${number(i)}`,
    name: `Forecast desk ${number(i)}${i === 254 ? " for customers and regional partners in Europe" : ""}`,
    avatarSeed: `desk-${number(i)}`,
  })),
];

const now = new Date().toISOString();
const botNameOf = (botId: string) =>
  BOTS.find((bot) => bot.id === botId)?.name ?? "";
const conversation = (
  id: string,
  summary: string | null,
  botId: string,
  more: {
    main?: boolean;
    driver?: "person" | "bot";
    lastMessage?: string;
  } = {},
) => ({
  id,
  name: botNameOf(botId),
  agentIds: [botId],
  threadId: `t-${id}`,
  active: true,
  lastMessageAt: now,
  summary,
  opening: null,
  lastMessage: more.lastMessage ?? null,
  lastMessageAgentId: null,
  createdAt: now,
  pinned: false,
  lastReadAt: now,
  driver: more.driver ?? "person",
  ...(more.main ? { main: true } : {}),
});
type Row = ReturnType<typeof conversation>;

/** The Growth Analyst's last message, where the words "cohort numbers" are and the title is not. */
const COHORT = "The cohort numbers are in: signups rose 18% the week after.";

const CONVERSATIONS = [
  conversation("c1", "Integration test results", "engineering"),
  conversation("c2", "Signups after the pricing launch", "growth", {
    lastMessage: COHORT,
  }),
  conversation("c3", "Quarterly pipeline review", "sales"),
  conversation("c4", "At-risk accounts", "success"),
  conversation("c5", "West Coast accounts", "sales"),
];

/**
 * What only the new design's list of subthreads holds (`subthreads`), the list its sidebar reads:
 * a subthread the person named, work a Bot handed out that the person took over, one nobody has
 * named or used yet (the sidebar's "New subthread"), and work its Bot still drives.
 */
const SUBTHREADS = [
  ...Array.from({ length: large ? 450 : 0 }, (_, i) =>
    conversation(
      `review-${number(i)}`,
      `Forecast review ${number(i)}`,
      `desk-${number(i % 256)}`,
    ),
  ),
  conversation("s-canvas", "e2e canvas s9r8b", "engineering"),
  conversation("s-launch", "Write the launch note", "sales"),
  // Nobody named it; its Bot's question is its last message, which is never its title.
  conversation("s-blank", null, "sales", {
    lastMessage: "Which day should I check the venues?",
  }),
  conversation("s-venues", "Compare the venues", "sales", { driver: "bot" }),
  // Work the Growth Analyst handed out, and a thread its routine began: both its to drive.
  conversation("s-rename", "Rename the launch planning channel", "growth", {
    driver: "bot",
  }),
  conversation(
    "s-routine",
    "E2E routine psct9: summarise yesterday's leads",
    "growth",
    { driver: "bot" },
  ),
];

/**
 * The person's chat with Sales. The old roster lists it under a summary it once had; the sidebar
 * lists it above Sales's subthreads as "Chat with Sales", and a search of the sidebar finds it so.
 */
const MAIN_CHATS = [
  conversation("m-sales", "Pipeline notes from March", "sales", {
    main: true,
  }),
];

/**
 * What the sidebar calls a row, which the server's search of it matches by: a main chat by its Bot,
 * any other by its name, else the person's first words, else "New subthread"; never a message.
 */
const sidebarTitle = (row: Row) =>
  row.main
    ? `Chat with ${row.name}`
    : row.summary || row.opening || "New subthread";

/**
 * The list as the server answers it: without `subthreads` the old roster, main chats under their
 * summaries and no subthread; with it the sidebar's list, less the main chats, and with q the main
 * chats too. Words match every word, in the title (the sidebar's, with `subthreads`) or a message.
 */
function listed(
  params: URLSearchParams,
): (Row & { matchedMessage?: ConversationMatchedMessage })[] {
  const sidebar = params.get("subthreads") === "true";
  const q = params.get("q")?.toLowerCase();
  const botId = params.get("botId");
  const driver = params.get("driver");
  const rows = sidebar
    ? [...CONVERSATIONS, ...SUBTHREADS, ...(q ? MAIN_CHATS : [])]
    : [...CONVERSATIONS, ...MAIN_CHATS];
  const holds = (text: string | null) =>
    q
      ?.split(/\s+/)
      .every((word) => (text ?? "").toLowerCase().includes(word)) === true;
  return rows
    .filter((row) => {
      if (botId && !row.agentIds.includes(botId)) return false;
      if (driver && !row.main && row.driver !== driver) return false;
      if (!q) return true;
      const title = sidebar ? sidebarTitle(row) : (row.summary ?? "");
      return holds([title, row.opening, row.lastMessage].join(" "));
    })
    .map((row) => {
      // Found in its last message and not in what it is called: the server names that message.
      const title = sidebar ? sidebarTitle(row) : (row.summary ?? "");
      return q && !holds(title) && holds(row.lastMessage) && row.lastMessage
        ? {
            ...row,
            matchedMessage: {
              id: `m-${row.id}`,
              text: row.lastMessage,
              part: "last",
            },
          }
        : row;
    });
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
    const found = [...CONVERSATIONS, ...SUBTHREADS, ...MAIN_CHATS].find(
      (channel) => channel.id === one,
    );
    return found
      ? Response.json({ conversation: conversationOf(found) })
      : Response.json({ detail: "Not found." }, { status: 404 });
  }
  if (url.pathname === CONVERSATIONS_PATH) {
    const rows = listed(url.searchParams);
    const start = Number(url.searchParams.get("cursor") ?? 0);
    const end = start + Number(url.searchParams.get("limit") ?? 50);
    reads.push(`${url.searchParams.get("q") ?? ""}:${start}`);
    if (
      query.has("fault") &&
      start === 25 &&
      url.searchParams.get("q") === "forecast review"
    ) {
      // The first continuation fails. Its retry succeeds but repeats a cursor already followed.
      if (reads.filter((read) => read === "forecast review:25").length === 1)
        return problem(500, "Failed page.");
      return Response.json(
        conversationPage(rows.slice(start, end), String(start)),
      );
    }
    return Response.json(
      conversationPage(
        rows.slice(start, end),
        end < rows.length ? String(end) : null,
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
