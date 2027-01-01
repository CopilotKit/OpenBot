import { WorkRow } from "@/components/licence/work-button";
import { formatDateTime } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import {
  IconChevronRight,
  IconCircleCheck,
  IconFlag,
  IconPlayerPause,
  IconProgress,
  IconTarget,
} from "@/components/icons";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageCard,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { DeleteRow } from "@/components/routines/delete-row";
import { GoalSchedules } from "@/components/routines/goal-schedules";
import { routinesOf } from "@/components/routines/new-routine-page";
import {
  RoutineDetailMissing,
  useDeletedHere,
} from "@/components/routines/routine-detail-missing";
import { MoreRuns } from "@/components/routines/routine-runs";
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
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useGoalEventSources } from "@/lib/deployment/queries";
import { stopIfReadOnly, useReadOnly } from "@/lib/licence/read-only";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useDraft } from "@/lib/use-draft";
import { BotMarkdown, markdownComponents } from "@/lib/markdown";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import {
  deleteResponsibilityMutationKey,
  deleteResponsibilityMutationOptions,
  type ResponsibilityRecord,
  responsibilitiesQueryOptions,
  responsibilityActionMutationOptions,
  type TriggerRecord,
  updateResponsibilityMutationOptions,
} from "@/lib/responsibilities";
import {
  describeEvent,
  eventIdentifier,
  neverStartsWords,
  subscriptionStarts,
} from "@/lib/routines/events";
import { goalStarts } from "@/lib/routines/merged";
import {
  type RoutineRecord,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { type RunTone, runStatusWords } from "@/lib/routines/words";
import { STOPPED_STATUS, withoutStopNote } from "@/lib/run-stop";
import { queryClient } from "@/query-client";
import { KIND_LABEL, Triggers } from "./triggers";
import { useGoalRuns, useGoalTriggers } from "./use-goal-reads";

/** A responsibility's state, as a word and as the mark its row leads with. */
const STATUS: Partial<
  Record<string, { label: string; icon: typeof IconTarget }>
> = {
  active: { label: "Active", icon: IconTarget },
  paused: { label: "Paused", icon: IconPlayerPause },
  completed: { label: "Completed", icon: IconCircleCheck },
};

/**
 * A responsibility's state as a word and a mark. A state a newer server sends that this app doesn't
 * know has no word, and the plain goal mark.
 */
export function goalStatusOf(status: string): {
  label: string | null;
  icon: typeof IconTarget;
} {
  return STATUS[status] ?? { label: null, icon: IconTarget };
}

/**
 * What a responsibility's page says under its title: its state, and while it is active, what starts
 * it. Computed from the queries on every render so it follows whatever the page just changed.
 *
 * The starts are the Routines list's own (`goalStarts`): the schedule of each enabled routine, then
 * its events, then its enabled triggers. A schedule that is switched off starts nothing, so a goal
 * with only that reads "Schedule off", as it does on the list.
 *
 * `triggers` is undefined until they load, and then nothing is said about what starts it rather than
 * "Runs when asked", which would be a claim about triggers nobody has read yet. An enabled schedule
 * is already known, so it is named at once. `routines` is undefined when they could not be read, and
 * then it is not "Runs when asked" either: schedules may run it that nobody could list.
 */
export function summaryFor(
  goal: ResponsibilityRecord,
  triggers: TriggerRecord[] | undefined,
  routines: readonly RoutineRecord[] | undefined,
  /** The sources the server matches to subscriptions; undefined until it says, when all are named. */
  matched?: readonly string[],
  /** Whether OpenBot is read-only for want of a payment, when nothing starts by itself. */
  readOnly = false,
): string {
  const status = goalStatusOf(goal.status).label;
  // A state this app doesn't know: nothing it can say about it, or about what starts it.
  if (status === null) return "";
  if (goal.status === "completed") return status;
  if (goal.status === "paused")
    return `${status} · Nothing starts it until you resume it`;
  if (readOnly)
    return `${status} · Nothing starts it while OpenBot is read-only`;
  const enabled = triggers?.filter((trigger) => trigger.enabled);
  const starts = goalStarts(
    goal,
    enabled?.map((trigger) => `${KIND_LABEL[trigger.kind]} trigger`),
    routines,
    describeEvent,
    (subscription) =>
      !matched ||
      subscriptionStarts(
        subscription,
        matched,
        (enabled ?? []).map((trigger) => trigger.kind),
      ),
  );
  if (starts === null) return status;
  return `${status} · ${starts === "When you ask" ? "Runs when asked" : starts}`;
}

/**
 * A goal's page at `/routines/goals/$goalId`, reached from its row on a Routines list.
 *
 * It was a dialog over the list, and a goal holds too much for one: four actions, three fields, where
 * it stands, its schedules, events and triggers, and its runs. In a dialog's scrolling body the
 * rounded sections shrank and clipped on any screen shorter than all of that, so it is a page, with
 * the page's own sections and its own scroller.
 *
 * Read from the goals list rather than a read of its own, so the row and the page are the same
 * record and every refetch reaches both. `agentId` is the Bot whose Routines page it came from, for
 * the back link; absent, it goes back to every Bot's.
 */
export function GoalRoutePage({
  goalId,
  agentId,
}: {
  goalId: string;
  agentId?: string;
}) {
  const goals = useQuery(responsibilitiesQueryOptions());
  const routines = useQuery(routinesQueryOptions());
  const deleted = useDeletedHere<string>(
    deleteResponsibilityMutationKey,
    (id) => id === goalId,
  );
  const back = routinesOf(agentId);
  const goal = goals.data?.find((row) => row.id === goalId);

  if (goal)
    return (
      <GoalPage
        back={back}
        goal={goal}
        key={goal.id}
        routinesError={routines.error}
        routines={
          routines.error
            ? undefined
            : (routines.data?.routines ?? []).filter(
                (routine) => routine.goalId === goal.id,
              )
        }
      />
    );

  return (
    <RoutineDetailMissing
      back={back}
      deleted={deleted}
      icon={IconTarget}
      kind="goal"
      read={goals}
    />
  );
}

/**
 * What deleting a goal takes with it. The server deletes the routines that run it too; when they
 * couldn't be read, the sentence says so without claiming there are none.
 */
function deleteWords(routines: readonly RoutineRecord[] | undefined): string {
  if (routines === undefined)
    return "It stops for good, with its runs and any schedules that run it.";
  return routines.length > 0
    ? "It stops for good, with its schedules and its runs."
    : "It stops for good, with its runs.";
}

/**
 * Everything about one goal: what can be done to it now (pause, run, complete — each immediate),
 * its wording (a draft, saved by its own button), where it stands, what starts it (its schedules,
 * events and triggers), and its runs.
 */
export function GoalPage({
  goal,
  routines,
  routinesError,
  back,
}: {
  goal: ResponsibilityRecord;
  /**
   * The routines that run it: on the Routines list they are its starts, changed here. Undefined when
   * the routines could not be read, so what starts it and what a delete takes with it are not known.
   */
  routines: readonly RoutineRecord[] | undefined;
  /** Why the routines couldn't be read, when they couldn't. */
  routinesError?: unknown;
  /** The Routines list it came from. */
  back: LinkProps;
}) {
  const formId = useId();
  // Only what the person changed is saved; what they left alone follows the goal (use-draft.ts).
  const draft = useDraft({
    title: goal.title,
    instruction: goal.instruction,
    successCriteria: goal.successCriteria,
  });
  const { title, instruction, successCriteria } = draft.values;
  const [criteriaMissing, setCriteriaMissing] = useState(false);
  const triggers = useGoalTriggers(goal.id);
  const matched = useGoalEventSources();
  const readOnly = useReadOnly();
  // The kinds of its enabled triggers: a subscription to one of them starts it through the trigger.
  const triggerKinds = (triggers.data ?? [])
    .filter((trigger) => trigger.enabled)
    .map((trigger) => trigger.kind);
  const action = useMutation(responsibilityActionMutationOptions(queryClient));
  // Run now, pressed and on its way; then taken by the server, said under the actions.
  const running = action.isPending && action.variables.action === "run";
  const started = action.isSuccess && action.variables.action === "run";
  const edit = useMutation(updateResponsibilityMutationOptions(queryClient));
  const remove = useMutation(deleteResponsibilityMutationOptions(queryClient));
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const navigate = useNavigate();
  const changed = draft.changed;
  // Not known: the sentence that leaves no schedule out.
  const starters =
    routines === undefined || routines.some((routine) => routine.enabled)
      ? "schedules, events and triggers"
      : "events and triggers";
  /*
   * The last result is the last run's reply, kept on the goal. Kept by a server that took OpenBot's
   * note on a stop in with the reply, it ends with the stop said again: read off by the stopped
   * runs' own sentences, as each run's reply is under Runs.
   */
  const runs = useGoalRuns(goal.id);
  const lastResult = goal.lastResult
    ? withoutStopNote(
        goal.lastResult,
        (runs.data ?? [])
          .filter((run) => run.status === STOPPED_STATUS)
          .map((run) => run.error),
      )
    : goal.lastResult;
  const standing = [
    goal.progress
      ? {
          key: "progress",
          label: "Progress",
          icon: IconProgress,
          text: goal.progress,
        }
      : null,
    lastResult
      ? {
          key: "result",
          label: "Last result",
          icon: IconFlag,
          text: lastResult,
        }
      : null,
  ].filter((entry) => entry !== null);

  return (
    <PageShell
      backButton={{ label: "Routines", linkProps: back }}
      description={summaryFor(goal, triggers.data, routines, matched, readOnly)}
      title={goal.title}
    >
      {/* What can be done to it now. The page title names it, so this first section has no heading. */}
      <PageSection>
        <PageRows>
          {goal.status !== "completed" ? (
            <>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>On</ItemTitle>
                  <ItemDescription>
                    {goal.status === "active"
                      ? readOnly
                        ? "On, but nothing starts it while OpenBot is read-only."
                        : `Its ${starters} start it.`
                      : `Paused. Its ${starters} won't start it.`}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {/* Binary and immediate: it takes effect when switched, there is no save. */}
                  <Switch
                    aria-label="On"
                    checked={goal.status === "active"}
                    disabled={action.isPending}
                    onCheckedChange={(active) => {
                      // Pausing is always open; on, it would start work that can't run.
                      if (active && stopIfReadOnly()) return;
                      action.mutate({
                        id: goal.id,
                        action: active ? "resume" : "pause",
                      });
                    }}
                  />
                </ItemActions>
              </Item>
              <Separator />
            </>
          ) : null}
          {goal.status === "active" ? (
            <>
              <Item
                render={
                  <WorkRow
                    disabled={action.isPending}
                    onClick={() => {
                      // Bots can't run until a card is added: the dialog says why, in place of a run.
                      if (stopIfNeedsCard()) return;
                      action.mutate({ id: goal.id, action: "run" });
                    }}
                    type="button"
                  />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>{running ? "Starting…" : "Run now"}</ItemTitle>
                  <ItemDescription>
                    Runs it now, for real. The Bot does the work and can post
                    and take actions.
                  </ItemDescription>
                </ItemContent>
              </Item>
              <Separator />
            </>
          ) : null}
          {goal.status !== "completed" ? (
            <>
              <Item
                render={
                  <button
                    disabled={action.isPending}
                    onClick={() =>
                      action.mutate({ id: goal.id, action: "complete" })
                    }
                    type="button"
                  />
                }
                size="sm"
              >
                <ItemContent>
                  <ItemTitle>Complete</ItemTitle>
                  <ItemDescription>
                    Mark it done. Nothing starts it after this.
                  </ItemDescription>
                </ItemContent>
              </Item>
              <Separator />
            </>
          ) : null}
          <Item
            render={
              <Link
                params={{ channelId: goal.conversationId }}
                to="/channel/$channelId"
              />
            }
            size="sm"
          >
            <ItemContent>
              <ItemTitle>Open conversation</ItemTitle>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
          <Separator />
          <DeleteRow
            description={deleteWords(routines)}
            label={`Delete the goal ${goal.title}`}
            onClick={() => {
              remove.reset();
              setConfirmingDelete(true);
            }}
            title="Delete goal"
          />
        </PageRows>
        {action.error ? (
          <p className="mt-3 text-destructive text-sm" role="alert">
            {failureSaid(action.error)}
          </p>
        ) : null}
        {/* The press is answered here, as a routine's own Run now is: it started, and where to see
            it. Before, a goal's Run now said nothing at all once the server took it. */}
        {started ? (
          <p className="mt-3 text-sm" role="status">
            Started. It shows under Runs.
          </p>
        ) : null}
      </PageSection>

      <PageSection title="Details">
        <form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            // A goal that ends when met has nothing to meet without an outcome. Other goals may
            // have none, so the field is only required for this one.
            if (goal.endsWhenMet && !successCriteria.trim()) {
              setCriteriaMissing(true);
              return;
            }
            edit.mutate({
              id: goal.id,
              patch: draft.changes,
            });
          }}
        >
          <PageCard
            className="mt-4"
            footer={
              <>
                <Button
                  disabled={!changed || edit.isPending}
                  onClick={() => {
                    draft.discard();
                    setCriteriaMissing(false);
                    edit.reset();
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Discard changes
                </Button>
                <Button
                  disabled={!changed || edit.isPending}
                  size="sm"
                  type="submit"
                >
                  {edit.isPending ? "Saving…" : "Save"}
                </Button>
              </>
            }
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={`${formId}-title`}>Name</FieldLabel>
                <Input
                  id={`${formId}-title`}
                  maxLength={160}
                  onChange={(event) => draft.set("title", event.target.value)}
                  required
                  value={title}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-instruction`}>
                  What to do
                </FieldLabel>
                <Textarea
                  id={`${formId}-instruction`}
                  maxLength={6000}
                  onChange={(event) =>
                    draft.set("instruction", event.target.value)
                  }
                  required
                  value={instruction}
                />
              </Field>
              <Field data-invalid={criteriaMissing ? true : undefined}>
                {/* As New routine asks it. A goal that ends when met can't leave it empty. */}
                <FieldLabel htmlFor={`${formId}-criteria`}>
                  {goal.endsWhenMet ? "Done when" : "Done when (optional)"}
                </FieldLabel>
                <Textarea
                  aria-invalid={criteriaMissing ? true : undefined}
                  aria-required={goal.endsWhenMet ? true : undefined}
                  id={`${formId}-criteria`}
                  maxLength={3000}
                  onChange={(event) => {
                    draft.set("successCriteria", event.target.value);
                    setCriteriaMissing(false);
                  }}
                  value={successCriteria}
                />
                {criteriaMissing ? (
                  <FieldError>
                    It ends when this is met, so say what done looks like.
                  </FieldError>
                ) : null}
              </Field>
            </FieldGroup>
            {edit.error ? (
              <p className="mt-4 text-destructive text-sm" role="alert">
                {failureSaid(edit.error)}
              </p>
            ) : null}
          </PageCard>
        </form>
      </PageSection>

      {standing.length ? (
        <PageSection title="Where it stands">
          <PageRows>
            {standing.map(({ key, label, text }, index) => (
              <Fragment key={key}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemContent className="min-w-0">
                    <ItemTitle>{label}</ItemTitle>
                    <RunMarkdown>{text}</RunMarkdown>
                  </ItemContent>
                </Item>
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}

      <GoalSchedules
        completed={goal.status === "completed"}
        error={routinesError}
        paused={goal.status === "paused"}
        routines={routines}
      />

      {goal.subscriptions.length > 0 ? (
        <PageSection title="Events">
          <PageRows>
            {goal.subscriptions.map((subscription, index) => {
              /*
               * Whether it starts the goal, once the server has said which sources it matches and
               * the triggers are read: on the row as `data-starts` ("yes" or "never"), beside the
               * subscription as `data-event` (source:eventType), the state its words follow.
               */
              const starts =
                matched && triggers.data
                  ? subscriptionStarts(subscription, matched, triggerKinds)
                  : undefined;
              return (
                <Fragment
                  key={`${subscription.source}:${subscription.eventType}`}
                >
                  {index > 0 ? <Separator /> : null}
                  <Item
                    data-event={`${subscription.source}:${subscription.eventType}`}
                    data-starts={
                      starts === undefined
                        ? undefined
                        : starts
                          ? "yes"
                          : "never"
                    }
                    size="sm"
                  >
                    <ItemContent>
                      <ItemTitle>{describeEvent(subscription)}</ItemTitle>
                      {/* The exact identifier under the words: this is where a person checks it. */}
                      <ItemDescription className="line-clamp-none break-all">
                        {eventIdentifier(subscription)}
                      </ItemDescription>
                      {/* Saved before such events were refused: said plainly, with what to do instead. */}
                      {starts === false ? (
                        <ItemDescription className="line-clamp-none text-destructive">
                          {neverStartsWords(subscription)}
                        </ItemDescription>
                      ) : null}
                    </ItemContent>
                  </Item>
                </Fragment>
              );
            })}
          </PageRows>
        </PageSection>
      ) : null}

      <Triggers goal={goal} />
      <Runs channelId={goal.conversationId} goalId={goal.id} />

      <Dialog onOpenChange={setConfirmingDelete} open={confirmingDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete "{goal.title}"?</DialogTitle>
            <DialogDescription>
              {deleteWords(routines)} You can't undo this.
            </DialogDescription>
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
              onClick={() => setConfirmingDelete(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(goal.id, {
                  // Usually the route has gone back already, on the list without it. This is
                  // for a list that couldn't be read again.
                  onSuccess: () => navigate({ ...back, replace: true }),
                })
              }
              size="sm"
              type="button"
              variant="destructive"
            >
              {remove.isPending ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

/**
 * A goal run's title color, by what its status means (`runStatusWords`): a run OpenBot stopped is
 * drawn as needing the person, never as a success or a failure.
 */
const RUN_TONE: Record<RunTone, string> = {
  queued: "text-muted-foreground",
  running: "text-muted-foreground",
  success: "text-success",
  failure: "text-destructive",
  attention: "text-warning",
  waiting: "text-muted-foreground",
};

/**
 * The runs, newest first: the newest page, read again when the server says a run started or ended,
 * so the one Run now started appears and moves through its states without a reload. Older runs on
 * Show more.
 */
function Runs({ goalId, channelId }: { goalId: string; channelId: string }) {
  const runs = useGoalRuns(goalId);
  return (
    <PageSection title="Runs">
      {runs.isPending ? (
        <LoadingRows className="mt-4" label="Loading its runs" rows={2} />
      ) : runs.error ? (
        <div className="mt-4 flex flex-wrap items-center gap-3" role="alert">
          <p className="text-destructive text-sm">
            {loadFailure(runs.error, "Couldn't load its runs. Try again.")}
          </p>
          <Button
            disabled={runs.isFetching}
            onClick={() => runs.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            Retry
          </Button>
        </div>
      ) : runs.data.length ? (
        <PageRows>
          {runs.data.map((run, index) => {
            const status = runStatusWords(run.status, run.stopReason);
            // A stopped run's reason is said once, above its reply: never again at the reply's end.
            const reply =
              run.replyText && run.status === STOPPED_STATUS
                ? withoutStopNote(run.replyText, [run.error])
                : run.replyText;
            return (
              <Fragment key={run.id}>
                {index > 0 ? <Separator /> : null}
                <Item data-run-status={run.status} size="sm">
                  <ItemContent>
                    {status ? (
                      <ItemTitle className={RUN_TONE[status.tone]}>
                        {status.text}
                      </ItemTitle>
                    ) : null}
                    <ItemDescription>
                      {formatDateTime(run.createdAt)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Link
                      className="text-sm underline"
                      params={{ channelId }}
                      to="/channel/$channelId"
                    >
                      Open conversation
                    </Link>
                  </ItemActions>
                  {run.waiting || run.error || reply ? (
                    <ItemFooter className="min-w-0 flex-col items-stretch">
                      {run.waiting && (
                        <p>
                          Waiting for {run.waiting.kind}. Answer at the top of
                          this Bot's page or in the conversation.
                        </p>
                      )}
                      {run.error && (
                        <p
                          className="text-muted-foreground"
                          data-slot="run-reason"
                        >
                          {run.error}
                        </p>
                      )}
                      {reply && (
                        <div data-slot="run-reply">
                          <RunMarkdown>{reply}</RunMarkdown>
                        </div>
                      )}
                    </ItemFooter>
                  ) : null}
                </Item>
              </Fragment>
            );
          })}
        </PageRows>
      ) : (
        <p className="mt-4 text-muted-foreground text-sm">No runs yet.</p>
      )}
      <MoreRuns runs={runs} />
    </PageSection>
  );
}

/**
 * A Bot's own words, drawn the way the conversation draws them.
 *
 * Progress, the last result and each run's reply are the Bot's markdown, and shown as plain text
 * they read as literal asterisks and backticks. Same renderer and components as the transcript, kept
 * to the row's size: no heading scale, tight paragraph and list spacing.
 */
function RunMarkdown({ children }: { children: string }) {
  return (
    <BotMarkdown
      className="min-w-0 text-sm [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-sm [&_li]:my-0 [&_ol]:my-1 [&_p]:my-1 [&_ul]:my-1 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
      components={markdownComponents}
      mode="static"
    >
      {children}
    </BotMarkdown>
  );
}
