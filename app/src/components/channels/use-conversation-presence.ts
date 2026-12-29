import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { collaborationSettingQueryOptions } from "@/lib/artifacts/collaboration-settings/queries";
import { readAgainIfGone } from "@/lib/groups";
import {
  type ConversationPresent,
  joinConversation,
  leaveConversation,
} from "@/lib/groups-presence";
import { onSharedLive } from "@/lib/live/shared-live";

/** How often the page says it still has the conversation open. The server lets it go after 60 seconds. */
export const CONVERSATION_PRESENCE_MS = 20_000;

/**
 * Who has a shared conversation open, the person among them, while it is on screen.
 *
 * It says the person has it open as it opens, again every 20 seconds, and that they closed it as it
 * closes or the page goes away (pagehide). Each say answers the whole list; between, a presence frame
 * on the conversation events socket (`conversationPresence`) replaces it. While the organization has
 * presence turned off — the same switch as artifacts' — it says nothing and the list is empty.
 */
export function useConversationPresence(
  channelId: string,
  enabled: boolean,
): { present: ConversationPresent[] } {
  const setting = useQuery({
    ...collaborationSettingQueryOptions(),
    enabled,
  });
  const queryClient = useQueryClient();
  const on = enabled && setting.data?.presence === true;
  const [present, setPresent] = useState<ConversationPresent[]>([]);

  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    const say = async () => {
      const now = await joinConversation(channelId, controller.signal, (why) =>
        readAgainIfGone(queryClient, channelId, why),
      );
      if (now && !controller.signal.aborted) setPresent(now);
    };
    void say();
    const timer = window.setInterval(
      () => void say(),
      CONVERSATION_PRESENCE_MS,
    );
    const leave = () => void leaveConversation(channelId);
    window.addEventListener("pagehide", leave);
    const stopFrames = onSharedLive(channelId, (frame) => {
      if (frame.kind === "presence") setPresent(frame.present);
    });
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("pagehide", leave);
      stopFrames();
      leave();
      setPresent([]);
    };
  }, [channelId, on, queryClient]);

  return { present: on ? present : [] };
}
