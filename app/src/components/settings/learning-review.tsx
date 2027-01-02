import type { LearningProposal } from "@openbot/shared/learning";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  IconChevronRight,
  IconMessageCircle,
  IconVideo,
} from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { ProposalDialog } from "@/components/learning/proposal-dialog";
import { WorkRow } from "@/components/licence/work-button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { ClientError } from "@/lib/client";
import { skillTitle } from "@/lib/learning/display";
import {
  reviewPersonalProposalMutationOptions,
  saveAutoApproveMutationOptions,
  startPersonalLearningRunMutationOptions,
} from "@/lib/learning/mutations";
import {
  type LearningRunSummary,
  learningKeys,
  personalProposalQueryOptions,
  personalReviewQueryOptions,
} from "@/lib/learning/queries";
import {
  type Failure,
  failureOf,
  failureSaid,
  isHeld,
  tooManyRequests,
} from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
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

const RUN_STATUS: Partial<Record<string, string>> = {
  queued: "queued",
  freezing: "starting",
  batching: "analyzing",
  reducing: "analyzing",
  finalizing: "finishing",
  succeeded: "finished",
  failed: "failed",
};

/**
 * What a group's row says about its latest run: where it stands, and why it failed when it did. A
 * status a newer server sends that this app doesn't know is left out.
 */
export function latestRunLine(
  run: Pick<LearningRunSummary, "status" | "failure">,
): string {
  const status = RUN_STATUS[run.status];
  return [status ? `Latest run ${status}.` : null, run.failure]
    .filter(Boolean)
    .join(" ");
}

type StartState = {
  pending: boolean;
  started: { from: string | null } | null;
  /** Kept whole, so a hold is said calmly (lib/load-failure.tsx). */
  error: Failure | null;
};

/** Whether a run is going for one group: one it started and has not seen finish, or one the review shows running. */
function learningInProgress(
  group: { latestRun: LearningRunSummary | null },
  state: StartState | undefined,
): boolean {
  if (state?.pending) return true;
  const run = group.latestRun;
  const running =
    run !== null && run.status !== "succeeded" && run.status !== "failed";
  if (running) return true;
  // A newer run than the one there was at the click, and it is over: the run it started has finished.
  const finished = run !== null && run.id !== state?.started?.from;
  return state?.started != null && !finished;
}

/** Why Learn now couldn't start Learning for one group. */
/**
 * What the review says over what it last read, when reading it again failed. The backend refuses with 429 when the
 * organization's one project key is over its limit, which every person's reads share: that is a wait, not a fault.
 */
function staleSentence(error: Error): string {
  return error instanceof ClientError && error.status === 429
    ? "The backend is busy, so this may be out of date. OpenBot checks again in a minute."
    : error.message;
}

function GroupError({ state }: { state: StartState | undefined }) {
  if (!state || state.pending || !state.error) return null;
  return (
    <p className="mt-4 text-destructive text-sm" role="alert">
      {failureSaid(state.error)}
    </p>
  );
}

