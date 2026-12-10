import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { BotLookProvider } from "@/components/agents/bot-look";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { Route as BrowserRoute } from "@/routes/_authed/_app/browser";

/**
 * Teach a Bot (`/browser`), the real route, as a page of its own for teach-a-bot-toolbar.test.tsx to
 * bundle and load in a browser: the person's browser shown in the page, one empty tab, nothing
 * recorded yet. The live screen's socket never opens, so the tab shows the start page.
 */

const OWN_BROWSER = "/api/v2/organizations/default/people/me/browser";
const answers: Record<string, unknown> = {
  [OWN_BROWSER]: {
    available: true,
    shows: "screen",
    computerId: "person-browser",
    open: true,
    browser: "chromium",
    window: "screen",
    narration: "external",
    recorder: {
      connected: true,
      phase: "idle",
      actions: 0,
      narration: "external",
    },
    tabs: [
      { id: "tab-1", url: "about:blank", title: "about:blank", active: true },
    ],
  },
  [`${OWN_BROWSER}/open`]: {
    ok: true,
    computerId: "person-browser",
    browser: "chromium",
    window: "screen",
    narration: "external",
  },
  "/api/v2/organizations/default/people/me/recordings": {
    recordings: [],
    nextCursor: null,
  },
};

setCurrentOrganization("default");
window.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input), location.href);
  const answer = answers[url.pathname];
  return answer === undefined
    ? Response.json({ error: "not served" }, { status: 404 })
    : Response.json(answer);
}) as typeof fetch;

/** A socket that never opens: the live screen waits, and the empty tab shows its start page. */
class QuietSocket {
  onopen: unknown = null;
  onclose: unknown = null;
  onmessage: unknown = null;
  onerror: unknown = null;
  readyState = 0;
  close() {}
  send() {}
  addEventListener() {}
  removeEventListener() {}
}
window.WebSocket = QuietSocket as unknown as typeof WebSocket;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
  },
});

const rootRoute = createRootRoute({ component: Outlet });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
type Wiring = Parameters<typeof BrowserRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};
const teach = BrowserRoute.update({
  id: "/browser",
  path: "/browser",
  getParentRoute: () => appRoute,
} as Wiring);

const router = createRouter({
  routeTree: rootRoute.addChildren([
    authedRoute.addChildren([appRoute.addChildren([teach])]),
  ]),
  history: createMemoryHistory({ initialEntries: ["/browser"] }),
  context: { queryClient },
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <BotLookProvider value="orb">
        <TooltipProvider>
          <div className="flex h-svh flex-col bg-background text-foreground">
            <RouterProvider router={router} />
          </div>
        </TooltipProvider>
      </BotLookProvider>
    </QueryClientProvider>,
  );
