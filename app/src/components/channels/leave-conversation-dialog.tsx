import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { ConfirmDialog } from "@/components/shared-conversation/people-dialogs";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  removeGroupMemberMutationOptions,
  sharedFailureSaid,
} from "@/lib/groups";

/** What leaving does, naming the conversation when it has a name. */
export function leaveConversationOutcome(title: string): string {
  return `You'll lose access to ${title ? `“${title}”` : "this conversation"}. Everyone else keeps the conversation.`;
}

/**
 * Leave a conversation somebody else started, from anywhere but its People panel (the subthread
 * list's row menu; the chat's options menu): the same question the panel asks, then the person takes
 * themselves out (removeConversationMember, with their own id), and the conversation leaves their
 * list. Everyone else keeps it, and is told they left.
 *
 * `leave` runs first when it is the conversation on screen, as DeleteConversationDialog's does: the
 * list reads again once the person is out, and whatever drew this can go with it.
 */
export function LeaveConversationDialog({
  channelId,
  title,
  open,
  onOpenChange,
  leave,
  onLeft,
}: {
  channelId: string;
  /** What the conversation is called (`conversationTitle`), or empty when it has no name yet. */
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Navigates away from the conversation. Only passed where it is the one on screen. */
  leave?: () => Promise<unknown>;
  /** After the person is out. */
  onLeft?: () => void;
}) {
  const queryClient = useQueryClient();
  const me = useQuery(currentUserQueryOptions()).data?.id;
  const options = useMemo(
    () => removeGroupMemberMutationOptions(queryClient, channelId),
    [queryClient, channelId],
  );
  const out = useMutation(options);
  const { reset } = out;
  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const confirm = async () => {
    if (!me) return;
    if (leave) await leave();
    try {
      await out.mutateAsync(me);
    } catch {
      // The refusal is on the mutation and said in the dialog; staying open says "not done".
      return;
    }
    onOpenChange(false);
    onLeft?.();
  };

  return (
    <ConfirmDialog
      action="Leave"
      description={leaveConversationOutcome(title)}
      destructive
      error={out.error ? sharedFailureSaid(out.error) : undefined}
      onConfirm={() => {
        void confirm();
      }}
      onOpenChange={onOpenChange}
      open={open}
      pending={out.isPending || !me}
      title="Leave this conversation?"
    />
  );
}
