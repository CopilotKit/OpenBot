import { MutationObserver, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { failedStart, startGroupWith } from "@/lib/channels/start";
import {
  addGroupBotMutationOptions,
  groupQueryOptions,
  sendGroupMessageMutationOptions,
} from "@/lib/groups";
import { createSubthreadMutationOptions } from "@/lib/main-chat/mutations";
import type { SendScope } from "@/lib/main-chat/send-scope";
import { newId } from "@/lib/new-id";
import { stopIfNeedsCard } from "@/lib/plan/queries";

/**
 * WHAT SEND DOES WITH TAGGED BOTS IN A MAIN CHAT AND ITS SUBTHREADS, as the line above the box said.
 *
 * - In a main chat, a message that tags Bots goes to the main chat's own Bot, which works with them
 *   (`hand-off`, lib/main-chat/send-scope.ts): the screen sends it as it sends any message (`false`),
 *   so the person stays, and the Bot hands the work out and reports back there.
 * - New Subthread, on purpose (`new-subthread`), starts a subthread with the tagged Bots, and goes
 *   there.
 * - In a subthread, it adds the Bots not there yet, then goes to every Bot it names.
 * - Otherwise it is an ordinary message, and the screen sends it as it always has (`false`).
 *
 * A subthread with more than one Bot is a group conversation, so it opens on the group's screen.
 */
export function useMainChatSend() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useCallback(
    async ({
      scope,
      conversationId,
      members,
      text,
    }: {
      scope: SendScope | null;
      /** The main chat, or the subthread, the message was typed in. */
      conversationId: string;
      /** The Bots already in it: not added again. */
      members: readonly string[];
      text: string;
    }): Promise<boolean> => {
      if (!scope || scope.action === "message" || scope.action === "hand-off")
        return false;
      // It runs Bots at once: while a plan stops that, the dialog says why and nothing is sent.
      if (stopIfNeedsCard()) return true;
      const messageId = newId();
      const send = (channelId: string) =>
        new MutationObserver(
          queryClient,
          sendGroupMessageMutationOptions(queryClient, channelId),
        )
          .mutate({
            id: messageId,
            text,
            // One Bot tagged answers alone; several answer in turn.
            agentId:
              scope.botIds.length === 1 ? (scope.botIds[0] ?? null) : null,
          })
          .then(() => undefined);
      const open = async (channelId: string) => {
        await queryClient.prefetchQuery(groupQueryOptions(channelId));
        await navigate({
          params: { channelId },
          to: "/group/$channelId",
          // A subthread that grew a Bot is the same conversation: no new entry in history.
          replace: scope.action === "add",
        });
      };
      if (scope.action === "new-subthread") {
        await startGroupWith({
          agentIds: [...scope.botIds],
          text,
          create: (botIds) =>
            new MutationObserver(
              queryClient,
              createSubthreadMutationOptions(queryClient),
            ).mutate({ mainId: conversationId, botIds }),
          send: (channelId) => send(channelId),
          ...failedStart(queryClient, messageId),
          open,
        });
        return true;
      }
      for (const botId of scope.botIds.filter((id) => !members.includes(id)))
        await new MutationObserver(
          queryClient,
          addGroupBotMutationOptions(queryClient, conversationId),
        ).mutate(botId);
      await send(conversationId);
      await open(conversationId);
      return true;
    },
    [navigate, queryClient],
  );
}
