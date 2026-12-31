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
import { PageShell } from "@/components/layout/page-shell";
import { ActionPermissionsSection } from "@/components/manage/action-permissions-section";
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
 * - `/mine/googlecalendar` the switches a member's own connector page draws, for their Bots, as a
 *   member.
 *
 * Its changes are sorted into kinds as the server sorts them: three deletes, two shares, 23 others.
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
// A server that keeps kinds turned off: `kinds` names the ones off now ("" for none).
const kinds = params.get("kinds");
if (kinds !== null)
  state.app.organizationBlockedGroups = kinds.split(",").filter(Boolean);
for (const tool of state.app.tools ?? []) {
  const at = Number(tool.name.slice(-2));
  tool.group = !tool.name.includes("CHANGE")
    ? "read"
    : at <= 3
      ? "deleting"
      : at <= 5
        ? "sharing"
        : "other_change";
}
const member = location.pathname.startsWith("/mine/");
(window as unknown as { readOnlyState: typeof state }).readOnlyState = state;

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
  connectorPageAnswer(
    state,
    new Request(new URL(String(input), location.origin), init),
    member ? "member" : "admin",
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
const mine = createRoute({
  getParentRoute: () => root,
  path: "/mine/$key",
  component: function Mine() {
    return (
      <PageShell title="Google Calendar">
        <ActionPermissionsSection appId={useKeyParam()} scope="mine" />
      </PageShell>
    );
  },
});
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: root.addChildren([page, review, mine]),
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
