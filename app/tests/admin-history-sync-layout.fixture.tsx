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
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { HistorySyncPage } from "@/routes/_authed/admin/history-sync";
import { HistorySyncSourcePage } from "@/routes/_authed/admin/history-sync_.$source";
import { ManagementPage } from "@/routes/_authed/admin/management";
import { DEPLOYMENT_PATH, deploymentResponse } from "./admin-settings-api";

/**
 * Admin, Enterprise history, as pages of their own for admin-history-sync-layout.test.tsx to bundle
 * and load in a browser. This page plays the server, to the API spec.
 *
 * - `/list` the two sources: Claude Enterprise connected, ChatGPT Enterprise not.
 * - `/claude` Claude Enterprise connected, with its last sync's counts.
 * - `/claude-failed` the same, its last sync failed with the server's sentence.
 * - `/claude-running` the same, a sync running now.
 * - `/chatgpt` ChatGPT Enterprise not connected: the key and the workspace ID.
 * - `/management` Managed updates, connected: the neighbouring Admin page, to compare against.
 *
 * `?theme=dark` draws it dark.
 */
setCurrentOrganization("default");
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") {
  document.documentElement.classList.remove("light");
  document.documentElement.classList.add("dark");
  document.documentElement.style.colorScheme = "dark";
}

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const COUNTS = {
  people: 41,
  peopleSkipped: 3,
  conversationsAdded: 1_284,
  conversationsUpdated: 57,
  conversationsUnchanged: 0,
  conversationsSkipped: 0,
  botsAdded: 6,
  botsUpdated: 1,
};

function claude(failed: boolean) {
  return {
    source: "claude-enterprise",
    state: "active",
    running: false,
    keyHint: "…RxIA",
    workspaceId: null,
    connectedAt: minutesAgo(3 * 24 * 60),
    nextSyncAt: new Date(Date.now() + 38 * 60_000).toISOString(),
    lastSucceededAt: minutesAgo(failed ? 80 : 22),
    lastSync: {
      startedAt: minutesAgo(23),
      finishedAt: minutesAgo(22),
      outcome: failed ? "failed" : "succeeded",
      error: failed
        ? "The Claude key was revoked in the vault. Connect again with a new key to keep syncing."
        : null,
      counts: failed
        ? {
            ...COUNTS,
            people: 0,
            conversationsAdded: 0,
            conversationsUpdated: 0,
            botsAdded: 0,
            botsUpdated: 0,
          }
        : COUNTS,
    },
  };
}

const path = location.pathname;
const connected =
  path === "/claude-failed"
    ? claude(true)
    : path === "/chatgpt"
      ? null
      : path === "/claude-running"
        ? {
            ...claude(false),
            running: true,
            nextSyncAt: new Date(Date.now() + 59 * 60_000).toISOString(),
          }
        : claude(false);

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type":
        status >= 400 ? "application/problem+json" : "application/json",
    },
  });

/** What the page asked the server to change, for the test to read: "PUT /api/...". */
const writes: string[] = [];
(window as unknown as { historySyncWrites: string[] }).historySyncWrites =
  writes;

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const at = new URL(String(input), location.origin).pathname;
  const method = init?.method ?? "GET";
  if (method !== "GET") writes.push(`${method} ${at}`);
  if (at === DEPLOYMENT_PATH) return deploymentResponse();
  if (at === "/api/v2/organizations/default/management")
    return json(200, {
      state: "connected",
      agentInstalledByChart: true,
      upgrades: "on",
      lastHeartbeatAt: minutesAgo(1),
      agentVersion: "1.4.2",
      installId: "6f1d2c3b-8a4e-4b5f-9c7d-0e1f2a3b4c5d",
      window: { weekday: 2, startUtc: "14:00", hours: 4 },
    });
  if (at === "/api/v2/organizations/default/import-syncs")
    return json(200, { syncs: connected ? [connected] : [], nextCursor: null });
  if (at === "/api/v2/organizations/default/import-syncs/claude-enterprise")
    return connected
      ? json(200, connected)
      : json(404, {
          type: "https://open.bot/errors/import_sync_not_found",
          title: "Not connected",
          status: 404,
          detail: "This sync isn't connected.",
          code: "IMPORT_SYNC_NOT_FOUND",
        });
  if (at === "/api/v2/organizations/default/import-syncs/chatgpt-enterprise")
    return json(404, {
      type: "https://open.bot/errors/import_sync_not_found",
      title: "Not connected",
      status: 404,
      detail: "This sync isn't connected.",
      code: "IMPORT_SYNC_NOT_FOUND",
    });
  return json(404, { error: "not served" });
}) as typeof fetch;

queryClient.setDefaultOptions({ queries: { retry: false } });

const frame = (child: React.ReactNode) => (
  <div className="min-h-svh bg-background text-foreground">{child}</div>
);
const root = createRootRoute({ component: Outlet });
const route = (at: string, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => root, path: at, component });
const router = createRouter({
  routeTree: root.addChildren([
    route("/list", () => frame(<HistorySyncPage />)),
    route("/claude", () =>
      frame(<HistorySyncSourcePage source="claude-enterprise" />),
    ),
    route("/claude-failed", () =>
      frame(<HistorySyncSourcePage source="claude-enterprise" />),
    ),
    route("/claude-running", () =>
      frame(<HistorySyncSourcePage source="claude-enterprise" />),
    ),
    route("/chatgpt", () =>
      frame(<HistorySyncSourcePage source="chatgpt-enterprise" />),
    ),
    route("/management", () => frame(<ManagementPage />)),
    route("/admin/history-sync", () => null),
    route("/admin/history-sync/$source", () => null),
  ]),
  history: createBrowserHistory(),
});

const mount = document.getElementById("root");
if (mount)
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
