import {
  DELETE_SUBTHREAD,
  deleteConversationOutcome,
  deleteConversationQuestion,
  deleteSubthreadOutcome,
} from "@openbot/shared/conversation-actions";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useEdition } from "@/components/edition/for-a-team";
import { ConfirmDialog } from "@/components/shared-conversation/people-dialogs";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { deleteChannelMutationOptions } from "@/lib/channels/mutations";
import { failureSaid } from "@/lib/load-failure";

/**
 * The question, naming the conversation by what the sidebar calls it (`conversationTitle`), and what
 * deleting it does: said once in shared/conversation-actions.ts, so OpenBot Mobile asks the same.
 */
export { deleteConversationOutcome, deleteConversationQuestion };

/**
 * Confirms deleting a conversation, naming it, and deletes it.
 *
 * `title` is the conversation's own name, never its channel `name`: that is the Bot's for every
 * one-Bot conversation, and "Delete Personal Assistant?" asked about the wrong thing.
 *
 * Shared by the sidebar row's menu and the Bot panel beside an open conversation, so both ask the
 * same question and fail the same way. `leave` runs before the delete when the conversation is the
 * one on screen: the roster invalidates the moment the delete lands, and whatever drew this dialog
 * can unmount while the rest of the work is still owed, leaving somebody looking at a conversation
 * that no longer exists. Leaving first is safe in the other direction: a refused delete puts them on
 * the roster with the conversation still in it, and the dialog says why.
 */
export function DeleteConversationDialog({
  channelId,
  leave,
  onOpenChange,
  open,
  title,
  subthread = false,
  onDeleted,
}: {
  /** The new design's subthread list: the design's words ("Delete subthread?"). */
  subthread?: boolean;
  /** Runs once the server has deleted it, before the dialog closes: the list says so. */
  onDeleted?: () => void;
  channelId: string;
  /** Navigates away from the conversation. Only passed where it is the one on screen. */
  leave?: () => Promise<unknown>;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  /** What the conversation is called (`conversationTitle`), or empty when it has no name yet. */
  title: string;
}) {
  const queryClient = useQueryClient();
  const edition = useEdition();
  const deleteChannel = useMutation(deleteChannelMutationOptions(queryClient));
  const { reset } = deleteChannel;

  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const confirm = async () => {
    if (leave) await leave();
    try {
      await deleteChannel.mutateAsync(channelId);
    } catch {
      // The error is on the mutation and rendered below; leaving it open says "not done".
      return;
    }
    onDeleted?.();
    onOpenChange(false);
  };

  // The subthread menu and the open subthread use the same confirmation as Leave,
  // including its bottom sheet on phones. Deleting still acts only for this person.
  if (subthread)
    return (
      <ConfirmDialog
        action={
          deleteChannel.isPending ? "Deleting…" : DELETE_SUBTHREAD.confirm
        }
        description={deleteSubthreadOutcome(title, edition)}
        destructive
        error={
          deleteChannel.error ? failureSaid(deleteChannel.error) : undefined
        }
        onConfirm={() => void confirm()}
        onOpenChange={onOpenChange}
        open={open}
        pending={deleteChannel.isPending}
        title={DELETE_SUBTHREAD.title}
      />
    );

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{deleteConversationQuestion(title)}</DialogTitle>
          <DialogDescription>
            {deleteConversationOutcome(edition)}
          </DialogDescription>
        </DialogHeader>
        {deleteChannel.error ? (
          <p className="text-destructive text-sm">
            {failureSaid(deleteChannel.error)}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={deleteChannel.isPending}
            onClick={() => {
              void confirm();
            }}
            size="sm"
            variant="destructive"
          >
            {deleteChannel.isPending ? "Deleting…" : DELETE_SUBTHREAD.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
