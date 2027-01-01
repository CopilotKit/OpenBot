import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import {
  type InfiniteData,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotLookProvider } from "@/components/agents/bot-look";
import { ChannelChat } from "@/components/channels/channel-chat";
import { MainChatHeading } from "@/components/main-chat/main-chat-heading";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type ChannelPage,
  channelKeys,
  channelQueryOptions,
} from "@/lib/channels/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { Route as NewSubthreadRoute } from "@/routes/_authed/_app/new-subthread";

/**
 * Home and a Bot's chats in the new design's frame, for home-main-chat-browser.test.tsx to bundle
 * and load in a browser: the real Home (its box and recipient pill), the real frame (the rail and
 * the Bot's list, with New Subthread), and the real conversation (`ChannelChat`) under the heading
 * a main chat or a subthread has. What the server answers comes from the test.
 */
setCurrentOrganization("default");
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam Rivera",
  email: "sam.rivera@northwind.example",
} as AuthenticatedUser);
// A person who has written nowhere yet, so a first chat greets them.
queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [{ channels: [], nextCursor: null }],
  pageParams: [""],
});

/** The conversation screen: its heading (Chat with {Bot}, or Back to {Bot}), then the chat. */
function Conversation() {
  const channelId = useParams({
    strict: false,
    select: (params) => (params as { channelId?: string }).channelId ?? "",
  });
  const channel = useQuery(channelQueryOptions(channelId)).data;
  const bots = useQuery(agentListQueryOptions()).data;
  if (!channel) return null;
  const botId = channel.agentIds[0] ?? "";
  const bot = bots?.find((one) => one.id === botId);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        // Clear of the frame's own button for the list, at the top left.
        className="sticky top-0 flex min-h-12 items-center py-2 pr-3 pl-14"
        data-slot="conversation-header"
      >
        <MainChatHeading
          bot={
            bot
              ? {
                  id: bot.id,
                  name: bot.name,
                  seed: bot.avatarSeed,
                  finish: bot.finish ?? null,
                }
              : undefined
          }
          channel={channel}
        />
      </div>
      <ChannelChat channel={channel} key={channel.id} runtimeAgentId={botId} />
    </div>
  );
}

const rootRoute = createRootRoute({ component: RedesignFrame });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      validateSearch: HomeRoute.options.validateSearch,
      component: HomeRoute.options.component,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "channel/$channelId",
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "new-subthread",
      validateSearch: NewSubthreadRoute.options.validateSearch,
      component: NewSubthreadRoute.options.component,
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
        <TooltipProvider>
          {/* Bots as orbs, as the app's default skin draws them (`_authed.tsx`). */}
          <BotLookProvider value="orb">
            <RouterProvider router={router as never} />
          </BotLookProvider>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
