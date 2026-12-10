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
} from "@tanstack/react-router";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConversationView } from "@/components/channels/conversation-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import { SignInTool } from "@/lib/copilot/sign-in-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { botPath } from "./bots-api";

/**
 * A private sign-in in a conversation, as a page of its own for sign-in-take-over-layout.test.tsx to
 * bundle and load in a browser. The Bot (HubSpot) asked for a sign-in the server holds.
 *
 * `?state=taken` the request was taken over because the account signs in with Google (Heidi's);
 * `?state=refused` it is open, and the last login was refused; `?state=ended` it is no longer open.
 * The Computer panel beside the conversation is a stand-in that opens when asked to show the Bot's
 * screen, as the conversation's own route opens the real one. `?theme=dark` draws it dark.
 */
setCurrentOrganization("default");
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const state = params.get("state") ?? "taken";

const BOT = "hubspot-bot";
const SITE = "https://app-na2.hubspot.com";
const CALL = "call-sign-in";
const REFUSED =
  "The site still shows a password field, so the login was probably not accepted.";
/*
 * `?state=fresh` is W.build's Outlook sign-in (9 December): nothing refused yet, then a press the
 * server refuses, and from then on the request carries that refusal as its outcome.
 */
const FRESH_REFUSAL = REFUSED;
let pressed = false;
const request = {
  id: "request-1",
  botId: BOT,
  origin: SITE,
  reason: "To read your deals.",
  status: state === "taken" ? "taken_over" : "pending",
  method: null,
  outcome:
    state === "taken"
      ? "app-na2.hubspot.com signs you in with Google. Take over to finish signing in there."
      : state === "refused"
        ? REFUSED
        : null,
  threadId: "thread",
  toolCallId: CALL,
  controlRequestId: state === "taken" ? "control-1" : null,
  createdAt: "2026-12-08T16:18:00Z",
  expiresAt: "2026-12-08T16:33:00Z",
  resolvedAt: null,
  passwordManager: true,
  savedLogins: [],
};
const LIST = "/api/v2/organizations/default/people/me/sign-in-requests";

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  if (!path.startsWith("/api/")) return original(input, init);
  if (path === DEPLOYMENT_PATH)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      hostedSignIn: true,
    });
  if (path === ME_PATH)
    return meResponse({ user: { id: "usr_me", role: "member", name: "Me" } });
  if (path === botPath(BOT))
    return Response.json({ bot: { id: BOT, name: "HubSpot Bot", mine: true } });
  if (path === LIST)
    return Response.json({
      signInRequests: state === "ended" ? [] : [request],
      nextCursor: null,
    });
  if (path === `${LIST}/${request.id}/submit`) {
    pressed = true;
    return Response.json(
      {
        type: "https://open.bot/errors/conflict",
        title: "Conflict",
        status: 409,
        detail: REFUSED,
        code: "CONFLICT",
      },
      { status: 409, headers: { "content-type": "application/problem+json" } },
    );
  }
  if (path === `${LIST}/${request.id}` && method === "GET")
    return Response.json({
      signInRequest:
        state === "fresh" && pressed
          ? { ...request, outcome: FRESH_REFUSAL }
          : request,
    });
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

const SO_FAR: Message[] = [
  {
    id: "asked",
    role: "user",
    content: "Which deals closed in HubSpot this week?",
  },
  {
    id: "called",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: CALL,
        type: "function",
        function: {
          name: "computer_request_sign_in",
          arguments: JSON.stringify({
            site: SITE,
            reason: "To read your deals.",
          }),
        },
      },
    ],
  },
  // The server holds the call: its run stopped on the server's own wait (`WAITING_FOR_PERSON`).
  {
    id: "held",
    role: "tool",
    toolCallId: CALL,
    content: JSON.stringify({ waiting: true }),
  },
];

/** The conversation, and the Computer beside it, opened as the channel route opens it. */
function Conversation() {
  const [screen, setScreen] = useState(false);
  useOpenComputerOnRequest(BOT, () => setScreen(true));
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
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
      {screen ? (
        <aside
          aria-label="Computer"
          className="flex w-96 shrink-0 items-center justify-center border-border border-l bg-muted text-muted-foreground text-sm"
        >
          The Bot's screen
        </aside>
      ) : null}
    </div>
  );
}

queryClient.setDefaultOptions({ queries: { retry: false } });
const root = createRootRoute({ component: Outlet });
const shell = createRoute({
  id: "/_app",
  getParentRoute: () => root,
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <Outlet />
    </div>
  ),
});
const conversation = createRoute({
  getParentRoute: () => shell,
  path: "/",
  component: Conversation,
});
const botPage = createRoute({
  getParentRoute: () => shell,
  path: "/bot",
  component: () => <p>The Bot's own page</p>,
});
const router = createRouter({
  routeTree: root.addChildren([shell.addChildren([conversation, botPage])]),
  history: createBrowserHistory(),
});

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <SignInTool />
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
