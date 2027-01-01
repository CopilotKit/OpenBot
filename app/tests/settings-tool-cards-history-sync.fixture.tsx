import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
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
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HistorySync } from "@/lib/import-sync/queries";
import {
  historySyncListQueryOptions,
  historySyncQueryOptions,
} from "@/lib/import-sync/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { HistorySyncPage } from "@/routes/_authed/admin/history-sync";
import { HistorySyncSourcePage } from "@/routes/_authed/admin/history-sync_.$source";
import { personBody } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentBody } from "./admin-settings-api";
import { approvalInboxResponse } from "./approvals-api";
import { OrganizationsServed } from "./organizations-served";
import {
  CHATGPT_SYNC,
  CLAUDE_SYNC,
  HISTORY_CALLS,
  type HistoryCall,
  historyWaitingRequests,
} from "./settings-tool-cards-history-sync.calls";

/**
 * `manage_enterprise_history`'s card in a real conversation, beside the screens it changes (Admin,
 * Enterprise history, and one source's page), for settings-tool-cards-history-sync-layout.test.tsx
 * to load in a browser. This page plays the server.
 *
 * Each conversation is the app's own transcript (`ChatTranscript`) given the messages a turn leaves:
 * calls waiting on the admin, which the transcript draws as approval cards from the approvals this
 * page serves, and calls that ran or were refused. The screens are the real ones, holding the same
 * syncs the cards draw, so the two can be compared side by side.
 */
setCurrentOrganization("default");

const ORGANIZATION = "/api/v2/organizations/default";
const DANA = {
  id: "dana",
  name: "Dana Whitfield",
  email: "dana.whitfield@northwind.example",
};

/** The person's organizations, as the server lists them (organizations-served.ts). */
const ORGANIZATIONS = new OrganizationsServed(
  [
    {
      id: "default",
      slug: "northwind",
      name: "Northwind Freight",
      role: "owner",
      personal: false,
    },
  ],
  { canCreate: true },
);

function answer(path: string): unknown {
  const listed = ORGANIZATIONS.answer(path);
  if (listed) return listed;
  if (path === DEPLOYMENT_PATH) return deploymentBody();
  if (path === `${ORGANIZATION}/people/me`)
    return {
      person: personBody({ ...DANA, role: "owner" as never }),
      openbotVersion: "v1.4.0",
    };
  return undefined;
}

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  const approvals = approvalInboxResponse(path, {
    requests: historyWaitingRequests(),
  });
  if (approvals) return approvals;
  const body = answer(path);
  return body === undefined
    ? Response.json({ detail: "Not found." }, { status: 404 })
    : Response.json(body);
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });

/** A read the screen makes, already answered and never asked again, as a loaded screen holds it. */
function held<T>(options: { queryKey: readonly unknown[] }, data: T) {
  queryClient.setQueryDefaults(options.queryKey, {
    staleTime: Infinity,
    refetchInterval: false,
  });
  queryClient.setQueryData(options.queryKey, data);
}

const SYNCS = [CLAUDE_SYNC, CHATGPT_SYNC].map(
  ({ name: _name, ...sync }) => sync as unknown as HistorySync,
);
held(historySyncListQueryOptions(), SYNCS);
held(historySyncQueryOptions("claude-enterprise"), SYNCS[0]);
held(historySyncQueryOptions("chatgpt-enterprise"), SYNCS[1]);

/** The messages one call leaves: the admin's ask, the Bot's call, and its result when it has one. */
function turn(call: HistoryCall): Message[] {
  const messages: Message[] = [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: `mcp__openbot-settings__${call.tool}`,
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
  ];
  if (call.result !== undefined)
    messages.push({
      id: `${call.id}-result`,
      role: "tool",
      toolCallId: call.id,
      content: call.result,
    });
  return messages;
}

function Conversation() {
  const { scene } = useParams({ strict: false }) as { scene: string };
  const calls = HISTORY_CALLS.filter((call) => call.scene === scene);
  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <ChatTranscript
        busy={false}
        messages={calls.flatMap(turn)}
        restoring={false}
      />
    </div>
  );
}

function SourcePage() {
  const { source } = useParams({ strict: false }) as { source: string };
  return (
    <HistorySyncSourcePage
      source={source as "claude-enterprise" | "chatgpt-enterprise"}
    />
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "admin-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});
const admin = (path: string, page: () => ReactNode) =>
  createRoute({ getParentRoute: () => adminRoute, path, component: page });

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    adminRoute.addChildren([
      admin("/admin/history-sync", HistorySyncPage),
      admin("/admin/history-sync/$source", SourcePage),
    ]),
    appRoute.addChildren([
      createRoute({
        getParentRoute: () => appRoute,
        path: "/conversation/$scene",
        component: Conversation,
      }),
    ]),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
