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
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ProfileNameForm } from "@/components/settings/profile";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { withClientName } from "@/lib/client";
import {
  organizationHeaders,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * The app as too-many-follow-ups.test.tsx loads it in a browser: the name form from Settings, with
 * the name the app has for the person above it (the read a save of the name refreshes), and a
 * conversation with a Bot, with CopilotKit's runtime client set up as the app sets it up. Everything
 * is read from the test's server, in Northwind (organization-notices-browser.ts).
 */
setCurrentOrganization("org_northwind");

export const CONVERSATION: AgentChannel = {
  id: "conversation-northwind",
  name: "General Assistant",
  agentIds: ["general-assistant"],
  threadId: "thread-northwind",
  active: true,
  lastMessageAt: "2026-11-24T09:20:00.000Z",
};

// The conversation's row is put in the roster here and kept, so the page asks the server only for
// what the conversation itself reads.
queryClient.setQueryDefaults(channelKeys.list(), { staleTime: Infinity });
queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
  pages: [
    {
      channels: [
        {
          ...CONVERSATION,
          summary: "Daily freight check",
          lastMessage: "1223",
          lastMessageAgentId: "general-assistant",
          createdAt: "2026-11-24T09:19:00.000Z",
          pinned: false,
          lastReadAt: "2026-11-24T09:20:00.000Z",
        },
      ],
      nextCursor: null,
    },
  ],
  pageParams: [""],
});

/**
 * A Bot's line in the conversation, as the roster hears of one: the conversation reads its history
 * again for it. For the test to call.
 */
(window as unknown as { botSaid: (text: string) => void }).botSaid = (text) =>
  queryClient.setQueryData<InfiniteData<ChannelPage>>(
    channelKeys.list(),
    (list) =>
      list && {
        ...list,
        pages: list.pages.map((page) => ({
          ...page,
          channels: page.channels.map((row) =>
            row.id === CONVERSATION.id
              ? {
                  ...row,
                  lastMessage: text,
                  lastMessageAgentId: "general-assistant",
                  lastMessageAt: new Date().toISOString(),
                }
              : row,
          ),
        })),
      },
  );

/** The name form, under the name the app has for the person, as Settings shows them. */
function Profile() {
  const me = useQuery(currentUserQueryOptions());
  if (!me.data) return null;
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-6">
      <p className="font-medium text-sm" data-testid="signed-in-as">
        {me.data.name}
      </p>
      <ProfileNameForm initialName={me.data.name ?? ""} />
    </div>
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <CopilotKitProvider
      credentials="include"
      enableInspector={false}
      headers={withClientName(organizationHeaders("org_northwind"))}
      runtimeUrl="/api/copilotkit"
    >
      <div className="flex h-svh flex-col overflow-hidden">
        <Outlet />
      </div>
    </CopilotKitProvider>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/profile",
      component: Profile,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/conversation",
      component: () => (
        <ChannelChat
          channel={CONVERSATION}
          runtimeAgentId="general-assistant"
        />
      ),
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
