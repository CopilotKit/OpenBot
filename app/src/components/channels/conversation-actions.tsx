import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useState } from "react";
import {
  IconArrowsExchange,
  IconPin,
  IconPinnedOff,
  IconTrash,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { mayDeleteConversation } from "@/lib/channels/delete";
import { conversationTitle } from "@/lib/channels/label";
import { leadBotOf } from "@/lib/channels/lead";
import { mayMoveConversation } from "@/lib/channels/move";
import { setChannelPinnedMutationOptions } from "@/lib/channels/mutations";
import { ownsConversation } from "@/lib/channels/owner";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { useChangesConversationBots } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { DeleteConversationDialog } from "./delete-conversation-dialog";
import { MoveConversationDialog } from "./move-conversation-dialog";

/**
 * Pin, Move to… and Delete for the conversation that is open, in the Bot panel beside it.
 *
 * The same actions as the sidebar row's right-click menu, which nobody finds without being told it
 * is there. Navigation is the caller's: `leave` takes the person off the conversation before it is
 * deleted from under them.
 *
 * Whether it is pinned comes from the sidebar's list, which is already loaded, because the
 * conversation's own read does not carry the member's pin. The list's first page always holds every
 * pinned conversation, so a conversation missing from the pages loaded so far is not pinned.
 *
 * Its name for the Delete question comes from the same list, for the same reason: the conversation's
 * own read carries only the channel `name`, which is its Bot's. So do who started it and whether it
 * is a task's, which decide whether Move to… is offered (`mayMoveConversation`); a conversation
 * further down than the pages read so far is offered it, and the server refuses anybody else in its
 * own words.
 */
export function ConversationActions({
  channelId,
  botIds,
  main = false,
  leave,
}: {
  channelId: string;
  /** The Bots in it, from the conversation's own read. */
  botIds: readonly string[];
  /** Whether it is the person's main chat with its Bot, from the same read: never offered Delete or Move to…. */
  main?: boolean;
  leave: () => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const row = useInfiniteQuery({
    ...channelListQueryOptions(),
    select: (data) => {
      const channel = data.pages
        .flatMap((page) => page.channels)
        .find((candidate) => candidate.id === channelId);
      return {
        pinned: channel?.pinned ?? false,
        title: channel ? conversationTitle(channel) : "",
        owner: ownsConversation(channel),
        task: channel?.task,
        busy: channel?.busy === true,
        main: channel?.main === true,
      };
    },
  }).data;
  // Either read says so: the conversation's own, or its row in the list.
  const deletable = mayDeleteConversation({ main: main || row?.main });
  const pinned = row?.pinned;
  const setPinned = useMutation(setChannelPinnedMutationOptions(queryClient));
  const [confirming, setConfirming] = useState(false);
  const [moving, setMoving] = useState(false);
  const botId = leadBotOf(botIds);
  const movable =
    mayMoveConversation({
      offered: useChangesConversationBots(),
      botCount: botIds.length,
      startedByYou: row?.owner,
      task: row?.task,
      main: main || row?.main,
    }) && botId !== undefined;

  return (
    <section className="grid gap-2">
      {/* Headed like the profile's own sections, so it reads as about the conversation, not the Bot. */}
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        This conversation
      </h2>
      <div className="flex flex-col gap-2">
        {/* The heading names the conversation, so the labels drop it; screen readers still hear it. */}
        <Button
          aria-label={pinned ? "Unpin conversation" : "Pin conversation"}
          className="w-full text-sm!"
          disabled={pinned === undefined || setPinned.isPending}
          onClick={() => setPinned.mutate({ channelId, pinned: !pinned })}
          variant="outline"
        >
          {pinned ? <IconPinnedOff /> : <IconPin />}
          {pinned ? "Unpin" : "Pin"}
        </Button>
        {movable ? (
          <Button
            aria-label="Move conversation to another Bot…"
            className="w-full text-sm!"
            onClick={() => setMoving(true)}
            variant="outline"
          >
            <IconArrowsExchange />
            Move to…
          </Button>
        ) : null}
        {deletable ? (
          <Button
            aria-label="Delete conversation…"
            className="w-full text-sm!"
            onClick={() => setConfirming(true)}
            variant="destructive"
          >
            <IconTrash />
            Delete…
          </Button>
        ) : null}
      </div>
      {/* No toast in this app: why a pin did not take is said where it was asked for. */}
      {setPinned.error ? (
        <p className="text-destructive text-xs" role="alert">
          {failureSaid(setPinned.error)}
        </p>
      ) : null}
      {movable ? (
        <MoveConversationDialog
          botId={botId}
          busy={row?.busy}
          channelId={channelId}
          onOpenChange={setMoving}
          open={moving}
        />
      ) : null}
      {deletable ? (
        <DeleteConversationDialog
          channelId={channelId}
          leave={leave}
          onOpenChange={setConfirming}
          open={confirming}
          title={row?.title ?? ""}
        />
      ) : null}
    </section>
  );
}
