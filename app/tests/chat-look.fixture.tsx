import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotLookProvider } from "@/components/agents/bot-look";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AgentChannel, channelKeys } from "@/lib/channels/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ChannelRoute } from "@/routes/_authed/_app/channel/$channelId";
import { ME_PATH, meBody, PREFERENCES_PATH } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { botGrantsBody } from "./bot-grants-api";
import { answerBotsList } from "./bots-api";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";

/**
 * A conversation with a Bot as its route draws it, for chat-look.test.tsx to bundle and load in a
 * browser: the app's frame, the conversation's own route (its header, the Bot's intro, the
 * transcript and the message box). Every answer is the page's own `fetch`, and the runtime is in
 * SSE mode, so what the conversation shows is its thread's stored messages.
 *
 * `/channel/chat` is a person and a Bot, with a reply that lists in two levels. `/channel/gone` is
 * a deleted conversation: still readable, and its box can't send.
 */
setCurrentOrganization("default");

const AT = "2026-12-09T10:00:00.000Z";
const BOT = {
  id: "feedback-digest",
  name: "Feedback Digest",
  title: "Product Research",
  roleDescription: "Reads what customers say and sums it up each week.",
  description: "Reads what customers say and sums it up each week.",
  instructions: "",
  avatarSeed: "feedback-digest",
  mine: true,
  canManage: true,
  builtIn: false,
  systemOwned: false,
  hidden: false,
  pinned: false,
  visibility: "private",
  framework: "OpenBot",
  runsOnOpenBotModel: true,
  endpoint: null,
  lastConversationAt: AT,
  createdAt: AT,
  updatedAt: AT,
};

const channel = (id: string, active: boolean): AgentChannel => ({
  id,
  name: "Feedback Digest",
  agentIds: [BOT.id],
  threadId: `thread-${id}`,
  active,
  lastMessageAt: AT,
});
const CONVERSATIONS = [channel("chat", true), channel("gone", false)];
for (const one of CONVERSATIONS) {
  queryClient.setQueryDefaults(channelKeys.detail(one.id), {
    staleTime: Infinity,
  });
  queryClient.setQueryData(channelKeys.detail(one.id), one);
}

const REPLY = `Three themes came up:

1. **Onboarding**
   1. The welcome video is too long
   2. People want to skip a step
2. **Gmail**
   - Two testers couldn't find where to connect it

Want me to draft replies?`;
const THREAD = [
  {
    id: "asked",
    role: "user",
    content: "What did the beta testers say this week?",
  },
  { id: "answered", role: "assistant", content: REPLY },
];

const ORGANIZATION = "/api/v2/organizations/default";
const bodies: Record<string, unknown> = {
  [ME_PATH]: meBody({
    user: {
      id: "dana",
      name: "Dana Reyes",
      email: "dana.reyes@northwind.example",
      role: "admin",
      onboarding: null,
    } as never,
    version: "v1.2.11",
  }),
  [DEPLOYMENT_PATH]: { ...deploymentBody({}), botComputers: true },
  [PREFERENCES_PATH]: {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    dismissedNotices: [],
    noticesDue: [],
    narration: null,
    skin: "openbot",
    proactive: "on",
  },
  [CONVERSATIONS_PATH]: conversationPage(
    CONVERSATIONS.map((one) => ({
      ...one,
      summary: "Beta feedback",
      lastMessage: null,
      lastMessageAgentId: null,
      createdAt: AT,
      pinned: false,
      lastReadAt: AT,
    })),
  ),
  [`${ORGANIZATION}/tasks`]: { tasks: [], nextCursor: null },
  [`${ORGANIZATION}/bots/${BOT.id}`]: { bot: BOT },
  [`${ORGANIZATION}/bots/${BOT.id}/grants`]: botGrantsBody(),
  [`${ORGANIZATION}/bots/${BOT.id}/components`]: {
    components: [],
    nextCursor: null,
  },
  [`${ORGANIZATION}/people/me/capabilities`]: {
    capabilities: {},
    enforced: false,
  },
  "/api/copilotkit/info": {
    version: "fixture",
    agents: { [BOT.id]: { description: "Fixture", capabilities: {} } },
    mode: "sse",
    telemetryDisabled: true,
  },
};

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.href,
  );
  const path = url.pathname;
  const listed = answerBotsList(url, init, { visible: [BOT] });
  if (listed) return listed;
  if (path in bodies) return Response.json(bodies[path]);
  if (path.endsWith("/connect"))
    return new Response("", {
      headers: { "content-type": "text/event-stream" },
    });
  if (/\/threads\/[^/]+\/messages$/.test(path))
    return Response.json({ messages: THREAD });
  if (
    /\/conversations\/[^/]+\/(activity|signal-busy|read|mark-read)$/.test(path)
  )
    return new Response(null, { status: 204 });
  if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
    return Response.json({ sessions: [], nextCursor: null });
  if (/\/conversations\/[^/]+\/refused-turns$/.test(path))
    return Response.json({ refusedTurns: [], nextCursor: null });
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <ActiveBotProvider>
          <Outlet />
        </ActiveBotProvider>
      </SidebarInset>
    </SidebarShell>
  ),
});
const conversationRoute = ChannelRoute.update({
  id: "/channel/$channelId",
  path: "/channel/$channelId",
  getParentRoute: () => rootRoute,
} as never);
const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([conversationRoute as never]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      {/* As _authed.tsx sets it for OpenBot's own look: Bots drawn as orbs. */}
      <BotLookProvider value="orb">
        <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
          <TooltipProvider>
            <RouterProvider router={router as never} />
          </TooltipProvider>
        </CopilotKitProvider>
      </BotLookProvider>
    </QueryClientProvider>,
  );
