/**
 * THE BAR'S OPTIONS ON A CONVERSATION THAT ISN'T A MAIN CHAT, in the new design: Subthread options on a shared
 * conversation, a group, an older chat or a task's own conversation, as a subthread has them (./chat-menu.ts,
 * `barMenuKind`). The same rows as "All subthread options" on its row (app/subthread-options.tsx), each doing what it
 * does there (./run-chat-row.ts): People in this group or Add people, Files and links, Rename, Pin, Archive, Bot
 * settings, Global settings, and Leave group or Delete.
 *
 * A main chat's bar has its own (./use-main-chat.tsx), and so does a subthread opened as one; this is for every
 * conversation that would otherwise have none.
 */
import { router } from "expo-router";
import type { Conversation } from "../api/generated/model";
import { authClient } from "../auth";
import { queries } from "../queries";
import { opensAs, useSharedOffered } from "../shared-conversation/offered";
import { useSubthreadMenu } from "../subthreads/use-subthread-menu";
import { useLoad } from "../use-load";
import { backBotOf } from "./back-bot";
import { barMenuKind } from "./chat-menu";
import { ChatMenu } from "./heading";
import { backToBot, runChatRow } from "./run-chat-row";

/** Whether a conversation's bar draws this menu: in the new design, anything but a main chat. */
export function drawsConversationMenu(
  conversation: Conversation | undefined,
  redesign: boolean,
): conversation is Conversation {
  return (
    redesign &&
    conversation !== undefined &&
    conversation.botIds.length > 0 &&
    barMenuKind(conversation) !== "main"
  );
}

export function ConversationMenu({
  conversation,
  addPeople,
}: {
  conversation: Conversation;
  /** The server offers this person shared conversations, and this one can start one (one Bot, not a task's). */
  addPeople: boolean;
}) {
  const { data: session } = authClient.useSession();
  const signedIn = Boolean(session);
  const offered = useSharedOffered(signedIn);
  const deployment = useLoad(queries.deployment(), signedIn).data;
  const organizationId = useLoad(queries.organizations(), signedIn).data
    ?.currentId;
  const bots = useLoad(queries.bots(), signedIn).data;
  const kind = barMenuKind(conversation);
  const leadId = conversation.botIds[0] ?? "";
  // Where Back goes for this person (the one rule): a Bot of theirs, or none, never somebody else's.
  const back = backBotOf(conversation, bots);
  // Left or deleted, it is gone from under the person: a subthread goes back to its Bot, anything else to the list.
  const leave = () =>
    kind === "subthread" && back
      ? backToBot(conversation, back.id)
      : router.dismissTo("/");
  const own = useSubthreadMenu({
    conversation,
    leadId,
    enabled: kind !== "main",
    leave,
  });
  const opens = opensAs(conversation, offered);
  return (
    <ChatMenu
      kind={kind}
      botName={back?.name ?? null}
      addPeople={addPeople && opens === "one"}
      files={deployment?.conversationFiles === true}
      group={opens !== "one"}
      shared={opens === "shared"}
      {...(own.input ? { subthread: own.input } : {})}
      onPress={(row) =>
        runChatRow(row, {
          conversation,
          leadId: back?.id ?? leadId,
          runOwn: own.run,
          appUrl: deployment?.appUrl,
          organizationId,
          shared: opens === "shared",
        })
      }
    />
  );
}
