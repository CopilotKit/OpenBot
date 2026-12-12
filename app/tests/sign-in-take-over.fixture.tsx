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
import { ComputerViewPanel } from "@/components/computer/computer-panel";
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
/*
 * `?state=back` is the way back from a take-over: the request starts at the login, and the server
 * here moves it as the real one does (passwords/service.ts): take-over to `taken_over`, back-to-form
 * to the step it was taken from with no outcome, and a login sent to `signed_in`. Each press is kept
 * on `window.signInPresses` for the test to read.
 */
const flow = state === "back";
const presses: string[] = [];
(window as unknown as { signInPresses: string[] }).signInPresses = presses;
const request: Record<string, unknown> = {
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
/** The server's refusal of a press the request's status doesn't allow. */
const conflict = () =>
  Response.json(
    {
      type: "https://open.bot/errors/conflict",
      title: "Conflict",
      status: 409,
      detail: "This sign-in request is no longer open.",
      code: "CONFLICT",
    },
    { status: 409, headers: { "content-type": "application/problem+json" } },
  );

/*
 * `?state=login` is Sam's (10 December, OpenBot Desktop): the login step, where "Take over to sign in" is pressed.
 * The Computer beside the conversation is the real one, and the Bot's computer answers as the server does: the
 * take-over asks for a person (`handBrowser`), a take of that request hands them the wheel, and handing it back
 * finishes the sign-in (`handedBack`).
 */
if (state === "login" || flow) request.status = "pending";
const COMPUTER = `/api/v2/organizations/default/computers/${BOT}`;
/** A 1x1 PNG: the picture the Computer draws until the live screen connects. */
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const since = new Date(0).toISOString();
let control: Record<string, unknown> = {
  holder: "bot",
  since,
  requested: false,
  transitioning: false,
  resumeSnapshotRequired: false,
  recoveryRequired: false,
  // What the request for a person said, which the screen says to whoever holds the wheel for it.
  reason: `Sign in to ${SITE}: To read your deals.`,
};
const signInControl = {
  id: "control-1",
  status: "waiting",
  reason: `Sign in to ${SITE}: To read your deals.`,
  source: "bot",
  createdAt: since,
  updatedAt: since,
};
if (state === "taken")
  control = { ...control, requested: true, request: signInControl };

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  if (!path.startsWith("/api/")) return original(input, init);
  if (path === `${LIST}/${request.id}/take-over` && method === "POST") {
    if (flow) presses.push("take-over");
    if (request.status !== "pending") return conflict();
    request.status = "taken_over";
    request.controlRequestId = "control-1";
    control = { ...control, requested: true, request: signInControl };
    return Response.json({ signInRequest: request });
  }
  if (path === COMPUTER) return Response.json({ botId: BOT, state: "ready" });
  if (path === `${COMPUTER}/screenshot`)
    return Response.json({
      base64: PIXEL,
      width: 1280,
      height: 800,
      capturedAt: since,
      url: `${SITE}/login`,
      title: "Log in | HubSpot",
    });
  if (path === `${COMPUTER}/control/take` && method === "POST") {
    control = {
      ...control,
      holder: "human",
      heldBy: "usr_me",
      requested: false,
      request: { ...signInControl, status: "taken" },
    };
    return Response.json(control);
  }
  if (path === `${COMPUTER}/control/release` && method === "POST") {
    control = {
      ...control,
      holder: "bot",
      heldBy: undefined,
      request: { ...signInControl, status: "completed" },
    };
    request.status = "signed_in";
    return Response.json(control);
  }
  if (path === `${COMPUTER}/control`) return Response.json(control);
  if (path === `${COMPUTER}/browser`)
    return Response.json({
      open: true,
      tabs: [
        {
          id: "tab-1",
          url: `${SITE}/login`,
          title: "Log in | HubSpot",
          active: true,
        },
      ],
      recorder: {
        connected: false,
        phase: "idle",
        actions: 0,
        narration: "external",
      },
      mine: true,
      recordingIsMine: false,
    });
  if (path === DEPLOYMENT_PATH)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      hostedSignIn: true,
      botComputers: true,
      signInBackToForm: true,
    });
  if (flow && method === "POST" && path.startsWith(`${LIST}/${request.id}/`)) {
    const action = path.slice(`${LIST}/${request.id}/`.length);
    presses.push(action);
    if (action === "back-to-form") {
      if (request.status !== "taken_over") return conflict();
      Object.assign(request, {
        status: "pending",
        controlRequestId: null,
        outcome: null,
      });
      // The server takes the browser back for the Bot (`endHandOver`): the sign-in is not finished by it.
      control = {
        ...control,
        holder: "bot",
        heldBy: undefined,
        requested: false,
        request: { ...signInControl, status: "completed" },
      };
    } else if (action === "submit") {
      if (request.status !== "pending") return conflict();
      Object.assign(request, {
        status: "signed_in",
        method: "typed",
        outcome: "Signed in to app-na2.hubspot.com.",
        resolvedAt: "2026-12-08T16:20:00Z",
      });
    } else return conflict();
    return Response.json({ signInRequest: { ...request } });
  }
  if (path === ME_PATH)
    return meResponse({ user: { id: "usr_me", role: "member", name: "Me" } });
  if (path === botPath(BOT))
    return Response.json({ bot: { id: BOT, name: "HubSpot Bot", mine: true } });
  if (path === LIST)
    return Response.json({
      // Only the requests still open, as the server lists them.
      signInRequests:
        state === "ended" || request.status === "signed_in"
          ? []
          : [{ ...request }],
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
          : { ...request },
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
  /*
   * The server holds the call: its run stopped on the server's own wait (`WAITING_FOR_PERSON`).
   * `?state=app`: the person's HubSpot app is connected, so the server asked nobody and pointed the
   * Bot at the app's action instead (NX-02, 11 December).
   */
  {
    id: "held",
    role: "tool",
    toolCallId: CALL,
    content: JSON.stringify(
      state === "app"
        ? {
            ok: false,
            refused: true,
            notPerformed: true,
            connectedApp: "HubSpot",
            reason:
              "Not asked: HubSpot is connected, and does this without a browser sign-in.",
          }
        : { waiting: true },
    ),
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
          className="w-96 shrink-0 overflow-y-auto border-border border-l"
        >
          <ComputerViewPanel agentId={BOT} name="HubSpot Bot" />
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
