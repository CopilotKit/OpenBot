import { ORGANIZATION_ID } from "./api";
import {
  createConversation,
  sendConversationMessage,
} from "./api/generated/conversations/conversations";
import { type HeldFile, holdFilesIn } from "./hold-files";
import { homeDestination } from "./home";
import { openMainChat, sendTagged } from "./main-chat/api";
import { sendScope } from "./main-chat/send-scope";

/**
 * Deliver a message written on Home to the picked Bot, and say which conversation it went to.
 *
 * Where the server serves main chats, it is the same message in the Bot's main chat with the person (opened, or started
 * on first use): sent there, with Bots tagged too, through the main chat's tagged send, which gives it to the main
 * chat's Bot to work with them (main-chat/api.ts `sendTagged`, a hand-off). Otherwise it goes to the conversation New chat opens with that Bot, and
 * tags aren't offered. The files picked on Home are held in the conversation it goes to, and go with it
 * (hold-files.ts).
 *
 * `id` is the message's own, made once per message on Home and kept until it is delivered, so a second tap, or a try
 * again after a dropped connection, is the same message rather than a second one (sendConversationMessage keeps the
 * caller's id). For the same reason a try again finds what an earlier try made: the subthread a tag started (by
 * `startKey`), the conversation New chat's way made (`made`), and the files already held (`onHeld`).
 */
export async function sendFromHome({
  botId,
  text,
  id,
  mainConversations,
  tagged = [],
  named = [],
  files = [],
  startKey,
  made,
  onMade,
  onHeld,
}: {
  botId: string;
  text: string;
  id: string;
  mainConversations: boolean;
  /** The Bots Home offers, by name: each tagged one goes in the words by its id (main-chat/api.ts `withBotTags`). */
  named?: readonly { id: string; name: string }[];
  /** The Bots tagged in the box, where main chats are served. */
  tagged?: readonly string[];
  files?: readonly HeldFile[];
  /** The key for starting the subthread a tag starts, kept while the Bot and its tags stay the same. */
  startKey?: string;
  /** The conversation an earlier try of this message made with this Bot, without main chats. */
  made?: string;
  onMade?: (conversationId: string) => void;
  onHeld?: (files: HeldFile[]) => void;
}): Promise<string> {
  let target: string;
  if (homeDestination({ mainConversations }) === "main") {
    const main = await openMainChat(botId);
    const scope = sendScope({ kind: "main", lead: botId }, tagged);
    if (scope)
      return sendTagged({
        scope,
        conversationId: main.id,
        members: main.botIds,
        text,
        id,
        files,
        named,
        ...(onHeld ? { onHeld } : {}),
        ...(startKey ? { startKey } : {}),
      });
    target = main.id;
  } else {
    target =
      made ??
      (await createConversation(ORGANIZATION_ID, { botIds: [botId] }))
        .conversation.id;
    onMade?.(target);
  }
  if (files.length) await holdFilesIn(target, files, onHeld);
  await sendConversationMessage(ORGANIZATION_ID, target, {
    id,
    text,
    botId,
  });
  return target;
}
