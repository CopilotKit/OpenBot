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
import { createRoot } from "react-dom/client";
import { ConversationView } from "@/components/channels/conversation-view";
import { PageShell } from "@/components/layout/page-shell";
import { SignInForm } from "@/components/passwords/sign-in-form";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SignInTool } from "@/lib/copilot/sign-in-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { DEPLOYMENT_PATH } from "./admin-settings-api";
import { botPath } from "./bots-api";

/**
 * The step a site asks for after the password, as a page of its own for sign-in-steps-layout.test.tsx
 * to bundle and load in a browser. LinkedIn took Atai's password and emailed a code (1.2.14); other
 * sites email a sign-in link or wait for an approval on the phone.
 *
 * `?step=` code-email, code-sms, code-app, code (no channel said), link, approve, other (a kind this
 * app doesn't know). `?view=chat` the card in a conversation, whose button opens the form in a dialog;
 * `?view=page` the form on its own page, where a link sent to Slack or a phone lands. `?theme=dark`.
 *
 * The server stand-in: a pasted link on the site signs in; an approval is signed in on the second look.
 * Every POST is kept on `window.posted` for the test to read.
 */
setCurrentOrganization("default");
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const step = params.get("step") ?? "code-email";
const view = params.get("view") ?? "chat";

const BOT = "linkedin-bot";
const SITE = "https://www.linkedin.com";
const CALL = "call-sign-in";
const CHALLENGES: Record<string, { kind: string; channel: string | null }> = {
  "code-email": { kind: "code", channel: "email" },
  "code-sms": { kind: "code", channel: "sms" },
  "code-app": { kind: "code", channel: "app" },
  code: { kind: "code", channel: null },
  link: { kind: "link", channel: "email" },
  approve: { kind: "approve", channel: "app" },
  other: { kind: "security_key", channel: null },
};
const request = {
  id: "request-1",
  botId: BOT,
  origin: SITE,
  reason: "To read your messages.",
  status: step.startsWith("code") ? "code_required" : "approval_required",
  method: "typed",
  outcome: null as string | null,
  threadId: "thread",
  toolCallId: CALL,
  controlRequestId: null,
  createdAt: "2026-12-09T16:18:00Z",
  expiresAt: "2026-12-09T16:33:00Z",
  resolvedAt: null,
  fillingUntil: null,
  passwordManager: true,
  savedLogins: [],
  challenge: (CHALLENGES[step] ?? null) as {
    kind: string;
    channel: string | null;
  } | null,
};
const LIST = "/api/v2/organizations/default/people/me/sign-in-requests";

const posted: { path: string; body: unknown }[] = [];
(window as unknown as { posted: typeof posted }).posted = posted;
let looks = 0;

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
    return Response.json({
      bot: { id: BOT, name: "LinkedIn Bot", mine: true },
    });
  if (path === LIST)
    return Response.json({ signInRequests: [request], nextCursor: null });
  if (path === `${LIST}/${request.id}/check` && method === "POST") {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    posted.push({ path, body });
    looks += 1;
    const link = typeof body.link === "string" ? body.link : null;
    if (link?.startsWith(`${SITE}/`) || (!link && looks >= 2)) {
      request.status = "signed_in";
      request.outcome = `Signed in to ${SITE}.`;
      request.challenge = null;
    }
    return Response.json({ signInRequest: request });
  }
  if (path === `${LIST}/${request.id}` && method === "GET")
    return Response.json({ signInRequest: request });
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

const SO_FAR: Message[] = [
  { id: "asked", role: "user", content: "Any new LinkedIn messages?" },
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
          arguments: JSON.stringify({ site: SITE, reason: request.reason }),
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

function Conversation() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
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
  );
}

/** As the `/sign-in/$requestId` route draws it. */
function OwnPage() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <PageShell title={`Sign in to ${SITE}`} description={request.reason}>
        <SignInForm requestId={request.id} />
      </PageShell>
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
const home = createRoute({
  getParentRoute: () => shell,
  path: "/",
  component: view === "page" ? OwnPage : Conversation,
});
const router = createRouter({
  routeTree: root.addChildren([shell.addChildren([home])]),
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
