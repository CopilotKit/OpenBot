import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { DELEGATE_TOOL } from "@openbot/shared/orchestration";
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
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import { ArtifactCommentTools } from "@/lib/copilot/artifact-comment-tools";
import { ArtifactTools } from "@/lib/copilot/artifact-tools";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  COMMENT_CASES,
  type CommentCase,
  commentTurn,
} from "./artifact-comment-tool-cards.data";
import { CASES, type Case, ME, turn } from "./artifact-tool-cards.data";

/**
 * A conversation in which a Bot made every artifact card there is, each in a turn of its own that
 * says which it is, as the conversation draws when it is opened again: the cards, the refusals, a
 * call its turn left behind, and last a call still on its way. Beside them, a task a Bot handed out
 * and a file it sent, the app's own cards, to compare against. For artifact-tool-cards-browser.test.tsx
 * to bundle and load in a real browser.
 */
const SHOWN: [string, Case][] = [
  ["Made", CASES.create],
  ["Edited", CASES.edit],
  ["Updated a deck", CASES.patch],
  ["Restored", CASES.restore],
  ["Renamed", CASES.rename],
  ["Pinned", CASES.pin],
  ["Unpinned", CASES.unpin],
  ["A page built with warnings", CASES.pageWarnings],
  ["Read", CASES.read],
  ["Found", CASES.list],
  ["Found nothing", CASES.listEmpty],
  ["Versions", CASES.versions],
  ["Shared with anyone", CASES.share],
  ["Shared with the organization", CASES.shareOrganization],
  ["Exported", CASES.export],
  ["Stale write", CASES.conflict],
  ["Edit found nothing", CASES.editNotFound],
  ["Edit found it twice", CASES.editTwice],
  ["Patch failed", CASES.patchFailed],
  ["Share declined", CASES.shareDeclined],
  ["Share blocked", CASES.shareBlocked],
  ["Rename not allowed", CASES.renameForbidden],
  ["Rename found nothing", CASES.renameNotFound],
  ["Pin not allowed", CASES.pinForbidden],
  ["Not found", CASES.notFound],
  ["Deleted", CASES.deleted],
  ["Delete nobody asked for", CASES.deleteUnattended],
  ["Delete not allowed", CASES.deleteForbidden],
  ["Duplicated", CASES.duplicate],
  ["Asked for access", CASES.accessAsked],
  ["Requests for access", CASES.requests],
  ["Turned a request down", CASES.requestDeclined],
  ["Cut off", { ...CASES.running, key: "cut-off" }],
];

/** The comment tool's writes, each in a turn of its own. */
const COMMENTED: [string, CommentCase][] = [
  ["Commented", COMMENT_CASES.started],
  ["Deleted a comment", COMMENT_CASES.deleted],
  ["Reopened a thread", COMMENT_CASES.reopened],
  ["Comment delete nobody asked for", COMMENT_CASES.deleteUnattended],
  ["Comment declined", COMMENT_CASES.declined],
];

/** A task the Bot handed out, finished: the app's own chat card, to compare with. */
const delegated: Message[] = [
  { id: "u-task", role: "user", content: "Compare: a task card" },
  {
    id: "a-task",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-task",
        type: "function",
        function: {
          name: DELEGATE_TOOL,
          arguments: JSON.stringify({ title: "Order seeds", brief: "Order." }),
        },
      },
    ],
  },
  {
    id: "r-task",
    role: "tool",
    toolCallId: "call-task",
    content: JSON.stringify({
      taskId: "task-done",
      channelId: "c-done",
      title: "Order heirloom tomato seeds from Fernhill Garden Supply",
    }),
  },
];

const messages: Message[] = [
  ...delegated,
  ...SHOWN.flatMap(([label, call], index) => turn([call], label, `${index}-`)),
  ...COMMENTED.flatMap(([label, call], index) =>
    commentTurn([call], label, `comment-${index}-`),
  ),
  ...turn([CASES.running], "Still making one", "last-"),
];

function Conversation() {
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <ChatTranscript busy messages={messages} restoring={false} />
    </div>
  );
}

const rootRoute = createRootRoute({ component: Conversation });
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

setCurrentOrganization("default");
queryClient.setQueryData(currentUserQueryOptions().queryKey, {
  id: "person-dana",
  email: ME.email,
  name: ME.name,
  role: "member",
  onboarding: null,
} as unknown as AuthenticatedUser);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <OrchestrationTools />
        <ArtifactTools />
        <ArtifactCommentTools />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
