import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChannelChat } from "@/components/channels/channel-chat";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { EscalationTool } from "@/lib/copilot/escalation-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  TranscriptScrollerReport,
  useConversationReading,
} from "@/lib/phone/conversation-reading";
import { queryClient } from "@/query-client";

/**
 * A Bot's main chat, in the app's frame, for main-chat-dock-browser.test.tsx to bundle and load in a
 * browser: the real conversation (`ChannelChat`), its decision dock and its message box. What the
 * server answers, the redesign and main chats included, comes from the test.
 */
setCurrentOrganization("default");
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

const MAIN_CHAT: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T18:00:00.000Z",
  main: true,
  originConversationId: null,
};

/** `?place=taken`: a subthread the person took over, whose + has Hand back. */
const TAKEN_OVER: AgentChannel = {
  ...MAIN_CHAT,
  name: "Pricing page draft",
  main: false,
  originConversationId: "main-general",
  driver: "person",
  tookOver: true,
  run: 4,
};

/** `?place=driven`: a subthread its Bot drives, with the bar in place of the box. */
const DRIVEN: AgentChannel = {
  ...TAKEN_OVER,
  driver: "bot",
  tookOver: false,
};

/** `?place=older`: a conversation from before main chats, with its one Bot: neither a main chat nor a subthread. */
const OLDER: AgentChannel = {
  ...MAIN_CHAT,
  name: "Quarterly numbers",
  main: false,
  originConversationId: null,
};

const PLACE = new URLSearchParams(window.location.search).get("place");
const SHOWN =
  PLACE === "taken"
    ? TAKEN_OVER
    : PLACE === "driven"
      ? DRIVEN
      : PLACE === "older"
        ? OLDER
        : MAIN_CHAT;

/**
 * `?live=1`: the page's live socket, as the app runs it (`LiveUpdates`), so a case can say what the
 * server says on it (a `dataChanged` word). Off by default: a case that says nothing needs no socket.
 */
const LIVE = new URLSearchParams(window.location.search).get("live") === "1";
function LiveSocket() {
  useChannelEvents();
  return null;
}

/** The conversation screen's frame as the route draws it: its header steps aside while reading. */
function Conversation() {
  const reading = useConversationReading();
  return (
    <TranscriptScrollerReport.Provider
      value={reading.on ? reading.report : null}
    >
      <div
        className="flex min-h-0 flex-1 flex-col"
        {...(reading.on ? reading.layerProps : {})}
      >
        <div
          className="sticky top-0 flex min-h-12 items-center px-3 py-2"
          data-slot="conversation-header"
          {...(reading.on ? reading.headerProps : {})}
        >
          <h1 className="font-medium text-sm">{SHOWN.name}</h1>
        </div>
        <ChannelChat channel={SHOWN} runtimeAgentId="general-assistant" />
      </div>
    </TranscriptScrollerReport.Provider>
  );
}

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [{ channels: [], nextCursor: null }],
  pageParams: [""],
});

const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      {LIVE ? <LiveSocket /> : null}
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
    createRoute({
      getParentRoute: () => rootRoute,
      path: "channel/$channelId",
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "$",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
        {/* The app's renderer for a Bot's question, which the app mounts in its provider. */}
        <EscalationTool />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
