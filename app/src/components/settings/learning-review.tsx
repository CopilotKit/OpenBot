import type { LearningProposal } from "@openbot/shared/learning";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { ProposalDialog } from "@/components/learning/proposal-dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { ClientError } from "@/lib/client";
import { skillTitle } from "@/lib/learning/display";
import {
  reviewPersonalProposalMutationOptions,
  saveAutoApproveMutationOptions,
} from "@/lib/learning/mutations";
import {
  learningKeys,
  personalProposalQueryOptions,
  personalReviewQueryOptions,
} from "@/lib/learning/queries";
import { failureSaid, isHeld, tooManyRequests } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/** What a proposal would do to the Skills, in the person's words. */
function operationLabel(proposal: LearningProposal): string {
  switch (proposal.operation) {
    case "add":
      return "New skill";
    case "update":
      return `Update to ${skillTitle(proposal.title, proposal.description)}`;
    case "remove":
      return `Remove ${skillTitle(proposal.title, proposal.description)}`;
  }
}

/**
 * What the review says over what it last read, when reading it again failed. The backend refuses with 429 when the
 * organization's one project key is over its limit, which every person's reads share: that is a wait, not a fault.
 */
function staleSentence(error: Error): string {
  return error instanceof ClientError && error.status === 429
    ? "The backend is busy, so this may be out of date. OpenBot checks again in a minute."
    : error.message;
}

/**
 * Whether {@link LearningReview} draws anything for this read of the review: an alert, a stale note,
 * a proposal waiting, automatic approval, or a note about a space. A team member whose spaces propose
 * nothing (every person on Intelligence 0.18, where what Learning makes is the organization's) gets
 * nothing, so the page around it can leave out a heading with nothing under it.
 */
export function useLearningReviewShown(heldAbove = false): boolean {
  const review = useQuery(personalReviewQueryOptions());
  if (review.isPending) return false;
  if (!review.data) return !(heldAbove && isHeld(review.error));
  if (review.error || tooManyRequests(review.failureReason)) return true;
  const { spaces, autoApprove } = review.data;
  return (
    autoApprove !== null ||
    spaces.some(
      (space) =>
        space.proposals === null ||
        Boolean(space.unavailable) ||
        space.proposals.some(
          (proposal) => proposal.status === "pending_review",
        ),
    )
  );
}

/**
 * Settings, Learning: the skills Learning proposed from the person's own recordings. Where people approve their own,
 * a row opens a dialog with Approve and Reject; where admins do, the same dialog is read-only.
 *
 * No Learn now and no run status: Learning learns from finished conversations on its own, with no run to start or
 * follow (api/openapi/learning.yaml deprecates startPersonLearningRun).
 */
