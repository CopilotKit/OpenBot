import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import {
  DELEGATE_TOOL,
  FOLLOW_UP_TOOL,
  WHICH_JOB_TOOL,
} from "@openbot/shared/orchestration";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { setUnconfirmedIn } from "@/components/channels/composer/unconfirmed";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { useWorkDockValue } from "@/lib/requests/drawn-once";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import {
  CONVERSATION,
  LEAD,
  PARTNERS,
  type Scene,
  TASK,
} from "./same-job.data";

/**
 * A Bot's main chat in the new design where the person's words met tasks already under way (Mike's
 * "same job or a new one"): the Bot asking which task they meant, a task the same message had already
 * started, one that checks an earlier one again, and corrections passed on to a running task. For
 * same-job-browser.test.tsx to bundle and load in a real browser; the requests, tasks and answers go
 * to the API the test answers. `?dock=off` draws it with no decision dock in charge; `?scene=` picks
 * which of the conversations (`Scene`) is drawn.
 */
const params = new URLSearchParams(location.search);
const scene = (params.get("scene") ?? "ask") as Scene;
const dockOn = params.get("dock") !== "off";

setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";
queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(requestKeys.served("default"), true);
queryClient.setQueryData(authKeys.currentUser(), {
  id: "sam",
  name: "Sam",
  email: "sam@example.com",
} as never);
queryClient.setQueryData(agentListQueryOptions().queryKey, [
  LEAD,
  ...PARTNERS,
] as never);

