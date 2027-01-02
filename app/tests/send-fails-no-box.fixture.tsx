import { CopilotKitProvider, useRenderTool } from "@copilotkit/react-core/v2";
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
import { z } from "zod";
import { CanvasContext } from "@/components/channels/canvas";
import { ChannelChat } from "@/components/channels/channel-chat";
import { Composer } from "@/components/channels/composer/composer";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { useStartChannel } from "@/lib/channels/start";
import { useConversation } from "@/lib/copilot/conversation";
import { quietRunPeriod } from "@/lib/copilot/quiet-run";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The sends with no box of their own, for send-fails-no-box-browser.test.tsx and
 * send-leaves-with-page-browser.test.tsx to bundle and load in a browser, each through the app's own
 * code:
 * - a Bot's empty main chat (`ChannelChat`), whose first view offers the Bot's starter;
 * - a button a Bot drew: a render tool, as the app's cards are (next-step-tool.tsx), whose button
 *   speaks as the person through the conversation (`useConversation().ask`), as any card's does;
 * - Home's box starting a conversation (`useStartChannel`), whose first message the conversation it
 *   opens sends (the seed).
 * And a message typed in the conversation's own box, for the test's sends the server took or never
 * got. What the server answers comes from the test.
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

/** The tool the test's Bot calls to draw a button (the test names the same). */
const OFFER_TOOL = "offer_next_step";

const MAIN_CHAT: AgentChannel = {
  id: "launch-conversation",
  name: "General Assistant",
  agentIds: [BOT_ID],
  threadId: "launch-thread",
  active: true,
  lastMessageAt: "2026-12-08T18:00:00.000Z",
  main: true,
  originConversationId: null,
};

queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [{ channels: [], nextCursor: null }],
  pageParams: [""],
});

/** A button a Bot drew: pressed, its words go to the Bot as the person's. */
function OfferButton({ label }: { label: string }) {
  const conversation = useConversation();
  return (
    <Button
      data-slot="offered-step"
      onClick={() => conversation?.ask(label)}
      size="sm"
      variant="outline"
    >
      {label}
    </Button>
  );
}

function OfferTool() {
  useRenderTool({
    name: OFFER_TOOL,
    parameters: z.object({ label: z.string().optional() }),
    render: ({ parameters }) =>
      parameters?.label ? <OfferButton label={parameters.label} /> : null,
  });
  return null;
}

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh min-h-0 flex-col overflow-hidden">
      <Outlet />
    </div>
  ),
});

const CANVAS = { open: () => undefined };

/** The conversation Home just made, as its start left it; else the Bot's main chat. */
function Conversation() {
  const { channelId } = conversationRoute.useParams();
  const made = queryClient.getQueryData<AgentChannel>(
    channelKeys.detail(channelId),
  );
  const channel = made ?? MAIN_CHAT;
  return (
    <CanvasContext.Provider value={CANVAS}>
      <div
        className="flex min-h-12 items-center px-3 py-2"
        data-slot="conversation-header"
      >
        <h1 className="font-medium text-sm">{channel.name}</h1>
      </div>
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

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    conversationRoute,
    createRoute({
      getParentRoute: () => rootRoute,
      path: "home",
      component: HomePage,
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
        <OfferTool />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
