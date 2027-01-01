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
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { personBody } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import { OrganizationsServed } from "./organizations-served";
import {
  BOTS,
  CONVERSATION_CALLS,
  type ConversationCall,
  conversationWaitingRequests,
  DANA,
  LISTED,
} from "./settings-tool-cards-conversations.calls";

/**
 * `manage_conversation`'s card in a real conversation, beside the conversation list it changes (the
 * app's own sidebar), for settings-tool-cards-conversations-layout.test.tsx to load in a browser.
 * This page plays the server.
 *
 * Each conversation is the app's own transcript (`ChatTranscript`) given the messages a turn leaves:
 * calls waiting on the person, which the transcript draws as approval cards from the approvals this
 * page serves, and calls that ran or were refused. The sidebar lists the person's conversations as
 * they stand after the scene's changes, so a card and the row it changed can be compared side by
 * side.
 */
setCurrentOrganization("default");

const ORGANIZATION = "/api/v2/organizations/default";
const at = "2026-12-11T09:00:00.000Z";

/** The person's conversations once a scene's changes are made, as the list answers them. */
function rosterFor(scene: string) {
  return LISTED.flatMap((one) => {
    if (scene === "conversations-delete" && one.id === "conv-launch") return [];
    const pinned =
      one.pinned ||
      (scene === "conversations-list" && one.id === "conv-invoices");
    const title =
      scene === "conversations-rename" && one.id === "conv-budget"
        ? "Q3 budget, final numbers"
        : one.title;
    return [
      {
        id: one.id,
        name: title,
        botIds: one.botIds,
        threadId: `thread-${one.id}`,
        active: true,
        lastMessageAt: one.lastMessageAt,
        summary: title,
        opening: null,
        lastMessage: null,
        lastMessageBotId: one.botIds[0] ?? null,
        createdAt: one.lastMessageAt ?? at,
        pinned,
        lastReadAt: one.lastMessageAt,
        canRename: true,
        task: false,
        work: [],
      },
    ];
  });
}

/** The person's organizations, as the server lists them (organizations-served.ts). */
const ORGANIZATIONS = new OrganizationsServed(
  [
    {
      id: "default",
      slug: "northwind",
      name: "Northwind Freight",
      role: "member",
      personal: false,
    },
  ],
  { canCreate: true },
);

function answer(path: string): unknown {
  const listed = ORGANIZATIONS.answer(path);
  if (listed) return listed;
  if (path === DEPLOYMENT_PATH) return deploymentBody();
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "member" as never }),
      openbotVersion: "v1.4.0",
    };
  if (path === `${ORGANIZATION}/conversations`)
    return {
      conversations: rosterFor(location.pathname.split("/").pop() ?? ""),
      nextCursor: null,
    };
  return undefined;
}

const SIDEBAR_BOTS = BOTS.map((bot) => ({
  ...bot,
  title: "",
  roleDescription: "",
  avatarSeed: bot.id,
  visibility: "private" as const,
  mine: true,
}));

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  const approvals = approvalInboxResponse(path, {
    requests: conversationWaitingRequests(),
  });
  if (approvals) return approvals;
  const bots = answerBotsList(url.href, init, { visible: SIDEBAR_BOTS });
  if (bots) return bots;
  const body = answer(path);
  return body === undefined
    ? Response.json({ detail: "Not found." }, { status: 404 })
    : Response.json(body);
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });

/** No socket: nothing here answers one. */
class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 3;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}
globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;

/** The messages one call leaves: the person's ask, the Bot's call, and its result when it has one. */
function turn(call: ConversationCall): Message[] {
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
  const calls = CONVERSATION_CALLS.filter((call) => call.scene === scene);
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

const rootRoute = createRootRoute({ component: () => <Outlet /> });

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

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([
      createRoute({
        getParentRoute: () => appRoute,
        path: "/conversation/$scene",
        component: Conversation,
      }),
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
