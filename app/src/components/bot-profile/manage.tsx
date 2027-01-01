import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  deleteAgentMutationOptions,
  duplicateAgentMutationOptions,
  setAgentHiddenMutationOptions,
  setAgentPinnedMutationOptions,
} from "@/lib/agents/mutations";
import type { AgentProfile } from "@/lib/agents/queries";
import { resetBotMutationOptions } from "@/lib/bot-lifecycle/mutations";
import {
  botResetPlanQueryOptions,
  type ResetPlan,
} from "@/lib/bot-lifecycle/queries";
import { openBotMaker } from "@/lib/bot-maker";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
  useRedesign,
} from "@/lib/deployment/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/**
 * Whether this is the personal edition, where one person uses OpenBot. Nobody else has a Bots list
 * or a conversation with a Bot there, so the rows below say nothing about other people.
 */
function usePersonal(): boolean {
  return (
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal"
  );
}

/**
 * What a reset does, said before it is asked for: today's dialog and Bot settings' Reset page both
 * say it in these words.
 */
export function resetSaid(name: string, personal: boolean): string {
  return personal
    ? `This deletes what ${name} has with you. You can't undo this.`
    : `This deletes what ${name} has with you. Other people's conversations and data stay. You can't undo this.`;
}

/**
 * The Reset row's line, today's and Bot settings'. Where memory isn't offered a Bot remembers nothing
 * to delete (see `offersMemory`).
 */
export function resetRowSaid(memory: boolean): string {
  return memory
    ? "Delete your conversations with it, what it remembers for you, and its scheduled work. You'll see the list first."
    : "Delete your conversations with it and its scheduled work. You'll see the list first.";
}

/**
 * The Delete row's line, today's and Bot settings'. A deleted Bot's conversations stay readable
 * (channel-chat.tsx says so there).
 */
export function deleteRowSaid(personal: boolean): string {
  return personal
    ? "Deletes it. You can still read your conversations with it. You can't undo this."
    : "Deletes it for everyone. You can't undo this.";
}

/** What deleting a Bot does, said before it is asked for (today's dialog and Bot settings). */
export function deleteSaid(personal: boolean): string {
  return personal
    ? "You can still read your conversations with it, but it can't reply. You can't undo this."
    : "It's deleted for everyone. You can't undo this.";
}

/** The conversations a reset keeps because other people or Bots are in them. */
export function sharedKeptSaid(count: number): string {
  return `${count} conversation${count === 1 ? " is" : "s are"} shared with other people or Bots and will be kept.`;
}

/** Each count the notice lists, in the words the person reads, skipping the kinds with nothing. */
export function resetLines(plan: ResetPlan): string[] {
  const lines: [number, string, string][] = [
    [plan.conversations, "conversation", "conversations"],
    [plan.memorySources, "memory source", "memory sources"],
    [plan.memories, "imported memory", "imported memories"],
    [plan.routines, "routine", "routines"],
    [plan.responsibilities, "goal", "goals"],
    [plan.followUps, "scheduled follow-up", "scheduled follow-ups"],
    [plan.formedMemories, "memory it formed", "memories it formed"],
    [plan.backgroundResearch, "background research", "background research"],
    [plan.standingApprovals, "standing permission", "standing permissions"],
  ];
  return lines
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
}

