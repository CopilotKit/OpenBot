import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { useRef } from "react";
import { createRoot } from "react-dom/client";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChannelChat } from "@/components/channels/channel-chat";
import { heldFileOf } from "@/components/channels/composer/attachments";
import { Composer } from "@/components/channels/composer/composer";
import { GroupChat } from "@/components/channels/group-chat";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { EscalationTool } from "@/lib/copilot/escalation-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A conversation with a Bot, and Home's box, in the app's frame, for
 * composer-long-paste-browser.test.tsx to bundle and load in a browser. The conversation is the real
 * one (`ChannelChat`), with the runtime client the app uses; Home's box is the real composer as Home
 * draws it, holding its files until the first message is sent, and it writes what it would send on
 * `window.homeSent` for the test to read. A group's screen is the real one too (`GroupChat`). What
 * the server answers comes from the test.
 */
setCurrentOrganization("default");
// The signed-in person, as the signed-in gate leaves them: an unsent message is kept as theirs.
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

const CONVERSATION: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T18:00:00.000Z",
};

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: "Overnight job failures",
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-12-08T18:00:00.000Z",
          pinned: false,
          lastReadAt: "2026-12-08T18:00:00.000Z",
        },
      ],
      nextCursor: null,
    },
  ],
  pageParams: [""],
});

declare global {
  interface Window {
    homeSent?: { text: string; files: { name: string; text: string }[] };
  }
}

const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

const conversationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "channel/$channelId",
  component: () => (
    <ChannelChat channel={CONVERSATION} runtimeAgentId="general-assistant" />
  ),
});

/**
 * Home's box: no conversation yet, so its files wait in this tab until the message is sent. All of
 * the page takes a dropped file, as Home's does.
 */
function HomePage() {
  const page = useRef<HTMLDivElement>(null);
  return (
    <div
      className="flex flex-1 items-center justify-center p-4"
      data-testid="home-page"
      ref={page}
    >
      <Composer
        className="w-full max-w-3xl"
        draftKey="home"
        dropArea={page}
        holdsFilesUntilSent
        onSubmit={async (draft) => {
          const files = await Promise.all(
            draft.attachments.map(async (attachment) => {
              const file = heldFileOf(attachment);
              return {
                name: attachment.filename ?? "",
                text: file ? await file.text() : "",
              };
            }),
          );
          window.homeSent = { text: draft.text, files };
        }}
      />
    </div>
  );
}

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "home",
  component: HomePage,
});

/** A group of Bots, drawn by the real group screen (`GroupChat`): what the server answers comes from the test. */
function GroupScreen() {
  const { channelId } = useParams({ strict: false }) as { channelId?: string };
  return (
    <div className="flex h-svh min-h-0 flex-col">
      {channelId ? <GroupChat channelId={channelId} /> : null}
    </div>
  );
}

const groupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "group/$channelId",
  component: GroupScreen,
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    conversationRoute,
    homeRoute,
    groupRoute,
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
        {/* Draw ask_person with the same file request card as the app's provider. */}
        <EscalationTool />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
