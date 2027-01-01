import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { TURN_ORIGIN_ACTIVITY } from "@openbot/shared/turn-origin";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Composer } from "@/components/channels/composer/composer";
import { useFindingHead } from "@/components/channels/finding-origin";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { checkInItemKeys } from "@/lib/check-in-items/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { type BotTask, taskKeys } from "@/lib/tasks/queries";
import { WatchedQueryClient } from "./watched-query-client";

/**
 * A worked finding's subthread in the new design (the prototype's `fix` scene), as a page of its own
 * for finding-subthread-layout.test.tsx to bundle and load in a browser: the app's own line for the
 * item a Bot found, as Work on it keeps it at the top of the subthread, then the Bot's answer, and the
 * message box under it all.
 */

const ITEM = "item_trial";
const TITLE = "Fix the trial length in the launch analysis";

/**
 * `?scene=failed`: the same subthread whose turn never named the finding and couldn't finish (staging,
 * E2E 277): nothing said in it, headed by the finding from its task's link, with Try again.
 * `?scene=refused`: the turn named the finding, then couldn't finish (the AI provider's 400, staging
 * E2E 297): the finding heads it as usual, and Couldn't finish, with Try again, sits over the box.
 */
const scene = new URLSearchParams(location.search).get("scene");
const failedScene = scene === "failed";
const refusedScene = scene === "refused";
/**
 * `?scene=itemfailed`: where the item became no task (task threads off, staging E2E 302): the turn
 * Work on it started named the finding and couldn't finish, and the server put the item back on the
 * lists with why (`workFailure`). Couldn't finish, with Try again, sits over the box, read from the
 * item.
 */
const itemFailedScene = scene === "itemfailed";

/**
 * `?scene=helper`: a helper's thread, as staging drew it (candidate 290): a task General Assistant
 * handed out of its main chat, run by its built-in agent, named OpenBot. It opens with the app's own
 * line for the task, drawn as the Bot's request "sent by General Assistant", then the Bot's answer.
 */
const helperScene = scene === "helper";
const HELPER_TASK = "task_doors";
const HELPER_TITLE = "Check tonight's doors time";
const helperSaid: Message[] = [
  {
    id: `turn-origin:${HELPER_TASK}`,
    role: "activity",
    activityType: TURN_ORIGIN_ACTIVITY,
    content: { kind: "task", title: HELPER_TITLE, taskId: HELPER_TASK },
  } as Message,
  {
    id: "answer",
    role: "assistant",
    content:
      "Doors open at 7:30 pm. The venue's page and its box office agree.",
  } as Message,
];

const said: Message[] = [
  {
    id: `turn-origin:${ITEM}`,
    role: "activity",
    activityType: TURN_ORIGIN_ACTIVITY,
    content: { kind: "item", itemId: ITEM, title: TITLE },
  } as Message,
  {
    id: "answer",
    role: "assistant",
    content:
      'I changed the trial length to "14-day trial" in the summary and in the pricing table, so the analysis now matches the pricing page and the launch email.\n\nNothing else in the document mentions it.',
  } as Message,
];
const messages: Message[] = helperScene
  ? helperSaid
  : failedScene
    ? []
    : itemFailedScene
      ? said.slice(0, 1)
      : said;
// The Bot answered, in the default scene; in the others its turn couldn't finish.
const ended = failedScene || refusedScene;
const refusal =
  "your AI provider refused the request: messages.0.content: text content blocks must be non-empty";

