import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { useSendOnOpen } from "@/components/channels/composer/send-on-open";
import { openMainChatMutationOptions } from "@/lib/main-chat/mutations";

/**
 * GIVE A TASK, as the design does it: open the person's main chat with the Bot and send the words
 * there as their own message, through the box's own Send (`sendOnOpen`), so a refused or failed send
 * keeps them in the box with its usual retry, a Bot still working queues them, and a box already
 * holding a draft keeps both for the person to send. No call of its own: the task is what the Bot
 * makes of the message.
 */
export function useGiveTask(botId: string): (words: string) => Promise<void> {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sendOnOpen = useSendOnOpen();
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