export function LearningReview({
  heldAbove = false,
}: {
  /**
   * The page above has already said OpenBot is holding off (a move, or the database out of reach):
   * a hold here too is not said a second time.
   */
  heldAbove?: boolean;
} = {}) {
  const review = useQuery(personalReviewQueryOptions());
  const decide = useMutation(
    reviewPersonalProposalMutationOptions(queryClient),
  );
  const saveAutoApprove = useMutation(
    saveAutoApproveMutationOptions(queryClient),
  );
  const [open, setOpen] = useState<{ container: string; id: string } | null>(
    null,
  );
  // When a refetch finds fewer proposals waiting, some were approved on their own: Your skills shows them now.
  const waitingCount = review.data?.spaces.reduce(
    (count, source) =>
      count +
      (source.proposals ?? []).filter(
        (proposal) => proposal.status === "pending_review",
      ).length,
    0,
  );
  const previousWaiting = useRef<number | undefined>(undefined);
  // Skills the sweep approved while the page opened are in Your skills too, including on the first load.
  const reviewData = review.data;
  useEffect(() => {
    if ((reviewData?.approved ?? 0) > 0)
      queryClient.invalidateQueries({ queryKey: learningKeys.personal });
  }, [reviewData]);
  useEffect(() => {
    if (waitingCount === undefined) return;
    if (
      previousWaiting.current !== undefined &&
      waitingCount < previousWaiting.current
    )
      queryClient.invalidateQueries({ queryKey: learningKeys.personal });
    previousWaiting.current = waitingCount;
  }, [waitingCount]);
  if (review.isPending) return null;
  // A read that failed after one that answered leaves what that one said on screen, with why it may be out of date.
  if (!review.data) {
    if (heldAbove && isHeld(review.error)) return null;
    return (
      <p className="mt-6 text-destructive text-sm" role="alert">
        {failureSaid(review.error)}
      </p>
    );
  }
  /*
   * A 429 is retried quietly while the last review stays on screen (query-client.ts), so it is the
   * retry's reason, not an error, that says the review may be out of date meanwhile.
   */
  const stale = review.error
    ? staleSentence(review.error)
    : tooManyRequests(review.failureReason)
      ? staleSentence(review.failureReason)
      : null;
  // The pressed value is in the review from the press on (`optimistically`), dimmed while it saves.
  const {
    canReview,
    spaces: sources,
    autoApprove: autoApproveOn,
  } = review.data;
  const unreadable = sources.some(
    (source) => source.proposals === null && !source.unavailable,
  );
  const unavailable = sources.some((source) => source.unavailable);
  // What waits for review: the spaces that share a label together, in the order the labels first come.
  const labels = [...new Set(sources.map((source) => source.label))];
  const waiting = labels.flatMap((label) =>
    sources
      .filter((source) => source.label === label)
      .flatMap((source) =>
        (source.proposals ?? [])
          .filter((proposal) => proposal.status === "pending_review")
          .map((proposal) => ({ container: source.containerId, proposal })),
      ),
  );
  const description = canReview
    ? "Approve a skill to publish it to your Bots."
    : "An admin reviews these. You can read what Learning proposes here.";

  return (
    <>
      {waiting.length > 0 && (
        <PageSection title="Proposed skills" description={description}>
          <PageRows>
            {waiting.map(({ container, proposal }, index) => (
              <Fragment key={`${container}:${proposal.id}`}>
                {index > 0 && <Separator />}
                <Item
                  render={
                    <button
                      onClick={() => setOpen({ container, id: proposal.id })}
                      type="button"
                    />
                  }
                  size="sm"
                >
                  <ItemContent>
                    <ItemTitle>
                      {skillTitle(proposal.title, proposal.description)}
                    </ItemTitle>
                    <ItemDescription>{proposal.description}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span className="text-muted-foreground text-sm">
                      {operationLabel(proposal)}
                    </span>
                    <IconChevronRight className="size-4 text-muted-foreground" />
                  </ItemActions>
                </Item>
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      )}
      {autoApproveOn !== null && (
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Approve new skills automatically</ItemTitle>
              <ItemDescription>
                New skills go to your Bots without waiting for your review.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Approve new skills automatically"
                checked={autoApproveOn}
                disabled={saveAutoApprove.isPending}
                onCheckedChange={(checked) => saveAutoApprove.mutate(checked)}
              />
            </ItemActions>
          </Item>
        </PageRows>
      )}
      {stale ? (
        <p className="mt-4 text-muted-foreground text-sm" role="status">
          {stale}
        </p>
      ) : null}
      {saveAutoApprove.error && (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(saveAutoApprove.error)}
        </p>
      )}
      {unavailable && (
        <p className="mt-4 text-muted-foreground text-sm">
          {sources.every((source) => source.unavailable)
            ? "Learning isn't available in the backend, so nothing is proposed here."
            : `Learning isn't available for ${[
                ...new Set(
                  sources
                    .filter((source) => source.unavailable)
                    .map((source) => source.label),
                ),
              ].join(", ")}, so nothing is proposed there.`}
        </p>
      )}
      {unreadable && (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {sources
            .filter((source) => !source.unavailable)
            .every((source) => source.proposals === null)
            ? "Couldn't read your proposed skills. Try again in a moment."
            : "Couldn't read some of your proposed skills. Try again in a moment."}
        </p>
      )}
      {open && (
        <ProposalDialog
          decided={decide.data?.status}
          deciding={decide.isPending}
          error={decide.error}
          load={personalProposalQueryOptions(open.container, open.id)}
          onClose={() => {
            setOpen(null);
            decide.reset();
          }}
          onDecide={
            canReview
              ? (decision) =>
                  decide.mutate({
                    container: open.container,
                    proposalId: open.id,
                    decision,
                  })
              : undefined
          }
          publishedNote="Published. Your Bots use it from their next conversation."
        />
      )}
    </>
  );
}
