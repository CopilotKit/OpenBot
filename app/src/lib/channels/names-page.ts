import { useInfiniteQuery } from "@tanstack/react-query";
import { useNamesThisPage } from "@/lib/came-from";
import { conversationTitle } from "./label";
import { channelListQueryOptions } from "./queries";

/**
 * Names a conversation's page for a Bot's page opened from it to say on its Back
 * (`lib/came-from.ts`): its title as the sidebar shows it. The title comes from the sidebar's list,
 * as the Delete question's does, because the conversation's own read carries only `name`, which for
 * a one-Bot conversation is its Bot's. Not in the list (yet), it is "Conversation".
 */
export function useNamesConversationPage(channelId: string): void {
  const title = useInfiniteQuery({
    ...channelListQueryOptions(),
    select: (data) => {
      const listed = data.pages
        .flatMap((page) => page.channels)
        .find((channel) => channel.id === channelId);
      return listed ? conversationTitle(listed) : "";
    },
  }).data;
  useNamesThisPage(title || "Conversation");
}
