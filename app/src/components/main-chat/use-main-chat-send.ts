import { MutationObserver, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useCallback } from "react";
import { forgetUnsent } from "@/components/channels/composer/kept-first-message";
import type { keepWhileAddingBots } from "@/components/channels/composer/saved-draft";
import { toast } from "@/components/ui/toast";
import { failedStart, startGroupWith } from "@/lib/channels/start";
import { settleUnsent } from "@/lib/channels/unsent";
import {
  addGroupBotMutationOptions,
  groupQueryOptions,
  holdsMessage,
  sendGroupMessageMutationOptions,
} from "@/lib/groups";
import { failureToastType, failureWords } from "@/lib/load-failure";
import { createSubthreadMutationOptions } from "@/lib/main-chat/mutations";
import type { SendScope } from "@/lib/main-chat/send-scope";
import { newId } from "@/lib/new-id";
import {
  onOrganizationChange,
  organizationSignal,
} from "@/lib/organizations/current";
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
 *
 * A STEP THAT FAILS FAILS THE SEND, out loud: adding a Bot (refused, say, for an old one-Bot
 * conversation), or the message itself. The throw reaches the screen, which says the message wasn't
 * sent and offers Try again, with the words back in the box (channel-chat.tsx `onSubmit`). Try again
 * sends under the same `messageId`, and runs only the steps that did not happen: a Bot already added
 * for that message is not added again (`addedFor`). Once the message is sent, it is sent: opening the
 * conversation after is not the send, and its failure never hands the words back to be sent twice.
 */
const addedFor = new Map<string, Set<string>>();
onOrganizationChange(() => addedFor.clear());

export function useMainChatSend() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  return useCallback(
    async ({
      scope,
      conversationId,
      members,
      text,
      messageId = newId(),
      adding,
      starting,
    }: {
      scope: SendScope | null;
      /** The main chat, or the subthread, the message was typed in. */
      conversationId: string;
      /** The Bots already in it: not added again. */
      members: readonly string[];
      text: string;
      /** The id the message goes under: Try again's is the one it first went under. */
      messageId?: string;
      /** The box before its model or open question was checked. */
      adding?: ReturnType<typeof keepWhileAddingBots> | undefined;
      /** New Subthread owns its draft and the key of the conversation it is starting. */
      starting?: {
        signal: AbortSignal;
        key: string;
        opening: () => void;
        discarded: () => void;
      };
    }): Promise<boolean> => {
      if (!scope || scope.action === "message" || scope.action === "hand-off")
        return false;
      const visit = starting?.signal ?? adding?.visit ?? organizationSignal();
      if (visit.aborted) return true;
      // It runs Bots at once: while a plan stops that, the dialog says why and nothing is sent.
      if (stopIfNeedsCard()) return true;
      const send = (channelId: string) =>
        new MutationObserver(
          queryClient,
          sendGroupMessageMutationOptions(queryClient, channelId, visit),
        )
          .mutate({
            id: messageId,
            text,
            // One Bot tagged answers alone; several answer in turn.
            agentId:
              scope.botIds.length === 1 ? (scope.botIds[0] ?? null) : null,
          })
          .then(() => undefined);
      let here = true;
      const open = async (channelId: string) => {
        if (!here || visit.aborted) return;
        await queryClient.prefetchQuery(groupQueryOptions(channelId));
        if (!here || visit.aborted) return;
        starting?.opening();
        await navigate({
          params: { channelId },
          to: "/group/$channelId",
          // A subthread that grew a Bot is the same conversation: no new entry in history.
          replace: scope.action === "add",
        });
      };
      if (scope.action === "new-subthread") {
        const failed = failedStart(queryClient, messageId, visit);
        await startGroupWith({
          agentIds: [...scope.botIds],
          text,
          create: (botIds) =>
            new MutationObserver(
              queryClient,
              createSubthreadMutationOptions(queryClient, visit),
            ).mutate({
              mainId: conversationId,
              botIds,
              ...(starting ? { key: starting.key } : {}),
            }),
          send: (channelId) => send(channelId),
          arrived: failed.arrived,
          discard: async (channelId) => {
            await failed.discard(channelId);
            if (!visit.aborted) starting?.discarded();
          },
          open,
        });
        return true;
      }
      // Going elsewhere in the same organization lets the submitted message finish but
      // gives up opening it. A later visit to the same address is still a new visit.
      const leave = router.subscribe("onBeforeNavigate", ({ hrefChanged }) => {
        if (hrefChanged) here = false;
      });
      try {
        const added = addedFor.get(messageId) ?? new Set<string>();
        addedFor.set(messageId, added);
        for (const botId of scope.botIds.filter(
          (id) => !members.includes(id) && !added.has(id),
        )) {
          await new MutationObserver(
            queryClient,
            addGroupBotMutationOptions(queryClient, conversationId, visit),
          ).mutate(botId);
          if (visit.aborted) return true;
          added.add(botId);
        }
        adding?.release();
        try {
          await send(conversationId);
          // The server has it: the copy the box kept from the press goes (kept-first-message.ts).
          forgetUnsent(conversationId, messageId);
        } catch (error) {
          if (visit.aborted) return true;
          /*
           * THE REQUEST CARRYING THE MESSAGE WENT, SO ITS FAILURE IS SETTLED BY THE MESSAGE'S ID, as a
           * lost first send's is (`failedStart`) and the next page's put-back is (`takeBackDelivered`).
           * The server may have taken it and the answer been lost on the way back: said as not sent, its
           * Try again sent it a second time. The conversation holds it: it was sent, nothing is said and
           * the words stay out of the box. It doesn't, or can't be read: not sent, with Try again under
           * this id, the words kept.
           */
          const unsent = await settleUnsent(error, () =>
            holdsMessage(conversationId, messageId, visit),
          );
          if (visit.aborted) return true;
          if (unsent) throw error;
          // The conversation holds it: sent, and its copy goes.
          forgetUnsent(conversationId, messageId);
        }
        if (visit.aborted) return true;
        addedFor.delete(messageId);
        await open(conversationId).catch((error: unknown) => {
          if (visit.aborted) return;
          // Sent: the words are not handed back. Said, so the person knows to open it themselves.
          const failed =
            error instanceof Error ? error : new Error(String(error));
          toast.add({
            type: failureToastType(failed),
            description: failureWords(failed),
          });
        });
        return true;
      } finally {
        leave();
      }
    },
    [navigate, queryClient, router],
  );
}
