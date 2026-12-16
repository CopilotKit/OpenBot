import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { connectAppRefusal } from "@openbot/shared/connect-prompt";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
} from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import { approvalInboxResponse } from "./approvals-api";
import {
  APP_SETUP_PATH,
  appSetupResponse,
  botAppPath,
  botAppResponse,
} from "./bot-grants-api";
import { botPath } from "./bots-api";
import { connectionPage, MY_CONNECTIONS_PATH } from "./connections-api";

/**
 * A routine's turn that met Fireflies' lost sign-in with nobody there, as a page of its own for
 * walk-away-notice-layout.test.tsx to bundle and load in a real browser: the transcript the app
 * draws. `?run=watched` draws the same turn as a run a person watched, with the card, for comparison.
 */

setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

const BOT = "notes-bot";
const FIREFLIES = "composio-fireflies";
export const WATCHED =
  new URLSearchParams(location.search).get("run") === "watched";

const lost = appAccess({
  key: FIREFLIES,
  displayName: "Fireflies",
  state: "reconnect",
  granted: true,
});

const refusal = `Refused. ${connectAppRefusal({
  serverId: FIREFLIES,
  title: "Fireflies",
  agentId: BOT,
  reason: "reconnect",
  at: "2026-12-12T07:00:00.000Z",
  ...(WATCHED
    ? {
        message:
          "Your Fireflies account needs you to sign in again, so this wasn't done. Reconnect it and ask again.",
      }
    : {
        blocked: true,
        carriedOn: true,
        message:
          "The person's Fireflies account needs reconnecting, and nobody is here to fix that while this run goes on, so this wasn't done.",
      }),
})}`;

const TURN: Message[] = [
  {
    id: "ask",
    role: "user",
    content:
      "Every morning, summarise yesterday's meetings and their action items.",
  },
  {
    id: "bot-1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "meetings-1",
        type: "function",
        function: {
          name: "FIREFLIES_LIST_MEETINGS",
          arguments: JSON.stringify({ since: "yesterday" }),
        },
      },
    ],
  },
  {
    id: "result-meetings-1",
    role: "tool",
    toolCallId: "meetings-1",
    content: JSON.stringify(refusal),
  },
  {
    id: "bot-2",
    role: "assistant",
    content:
      "I couldn't read yesterday's meetings: your Fireflies account needs reconnecting. Your calendar shows three meetings yesterday (Design review, Pipeline sync and the Acme renewal call), so once Fireflies is back I can pull their notes and action items.",
  },
];

const realFetch = window.fetch.bind(window);
window.fetch = (async (
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) => {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
    location.origin,
  );
  const path = url.pathname;
  const method = init?.method ?? "GET";
  const approvals = approvalInboxResponse(path, {
    enabled: false,
    requests: [],
    rules: [],
    teamRules: [],
    questions: [],
  });
  if (approvals) return approvals;
  if (path === DEPLOYMENT_PATH) return Response.json({ edition: "team" });
  if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
  if (path === ME_PATH)
    return meResponse({ user: { id: "usr_me", role: "member", name: "Me" } });
  if (path === botPath(BOT))
    return Response.json({ bot: { id: BOT, name: "Notes Bot", mine: true } });
  if (path === APP_SETUP_PATH) return appSetupResponse();
  if (
    (method === "GET" && path === botAppPath(BOT, FIREFLIES)) ||
    (method === "POST" && path === `${botAppPath(BOT, FIREFLIES)}/read`)
  )
    return botAppResponse(lost);
  if (path.startsWith(MY_CONNECTIONS_PATH)) return connectionPage([]);
  if (url.origin === location.origin)
    return Response.json({ error: "not served" }, { status: 404 });
  return realFetch(input, init);
}) as typeof fetch;

function Page() {
  return (
    <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
      <TooltipProvider>
        <main className="flex h-svh flex-col bg-background text-foreground">
          <ChatTranscript
            busy={false}
            messages={TURN}
            restoring={false}
            threadId="thread-1"
          />
        </main>
      </TooltipProvider>
    </CopilotKitProvider>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Page }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
