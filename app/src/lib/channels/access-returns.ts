import {
  type QueryClient,
  type QueryKey,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { groupKeys } from "@/lib/groups";
import { mainChatKeys } from "@/lib/main-chat/queries";
import { channelKeys } from "./queries";

/**
 * BACK IN, THE OPEN PAGE COMES BACK BY ITSELF. A person taken out of a conversation sees "You no longer
 * have access" (access-lost.tsx), drawn from the server refusing the conversation (404). Added back,
 * re-invited or made a member again, the server says so to their conversation lists, which gain its
 * row live; but the open page held on to the refusal until a reload. Slack and Google Chat open a
 * space again as soon as you're let back in.
 *
 * So while the page says they're out, every time one of their lists is read again and lists this
 * conversation, the conversation and its transcript are read again: whatever way they got back in,
 * the page follows. A list that still holds a row from before they were taken out asks once per read,
 * and the server's answer decides.
 */

/** Every list that holds a conversation's row: the roster, its searches, the Bots panel, subthreads. */
const ROW_LISTS: readonly QueryKey[] = [
  channelKeys.list(),
  channelKeys.searches(),
  channelKeys.byBots(),
  mainChatKeys.subthreadLists(),
];

const startsWith = (key: QueryKey, prefix: QueryKey) =>
  prefix.every((part, index) => key[index] === part);

/**
 * Whether a list's pages hold a row for this conversation, whatever the list's shape: a row is any
 * object whose `id` is the conversation's, a few levels down (pages, then rows).
 */
export function holdsConversation(
  data: unknown,
  conversationId: string,
  depth = 4,
): boolean {
  if (depth < 0 || data === null || typeof data !== "object") return false;
  if (Array.isArray(data))
    return data.some((one) =>
      holdsConversation(one, conversationId, depth - 1),
    );
  const record = data as Record<string, unknown>;
  if (record.id === conversationId) return true;
  return Object.values(record).some((value) =>
    holdsConversation(value, conversationId, depth - 1),
  );
}

/** Read the conversation and its transcript again, as the page draws them. */
function readAgain(queryClient: QueryClient, conversationId: string) {
  void queryClient.invalidateQueries({
    queryKey: channelKeys.detail(conversationId),
  });
  void queryClient.invalidateQueries({
    queryKey: groupKeys.detail(conversationId),
  });
}

/** While `out`, follow the person's lists and read the conversation again when it is listed. */
export function useAccessReturns(conversationId: string, out: boolean): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!out) return;
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      const key = event.query.queryKey;
      if (!ROW_LISTS.some((prefix) => startsWith(key, prefix))) return;
      if (holdsConversation(event.query.state.data, conversationId))
        readAgain(queryClient, conversationId);
    });
  }, [out, conversationId, queryClient]);
}