const queryClient = new WatchedQueryClient({
  defaultOptions: { queries: { retry: false } },
});
setCurrentOrganization("default");
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  bugReports: true,
});
queryClient.setQueryData(checkInItemKeys.detail(ITEM), {
  id: ITEM,
  botId: "ledger",
  checkInId: "check_in_1",
  title: TITLE,
  detail:
    'The launch analysis says "30-day trial" in its summary and in the pricing table. The pricing page and the launch email both say 14 days.',
  sourceApp: "Google Docs",
  sourceRef: null,
  sourceLink: null,
  status: itemFailedScene ? "open" : "started",
  pingId: null,
  deliveredAt: null,
  resolvedAt: null,
  createdAt: "2026-12-30T09:00:00.000Z",
  ...(itemFailedScene
    ? {
        conversationId: null,
        task: null,
        workFailure: {
          reason: "your AI provider refused the request: prompt is too long",
          at: "2026-12-30T09:05:00.000Z",
          conversationId: "sub_trial",
        },
      }
    : {}),
});
queryClient.setQueryData(agentListQueryOptions().queryKey, [
  {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    id: "ledger",
    name: "Ledger",
    title: "Finance",
    roleDescription: "Keeps the books.",
    avatarSeed: "ledger",
    finish: "gold",
    visibility: "private",
    endpoint: null,
    builtIn: false,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
  },
  {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    id: "general",
    name: "General Assistant",
    title: "Assistant",
    roleDescription: "Helps with anything.",
    avatarSeed: "general",
    finish: "sky",
    visibility: "private",
    endpoint: null,
    builtIn: false,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
  },
]);
// The helper's task, as getTask answers it: General Assistant's, run by its agent named OpenBot.
queryClient.setQueryData(taskKeys.one(HELPER_TASK), {
  id: HELPER_TASK,
  agentId: "general",
  channelId: "sub_doors",
  threadId: "thread-doors",
  title: HELPER_TITLE,
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originChannelId: "main_general",
  status: "ready_for_review",
  failure: null,
  failedAt: null,
  next: null,
  agent: { id: "bag_builtin", name: "OpenBot" },
  resolvedAt: null,
  createdAt: "2026-12-30T09:01:00.000Z",
  updatedAt: "2026-12-30T09:05:00.000Z",
} satisfies BotTask);
// Work on it's task, as the task list reads it: its conversation, its finding, and how its turn ended.
queryClient.setQueryData(
  taskKeys.list,
  itemFailedScene
    ? []
    : [
        {
          id: "task_trial",
          agentId: "ledger",
          channelId: "sub_trial",
          threadId: "thread-trial",
          title: TITLE,
          why: null,
          origin: "check_in",
          suggestionId: ITEM,
          sourceApp: "Google Docs",
          sourceLink: null,
          originChannelId: null,
          status: ended ? "failed" : "ready_for_review",
          failure: failedScene
            ? "the AI provider didn't answer in time"
            : refusedScene
              ? refusal
              : null,
          failedAt: ended ? "2026-12-30T09:05:00.000Z" : null,
          canTryAgain: true,
          next: null,
          resolvedAt: null,
          createdAt: "2026-12-30T09:01:00.000Z",
          updatedAt: "2026-12-30T09:05:00.000Z",
        } satisfies BotTask,
      ],
);
document.documentElement.dataset.redesign = "";

function Conversation() {
  // As the conversation heads a finding's subthread, and says its failure over the box (channel-chat.tsx).
  // The helper's conversation is its own, with no finding to head it.
  // (`tryAgain` is the failed turn's own row's Try again, where the page heard it fail: none here.)
  const { head, failure } = useFindingHead(
    helperScene ? "sub_doors" : "sub_trial",
    messages,
    true,
    false,
  );
  return (
    <div
      className="bg-background text-foreground"
      data-slot="conversation"
      {...(helperScene
        ? finishAttributes("general", "sky")
        : finishAttributes("ledger", "gold"))}
      style={{ display: "flex", flexDirection: "column", height: "100dvh" }}
    >
      <div
        data-slot="conversation-transcript"
        style={{ flex: 1, minHeight: 0, position: "relative" }}
      >
        <ChatTranscript
          label="Messages"
          messages={messages}
          restoring={false}
          threadId="thread-trial"
          {...(head ? { intro: head } : {})}
        />
      </div>
      <div className="mx-auto w-full max-w-3xl px-4 pb-4">
        {failure}
        <Composer onSubmit={async () => {}} takesPageTyping />
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  const route = createRootRoute({ component: Conversation });
  const router = createRouter({
    routeTree: route,
    history: createMemoryHistory({ initialEntries: ["/channel/sub_trial"] }),
  });
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl={`${location.origin}/api/copilotkit`}>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
