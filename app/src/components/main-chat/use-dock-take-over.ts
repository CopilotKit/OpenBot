import { useQuery } from "@tanstack/react-query";
import type { BotRequest } from "@/lib/api/generated/model";
import type { AgentChannel } from "@/lib/channels/queries";
import { useMainChats } from "@/lib/deployment/queries";
import { offersTakeOver } from "@/lib/main-chat/driver";
import { useTakeOverWork } from "@/lib/main-chat/mutations";
import { subthreadsQueryOptions } from "@/lib/main-chat/queries";

/**
 * WHAT A BOT'S MAIN CHAT AND ITS SUBTHREADS GIVE THE DECISION DOCK (`useRequestDock`).
 *
 * - In a main chat the dock lists every request of the Bot's work, its subthreads' included
 *   (`allWork`): the main chat is where they are answered.
 * - Take over shows beside a request raised in a subthread its Bot drives (`offersTakeOver`), and
 *   takes that subthread over, the same as the locked message box does, then opens it.
 *
 * Nothing anywhere else: the options are empty off the redesign or outside a main chat and its
 * subthreads.
 */
export function useDockTakeOver(channel: AgentChannel): {
  allWork?: boolean;
  onTakeOver?: (request: BotRequest) => void;
  canTakeOver?: (request: BotRequest) => boolean;
} {
  const on = useMainChats();
  const main = on && channel.main === true;
  const subthread = on && Boolean(channel.originConversationId);
  const subthreads = useQuery({
    ...subthreadsQueryOptions(channel.id),
    enabled: main,
  }).data;
  const work = useTakeOverWork();
  if (!main && !subthread) return {};
  return {
    ...(main ? { allWork: true } : {}),
    canTakeOver: (request) =>
      offersTakeOver(request.conversationId, channel, subthreads ?? []),
    onTakeOver: (request) => {
      if (!request.conversationId) return;
      // A refusal is the server's: the subthread is read again (`rereadOnRefusal`) and the dock redraws.
      void work.takeOver(request.conversationId).catch(() => undefined);
    },
  };
}
