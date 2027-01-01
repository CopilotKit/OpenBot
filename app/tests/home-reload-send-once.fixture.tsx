import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { CanvasContext } from "@/components/channels/canvas";
import { ChannelChat } from "@/components/channels/channel-chat";
import { Composer } from "@/components/channels/composer/composer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  beginPendingStart,
  endPendingStart,
  readPendingStart,
} from "@/lib/channels/pending-start";
import { type AgentChannel, channelKeys } from "@/lib/channels/queries";
import { useStartChannel } from "@/lib/channels/start";
import { CopilotProvider } from "@/lib/copilot/provider";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Home as the real Home sends (`home-reload-send-once-browser.test.tsx`): the box keeps its draft until
 * the conversation has the message (`holdsFilesUntilSent`, `useStartChannel("home")`), Send goes to the
 * `/start/$startId` placeholder at once and the conversation is made behind it, and a reload of the
 * placeholder goes back to Home (start.$startId.tsx).
 */
setCurrentOrganization("default");
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

const BOT_ID = "general-assistant";

const CONVERSATION: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: [BOT_ID],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T18:00:00.000Z",
};

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col overflow-hidden">
      <Outlet />
    </div>
  ),
});

const CANVAS = { open: () => undefined };

function Conversation() {
  const { channelId } = conversationRoute.useParams();
  const channel =
    queryClient.getQueryData<AgentChannel>(channelKeys.detail(channelId)) ??
    (channelId === CONVERSATION.id ? CONVERSATION : undefined);
  if (!channel) return null;
  return (
    <CanvasContext.Provider value={CANVAS}>
      <ChannelChat channel={channel} runtimeAgentId={BOT_ID} />
    </CanvasContext.Provider>
  );
}

const conversationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "channel/$channelId",
  component: Conversation,
});

function HomePage() {
  const { start } = useStartChannel("home");
  return (
    <div className="flex flex-1 items-center justify-center p-4">
      <Composer
        className="w-full max-w-3xl"
        draftKey="home"
        holdsFilesUntilSent
        onSubmit={async (draft) => {
          const pendingId = crypto.randomUUID();
          beginPendingStart(pendingId, { text: draft.text, agentId: BOT_ID });
          await router.navigate({
            params: { startId: pendingId },
            to: "/start/$startId",
          });
          void (async () => {
            try {
              await start(
                BOT_ID,
                draft.text,
                null,
                pendingId,
                draft.attachments,
              );
            } catch {
              // The real Home says it; this page only needs the conversation or its absence.
            } finally {
              endPendingStart(pendingId);
            }
          })();
        }}
      />
    </div>
  );
}

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomePage,
});

function StartPage() {
  const { startId } = startRoute.useParams();
  const pending = readPendingStart(startId);
  // A reload of the placeholder goes back to Home, as start.$startId.tsx does.
  if (!pending) return <Navigate replace to="/" />;
  return <div data-testid="placeholder">{pending.text}</div>;
}

const startRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "start/$startId",
  component: StartPage,
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([conversationRoute, homeRoute, startRoute]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotProvider>
    </QueryClientProvider>,
  );
