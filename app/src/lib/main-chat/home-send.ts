import type { QueryClient } from "@tanstack/react-query";
import { sendConversationMessage } from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { setConversationSkip } from "@/lib/approvals";
import type { AgentChannel } from "@/lib/channels/queries";
import { uploadAttachment } from "@/lib/channels/upload";
import { drawnCardsHeaders } from "@/lib/copilot/drawn-cards";
import { saveConversationModel } from "@/lib/models/mutations";
import type { ConversationModelInput } from "@/lib/models/queries";

/**
 * What the person picked on Home for a message, carried to the Bot's main chat before the message
 * runs there: a model picked by hand (the design carries an explicit model choice to the main chat),
 * and a choice about approvals. Nothing is saved while they are on the Bot's own defaults.
 */
export async function carryHomePicks(
  main: AgentChannel,
  picks: {
    pick?: ConversationModelInput | null;
    skipApprovals?: boolean | null;
  },
): Promise<void> {
  if (picks.skipApprovals !== undefined && picks.skipApprovals !== null)
    await setConversationSkip(main.threadId, picks.skipApprovals);
  if (picks.pick && (picks.pick.model !== null || picks.pick.effort !== null))
    await saveConversationModel(main.id, picks.pick);
}

/**
 * SEND A MESSAGE WRITTEN ON HOME INTO THE BOT'S MAIN CHAT, as OpenBot Mobile's Home does
 * (mobile/src/home-send.ts) and the design's `sendFromHome`: the person's one conversation with that
 * Bot, already opened (`openMainChatNow`).
 *
 * 1. What the person picked on Home goes with it (`carryHomePicks`).
 * 2. Files held in Home's box are held for the next message in the main chat (uploaded with no
 *    upload group), and the server sends them with it (`attachmentsSentWithMessage`).
 * 3. The message goes by `sendConversationMessage`, and the server runs the Bot's turn; the main
 *    chat's screen follows that run (channel-chat.tsx `serverRunsHere`). Its id is the caller's own,
 *    made once per message, so a second press or a retry is the same message, not a second one.
 */
export async function sendToMainChat(
  queryClient: QueryClient,
  main: AgentChannel,
  input: {
    botId: string;
    text: string;
    /** The message's own id, made once per message on Home. */
    id: string;
    /** Files Home's box held for this message, not uploaded yet. */
    files?: readonly File[];
    pick?: ConversationModelInput | null;
    skipApprovals?: boolean | null;
  },
): Promise<void> {
  await carryHomePicks(main, input);
  for (const file of input.files ?? [])
    await uploadAttachment({
      channelId: main.id,
      file,
      // No group: held for the next message in the main chat, which is this one.
      fallback: `'${file.name}' couldn't be uploaded. Try again.`,
    });
  await sendConversationMessage(
    organizationId(),
    main.id,
    { id: input.id, text: input.text, botId: input.botId },
    { "Idempotency-Key": idempotencyKey() },
    {
      fallback: "Couldn't send your message. Try again.",
      // The cards this app draws, for the turn the server starts (lib/copilot/drawn-cards.ts).
      headers: drawnCardsHeaders(queryClient),
    },
  );
}
