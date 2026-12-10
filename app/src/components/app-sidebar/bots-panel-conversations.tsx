import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { SidebarGroupLabel } from "@/components/ui/sidebar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { BotsConversationSearch } from "@/lib/bots/conversation-search";
import { conversationBotNames, untitledLine } from "@/lib/channels/label";
import { routineSpokeLast } from "@/lib/channels/queries";
import { conversationSnippet } from "@/lib/channels/snippet";
import { loadFailure } from "@/lib/load-failure";
import { relativeTimeShort } from "@/lib/relative-time";
import { useMessageListEmphasis } from "@/lib/settings/message-list";
import { delegatingConversationsQueryOptions } from "@/lib/tasks/queries";
import { Channel } from "./channel";
import {
  isUnread,
  isWorking,
  NONE_DELEGATING,
  workStatus,
} from "./conversations-panel";

/**
 * The rows that are not a conversation: Show more and Retry, drawn as under an open Bot
 * (`BOT_LIST_ACTION_ROW`): the rows' gutter and the row's whole tint under the pointer.
 */
const ACTION_ROW =
  "w-full justify-start pr-3 pl-1.5 font-normal text-muted-foreground text-sm hover:bg-sidebar-accent";

/**
 * The conversations the Bots panel's search found, under the Bots it found (`useBotsConversationSearch`).
 *
 * Each is the compact conversation row with its Bot's avatar, its title, and under it the Bot and
 * where the search was found in it (`conversationSnippet`), opening the conversation. A page at a
 * time, with Show more as under an open Bot.
 *
 * The answer is for the text in the box or it is not shown: while typing settles, or the first page
 * is on its way, it says Searching. A failure says so and offers Retry, never no matches. With
 * nothing found it draws nothing: the panel says once that neither Bots nor conversations match, or
 * shows the Bots that do (`BotsPanel`).
 */
export function BotsPanelConversations({
  search,
}: {
  search: BotsConversationSearch;
}) {
  const labelId = useId();
  const emphasis = useMessageListEmphasis();
  const bots = useQuery(agentListQueryOptions()).data;
  const delegating =
    useQuery(delegatingConversationsQueryOptions()).data ?? NONE_DELEGATING;
  const openChannelId = useParams({
    strict: false,
    select: (params) => (params as { channelId?: string }).channelId,
  });
  const { results, settled, term } = search;

  if (settled && results.data?.length === 0) return null;
  return (
    <section
      aria-labelledby={labelId}
      className="mt-2 flex flex-col gap-1"
      data-slot="bots-search-conversations"
    >
      <SidebarGroupLabel
        className="px-1.5"
        id={labelId}
        render={(props) => <h3 {...props} />}
      >
        Conversations
      </SidebarGroupLabel>
      {!settled || results.isPending ? (
        <p
          role="status"
          className="px-1.5 py-1.5 text-muted-foreground text-xs"
        >
          Searching…
        </p>
      ) : !results.data ? (
        <div className="flex items-center gap-2 px-1.5 py-1">
          <p
            role="alert"
            className="min-w-0 flex-1 text-muted-foreground text-xs"
          >
            {loadFailure(
              results.error,
              results.error?.message || "Couldn't search your conversations.",
            )}
          </p>
          <Button
            disabled={results.isFetching}
            onClick={() => void results.refetch()}
            size="sm"
            variant="ghost"
          >
            Retry
          </Button>
        </div>
      ) : (
        <>
          {results.data.map((channel) => {
            const snippet = conversationSnippet(term, channel);
            return (
              <Channel
                avatar
                busy={isWorking(channel, delegating)}
                canRename={channel.canRename ?? false}
                channelId={channel.id}
                data-slot="bots-search-conversation-row"
                detail={[conversationBotNames(channel, bots), snippet]
                  .filter(Boolean)
                  .join(" · ")}
                emphasis={emphasis}
                importedFrom={channel.importedFrom?.sourceName}
                key={channel.id}
                lastMessageAt={
                  channel.lastMessageAt
                    ? relativeTimeShort(channel.lastMessageAt)
                    : undefined
                }
                name={channel.name}
                participantIds={channel.agentIds}
                pinned={channel.pinned}
                routine={routineSpokeLast(channel)}
                status={workStatus(channel, delegating) ?? undefined}
                summary={channel.summary ?? undefined}
                unread={isUnread(channel, openChannelId)}
                untitled={untitledLine(channel)}
                view="compact"
              />
            );
          })}
          {results.hasNextPage ? (
            <>
              {results.isFetchNextPageError ? (
                <p
                  role="alert"
                  className="px-1.5 py-1 text-muted-foreground text-xs"
                >
                  {loadFailure(results.error, "Couldn't load more results.")}
                </p>
              ) : null}
              <Button
                aria-label="Show more conversations that match"
                className={ACTION_ROW}
                disabled={results.isFetching}
                onClick={() =>
                  void results.fetchNextPage({ cancelRefetch: false })
                }
                size="sm"
                variant="ghost"
              >
                {results.isFetchingNextPage
                  ? "Loading…"
                  : results.isFetchNextPageError
                    ? "Retry"
                    : "Show more"}
              </Button>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
