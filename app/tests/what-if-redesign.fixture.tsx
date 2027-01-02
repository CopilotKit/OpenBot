import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { approvalKeys } from "@/lib/approvals";
import { appKeys } from "@/lib/apps/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { pluginKeys } from "@/lib/plugins/queries";
import { parseSearchText } from "@/lib/search-text";
import { queryClient } from "@/query-client";
import { Route as ApprovalsRoute } from "@/routes/_authed/admin/approvals";
import { Route as ConnectorsRoute } from "@/routes/_authed/admin/plugins/index";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { Route as WhatIfRoute } from "@/routes/_authed/admin/what-if";
import { real, routeTreeWith, under } from "./real-route-ids";
import answers from "./what-if.fixture.json";

/**
 * Admin's Approvals and What would happen in the new design, for what-if-redesign.test.tsx to load in
 * a browser: the app's own pages in Settings' frame, inside Admin's mark as the admin route draws
 * them. The person is an admin of "Northstar".
 *
 * The what-if server answers as it answered for the same OpenBot (what-if.fixture.json, the answers
 * today's form is tested with), paging its Bots as a 1.5 server does: the vocabulary without Bots
 * or people, and the Bots a page at a time. Each check's body is kept on `window.whatIfChecks`, for
 * the test to see which action was checked.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "team",
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "whatif-admin",
  name: "Avery Admin",
  email: "admin@whatif.test",
  role: "admin",
});
queryClient.setQueryData(organizationKeys.mine(), {
  currentId: "default",
  organizations: [{ id: "default", name: "Northstar" }],
});
queryClient.setQueryData(approvalKeys.settings, {
  enabled: true,
  rules: [],
  teamRules: [],
  team: {
    enforceAutoReview: false,
    customRulesEnabled: true,
    hostCommandsCap: "ask",
    defaultMode: "manual",
    defaultModeSet: true,
    autoModeAvailable: true,
    skipApprovalsAvailable: false,
    skipApprovalsAvailableSet: true,
  },
});
// What Connectors, the page Manage restrictions opens, reads.
queryClient.setQueryData(appKeys.list(), [
  {
    id: "whatif-gmail",
    title: "Gmail",
    logo: null,
    summary: "Email",
    lastError: null,
    source: "catalogue",
    tools: [
      { name: "send_email", ref: "whatif-gmail/send_email", grantedTo: [] },
    ],
  },
]);
queryClient.setQueryData(appKeys.catalogue(), []);
queryClient.setQueryData(appKeys.setup(), { directoryAvailable: false });
queryClient.setQueryData(pluginKeys.connections(), { connections: [] });

/** The Bots a 1.5 server pages, each with the owner it runs as. */
const OWNERS: Record<string, { id: string; name: string; email: string }> =
  Object.fromEntries(answers.vocabulary.people.map((one) => [one.id, one]));
const BOTS = answers.vocabulary.bots.map((bot) => ({
  id: bot.id,
  name: bot.name,
  owner: bot.owner ? (OWNERS[bot.owner] ?? null) : null,
}));

declare global {
  interface Window {
    whatIfChecks: unknown[];
  }
}
window.whatIfChecks = [];

const WHAT_IF = "/api/v2/organizations/default/what-if";
const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  if (url.pathname === `${WHAT_IF}/vocabulary`)
    return Response.json({ ...answers.vocabulary, bots: [], people: [] });
  if (url.pathname === `${WHAT_IF}/vocabulary/bots`) {
    const search = (url.searchParams.get("search") ?? "").toLowerCase();
    const id = url.searchParams.get("id");
    return Response.json({
      bots: BOTS.filter(
        (bot) =>
          (!id || bot.id === id) &&
          (!search ||
            `${bot.name} ${bot.owner?.name ?? ""}`
              .toLowerCase()
              .includes(search)),
      ),
      nextCursor: null,
    });
  }
  if (url.pathname === `${WHAT_IF}/check`) {
    const body =
      input instanceof Request ? await input.text() : String(init?.body ?? "");
    window.whatIfChecks.push(JSON.parse(body));
    return Response.json(answers.checked);
  }
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

/** Admin's mark around Settings' frame, as routes/_authed/admin/route.tsx draws it. */
function AdminFrame() {
  return (
    <div data-admin-pages="">
      <SettingsFrame />
    </div>
  );
}

/*
 * The what-if page reads its search through its own route, so each page is mounted under its real
 * id, beneath Admin's layout with the frame it draws.
 */
const rootRoute = createRootRoute({ component: Outlet });
const page = (path: string, component: () => ReactNode) =>
  under(AdminRoute, { path, component });
const router = createRouter({
  history: createBrowserHistory(),
  parseSearch: parseSearchText,
  routeTree: routeTreeWith(rootRoute, [
    real(AdminRoute, { take: [], component: AdminFrame }),
    page("/", () => null),
    real(ApprovalsRoute),
    real(ConnectorsRoute),
    page("/permissions", () => null),
    page("/computers", () => null),
    page("/boundaries", () => null),
    real(WhatIfRoute, { take: "all" }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings",
      component: () => null,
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
