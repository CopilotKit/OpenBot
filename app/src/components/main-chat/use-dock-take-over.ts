import { toast } from "@/components/ui/toast";
import type { BotRequest } from "@/lib/api/generated/model";
import type { AgentChannel } from "@/lib/channels/queries";
import { useMainChats } from "@/lib/deployment/queries";
import { failureToastType, failureWords } from "@/lib/load-failure";
import { offersTakeOver } from "@/lib/main-chat/driver";
import { useTakeOverWork } from "@/lib/main-chat/mutations";

/**
 * WHAT A BOT'S MAIN CHAT AND ITS SUBTHREADS GIVE THE DECISION DOCK (`useRequestDock`).
 *
 * - In a main chat the dock lists every request of the Bot's work, its subthreads' included
 *   (`allWork`): the main chat is where they are answered.
 * - In a subthread the dock lists only what its own Bot asks (`ownAsksOnly`): a question a Bot it
 *   handed work to raised through it is answered in the main chat's dock and the Inbox, never here, as
 *   the design keeps it out of Subthreads.
 * - Take over shows beside Later for a request raised in a subthread its Bot drives (`offersTakeOver`),
 *   as the design's dock has it, and takes that subthread over, the same write as the locked message
 *   box's Take over, then opens it.
 *
 * Who drives is read from the conversation the request was raised in, by its id (the dock reads it,
 * `raisedIn`), so the answer is the one the driver bar and the work item's menu give, kept live by the
 * socket. It is the same for a built-in Bot and for one connected over AG-UI: both raise their requests
 * in the same conversations, and Take over is the server's one move for both.
 *
 * Nothing anywhere else: the options are empty off the redesign or outside a main chat and its
 * subthreads.
 */
export function useDockTakeOver(channel: AgentChannel): {
  allWork?: boolean;
  ownAsksOnly?: boolean;
  onTakeOver?: (request: BotRequest) => unknown;
  canTakeOver?: (
    request: BotRequest,
    raisedIn: AgentChannel | undefined,
  ) => boolean;
} {
  const on = useMainChats();
  const main = on && channel.main === true;
  const subthread = on && Boolean(channel.originConversationId);
  const work = useTakeOverWork();
  if (!main && !subthread) return {};
  return {
    ...(main ? { allWork: true } : { ownAsksOnly: true }),
    canTakeOver: (request, raisedIn) =>
      offersTakeOver(
        request.conversationId,
        // This subthread's own screen reads it as the conversation it draws, until its read is in.
        raisedIn ?? channel,
        [],
      ),
    onTakeOver: (request) => {
      if (!request.conversationId) return;
      /*
       * A refusal is the server's, said in its words, as the work item's menu says it: the subthread
       * is read again meanwhile (`rereadOnRefusal`) and the dock redraws for who drives it now. The
       * dock's Take over is busy until this settles (request-dock.tsx, `SEND_SPOT`).
       */
      return work.takeOver(request.conversationId).catch((error: Error) =>
        toast.add({
          type: failureToastType(error),
          description: failureWords(error),
        }),
      );
    },
  };
}
