import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { ChannelAvatar } from "@/components/channels/avatar";
import { IconChevronRight } from "@/components/icons";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import type { BotsConversationSearch } from "@/lib/bots/conversation-search";
import { conversationBotNames, conversationTitle } from "@/lib/channels/label";
import type { ChannelSummary } from "@/lib/channels/queries";
import { conversationSnippet } from "@/lib/channels/snippet";
import { loadFailure } from "@/lib/load-failure";

/**
 * The conversations a Bots page search found, in a section of their own under the Bots it found
 * (`useBotsConversationSearch`): each its Bot's avatar, its title, and its Bot and where the search
 * was found in it (`conversationSnippet`), opening the conversation. A page at a time, with Show
 * more as each section of Bots has.
 *
 * While typing settles, or the first page is on its way, the section says it is searching. A
 * failure says so and offers Retry, never no matches. With nothing found it draws nothing: the
 * roster says once that neither Bots nor conversations match (`BotRoster`).
 */
export function ConversationMatches({
  search,
}: {
  search: BotsConversationSearch;
}) {
  const bots = useQuery(agentListQueryOptions()).data;
  const { results, settled, term } = search;
  if (settled && results.data?.length === 0) return null;
  return (
    <PageSection title="Conversations">
      {!settled || results.isPending ? (
        <LoadingRows
          className="mt-2"
          label="Searching your conversations"
          media="avatar"
          rows={2}
        />
      ) : !results.data ? (
        <div className="mt-2 flex flex-col items-start gap-3">
          <p className="text-destructive text-sm" role="alert">
            {loadFailure(
              results.error,
              "Couldn't search your conversations. Try again.",
            )}
          </p>
          <Button
            disabled={results.isFetching}
            onClick={() => void results.refetch()}
            size="sm"
            variant="outline"
          >
            Retry
          </Button>
        </div>
      ) : (
        <>
          <PageRows>
            {results.data.map((channel, index) => (
              <Fragment key={channel.id}>
                {index > 0 ? <Separator /> : null}
                <ConversationRow bots={bots} channel={channel} term={term} />
              </Fragment>
            ))}
          </PageRows>
          {results.hasNextPage ? (
            <>
              {results.isFetchNextPageError ? (
                <p className="mt-4 text-destructive text-sm" role="alert">
                  {loadFailure(results.error, "Couldn't load more results.")}
                </p>
              ) : null}
              <Button
                aria-label="Show more conversations that match"
                className="mt-4 self-start"
                disabled={results.isFetching}
                onClick={() =>
                  void results.fetchNextPage({ cancelRefetch: false })
                }
                size="sm"
                variant="outline"
              >
                {results.isFetchingNextPage ? "Loading…" : "Show more"}
              </Button>
            </>
          ) : null}
        </>
      )}
    </PageSection>
  );
}

/** One conversation the search found, opening it: a group's own page for two Bots or more. */
function ConversationRow({
  channel,
  bots,
  term,
}: {
  channel: ChannelSummary;
  bots: AgentProfile[] | undefined;
  term: string;
}) {
  const names = conversationBotNames(channel, bots);
  const snippet = conversationSnippet(term, channel);
  const only = channel.agentIds.length === 1 ? channel.agentIds[0] : undefined;
  const bot = only ? bots?.find((each) => each.id === only) : undefined;
  return (
    <Item
      render={
        <Link
          params={{ channelId: channel.id }}
          to={
            channel.agentIds.length > 1
              ? "/group/$channelId"
              : "/channel/$channelId"
          }
        />
      }
      size="sm"
    >
      <ItemMedia>
        {only ? (
          <AbstractAvatar
            finish={bot?.finish}
            name={bot?.name ?? names}
            seed={bot?.avatarSeed ?? null}
            size={28}
          />
        ) : (
          <ChannelAvatar participantIds={channel.agentIds} size={28} />
        )}
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          {conversationTitle(channel) || "New conversation"}
        </ItemTitle>
        <ItemDescription>
          {[names, snippet].filter(Boolean).join(" · ")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}
