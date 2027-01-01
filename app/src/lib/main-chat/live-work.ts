import { type AbstractAgent, EventType } from "@copilotkit/react-core/v2";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { listConversationMessages } from "@/lib/api/generated/conversations/conversations";
import { organizationId } from "@/lib/api/request";
import { mainChatKeys } from "./queries";
import { type WorkTag, workFromEvent, workTagOf } from "./work-tags";

/**
 * EVERY MESSAGE'S WORK TAG IN A MAIN CHAT OR SUBTHREAD, BY MESSAGE ID.
 *
 * Two sources, one answer: the AG-UI custom event `openbot.message-work` as a run says it (live and
 * replayed alike, for a built-in Bot and a Bot connected over plain AG-UI the same), and the server's
 * `work` on each message as history gives it, for what was said with no browser attached (work the Bot
 * reports back in the main chat). Where both name a message, the live event wins: it is newer.
 */

/** How many of the newest messages' tags history is read for. A main chat's live work is recent. */
export const WORK_HISTORY_PAGE = 100;

/** The work tags the server keeps on the newest messages of a conversation. */
export function workHistoryQueryOptions(conversationId: string) {
  return queryOptions({
    queryKey: [...mainChatKeys.all, "work", conversationId] as const,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }): Promise<ReadonlyMap<string, WorkTag>> => {
      const page = await listConversationMessages(
        organizationId(),
        conversationId,
        { limit: WORK_HISTORY_PAGE },
        { signal, fallback: "Couldn't load this chat's work." },
      );
      const tags = new Map<string, WorkTag>();
      for (const message of page.messages) {
        const tag = workTagOf(message);
        if (tag) tags.set(message.id, tag);
      }
      return tags;
    },
  });
}

/**
 * Tells `onChange` every tag the agent's runs have said, by message id. Returns the function that
 * stops.
 */
export function watchWorkTags(
  agent: Pick<AbstractAgent, "subscribe">,
  onChange: (tags: ReadonlyMap<string, WorkTag>) => void,
): () => void {
  const said = new Map<string, WorkTag>();
  const subscription = agent.subscribe({
    onEvent: ({ event }) => {
      if (event.type !== EventType.CUSTOM) return;
      const { name, value } = event as { name?: unknown; value?: unknown };
      const tagged = workFromEvent(name, value);
      if (!tagged) return;
      said.set(tagged.messageId, tagged.tag);
      onChange(new Map(said));
    },
  });
  return () => subscription.unsubscribe();
}

const NONE: ReadonlyMap<string, WorkTag> = new Map();

/** Every message's tag here, live first, then history (`watchWorkTags`, `workHistoryQueryOptions`). */
export function useWorkTags(
  agent: Pick<AbstractAgent, "subscribe">,
  conversationId: string | undefined,
  enabled: boolean,
): ReadonlyMap<string, WorkTag> {
  const [live, setLive] = useState(NONE);
  useEffect(() => {
    setLive(NONE);
    if (!enabled) return;
    return watchWorkTags(agent, setLive);
  }, [agent, enabled]);
  const history = useQuery({
    ...workHistoryQueryOptions(conversationId ?? ""),
    enabled: enabled && conversationId !== undefined,
  });
  return useMemo(() => {
    if (!history.data || history.data.size === 0) return live;
    if (live.size === 0) return history.data;
    return new Map([...history.data, ...live]);
  }, [history.data, live]);
}
