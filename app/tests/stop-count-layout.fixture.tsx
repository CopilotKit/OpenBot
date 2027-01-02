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
import { PendingCardsElsewhere } from "@/components/approvals/inline-approval";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Approval, BotRequest } from "@/lib/api/generated/model";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * "Stop everything" asked of a Bot, three jobs named and one of them already finished, as a page of
 * its own for stop-count-layout.test.tsx to load in a real browser: the conversation as the person
 * sees it, the chat's step line for the call above the decision dock, from the app's own components.
 *
 *   /channel/conv-waiting   the call asked, its approval waiting in the dock
 *   /channel/conv-allowed   allowed once: the answered line and the card, from history (a reload)
 *   /channel/conv-nothing   asked again with nothing running: refused, no approval
 *
 * The server is this page's own fake, answering as the API does, with what the server writes for
 * this call: a preview and a count of the two jobs still going, never the three ids the Bot named.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

const ORG = "default";
queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign(ORG), true);
queryClient.setQueryData(requestKeys.served(ORG), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "team",
} satisfies DeploymentCapabilities);

const BOT = { id: "assistant", name: "General Assistant", seed: "assistant" };
const NOW = Date.now();
const at = (minutesAgo: number) =>
  new Date(NOW - minutesAgo * 60_000).toISOString();

const JOBS = [
  { taskId: "task-signup", title: "Review the signup flow", state: "at_work" },
  {
    taskId: "task-billing",
    title: "Check the billing emails",
    state: "at_work",
  },
  {
    taskId: "task-notes",
    title: "Write up the launch notes",
    state: "succeeded",
  },
] as const;
const RUNNING = JOBS.filter((job) => job.state === "at_work");

/** The Bot named all three. */
const ARGS = { tasks: JOBS.map((job) => job.taskId) };

/** The server's preview: the two still going, counted once each. */
const PREVIEW = {
  before: Object.fromEntries(RUNNING.map((job) => [job.taskId, "at_work"])),
  after: Object.fromEntries(RUNNING.map((job) => [job.taskId, "stopped"])),
  pins: { tasks: JOBS.map((job) => job.taskId).sort() },
  summary:
    "Stop 2 jobs in this conversation. Work they already finished stays done",
  count: 2,
  changes: RUNNING.map((job) => ({
    label: job.title,
    before: "Working",
    after: "Stopped",
  })),
};

/** What the tool answered once allowed: the two it stopped. */
const OUTPUT = {
  jobs: RUNNING.map((job) => ({
    taskId: job.taskId,
    title: job.title,
    conversationId: `c-${job.taskId}`,
    state: "stopped",
    outcome: "stopped",
  })),
  before: PREVIEW.before,
  after: PREVIEW.after,
  pins: PREVIEW.pins,
  summary:
    "Stopped 2 jobs in this conversation. Work they already finished stays done",
  changes: PREVIEW.changes,
};

type Stage = "waiting" | "allowed" | "nothing";
const CALL_OF: Record<Stage, string> = {
  waiting: "call-stop-waiting",
  allowed: "call-stop-allowed",
  nothing: "call-stop-nothing",
};
const RESULT_OF: Record<Stage, string | undefined> = {
  waiting: undefined,
  allowed: ranResult(OUTPUT),
  nothing: "Refused. Nothing was stopped: none of those jobs is still running.",
};

function approval(stage: "waiting" | "allowed"): Approval {
  const decided = stage === "allowed";
  return {
    id: `a-${stage}`,
    status: decided ? "completed" : "pending",
    decision: decided ? "allow_once" : null,
    result: null,
    createdAt: at(2),
    decidedAt: decided ? at(1) : null,
    consumedAt: decided ? at(1) : null,
    completedAt: decided ? at(1) : null,
    allowedDecisions: ["allow_once", "deny"],
    action: {
      botId: BOT.id,
      toolRef: "openbot-settings/stop_jobs",
      effect: "write",
      scope: "openbot-settings",
      threadId: `t-${stage}`,
      toolCallId: CALL_OF[stage],
      args: ARGS,
      target: { change: PREVIEW },
      policy: {
        behaviour: "ask",
        source: "tool",
        reason: "This stops several jobs at once, so it asks you every time.",
      },
    },
  } as Approval;
}

const APPROVALS = [approval("waiting"), approval("allowed")];