/**
 * Settings, Learning: the skills Learning proposed from the person's own recordings. Where people approve their own,
 * a row opens a dialog with Approve and Reject; where admins do, the same dialog is read-only.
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
  const learnNow = useMutation(
    startPersonalLearningRunMutationOptions(queryClient),
  );
  const saveAutoApprove = useMutation(
    saveAutoApproveMutationOptions(queryClient),
  );
  const [open, setOpen] = useState<{ container: string; id: string } | null>(
    null,
  );
  // One Learn now covers a whole group: every source is tried, and the button waits for all of them.
  // Each group keeps its own state, keyed by label. `from` is the group's latest run when it started.
  const [starting, setStarting] = useState<Record<string, StartState>>({});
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
  // A run Learn now started may not be listed at once; read the review again until it is, so the button comes back.
  const awaitingRun = Object.entries(starting).some(([label, state]) => {
    if (state.started === null) return false;
    const runs = (review.data?.spaces ?? [])
      .filter((source) => source.label === label)
      .map((source) => source.latestRun)
      .filter((run) => run !== null);
    const latest = runs.reduce<LearningRunSummary | null>(
      (newest, run) =>
        !newest || run.createdAt > newest.createdAt ? run : newest,
      null,
    );
    return latest === null || latest.id === state.started.from;
  });
  const refetchReview = review.refetch;
  useEffect(() => {
    if (!awaitingRun) return;
    const timer = setInterval(() => void refetchReview(), 30_000);
    return () => clearInterval(timer);
  }, [awaitingRun, refetchReview]);
  if (review.isPending)
    return (
      <NotReadYet
        className="mt-6"
        loading="Loading what's waiting for review"
        read={review}
        rows={2}
        said="Couldn't load what's waiting for review. Try again in a moment."
      />
    );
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
  // Sources that share a label are one group: the same words to the person, one Learn now.
  const groups: {
    kind: "recordings" | "conversations";
    label: string;
    containers: string[];
    latestRun: LearningRunSummary | null;
    waiting: { container: string; proposal: LearningProposal }[];
  }[] = [];
  for (const source of sources) {
    let group = groups.find((candidate) => candidate.label === source.label);
    if (!group) {
      group = {
        kind: source.kind,
        label: source.label,
        containers: [],
        latestRun: null,
        waiting: [],
      };
      groups.push(group);
    }
    group.containers.push(source.containerId);
    if (
      source.latestRun &&
      (!group.latestRun ||
        source.latestRun.createdAt > group.latestRun.createdAt)
    )
      group.latestRun = source.latestRun;
    for (const proposal of source.proposals ?? [])
      if (proposal.status === "pending_review")
        group.waiting.push({ container: source.containerId, proposal });
  }
  const description = canReview
    ? "Approve a skill to publish it to your Bots."
    : "An admin reviews these. You can read what Learning proposes here.";
  const learnNowFor = async (group: {
    label: string;
    containers: string[];
  }) => {
    const from =
      groups.find((candidate) => candidate.label === group.label)?.latestRun
        ?.id ?? null;
    setStarting((all) => ({
      ...all,
      [group.label]: { pending: true, started: null, error: null },
    }));
    let started = false;
    let error: Failure | null = null;
    for (const container of group.containers) {
      try {
        await learnNow.mutateAsync(container);
        started = true;
      } catch (failure) {
        error = failureOf(failure, "Couldn't start Learning. Try again.");
      }
    }
    setStarting((all) => ({
      ...all,
      [group.label]: {
        pending: false,
        started: started ? { from } : null,
        error,
      },
    }));
  };

  const waiting = groups.flatMap((group) => group.waiting);
  return (
    <>
      {canReview && groups.length > 0 && (
        <PageRows>
          {groups.map((group, index) => {
            const title =
              group.kind === "recordings"
                ? "Learn from saved recordings"
                : "Learn from finished conversations";
            const busy = learningInProgress(group, starting[group.label]);
            const needsLabel = groups.some(
              (other) =>
                other.kind === group.kind && other.label !== group.label,
            );
            return (
              <Fragment key={group.label}>
                {index > 0 && <Separator />}
                <Item
                  className="cursor-pointer text-left focus-visible:bg-muted"
                  size="sm"
                  render={
                    <WorkRow
                      type="button"
                      disabled={busy}
                      onClick={() => learnNowFor(group)}
                    />
                  }
                >
                  <ItemMedia variant="icon">
                    {group.kind === "recordings" ? (
                      <IconVideo />
                    ) : (
                      <IconMessageCircle />
                    )}
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      {title}
                      {needsLabel && ` · ${group.label}`}
                    </ItemTitle>
                    <ItemDescription>
                      {group.kind === "recordings"
                        ? "Check tasks you’ve already recorded for reusable skills."
                        : "Check completed chats for reusable skills."}
                      {busy && (
                        <span className="block">Learning in progress…</span>
                      )}
                      {group.latestRun && (
                        <span className="block">
                          {latestRunLine(group.latestRun)}
                        </span>
                      )}
                    </ItemDescription>
                  </ItemContent>
                </Item>
                <GroupError state={starting[group.label]} />
              </Fragment>
            );
          })}
        </PageRows>
      )}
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
        <>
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
          <p className="mt-2 text-pretty text-muted-foreground text-sm">
            Turning this off keeps the skills already published; remove one
            under Your skills. On OpenBot Desktop, turning it back on doesn't
            approve what was learned while it was off.
          </p>
        </>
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
