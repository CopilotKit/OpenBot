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
  useParams,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ConversationPrivacy } from "@/components/bot-admin/sharing/conversation-privacy";
import { BotProfileRoutePage } from "@/components/bot-profile/page";
import { ChannelAvatar } from "@/components/channels/avatar";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { GroupChat } from "@/components/channels/group-chat";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { CALLS } from "./settings-tool-cards-bot-sharing.calls";

/**
 * Bot Admin's sharing screens as a page of their own, for bot-admin-sharing-layout.test.tsx to
 * bundle and load in a browser: the Bot's real Overview page (where the sharing section is drawn
 * while Bot admin is offered, and as it is today while it isn't), a shared conversation as its
 * header and transcript draw it, and the two chat cards in a conversation's column. What the server
 * answers comes from the test's routes. Starts in `default`, as every test does.
 */
setCurrentOrganization("default");

function BotOverview() {
  const { agentId } = useParams({ strict: false }) as { agentId: string };
  return (
    <div className="flex min-h-svh flex-col bg-background">
      <BotProfileRoutePage agentId={agentId} />
    </div>
  );
}

/** A shared conversation: its header (name, private marker, people) and its transcript. */
function SharedConversation() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  const search = new URLSearchParams(location.search);
  // The Bots that share it, as `?sharers=Atlas,Courier` names them: Atlas alone by default.
  const sharers = (search.get("sharers") ?? "Atlas")
    .split(",")
    .map((name) => ({ id: name.toLowerCase(), name }));
  const audience =
    search.get("private") === "1"
      ? { private: true, shareable: true, sharedBy: [] }
      : { private: false, shareable: true, sharedBy: sharers };
  return (
    <div className="flex h-svh flex-col bg-background">
      <div
        className="@container/conversation-header sticky top-0 flex min-h-12 flex-row items-center gap-1.5 border-border border-b px-3 py-2"
        data-slot="conversation-header"
      >
        <ChannelAvatar participantIds={["atlas"]} size={22} />
        <span className="min-w-0 truncate text-sm tracking-tight">
          Q3 freight forecast
        </span>
        <ConversationPrivacy
          audience={audience}
          conversationId={channelId}
          starter={new URLSearchParams(location.search).get("starter") === "1"}
        />
        <GroupPeopleButton channelId={channelId} shared />
      </div>
      <GroupChat channelId={channelId} shared />
    </div>
  );
}

/** The calls `?calls=` names (a comma-separated list of ids), or every call. */
function messagesOf(): Message[] {
  const ids = new URLSearchParams(location.search).get("calls")?.split(",");
  return CALLS.filter((call) => !ids || ids.includes(call.id)).flatMap(
    (call): Message[] => [
      { id: `${call.id}-ask`, role: "user", content: call.ask },
      {
        id: `${call.id}-call`,
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: call.id,
            type: "function",
            function: {
              name: `mcp__openbot-settings__${call.tool}`,
              arguments: JSON.stringify(call.args),
            },
          },
        ],
      },
      ...(call.result === undefined
        ? []
        : [
            {
              id: `${call.id}-result`,
              role: "tool" as const,
              toolCallId: call.id,
              content: call.result,
            },
          ]),
    ],
  );
}

function Cards() {
  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <ChatTranscript busy={false} messages={messagesOf()} restoring={false} />
    </div>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const page = (path: string, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => rootRoute, path, component });

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    page("/bots/$agentId", BotOverview),
    page("/group/$channelId", SharedConversation),
    page("/cards", Cards),
    page("/", () => null),
  ]),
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