function openRequest(waiting: Approval): BotRequest {
  return {
    id: `r-${waiting.id}`,
    version: 1,
    kind: "approval",
    state: "open",
    botId: BOT.id,
    askingBotId: BOT.id,
    conversationId: "conv-waiting",
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject: "Stop 2 jobs in this conversation",
    message: waiting.action.policy?.reason ?? null,
    options: [],
    raisedAt: at(2),
    updatedAt: at(2),
    expiresAt: null,
    interruptId: null,
    toolCallId: CALL_OF.waiting,
    responseSchema: null,
    source: { kind: "approval", id: waiting.id },
    job: null,
    later: null,
    receipt: null,
    allowedDecisions: ["allow_once", "deny"],
    approval: waiting,
  };
}
const OPEN: BotRequest[] = APPROVALS.filter(
  (one) => one.status === "pending",
).map(openRequest);

/** A job as the API's task read answers it. */
function apiTask(taskId: string, stage: string) {
  const job = JOBS.find((one) => one.taskId === taskId);
  const state =
    stage === "waiting"
      ? job?.state
      : job?.state === "at_work"
        ? "stopped"
        : job?.state;
  const stopped = state === "stopped";
  return {
    id: taskId,
    botId: BOT.id,
    conversationId: `c-${taskId}`,
    threadId: `t-${taskId}`,
    title: job?.title ?? taskId,
    why: null,
    origin: "delegated",
    suggestionId: null,
    sourceApp: null,
    sourceLink: null,
    originConversationId: "conv-main",
    agent: null,
    status:
      state === "succeeded"
        ? "ready_for_review"
        : stopped
          ? "failed"
          : "working",
    stopReason: null,
    failure: stopped ? "you stopped it" : null,
    failedAt: stopped ? at(1) : null,
    stoppedAt: stopped ? at(1) : null,
    workingSince: state === "at_work" ? at(5) : null,
    tryingAgainAt: null,
    lastActivityAt: at(1),
    next: null,
    jobState: state,
    runNumber: 1,
    successRecord: null,
    resolvedAt: null,
    createdAt: at(10),
    updatedAt: at(1),
  };
}

const API = `/api/v2/organizations/${ORG}`;
const stageOf = () =>
  (location.pathname.split("/").pop() ?? "").replace("conv-", "");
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
  if (path === `${API}/people/me/approvals`)
    return Response.json({ approvals: APPROVALS, nextCursor: null });
  if (path === `${API}/people/me/questions`)
    return Response.json({ questions: [], nextCursor: null });
  if (/\/people\/me\/conversations\/[^/]+\/approvals$/.test(path))
    return Response.json({ approvals: APPROVALS, nextCursor: null });
  if (path === `${API}/people/me/requests`) {
    // Only the waiting page has a request open: the others' was answered, or never asked.
    const open = stageOf() === "waiting" ? OPEN : [];
    const requests = url.searchParams.get("state") === "closed" ? [] : open;
    return Response.json({
      requests,
      counts: { open: open.length, later: 0 },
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
  const task = /\/tasks\/([^/]+)$/.exec(path);
  if (task?.[1] && JOBS.some((job) => job.taskId === task[1]))
    return Response.json({ task: apiTask(task[1], stageOf()) });
  if (path === `${API}/bots`)
    return Response.json({
      bots: [{ id: BOT.id, name: BOT.name }],
      nextCursor: null,
    });
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

/** The conversation as history replays it: asked, the call, and its answer where it has one. */
function messagesOf(stage: Stage): Message[] {
  const id = CALL_OF[stage];
  const result = RESULT_OF[stage];
  return [
    { id: `${id}-ask`, role: "user", content: "Stop everything." },
    {
      id: `${id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id,
          type: "function",
          function: {
            name: "mcp__openbot-settings__stop_jobs",
            arguments: JSON.stringify(ARGS),
          },
        },
      ],
    },
    ...(result === undefined
      ? []
      : [
          {
            id: `${id}-result`,
            role: "tool" as const,
            toolCallId: id,
            content: result,
          },
        ]),
  ];
}

function Conversation() {
  const { channelId } = conversationRoute.useParams();
  const stage = String(channelId).replace("conv-", "") as Stage;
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
        className="mx-auto min-h-0 w-full max-w-[896px] flex-1 overflow-y-auto px-3"
      >
        <PendingCardsElsewhere.Provider value={true}>
          <ChatTranscript
            messages={messagesOf(stage)}
            restoring={false}
            threadId={`t-${stage}`}
          />
        </PendingCardsElsewhere.Provider>
      </section>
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
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
