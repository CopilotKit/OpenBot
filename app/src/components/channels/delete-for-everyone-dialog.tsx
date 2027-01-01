import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { ConfirmDialog } from "@/components/shared-conversation/people-dialogs";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deleteChannelMutationOptions } from "@/lib/channels/mutations";
import { groupQueryOptions } from "@/lib/groups";
import { failureSaid } from "@/lib/load-failure";
import { personName } from "@/lib/organizations/words";

/** Names as a sentence's list: "Ana", "Ana and Raj", "Ana, Raj and Mo". */
function listSaid(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * What deleting a shared conversation for everyone does, naming exactly who loses it (the design:
 * "State the exact affected audience before confirmation").
 */
export function deleteForEveryoneOutcome(
  title: string,
  others: readonly string[],
): string {
  const it = title ? `“${title}”` : "This conversation";
  return others.length > 0
    ? `${it} and all its messages are deleted for everyone in it. ${listSaid(others)} ${others.length === 1 ? "loses" : "lose"} it too. You can't undo this.`
    : `${it} and all its messages are deleted. Nobody else is in it. You can't undo this.`;
}

/**
 * DELETE FOR EVERYONE, offered on a shared conversation the person started (its row's menu): the
 * question names everyone else who loses it, read from the conversation's own people, then the
 * conversation goes for all of them (deleteConversation by its owner). Until the people are read
 * nobody is named, so Delete stays off: a deletion whose audience can't be said isn't offered.
 */
export function DeleteForEveryoneDialog({
  channelId,
  title,
  open,
  onOpenChange,
  leave,
  onDeleted,
}: {
  /** Runs once the server has deleted it, before the dialog closes: the list says so. */
  onDeleted?: () => void;
  channelId: string;
  /** What the conversation is called (`conversationTitle`), or empty when it has no name yet. */
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Navigates away from the conversation. Only passed where it is the one on screen. */
  leave?: () => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const me = useQuery(currentUserQueryOptions()).data?.id;
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared: true }),
    enabled: open,
    refetchInterval: false,
  });
  // Its owner deletes it for everyone in it: without forEveryone the server takes only them out.
  const gone = useMutation(
    deleteChannelMutationOptions(queryClient, false, true),
  );
  const { reset } = gone;
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const others = (group.data?.people ?? [])
    .filter((person) => person.userId !== me)
    .map(personName);
  const known = group.isSuccess && me !== undefined;

  const confirm = async () => {
    if (leave) await leave();
    try {
      await gone.mutateAsync(channelId);
    } catch {
      return;
    }
    onDeleted?.();
    onOpenChange(false);
  };

  return (
    <ConfirmDialog
      action="Delete for everyone"
      description={
        known
          ? deleteForEveryoneOutcome(title, others)
          : "Checking who is in it…"
      }
      destructive
      error={gone.error ? failureSaid(gone.error) : undefined}
      onConfirm={() => {
        void confirm();
      }}
      onOpenChange={onOpenChange}
      open={open}
      pending={gone.isPending || !known}
      refusal={
        group.isError
          ? "Couldn't check who is in this conversation, so it can't be deleted from here right now."
          : undefined
      }
      title="Delete for everyone?"
    />
  );
}
