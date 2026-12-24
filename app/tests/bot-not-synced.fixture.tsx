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
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as BotRoute } from "@/routes/_authed/_app/bot";

/**
 * A Bot's own page, the real one, for bot-not-synced-browser.test.tsx to bundle and load in a
 * browser. The page opens somewhere else in OpenBot first (`/bots`), as the app does, so the chat
 * runtime has already said which Bots it knows by the time a Bot's page opens. The test moves
 * between places with `window.go(path)`, as the sidebar's links do. What the server and the
 * runtime answer comes from the test's server.
 */
setCurrentOrganization("default");

// Signed in, as every page of the app is by the time a Bot's page opens.
const ARI: AuthenticatedUser = {
  id: "atlas",
  email: "ari.atlas@northwind.example",
  name: "Ari Atlas",
  role: "member",
  onboarding: null,
  openbotVersion: "v1.2.13",
  providers: [],
};
queryClient.setQueryData(currentUserQueryOptions().queryKey, ARI);

const rootRoute = createRootRoute({
  component: () => (
    <main className="flex h-svh flex-col">
      <ActiveBotProvider>
        <Outlet />
      </ActiveBotProvider>
    </main>
  ),
});
type FileRouteWiring = Parameters<typeof BotRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof rootRoute;
};
// Wired the way the generated route tree wires a file route (app/src/routeTree.gen.ts).
const botRoute = BotRoute.update({
  id: "/bot",
  path: "/bot",
  getParentRoute: () => rootRoute,
} as FileRouteWiring);
const elsewhere = createRoute({
  getParentRoute: () => rootRoute,
  path: "$",
  component: () => <p>Somewhere else in OpenBot</p>,
});
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([botRoute, elsewhere]),
});
(window as unknown as { go: (to: string) => Promise<void> }).go = (to) =>
  router.navigate({ href: to } as never);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider credentials="include" runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
