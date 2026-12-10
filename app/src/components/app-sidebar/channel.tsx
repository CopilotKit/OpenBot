import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { memo, useState } from "react";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { MoveConversationDialog } from "@/components/channels/move-conversation-dialog";
import { RenameConversationDialog } from "@/components/channels/rename-conversation-dialog";
import {
  IconArrowsExchange,
  IconPencil,
  IconPin,
  IconPinnedOff,
  IconTrash,
} from "@/components/icons";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { mayMoveConversation } from "@/lib/channels/move";
import { setChannelPinnedMutationOptions } from "@/lib/channels/mutations";
import { useChangesConversationBots } from "@/lib/deployment/queries";
import { type Failure, failureSaid } from "@/lib/load-failure";
import type { ConversationView } from "@/lib/settings/conversation-view";
import type { MessageListEmphasis } from "@/lib/settings/message-list";
import { useTypedReveal } from "@/lib/typed-reveal";
import { cn } from "@/lib/utils";
import { ChannelItemContent, ChannelPin } from "./channel-item-content";

/**
 * Memoized roster row. `use-channel-events` preserves unchanged row identity, and
 * `content-visibility` keeps off-screen rows cheap without virtualization.
 *
 * Right-click opens Pin, Rename, Move to… and Delete. Rename and Move to… are offered only to the
 * person who started the conversation, which is who the server lets rename it or move it to another
 * Bot (`mayMoveConversation`). Deleting is confirmed in a dialog that
 * names the channel, because the row it was invoked on is one of several identical-looking rows.
 */
export const Channel = memo(function Channel({
  channelId,
  participantIds,
  name,
  summary,
  untitled,
  lastMessageAt,
  pinned,
  canRename,
  task = false,
  unread,
  routine = false,
  importedFrom,
  busy,
  status,
  emphasis,
  view = "detailed",
  avatar = true,
  detail,
  "data-slot": slot,
}: {
  channelId: string;
  participantIds: string[];
  name: string;
  /** What the conversation is about, once named. The channel name only says which Bot it is. */
  summary?: string;
  /** Used as the thread title until the conversation has been named. See `untitledLine`. */
  untitled?: string;
  lastMessageAt?: string;
  pinned: boolean;
  /** Whether this person started the conversation, and so may rename it. The server's answer. */
  canRename: boolean;
  /** Whether it is a task's own conversation, which stays with the Bot doing the task. */
  task?: boolean;
  unread: boolean;
  /** Whether a routine spoke last and nobody has written since (`routineSpokeLast`). */
  routine?: boolean;
  /** The assistant it was imported from ("ChatGPT"), for an imported conversation. */
  importedFrom?: string;
  busy: boolean;
  /** What its Bot is doing while it works, said in place of its age. See `ChannelItemContent`. */
  status?: string;
  emphasis: MessageListEmphasis;
  /** One line or two: see `ChannelItemContent`. */
  view?: ConversationView;
  /** False under its Bot in the Bots panel: see `ChannelItemContent`. */
  avatar?: boolean;
  /** Compact only: a search result's second line, its Bot and where the search was found. */
  detail?: string;
  /** Names the row's link for tests, as under its Bot in the Bots panel. Draws nothing. */
  "data-slot"?: string;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Whether this row's channel is the one on screen, as a boolean, so navigating between
  // channels re-renders the two rows whose answer changed rather than the whole roster.
  const isOpen = useParams({
    strict: false,
    select: (params) =>
      (params as { channelId?: string }).channelId === channelId,
  });
  /* Types in only on arrival; an already-named row draws it outright. */
  const revealed = useTypedReveal(summary);
  const threadTitle = revealed.text || untitled || "New conversation";
  const setPinned = useMutation(setChannelPinnedMutationOptions(queryClient));
  const [confirming, setConfirming] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);
  const movable = mayMoveConversation({
    offered: useChangesConversationBots(),
    botCount: participantIds.length,
    startedByYou: canRename,
    task,
  });
  const botId = participantIds[0];
  /**
   * Why a pin did not take, said on the row it was asked of.
   *
   * Pinning used to fail in total silence: the menu closed, the pin did not move, and nothing on
   * screen accounted for it — which reads as the app ignoring the click. There is no toast in this
   * app, and the row is where the person was looking, so the sentence goes here and is replaced by
   * the next attempt.
   */
  const [pinProblem, setPinProblem] = useState<Failure | null>(null);

  return (
    <>
      <ContextMenu>
        {/* Places the pin on the row's corner (`ChannelPin`). */}
        <ContextMenuTrigger className="relative">
          <Link
            // Two or more Bots is a group conversation, which has its own shared transcript.
            to={
              participantIds.length > 1
                ? "/group/$channelId"
                : "/channel/$channelId"
            }
            params={{ channelId }}
            data-slot={slot}
            type="button"
            className={cn(
              // `group/row`: what a row shows on hover or focus. A row under the pointer takes the tint
              // the open one has, the whole of it, as the design draws both.
              "group/row flex flex-row pl-1.5 pr-3 gap-2 items-center w-full hover:bg-sidebar-accent rounded-md [content-visibility:auto]",
              view === "compact"
                ? detail
                  ? "py-1.5 [contain-intrinsic-size:auto_4rem]"
                  : "py-1.5 [contain-intrinsic-size:auto_2.25rem]"
                : "py-2 [contain-intrinsic-size:auto_3.25rem]",
            )}
            activeProps={{
              className: "bg-sidebar-accent text-sidebar-accent-foreground",
            }}
          >
            <ChannelItemContent
              participantIds={participantIds}
              name={name}
              title={summary || untitled || "New conversation"}
              displayedTitle={threadTitle}
              lastMessageAt={lastMessageAt}
              emphasis={emphasis}
              busy={busy}
              status={status}
              unread={unread}
              routine={routine}
              importedFrom={importedFrom}
              revealing={revealed.typing}
              view={view}
              avatar={avatar}
              detail={detail}
            />
          </Link>
          {pinned ? <ChannelPin /> : null}
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem
            onClick={() => {
              setPinProblem(null);
              setPinned.mutate(
                { channelId, pinned: !pinned },
                { onError: (thrown) => setPinProblem(thrown) },
              );
            }}
          >
            {pinned ? <IconPinnedOff /> : <IconPin />}
            {pinned ? "Unpin conversation" : "Pin conversation"}
          </ContextMenuItem>
          {canRename ? (
            <ContextMenuItem onClick={() => setRenaming(true)}>
              <IconPencil />
              Rename conversation…
            </ContextMenuItem>
          ) : null}
          {movable ? (
            <ContextMenuItem onClick={() => setMoving(true)}>
              <IconArrowsExchange />
              Move to…
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            variant="destructive"
            onClick={() => setConfirming(true)}
          >
            <IconTrash />
            Delete conversation…
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {pinProblem ? (
        <p className="px-2 pb-1 text-destructive text-xs" role="alert">
          {failureSaid(pinProblem)}
        </p>
      ) : null}
      <RenameConversationDialog
        channelId={channelId}
        onOpenChange={setRenaming}
        open={renaming}
        title={summary || untitled || ""}
      />
      {movable && botId ? (
        <MoveConversationDialog
          botId={botId}
          busy={busy}
          channelId={channelId}
          onOpenChange={setMoving}
          open={moving}
        />
      ) : null}
      <DeleteConversationDialog
        channelId={channelId}
        // Away first when this row's channel is the one on screen.
        leave={isOpen ? () => navigate({ to: "/" }) : undefined}
        onOpenChange={setConfirming}
        open={confirming}
        title={summary || untitled || ""}
      />
    </>
  );
});
