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
import { getCarryOnConversationUrl } from "@/lib/api/generated/conversations/conversations";
import type { CarryOnConversationRequest } from "@/lib/api/generated/model";
import type { AppAccess } from "@/lib/app-access/queries";
import { VERIFIER_PATH } from "@/lib/auth/resume";
import { carryOnInConversation } from "@/lib/channels/mutations";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ConnectionsAppRoute } from "@/routes/_authed/_app/connections.$key";
import { Route as ConnectingRoute } from "@/routes/connecting";
import { ME_PATH, meResponse } from "./accounts-api";
import { DEPLOYMENT_PATH, deploymentResponse } from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import { answerAppsApi, type TodayServer } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
  botAppPath,
  botAppResponse,
} from "./bot-grants-api";
import { botPath } from "./bots-api";
import {
  authorizationStartResponse,
  authorizationsResponse,
  confirmationResponse,
  connectionPage,
  MY_CONNECTIONS_PATH,
  myConnectionPath,
  startResponse,
} from "./connections-api";

/**
 * A conversation in which a Bot asked for Slack, which the person hasn't connected, for
 * connect-return-browser.test.tsx to load in OpenBot Desktop's window or in a browser tab.
 *
 * The server's state is the test's, read through `window.__server()`, so it lasts across tabs and
 * the trip to the sign-in and back as a server's does. As on OpenBot Cloud, Slack's account is held
 * by the directory once the person allows it there (`finished`), and OpenBot records it only when it
 * is confirmed (`recorded`): the card reads the record, never the directory. Each confirm is counted
 * through `window.__confirmed()`, what the conversation is sent as the person is told to
 * `window.__asked()`, and the server being asked to carry the Bot on (carryOnConversation) to
 * `window.__carriedOn()`.
 *
 * Where each action is authorized on its own (`perAction`, Arcade with the verifier), nothing is
 * confirmed: the person's browser comes back to the verifier, which the test plays, and the window
 * asks the verifier to finish what that browser brought back. With Slack's account `connected`
 * already, what the verifier records is one action of it, Slack.SendMessage, authorized.
 */
type Server = {
  finished: boolean;
  recorded: boolean;
  perAction: boolean;
  connected: boolean;
};

/** The one action an account already connected authorizes on its own. */
const ACTION = "Slack.SendMessage";
type Page = Window & {
  __server: () => Promise<Server>;
  __confirmed: () => Promise<Server>;
  __asked: (text: string) => Promise<void>;
  __carriedOn: (request: CarryOnConversationRequest) => Promise<{
    started: boolean;
  }>;
};
const page = window as unknown as Page;
setCurrentOrganization("default");

const APP = "composio-slack";
const BOT = "assistant";
const CHANNEL = "channel-1";

const notConnected: AppAccess = appAccess({
  key: APP,
  displayName: "Slack",
  connect: "consent",
  state: "not_connected",
});
const ready: AppAccess = appAccess({
  key: APP,
  displayName: "Slack",
  connect: "consent",
  state: "ready",
});

const server: TodayServer = {
  id: APP,
  title: "Slack",
  url: "composio://slack",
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
  // The verifier answers as the server does, with redirects, which the test's route plays.
  if (path === VERIFIER_PATH) return original(input, init);
  if (path === myConnectionPath(APP, "confirm"))
    return confirmationResponse((await page.__confirmed()).recorded);
  if (path === getCarryOnConversationUrl("default", CHANNEL))
    return Response.json(
      await page.__carriedOn(JSON.parse(String(init?.body))),
      { status: 202 },
    );
  const state = await page.__server();
  if (path === DEPLOYMENT_PATH)
    return deploymentResponse({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: true,
      edition: "team",
    });
  if (path === ME_PATH)
    return meResponse({ user: { id: "usr_me", role: "admin", name: "Me" } });
  if (path === botPath(BOT))
    return Response.json({ bot: { id: BOT, name: "General Assistant" } });
  if (path === botAppPath(BOT, APP))
    return botAppResponse(state.recorded ? ready : notConnected);
  if (path === myConnectionPath(APP, "connect"))
    return startResponse({ authorizationUrl: "https://slack.test/consent" });
  if (state.connected && path.endsWith("/authorizations"))
    return authorizationsResponse([
      state.recorded
        ? {
            action: ACTION,
            state: "authorized",
            scopes: ["chat:write"],
            authorization: "held",
          }
        : { action: ACTION, state: "needs-consent", scopes: ["chat:write"] },
    ]);
  if (state.connected && path.endsWith("/authorize"))
    return authorizationStartResponse("https://slack.test/consent");
  if (path.startsWith(MY_CONNECTIONS_PATH))
    return connectionPage(
      state.recorded || state.connected
        ? [
            {
              serverId: APP,
              verified: true,
              verifiedAt: "2026-12-08T21:22:50.000Z",
              probe: null,
              checkable: false,
            },
          ]
        : [],
    );
  if (path === APP_ACCESS_REQUESTS_PATH) return appAccessRequestsResponse([]);
  const apps = answerAppsApi(input, init, {
    servers: [server],
    catalogue: [],
    composioConfigured: true,
    provider: state.perAction ? "arcade" : "composio",
    authorizesPerAction: state.perAction,
  });
  if (apps) return apps;
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

const SO_FAR: Message[] = [
  { id: "asked", role: "user", content: "Can you access slack" },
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
      title: "Slack",
      message: "Slack isn't connected yet.",
      agentId: BOT,
      reason: "access",
      blocked: true,
    }),
  },
  {
    id: "said",
    role: "assistant",
    content:
      "Not yet. The card above connects it and gives it to me in one step.",
  },
];

queryClient.setDefaultOptions({ queries: { retry: false } });

const ask = (text: string) => void page.__asked(text);
// As the conversation screen does (`resumeFromCards` in channel-chat.tsx).
const resume = (apps: string[], toolCallIds: string[]) =>
  carryOnInConversation(queryClient, {
    channelId: CHANNEL,
    botId: BOT,
    apps,
    toolCallIds,
  });

const root = createRootRoute({ component: Outlet });
const connecting = (
  ConnectingRoute as unknown as { update: (options: unknown) => unknown }
).update({
  id: "/connecting",
  path: "/connecting",
  getParentRoute: () => root,
});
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
      <ConversationProvider ask={ask} resume={resume}>
        <ConversationView
          busy={false}
          channelId={CHANNEL}
          messages={SO_FAR}
          onStop={() => {}}
          onSubmit={async () => {}}
          pending={false}
          stoppable={false}
        />
      </ConversationProvider>
    </div>
  ),
});
const router = createRouter({
  // The /connecting loader reads the sign-in design through the router's query client.
  context: { queryClient },
  routeTree: root.addChildren([
    connecting as never,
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
