import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { createRoot } from "react-dom/client";
import { openBotSettings } from "@/components/bot-settings/bot-settings-panel";
import { AddServerPage } from "@/components/connections/add-server-page";
import {
  ConnectorBotsPage,
  ConnectorToolsPage,
} from "@/components/connections/connector-pages";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentSyncKeys } from "@/lib/agent-sync/queries";
import {
  approvalSettingsOptions,
  toolPermissionsQueryOptions,
} from "@/lib/approvals";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  importListQueryOptions,
  importReminderQueryOptions,
} from "@/lib/imports/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { savedLoginsQueryOptions } from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as Connector } from "@/routes/_authed/_app/connections.$key";
import { Route as CodingAgents } from "@/routes/_authed/settings/computer_.coding-agents";
import { Route as Import } from "@/routes/_authed/settings/import";
import { Route as SettingsRoute } from "@/routes/_authed/settings/route";
import { Route as Vault } from "@/routes/_authed/settings/vault";
import {
  answerConnectorPagesKeeping,
  CONNECTOR_BOTS,
} from "./connector-pages-api";
import { real, routeTreeWith, under } from "./real-route-ids";

/**
 * The personal group's connector pages in the new design, for connector-pages-layout.test.tsx to load
 * in a browser: a connector's own page (its real route), its Bot access and Tools pages, the custom
 * connector form, Import, Vault and Coding agents inside Settings' frame, and a Bot's Plugins page in
 * the side panel. The server's answers are connector-pages-api.ts's, in the API's own shapes.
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
  id: "u1",
  name: "Avery Chen",
  email: "avery@northstar.example",
  role: "member",
});
queryClient.setQueryData(organizationKeys.mine(), {
  currentId: "default",
  organizations: [{ id: "default", name: "Northstar" }],
});
queryClient.setQueryData(savedLoginsQueryOptions().queryKey, {
  passwordManager: true,
  logins: [
    ["l1", "https://app.hubspot.com", "avery@northstar.example", null],
    [
      "l2",
      "https://portal.acme-travel.example",
      "avery.chen",
      "2026-12-29T09:12:00Z",
    ],
  ].map(([id, origin, username, lastUsedAt]) => ({
    id,
    origin,
    username,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    lastUsedAt,
  })),
} as never);

// Tools: the person's approval mode, and no tool set to anything but asking first.
queryClient.setQueryData(approvalSettingsOptions().queryKey, {
  enabled: false,
  rules: [],
  teamRules: [],
  preferences: {
    enabled: false,
    autoReview: false,
    hostCommands: "ask",
    mode: null,
    effectiveMode: "manual",
  },
  team: {
    defaultMode: "manual",
    autoModeAvailable: true,
    skipApprovalsAvailable: true,
    customRulesEnabled: true,
    enforceAutoReview: false,
  },
  hostCommands: "ask",
} as never);
queryClient.setQueryData(toolPermissionsQueryOptions().queryKey, {});
// Import: nothing imported yet, and the reminder off.
queryClient.setQueryData(importListQueryOptions().queryKey, []);
queryClient.setQueryData(importReminderQueryOptions().queryKey, {
  enabled: false,
  everyDays: 30,
  due: [],
});

// Coding agents is OpenBot Desktop's page: its scene alone runs as the desktop app does.
const SYNC = {
  everyMinutes: 60,
  windowDays: 30,
  sources: [
    ["claude-code", "Claude Code", true, true],
    ["codex", "Codex", true, false],
    ["cursor", "Cursor", false, false],
  ].map(([id, name, found, on]) => ({
    id,
    name,
    found,
    on,
    conversations: true,
    setup: true,
    syncing: false,
    lastSyncedAt: on ? Date.now() - 20 * 60_000 : null,
    lastError: null,
    lastConversations: on ? 14 : null,
    lastSecretsDropped: 0,
  })),
};
if (location.pathname.endsWith("/coding-agents")) {
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ =
    {
      invoke: async (command: string) =>
        command.endsWith("|agent_sync") ? SYNC : null,
      transformCallback: () => 0,
    };
  queryClient.setQueryData(agentSyncKeys.all, SYNC);
}

const BOT = CONNECTOR_BOTS[0];
// Avery's give and take back of Notion on Research stick across page loads in this tab, as the
// server's do (bot-plugins-switch-browser.test.ts).
const answerConnectorPages = answerConnectorPagesKeeping(sessionStorage);
const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  const org = "/api/v2/organizations/default";
  if (url.pathname === `${org}/bots/${BOT.id}`)
    return Response.json({ bot: BOT });
  if (url.pathname === `${org}/bots/${BOT.id}/lifecycle`)
    return Response.json({
      botId: BOT.id,
      paused: false,
      pausedAt: null,
      notify: "all",
    });
  return (
    answerConnectorPages(input, init) ??
    Response.json({ detail: "Not found." }, { status: 404 })
  );
}) as typeof fetch;

/** Opens Bot settings for the Bot, as its card in a conversation does. */
function OpensBotSettings() {
  const panel = useSidePanel();
  return (
    <main className="p-16">
      <button
        id="open-bot-settings"
        onClick={() => openBotSettings(panel, { botId: BOT.id, chatId: null })}
        type="button"
      >
        Bot settings
      </button>
    </main>
  );
}

// The connector's page at its real id ("/_authed/_app/connections/$key"), in Settings' frame.
const rootRoute = createRootRoute({ component: () => <Outlet /> });
const page = (parent: unknown, path: string, view: () => React.ReactNode) =>
  under(parent, { path, component: view });
const botFrame = createRoute({
  getParentRoute: () => rootRoute,
  id: "bot",
  component: RedesignFrame,
});

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: routeTreeWith(rootRoute, [
    real(AuthedRoute, { take: [], component: SettingsFrame }),
    page(AppRoute, "/connections/", () => null),
    page(AppRoute, "/connections/new", AddServerPage),
    real(Connector, { take: "all" }),
    page(AppRoute, "/connections/$key/bots", () => (
      <ConnectorBotsPage appKey="notion" />
    )),
    page(AppRoute, "/connections/$key/tools", () => (
      <ConnectorToolsPage appKey="notion" />
    )),
    real(Import),
    real(Vault),
    real(CodingAgents),
    // Stand-ins for the other pages Settings' frame links to, under Settings' own layout.
    ...[
      "/",
      "/every-bot",
      "/providers",
      "/computer",
      "/activity",
      "/account-access",
      "/notifications",
      "/approvals",
      "/sessions",
      "/api-keys",
      "/organization",
      "/usage",
    ].map((path) => page(SettingsRoute, path, () => null)),
    ...[
      "/reconnect",
      "/routines",
      "/memory",
      "/skills",
      "/chief-of-staff/settings",
      "/bots",
      "/artifacts",
      "/admin",
    ].map((path) => page(AuthedRoute, path, () => null)),
    botFrame.addChildren([
      createRoute({
        getParentRoute: () => botFrame,
        path: "/plugins",
        component: OpensBotSettings,
      }),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
