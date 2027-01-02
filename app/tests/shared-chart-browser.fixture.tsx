import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { GroupChat } from "@/components/channels/group-chat";
import { FollowRunContext } from "@/components/channels/use-shared-turn-streams";
import { GALLERY as CHARTS } from "@/components/gallery/charts";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { ActiveBotProvider } from "@/lib/copilot/active-bot";
import { GALLERY_COMPONENTS } from "@/lib/copilot/gallery-registry";
import { GalleryTools } from "@/lib/copilot/gallery-tools";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { AgUiFrameEvent } from "@/lib/live/run-reply";
import type { followRun, RunEnd } from "@/lib/live/run-stream";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  CHART_ARGS,
  CHART_CALL,
  CHART_DRAWN,
} from "./shared-chart-browser.data";

/**
 * A Bot's chart, for shared-chart-browser.test.tsx to bundle and load in a real browser, three ways:
 * `?screen=shared` (a shared conversation, as someone who didn't ask reads it), `?screen=group` (a
 * group) and `?screen=one` (a conversation of one, the look the other two must match). The shared and
 * group lines are read from the API the test plays. A line still running is followed through
 * `window.say(event)` and `window.endRun()`, which hand the page a run's events as its stream would.
 */
setCurrentOrganization("default");
// `import.meta.glob` is Vite's: the bundle finds no gallery modules unless it is handed them.
GALLERY_COMPONENTS.push(...CHARTS);

const screen = new URLSearchParams(location.search).get("screen") ?? "one";
if (new URLSearchParams(location.search).has("redesign")) {
  document.documentElement.dataset.redesign = "";
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
}

declare global {
  interface Window {
    say: (event: AgUiFrameEvent) => void;
    endRun: (why: RunEnd) => void;
    /** Whether the page follows a run, so `say` reaches it. */
    following: boolean;
    changeChartFinish: (finish: string) => void;
  }
}
window.say = () => {};
window.endRun = () => {};
window.following = false;
// The updated Bot list the app receives after a finish is saved.
window.changeChartFinish = (finish) => {
  queryClient.setQueryData(agentListQueryOptions().queryKey, (bots) =>
    bots?.map((bot) => (bot.id === "ada" ? { ...bot, finish } : bot)),
  );
};

/** The run a running line follows: whatever the test says next. */
const follow: typeof followRun = (input) => {
  window.say = input.onEvent;
  window.endRun = input.onEnd;
  window.following = true;
  return () => {
    window.following = false;
    window.say = () => {};
  };
};

const ONE: Message[] = [
  {
    id: "u1",
    role: "user",
    content: "@Ada can you show me a pretty chart",
  },
  {
    id: "a1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: CHART_CALL,
        type: "function",
        function: { name: "showBarChart", arguments: CHART_ARGS },
      },
    ],
  },
  {
    id: "t1",
    role: "tool",
    toolCallId: CHART_CALL,
    content: CHART_DRAWN,
  },
  { id: "a2", role: "assistant", content: "Here's a sample chart." },
];

function Screen() {
  if (screen === "one") return <ChatTranscript busy={false} messages={ONE} />;
  return (
    <FollowRunContext.Provider value={follow}>
      <GroupChat channelId="shared-chart" shared={screen === "shared"} />
    </FollowRunContext.Provider>
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <Screen />
    </div>
  ),
});
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <ActiveBotProvider>
          <GalleryTools />
          <TooltipProvider>
            <RouterProvider router={router as never} />
          </TooltipProvider>
        </ActiveBotProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
