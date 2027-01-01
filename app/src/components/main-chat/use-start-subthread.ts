import { MutationObserver, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "@/components/ui/toast";
import { useMainChats } from "@/lib/deployment/queries";
import { failureToastType, loadFailureText } from "@/lib/load-failure";
import {
  createSubthreadMutationOptions,
  openMainChatNow,
} from "@/lib/main-chat/mutations";

/**
 * NEW SUBTHREAD: a subthread of the Bot's main chat, opened at once, as the design's New Subthread
 * starts one from the Bot's list. It is a real subthread: started from the main chat (its heading
 * reads "Back to {Bot}"), the person drives it, so Take over and Hand back work in it, and it is
 * listed under the main chat.
 *
 * Where OpenBot keeps no main chats (the switch off, or an older server), or with no Bot named (Home's
 * every-Bot list, where New chat asks which Bot first), it opens New chat as before.
 */
export function useStartSubthread() {
  const mainChats = useMainChats();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const start = async (botId: string | null | undefined): Promise<void> => {
    if (!mainChats || !botId) {
      await navigate(
        botId
          ? { to: "/channel/new", search: { agent: botId } }
          : { to: "/channel/new" },
      );
      return;
    }
    if (pending) return;
    setPending(true);
    try {
      const { channel: main } = await openMainChatNow(queryClient, botId);
      const subthread = await new MutationObserver(
        queryClient,
        createSubthreadMutationOptions(queryClient),
      ).mutate({ mainId: main.id });
      await navigate({
        params: { channelId: subthread.id },
        to: "/channel/$channelId",
      });
    } catch (caught) {
      toast.add({
        type: failureToastType(caught),
        description: loadFailureText(
          caught,
          caught instanceof Error
            ? caught.message
            : "Couldn't start a subthread.",
        ),
      });
    } finally {
      setPending(false);
    }
  };
  return { start, pending };
}
