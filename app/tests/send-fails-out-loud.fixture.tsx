import { useRenderTool } from "@copilotkit/react-core/v2";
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
import { z } from "zod";
import { CanvasContext } from "@/components/channels/canvas";
import { ChannelChat } from "@/components/channels/channel-chat";
import { Composer } from "@/components/channels/composer/composer";
import { GroupChat } from "@/components/channels/group-chat";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { type AgentChannel, channelKeys } from "@/lib/channels/queries";
import { useStartChannel } from "@/lib/channels/start";
import { useConversation } from "@/lib/copilot/conversation";
import { CopilotProvider } from "@/lib/copilot/provider";
import { quietRunPeriod } from "@/lib/copilot/quiet-run";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Every way a message is sent without a box of its own, for send-fails-out-loud-browser.test.tsx to
 * bundle and load in a browser: Home's box starting a conversation (its first message), and the
 * conversation itself (`ChannelChat`), with its starter tasks where the person's preferences offer
 * them, and a button a Bot draws. Everything is the app's own: its CopilotKit provider with every
 * tool it registers, the start of a conversation Home uses (`useStartChannel`), and the conversation.
 * A group's screen (`GroupChat`) too, whose messages go to the group. What the server answers comes
 * from the test.
 */
setCurrentOrganization("default");
/*
 * The quiet period is the test's (`?quietMs=`), as run-ended-unheard.fixture.tsx takes it: nothing
 * in a browser check can wait out the three quarters of a minute the app waits before it asks the
 * server about a quiet run.
 */
quietRunPeriod.ms = Number(
  new URLSearchParams(location.search).get("quietMs") ?? quietRunPeriod.ms,
);
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

const BOT_ID = "general-assistant";

/** The conversation opened by its address, as the scene's server knows it. */
const CONVERSATION: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: [BOT_ID],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T18:00:00.000Z",
};

/**
 * A button a Bot draws, as every gallery button does: pressed, it asks in the person's name through
 * the conversation (`useConversation().ask`), which is `askFromComponent` in `ChannelChat`.
 */
function OfferedStep({ label, ask }: { label?: string; ask?: string }) {
  const conversation = useConversation();
  if (!label || !ask) return null;
  return (
    <div className="my-2">
      <Button
        onClick={() => conversation?.ask(ask)}
        size="sm"
        variant="outline"
      >
        {label}
      </Button>
    </div>
  );
}

function OfferedStepTool() {
  useRenderTool({
    name: "offer_next_step",
    parameters: z.object({
      label: z.string().optional(),
      ask: z.string().optional(),
    }),
    render: ({ parameters }) => (
      <OfferedStep ask={parameters?.ask} label={parameters?.label} />
    ),
  });
  return null;
}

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
  // Made by Home's start, or the one opened by its address.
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

/** Home's box, with the Bot already chosen: Send starts the conversation with it. */
function HomePage() {
  const { start } = useStartChannel("home");
  return (
    <div className="flex flex-1 items-center justify-center p-4">
      <Composer
        className="w-full max-w-3xl"
        draftKey="home"
        onSubmit={async (draft) => {
          await start(BOT_ID, draft.text);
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

/** A group of two Bots, drawn by the real group screen: its sends go to the group's messages. */
function GroupScreen() {
  const { channelId } = groupRoute.useParams();
  return <GroupChat channelId={channelId} />;
}

const groupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "group/$channelId",
  component: GroupScreen,
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([conversationRoute, homeRoute, groupRoute]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotProvider>
        <OfferedStepTool />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotProvider>
    </QueryClientProvider>,
  );
