import { CopilotKitProvider } from "@copilotkit/react-core/v2";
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
import { BotLookProvider } from "@/components/agents/bot-look";
import { IconArrowLeft } from "@/components/icons";
import {
  MessageBoxPlus,
  MessageBoxStack,
} from "@/components/message-box/message-box";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { RedesignRoot } from "@/lib/deployment/redesign-root";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ConversationRoute } from "@/routes/_authed/_app/channel/$channelId";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";

/**
 * Home and a conversation, each the app's own route, with the new design's mark on the page as the
 * app's frame puts it (`RedesignRoot`, from the server's `redesign`), for
 * message-box-glass-browser.test.tsx to bundle and load in a browser. What the server answers comes
 * from the test, `redesign` among it.
 */
setCurrentOrganization("default");
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "dana",
  name: "Dana Reyes",
  email: "dana.reyes@northwind.example",
  onboarding: null,
} as AuthenticatedUser);

/** The app's frame around the page, as `_app` draws it, without the sidebar's own lists. */
const rootRoute = createRootRoute({
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <RedesignRoot />
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

/** A file route of the app's, mounted at its own path under this root. */
function at<T extends { update: (options: never) => unknown }>(
  route: T,
  path: string,
) {
  return route.update({
    id: path,
    path,
    getParentRoute: () => rootRoute,
  } as never) as never;
}

/**
 * The + of the new design's box with rows behind it, as a screen gives them (`menuRows`): the box
 * alone on its glass, each row marking the page when chosen.
 */
const plusRoute = createRoute({
  path: "/plus",
  getParentRoute: () => rootRoute,
  component: () => (
    <div className="mx-auto mt-auto w-full max-w-3xl p-4">
      <MessageBoxStack place="conversation">
        <form data-glass="" data-slot="composer">
          <MessageBoxPlus
            attachments
            disabled={false}
            menuRows={[
              {
                id: "hand-back",
                label: "Hand back to Travel desk",
                icon: <IconArrowLeft />,
                onSelect: () => {
                  document.documentElement.dataset.chose = "hand-back";
                },
              },
            ]}
            onAttach={() => {
              document.documentElement.dataset.chose = "attach";
            }}
          />
        </form>
      </MessageBoxStack>
    </div>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    at(HomeRoute, "/"),
    at(ConversationRoute, "/channel/$channelId"),
    plusRoute,
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
          <TooltipProvider>
            {/* The default skin draws Bots as orbs (`_authed.tsx`). */}
            <BotLookProvider value="orb">
              <RouterProvider router={router as never} />
            </BotLookProvider>
          </TooltipProvider>
        </CopilotKitProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
