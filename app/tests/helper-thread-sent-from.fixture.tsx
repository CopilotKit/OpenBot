import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { TURN_ORIGIN_ACTIVITY } from "@openbot/shared/turn-origin";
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
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  HELPER_ANSWER,
  HELPER_TASK,
  HELPER_TITLE,
} from "./helper-thread-sent-from.data";

/**
 * The thread of work a Bot handed out of the person's conversation with it, as it opens: the app's
 * own line for the task (which Bot sent it, and the way back to the conversation that asked), then
 * the Bot's answer. For helper-thread-sent-from.test.tsx to bundle and load in a real browser; the
 * task and the Bots are read from the API the test answers.
 */
const messages: Message[] = [
  {
    id: "turn-origin:task",
    role: "activity",
    activityType: TURN_ORIGIN_ACTIVITY,
    content: { kind: "task", title: HELPER_TITLE, taskId: HELPER_TASK },
  } as Message,
  { id: "answer", role: "assistant", content: HELPER_ANSWER },
];

function Conversation() {
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <ChatTranscript messages={messages} restoring={false} />
    </div>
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

// The person's organization, as the signed-in gate sets it before any screen draws.
setCurrentOrganization("default");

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
