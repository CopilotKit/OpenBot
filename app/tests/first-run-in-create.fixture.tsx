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
import { CanvasContext } from "@/components/channels/canvas";
import { ChannelChat } from "@/components/channels/channel-chat";
import { Composer } from "@/components/channels/composer/composer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { type AgentChannel, channelKeys } from "@/lib/channels/queries";
import { useStartChannel } from "@/lib/channels/start";
import { CopilotProvider } from "@/lib/copilot/provider";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Home's box starting a conversation with a Bot, then the conversation it opens, for
 * first-run-in-create-browser.test.tsx to bundle and load in a browser. Everything is the app's own:
 * its CopilotKit provider with every tool it registers, the start of a conversation Home uses
 * (`useStartChannel`), and the conversation (`ChannelChat`). What the server answers comes from the
 * test.
 */
setCurrentOrganization("default");
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);

const BOT_ID = "general-assistant";

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col overflow-hidden">
      <Outlet />
    </div>
  ),
});

function Conversation() {
  const { channelId } = conversationRoute.useParams();
  const channel = queryClient.getQueryData<AgentChannel>(
    channelKeys.detail(channelId),
  );
  if (!channel) return null;
  // With its canvas, as the conversation's route gives it one.
  return (
    <CanvasContext.Provider value={CANVAS}>
      <ChannelChat channel={channel} runtimeAgentId={BOT_ID} />
    </CanvasContext.Provider>
  );
}

const CANVAS = { open: () => undefined };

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

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([conversationRoute, homeRoute]),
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
