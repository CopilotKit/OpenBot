import { CopilotKitProvider } from "@copilotkit/react-core/v2";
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
import { Composer } from "@/components/channels/composer/composer";
import { ComposerColumn } from "@/components/channels/conversation-columns";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { OrchestrationTools } from "@/lib/copilot/orchestration-tools";
import { deploymentKeys } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { heldHistory, history } from "./job-reports.data";

/** `?scene=held`: a job finished and another taken over (`heldHistory`); else the four jobs. */
const HELD_SCENE =
  new URLSearchParams(window.location.search).get("scene") === "held";

/**
 * A Bot's main chat in the new design in which it handed out four jobs (job-reports.data.ts), as it
 * is drawn when opened again: each report a reply of its own, a Stop's receipt and its outcome, and a
 * result that came back in part. For job-reports-browser.test.tsx to bundle and load in a real
 * browser; the jobs are read from the API the test answers.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";
queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(agentListQueryOptions().queryKey, [
  {
    id: "growth-analyst",
    name: "Growth Analyst",
    avatarSeed: "growth-analyst",
    finish: "ruby",
  },
] as never);

function Conversation() {
  return (
    <div
      className="bg-background text-foreground"
      data-slot="conversation"
      // The Bot's saved finish on the whole conversation, as the chat's view sets it.
      {...finishAttributes("growth-analyst", "ruby")}
      style={{ display: "flex", flexDirection: "column", height: "100dvh" }}
    >
      <div
        data-slot="conversation-transcript"
        style={{ flex: 1, minHeight: 0, position: "relative" }}
      >
        <ChatTranscript
          label="Messages"
          mainChat
          messages={HELD_SCENE ? heldHistory() : history()}
          restoring={false}
          threadId="t-main"
        />
      </div>
      <ComposerColumn>
        <Composer
          compact
          glass="conversation"
          onSubmit={async () => {}}
          takesPageTyping
        />
      </ComposerColumn>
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