function ResetDialog({
  agent,
  onOpenChange,
  open,
}: {
  agent: AgentProfile;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const plan = useQuery({
    ...botResetPlanQueryOptions(agent.id),
    enabled: open,
  });
  const reset = useMutation(resetBotMutationOptions(queryClient));
  const memory = useOffersMemory();
  const personal = usePersonal();
  const lines = plan.data ? resetLines(plan.data) : [];
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reset {agent.name}?</DialogTitle>
          <DialogDescription>
            {resetSaid(agent.name, personal)}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          {plan.isPending ? null : plan.error ? (
            <p className="text-destructive text-sm" role="alert">
              {loadFailure(
                plan.error,
                "Couldn't check what a reset would delete. Try again.",
              )}
            </p>
          ) : reset.isSuccess ? (
            <p className="text-sm">Done. {agent.name} starts fresh with you.</p>
          ) : (
            <div className="grid gap-2 text-sm">
              {lines.length === 0 ? (
                <p>There's nothing of yours to delete.</p>
              ) : (
                <>
                  <p>This will delete:</p>
                  <ul className="list-disc pl-5">
                    {lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </>
              )}
              {plan.data.sharedConversationsKept > 0 ? (
                <p className="text-muted-foreground">
                  {sharedKeptSaid(plan.data.sharedConversationsKept)}
                </p>
              ) : null}
              {/* Where memory isn't offered there are no memories to keep (see `offersMemory`). */}
              {memory ? (
                <p className="text-muted-foreground">
                  Memories you told a Bot yourself are kept.
                </p>
              ) : null}
            </div>
          )}
          {reset.error ? (
            <p className="mt-2 text-destructive text-sm" role="alert">
              {failureSaid(reset.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => onOpenChange(false)}
            size="sm"
            variant="outline"
          >
            {reset.isSuccess ? "Close" : "Cancel"}
          </Button>
          {reset.isSuccess ? null : (
            <Button
              disabled={!plan.data || lines.length === 0 || reset.isPending}
              onClick={() => reset.mutate(agent.id)}
              size="sm"
              variant="destructive"
            >
              {reset.isPending ? "Resetting…" : "Delete and reset"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What can be done to a Bot: pin and hide (the person's own list only), duplicate, reset what it
 * has with this person, and, for whoever may manage it, delete it. The personal edition has one
 * person, so there the rows don't mention anybody else's list or conversations.
 *
 * Navigation is the caller's: hiding and deleting leave the page, duplicating opens the copy.
 *
 * Every press is `mutate`, with where to go next in its `onSuccess`, never an awaited `mutateAsync`.
 * A refusal is shown here, in the section's alert or the dialog's, and that is all it is: awaited
 * in a press handler, the same refusal also escaped as a promise nobody handled and was reported
 * to OpenBot as an app error (OpenBot Cloud, 14 December 2026: Duplicate refused, shown, and
 * reported as an unhandled rejection). TanStack Query's own advice for presses: `mutate` keeps the
 * error in the mutation's state and never rejects.
 */
export function ManageSection({
  agent,
  onHidden,
  onDuplicated,
  onDeleted,
}: {
  agent: AgentProfile;
  onHidden: () => void;
  onDuplicated: (copyId: string) => void;
  onDeleted: () => void;
}) {
  const setPinned = useMutation(setAgentPinnedMutationOptions(queryClient));
  const setHidden = useMutation(setAgentHiddenMutationOptions(queryClient));
  const duplicate = useMutation(duplicateAgentMutationOptions(queryClient));
  const redesign = useRedesign();
  const remove = useMutation(deleteAgentMutationOptions(queryClient));
  const [resetOpen, setResetOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const memory = useOffersMemory();
  const personal = usePersonal();
  // Said only where somebody else has a list of their own.
  const onlyYours = personal ? "" : " Only your list changes.";
  const error = setPinned.error ?? setHidden.error ?? duplicate.error;
  // An administrator put it in this person's list; it stays pinned and cannot be hidden.
  const assigned = agent.assignedToMe === true;

  return (
    <PageSection title="Manage">
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Pinned</ItemTitle>
            <ItemDescription>
              {assigned
                ? "An admin assigned it to you. It stays at the top of your Bots list."
                : agent.pinned
                  ? `At the top of your Bots list.${onlyYours}`
                  : `Keep it at the top of your Bots list.${onlyYours}`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label="Pinned"
              checked={agent.pinned || assigned}
              disabled={assigned || setPinned.isPending}
              onCheckedChange={(pinned) =>
                setPinned.mutate({ agentId: agent.id, pinned })
              }
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Hidden</ItemTitle>
            <ItemDescription>
              {assigned
                ? "An admin assigned it to you. You can't hide it."
                : agent.hidden
                  ? `Under Hidden on your Bots list.${onlyYours}`
                  : `Take it off your Bots list.${onlyYours}`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label="Hidden"
              checked={agent.hidden}
              disabled={assigned || setHidden.isPending}
              onCheckedChange={(hidden) =>
                setHidden.mutate(
                  { agentId: agent.id, hidden },
                  { onSuccess: () => hidden && onHidden() },
                )
              }
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item
          render={
            <button
              disabled={duplicate.isPending}
              onClick={(event) =>
                // The new design asks first, in New Bot, for a Bot that runs on OpenBot.
                redesign && agent.endpoint === null
                  ? openBotMaker({
                      copyFrom: agent,
                      opener: event.currentTarget,
                    })
                  : duplicate.mutate(agent.id, {
                      onSuccess: (copy) => onDuplicated(copy.id),
                    })
              }
              type="button"
            />
          }
          size="sm"
        >
          <ItemContent>
            <ItemTitle>Duplicate</ItemTitle>
            <ItemDescription>
              Make your own copy. Its conversations and keys aren't copied.
            </ItemDescription>
          </ItemContent>
        </Item>
        <Separator />
        <Item
          render={<button onClick={() => setResetOpen(true)} type="button" />}
          size="sm"
        >
          <ItemContent>
            <ItemTitle>Reset</ItemTitle>
            <ItemDescription>{resetRowSaid(memory)}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
        {agent.canManage ? (
          <>
            <Separator />
            <Item
              render={
                <button onClick={() => setDeleteOpen(true)} type="button" />
              }
              size="sm"
            >
              <ItemContent>
                <ItemTitle>Delete</ItemTitle>
                <ItemDescription>{deleteRowSaid(personal)}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </>
        ) : null}
      </PageRows>
      <ResetDialog agent={agent} onOpenChange={setResetOpen} open={resetOpen} />
      <Dialog onOpenChange={setDeleteOpen} open={deleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {agent.name}?</DialogTitle>
            <DialogDescription>{deleteSaid(personal)}</DialogDescription>
          </DialogHeader>
          {remove.error ? (
            <DialogBody className="mt-4">
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(remove.error)}
              </p>
            </DialogBody>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setDeleteOpen(false)}
              size="sm"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() => remove.mutate(agent.id, { onSuccess: onDeleted })}
              size="sm"
              variant="destructive"
            >
              {remove.isPending ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}
