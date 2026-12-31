import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { openMainChatMutationOptions } from "@/lib/main-chat/mutations";

/**
 * Hands words to a conversation's message box, to be sent once by the box's own Send when it opens:
 * the main chat's send-on-open (A3's `useSendOnOpen`, held in memory and used up when read).
 */
export type SendOnOpen = (conversationId: string, words: string) => void;

/**
 * GIVE A TASK, as the design does it: open the person's main chat with the Bot and send the words
 * there as their own message, through the box's own Send, so a refused or failed send keeps them in
 * the box with its usual retry. No call of its own: the task is what the Bot makes of the message.
 *
 * The plan panel mounts Give a task only once the main chat can send on open; wiring it is passing
 * that hook's hand-over here.
 */
export function useGiveTask(
  botId: string,
  sendOnOpen: SendOnOpen,
): (words: string) => Promise<void> {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { mutateAsync } = useMutation(openMainChatMutationOptions(queryClient));
  return useCallback(
    async (words: string) => {
      const chat = await mutateAsync(botId);
      sendOnOpen(chat.id, words);
      await navigate({
        params: { channelId: chat.id },
        to: "/channel/$channelId",
      });
    },
    [botId, mutateAsync, navigate, sendOnOpen],
  );
}