/** A turn: the person's words, the Bot's line and one call with its result. */
function turn(
  id: string,
  said: string,
  name: string,
  args: Record<string, unknown>,
  result: unknown,
): Message[] {
  return [
    { id: `u-${id}`, role: "user", content: said },
    {
      id: `a-${id}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: `call-${id}`,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    {
      id: `r-${id}`,
      role: "tool",
      toolCallId: `call-${id}`,
      content: JSON.stringify(result),
    },
  ];
}

const signup = TASK.signup;
const billing = TASK.billing;

function asked(
  questionId: string,
  words: string,
  action = "pass_on",
  tool: string = WHICH_JOB_TOOL,
) {
  return turn(
    questionId,
    words,
    tool,
    { question: "Which review is this for?", action },
    {
      questionId,
      question:
        action === "stop"
          ? "Which review should I stop?"
          : "Which review is this for?",
      action,
      words,
      reason: "several",
      candidates: [
        { ...signup, label: signup.title },
        { ...billing, label: billing.title },
      ],
      next: "Wait for the person to choose.",
    },
  );
}

const MESSAGES: Record<Scene, Message[]> = {
  /** Open: the Bot asks, and nothing changes until the person chooses. */
  ask: asked("q-open", "Include draft PRs too"),
  /** What came of each ask, as a reload draws it. */
  closed: [
    ...asked("q-sent", "Include draft PRs too"),
    // A saved call from before the name was prefixed must still draw its answer.
    ...asked("q-stopped", "Stop the review", "stop", "ask_which_job"),
    ...asked("q-moved", "Only the last week"),
    ...asked("q-cancelled", "Skip the bots' PRs"),
  ],
  /** A task the same message had started, and a new one that checks an earlier one again. */
  started: [
    ...turn(
      "again",
      "Review open pull requests on signup",
      DELEGATE_TOOL,
      { title: signup.title, brief: "Review the open pull requests." },
      { ...signup, alreadyStarted: true, next: "Nothing new started." },
    ),
    ...turn(
      "check",
      "Check the billing numbers again with today's data",
      DELEGATE_TOOL,
      { title: "Billing numbers, today", brief: "Check again." },
      {
        taskId: "task-today",
        channelId: "c-today",
        title: "Billing numbers, today",
        follows: billing,
        next: "It reports back here.",
      },
    ),
  ],
  /** Corrections passed on to running tasks, each as it reached the task. */
  followed: [
    ...turn(
      "step",
      "Also include the draft ones",
      FOLLOW_UP_TOOL,
      { taskId: signup.taskId, message: "Also include the draft ones" },
      {
        ...signup,
        message: "Also include the draft ones",
        delivery: "next_step",
        tookEffect: true,
        next: "It has it.",
      },
    ),
    ...turn(
      "wait",
      "Use the EU prices instead",
      FOLLOW_UP_TOOL,
      { taskId: billing.taskId, message: "Use the EU prices instead" },
      {
        ...billing,
        message: "Use the EU prices instead",
        delivery: "after_answer",
        waitsOn: {
          kind: "approval",
          id: "a-send",
          asks: "Send the billing summary to Finance",
        },
        withdrawn: 1,
        next: "It reads it after the person answers.",
      },
    ),
    ...turn(
      "turn",
      "And add a chart",
      FOLLOW_UP_TOOL,
      { taskId: signup.taskId, message: "And add a chart" },
      {
        ...signup,
        message: "And add a chart",
        delivery: "new_turn",
        next: "It starts now.",
      },
    ),
    ...turn(
      "twice",
      "And add a chart",
      FOLLOW_UP_TOOL,
      { taskId: signup.taskId, message: "And add a chart" },
      {
        ...signup,
        message: "And add a chart",
        alreadySent: true,
        next: "Nothing sent twice.",
      },
    ),
  ],
  /**
   * More for a task that had finished (R04): passed on to that task as its next run, so the call names
   * it, and the task is read at work again. No new task, and nothing refused.
   */
  finished: [
    ...turn(
      "review",
      "Review open pull requests on signup",
      DELEGATE_TOOL,
      { title: signup.title, brief: "Review the open pull requests." },
      { ...signup, next: "It reports back here." },
    ),
    ...turn(
      "more",
      "Also add a line on the flaky test",
      FOLLOW_UP_TOOL,
      { task: signup.taskId, message: "Also add a line on the flaky test" },
      {
        ...signup,
        message: "Also add a line on the flaky test",
        delivery: "new_turn",
        next: "It starts now.",
      },
    ),
  ],
  /** A correction waiting behind a message the server hasn't confirmed yet (R14). */
  correction: [
    { id: "u-first", role: "user", content: "Summarise the signup review" },
  ],
};

/** What the dock's reply sent, for the test to read: the words and the task it was for. */
declare global {
  interface Window {
    replies: { text: string; taskId: string | null }[];
  }
}
window.replies = [];

if (scene === "correction")
  setUnconfirmedIn(CONVERSATION, {
    id: "u-first",
    words: "Summarise the signup review",
  });

function Conversation() {
  const dock = useRequestDock({
    conversationId: CONVERSATION,
    botId: LEAD.id,
    botName: LEAD.name,
    savedFinishOf: () => null,
    active: dockOn,
    allWork: true,
    onReplyMessage: async (request, text) => {
      window.replies.push({ text, taskId: request.job?.taskId ?? null });
    },
  });
  const workDock = useWorkDockValue(dock);
  return (
    <ConversationProvider
      ask={null}
      conversationId={CONVERSATION}
      workDock={dockOn ? workDock : null}
    >
      <div
        className="flex h-svh flex-col bg-background text-foreground"
        data-slot="conversation"
      >
        <ChatTranscript
          busy={scene === "correction"}
          conversationId={CONVERSATION}
          messages={MESSAGES[scene]}
          {...(scene === "correction"
            ? {
                queued: [
                  {
                    id: "q-1",
                    text: "Actually, only the last week",
                    commandIds: [],
                    attachments: [],
                  },
                ],
              }
            : {})}
          restoring={false}
        />
        {dockOn ? (
          <div className="mx-auto w-full max-w-[896px] px-3 pb-3">
            {dock.dock}
          </div>
        ) : null}
      </div>
    </ConversationProvider>
  );
}

const rootRoute = createRootRoute({ component: Conversation });
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => null,
    }),
  ]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <OrchestrationTools />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
