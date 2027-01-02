import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChannelChat } from "@/components/channels/channel-chat";
import { MainChatHeading } from "@/components/main-chat/main-chat-heading";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { channelQueryOptions } from "@/lib/channels/queries";
import { RedesignRoot } from "@/lib/deployment/redesign-root";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";

/**
 * A brand-new person's way in, for first-task-picked-bot-browser.test.tsx to bundle and load in a
 * browser: the signed-in gate (`_authed`'s own `beforeLoad`), onboarding's own route to its last
 * step, then the real Home in the new design's real frame (the rail, Home's box and its pill), and a
 * Bot's chat under the heading a main chat has (`ChannelChat`). What the server answers comes from
 * the test.
 */
/*
 * Nothing is cached before the first visit, as in the real app: the roster is read from the test's
 * server when something draws it. A roster put in the cache by hand has no reader of its own, and
 * finishing setup reads every roster again (onboarding/mutations.ts), so it was read as a plain
 * page and the rail, reading it as pages, broke.
 */
setCurrentOrganization("default");

/** The conversation screen: its heading (Chat with {Bot}), then the chat. */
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

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: () => <Outlet />,
});

const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  beforeLoad: async (options) => {
    await (
      AuthedRoute.options.beforeLoad as unknown as (
        given: typeof options,
      ) => Promise<void>
    )(options);
  },
  component: () => (
    <OrganizationBoundary>
      <RedesignRoot />
      <Outlet />
    </OrganizationBoundary>
  ),
});

const onboardingRoute = (
  OnboardingRoute as unknown as {
    update: (options: unknown) => typeof OnboardingRoute;
  }
).update({
  id: "/onboarding",
  path: "/onboarding",
  getParentRoute: () => authedRoute,
});

// The app behind the gate: the new design's frame around Home and the conversations.
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: RedesignFrame,
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([
      onboardingRoute as never,
      appRoute.addChildren([
        createRoute({
          getParentRoute: () => appRoute,
          path: "/",
          validateSearch: HomeRoute.options.validateSearch,
          component: HomeRoute.options.component,
        }),
        createRoute({
          getParentRoute: () => appRoute,
          path: "channel/$channelId",
          component: Conversation,
        }),
        createRoute({
          getParentRoute: () => appRoute,
          path: "$",
          component: () => null,
        }),
      ]),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
          <TooltipProvider>
            <RouterProvider router={router as never} />
          </TooltipProvider>
        </CopilotKitProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
