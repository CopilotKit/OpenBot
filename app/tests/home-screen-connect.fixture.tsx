import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import {
  connectAppRefusal,
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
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
import { ConversationView } from "@/components/channels/conversation-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AppAccess } from "@/lib/app-access/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ConnectionsAppRoute } from "@/routes/_authed/_app/connections.$key";
import { ME_PATH, meResponse } from "./accounts-api";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import { answerAppsApi, type TodayServer } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessApprovalResponse,
  appAccessRequest,
  appAccessRequestsResponse,
  botAppPath,
  botAppResponse,
} from "./bot-grants-api";
import { botPath } from "./bots-api";
import {
  confirmationResponse,
  connectionPage,
  connectionsProblem,
  MY_CONNECTIONS_PATH,
  myConnectionPath,
  startResponse,
} from "./connections-api";
import { GUSTO_REFUSAL } from "./home-screen-connect-refusal";

/**
 * A conversation in which a Bot asked for an app nobody has turned on, for
 * home-screen-connect-browser.test.tsx to load as OpenBot opened from an iPhone's Home Screen.
 *
 * `?app=slack` signs in through the directory; `?app=gusto` is refused when it is turned on, with
 * the words the server says for an app this deployment can't connect. The server's state is the
 * test's, read through `window.__server()` and written through `window.__turnedOn()`, so it lasts
 * across the trip to the sign-in and back, as a server's does. `window.open` is the browser's own.
 */
type Server = { on: boolean; allowed: boolean };
type Page = Window & {
  __server: () => Promise<Server>;
  __turnedOn: () => Promise<void>;
};
const page = window as unknown as Page;
setCurrentOrganization("default");

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const gusto = params.get("app") === "gusto";
const APP = gusto ? "composio-gusto" : "composio-slack";
const TITLE = gusto ? "Gusto" : "Slack";
const BOT = "assistant";

const before: AppAccess = appAccess({
  key: APP,
  displayName: TITLE,
  connect: "consent",
  state: "disabled",
  unavailable: "absent",
  granted: false,
  requestKind: "enable",
});
const after: AppAccess = appAccess({
  key: APP,
  displayName: TITLE,
  connect: "consent",
  state: "not_connected",
});
const ready: AppAccess = appAccess({
  key: APP,
  displayName: TITLE,
  connect: "consent",
  state: "ready",
});

const server: TodayServer = {
  id: APP,
  title: TITLE,
  url: `composio://${gusto ? "gusto" : "slack"}`,
  provenance: "composio",
  authScheme: "OAUTH2",
  accountMode: "personal",
  ownerGrants: "any",
  tools: [
    {
      name: "SLACK_FETCH_CONVERSATION_HISTORY",
      description: "Read a channel's messages.",
      effect: "read",
      grantedTo: [BOT],
    },
  ],
};

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  const state = await page.__server();
  if (path === DEPLOYMENT_PATH)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: true,
      edition: "personal",
    });
  if (path === ME_PATH)
    return meResponse({ user: { id: "usr_me", role: "admin", name: "Me" } });
  if (path === botPath(BOT))
    return Response.json({ bot: { id: BOT, name: "Personal Assistant" } });
  if (path === botAppPath(BOT, APP))
    return botAppResponse(state.allowed ? ready : state.on ? after : before);
  if (path === `${botAppPath(BOT, APP)}/approve`) {
    if (gusto)
      return connectionsProblem(
        503,
        GUSTO_REFUSAL,
        "APP_DIRECTORY_UNAVAILABLE",
      );
    await page.__turnedOn();
    return appAccessApprovalResponse({
      request: appAccessRequest({
        kind: "enable",
        status: "approved",
        agentId: BOT,
      }),
      enabled: true,
      granted: (server.tools ?? []).map((tool) => `${APP}/${tool.name}`),
    });
  }
  if (path === myConnectionPath(APP, "connect"))
    return startResponse({ authorizationUrl: "https://slack.test/consent" });
  if (path === myConnectionPath(APP, "confirm"))
    return confirmationResponse(state.allowed);
  if (path.startsWith(MY_CONNECTIONS_PATH))
    return connectionPage(
      state.allowed
        ? [
            {
              serverId: APP,
              verified: true,
              verifiedAt: "2026-12-03T09:00:00.000Z",
              probe: null,
              checkable: false,
            },
          ]
        : [],
    );
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  const apps = answerAppsApi(input, init, {
    servers: state.on ? [server] : [],
    catalogue: [],
    composioConfigured: true,
    provider: "composio",
  });
  if (apps) return apps;
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

const SO_FAR: Message[] = [
  {
    id: "asked",
    role: "user",
    content: gusto
      ? "Give Cham the time-off role in Gusto."
      : "Summarize this thread: https://acme.slack.com/archives/C024BE91L/p1700000000000100",
  },
  {
    id: "called",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-1",
        type: "function",
        function: {
          name: SHOW_APP_ACCESS_TOOL,
          arguments: JSON.stringify({ app: APP }),
        },
      },
    ],
  },
  {
    id: "answered",
    role: "tool",
    toolCallId: "call-1",
    content: connectAppRefusal({
      serverId: APP,
      title: TITLE,
      message: `${TITLE} isn't connected yet.`,
      agentId: BOT,
      reason: "access",
      blocked: true,
    }),
  },
  {
    id: "said",
    role: "assistant",
    content: `I need ${TITLE} for that. Connect it and I'll carry on.`,
  },
];

queryClient.setDefaultOptions({ queries: { retry: false } });

const root = createRootRoute({ component: Outlet });
const authed = createRoute({
  id: "/_authed",
  getParentRoute: () => root,
  component: Outlet,
});
const app = createRoute({
  id: "/_app",
  getParentRoute: () => authed,
  component: Outlet,
});
const connections = createRoute({
  path: "/connections",
  getParentRoute: () => app,
  component: () => (
    <div className="min-h-svh bg-background text-foreground">
      <Outlet />
    </div>
  ),
});
const connectionsIndex = createRoute({
  path: "/",
  getParentRoute: () => connections,
  component: () => <p>Connections</p>,
});
const appPage = (
  ConnectionsAppRoute as unknown as { update: (options: unknown) => unknown }
).update({ id: "/$key", path: "/$key", getParentRoute: () => connections });
const conversation = createRoute({
  getParentRoute: () => app,
  path: "/",
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <ConversationView
        busy={false}
        channelId="channel-1"
        messages={SO_FAR}
        onStop={() => {}}
        onSubmit={async () => {}}
        pending={false}
        stoppable={false}
      />
    </div>
  ),
});
const router = createRouter({
  routeTree: root.addChildren([
    authed.addChildren([
      app.addChildren([
        conversation,
        connections.addChildren([connectionsIndex, appPage as never]),
      ]),
    ]),
  ]),
  history: createBrowserHistory(),
});

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
