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
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Approval, BotRequest } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";

/**
 * Two approvals waiting in a Bot's conversation, as a page of their own for
 * approval-title-once-layout.test.tsx to load in a real browser: stopping two jobs at once, and
 * setting up checks across Bots, each in the decision dock above the message box, with the preview
 * the server writes for it. /channel/conv-stop holds the first, /channel/conv-checks the second. The
 * server is this page's own fake, answering as the API does (api/openapi/requests.yaml).
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

const ORG = "default";
queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign(ORG), true);
queryClient.setQueryData(requestKeys.served(ORG), true);

const BOT = { id: "assistant", name: "General Assistant", seed: "assistant" };
const NOW = Date.now();
const at = (minutesAgo: number) =>
  new Date(NOW - minutesAgo * 60_000).toISOString();

function approval(
  id: string,
  tool: string,
  args: Record<string, unknown>,
  change: Record<string, unknown>,
  reason: string,
): Approval {
  return {
    id,
    status: "pending",
    decision: null,
    result: null,
    createdAt: at(2),
    decidedAt: null,
    consumedAt: null,
    completedAt: null,
    allowedDecisions: ["allow_once", "deny"],
    action: {
      botId: BOT.id,
      toolRef: `openbot-settings/${tool}`,
      effect: "write",
      scope: "openbot-settings",
      threadId: "t-main",
      args,
      target: { change },
      policy: { behaviour: "ask", source: "tool", reason },
    },
  };
}

function request(
  conversationId: string,
  subject: string,
  waiting: Approval,
): BotRequest {
  return {
    id: `r-${waiting.id}`,
    version: 1,
    kind: "approval",
    state: "open",
    botId: BOT.id,
    askingBotId: BOT.id,
    conversationId,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject,
    message: waiting.action.policy?.reason ?? null,
    options: [],
    raisedAt: at(2),
    updatedAt: at(2),
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "approval", id: waiting.id },
    job: null,
    later: null,
    receipt: null,
    allowedDecisions: ["allow_once", "deny"],
    approval: waiting,
  };
}

/** Stop everything: the server's preview for two jobs. */
const STOP_ALL = request(
  "conv-stop",
  "Stop 2 jobs in this conversation",
  approval(
    "a-stop-all",
    "stop_jobs",
    { tasks: ["task-signup", "task-billing"] },
    {
      before: { "task-signup": "at_work", "task-billing": "at_work" },
      after: { "task-signup": "stopped", "task-billing": "stopped" },
      pins: { tasks: ["task-billing", "task-signup"] },
      summary:
        "Stop 2 jobs in this conversation. Work they already finished stays done",
      changes: [
        {
          label: "Review the signup flow",
          before: "Working",
          after: "Stopped",
        },
        {
          label: "Check the billing emails",
          before: "Working",
          after: "Stopped",
        },
      ],
    },
    "This stops several jobs at once, so it asks you every time.",
  ),
);

/** Setting up checks across Bots: the server's preview. */
const CHECKS_SET_UP = request(
  "conv-checks",
  "Set up your checks across Bots",
  approval(
    "a-checks-set-up",
    "manage_chief_of_staff",
    { action: "set_up" },
    {
      before: { setUp: false, hasLooked: false },
      after: { setUp: true, intervalMinutes: 60, coverage: [] },
      summary:
        "Set up your checks across Bots: a new Bot of yours that hears from 2 of your Bots and can ask each of them what they found. The first look runs now, and what needs you comes to your Inbox.",
      changes: [
        { label: "Covers", before: null, after: "Scout, Launch Lead" },
        { label: "How often", before: null, after: "Every hour" },
      ],
      affected: "Only you. It is private to you.",
    },
    "Changes to your checks across Bots ask you first.",
  ),
);

const OPEN: BotRequest[] = [STOP_ALL, CHECKS_SET_UP];

const API = `/api/v2/organizations/${ORG}`;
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
  if (url.origin !== location.origin) return realFetch(input, init);
  const path = url.pathname;
  if (path === `${API}/people/me/requests`) {
    const requests = url.searchParams.get("state") === "closed" ? [] : OPEN;
    return Response.json({
      requests,
      counts: { open: OPEN.length, later: 0 },
      nextCursor: null,
    });
  }
  if (path.startsWith(`${API}/people/me/requests/`)) {
    const id = decodeURIComponent(path.split("/").pop() ?? "");
    const found = OPEN.find((one) => one.id === id);
    return found
      ? Response.json(found)
      : Response.json({ detail: "Not found." }, { status: 404 });
  }
  if (path === `${API}/bots`)
    return Response.json({
      bots: [{ id: BOT.id, name: BOT.name }],
      nextCursor: null,
    });
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

function Conversation() {
  const { channelId } = conversationRoute.useParams();
  const dock = useRequestDock({
    conversationId: channelId,
    botId: BOT.id,
    botName: BOT.name,
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  return (
    <div
      className="flex h-svh flex-col bg-background text-foreground"
      data-slot="conversation"
      {...finishAttributes(BOT.seed, null)}
    >
      <section
        aria-label={`Chat with ${BOT.name}`}
        className="min-h-0 flex-1"
      />
      <div className="mx-auto w-full max-w-[896px] px-3 pb-3">
        {dock.dock}
        <div
          className="h-[54px] rounded-composer border border-border"
          data-slot="composer-stand-in"
        />
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const conversationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/channel/$channelId",
  component: Conversation,
});
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([conversationRoute]),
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
