import { useMutation, useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { subthreadTitle } from "@/lib/channels/label";
import { channelQueryOptions } from "@/lib/channels/queries";
import {
  groupQueryOptions,
  groupRowOffers,
  removeGroupMemberMutationOptions,
  sharedFailureSaid,
} from "@/lib/groups";
import { queryClient } from "@/query-client";
import { ConfirmDialog } from "./people-dialogs";

/** Why the owner can't leave yet, with the way out, as Google Chat tells its last manager. */
export const OWNER_CANNOT_LEAVE =
  "You own this conversation, so you can't leave while others are in it. Make someone else the owner first, with Make owner beside their name.";
/** Why whoever started a plain group stays in it. */
export const STARTER_CANNOT_LEAVE =
  "You started this group, so you stay in it. You can take others out of it.";

/**
 * LEAVE, from anywhere that offers it: the People panel's own row, a chat's options menu, a row's menu
 * in the subthread list. One question, the design's words, naming the conversation by its title (never
 * its Bots), and the server's rule said before it is tried: the owner of a shared conversation stays
 * while others are in it, and whoever started a plain group stays in it.
 *
 * The caller holds whether it is open. Everything else (who the person is, whether the conversation
 * is shared, its title) is read here from the conversation itself.
 */
export function LeaveConversationDialog({
  channelId,
  open,
  onOpenChange,
  onLeft,
  shared: sharedSaid,
}: {
  channelId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After the person has left: the conversation is no longer theirs to show. */
  onLeft?: () => void;
  /** Whether it is a shared conversation, where the caller knows; read from the conversation if not. */
  shared?: boolean;
}) {
  const channel = useQuery({
    ...channelQueryOptions(channelId),
    enabled: open,
  });
  const shared = sharedSaid ?? channel.data?.shared === true;
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared }),
    refetchInterval: false,
    enabled: open,
  });
  const me = useQuery(currentUserQueryOptions()).data;
  const leave = useMutation(
    removeGroupMemberMutationOptions(queryClient, channelId),
  );
  const people = group.data?.people ?? [];
  const self = people.find((person) => person.userId === me?.id);
  const mayLeave = self
    ? groupRowOffers(self, people, me?.id, shared).leave
    : false;
  const title = channel.data ? subthreadTitle(channel.data) : undefined;
  return (
    <ConfirmDialog
      action="Leave"
      description={`You'll lose access to ${title ? `“${title}”` : "this conversation"}. Everyone else keeps the conversation.`}
      destructive
      error={leave.error ? sharedFailureSaid(leave.error) : undefined}
      onConfirm={() => {
        if (!self) return;
        leave.mutate(self.userId, {
          onSuccess: () => {
            onOpenChange(false);
            onLeft?.();
          },
        });
      }}
      onOpenChange={(next) => {
        if (!next) leave.reset();
        onOpenChange(next);
      }}
      open={open}
      pending={leave.isPending || !self}
      refusal={
        self && !mayLeave
          ? shared
            ? OWNER_CANNOT_LEAVE
            : STARTER_CANNOT_LEAVE
          : undefined
      }
      title="Leave this conversation?"
    />
  );
}
