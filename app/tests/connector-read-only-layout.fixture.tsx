import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { PluginPage } from "@/components/manage/plugin-page";
import { ReadOnlyReviewPage } from "@/components/manage/read-only-review-page";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { connectorPageAnswer } from "./connector-read-only-page";
import { googleCalendar } from "./tool-permissions-api";

/**
 * A connector's admin page and its Read only page, for connector-read-only-layout.test.tsx to bundle
 * and load in a browser. This page plays the server, to the API spec: Google Calendar with 50 actions,
 * 22 reads and 2 changes already blocked.
 *
 * - `/admin/plugins/googlecalendar` the connector's page, with Action permissions.
 * - `/admin/plugins/googlecalendar/read-only` the review.
 *
 * `?theme=dark` draws it dark; `?readOnly=on` starts with the connector read-only.
 */
setCurrentOrganization("default");
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") {
  document.documentElement.classList.remove("light");
  document.documentElement.classList.add("dark");
  document.documentElement.style.colorScheme = "dark";
}
const state = googleCalendar();
if (params.get("readOnly") === "on") state.app.organizationReadOnly = true;
(window as unknown as { readOnlyState: typeof state }).readOnlyState = state;

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
  connectorPageAnswer(
    state,
    new Request(new URL(String(input), location.origin), init),
    "admin",
  )) as typeof fetch;

/** The connector's key, from whichever of the two addresses is open. */
function useKeyParam(): string {
  return (useParams({ strict: false }) as { key: string }).key;
}

const root = createRootRoute({
  component: () => (
    <div className="min-h-svh bg-background text-foreground">
      <Outlet />
      <Toaster />
    </div>
  ),
});
const page = createRoute({
  getParentRoute: () => root,
  path: "/admin/plugins/$key",
  component: function Page() {
    return <PluginPage pluginKey={useKeyParam()} />;
  },
});
const review = createRoute({
  getParentRoute: () => root,
  path: "/admin/plugins/$key/read-only",
  component: function Review() {
    return <ReadOnlyReviewPage pluginKey={useKeyParam()} />;
  },
});
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: root.addChildren([page, review]),
});

const container = document.getElementById("root");
if (container)
  createRoot(container).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <BotListScopeProvider scope="organization">
          <RouterProvider router={router as never} />
        </BotListScopeProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
