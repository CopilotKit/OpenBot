import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  conversationAt,
  conversationAtPath,
} from "@/lib/channels/conversation-at";
import { showInChat } from "@/lib/channels/show-in-chat";
import { readableTurns, withOlderPage } from "@/lib/copilot/thread-messages";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ARTIFACT_CREATE_TOOL } from "../../shared/artifacts/tools";

/**
 * A long conversation opened at one of its messages, for conversation-at-browser.test.tsx to bundle
 * and load in a real browser: 600 messages stored, the newest 100 held as it opens, each older page
 * of 100 read as the transcript asks for it, after 250 ms. `?at=<message id>` is the message the
 * address names (`conversationAt`), opened as the app's own link opens it. `window.addReply()` has
 * the Bot answer at the end, as a reply arriving while the person reads. `?from=artifact` opens on
 * an artifact's Show in conversation instead, for a task's subthread (`TaskConversation`).
 * `?loaded` starts with all 600 held, as on return to a long conversation.
 * `window.revealMessage(id)` jumps within it using the same Show in chat action.
 */
setCurrentOrganization("default");

const search = new URLSearchParams(location.search);
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
const at = search.get("at");
const TOTAL = 600;
const PAGE = search.has("loaded") ? TOTAL : 100;
const DELAY_MS = 250;

const stored = readableTurns(
  Array.from({ length: TOTAL }, (_, index) =>
    index % 2 === 0
      ? {
          id: `m${index}`,
          role: "user",
          content: `Question ${index}: what changed in the numbers this week?`,
        }
      : {
          id: `m${index}`,
          role: "assistant",
          content:
            search.has("reports") && index % 8 === 1
              ? `Answer ${index}. This month's entries:\n\n${"- One invoice is still open.\n".repeat(22)}`
              : index % 7 === 1
                ? `Answer ${index}. Here is what I found.\n\n- Revenue is up 4% on last week.\n- Two invoices are still open.\n- The forecast holds.`
                : `Answer ${index}. The numbers held steady this week.`,
        },
  ),
).messages;

declare global {
  interface Window {
    revealMessage: (messageId: string) => void;
    olderReads: number;
    addReply: () => void;
    growReply: () => void;
  }
}
window.revealMessage = (messageId) => showInChat("long", { messageId });
window.olderReads = 0;
window.addReply = () => {};

function Conversation() {
  const [held, setHeld] = useState<Message[]>(() => stored.slice(-PAGE));
  const [reading, setReading] = useState(false);
  const [added, setAdded] = useState<Message[]>([]);
  useEffect(() => {
    window.growReply = () =>
      setAdded((now) =>
        now.map(
          (message) =>
            ({
              ...message,
              content: `${message.content}\n\n${"A new invoice was added to this page. ".repeat(18)}`,
            }) as Message,
        ),
      );
    window.addReply = () =>
      setAdded((now) => [
        ...now,
        {
          id: `new${now.length}`,
          role: "assistant",
          content: `A new answer ${now.length}. The invoices are paid.`,
        } as Message,
      ]);
  }, []);
  const more = held.length < stored.length;
  const load = () => {
    if (reading || !more) return;
    setReading(true);
    window.olderReads += 1;
    setTimeout(() => {
      setReading(false);
      setHeld((now) => {
        const from = Math.max(0, stored.length - now.length - PAGE);
        return withOlderPage(
          now,
          stored.slice(from, stored.length - now.length),
        );
      });
    }, DELAY_MS);
  };
  return (
    <ChatTranscript
      busy={false}
      mainChat={search.has("main")}
      conversationId="long"
      messages={[...held, ...added]}
      restoring={false}
      {...(more
        ? {
            older: {
              reading,
              failed: false,
              before: held[0]?.id ?? "",
              load,
            },
          }
        : {})}
    />
  );
}

/**
 * A TASK'S SUBTHREAD THAT MADE AN ARTIFACT, as the server stores it: the person's ask, the Bot's
 * message that only called the artifact tool (no words of its own, so no row named by its id), the
 * tool's result, and the Bot's reply. The artifact's source names that tool-calling message
 * (`ArtifactSource.messageId`), and its Show in conversation is the link `conversationAt` builds,
 * as the artifact viewer's is.
 *
 * `?kept=1`: the conversation opens on what was kept from the last time it was open, which ends
 * before the artifact was made, and its history arrives 400 ms later, as a conversation opened
 * again draws its kept copy while its history is read (`kept-transcripts.ts`).
 */
const TASK_ARTIFACT_MESSAGE = "msg_artifact_call";
const task = readableTurns([
  { id: "msg_ask", role: "user", content: "Write the launch note" },
  {
    id: TASK_ARTIFACT_MESSAGE,
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call_artifact",
        type: "function",
        function: {
          name: ARTIFACT_CREATE_TOOL,
          arguments: JSON.stringify({
            kind: "document",
            title: "Launch note",
            content: "# Launch note\n\nWhat ships.",
          }),
        },
      },
    ],
  },
  {
    id: "msg_artifact_result",
    role: "tool",
    toolCallId: "call_artifact",
    content: JSON.stringify({ artifactId: "art_launch", version: 1 }),
  },
  {
    id: "msg_reply",
    role: "assistant",
    content: "I've made the launch note as a document.",
  },
]).messages;

function TaskConversation() {
  const keptFirst = search.get("kept") === "1";
  const [kept, setKept] = useState(keptFirst);
  useEffect(() => {
    if (!kept) return;
    const timer = setTimeout(() => setKept(false), 400);
    return () => clearTimeout(timer);
  }, [kept]);
  return (
    <ChatTranscript
      busy={false}
      conversationId="task"
      kept={kept}
      messages={kept ? task.slice(0, 1) : task}
      restoring={false}
    />
  );
}

function ChatPage() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  return channelId === "task" ? <TaskConversation /> : <Conversation />;
}

function ArtifactPage() {
  return (
    <Link {...conversationAt("task", TASK_ARTIFACT_MESSAGE)}>
      Show in conversation
    </Link>
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <Outlet />
      <Toaster />
    </div>
  ),
});
const chatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/channel/$channelId",
  component: ChatPage,
});
const artifactRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/artifact",
  component: ArtifactPage,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([chatRoute, artifactRoute]),
  history: createMemoryHistory({
    initialEntries: [
      search.get("from") === "artifact"
        ? "/artifact"
        : conversationAtPath("long", at),
    ],
  }),
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
