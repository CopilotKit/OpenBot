import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { BotLookProvider } from "@/components/agents/bot-look";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AuthenticatedUser,
  authKeys,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as ConversationRoute } from "@/routes/_authed/_app/channel/$channelId";
import { Route as NewConversationRoute } from "@/routes/_authed/_app/channel/new";
import { Route as GroupRoute } from "@/routes/_authed/_app/group/$channelId";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { Route as StartRoute } from "@/routes/_authed/_app/start.$startId";
import { real, routeTreeWith } from "./real-route-ids";

/**
 * The three places a first message is sent from, and the conversation it opens, for
 * first-message-thinking.test.tsx to bundle and load in a browser: home, the placeholder home opens
 * (`/start`), a new conversation (`/channel/new`) and the conversation itself (`/channel/...`, or
 * `/group/...` for a first message to two Bots), each the app's own route. What the server and the
 * Bot's run answer, and how long they take, comes from the test.
 *
 * The signed-in person is put in place here, as the signed-in gate leaves them.
 *
 * `?gate=1` on the first address puts the app's own signed-in gate (`_authed`'s `beforeLoad`) in
 * front of every page, as the app has it: it runs again on every move, a message sent from home
 * among them, and asks the test's server what it decides on (the terms, the AI connection, an account
 * being deleted, the shortened tool names). Its server has to answer those.
 */
setCurrentOrganization("default");
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "dana",
  name: "Dana Reyes",
  email: "dana.reyes@northwind.example",
  onboarding: null,
} as AuthenticatedUser);

const search = new URLSearchParams(window.location.search);

/** The app's frame around the page, as `_app` draws it, without the sidebar's own lists. */
const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

/**
 * The signed-in gate, with `?gate=1`: the app's own `beforeLoad`, and the person read on screen as
 * the app's frame reads them, so only what no screen holds is left for the cache to drop.
 */
const gated = search.get("gate") === "1";
/*
 * Every page is the app's own route, under its real id and address (real-route-ids.ts): `_authed`
 * and `_app` are bare parents unless the gate is asked for.
 */
const gates = gated
  ? [
      real(AuthedRoute, {
        take: ["beforeLoad"],
        component: function Signed() {
          useQuery(currentUserQueryOptions());
          return <Outlet />;
        },
      }),
    ]
  : [];

/*
 * The placeholder's code arrives in a file of its own, as the app's build splits every route's
 * screen out (`autoCodeSplitting`, which wraps it the same way): fetched from the server the first
 * time it is wanted, and as slowly as the test's server sends it.
 */
const { component: placeholder } = real(StartRoute).options;
const placeholderChunk = lazyRouteComponent(
  () =>
    fetch("/chunks/start.js")
      .then((response) => response.text())
      .then(() => ({
        default: placeholder as ComponentType,
      })),
  "default",
);

const router = createRouter({
  history: createBrowserHistory(),
  // Home reads the edition before it draws, through the router's query client, as the app's does.
  context: { queryClient },
  routeTree: routeTreeWith(rootRoute, [
    ...gates,
    real(HomeRoute, { take: "all" }),
    real(StartRoute, { take: "all", component: placeholderChunk }),
    real(NewConversationRoute, { take: "all" }),
    real(ConversationRoute, { take: "all" }),
    real(GroupRoute, { take: "all" }),
  ]),
});

const look = search.get("look") === "orb" ? "orb" : "face";

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
          <TooltipProvider>
            {/* `?look=orb` on the first address draws Bots as the default skin does (`_authed.tsx`):
                orbs, with a conversation's intro above its first message. */}
            <BotLookProvider value={look}>
              <RouterProvider router={router as never} />
            </BotLookProvider>
          </TooltipProvider>
        </CopilotKitProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
