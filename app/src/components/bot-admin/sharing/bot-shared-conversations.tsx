import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { IconEye, IconMessages } from "@/components/icons";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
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
import { joinSharedConversationMutationOptions } from "@/lib/bot-sharing/mutations";
import {
  botSharedConversationsQueryOptions,
  type SharedConversationRow,
} from "@/lib/bot-sharing/queries";
import { failureSaid } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";
import { READ_ONLY_TAG } from "./words";

/** Whether someone may only read: anything but `read_reply` reads as read only, as the spec says. */
export function readOnlyAccess(access: string | null | undefined): boolean {
  return access !== undefined && access !== null && access !== "read_reply";
}

/**
 * The shared conversations a Bot shares with the person reading, newest first: each with Join, or
 * Open once they are in it. Joining makes them a member at their level and opens it. Nothing is
 * drawn while it loads; a Bot that shares none says so.
 */
export function BotSharedConversations({
  botId,
  botName,
}: {
  botId: string;
  botName: string;
}) {
  const list = useQuery(botSharedConversationsQueryOptions(botId));
  const join = useMutation(joinSharedConversationMutationOptions(queryClient));
  const navigate = useNavigate();

  if (list.isPending) return null;
  if (list.error)
    return (
      <p className="mt-4 text-destructive text-sm" role="alert">
        {failureSaid(list.error)}
      </p>
    );
  const rows = list.data;
  if (rows.length === 0)
    return (
      <PageEmpty>
        {`No conversations with ${botName} are shared with you yet.`}
      </PageEmpty>
    );

  return (
    <>
      {join.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(join.error)}
        </p>
      ) : null}
      <PageRows>
        {rows.map((row, index) => (
          <div key={row.id}>
            {index === 0 ? null : <Separator />}
            <SharedConversationItem
              joining={join.isPending && join.variables === row.id}
              onJoin={() =>
                join.mutate(row.id, {
                  onSuccess: (joined) =>
                    navigate({
                      to: "/group/$channelId",
                      params: { channelId: joined.conversationId },
                    }),
                })
              }
              row={row}
            />
          </div>
        ))}
      </PageRows>
    </>
  );
}

function SharedConversationItem({
  row,
  joining,
  onJoin,
}: {
  row: SharedConversationRow;
  joining: boolean;
  onJoin: () => void;
}) {
  const starter = row.startedBy.name ?? "Someone";
  const when = row.lastMessageAt ? relativeTime(row.lastMessageAt) : null;
  return (
    <Item data-slot="shared-conversation" size="sm">
      <ItemMedia variant="icon">
        <IconMessages />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="gap-2">
          <span className="truncate">{row.title}</span>
          {readOnlyAccess(row.access) ? (
            <Badge variant="muted">
              <IconEye data-icon="inline-start" />
              {READ_ONLY_TAG}
            </Badge>
          ) : null}
        </ItemTitle>
        <ItemDescription>
          {when ? `Started by ${starter} · ${when}` : `Started by ${starter}`}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {row.joined ? (
          <Button
            nativeButton={false}
            render={
              <Link params={{ channelId: row.id }} to="/group/$channelId" />
            }
            size="sm"
            variant="outline"
          >
            Open
          </Button>
        ) : (
          <Button
            aria-label={`Join ${row.title}`}
            disabled={joining}
            onClick={onJoin}
            size="sm"
          >
            Join
          </Button>
        )}
      </ItemActions>
    </Item>
  );
}
