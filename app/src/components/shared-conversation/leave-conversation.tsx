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

/** What leaving does, naming the conversation when it has a name. */
export function leaveConversationOutcome(title: string | undefined): string {
  return `You'll lose access to ${title ? `“${title}”` : "this conversation"}. Everyone else keeps the conversation.`;
}

/**
 * LEAVE, from anywhere that offers it: the People panel's own row, a chat's options menu, a row's menu
 * in the subthread list. The one Leave dialog: one question, the design's words, naming the
 * conversation by its title (never its Bots), and the server's rule said before it is tried: the
 * owner of a shared conversation stays while others are in it, and whoever started a plain group
 * stays in it.
 *
 * The caller holds whether it is open. Everything else (who the person is, whether the conversation
 * is shared, its title) is read here from the conversation itself, unless the caller already knows it.
 */
export function LeaveConversationDialog({
  channelId,
  open,
  onOpenChange,
  onLeft,
  leave,
  title: titleSaid,
  shared: sharedSaid,
}: {
  channelId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After the person has left: the conversation is no longer theirs to show. */
  onLeft?: () => void;
  /**
   * Moves off the conversation before the person is taken out. Only where it is the one on screen
   * (the list's row menu), so the page never draws "no longer have access" for a choice they made.
   */
  leave?: () => Promise<unknown>;
  /** What the conversation is called, where the caller has it (the list's row); read if not. */
  title?: string;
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
  const out = useMutation(
    removeGroupMemberMutationOptions(queryClient, channelId),
  );
  const people = group.data?.people ?? [];
  const self = people.find((person) => person.userId === me?.id);
  const mayLeave = self
    ? groupRowOffers(self, people, me?.id, shared).leave
    : false;
  const title =
    titleSaid || (channel.data ? subthreadTitle(channel.data) : undefined);
  const confirm = async () => {
    if (!self) return;
    if (leave) await leave();
    try {
      await out.mutateAsync(self.userId);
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
      onOpenChange={(next) => {
        if (!next) out.reset();
        onOpenChange(next);
      }}
      open={open}
      pending={out.isPending || !self}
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
