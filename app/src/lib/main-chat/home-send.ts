import { setConversationSkip } from "@/lib/approvals";
import type { AgentChannel } from "@/lib/channels/queries";
import { saveConversationModel } from "@/lib/models/mutations";
import type { ConversationModelInput } from "@/lib/models/queries";

/**
 * What the person picked on Home for a message, carried to the Bot's main chat before the message
 * runs there: a model picked by hand (the design carries an explicit model choice to the main chat),
 * and a choice about approvals. Nothing is saved while they are on the Bot's own defaults.
 *
 * The message itself is sent by the conversation's own screen, never by the server's headless send
 * (`lib/main-chat/new-subthread.ts` says why): left for a conversation just made
 * (`openWithMessage`), or for the box of one that was already there (`sendOnOpen`).
 */
export async function carryHomePicks(
  main: AgentChannel,
  picks: {
    pick?: ConversationModelInput | null;
    skipApprovals?: boolean | null;
  },
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (picks.skipApprovals !== undefined && picks.skipApprovals !== null)
    await setConversationSkip(main.threadId, picks.skipApprovals, signal);
  signal?.throwIfAborted();
  if (picks.pick && (picks.pick.model !== null || picks.pick.effort !== null))
    await saveConversationModel(main.id, picks.pick, signal);
}
