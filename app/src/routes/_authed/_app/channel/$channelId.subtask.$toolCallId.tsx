import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Navigate,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { SubtaskPage, SubtaskView } from "@/components/channels/subtask-view";
import { agentQueryOptions } from "@/lib/agents/queries";
import { channelQueryOptions } from "@/lib/channels/queries";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /**
     * Set by a subtask's row: the subtask's page was opened from its conversation, so its Back goes
     * back there, and the browser's Back does the same.
     */
    subtaskFromConversation?: boolean;
  }
}

/**
 * One subtask, on an address of its own, in place of the conversation that started it: what the Bot
 * asked it, its thinking and steps as it works, and its answer (`SubtaskView`).
 *
 * A child of the conversation's route, so the conversation stays drawn under it (`ChannelChat`
 * keeps its run, its scroll and its message box) and Back finds it as it was. Opened from a
 * subtask's row, or from "See all"; an address pasted or reloaded opens it too, once the
 * conversation has drawn the call (`thread-subtasks.ts`).
 */
export const Route = createFileRoute(
  "/_authed/_app/channel/$channelId/subtask/$toolCallId",
)({
  /*
   * THE CONVERSATION'S ARRIVAL, SO THE CONVERSATION UNDER IT STAYS. The page is keyed by its leaf
   * route (`PageArrival`), and a key of its own remounted the whole conversation under the subtask:
   * its history read again, its scroll lost, and, while that read was out, the subtask it had handed
   * over gone, so the page went blank (found against OpenBot Cloud).
   */
  staticData: { arrival: "conversation" },
  component: SubtaskRoute,
});

function SubtaskRoute() {
  const { channelId, toolCallId } = Route.useParams();
  const navigate = Route.useNavigate();
  const router = useRouter();
  const fromConversation = useLocation({
    select: (location) => location.state.subtaskFromConversation === true,
  });
  const channel = useQuery(channelQueryOptions(channelId));
  const botId = channel.data?.agentIds[0];
  const bot = useQuery({
    ...agentQueryOptions(botId ?? ""),
    enabled: botId !== undefined,
  });
  // A conversation that can't be opened says so itself, under the page: it gives way to it.
  if (channel.error)
    return <Navigate params={{ channelId }} replace to="/channel/$channelId" />;
  return (
    <SubtaskPage
      conversation={channel.data?.name}
      onBack={() =>
        fromConversation
          ? router.history.back()
          : void navigate({
              params: { channelId },
              replace: true,
              search: (previous) => previous,
              to: "/channel/$channelId",
            })
      }
    >
      {channel.data ? (
        <SubtaskView
          botName={bot.data?.name ?? channel.data.name}
          channelId={channelId}
          key={toolCallId}
          parentThreadId={channel.data.threadId}
          toolCallId={toolCallId}
        />
      ) : null}
    </SubtaskPage>
  );
}
